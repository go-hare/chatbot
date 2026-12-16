package dao

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const pgDaemonRuntimesMigrationLockID int64 = 70421008

const runtimeHeartbeatDBFlushInterval = 60 * time.Second

// ErrRuntimeOwnershipConflict is returned when a user attempts to register or overwrite
// a runtime_id or agent_id already owned by a different user.
var ErrRuntimeOwnershipConflict = errors.New("runtime ownership conflict")

const daemonRuntimesDDL = `
CREATE TABLE IF NOT EXISTS daemon_runtime_bindings (
    runtime_id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    daemon_id TEXT NOT NULL DEFAULT '',
    agent_id TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL DEFAULT '',
    boot_id TEXT NOT NULL DEFAULT '',
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'online',
    last_seen_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daemon_runtime_bindings_owner
    ON daemon_runtime_bindings (owner_user_id);
CREATE INDEX IF NOT EXISTS idx_daemon_runtime_bindings_agent
    ON daemon_runtime_bindings (agent_id);

CREATE TABLE IF NOT EXISTS daemon_agent_runtime_bindings (
    agent_id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    runtime_id TEXT NOT NULL,
    daemon_id TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL DEFAULT '',
    workspace_id TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daemon_agent_runtime_bindings_runtime
    ON daemon_agent_runtime_bindings (runtime_id);
CREATE INDEX IF NOT EXISTS idx_daemon_agent_runtime_bindings_owner
    ON daemon_agent_runtime_bindings (owner_user_id);
`

// AgentRuntimeBinding persists the authoritative 1:N mapping from each agent_id to its bound runtime_id.
type AgentRuntimeBinding struct {
	AgentID     string    `gorm:"column:agent_id;primaryKey"`
	OwnerUserID string    `gorm:"column:owner_user_id"`
	RuntimeID   string    `gorm:"column:runtime_id"`
	DaemonID    string    `gorm:"column:daemon_id"`
	Platform    string    `gorm:"column:platform"`
	WorkspaceID string    `gorm:"column:workspace_id"`
	UpdatedAt   time.Time `gorm:"column:updated_at"`
}

func (AgentRuntimeBinding) TableName() string { return "daemon_agent_runtime_bindings" }

// DaemonRuntimeRecord is the cluster-authoritative binding between runtime_id,
// owner_user_id, daemon_id, agent_id, boot_id, and capabilities so any gateway node
// can route, authorize, cancel, or supplement tasks without node-local split-brain.
type DaemonRuntimeRecord struct {
	RuntimeID        string    `gorm:"column:runtime_id;primaryKey"`
	OwnerUserID      string    `gorm:"column:owner_user_id"`
	DaemonID         string    `gorm:"column:daemon_id"`
	AgentID          string    `gorm:"column:agent_id"`
	Platform         string    `gorm:"column:platform"`
	BootID           string    `gorm:"column:boot_id"`
	CapabilitiesJSON string    `gorm:"column:capabilities_json"`
	Status           string    `gorm:"column:status"`
	LastSeenAt       time.Time `gorm:"column:last_seen_at"`
	UpdatedAt        time.Time `gorm:"column:updated_at"`
}

func (DaemonRuntimeRecord) TableName() string { return "daemon_runtime_bindings" }

func (r DaemonRuntimeRecord) HasCapability(cap string) bool {
	cap = strings.TrimSpace(cap)
	if cap == "" || strings.TrimSpace(r.CapabilitiesJSON) == "" {
		return false
	}
	var caps []string
	if err := json.Unmarshal([]byte(r.CapabilitiesJSON), &caps); err != nil {
		return false
	}
	for _, c := range caps {
		if strings.TrimSpace(c) == cap {
			return true
		}
	}
	return false
}

