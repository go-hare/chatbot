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
	DaemonTaskStatusDispatched = "dispatched"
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
    max_concurrent_tasks INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'running',
    text_buf TEXT NOT NULL DEFAULT '',
    reasoning_buf TEXT NOT NULL DEFAULT '',
    parts_json TEXT NOT NULL DEFAULT '[]',
    session_id TEXT NOT NULL DEFAULT '',
    handoff_depth INTEGER NOT NULL DEFAULT 0,
    cancelled_by_id TEXT NOT NULL DEFAULT '',
    dispatched_at TIMESTAMPTZ,
    cancel_requested_at TIMESTAMPTZ,
    last_activity_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS task_payload_json TEXT NOT NULL DEFAULT '';
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS max_concurrent_tasks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS cancelled_by_id TEXT NOT NULL DEFAULT '';
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_runtime_status
    ON daemon_running_tasks (runtime_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_group_agent_status
    ON daemon_running_tasks (group_id, agent_id, status);
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_status_activity
    ON daemon_running_tasks (status, last_activity_at);
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_cancelling
    ON daemon_running_tasks (status, cancel_requested_at);
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_dispatched
    ON daemon_running_tasks (status, dispatched_at);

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

// DaemonTaskRecord persists the full lifecycle state
// (queued -> dispatched -> running -> cancelling -> succeeded/failed/cancelled)
// of a daemon task so multi-node gateways, restarts, and retries converge cleanly.
// Note: secret owner fields (CustomEnv, MCPConfigJSON) are stripped before persisting
// task_payload_json and re-hydrated from IMService at claim time.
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
	MaxConcurrentTasks    int        `gorm:"column:max_concurrent_tasks"`
	Status                string     `gorm:"column:status"`
	TextBuf               string     `gorm:"column:text_buf"`
	ReasoningBuf          string     `gorm:"column:reasoning_buf"`
	PartsJSON             string     `gorm:"column:parts_json"`
	SessionID             string     `gorm:"column:session_id"`
	HandoffDepth          int        `gorm:"column:handoff_depth"`
	CancelledByID         string     `gorm:"column:cancelled_by_id"`
	DispatchedAt          *time.Time `gorm:"column:dispatched_at"`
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

// IsActiveDaemonTaskStatus reports whether a task is dispatched, running, or draining cancellation.
func IsActiveDaemonTaskStatus(status string) bool {
	switch status {
	case DaemonTaskStatusDispatched, DaemonTaskStatusRunning, DaemonTaskStatusCancelling:
		return true
	default:
		return false
	}
}

// DaemonTaskStore persists queued, dispatched, running, cancelling, and recently finalized
// daemon tasks along with mid-flight task supplements.
type DaemonTaskStore interface {
	EnqueueTask(ctx context.Context, rec DaemonTaskRecord) error
	UpsertRunningTask(ctx context.Context, rec DaemonTaskRecord) error
	ClaimNextQueuedTask(ctx context.Context, ownerUserID, runtimeID, bootID, workspaceScope string) (DaemonTaskRecord, bool, error)
	TransitionTaskRunning(ctx context.Context, taskID, bootID string) (claimed bool, err error)
	TransitionTaskStarted(ctx context.Context, taskID, sessionID string) error
	GetTask(ctx context.Context, taskID string) (DaemonTaskRecord, bool, error)
	UpdateTaskProgress(ctx context.Context, taskID, textBuf, reasoningBuf, partsJSON, sessionID string) error
	UpdateTaskProgressAtomic(ctx context.Context, taskID string, mutate func(rec *DaemonTaskRecord)) (DaemonTaskRecord, bool, error)
	TransitionTaskCancelling(ctx context.Context, taskID, cancelledByID string, requestedAt time.Time) (changed bool, existingStatus string, err error)
	TransitionTaskTerminal(ctx context.Context, taskID, finalStatus string) (changed bool, existingStatus string, err error)
	CancelQueuedTaskIfQueued(ctx context.Context, taskID string) (cancelled bool, err error)
	HasActiveGroupTask(ctx context.Context, groupID, agentID string) (bool, error)
	FindActiveTaskByGroupAgent(ctx context.Context, groupID, agentID string) (DaemonTaskRecord, bool, error)
	ListActiveAndQueuedTasksByGroup(ctx context.Context, groupID, agentID string) ([]DaemonTaskRecord, error)
	ListQueuedTasksByRuntime(ctx context.Context, runtimeID string, limit int) ([]DaemonTaskRecord, error)
	ListRunningTasksByRuntimes(ctx context.Context, runtimeIDs []string) ([]DaemonTaskRecord, error)
	ListExpiredDispatchedTasks(ctx context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error)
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

// UpsertRunningTask inserts a running task record or refreshes metadata ONLY when the
// existing row is still queued/dispatched/running, never clobbering cancelling or terminal states.
func (s *PostgresDaemonTaskStore) UpsertRunningTask(ctx context.Context, rec DaemonTaskRecord) error {
	if err := normalizeDaemonTaskDefaults(&rec, DaemonTaskStatusRunning, s.now()); err != nil {
		return err
	}
	rec.Status = DaemonTaskStatusRunning
	return s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "task_id"}},
		TargetWhere: clause.Where{
			Exprs: []clause.Expression{},
		},
		Where: clause.Where{
			Exprs: []clause.Expression{
				gorm.Expr("daemon_running_tasks.status IN (?, ?, ?)", DaemonTaskStatusQueued, DaemonTaskStatusDispatched, DaemonTaskStatusRunning),
			},
		},
		DoUpdates: clause.AssignmentColumns([]string{
			"runtime_id", "daemon_id", "boot_id", "status", "last_activity_at", "updated_at",
		}),
	}).Create(&rec).Error
}

