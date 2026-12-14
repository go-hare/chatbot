package dao

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const pgDaemonTasksMigrationLockID int64 = 70421006

const (
	DaemonTaskStatusQueued     = "queued"
	DaemonTaskStatusRunning    = "running"
	DaemonTaskStatusCancelling = "cancelling"
	DaemonTaskStatusSucceeded  = "succeeded"
	DaemonTaskStatusFailed     = "failed"
	DaemonTaskStatusCancelled  = "cancelled"

	DaemonSupplementStatusPending = "pending"
	DaemonSupplementStatusClaimed = "claimed"
)

const daemonTasksDDL = `
CREATE TABLE IF NOT EXISTS daemon_running_tasks (
    task_id TEXT PRIMARY KEY,
    runtime_id TEXT NOT NULL,
    daemon_id TEXT NOT NULL DEFAULT '',
    boot_id TEXT NOT NULL DEFAULT '',
    agent_id TEXT NOT NULL DEFAULT '',
    agent_name TEXT NOT NULL DEFAULT '',
    owner_user_id TEXT NOT NULL DEFAULT '',
    actor_id TEXT NOT NULL DEFAULT '',
    request_id TEXT NOT NULL DEFAULT '',
    workspace_id TEXT NOT NULL DEFAULT '',
    group_id TEXT NOT NULL DEFAULT '',
    message_id TEXT NOT NULL DEFAULT '',
    is_owner_turn BOOLEAN NOT NULL DEFAULT FALSE,
    tool_details_visibility TEXT NOT NULL DEFAULT '',
    event_topics_json TEXT NOT NULL DEFAULT '[]',
    is_private_event BOOLEAN NOT NULL DEFAULT FALSE,
    task_payload_json TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'running',
    text_buf TEXT NOT NULL DEFAULT '',
    reasoning_buf TEXT NOT NULL DEFAULT '',
    parts_json TEXT NOT NULL DEFAULT '[]',
    session_id TEXT NOT NULL DEFAULT '',
    handoff_depth INTEGER NOT NULL DEFAULT 0,
    cancel_requested_at TIMESTAMPTZ,
    last_activity_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS task_payload_json TEXT NOT NULL DEFAULT '';
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_runtime_status
    ON daemon_running_tasks (runtime_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_status_activity
    ON daemon_running_tasks (status, last_activity_at);
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_cancelling
    ON daemon_running_tasks (status, cancel_requested_at);

CREATE TABLE IF NOT EXISTS daemon_task_supplements (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    runtime_id TEXT NOT NULL DEFAULT '',
    group_id TEXT NOT NULL DEFAULT '',
    sender_id TEXT NOT NULL DEFAULT '',
    sender_name TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    claimed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daemon_task_supplements_task_status
    ON daemon_task_supplements (task_id, status, created_at);
`

// DaemonTaskRecord persists the full lifecycle state (queued -> running -> cancelling -> terminal)
// of a daemon task so Gateway restarts, cluster handoffs, WebSocket drops, and retried callbacks
// all converge cleanly without losing queued or in-flight work.
type DaemonTaskRecord struct {
	TaskID                string     `gorm:"column:task_id;primaryKey"`
	RuntimeID             string     `gorm:"column:runtime_id"`
	DaemonID              string     `gorm:"column:daemon_id"`
	BootID                string     `gorm:"column:boot_id"`
	AgentID               string     `gorm:"column:agent_id"`
	AgentName             string     `gorm:"column:agent_name"`
	OwnerUserID           string     `gorm:"column:owner_user_id"`
	ActorID               string     `gorm:"column:actor_id"`
	RequestID             string     `gorm:"column:request_id"`
	WorkspaceID           string     `gorm:"column:workspace_id"`
	GroupID               string     `gorm:"column:group_id"`
	MessageID             string     `gorm:"column:message_id"`
	IsOwnerTurn           bool       `gorm:"column:is_owner_turn"`
	ToolDetailsVisibility string     `gorm:"column:tool_details_visibility"`
	EventTopicsJSON       string     `gorm:"column:event_topics_json"`
	IsPrivateEvent        bool       `gorm:"column:is_private_event"`
	TaskPayloadJSON       string     `gorm:"column:task_payload_json"`
	Status                string     `gorm:"column:status"`
	TextBuf               string     `gorm:"column:text_buf"`
	ReasoningBuf          string     `gorm:"column:reasoning_buf"`
	PartsJSON             string     `gorm:"column:parts_json"`
	SessionID             string     `gorm:"column:session_id"`
	HandoffDepth          int        `gorm:"column:handoff_depth"`
	CancelRequestedAt     *time.Time `gorm:"column:cancel_requested_at"`
	LastActivityAt        time.Time  `gorm:"column:last_activity_at"`
	CreatedAt             time.Time  `gorm:"column:created_at"`
	UpdatedAt             time.Time  `gorm:"column:updated_at"`
}