// DaemonRuntimeStore persists cluster-wide runtime metadata, 1:N agent->runtime bindings, and throttled DB heartbeats.
type DaemonRuntimeStore interface {
	UpsertRuntimeBinding(ctx context.Context, rec DaemonRuntimeRecord) error
	UpsertAgentBinding(ctx context.Context, rec AgentRuntimeBinding) error
	GetRuntimeByID(ctx context.Context, runtimeID string) (DaemonRuntimeRecord, bool, error)
	GetRuntimeByAgentID(ctx context.Context, agentID string) (DaemonRuntimeRecord, bool, error)
	GetAgentBinding(ctx context.Context, agentID string) (AgentRuntimeBinding, bool, error)
	ListAgentBindingsByRuntime(ctx context.Context, runtimeID string) ([]AgentRuntimeBinding, error)
	ListAgentBindingsByOwner(ctx context.Context, ownerUserID string) ([]AgentRuntimeBinding, error)
	ListAllAgentBindings(ctx context.Context) ([]AgentRuntimeBinding, error)
	ListRuntimesByOwner(ctx context.Context, ownerUserID string) ([]DaemonRuntimeRecord, error)
	TouchRuntimeHeartbeat(ctx context.Context, runtimeIDs []string, bootID string) error
	MarkRuntimesOffline(ctx context.Context, ownerUserID string, runtimeIDs []string) error
	MarkStaleRuntimesOffline(ctx context.Context, olderThan time.Time) (int64, error)
}

var (
	_ DaemonRuntimeStore = (*PostgresDaemonRuntimeStore)(nil)
	_ DaemonRuntimeStore = (*MemoryDaemonRuntimeStore)(nil)
)

// ============================================================================
// PostgreSQL DaemonRuntimeStore
// ============================================================================

type PostgresDaemonRuntimeStore struct {
	db        *gorm.DB
	nowFunc   func() time.Time
	flushMu   sync.Mutex
	lastFlush map[string]time.Time
}

func NewPostgresDaemonRuntimeStore(db *gorm.DB) (*PostgresDaemonRuntimeStore, error) {
	if db == nil {
		return nil, errors.New("postgres db is nil")
	}
	s := &PostgresDaemonRuntimeStore{
		db:        db,
		lastFlush: make(map[string]time.Time),
	}
	if err := s.migrate(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *PostgresDaemonRuntimeStore) now() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *PostgresDaemonRuntimeStore) migrate() error {
	return s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", pgDaemonRuntimesMigrationLockID).Error; err != nil {
			return fmt.Errorf("acquire daemon_runtime_bindings migration lock: %w", err)
		}
		if err := tx.Exec(daemonRuntimesDDL).Error; err != nil {
			return fmt.Errorf("migrate daemon_runtime_bindings: %w", err)
		}
		return nil
	})
}

func (s *PostgresDaemonRuntimeStore) UpsertRuntimeBinding(ctx context.Context, rec DaemonRuntimeRecord) error {
	rec.RuntimeID = strings.TrimSpace(rec.RuntimeID)
	rec.OwnerUserID = strings.TrimSpace(rec.OwnerUserID)
	if rec.RuntimeID == "" {
		return errors.New("runtime_id is required")
	}
	if strings.TrimSpace(rec.CapabilitiesJSON) == "" {
		rec.CapabilitiesJSON = "[]"
	}
	if strings.TrimSpace(rec.Status) == "" {
		rec.Status = "online"
	}
	now := s.now()
	rec.LastSeenAt = now
	rec.UpdatedAt = now
	res := s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "runtime_id"}},
		Where: clause.Where{
			Exprs: []clause.Expression{
				gorm.Expr("daemon_runtime_bindings.owner_user_id = EXCLUDED.owner_user_id OR daemon_runtime_bindings.owner_user_id = ''"),
			},
		},
		DoUpdates: clause.AssignmentColumns([]string{
			"owner_user_id", "daemon_id", "agent_id", "platform", "boot_id",
			"capabilities_json", "status", "last_seen_at", "updated_at",
		}),
	}).Create(&rec)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrRuntimeOwnershipConflict
	}
	if aid := strings.TrimSpace(rec.AgentID); aid != "" {
		if err := s.UpsertAgentBinding(ctx, AgentRuntimeBinding{
			AgentID:     aid,
			OwnerUserID: rec.OwnerUserID,
			RuntimeID:   rec.RuntimeID,
			DaemonID:    rec.DaemonID,
			Platform:    rec.Platform,
		}); err != nil && !errors.Is(err, ErrRuntimeOwnershipConflict) {
			return err
		}
	}
	return nil
}

