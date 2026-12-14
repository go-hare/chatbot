package dao

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const pgDaemonTasksMigrationLockID int64 = 70421006

const (
	DaemonTaskStatusRunning   = "running"
	DaemonTaskStatusSucceeded = "succeeded"
	DaemonTaskStatusFailed    = "failed"
	DaemonTaskStatusCancelled = "cancelled"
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
    status TEXT NOT NULL DEFAULT 'running',
    text_buf TEXT NOT NULL DEFAULT '',
    reasoning_buf TEXT NOT NULL DEFAULT '',
    parts_json TEXT NOT NULL DEFAULT '[]',
    session_id TEXT NOT NULL DEFAULT '',
    handoff_depth INTEGER NOT NULL DEFAULT 0,
    last_activity_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_runtime_status
    ON daemon_running_tasks (runtime_id, status);
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_status_activity
    ON daemon_running_tasks (status, last_activity_at);
`

// DaemonTaskRecord persists the durable execution state of one daemon task so
// that Gateway restarts, transient WebSocket drops, and retried terminal
// callbacks all converge cleanly without losing replies.
type DaemonTaskRecord struct {
	TaskID                string    `gorm:"column:task_id;primaryKey"`
	RuntimeID             string    `gorm:"column:runtime_id"`
	DaemonID              string    `gorm:"column:daemon_id"`
	BootID                string    `gorm:"column:boot_id"`
	AgentID               string    `gorm:"column:agent_id"`
	AgentName             string    `gorm:"column:agent_name"`
	OwnerUserID           string    `gorm:"column:owner_user_id"`
	ActorID               string    `gorm:"column:actor_id"`
	RequestID             string    `gorm:"column:request_id"`
	WorkspaceID           string    `gorm:"column:workspace_id"`
	GroupID               string    `gorm:"column:group_id"`
	MessageID             string    `gorm:"column:message_id"`
	IsOwnerTurn           bool      `gorm:"column:is_owner_turn"`
	ToolDetailsVisibility string    `gorm:"column:tool_details_visibility"`
	EventTopicsJSON       string    `gorm:"column:event_topics_json"`
	IsPrivateEvent        bool      `gorm:"column:is_private_event"`
	Status                string    `gorm:"column:status"`
	TextBuf               string    `gorm:"column:text_buf"`
	ReasoningBuf          string    `gorm:"column:reasoning_buf"`
	PartsJSON             string    `gorm:"column:parts_json"`
	SessionID             string    `gorm:"column:session_id"`
	HandoffDepth          int       `gorm:"column:handoff_depth"`
	LastActivityAt        time.Time `gorm:"column:last_activity_at"`
	CreatedAt             time.Time `gorm:"column:created_at"`
	UpdatedAt             time.Time `gorm:"column:updated_at"`
}

func (DaemonTaskRecord) TableName() string { return "daemon_running_tasks" }

// IsTerminalDaemonTaskStatus reports whether status represents a settled task.
func IsTerminalDaemonTaskStatus(status string) bool {
	switch status {
	case DaemonTaskStatusSucceeded, DaemonTaskStatusFailed, DaemonTaskStatusCancelled:
		return true
	default:
		return false
	}
}

// DaemonTaskStore persists active and recently finalized daemon task records.
type DaemonTaskStore interface {
	UpsertRunningTask(ctx context.Context, rec DaemonTaskRecord) error
	GetTask(ctx context.Context, taskID string) (DaemonTaskRecord, bool, error)
	UpdateTaskProgress(ctx context.Context, taskID, textBuf, reasoningBuf, partsJSON, sessionID string) error
	TransitionTaskTerminal(ctx context.Context, taskID, finalStatus string) (changed bool, existingStatus string, err error)
	ListRunningTasksByRuntimes(ctx context.Context, runtimeIDs []string) ([]DaemonTaskRecord, error)
	ListStaleRunningTasks(ctx context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error)
	PruneOldTerminalTasks(ctx context.Context, olderThan time.Time) error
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

func (s *PostgresDaemonTaskStore) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func ensureDaemonTasksTableTx(tx *gorm.DB) error {
	if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", pgDaemonTasksMigrationLockID).Error; err != nil {
		return fmt.Errorf("获取 daemon_running_tasks 表迁移锁失败: %w", err)
	}
	if err := tx.Exec(daemonTasksDDL).Error; err != nil {
		return fmt.Errorf("初始化 daemon_running_tasks 表失败: %w", err)
	}
	return nil
}

func EnsureDaemonTasksTable(db *gorm.DB) error {
	if db == nil {
		return fmt.Errorf("数据库未初始化")
	}
	return db.Transaction(ensureDaemonTasksTableTx)
}

func NewPostgresDaemonTaskStore(db *gorm.DB) (*PostgresDaemonTaskStore, error) {
	if err := EnsureDaemonTasksTable(db); err != nil {
		return nil, err
	}
	return &PostgresDaemonTaskStore{db: db}, nil
}

func (s *PostgresDaemonTaskStore) UpsertRunningTask(ctx context.Context, rec DaemonTaskRecord) error {
	rec.TaskID = strings.TrimSpace(rec.TaskID)
	if rec.TaskID == "" {
		return errors.New("task_id is required")
	}
	now := s.now()
	if rec.Status == "" {
		rec.Status = DaemonTaskStatusRunning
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

	return s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "task_id"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"runtime_id", "daemon_id", "boot_id", "text_buf", "reasoning_buf",
			"parts_json", "session_id", "last_activity_at", "updated_at",
		}),
	}).Create(&rec).Error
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
		Where("task_id = ? AND status = ?", taskID, DaemonTaskStatusRunning).
		Updates(updates).Error
}

func (s *PostgresDaemonTaskStore) TransitionTaskTerminal(ctx context.Context, taskID, finalStatus string) (bool, string, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" || !IsTerminalDaemonTaskStatus(finalStatus) {
		return false, "", errors.New("invalid task terminal transition")
	}
	now := s.now()
	res := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status = ?", taskID, DaemonTaskStatusRunning).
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

func (s *PostgresDaemonTaskStore) ListRunningTasksByRuntimes(ctx context.Context, runtimeIDs []string) ([]DaemonTaskRecord, error) {
	unique := dedupeNonEmptyIDs(runtimeIDs...)
	if len(unique) == 0 {
		return nil, nil
	}
	var rows []DaemonTaskRecord
	if err := s.db.WithContext(ctx).
		Where("runtime_id IN ? AND status = ?", unique, DaemonTaskStatusRunning).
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

func (s *PostgresDaemonTaskStore) PruneOldTerminalTasks(ctx context.Context, olderThan time.Time) error {
	return s.db.WithContext(ctx).
		Where("status <> ? AND updated_at < ?", DaemonTaskStatusRunning, olderThan.UTC()).
		Delete(&DaemonTaskRecord{}).Error
}

// ============================================================================
// In-Memory DaemonTaskStore (for tests and memory-only mode)
// ============================================================================

type MemoryDaemonTaskStore struct {
	mu      sync.RWMutex
	rows    map[string]DaemonTaskRecord
	nowFunc func() time.Time
}

func NewMemoryDaemonTaskStore() *MemoryDaemonTaskStore {
	return &MemoryDaemonTaskStore{
		rows: make(map[string]DaemonTaskRecord),
	}
}

func (s *MemoryDaemonTaskStore) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *MemoryDaemonTaskStore) UpsertRunningTask(_ context.Context, rec DaemonTaskRecord) error {
	rec.TaskID = strings.TrimSpace(rec.TaskID)
	if rec.TaskID == "" {
		return errors.New("task_id is required")
	}
	now := s.now()
	if rec.Status == "" {
		rec.Status = DaemonTaskStatusRunning
	}
	if rec.EventTopicsJSON == "" {
		rec.EventTopicsJSON = "[]"
	}
	if rec.PartsJSON == "" {
		rec.PartsJSON = "[]"
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.rows[rec.TaskID]; ok {
		rec.CreatedAt = existing.CreatedAt
		rec.Status = existing.Status
	} else if rec.CreatedAt.IsZero() {
		rec.CreatedAt = now
	}
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	s.rows[rec.TaskID] = rec
	return nil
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
	if !ok || rec.Status != DaemonTaskStatusRunning {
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
	if rec.Status != DaemonTaskStatusRunning {
		return false, rec.Status, nil
	}
	rec.Status = finalStatus
	rec.UpdatedAt = s.now()
	s.rows[id] = rec
	return true, finalStatus, nil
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
		if rec.Status != DaemonTaskStatusRunning {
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

func (s *MemoryDaemonTaskStore) PruneOldTerminalTasks(_ context.Context, olderThan time.Time) error {
	cutoff := olderThan.UTC()
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, rec := range s.rows {
		if rec.Status != DaemonTaskStatusRunning && rec.UpdatedAt.Before(cutoff) {
			delete(s.rows, id)
		}
	}
	return nil
}