func (DaemonTaskRecord) TableName() string { return "daemon_running_tasks" }

// DaemonTaskSupplementRecord stores a mid-flight follow-up instruction appended
// to an actively running task.
type DaemonTaskSupplementRecord struct {
	ID         string     `gorm:"column:id;primaryKey"`
	TaskID     string     `gorm:"column:task_id"`
	RuntimeID  string     `gorm:"column:runtime_id"`
	GroupID    string     `gorm:"column:group_id"`
	SenderID   string     `gorm:"column:sender_id"`
	SenderName string     `gorm:"column:sender_name"`
	Prompt     string     `gorm:"column:prompt"`
	Status     string     `gorm:"column:status"`
	ClaimedAt  *time.Time `gorm:"column:claimed_at"`
	CreatedAt  time.Time  `gorm:"column:created_at"`
}

func (DaemonTaskSupplementRecord) TableName() string { return "daemon_task_supplements" }

// IsTerminalDaemonTaskStatus reports whether status represents a settled task.
func IsTerminalDaemonTaskStatus(status string) bool {
	switch status {
	case DaemonTaskStatusSucceeded, DaemonTaskStatusFailed, DaemonTaskStatusCancelled:
		return true
	default:
		return false
	}
}

// IsActiveDaemonTaskStatus reports whether a task is still running or draining cancellation.
func IsActiveDaemonTaskStatus(status string) bool {
	return status == DaemonTaskStatusRunning || status == DaemonTaskStatusCancelling
}

// DaemonTaskStore persists queued, running, cancelling, and recently finalized daemon tasks
// along with mid-flight task supplements.
type DaemonTaskStore interface {
	EnqueueTask(ctx context.Context, rec DaemonTaskRecord) error
	UpsertRunningTask(ctx context.Context, rec DaemonTaskRecord) error
	TransitionTaskRunning(ctx context.Context, taskID, bootID string) (claimed bool, err error)
	GetTask(ctx context.Context, taskID string) (DaemonTaskRecord, bool, error)
	UpdateTaskProgress(ctx context.Context, taskID, textBuf, reasoningBuf, partsJSON, sessionID string) error
	TransitionTaskCancelling(ctx context.Context, taskID string, requestedAt time.Time) (changed bool, existingStatus string, err error)
	TransitionTaskTerminal(ctx context.Context, taskID, finalStatus string) (changed bool, existingStatus string, err error)
	ListQueuedTasksByRuntime(ctx context.Context, runtimeID string, limit int) ([]DaemonTaskRecord, error)
	ListRunningTasksByRuntimes(ctx context.Context, runtimeIDs []string) ([]DaemonTaskRecord, error)
	ListStaleRunningTasks(ctx context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error)
	ListExpiredCancellingTasks(ctx context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error)
	ListStaleQueuedTasks(ctx context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error)
	PruneOldTerminalTasks(ctx context.Context, olderThan time.Time) error

	CreateTaskSupplement(ctx context.Context, rec DaemonTaskSupplementRecord) (DaemonTaskSupplementRecord, error)
	ClaimPendingTaskSupplements(ctx context.Context, taskID string) ([]DaemonTaskSupplementRecord, error)
}

var (
	_ DaemonTaskStore = (*PostgresDaemonTaskStore)(nil)
	_ DaemonTaskStore = (*MemoryDaemonTaskStore)(nil)
)