func (s *PostgresDaemonRuntimeStore) UpsertAgentBinding(ctx context.Context, rec AgentRuntimeBinding) error {
	rec.AgentID = strings.TrimSpace(rec.AgentID)
	rec.OwnerUserID = strings.TrimSpace(rec.OwnerUserID)
	rec.RuntimeID = strings.TrimSpace(rec.RuntimeID)
	if rec.AgentID == "" || rec.RuntimeID == "" {
		return errors.New("agent_id and runtime_id are required")
	}
	if strings.TrimSpace(rec.DaemonID) == "" {
		if idx := strings.Index(rec.RuntimeID, ":"); idx > 0 {
			rec.DaemonID = rec.RuntimeID[:idx]
		}
	}
	rec.Platform = strings.ToLower(strings.TrimSpace(rec.Platform))
	rec.UpdatedAt = s.now()
	res := s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "agent_id"}},
		Where: clause.Where{
			Exprs: []clause.Expression{
				gorm.Expr("daemon_agent_runtime_bindings.owner_user_id = EXCLUDED.owner_user_id OR daemon_agent_runtime_bindings.owner_user_id = ''"),
			},
		},
		DoUpdates: clause.AssignmentColumns([]string{
			"owner_user_id", "runtime_id", "daemon_id", "platform", "workspace_id", "updated_at",
		}),
	}).Create(&rec)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrRuntimeOwnershipConflict
	}
	return nil
}

func (s *PostgresDaemonRuntimeStore) GetAgentBinding(ctx context.Context, agentID string) (AgentRuntimeBinding, bool, error) {
	agentID = strings.TrimSpace(agentID)
	if agentID == "" {
		return AgentRuntimeBinding{}, false, nil
	}
	var rec AgentRuntimeBinding
	err := s.db.WithContext(ctx).Where("agent_id = ?", agentID).First(&rec).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return AgentRuntimeBinding{}, false, nil
	}
	if err != nil {
		return AgentRuntimeBinding{}, false, err
	}
	return rec, true, nil
}

func (s *PostgresDaemonRuntimeStore) ListAgentBindingsByRuntime(ctx context.Context, runtimeID string) ([]AgentRuntimeBinding, error) {
	runtimeID = strings.TrimSpace(runtimeID)
	if runtimeID == "" {
		return nil, nil
	}
	var rows []AgentRuntimeBinding
	if err := s.db.WithContext(ctx).Where("runtime_id = ?", runtimeID).Order("agent_id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *PostgresDaemonRuntimeStore) ListAgentBindingsByOwner(ctx context.Context, ownerUserID string) ([]AgentRuntimeBinding, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	if ownerUserID == "" {
		return nil, nil
	}
	var rows []AgentRuntimeBinding
	if err := s.db.WithContext(ctx).Where("owner_user_id = ?", ownerUserID).Order("agent_id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *PostgresDaemonRuntimeStore) ListAllAgentBindings(ctx context.Context) ([]AgentRuntimeBinding, error) {
	var rows []AgentRuntimeBinding
	if err := s.db.WithContext(ctx).Order("agent_id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *PostgresDaemonRuntimeStore) GetRuntimeByID(ctx context.Context, runtimeID string) (DaemonRuntimeRecord, bool, error) {
	runtimeID = strings.TrimSpace(runtimeID)
	if runtimeID == "" {
		return DaemonRuntimeRecord{}, false, nil
	}
	var rec DaemonRuntimeRecord
	err := s.db.WithContext(ctx).Where("runtime_id = ?", runtimeID).First(&rec).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return DaemonRuntimeRecord{}, false, nil
	}
	if err != nil {
		return DaemonRuntimeRecord{}, false, err
	}
	return rec, true, nil
}

func (s *PostgresDaemonRuntimeStore) GetRuntimeByAgentID(ctx context.Context, agentID string) (DaemonRuntimeRecord, bool, error) {
	agentID = strings.TrimSpace(agentID)
	if agentID == "" {
		return DaemonRuntimeRecord{}, false, nil
	}
	if binding, ok, err := s.GetAgentBinding(ctx, agentID); err == nil && ok && binding.RuntimeID != "" {
		if rtRec, rtOK, rtErr := s.GetRuntimeByID(ctx, binding.RuntimeID); rtErr == nil && rtOK {
			rtRec.AgentID = binding.AgentID
			return rtRec, true, nil
		}
		return DaemonRuntimeRecord{
			RuntimeID:   binding.RuntimeID,
			OwnerUserID: binding.OwnerUserID,
			DaemonID:    binding.DaemonID,
			AgentID:     binding.AgentID,
			Platform:    binding.Platform,
			UpdatedAt:   binding.UpdatedAt,
		}, true, nil
	}
	var rec DaemonRuntimeRecord
	err := s.db.WithContext(ctx).
		Where("agent_id = ?", agentID).
		Order("updated_at DESC").
		First(&rec).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return DaemonRuntimeRecord{}, false, nil
	}
	if err != nil {
		return DaemonRuntimeRecord{}, false, err
	}
	return rec, true, nil
}

