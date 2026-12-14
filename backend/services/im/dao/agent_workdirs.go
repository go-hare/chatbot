package dao

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"chatbot/backend/pkg/errno"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const pgAgentWorkdirsMigrationLockID int64 = 70421005

const agentWorkdirsDDL = `
CREATE TABLE IF NOT EXISTS agent_workdirs (
    agent_id TEXT PRIMARY KEY,
    workdir TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);
`

// AgentWorkdirStore persists per-agent local execution directory overrides.
type AgentWorkdirStore interface {
	SetAgentWorkdir(ctx context.Context, agentID, workdir, actorID string) error
	GetWorkdirsByAgentIDs(ctx context.Context, agentIDs []string) (map[string]string, error)
	GetWorkdirByAgentID(ctx context.Context, agentID string) (string, error)
}

type agentWorkdirRow struct {
	AgentID   string `gorm:"column:agent_id;primaryKey"`
	Workdir   string `gorm:"column:workdir"`
	UpdatedBy string `gorm:"column:updated_by"`
	UpdatedAt string `gorm:"column:updated_at"`
}

func (agentWorkdirRow) TableName() string { return "agent_workdirs" }

var (
	_ AgentWorkdirStore = (*PostgresAgentWorkdirStore)(nil)
	_ AgentWorkdirStore = (*MemoryAgentWorkdirStore)(nil)
)

// ============================================================================
// PostgreSQL AgentWorkdirStore
// ============================================================================

type PostgresAgentWorkdirStore struct {
	db      *gorm.DB
	nowFunc func() time.Time
}

func (s *PostgresAgentWorkdirStore) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func ensureAgentWorkdirsTableTx(tx *gorm.DB) error {
	if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", pgAgentWorkdirsMigrationLockID).Error; err != nil {
		return fmt.Errorf("获取 agent_workdirs 表迁移锁失败: %w", err)
	}
	if err := tx.Exec(agentWorkdirsDDL).Error; err != nil {
		return fmt.Errorf("初始化 agent_workdirs 表失败: %w", err)
	}
	return nil
}

func EnsureAgentWorkdirsTable(db *gorm.DB) error {
	if db == nil {
		return fmt.Errorf("数据库未初始化")
	}
	return db.Transaction(ensureAgentWorkdirsTableTx)
}

func NewPostgresAgentWorkdirStore(db *gorm.DB) (*PostgresAgentWorkdirStore, error) {
	if err := EnsureAgentWorkdirsTable(db); err != nil {
		return nil, err
	}
	return &PostgresAgentWorkdirStore{db: db}, nil
}

func (s *PostgresAgentWorkdirStore) SetAgentWorkdir(ctx context.Context, agentID, workdir, actorID string) error {
	agentID = strings.TrimSpace(agentID)
	if agentID == "" {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "Agent ID 不能为空")
	}
	cleaned, err := ValidateIssueWorkdir(workdir)
	if err != nil {
		return err
	}
	if cleaned == "" {
		return s.db.WithContext(ctx).Where("agent_id = ?", agentID).Delete(&agentWorkdirRow{}).Error
	}
	row := agentWorkdirRow{
		AgentID:   agentID,
		Workdir:   cleaned,
		UpdatedBy: strings.TrimSpace(actorID),
		UpdatedAt: s.now().UTC().Format(time.RFC3339Nano),
	}
	return s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "agent_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"workdir", "updated_by", "updated_at"}),
	}).Create(&row).Error
}

func (s *PostgresAgentWorkdirStore) GetWorkdirsByAgentIDs(ctx context.Context, agentIDs []string) (map[string]string, error) {
	uniqueIDs := dedupeNonEmptyIDs(agentIDs...)
	out := make(map[string]string, len(uniqueIDs))
	if len(uniqueIDs) == 0 {
		return out, nil
	}
	var rows []agentWorkdirRow
	if err := s.db.WithContext(ctx).
		Select("agent_id, workdir").
		Where("agent_id IN ?", uniqueIDs).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, r := range rows {
		if r.AgentID != "" && r.Workdir != "" {
			out[r.AgentID] = r.Workdir
		}
	}
	return out, nil
}

func (s *PostgresAgentWorkdirStore) GetWorkdirByAgentID(ctx context.Context, agentID string) (string, error) {
	agentID = strings.TrimSpace(agentID)
	if agentID == "" {
		return "", nil
	}
	var row agentWorkdirRow
	err := s.db.WithContext(ctx).
		Select("workdir").
		Where("agent_id = ?", agentID).
		First(&row).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", nil
		}
		return "", err
	}
	return row.Workdir, nil
}

// ============================================================================
// Memory AgentWorkdirStore
// ============================================================================

type memoryAgentWorkdirRecord struct {
	AgentID   string
	Workdir   string
	UpdatedBy string
	UpdatedAt string
}

type MemoryAgentWorkdirStore struct {
	mu      sync.RWMutex
	byAgent map[string]memoryAgentWorkdirRecord
	nowFunc func() time.Time
}

func NewMemoryAgentWorkdirStore() *MemoryAgentWorkdirStore {
	return &MemoryAgentWorkdirStore{
		byAgent: make(map[string]memoryAgentWorkdirRecord),
	}
}

func (s *MemoryAgentWorkdirStore) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *MemoryAgentWorkdirStore) SetAgentWorkdir(_ context.Context, agentID, workdir, actorID string) error {
	agentID = strings.TrimSpace(agentID)
	if agentID == "" {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "Agent ID 不能为空")
	}
	cleaned, err := ValidateIssueWorkdir(workdir)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if cleaned == "" {
		delete(s.byAgent, agentID)
		return nil
	}
	if s.byAgent == nil {
		s.byAgent = make(map[string]memoryAgentWorkdirRecord)
	}
	s.byAgent[agentID] = memoryAgentWorkdirRecord{
		AgentID:   agentID,
		Workdir:   cleaned,
		UpdatedBy: strings.TrimSpace(actorID),
		UpdatedAt: s.now().UTC().Format(time.RFC3339Nano),
	}
	return nil
}

func (s *MemoryAgentWorkdirStore) GetWorkdirsByAgentIDs(_ context.Context, agentIDs []string) (map[string]string, error) {
	uniqueIDs := dedupeNonEmptyIDs(agentIDs...)
	out := make(map[string]string, len(uniqueIDs))
	if len(uniqueIDs) == 0 {
		return out, nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, id := range uniqueIDs {
		if rec, ok := s.byAgent[id]; ok && rec.Workdir != "" {
			out[id] = rec.Workdir
		}
	}
	return out, nil
}

func (s *MemoryAgentWorkdirStore) GetWorkdirByAgentID(_ context.Context, agentID string) (string, error) {
	agentID = strings.TrimSpace(agentID)
	if agentID == "" {
		return "", nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if rec, ok := s.byAgent[agentID]; ok {
		return rec.Workdir, nil
	}
	return "", nil
}