// ============================================================================
// PostgreSQL DaemonTaskStore
// ============================================================================

type PostgresDaemonTaskStore struct {
	db      *gorm.DB
	nowFunc func() time.Time
}

func NewPostgresDaemonTaskStore(db *gorm.DB) (*PostgresDaemonTaskStore, error) {
	if db == nil {
		return nil, errors.New("postgres db is nil")
	}
	s := &PostgresDaemonTaskStore{db: db}
	if err := s.migrate(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *PostgresDaemonTaskStore) now() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *PostgresDaemonTaskStore) migrate() error {
	return s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", pgDaemonTasksMigrationLockID).Error; err != nil {
			return fmt.Errorf("acquire daemon_running_tasks migration lock: %w", err)
		}
		if err := tx.Exec(daemonTasksDDL).Error; err != nil {
			return fmt.Errorf("migrate daemon_running_tasks: %w", err)
		}
		return nil
	})
}

func normalizeDaemonTaskDefaults(rec *DaemonTaskRecord, defaultStatus string, now time.Time) error {
	rec.TaskID = strings.TrimSpace(rec.TaskID)
	if rec.TaskID == "" {
		return errors.New("task_id is required")
	}
	if rec.Status == "" {
		rec.Status = defaultStatus
	}
	if rec.EventTopicsJSON == "" {
		rec.EventTopicsJSON = "[]"
	}
	if rec.PartsJSON == "" {
		rec.PartsJSON = "[]"
	}
	if rec.CreatedAt.IsZero() {
		rec.CreatedAt = now
	}
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	return nil
}

func (s *PostgresDaemonTaskStore) EnqueueTask(ctx context.Context, rec DaemonTaskRecord) error {
	if err := normalizeDaemonTaskDefaults(&rec, DaemonTaskStatusQueued, s.now()); err != nil {
		return err
	}
	rec.Status = DaemonTaskStatusQueued
	return s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "task_id"}},
		DoNothing: true,
	}).Create(&rec).Error
}

func (s *PostgresDaemonTaskStore) UpsertRunningTask(ctx context.Context, rec DaemonTaskRecord) error {
	if err := normalizeDaemonTaskDefaults(&rec, DaemonTaskStatusRunning, s.now()); err != nil {
		return err
	}
	rec.Status = DaemonTaskStatusRunning
	return s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "task_id"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"runtime_id", "daemon_id", "boot_id", "status", "text_buf", "reasoning_buf",
			"parts_json", "session_id", "last_activity_at", "updated_at",
		}),
	}).Create(&rec).Error
}

func (s *PostgresDaemonTaskStore) TransitionTaskRunning(ctx context.Context, taskID, bootID string) (bool, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return false, nil
	}
	now := s.now()
	updates := map[string]any{
		"status":           DaemonTaskStatusRunning,
		"last_activity_at": now,
		"updated_at":       now,
	}
	if b := strings.TrimSpace(bootID); b != "" {
		updates["boot_id"] = b
	}
	res := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status = ?", taskID, DaemonTaskStatusQueued).
		Updates(updates)
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected > 0, nil
}

func (s *PostgresDaemonTaskStore) GetTask(ctx context.Context, taskID string) (DaemonTaskRecord, bool, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return DaemonTaskRecord{}, false, nil
	}
	var rec DaemonTaskRecord
	err := s.db.WithContext(ctx).Where("task_id = ?", taskID).First(&rec).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return DaemonTaskRecord{}, false, nil
	}
	if err != nil {
		return DaemonTaskRecord{}, false, err
	}
	return rec, true, nil
}

func (s *PostgresDaemonTaskStore) UpdateTaskProgress(ctx context.Context, taskID, textBuf, reasoningBuf, partsJSON, sessionID string) error {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return nil
	}
	now := s.now()
	updates := map[string]any{
		"text_buf":         textBuf,
		"reasoning_buf":    reasoningBuf,
		"parts_json":       partsJSON,
		"last_activity_at": now,
		"updated_at":       now,
	}
	if strings.TrimSpace(sessionID) != "" {
		updates["session_id"] = strings.TrimSpace(sessionID)
	}
	return s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status IN ?", taskID, []string{DaemonTaskStatusRunning, DaemonTaskStatusCancelling}).
		Updates(updates).Error
}