func (s *PostgresDaemonRuntimeStore) ListRuntimesByOwner(ctx context.Context, ownerUserID string) ([]DaemonRuntimeRecord, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	if ownerUserID == "" {
		return nil, nil
	}
	var rows []DaemonRuntimeRecord
	if err := s.db.WithContext(ctx).
		Where("owner_user_id = ?", ownerUserID).
		Order("runtime_id ASC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// TouchRuntimeHeartbeat throttles DB last_seen_at writes to once per 60s per runtime
// (matching team's runtimeHeartbeatDBFlushInterval) while Redis serves the hot path.
func (s *PostgresDaemonRuntimeStore) TouchRuntimeHeartbeat(ctx context.Context, runtimeIDs []string, bootID string) error {
	now := s.now()
	var due []string
	s.flushMu.Lock()
	for _, raw := range runtimeIDs {
		rt := strings.TrimSpace(raw)
		if rt == "" {
			continue
		}
		if last, ok := s.lastFlush[rt]; !ok || now.Sub(last) >= runtimeHeartbeatDBFlushInterval {
			s.lastFlush[rt] = now
			due = append(due, rt)
		}
	}
	s.flushMu.Unlock()
	if len(due) == 0 {
		return nil
	}
	updates := map[string]any{
		"status":       "online",
		"last_seen_at": now,
		"updated_at":   now,
	}
	// Never overwrite an authoritative boot_id persisted by /daemon/register with a potentially stale heartbeat.
	if b := strings.TrimSpace(bootID); b != "" {
		updates["boot_id"] = gorm.Expr("CASE WHEN boot_id = '' THEN ? ELSE boot_id END", b)
	}
	return s.db.WithContext(ctx).
		Model(&DaemonRuntimeRecord{}).
		Where("runtime_id IN ?", due).
		Updates(updates).Error
}

func (s *PostgresDaemonRuntimeStore) MarkRuntimesOffline(ctx context.Context, ownerUserID string, runtimeIDs []string) error {
	unique := dedupeNonEmptyIDs(runtimeIDs...)
	if len(unique) == 0 {
		return nil
	}
	now := s.now()
	s.flushMu.Lock()
	for _, rt := range unique {
		delete(s.lastFlush, rt)
	}
	s.flushMu.Unlock()
	q := s.db.WithContext(ctx).
		Model(&DaemonRuntimeRecord{}).
		Where("runtime_id IN ?", unique)
	if owner := strings.TrimSpace(ownerUserID); owner != "" {
		q = q.Where("owner_user_id = ?", owner)
	}
	return q.Updates(map[string]any{
		"status":     "offline",
		"updated_at": now,
	}).Error
}

func (s *PostgresDaemonRuntimeStore) MarkStaleRuntimesOffline(ctx context.Context, olderThan time.Time) (int64, error) {
	now := s.now()
	res := s.db.WithContext(ctx).
		Model(&DaemonRuntimeRecord{}).
		Where("status = ? AND last_seen_at < ?", "online", olderThan.UTC()).
		Updates(map[string]any{
			"status":     "offline",
			"updated_at": now,
		})
	return res.RowsAffected, res.Error
}

// ============================================================================
// In-Memory DaemonRuntimeStore
// ============================================================================

type MemoryDaemonRuntimeStore struct {
	mu      sync.RWMutex
	byRT    map[string]DaemonRuntimeRecord
	byAgent map[string]AgentRuntimeBinding
	nowFunc func() time.Time
}

func NewMemoryDaemonRuntimeStore() *MemoryDaemonRuntimeStore {
	return &MemoryDaemonRuntimeStore{
		byRT:    make(map[string]DaemonRuntimeRecord),
		byAgent: make(map[string]AgentRuntimeBinding),
	}
}

func (s *MemoryDaemonRuntimeStore) now() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *MemoryDaemonRuntimeStore) UpsertRuntimeBinding(_ context.Context, rec DaemonRuntimeRecord) error {
	rec.RuntimeID = strings.TrimSpace(rec.RuntimeID)
	rec.OwnerUserID = strings.TrimSpace(rec.OwnerUserID)
	if rec.RuntimeID == "" {
		return errors.New("runtime_id is required")
	}
	if strings.TrimSpace(rec.CapabilitiesJSON) == "" {
		rec.CapabilitiesJSON = "[]"
	}
	if strings.TrimSpace(rec.Status) == "" {
		rec.Status = "online"
	}
	now := s.now()
	rec.LastSeenAt = now
	rec.UpdatedAt = now
	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.byRT[rec.RuntimeID]; ok {
		existingOwner := strings.TrimSpace(existing.OwnerUserID)
		if existingOwner != "" && existingOwner != rec.OwnerUserID {
			return ErrRuntimeOwnershipConflict
		}
	}
	s.byRT[rec.RuntimeID] = rec
	if aid := strings.TrimSpace(rec.AgentID); aid != "" {
		if existingAgent, ok := s.byAgent[aid]; !ok || strings.TrimSpace(existingAgent.OwnerUserID) == "" || existingAgent.OwnerUserID == rec.OwnerUserID {
			s.byAgent[aid] = AgentRuntimeBinding{
				AgentID:     aid,
				OwnerUserID: rec.OwnerUserID,
				RuntimeID:   rec.RuntimeID,
				DaemonID:    rec.DaemonID,
				Platform:    strings.ToLower(strings.TrimSpace(rec.Platform)),
				UpdatedAt:   now,
			}
		}
	}
	return nil
}

func (s *MemoryDaemonRuntimeStore) UpsertAgentBinding(_ context.Context, rec AgentRuntimeBinding) error {
	rec.AgentID = strings.TrimSpace(rec.AgentID)
	rec.OwnerUserID = strings.TrimSpace(rec.OwnerUserID)
	rec.RuntimeID = strings.TrimSpace(rec.RuntimeID)
	if rec.AgentID == "" || rec.RuntimeID == "" {
		return errors.New("agent_id and runtime_id are required")
	}
	if strings.TrimSpace(rec.DaemonID) == "" {
		if idx := strings.Index(rec.RuntimeID, ":"); idx > 0 {
			rec.DaemonID = rec.RuntimeID[:idx]
		}
	}
	rec.Platform = strings.ToLower(strings.TrimSpace(rec.Platform))
	rec.UpdatedAt = s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.byAgent[rec.AgentID]; ok {
		existingOwner := strings.TrimSpace(existing.OwnerUserID)
		if existingOwner != "" && existingOwner != rec.OwnerUserID {
			return ErrRuntimeOwnershipConflict
		}
	}
	s.byAgent[rec.AgentID] = rec
	return nil
}

func (s *MemoryDaemonRuntimeStore) GetAgentBinding(_ context.Context, agentID string) (AgentRuntimeBinding, bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	rec, ok := s.byAgent[strings.TrimSpace(agentID)]
	return rec, ok, nil
}

func (s *MemoryDaemonRuntimeStore) ListAgentBindingsByRuntime(_ context.Context, runtimeID string) ([]AgentRuntimeBinding, error) {
	rt := strings.TrimSpace(runtimeID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []AgentRuntimeBinding
	for _, b := range s.byAgent {
		if b.RuntimeID == rt {
			out = append(out, b)
		}
	}
	return out, nil
}

func (s *MemoryDaemonRuntimeStore) ListAgentBindingsByOwner(_ context.Context, ownerUserID string) ([]AgentRuntimeBinding, error) {
	owner := strings.TrimSpace(ownerUserID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []AgentRuntimeBinding
	for _, b := range s.byAgent {
		if b.OwnerUserID == owner {
			out = append(out, b)
		}
	}
	return out, nil
}

func (s *MemoryDaemonRuntimeStore) ListAllAgentBindings(_ context.Context) ([]AgentRuntimeBinding, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]AgentRuntimeBinding, 0, len(s.byAgent))
	for _, b := range s.byAgent {
		out = append(out, b)
	}
	return out, nil
}

func (s *MemoryDaemonRuntimeStore) GetRuntimeByID(_ context.Context, runtimeID string) (DaemonRuntimeRecord, bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	rec, ok := s.byRT[strings.TrimSpace(runtimeID)]
	return rec, ok, nil
}

func (s *MemoryDaemonRuntimeStore) GetRuntimeByAgentID(_ context.Context, agentID string) (DaemonRuntimeRecord, bool, error) {
	agentID = strings.TrimSpace(agentID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	if b, ok := s.byAgent[agentID]; ok && b.RuntimeID != "" {
		if rtRec, rtOK := s.byRT[b.RuntimeID]; rtOK {
			rtRec.AgentID = b.AgentID
			return rtRec, true, nil
		}
		return DaemonRuntimeRecord{
			RuntimeID:   b.RuntimeID,
			OwnerUserID: b.OwnerUserID,
			DaemonID:    b.DaemonID,
			AgentID:     b.AgentID,
			Platform:    b.Platform,
			UpdatedAt:   b.UpdatedAt,
		}, true, nil
	}
	var best DaemonRuntimeRecord
	found := false
	for _, rec := range s.byRT {
		if rec.AgentID == agentID && (!found || rec.UpdatedAt.After(best.UpdatedAt)) {
			best = rec
			found = true
		}
	}
	return best, found, nil
}

func (s *MemoryDaemonRuntimeStore) ListRuntimesByOwner(_ context.Context, ownerUserID string) ([]DaemonRuntimeRecord, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []DaemonRuntimeRecord
	for _, rec := range s.byRT {
		if rec.OwnerUserID == ownerUserID {
			out = append(out, rec)
		}
	}
	return out, nil
}

func (s *MemoryDaemonRuntimeStore) TouchRuntimeHeartbeat(_ context.Context, runtimeIDs []string, bootID string) error {
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, raw := range runtimeIDs {
		rt := strings.TrimSpace(raw)
		if rec, ok := s.byRT[rt]; ok {
			rec.Status = "online"
			rec.LastSeenAt = now
			rec.UpdatedAt = now
			if b := strings.TrimSpace(bootID); b != "" && strings.TrimSpace(rec.BootID) == "" {
				rec.BootID = b
			}
			s.byRT[rt] = rec
		}
	}
	return nil
}

func (s *MemoryDaemonRuntimeStore) MarkRuntimesOffline(_ context.Context, ownerUserID string, runtimeIDs []string) error {
	now := s.now()
	ownerUserID = strings.TrimSpace(ownerUserID)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, raw := range runtimeIDs {
		rt := strings.TrimSpace(raw)
		if rec, ok := s.byRT[rt]; ok {
			if ownerUserID != "" && rec.OwnerUserID != ownerUserID {
				continue
			}
			rec.Status = "offline"
			rec.UpdatedAt = now
			s.byRT[rt] = rec
		}
	}
	return nil
}

func (s *MemoryDaemonRuntimeStore) MarkStaleRuntimesOffline(_ context.Context, olderThan time.Time) (int64, error) {
	cutoff := olderThan.UTC()
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	var count int64
	for rt, rec := range s.byRT {
		if rec.Status == "online" && rec.LastSeenAt.Before(cutoff) {
			rec.Status = "offline"
			rec.UpdatedAt = now
			s.byRT[rt] = rec
			count++
		}
	}
	return count, nil
}