// ClaimNextQueuedTask atomically claims the oldest eligible queued task for runtimeID.
// It scans up to 25 candidate task IDs without holding bulk row locks (so parallel slots
// on the same runtime are never starved), then for each candidate acquires a per-agent
// transaction-scoped advisory lock (`pg_advisory_xact_lock`) + single-row `FOR UPDATE SKIP LOCKED`
// to eliminate READ COMMITTED serialization races on (group_id, agent_id) and max_concurrent_tasks.
func (s *PostgresDaemonTaskStore) ClaimNextQueuedTask(ctx context.Context, ownerUserID, runtimeID, bootID, workspaceScope string) (DaemonTaskRecord, bool, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	runtimeID = strings.TrimSpace(runtimeID)
	bootID = strings.TrimSpace(bootID)
	workspaceScope = strings.TrimSpace(workspaceScope)
	if runtimeID == "" {
		return DaemonTaskRecord{}, false, nil
	}

	q := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Select("task_id", "agent_id", "group_id").
		Where("runtime_id = ? AND status = ?", runtimeID, DaemonTaskStatusQueued).
		Order("created_at ASC").
		Limit(25)
	if ownerUserID != "" {
		q = q.Where("(owner_user_id = '' OR owner_user_id = ?)", ownerUserID)
	}
	if workspaceScope != "" {
		q = q.Where("workspace_id = ?", workspaceScope)
	}
	var candRefs []DaemonTaskRecord
	if err := q.Find(&candRefs).Error; err != nil {
		return DaemonTaskRecord{}, false, err
	}
	if len(candRefs) == 0 {
		return DaemonTaskRecord{}, false, nil
	}

	activeStatuses := []string{DaemonTaskStatusDispatched, DaemonTaskStatusRunning, DaemonTaskStatusCancelling}
	now := s.now()

	for _, ref := range candRefs {
		if ctx.Err() != nil {
			return DaemonTaskRecord{}, false, ctx.Err()
		}
		var claimed DaemonTaskRecord
		var ok bool
		err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			if aid := strings.TrimSpace(ref.AgentID); aid != "" {
				if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtext(?))", "daemon_claim_agent:"+aid).Error; err != nil {
					return err
				}
			}
			var cand DaemonTaskRecord
			lockRes := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
				Where("task_id = ? AND status = ?", ref.TaskID, DaemonTaskStatusQueued).
				Limit(1).
				Find(&cand)
			if lockRes.Error != nil {
				return lockRes.Error
			}
			if lockRes.RowsAffected == 0 || cand.TaskID == "" {
				return nil
			}
			if ownerUserID != "" && cand.OwnerUserID != "" && cand.OwnerUserID != ownerUserID {
				return nil
			}
			if workspaceScope != "" && cand.WorkspaceID != workspaceScope {
				return nil
			}
			if strings.TrimSpace(cand.GroupID) != "" && strings.TrimSpace(cand.AgentID) != "" {
				var groupBusy int64
				if err := tx.Model(&DaemonTaskRecord{}).
					Where("group_id = ? AND agent_id = ? AND status IN ?", cand.GroupID, cand.AgentID, activeStatuses).
					Count(&groupBusy).Error; err != nil {
					return err
				}
				if groupBusy > 0 {
					return nil
				}
			}
			if cand.MaxConcurrentTasks > 0 && strings.TrimSpace(cand.AgentID) != "" {
				var agentRunning int64
				if err := tx.Model(&DaemonTaskRecord{}).
					Where("agent_id = ? AND status IN ?", cand.AgentID, activeStatuses).
					Count(&agentRunning).Error; err != nil {
					return err
				}
				if int(agentRunning) >= cand.MaxConcurrentTasks {
					return nil
				}
			}
			updates := map[string]any{
				"status":           DaemonTaskStatusDispatched,
				"dispatched_at":    now,
				"last_activity_at": now,
				"updated_at":       now,
			}
			if bootID != "" {
				updates["boot_id"] = bootID
			}
			res := tx.Model(&DaemonTaskRecord{}).
				Where("task_id = ? AND status = ?", cand.TaskID, DaemonTaskStatusQueued).
				Updates(updates)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected == 0 {
				return nil
			}
			cand.Status = DaemonTaskStatusDispatched
			cand.DispatchedAt = &now
			cand.LastActivityAt = now
			cand.UpdatedAt = now
			if bootID != "" {
				cand.BootID = bootID
			}
			claimed = cand
			ok = true
			return nil
		})
		if err != nil {
			return DaemonTaskRecord{}, false, err
		}
		if ok {
			return claimed, true, nil
		}
	}
	return DaemonTaskRecord{}, false, nil
}