func (s *PostgresDaemonTaskStore) TransitionTaskCancelling(ctx context.Context, taskID string, requestedAt time.Time) (bool, string, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return false, "", errors.New("task_id is required")
	}
	ts := requestedAt.UTC()
	if ts.IsZero() {
		ts = s.now()
	}
	res := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status = ?", taskID, DaemonTaskStatusRunning).
		Updates(map[string]any{
			"status":              DaemonTaskStatusCancelling,
			"cancel_requested_at": ts,
			"updated_at":          ts,
		})
	if res.Error != nil {
		return false, "", res.Error
	}
	if res.RowsAffected > 0 {
		return true, DaemonTaskStatusCancelling, nil
	}
	existing, ok, err := s.GetTask(ctx, taskID)
	if err != nil || !ok {
		return false, "", err
	}
	return false, existing.Status, nil
}

func (s *PostgresDaemonTaskStore) TransitionTaskTerminal(ctx context.Context, taskID, finalStatus string) (bool, string, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" || !IsTerminalDaemonTaskStatus(finalStatus) {
		return false, "", errors.New("invalid task terminal transition")
	}
	now := s.now()
	res := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status IN ?", taskID, []string{DaemonTaskStatusQueued, DaemonTaskStatusRunning, DaemonTaskStatusCancelling}).
		Updates(map[string]any{
			"status":     finalStatus,
			"updated_at": now,
		})
	if res.Error != nil {
		return false, "", res.Error
	}
	if res.RowsAffected > 0 {
		return true, finalStatus, nil
	}
	existing, ok, err := s.GetTask(ctx, taskID)
	if err != nil || !ok {
		return false, "", err
	}
	return false, existing.Status, nil
}

