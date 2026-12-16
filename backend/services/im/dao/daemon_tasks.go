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
	DaemonSupplementStatusExpired = "expired"

	DefaultTaskPrepareLease = 45 * time.Second
	DispatchDeliveryWindow  = 10 * time.Minute
	MaxBatchClaimTasks      = 32
	MaxHeldTaskIDs          = 4096
	supplementDedupWindow   = 10 * time.Second
)

var (
	ErrTaskNotFound          = errors.New("daemon task not found")
	ErrTaskCancelled         = errors.New("daemon task is cancelling or cancelled")
	ErrTaskTerminal          = errors.New("daemon task is already terminal")
	ErrTaskStaleClaim        = errors.New("daemon task claim generation is stale")
	ErrTaskNotSupplementable = errors.New("daemon task is not active and cannot accept supplements")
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
    claim_gen BIGINT NOT NULL DEFAULT 0,
    last_event_seq INTEGER NOT NULL DEFAULT 0,
    cancelled_by_id TEXT NOT NULL DEFAULT '',
    first_dispatched_at TIMESTAMPTZ,
    dispatched_at TIMESTAMPTZ,
    prepare_lease_expires_at TIMESTAMPTZ,
    cancel_requested_at TIMESTAMPTZ,
    last_activity_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS task_payload_json TEXT NOT NULL DEFAULT '';
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS max_concurrent_tasks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS claim_gen BIGINT NOT NULL DEFAULT 0;
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS last_event_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS cancelled_by_id TEXT NOT NULL DEFAULT '';
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS first_dispatched_at TIMESTAMPTZ;
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;
ALTER TABLE daemon_running_tasks ADD COLUMN IF NOT EXISTS prepare_lease_expires_at TIMESTAMPTZ;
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
CREATE INDEX IF NOT EXISTS idx_daemon_running_tasks_prepare_lease
    ON daemon_running_tasks (runtime_id, status, prepare_lease_expires_at);

CREATE TABLE IF NOT EXISTS daemon_task_supplements (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    runtime_id TEXT NOT NULL DEFAULT '',
    group_id TEXT NOT NULL DEFAULT '',
    sender_id TEXT NOT NULL DEFAULT '',
    sender_name TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '',
    client_request_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    claimed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE daemon_task_supplements ADD COLUMN IF NOT EXISTS client_request_id TEXT NOT NULL DEFAULT '';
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
	ClaimGen              int64      `gorm:"column:claim_gen"`
	LastEventSeq          int        `gorm:"column:last_event_seq"`
	CancelledByID         string     `gorm:"column:cancelled_by_id"`
	FirstDispatchedAt     *time.Time `gorm:"column:first_dispatched_at"`
	DispatchedAt          *time.Time `gorm:"column:dispatched_at"`
	PrepareLeaseExpiresAt *time.Time `gorm:"column:prepare_lease_expires_at"`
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
	SenderID        string     `gorm:"column:sender_id"`
	SenderName      string     `gorm:"column:sender_name"`
	Prompt          string     `gorm:"column:prompt"`
	ClientRequestID string     `gorm:"column:client_request_id"`
	Status          string     `gorm:"column:status"`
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
	ClaimTasksForRuntimes(ctx context.Context, ownerUserID string, runtimeIDs []string, bootID, workspaceScope string, maxTasks int, heldTaskIDs []string, includeRecovery bool) ([]DaemonTaskRecord, error)
	ExtendTaskPrepareLease(ctx context.Context, taskID, runtimeID string, expectedClaimGen int64, lease time.Duration) (bool, error)
	PinTaskSession(ctx context.Context, taskID, sessionID string) error
	TransitionTaskRunning(ctx context.Context, taskID, bootID string) (claimed bool, err error)
	TransitionTaskStarted(ctx context.Context, taskID, runtimeID, bootID, sessionID string, expectedClaimGen int64) error
	RequeueDispatchedTask(ctx context.Context, taskID string, expectedClaimGen int64) error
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
func (s *PostgresDaemonTaskStore) ClaimNextQueuedTask(ctx context.Context, ownerUserID, runtimeID, bootID, workspaceScope string) (DaemonTaskRecord, bool, error) {
	rows, err := s.ClaimTasksForRuntimes(ctx, ownerUserID, []string{runtimeID}, bootID, workspaceScope, 1, nil, false)
	if err != nil || len(rows) == 0 {
		return DaemonTaskRecord{}, false, err
	}
	return rows[0], true, nil
}

func normalizeClaimBatchParams(runtimeIDs []string, maxTasks int, heldTaskIDs []string) ([]string, int, map[string]struct{}, []string) {
	runtimes := dedupeNonEmptyIDs(runtimeIDs...)
	if maxTasks <= 0 {
		maxTasks = 1
	}
	if maxTasks > MaxBatchClaimTasks {
		maxTasks = MaxBatchClaimTasks
	}
	heldUnique := dedupeNonEmptyIDs(heldTaskIDs...)
	if len(heldUnique) > MaxHeldTaskIDs {
		heldUnique = heldUnique[:MaxHeldTaskIDs]
	}
	heldSet := make(map[string]struct{}, len(heldUnique))
	for _, id := range heldUnique {
		heldSet[id] = struct{}{}
	}
	return runtimes, maxTasks, heldSet, heldUnique
}

// ClaimTasksForRuntimes atomically recovers undelivered/expired dispatched tasks and claims
// up to maxTasks eligible queued tasks across runtimeIDs.
//
// Phase A (when includeRecovery is true): immediately re-delivers `dispatched` tasks on
// runtimeIDs that are NOT in heldTaskIDs and still within DispatchDeliveryWindow (10m).
// Phase B: reclaims `dispatched` tasks whose prepare_lease_expires_at has elapsed (< now)
// and are still within DispatchDeliveryWindow.
// Phase C: claims new `queued` tasks using per-agent pg_advisory_xact_lock + single-row
// FOR UPDATE SKIP LOCKED, initializing first_dispatched_at and a 45s prepare_lease_expires_at.
func (s *PostgresDaemonTaskStore) ClaimTasksForRuntimes(
	ctx context.Context,
	ownerUserID string,
	runtimeIDs []string,
	bootID, workspaceScope string,
	maxTasks int,
	heldTaskIDs []string,
	includeRecovery bool,
) ([]DaemonTaskRecord, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	bootID = strings.TrimSpace(bootID)
	workspaceScope = strings.TrimSpace(workspaceScope)
	runtimes, limit, heldSet, heldList := normalizeClaimBatchParams(runtimeIDs, maxTasks, heldTaskIDs)
	if len(runtimes) == 0 {
		return nil, nil
	}

	now := s.now()
	leaseUntil := now.Add(DefaultTaskPrepareLease)
	deliveryCutoff := now.Add(-DispatchDeliveryWindow)
	out := make([]DaemonTaskRecord, 0, limit)
	returned := make(map[string]struct{}, limit)

	reclaimDispatched := func(requireExpiredLease bool) error {
		if len(out) >= limit {
			return nil
		}
		q := s.db.WithContext(ctx).
			Model(&DaemonTaskRecord{}).
			Select("task_id").
			Where("runtime_id IN ? AND status = ?", runtimes, DaemonTaskStatusDispatched).
			Where("COALESCE(first_dispatched_at, dispatched_at, updated_at) >= ?", deliveryCutoff)
		if requireExpiredLease {
			q = q.Where("prepare_lease_expires_at IS NOT NULL AND prepare_lease_expires_at < ?", now)
		}
		if ownerUserID != "" {
			q = q.Where("(owner_user_id = '' OR owner_user_id = ?)", ownerUserID)
		}
		if workspaceScope != "" {
			q = q.Where("workspace_id = ?", workspaceScope)
		}
		if len(heldList) > 0 {
			q = q.Where("task_id NOT IN ?", heldList)
		}
		var refs []DaemonTaskRecord
		if err := q.Order("dispatched_at ASC NULLS FIRST").Limit(limit - len(out) + 8).Find(&refs).Error; err != nil {
			return err
		}
		for _, ref := range refs {
			if len(out) >= limit {
				break
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if _, dup := returned[ref.TaskID]; dup {
				continue
			}
			if _, held := heldSet[ref.TaskID]; held {
				continue
			}
			var rec DaemonTaskRecord
			var ok bool
			err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				lockRes := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
					Where("task_id = ? AND status = ?", ref.TaskID, DaemonTaskStatusDispatched).
					Limit(1).
					Find(&rec)
				if lockRes.Error != nil {
					return lockRes.Error
				}
				if lockRes.RowsAffected == 0 || rec.TaskID == "" {
					return nil
				}
				if ownerUserID != "" && rec.OwnerUserID != "" && rec.OwnerUserID != ownerUserID {
					return nil
				}
				if workspaceScope != "" && rec.WorkspaceID != workspaceScope {
					return nil
				}
				if requireExpiredLease && (rec.PrepareLeaseExpiresAt == nil || !rec.PrepareLeaseExpiresAt.Before(now)) {
					return nil
				}
				firstAt := now
				if rec.FirstDispatchedAt != nil {
					firstAt = *rec.FirstDispatchedAt
				} else if rec.DispatchedAt != nil {
					firstAt = *rec.DispatchedAt
				}
				if firstAt.Before(deliveryCutoff) {
					return nil
				}
				nextClaimGen := rec.ClaimGen + 1
				updates := map[string]any{
					"first_dispatched_at":      firstAt,
					"dispatched_at":            now,
					"prepare_lease_expires_at": leaseUntil,
					"claim_gen":                nextClaimGen,
					"last_activity_at":         now,
					"updated_at":               now,
				}
				if bootID != "" {
					updates["boot_id"] = bootID
				}
				res := tx.Model(&DaemonTaskRecord{}).
					Where("task_id = ? AND status = ?", rec.TaskID, DaemonTaskStatusDispatched).
					Updates(updates)
				if res.Error != nil {
					return res.Error
				}
				if res.RowsAffected == 0 {
					return nil
				}
				rec.FirstDispatchedAt = &firstAt
				rec.DispatchedAt = &now
				rec.PrepareLeaseExpiresAt = &leaseUntil
				rec.ClaimGen = nextClaimGen
				rec.LastActivityAt = now
				rec.UpdatedAt = now
				if bootID != "" {
					rec.BootID = bootID
				}
				ok = true
				return nil
			})
			if err != nil {
				return err
			}
			if ok {
				returned[rec.TaskID] = struct{}{}
				out = append(out, rec)
			}
		}
		return nil
	}

	// Phase A: instant recovery for undelivered dispatched tasks when daemon reports held_task_ids.
	if includeRecovery {
		if err := reclaimDispatched(false); err != nil {
			return out, err
		}
	}
	// Phase B: reclaim dispatched tasks whose prepare lease expired without /start.
	if err := reclaimDispatched(true); err != nil {
		return out, err
	}
	if len(out) >= limit {
		return out, nil
	}

	// Phase C: claim new queued tasks across runtimeIDs.
	scanLimit := 25
	if limit*4 > scanLimit {
		scanLimit = limit * 4
	}
	q := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Select("task_id", "agent_id", "group_id").
		Where("runtime_id IN ? AND status = ?", runtimes, DaemonTaskStatusQueued).
		Order("created_at ASC").
		Limit(scanLimit)
	if ownerUserID != "" {
		q = q.Where("(owner_user_id = '' OR owner_user_id = ?)", ownerUserID)
	}
	if workspaceScope != "" {
		q = q.Where("workspace_id = ?", workspaceScope)
	}
	var candRefs []DaemonTaskRecord
	if err := q.Find(&candRefs).Error; err != nil {
		return out, err
	}

	activeStatuses := []string{DaemonTaskStatusDispatched, DaemonTaskStatusRunning, DaemonTaskStatusCancelling}
	for _, ref := range candRefs {
		if len(out) >= limit {
			break
		}
		if ctx.Err() != nil {
			return out, ctx.Err()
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
			nextClaimGen := cand.ClaimGen + 1
			updates := map[string]any{
				"status":                   DaemonTaskStatusDispatched,
				"first_dispatched_at":      now,
				"dispatched_at":            now,
				"prepare_lease_expires_at": leaseUntil,
				"claim_gen":                nextClaimGen,
				"last_activity_at":         now,
				"updated_at":               now,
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
			cand.FirstDispatchedAt = &now
			cand.DispatchedAt = &now
			cand.PrepareLeaseExpiresAt = &leaseUntil
			cand.ClaimGen = nextClaimGen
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
			return out, err
		}
		if ok {
			out = append(out, claimed)
		}
	}
	return out, nil
}

func (s *PostgresDaemonTaskStore) ExtendTaskPrepareLease(ctx context.Context, taskID, runtimeID string, expectedClaimGen int64, lease time.Duration) (bool, error) {
	taskID = strings.TrimSpace(taskID)
	runtimeID = strings.TrimSpace(runtimeID)
	if taskID == "" {
		return false, ErrTaskNotFound
	}
	if lease <= 0 {
		lease = DefaultTaskPrepareLease
	}
	now := s.now()
	q := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status = ?", taskID, DaemonTaskStatusDispatched)
	if runtimeID != "" {
		q = q.Where("runtime_id = ?", runtimeID)
	}
	if expectedClaimGen > 0 {
		q = q.Where("claim_gen = ?", expectedClaimGen)
	}
	res := q.Updates(map[string]any{
		"prepare_lease_expires_at": now.Add(lease),
		"last_activity_at":         now,
		"updated_at":               now,
	})
	if res.Error != nil {
		return false, res.Error
	}
	if res.RowsAffected > 0 {
		return true, nil
	}
	existing, ok, err := s.GetTask(ctx, taskID)
	if err != nil {
		return false, err
	}
	if !ok {
		return false, ErrTaskNotFound
	}
	switch existing.Status {
	case DaemonTaskStatusCancelling, DaemonTaskStatusCancelled:
		return false, ErrTaskCancelled
	case DaemonTaskStatusSucceeded, DaemonTaskStatusFailed:
		return false, ErrTaskTerminal
	case DaemonTaskStatusRunning:
		if expectedClaimGen > 0 && existing.ClaimGen != expectedClaimGen {
			return false, ErrTaskStaleClaim
		}
		return false, nil
	default:
		return false, ErrTaskStaleClaim
	}
}

func (s *PostgresDaemonTaskStore) PinTaskSession(ctx context.Context, taskID, sessionID string) error {
	taskID = strings.TrimSpace(taskID)
	sessionID = strings.TrimSpace(sessionID)
	if taskID == "" || sessionID == "" {
		return nil
	}
	now := s.now()
	return s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND (status IN ? OR (status = ? AND session_id = ''))",
			taskID,
			[]string{DaemonTaskStatusDispatched, DaemonTaskStatusRunning, DaemonTaskStatusCancelling},
			DaemonTaskStatusCancelled,
		).
		Updates(map[string]any{
			"session_id": sessionID,
			"updated_at": now,
		}).Error
}

func (s *PostgresDaemonTaskStore) TransitionTaskRunning(ctx context.Context, taskID, bootID string) (bool, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return false, nil
	}
	now := s.now()
	leaseUntil := now.Add(DefaultTaskPrepareLease)
	updates := map[string]any{
		"status":                   DaemonTaskStatusDispatched,
		"first_dispatched_at":      now,
		"dispatched_at":            now,
		"prepare_lease_expires_at": leaseUntil,
		"claim_gen":                gorm.Expr("claim_gen + 1"),
		"last_activity_at":         now,
		"updated_at":               now,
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

func (s *PostgresDaemonTaskStore) TransitionTaskStarted(ctx context.Context, taskID, runtimeID, bootID, sessionID string, expectedClaimGen int64) error {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return ErrTaskNotFound
	}
	runtimeID = strings.TrimSpace(runtimeID)
	bootID = strings.TrimSpace(bootID)
	now := s.now()
	updates := map[string]any{
		"status":                   DaemonTaskStatusRunning,
		"prepare_lease_expires_at": nil,
		"last_activity_at":         now,
		"updated_at":               now,
	}
	if sid := strings.TrimSpace(sessionID); sid != "" {
		updates["session_id"] = sid
	}
	q := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status IN ?", taskID, []string{DaemonTaskStatusDispatched, DaemonTaskStatusRunning})
	if runtimeID != "" {
		q = q.Where("runtime_id = ?", runtimeID)
	}
	if expectedClaimGen > 0 {
		q = q.Where("claim_gen = ?", expectedClaimGen)
	}
	if bootID != "" {
		q = q.Where("(boot_id = '' OR boot_id = ?)", bootID)
	}
	res := q.Updates(updates)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected > 0 {
		return nil
	}
	existing, ok, err := s.GetTask(ctx, taskID)
	if err != nil {
		return err
	}
	if !ok {
		return ErrTaskNotFound
	}
	switch existing.Status {
	case DaemonTaskStatusCancelling, DaemonTaskStatusCancelled:
		return ErrTaskCancelled
	case DaemonTaskStatusSucceeded, DaemonTaskStatusFailed:
		return ErrTaskTerminal
	default:
		return ErrTaskStaleClaim
	}
}

func (s *PostgresDaemonTaskStore) RequeueDispatchedTask(ctx context.Context, taskID string, expectedClaimGen int64) error {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return nil
	}
	now := s.now()
	q := s.db.WithContext(ctx).
		Model(&DaemonTaskRecord{}).
		Where("task_id = ? AND status = ?", taskID, DaemonTaskStatusDispatched)
	if expectedClaimGen > 0 {
		q = q.Where("claim_gen = ?", expectedClaimGen)
	}
	return q.Updates(map[string]any{
		"status":                   DaemonTaskStatusQueued,
		"dispatched_at":            nil,
		"prepare_lease_expires_at": nil,
		"updated_at":               now,
	}).Error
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
				"last_event_seq":   rec.LastEventSeq,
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
	var changed bool
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		res := tx.Model(&DaemonTaskRecord{}).
			Where("task_id = ? AND status IN ?", taskID, []string{
				DaemonTaskStatusQueued, DaemonTaskStatusDispatched, DaemonTaskStatusRunning, DaemonTaskStatusCancelling,
			}).
			Updates(map[string]any{
				"status":                   finalStatus,
				"task_payload_json":        "",
				"prepare_lease_expires_at": nil,
				"updated_at":               now,
			})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected > 0 {
			changed = true
			if err := tx.Model(&DaemonTaskSupplementRecord{}).
				Where("task_id = ? AND status = ?", taskID, DaemonSupplementStatusPending).
				Update("status", DaemonSupplementStatusExpired).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return false, "", err
	}
	if changed {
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
	now := s.now()
	var rows []DaemonTaskRecord
	if err := s.db.WithContext(ctx).
		Where(
			"status = ? AND COALESCE(first_dispatched_at, dispatched_at) IS NOT NULL AND COALESCE(first_dispatched_at, dispatched_at) < ? AND (prepare_lease_expires_at IS NULL OR prepare_lease_expires_at < ?)",
			DaemonTaskStatusDispatched, olderThan.UTC(), now,
		).
		Order("COALESCE(first_dispatched_at, dispatched_at) ASC").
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
	rec.SenderID = strings.TrimSpace(rec.SenderID)
	rec.SenderName = strings.TrimSpace(rec.SenderName)
	rec.Prompt = strings.TrimSpace(rec.Prompt)
	rec.ClientRequestID = strings.TrimSpace(rec.ClientRequestID)
	if rec.TaskID == "" || rec.Prompt == "" {
		return DaemonTaskSupplementRecord{}, errors.New("task_id and prompt are required")
	}
	if strings.TrimSpace(rec.ID) == "" {
		rec.ID = "sup-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	}
	rec.Status = DaemonSupplementStatusPending
	now := s.now()
	if rec.CreatedAt.IsZero() {
		rec.CreatedAt = now
	}
	var result DaemonTaskSupplementRecord
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var task DaemonTaskRecord
		lockErr := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Select("task_id", "status").
			Where("task_id = ?", rec.TaskID).
			First(&task).Error
		if errors.Is(lockErr, gorm.ErrRecordNotFound) {
			return ErrTaskNotSupplementable
		}
		if lockErr != nil {
			return lockErr
		}
		if task.Status != DaemonTaskStatusDispatched && task.Status != DaemonTaskStatusRunning {
			return ErrTaskNotSupplementable
		}
		if rec.ClientRequestID != "" {
			var existing DaemonTaskSupplementRecord
			dupErr := tx.Where("task_id = ? AND client_request_id = ?", rec.TaskID, rec.ClientRequestID).
				Order("created_at DESC").
				First(&existing).Error
			if dupErr == nil {
				result = existing
				return nil
			}
			if !errors.Is(dupErr, gorm.ErrRecordNotFound) {
				return dupErr
			}
		} else {
			var existing DaemonTaskSupplementRecord
			dupErr := tx.Where("task_id = ? AND sender_id = ? AND prompt = ? AND created_at >= ?",
				rec.TaskID, rec.SenderID, rec.Prompt, rec.CreatedAt.Add(-supplementDedupWindow)).
				Order("created_at DESC").
				First(&existing).Error
			if dupErr == nil {
				result = existing
				return nil
			}
			if !errors.Is(dupErr, gorm.ErrRecordNotFound) {
				return dupErr
			}
		}
		if err := tx.Create(&rec).Error; err != nil {
			return err
		}
		result = rec
		return nil
	})
	if err != nil {
		return DaemonTaskSupplementRecord{}, err
	}
	return result, nil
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

func (s *MemoryDaemonTaskStore) ClaimNextQueuedTask(ctx context.Context, ownerUserID, runtimeID, bootID, workspaceScope string) (DaemonTaskRecord, bool, error) {
	rows, err := s.ClaimTasksForRuntimes(ctx, ownerUserID, []string{runtimeID}, bootID, workspaceScope, 1, nil, false)
	if err != nil || len(rows) == 0 {
		return DaemonTaskRecord{}, false, err
	}
	return rows[0], true, nil
}

func (s *MemoryDaemonTaskStore) ClaimTasksForRuntimes(
	_ context.Context,
	ownerUserID string,
	runtimeIDs []string,
	bootID, workspaceScope string,
	maxTasks int,
	heldTaskIDs []string,
	includeRecovery bool,
) ([]DaemonTaskRecord, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	bootID = strings.TrimSpace(bootID)
	workspaceScope = strings.TrimSpace(workspaceScope)
	runtimes, limit, heldSet, _ := normalizeClaimBatchParams(runtimeIDs, maxTasks, heldTaskIDs)
	if len(runtimes) == 0 {
		return nil, nil
	}
	rtSet := make(map[string]struct{}, len(runtimes))
	for _, rt := range runtimes {
		rtSet[rt] = struct{}{}
	}
	now := s.now()
	leaseUntil := now.Add(DefaultTaskPrepareLease)
	deliveryCutoff := now.Add(-DispatchDeliveryWindow)

	s.mu.Lock()
	defer s.mu.Unlock()

	out := make([]DaemonTaskRecord, 0, limit)
	returned := make(map[string]struct{}, limit)

	reclaimDispatched := func(requireExpiredLease bool) {
		if len(out) >= limit {
			return
		}
		var cands []DaemonTaskRecord
		for _, rec := range s.rows {
			if rec.Status != DaemonTaskStatusDispatched {
				continue
			}
			if _, ok := rtSet[rec.RuntimeID]; !ok {
				continue
			}
			if _, dup := returned[rec.TaskID]; dup {
				continue
			}
			if _, held := heldSet[rec.TaskID]; held {
				continue
			}
			if ownerUserID != "" && rec.OwnerUserID != "" && rec.OwnerUserID != ownerUserID {
				continue
			}
			if workspaceScope != "" && rec.WorkspaceID != workspaceScope {
				continue
			}
			if requireExpiredLease && (rec.PrepareLeaseExpiresAt == nil || !rec.PrepareLeaseExpiresAt.Before(now)) {
				continue
			}
			firstAt := rec.UpdatedAt
			if rec.FirstDispatchedAt != nil {
				firstAt = *rec.FirstDispatchedAt
			} else if rec.DispatchedAt != nil {
				firstAt = *rec.DispatchedAt
			}
			if firstAt.Before(deliveryCutoff) {
				continue
			}
			cands = append(cands, rec)
		}
		sort.Slice(cands, func(i, j int) bool {
			ti, tj := cands[i].UpdatedAt, cands[j].UpdatedAt
			if cands[i].DispatchedAt != nil {
				ti = *cands[i].DispatchedAt
			}
			if cands[j].DispatchedAt != nil {
				tj = *cands[j].DispatchedAt
			}
			return ti.Before(tj)
		})
		for _, rec := range cands {
			if len(out) >= limit {
				break
			}
			firstAt := now
			if rec.FirstDispatchedAt != nil {
				firstAt = *rec.FirstDispatchedAt
			} else if rec.DispatchedAt != nil {
				firstAt = *rec.DispatchedAt
			}
			rec.FirstDispatchedAt = &firstAt
			rec.DispatchedAt = &now
			rec.PrepareLeaseExpiresAt = &leaseUntil
			rec.ClaimGen++
			rec.LastActivityAt = now
			rec.UpdatedAt = now
			if bootID != "" {
				rec.BootID = bootID
			}
			s.rows[rec.TaskID] = rec
			returned[rec.TaskID] = struct{}{}
			out = append(out, rec)
		}
	}

	if includeRecovery {
		reclaimDispatched(false)
	}
	reclaimDispatched(true)
	if len(out) >= limit {
		return out, nil
	}

	var candidates []DaemonTaskRecord
	for _, rec := range s.rows {
		if rec.Status != DaemonTaskStatusQueued {
			continue
		}
		if _, ok := rtSet[rec.RuntimeID]; !ok {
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
		if len(out) >= limit {
			break
		}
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
		cand.FirstDispatchedAt = &now
		cand.DispatchedAt = &now
		cand.PrepareLeaseExpiresAt = &leaseUntil
		cand.ClaimGen++
		cand.LastActivityAt = now
		cand.UpdatedAt = now
		if bootID != "" {
			cand.BootID = bootID
		}
		s.rows[cand.TaskID] = cand
		out = append(out, cand)
	}
	return out, nil
}

func (s *MemoryDaemonTaskStore) ExtendTaskPrepareLease(_ context.Context, taskID, runtimeID string, expectedClaimGen int64, lease time.Duration) (bool, error) {
	taskID = strings.TrimSpace(taskID)
	runtimeID = strings.TrimSpace(runtimeID)
	if taskID == "" {
		return false, ErrTaskNotFound
	}
	if lease <= 0 {
		lease = DefaultTaskPrepareLease
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.rows[taskID]
	if !ok {
		return false, ErrTaskNotFound
	}
	switch rec.Status {
	case DaemonTaskStatusCancelling, DaemonTaskStatusCancelled:
		return false, ErrTaskCancelled
	case DaemonTaskStatusSucceeded, DaemonTaskStatusFailed:
		return false, ErrTaskTerminal
	case DaemonTaskStatusRunning:
		if expectedClaimGen > 0 && rec.ClaimGen != expectedClaimGen {
			return false, ErrTaskStaleClaim
		}
		return false, nil
	case DaemonTaskStatusDispatched:
	default:
		return false, ErrTaskStaleClaim
	}
	if runtimeID != "" && rec.RuntimeID != runtimeID {
		return false, ErrTaskStaleClaim
	}
	if expectedClaimGen > 0 && rec.ClaimGen != expectedClaimGen {
		return false, ErrTaskStaleClaim
	}
	now := s.now()
	exp := now.Add(lease)
	rec.PrepareLeaseExpiresAt = &exp
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	s.rows[taskID] = rec
	return true, nil
}

func (s *MemoryDaemonTaskStore) PinTaskSession(_ context.Context, taskID, sessionID string) error {
	taskID = strings.TrimSpace(taskID)
	sessionID = strings.TrimSpace(sessionID)
	if taskID == "" || sessionID == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.rows[taskID]
	if !ok {
		return nil
	}
	if IsActiveDaemonTaskStatus(rec.Status) || (rec.Status == DaemonTaskStatusCancelled && rec.SessionID == "") {
		rec.SessionID = sessionID
		rec.UpdatedAt = s.now()
		s.rows[taskID] = rec
	}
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
	leaseUntil := now.Add(DefaultTaskPrepareLease)
	rec.Status = DaemonTaskStatusDispatched
	rec.FirstDispatchedAt = &now
	rec.DispatchedAt = &now
	rec.PrepareLeaseExpiresAt = &leaseUntil
	rec.ClaimGen++
	if b := strings.TrimSpace(bootID); b != "" {
		rec.BootID = b
	}
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	s.rows[id] = rec
	return true, nil
}

func (s *MemoryDaemonTaskStore) TransitionTaskStarted(_ context.Context, taskID, runtimeID, bootID, sessionID string, expectedClaimGen int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimSpace(taskID)
	runtimeID = strings.TrimSpace(runtimeID)
	bootID = strings.TrimSpace(bootID)
	rec, ok := s.rows[id]
	if !ok {
		return ErrTaskNotFound
	}
	switch rec.Status {
	case DaemonTaskStatusCancelling, DaemonTaskStatusCancelled:
		return ErrTaskCancelled
	case DaemonTaskStatusSucceeded, DaemonTaskStatusFailed:
		return ErrTaskTerminal
	case DaemonTaskStatusDispatched, DaemonTaskStatusRunning:
	default:
		return ErrTaskStaleClaim
	}
	if runtimeID != "" && rec.RuntimeID != runtimeID {
		return ErrTaskStaleClaim
	}
	if expectedClaimGen > 0 && rec.ClaimGen != expectedClaimGen {
		return ErrTaskStaleClaim
	}
	if bootID != "" && strings.TrimSpace(rec.BootID) != "" && rec.BootID != bootID {
		return ErrTaskStaleClaim
	}
	now := s.now()
	rec.Status = DaemonTaskStatusRunning
	rec.PrepareLeaseExpiresAt = nil
	if sid := strings.TrimSpace(sessionID); sid != "" {
		rec.SessionID = sid
	}
	rec.LastActivityAt = now
	rec.UpdatedAt = now
	s.rows[id] = rec
	return nil
}

func (s *MemoryDaemonTaskStore) RequeueDispatchedTask(_ context.Context, taskID string, expectedClaimGen int64) error {
	id := strings.TrimSpace(taskID)
	if id == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.rows[id]
	if !ok || rec.Status != DaemonTaskStatusDispatched {
		return nil
	}
	if expectedClaimGen > 0 && rec.ClaimGen != expectedClaimGen {
		return nil
	}
	rec.Status = DaemonTaskStatusQueued
	rec.DispatchedAt = nil
	rec.PrepareLeaseExpiresAt = nil
	rec.UpdatedAt = s.now()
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
	rec.PrepareLeaseExpiresAt = nil
	rec.UpdatedAt = s.now()
	s.rows[id] = rec
	if list := s.supplements[id]; len(list) > 0 {
		for i := range list {
			if list[i].Status == DaemonSupplementStatusPending {
				list[i].Status = DaemonSupplementStatusExpired
			}
		}
		s.supplements[id] = list
	}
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
	now := s.now()
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []DaemonTaskRecord
	for _, rec := range s.rows {
		if rec.Status != DaemonTaskStatusDispatched {
			continue
		}
		firstAt := rec.FirstDispatchedAt
		if firstAt == nil {
			firstAt = rec.DispatchedAt
		}
		if firstAt != nil && firstAt.Before(cutoff) {
			if rec.PrepareLeaseExpiresAt != nil && !rec.PrepareLeaseExpiresAt.Before(now) {
				continue
			}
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
	rec.SenderID = strings.TrimSpace(rec.SenderID)
	rec.SenderName = strings.TrimSpace(rec.SenderName)
	rec.Prompt = strings.TrimSpace(rec.Prompt)
	rec.ClientRequestID = strings.TrimSpace(rec.ClientRequestID)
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
	task, ok := s.rows[rec.TaskID]
	if !ok || (task.Status != DaemonTaskStatusDispatched && task.Status != DaemonTaskStatusRunning) {
		return DaemonTaskSupplementRecord{}, ErrTaskNotSupplementable
	}
	existingList := s.supplements[rec.TaskID]
	if rec.ClientRequestID != "" {
		for i := len(existingList) - 1; i >= 0; i-- {
			if existingList[i].ClientRequestID == rec.ClientRequestID {
				return existingList[i], nil
			}
		}
	} else {
		cutoff := rec.CreatedAt.Add(-supplementDedupWindow)
		for i := len(existingList) - 1; i >= 0; i-- {
			ex := existingList[i]
			if ex.SenderID == rec.SenderID && ex.Prompt == rec.Prompt && !ex.CreatedAt.Before(cutoff) {
				return ex, nil
			}
		}
	}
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