func (s *PostgresDaemonTaskStore) TransitionTaskRunning(ctx context.Context, taskID, bootID string) (bool, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return false, nil
	}
	now := s.now()
	updates := map[string]any{
		"status":           DaemonTaskStatusDispatched,
		"dispatched_at":    now,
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

func (s *PostgresDaemonTaskStore) TransitionTaskStarted(ctx context.Context, taskID, sessionID string) error {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return nil
	}
	now := s.now()
	updates := map[string]any{
		"status":           DaemonTaskStatusRunning,
		"last_activity_at": now,
		"updated_at":       now,
	}
	if sid := strings.TrimSpace(sessionID); sid != "" {
		updates["session_id"] = sid
	}
	return s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status IN ?", taskID, []string{DaemonTaskStatusDispatched, DaemonTaskStatusRunning}).
		Updates(updates).Error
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
		Where("task_id = ? AND status IN ?", taskID, []string{DaemonTaskStatusDispatched, DaemonTaskStatusRunning, DaemonTaskStatusCancelling}).
		Updates(updates).Error
}

// UpdateTaskProgressAtomic executes a row-locked (SELECT FOR UPDATE) read-modify-write
// on an active task so events arriving on different cluster nodes never overwrite each other.
func (s *PostgresDaemonTaskStore) UpdateTaskProgressAtomic(ctx context.Context, taskID string, mutate func(rec *DaemonTaskRecord)) (DaemonTaskRecord, bool, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" || mutate == nil {
		return DaemonTaskRecord{}, false, nil
	}
	var updated DaemonTaskRecord
	var found bool
	now := s.now()
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var rec DaemonTaskRecord
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("task_id = ?", taskID).
			First(&rec).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		if !IsActiveDaemonTaskStatus(rec.Status) {
			return nil
		}
		if rec.Status == DaemonTaskStatusDispatched {
			rec.Status = DaemonTaskStatusRunning
		}
		mutate(&rec)
		rec.LastActivityAt = now
		rec.UpdatedAt = now
		if err := tx.Model(&DaemonTaskRecord{}).
			Where("task_id = ?", taskID).
			Updates(map[string]any{
				"status":           rec.Status,
				"text_buf":         rec.TextBuf,
				"reasoning_buf":    rec.ReasoningBuf,
				"parts_json":       rec.PartsJSON,
				"session_id":       rec.SessionID,
				"last_activity_at": rec.LastActivityAt,
				"updated_at":       rec.UpdatedAt,
			}).Error; err != nil {
			return err
		}
		updated = rec
		found = true
		return nil
	})
	if err != nil {
		return DaemonTaskRecord{}, false, err
	}
	return updated, found, nil
}