func (s *PostgresDaemonTaskStore) ListQueuedTasksByRuntime(ctx context.Context, runtimeID string, limit int) ([]DaemonTaskRecord, error) {
	runtimeID = strings.TrimSpace(runtimeID)
	if runtimeID == "" {
		return nil, nil
	}
	if limit <= 0 {
		limit = 50
	}
	var rows []DaemonTaskRecord
	if err := s.db.WithContext(ctx).
		Where("runtime_id = ? AND status = ?", runtimeID, DaemonTaskStatusQueued).
		Order("created_at ASC").
		Limit(limit).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *PostgresDaemonTaskStore) ListRunningTasksByRuntimes(ctx context.Context, runtimeIDs []string) ([]DaemonTaskRecord, error) {
	unique := dedupeNonEmptyIDs(runtimeIDs...)
	if len(unique) == 0 {
		return nil, nil
	}
	var rows []DaemonTaskRecord
	if err := s.db.WithContext(ctx).
		Where("runtime_id IN ? AND status IN ?", unique, []string{DaemonTaskStatusRunning, DaemonTaskStatusCancelling}).
		Order("created_at ASC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *PostgresDaemonTaskStore) ListStaleRunningTasks(ctx context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error) {
	if limit <= 0 {
		limit = 100
	}
	var rows []DaemonTaskRecord
	if err := s.db.WithContext(ctx).
		Where("status = ? AND last_activity_at < ?", DaemonTaskStatusRunning, olderThan.UTC()).
		Order("last_activity_at ASC").
		Limit(limit).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *PostgresDaemonTaskStore) ListExpiredCancellingTasks(ctx context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error) {
	if limit <= 0 {
		limit = 100
	}
	var rows []DaemonTaskRecord
	if err := s.db.WithContext(ctx).
		Where("status = ? AND cancel_requested_at IS NOT NULL AND cancel_requested_at < ?", DaemonTaskStatusCancelling, olderThan.UTC()).
		Order("cancel_requested_at ASC").
		Limit(limit).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *PostgresDaemonTaskStore) ListStaleQueuedTasks(ctx context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error) {
	if limit <= 0 {
		limit = 100
	}
	var rows []DaemonTaskRecord
	if err := s.db.WithContext(ctx).
		Where("status = ? AND created_at < ?", DaemonTaskStatusQueued, olderThan.UTC()).
		Order("created_at ASC").
		Limit(limit).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *PostgresDaemonTaskStore) PruneOldTerminalTasks(ctx context.Context, olderThan time.Time) error {
	cutoff := olderThan.UTC()
	if err := s.db.WithContext(ctx).
		Where("created_at < ? AND status = ?", cutoff, DaemonSupplementStatusClaimed).
		Delete(&DaemonTaskSupplementRecord{}).Error; err != nil {
		return err
	}
	return s.db.WithContext(ctx).
		Where("status IN ? AND updated_at < ?", []string{DaemonTaskStatusSucceeded, DaemonTaskStatusFailed, DaemonTaskStatusCancelled}, cutoff).
		Delete(&DaemonTaskRecord{}).Error
}

func (s *PostgresDaemonTaskStore) CreateTaskSupplement(ctx context.Context, rec DaemonTaskSupplementRecord) (DaemonTaskSupplementRecord, error) {
	rec.TaskID = strings.TrimSpace(rec.TaskID)
	rec.Prompt = strings.TrimSpace(rec.Prompt)
	if rec.TaskID == "" || rec.Prompt == "" {
		return DaemonTaskSupplementRecord{}, errors.New("task_id and prompt are required")
	}
	if strings.TrimSpace(rec.ID) == "" {
		rec.ID = "sup-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	}
	rec.Status = DaemonSupplementStatusPending
	if rec.CreatedAt.IsZero() {
		rec.CreatedAt = s.now()
	}
	if err := s.db.WithContext(ctx).Create(&rec).Error; err != nil {
		return DaemonTaskSupplementRecord{}, err
	}
	return rec, nil
}

func (s *PostgresDaemonTaskStore) ClaimPendingTaskSupplements(ctx context.Context, taskID string) ([]DaemonTaskSupplementRecord, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return nil, nil
	}
	var claimed []DaemonTaskSupplementRecord
	now := s.now()
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.
			Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Where("task_id = ? AND status = ?", taskID, DaemonSupplementStatusPending).
			Order("created_at ASC").
			Find(&claimed).Error; err != nil {
			return err
		}
		if len(claimed) == 0 {
			return nil
		}
		ids := make([]string, 0, len(claimed))
		for i := range claimed {
			claimed[i].Status = DaemonSupplementStatusClaimed
			claimed[i].ClaimedAt = &now
			ids = append(ids, claimed[i].ID)
		}
		return tx.Model(&DaemonTaskSupplementRecord{}).
			Where("id IN ?", ids).
			Updates(map[string]any{
				"status":     DaemonSupplementStatusClaimed,
				"claimed_at": now,
			}).Error
	})
	if err != nil {
		return nil, err
	}
	return claimed, nil
}

// ============================================================================
// In-Memory DaemonTaskStore (for tests and memory-only mode)
// ============================================================================

type MemoryDaemonTaskStore struct {
	mu          sync.RWMutex
	rows        map[string]DaemonTaskRecord
	supplements map[string][]DaemonTaskSupplementRecord
	nowFunc     func() time.Time
}

func NewMemoryDaemonTaskStore() *MemoryDaemonTaskStore {
	return &MemoryDaemonTaskStore{
		rows:        make(map[string]DaemonTaskRecord),
		supplements: make(map[string][]DaemonTaskSupplementRecord),
	}
}

func (s *MemoryDaemonTaskStore) now() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *MemoryDaemonTaskStore) EnqueueTask(_ context.Context, rec DaemonTaskRecord) error {
	if err := normalizeDaemonTaskDefaults(&rec, DaemonTaskStatusQueued, s.now()); err != nil {
		return err
	}
	rec.Status = DaemonTaskStatusQueued
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.rows[rec.TaskID]; exists {
		return nil
	}
	s.rows[rec.TaskID] = rec
	return nil
}

func (s *MemoryDaemonTaskStore) UpsertRunningTask(_ context.Context, rec DaemonTaskRecord) error {
	if err := normalizeDaemonTaskDefaults(&rec, DaemonTaskStatusRunning, s.now()); err != nil {
		return err
	}
	rec.Status = DaemonTaskStatusRunning
	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.rows[rec.TaskID]; ok {
		rec.CreatedAt = existing.CreatedAt
		if rec.TaskPayloadJSON == "" {
			rec.TaskPayloadJSON = existing.TaskPayloadJSON
		}
		if existing.Status != DaemonTaskStatusQueued {
			rec.Status = existing.Status
		}
	}
	s.rows[rec.TaskID] = rec
	return nil
}

func (s *MemoryDaemonTaskStore) TransitionTaskRunning(_ context.Context, taskID, bootID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimSpace(taskID)
	rec, ok := s.rows[id]
	if !ok || rec.Status != DaemonTaskStatusQueued {
		return false, nil
	}
	now := s.now()
	rec.Status = DaemonTaskStatusRunning
	if b := strings.TrimSpace(bootID); b != "" {
		rec.BootID = b
	}
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	s.rows[id] = rec
	return true, nil
}

func (s *MemoryDaemonTaskStore) GetTask(_ context.Context, taskID string) (DaemonTaskRecord, bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	rec, ok := s.rows[strings.TrimSpace(taskID)]
	return rec, ok, nil
}

func (s *MemoryDaemonTaskStore) UpdateTaskProgress(_ context.Context, taskID, textBuf, reasoningBuf, partsJSON, sessionID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimSpace(taskID)
	rec, ok := s.rows[id]
	if !ok || !IsActiveDaemonTaskStatus(rec.Status) {
		return nil
	}
	now := s.now()
	rec.TextBuf = textBuf
	rec.ReasoningBuf = reasoningBuf
	rec.PartsJSON = partsJSON
	if strings.TrimSpace(sessionID) != "" {
		rec.SessionID = strings.TrimSpace(sessionID)
	}
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	s.rows[id] = rec
	return nil
}

func (s *MemoryDaemonTaskStore) TransitionTaskCancelling(_ context.Context, taskID string, requestedAt time.Time) (bool, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimSpace(taskID)
	rec, ok := s.rows[id]
	if !ok {
		return false, "", nil
	}
	if rec.Status != DaemonTaskStatusRunning {
		return false, rec.Status, nil
	}
	ts := requestedAt.UTC()
	if ts.IsZero() {
		ts = s.now()
	}
	rec.Status = DaemonTaskStatusCancelling
	rec.CancelRequestedAt = &ts
	rec.UpdatedAt = ts
	s.rows[id] = rec
	return true, DaemonTaskStatusCancelling, nil
}