func (s *PostgresDaemonTaskStore) TransitionTaskCancelling(ctx context.Context, taskID, cancelledByID string, requestedAt time.Time) (bool, string, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return false, "", errors.New("task_id is required")
	}
	ts := requestedAt.UTC()
	if ts.IsZero() {
		ts = s.now()
	}
	updates := map[string]any{
		"status":              DaemonTaskStatusCancelling,
		"cancel_requested_at": ts,
		"updated_at":          ts,
	}
	if by := strings.TrimSpace(cancelledByID); by != "" {
		updates["cancelled_by_id"] = by
	}
	res := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status IN ?", taskID, []string{DaemonTaskStatusDispatched, DaemonTaskStatusRunning}).
		Updates(updates)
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
		Where("task_id = ? AND status IN ?", taskID, []string{
			DaemonTaskStatusQueued, DaemonTaskStatusDispatched, DaemonTaskStatusRunning, DaemonTaskStatusCancelling,
		}).
		Updates(map[string]any{
			"status":            finalStatus,
			"task_payload_json": "",
			"updated_at":        now,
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

func (s *PostgresDaemonTaskStore) CancelQueuedTaskIfQueued(ctx context.Context, taskID string) (bool, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return false, nil
	}
	now := s.now()
	res := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status = ?", taskID, DaemonTaskStatusQueued).
		Updates(map[string]any{
			"status":            DaemonTaskStatusCancelled,
			"task_payload_json": "",
			"last_activity_at":  now,
			"updated_at":        now,
		})
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected > 0, nil
}

func (s *PostgresDaemonTaskStore) HasActiveGroupTask(ctx context.Context, groupID, agentID string) (bool, error) {
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	if groupID == "" {
		return false, nil
	}
	q := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("group_id = ? AND status IN ?", groupID, []string{
			DaemonTaskStatusQueued,
			DaemonTaskStatusDispatched,
			DaemonTaskStatusRunning,
			DaemonTaskStatusCancelling,
		})
	if agentID != "" {
		q = q.Where("agent_id = ?", agentID)
	}
	var count int64
	if err := q.Limit(1).Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

func (s *PostgresDaemonTaskStore) FindActiveTaskByGroupAgent(ctx context.Context, groupID, agentID string) (DaemonTaskRecord, bool, error) {
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	if groupID == "" || agentID == "" {
		return DaemonTaskRecord{}, false, nil
	}
	var rec DaemonTaskRecord
	err := s.db.WithContext(ctx).
		Where("group_id = ? AND agent_id = ? AND status IN ?", groupID, agentID, []string{DaemonTaskStatusDispatched, DaemonTaskStatusRunning}).
		Order("created_at DESC").
		First(&rec).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return DaemonTaskRecord{}, false, nil
	}
	if err != nil {
		return DaemonTaskRecord{}, false, err
	}
	return rec, true, nil
}

func (s *PostgresDaemonTaskStore) ListActiveAndQueuedTasksByGroup(ctx context.Context, groupID, agentID string) ([]DaemonTaskRecord, error) {
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	if groupID == "" {
		return nil, nil
	}
	q := s.db.WithContext(ctx).
		Where("group_id = ? AND status IN ?", groupID, []string{
			DaemonTaskStatusQueued, DaemonTaskStatusDispatched, DaemonTaskStatusRunning, DaemonTaskStatusCancelling,
		})
	if agentID != "" {
		q = q.Where("agent_id = ?", agentID)
	}
	var rows []DaemonTaskRecord
	if err := q.Order("created_at ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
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
		Where("runtime_id IN ? AND status IN ?", unique, []string{
			DaemonTaskStatusDispatched, DaemonTaskStatusRunning, DaemonTaskStatusCancelling,
		}).
		Order("created_at ASC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *PostgresDaemonTaskStore) ListExpiredDispatchedTasks(ctx context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error) {
	if limit <= 0 {
		limit = 100
	}
	var rows []DaemonTaskRecord
	if err := s.db.WithContext(ctx).
		Where("status = ? AND dispatched_at IS NOT NULL AND dispatched_at < ?", DaemonTaskStatusDispatched, olderThan.UTC()).
		Order("dispatched_at ASC").
		Limit(limit).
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
		Where("created_at < ?", cutoff).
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
		if existing.Status == DaemonTaskStatusCancelling || IsTerminalDaemonTaskStatus(existing.Status) {
			return nil
		}
		rec.CreatedAt = existing.CreatedAt
		rec.DispatchedAt = existing.DispatchedAt
		if rec.TaskPayloadJSON == "" {
			rec.TaskPayloadJSON = existing.TaskPayloadJSON
		}
		if existing.TextBuf != "" && rec.TextBuf == "" {
			rec.TextBuf = existing.TextBuf
		}
		if existing.ReasoningBuf != "" && rec.ReasoningBuf == "" {
			rec.ReasoningBuf = existing.ReasoningBuf
		}
		if existing.PartsJSON != "" && existing.PartsJSON != "[]" && (rec.PartsJSON == "" || rec.PartsJSON == "[]") {
			rec.PartsJSON = existing.PartsJSON
		}
	}
	s.rows[rec.TaskID] = rec
	return nil
}

func (s *MemoryDaemonTaskStore) ClaimNextQueuedTask(_ context.Context, ownerUserID, runtimeID, bootID, workspaceScope string) (DaemonTaskRecord, bool, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	runtimeID = strings.TrimSpace(runtimeID)
	bootID = strings.TrimSpace(bootID)
	workspaceScope = strings.TrimSpace(workspaceScope)
	if runtimeID == "" {
		return DaemonTaskRecord{}, false, nil
	}
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()

	var candidates []DaemonTaskRecord
	for _, rec := range s.rows {
		if rec.RuntimeID != runtimeID || rec.Status != DaemonTaskStatusQueued {
			continue
		}
		if ownerUserID != "" && rec.OwnerUserID != "" && rec.OwnerUserID != ownerUserID {
			continue
		}
		if workspaceScope != "" && rec.WorkspaceID != workspaceScope {
			continue
		}
		candidates = append(candidates, rec)
	}
	sort.Slice(candidates, func(i, j int) bool {
		return candidates[i].CreatedAt.Before(candidates[j].CreatedAt)
	})

	for _, cand := range candidates {
		groupBusy := false
		agentRunning := 0
		for _, other := range s.rows {
			if !IsActiveDaemonTaskStatus(other.Status) {
				continue
			}
			if cand.GroupID != "" && cand.AgentID != "" && other.GroupID == cand.GroupID && other.AgentID == cand.AgentID {
				groupBusy = true
				break
			}
			if cand.AgentID != "" && other.AgentID == cand.AgentID {
				agentRunning++
			}
		}
		if groupBusy {
			continue
		}
		if cand.MaxConcurrentTasks > 0 && agentRunning >= cand.MaxConcurrentTasks {
			continue
		}
		cand.Status = DaemonTaskStatusDispatched
		cand.DispatchedAt = &now
		cand.LastActivityAt = now
		cand.UpdatedAt = now
		if bootID != "" {
			cand.BootID = bootID
		}
		s.rows[cand.TaskID] = cand
		return cand, true, nil
	}
	return DaemonTaskRecord{}, false, nil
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
	rec.Status = DaemonTaskStatusDispatched
	rec.DispatchedAt = &now
	if b := strings.TrimSpace(bootID); b != "" {
		rec.BootID = b
	}
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	s.rows[id] = rec
	return true, nil
}

func (s *MemoryDaemonTaskStore) TransitionTaskStarted(_ context.Context, taskID, sessionID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimSpace(taskID)
	rec, ok := s.rows[id]
	if !ok || (rec.Status != DaemonTaskStatusDispatched && rec.Status != DaemonTaskStatusRunning) {
		return nil
	}
	now := s.now()
	rec.Status = DaemonTaskStatusRunning
	if sid := strings.TrimSpace(sessionID); sid != "" {
		rec.SessionID = sid
	}
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	s.rows[id] = rec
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
	if !ok || !IsActiveDaemonTaskStatus(rec.Status) {
		return nil
	}
	now := s.now()
	if rec.Status == DaemonTaskStatusDispatched {
		rec.Status = DaemonTaskStatusRunning
	}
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

func (s *MemoryDaemonTaskStore) UpdateTaskProgressAtomic(_ context.Context, taskID string, mutate func(rec *DaemonTaskRecord)) (DaemonTaskRecord, bool, error) {
	if mutate == nil {
		return DaemonTaskRecord{}, false, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimSpace(taskID)
	rec, ok := s.rows[id]
	if !ok || !IsActiveDaemonTaskStatus(rec.Status) {
		return DaemonTaskRecord{}, false, nil
	}
	if rec.Status == DaemonTaskStatusDispatched {
		rec.Status = DaemonTaskStatusRunning
	}
	mutate(&rec)
	now := s.now()
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	s.rows[id] = rec
	return rec, true, nil
}

func (s *MemoryDaemonTaskStore) TransitionTaskCancelling(_ context.Context, taskID, cancelledByID string, requestedAt time.Time) (bool, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimSpace(taskID)
	rec, ok := s.rows[id]
	if !ok {
		return false, "", nil
	}
	if rec.Status != DaemonTaskStatusDispatched && rec.Status != DaemonTaskStatusRunning {
		return false, rec.Status, nil
	}
	ts := requestedAt.UTC()
	if ts.IsZero() {
		ts = s.now()
	}
	rec.Status = DaemonTaskStatusCancelling
	rec.CancelRequestedAt = &ts
	if by := strings.TrimSpace(cancelledByID); by != "" {
		rec.CancelledByID = by
	}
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
	rec.TaskPayloadJSON = ""
	rec.UpdatedAt = s.now()
	s.rows[id] = rec
	return true, finalStatus, nil
}

func (s *MemoryDaemonTaskStore) FindActiveTaskByGroupAgent(_ context.Context, groupID, agentID string) (DaemonTaskRecord, bool, error) {
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	var best DaemonTaskRecord
	found := false
	for _, rec := range s.rows {
		if rec.GroupID == groupID && rec.AgentID == agentID && (rec.Status == DaemonTaskStatusDispatched || rec.Status == DaemonTaskStatusRunning) {
			if !found || rec.CreatedAt.After(best.CreatedAt) {
				best = rec
				found = true
			}
		}
	}
	return best, found, nil
}

func (s *MemoryDaemonTaskStore) ListActiveAndQueuedTasksByGroup(_ context.Context, groupID, agentID string) ([]DaemonTaskRecord, error) {
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []DaemonTaskRecord
	for _, rec := range s.rows {
		if rec.GroupID != groupID {
			continue
		}
		if agentID != "" && rec.AgentID != agentID {
			continue
		}
		if rec.Status == DaemonTaskStatusQueued || IsActiveDaemonTaskStatus(rec.Status) {
			out = append(out, rec)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	return out, nil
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

func (s *MemoryDaemonTaskStore) ListExpiredDispatchedTasks(_ context.Context, olderThan time.Time, limit int) ([]DaemonTaskRecord, error) {
	if limit <= 0 {
		limit = 100
	}
	cutoff := olderThan.UTC()
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []DaemonTaskRecord
	for _, rec := range s.rows {
		if rec.Status == DaemonTaskStatusDispatched && rec.DispatchedAt != nil && rec.DispatchedAt.Before(cutoff) {
			out = append(out, rec)
			if len(out) >= limit {
				break
			}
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
			if sup.CreatedAt.Before(cutoff) {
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

func (s *MemoryDaemonTaskStore) CancelQueuedTaskIfQueued(_ context.Context, taskID string) (bool, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return false, nil
	}
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.rows[taskID]
	if !ok || rec.Status != DaemonTaskStatusQueued {
		return false, nil
	}
	rec.Status = DaemonTaskStatusCancelled
	rec.TaskPayloadJSON = ""
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	s.rows[taskID] = rec
	return true, nil
}

func (s *MemoryDaemonTaskStore) HasActiveGroupTask(_ context.Context, groupID, agentID string) (bool, error) {
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	if groupID == "" {
		return false, nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, rec := range s.rows {
		if rec.GroupID != groupID {
			continue
		}
		if agentID != "" && rec.AgentID != agentID {
			continue
		}
		if rec.Status == DaemonTaskStatusQueued || IsActiveDaemonTaskStatus(rec.Status) {
			return true, nil
		}
	}
	return false, nil
}