func (s *MemoryDaemonTaskStore) TransitionTaskTerminal(_ context.Context, taskID, finalStatus string) (bool, string, error) {
	if !IsTerminalDaemonTaskStatus(finalStatus) {
		return false, "", errors.New("invalid task terminal transition")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimSpace(taskID)
	rec, ok := s.rows[id]
	if !ok {
		return false, "", nil
	}
	if IsTerminalDaemonTaskStatus(rec.Status) {
		return false, rec.Status, nil
	}
	rec.Status = finalStatus
	rec.UpdatedAt = s.now()
	s.rows[id] = rec
	return true, finalStatus, nil
}

func (s *MemoryDaemonTaskStore) ListQueuedTasksByRuntime(_ context.Context, runtimeID string, limit int) ([]DaemonTaskRecord, error) {
	rt := strings.TrimSpace(runtimeID)
	if rt == "" {
		return nil, nil
	}
	if limit <= 0 {
		limit = 50
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []DaemonTaskRecord
	for _, rec := range s.rows {
		if rec.RuntimeID == rt && rec.Status == DaemonTaskStatusQueued {
			out = append(out, rec)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (s *MemoryDaemonTaskStore) ListRunningTasksByRuntimes(_ context.Context, runtimeIDs []string) ([]DaemonTaskRecord, error) {
	wanted := make(map[string]struct{}, len(runtimeIDs))
	for _, rt := range runtimeIDs {
		if trimmed := strings.TrimSpace(rt); trimmed != "" {
			wanted[trimmed] = struct{}{}
		}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []DaemonTaskRecord
	for _, rec := range s.rows {
		if !IsActiveDaemonTaskStatus(rec.Status) {
			continue
		}
		if _, ok := wanted[rec.RuntimeID]; ok {
			out = append(out, rec)
		}
	}
	return out, nil
}

func (s *MemoryDaemonTaskStore) ListStaleRunningTasks(_ context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error) {
	if limit <= 0 {
		limit = 100
	}
	cutoff := olderThan.UTC()
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []DaemonTaskRecord
	for _, rec := range s.rows {
		if rec.Status == DaemonTaskStatusRunning && rec.LastActivityAt.Before(cutoff) {
			out = append(out, rec)
			if len(out) >= limit {
				break
			}
		}
	}
	return out, nil
}

func (s *MemoryDaemonTaskStore) ListExpiredCancellingTasks(_ context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error) {
	if limit <= 0 {
		limit = 100
	}
	cutoff := olderThan.UTC()
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []DaemonTaskRecord
	for _, rec := range s.rows {
		if rec.Status == DaemonTaskStatusCancelling && rec.CancelRequestedAt != nil && rec.CancelRequestedAt.Before(cutoff) {
			out = append(out, rec)
			if len(out) >= limit {
				break
			}
		}
	}
	return out, nil
}

func (s *MemoryDaemonTaskStore) ListStaleQueuedTasks(_ context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error) {
	if limit <= 0 {
		limit = 100
	}
	cutoff := olderThan.UTC()
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []DaemonTaskRecord
	for _, rec := range s.rows {
		if rec.Status == DaemonTaskStatusQueued && rec.CreatedAt.Before(cutoff) {
			out = append(out, rec)
			if len(out) >= limit {
				break
			}
		}
	}
	return out, nil
}

func (s *MemoryDaemonTaskStore) PruneOldTerminalTasks(_ context.Context, olderThan time.Time) error {
	cutoff := olderThan.UTC()
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, rec := range s.rows {
		if IsTerminalDaemonTaskStatus(rec.Status) && rec.UpdatedAt.Before(cutoff) {
			delete(s.rows, id)
		}
	}
	for taskID, list := range s.supplements {
		kept := list[:0]
		for _, sup := range list {
			if sup.Status == DaemonSupplementStatusClaimed && sup.CreatedAt.Before(cutoff) {
				continue
			}
			kept = append(kept, sup)
		}
		if len(kept) == 0 {
			delete(s.supplements, taskID)
		} else {
			s.supplements[taskID] = kept
		}
	}
	return nil
}

func (s *MemoryDaemonTaskStore) CreateTaskSupplement(_ context.Context, rec DaemonTaskSupplementRecord) (DaemonTaskSupplementRecord, error) {
	rec.TaskID = strings.TrimSpace(rec.TaskID)
	rec.Prompt = strings.TrimSpace(rec.Prompt)
	if rec.TaskID == "" || rec.Prompt == "" {
		return DaemonTaskSupplementRecord{}, errors.New("task_id and prompt are required")
	}
	if strings.TrimSpace(rec.ID) == "" {
		rec.ID = "sup-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	}
	rec.Status = DaemonSupplementStatusPending
	if rec.CreatedAt.IsZero() {
		rec.CreatedAt = s.now()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.supplements[rec.TaskID] = append(s.supplements[rec.TaskID], rec)
	return rec, nil
}

func (s *MemoryDaemonTaskStore) ClaimPendingTaskSupplements(_ context.Context, taskID string) ([]DaemonTaskSupplementRecord, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return nil, nil
	}
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	list := s.supplements[taskID]
	var out []DaemonTaskSupplementRecord
	for i := range list {
		if list[i].Status == DaemonSupplementStatusPending {
			list[i].Status = DaemonSupplementStatusClaimed
			list[i].ClaimedAt = &now
			out = append(out, list[i])
		}
	}
	s.supplements[taskID] = list
	return out, nil
}
