package scheduler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"chatbot/backend/pkg/boot"
	"chatbot/backend/pkg/errno"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const scheduledJobsDDL = `
CREATE TABLE IF NOT EXISTS scheduled_jobs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    agent_name TEXT NOT NULL DEFAULT '',
    owner_id TEXT NOT NULL,
    schedule_type TEXT NOT NULL,
    cron_expr TEXT NOT NULL DEFAULT '',
    interval_minutes INTEGER NOT NULL DEFAULT 0,
    run_at TEXT NOT NULL DEFAULT '',
    timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    next_run_at TIMESTAMPTZ,
    last_run_at TIMESTAMPTZ,
    last_status TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_group_id
    ON scheduled_jobs (group_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due
    ON scheduled_jobs (enabled, next_run_at);

CREATE TABLE IF NOT EXISTS scheduled_job_runs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    status TEXT NOT NULL,
    message_id TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    started_at TIMESTAMPTZ NOT NULL,
    finished_at TIMESTAMPTZ,
    duration_ms BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_scheduled_job_runs_job_started
    ON scheduled_job_runs (job_id, started_at DESC);

CREATE TABLE IF NOT EXISTS agent_checkin_cursors (
    agent_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL DEFAULT '',
    last_checked_seq BIGINT NOT NULL DEFAULT 0,
    last_checkin_at TIMESTAMPTZ NOT NULL,
    last_status TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (agent_id, group_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_checkin_cursors_agent
    ON agent_checkin_cursors (agent_id);

ALTER TABLE scheduled_jobs ADD COLUMN IF NOT EXISTS claimed_by TEXT NOT NULL DEFAULT '';
ALTER TABLE scheduled_jobs ADD COLUMN IF NOT EXISTS claimed_until TIMESTAMPTZ;
ALTER TABLE agent_checkin_cursors ADD COLUMN IF NOT EXISTS claimed_by TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_checkin_cursors ADD COLUMN IF NOT EXISTS claimed_until TIMESTAMPTZ;
`

type scheduledJobRow struct {
	ID              string     `gorm:"column:id;primaryKey"`
	WorkspaceID     string     `gorm:"column:workspace_id"`
	GroupID         string     `gorm:"column:group_id"`
	Name            string     `gorm:"column:name"`
	Prompt          string     `gorm:"column:prompt"`
	AgentID         string     `gorm:"column:agent_id"`
	AgentName       string     `gorm:"column:agent_name"`
	OwnerID         string     `gorm:"column:owner_id"`
	ScheduleType    string     `gorm:"column:schedule_type"`
	CronExpr        string     `gorm:"column:cron_expr"`
	IntervalMinutes int        `gorm:"column:interval_minutes"`
	RunAt           string     `gorm:"column:run_at"`
	Timezone        string     `gorm:"column:timezone"`
	Enabled         bool       `gorm:"column:enabled"`
	NextRunAt       *time.Time `gorm:"column:next_run_at"`
	LastRunAt       *time.Time `gorm:"column:last_run_at"`
	LastStatus      string     `gorm:"column:last_status"`
	LastError       string     `gorm:"column:last_error"`
	CreatedAt       time.Time  `gorm:"column:created_at"`
	UpdatedAt       time.Time  `gorm:"column:updated_at"`
}

func (scheduledJobRow) TableName() string { return "scheduled_jobs" }

func toJobRow(j ScheduledJob) scheduledJobRow {
	return scheduledJobRow{
		ID:              j.ID,
		WorkspaceID:     j.WorkspaceID,
		GroupID:         j.GroupID,
		Name:            j.Name,
		Prompt:          j.Prompt,
		AgentID:         j.AgentID,
		AgentName:       j.AgentName,
		OwnerID:         j.OwnerID,
		ScheduleType:    j.ScheduleType,
		CronExpr:        j.CronExpr,
		IntervalMinutes: j.IntervalMinutes,
		RunAt:           j.RunAt,
		Timezone:        j.Timezone,
		Enabled:         j.Enabled,
		NextRunAt:       cloneTimePtr(j.NextRunAt),
		LastRunAt:       cloneTimePtr(j.LastRunAt),
		LastStatus:      j.LastStatus,
		LastError:       j.LastError,
		CreatedAt:       j.CreatedAt.UTC(),
		UpdatedAt:       j.UpdatedAt.UTC(),
	}
}

func (r scheduledJobRow) toDomain() ScheduledJob {
	return ScheduledJob{
		ID:              r.ID,
		WorkspaceID:     r.WorkspaceID,
		GroupID:         r.GroupID,
		Name:            r.Name,
		Prompt:          r.Prompt,
		AgentID:         r.AgentID,
		AgentName:       r.AgentName,
		OwnerID:         r.OwnerID,
		ScheduleType:    r.ScheduleType,
		CronExpr:        r.CronExpr,
		IntervalMinutes: r.IntervalMinutes,
		RunAt:           r.RunAt,
		Timezone:        r.Timezone,
		Enabled:         r.Enabled,
		NextRunAt:       cloneTimePtr(r.NextRunAt),
		LastRunAt:       cloneTimePtr(r.LastRunAt),
		LastStatus:      r.LastStatus,
		LastError:       r.LastError,
		CreatedAt:       r.CreatedAt.UTC(),
		UpdatedAt:       r.UpdatedAt.UTC(),
	}
}

type scheduledJobRunRow struct {
	ID          string     `gorm:"column:id;primaryKey"`
	JobID       string     `gorm:"column:job_id"`
	GroupID     string     `gorm:"column:group_id"`
	AgentID     string     `gorm:"column:agent_id"`
	TriggerType string     `gorm:"column:trigger_type"`
	Status      string     `gorm:"column:status"`
	MessageID   string     `gorm:"column:message_id"`
	Error       string     `gorm:"column:error"`
	StartedAt   time.Time  `gorm:"column:started_at"`
	FinishedAt  *time.Time `gorm:"column:finished_at"`
	DurationMs  int64      `gorm:"column:duration_ms"`
}

func (scheduledJobRunRow) TableName() string { return "scheduled_job_runs" }

func toRunRow(r ScheduledJobRun) scheduledJobRunRow {
	return scheduledJobRunRow{
		ID:          r.ID,
		JobID:       r.JobID,
		GroupID:     r.GroupID,
		AgentID:     r.AgentID,
		TriggerType: r.TriggerType,
		Status:      r.Status,
		MessageID:   r.MessageID,
		Error:       r.Error,
		StartedAt:   r.StartedAt.UTC(),
		FinishedAt:  cloneTimePtr(r.FinishedAt),
		DurationMs:  r.DurationMs,
	}
}

func (r scheduledJobRunRow) toDomain() ScheduledJobRun {
	return ScheduledJobRun{
		ID:          r.ID,
		JobID:       r.JobID,
		GroupID:     r.GroupID,
		AgentID:     r.AgentID,
		TriggerType: r.TriggerType,
		Status:      r.Status,
		MessageID:   r.MessageID,
		Error:       r.Error,
		StartedAt:   r.StartedAt.UTC(),
		FinishedAt:  cloneTimePtr(r.FinishedAt),
		DurationMs:  r.DurationMs,
	}
}

// PostgresStore persists scheduled jobs and runs in PostgreSQL via GORM.
type PostgresStore struct {
	db *gorm.DB
}

var _ Store = (*PostgresStore)(nil)

// NewPostgresStore initializes a PostgresStore and ensures scheduled_jobs and scheduled_job_runs exist idempotently.
func NewPostgresStore(db boot.Database) (*PostgresStore, error) {
	if db == nil || db.GORM() == nil {
		return nil, fmt.Errorf("postgres scheduler store 缺少已初始化数据库")
	}
	s := &PostgresStore{db: db.GORM()}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := s.db.WithContext(ctx).Exec(scheduledJobsDDL).Error; err != nil {
		return nil, fmt.Errorf("初始化 scheduled_jobs 表失败: %w", err)
	}
	return s, nil
}

func (s *PostgresStore) ListByGroup(ctx context.Context, groupID string) ([]ScheduledJob, error) {
	var rows []scheduledJobRow
	if err := s.db.WithContext(ctx).
		Where("group_id = ?", groupID).
		Order("created_at DESC, id ASC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]ScheduledJob, len(rows))
	for i, r := range rows {
		out[i] = r.toDomain()
	}
	return out, nil
}

func (s *PostgresStore) ListByWorkspace(ctx context.Context, workspaceID string) ([]ScheduledJob, error) {
	var rows []scheduledJobRow
	if err := s.db.WithContext(ctx).
		Where("workspace_id = ?", workspaceID).
		Order("created_at DESC, id ASC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]ScheduledJob, len(rows))
	for i, r := range rows {
		out[i] = r.toDomain()
	}
	return out, nil
}

func (s *PostgresStore) Get(ctx context.Context, jobID string) (ScheduledJob, error) {
	var row scheduledJobRow
	err := s.db.WithContext(ctx).Where("id = ?", jobID).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return ScheduledJob{}, errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务不存在")
	}
	if err != nil {
		return ScheduledJob{}, err
	}
	return row.toDomain(), nil
}

func (s *PostgresStore) Create(ctx context.Context, job ScheduledJob) (ScheduledJob, error) {
	row := toJobRow(job)
	if err := s.db.WithContext(ctx).Create(&row).Error; err != nil {
		return ScheduledJob{}, err
	}
	return row.toDomain(), nil
}

func (s *PostgresStore) Update(ctx context.Context, job ScheduledJob) (ScheduledJob, error) {
	row := toJobRow(job)
	res := s.db.WithContext(ctx).
		Model(&scheduledJobRow{}).
		Where("id = ?", row.ID).
		Updates(map[string]any{
			"workspace_id":     row.WorkspaceID,
			"group_id":         row.GroupID,
			"name":             row.Name,
			"prompt":           row.Prompt,
			"agent_id":         row.AgentID,
			"agent_name":       row.AgentName,
			"owner_id":         row.OwnerID,
			"schedule_type":    row.ScheduleType,
			"cron_expr":        row.CronExpr,
			"interval_minutes": row.IntervalMinutes,
			"run_at":           row.RunAt,
			"timezone":         row.Timezone,
			"enabled":          row.Enabled,
			"next_run_at":      row.NextRunAt,
			"last_run_at":      row.LastRunAt,
			"last_status":      row.LastStatus,
			"last_error":       row.LastError,
			"updated_at":       row.UpdatedAt,
		})
	if res.Error != nil {
		return ScheduledJob{}, res.Error
	}
	if res.RowsAffected == 0 {
		return ScheduledJob{}, errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务不存在")
	}
	return row.toDomain(), nil
}

func (s *PostgresStore) Delete(ctx context.Context, groupID, jobID string) error {
	q := s.db.WithContext(ctx).Where("id = ?", jobID)
	if groupID != "" {
		q = q.Where("group_id = ?", groupID)
	}
	res := q.Delete(&scheduledJobRow{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务不存在")
	}
	return nil
}

func (s *PostgresStore) ListDueEnabled(ctx context.Context, now time.Time) ([]ScheduledJob, error) {
	var rows []scheduledJobRow
	if err := s.db.WithContext(ctx).
		Where("enabled = TRUE AND next_run_at IS NOT NULL AND next_run_at <= ?", now.UTC()).
		Order("next_run_at ASC, id ASC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]ScheduledJob, len(rows))
	for i, r := range rows {
		out[i] = r.toDomain()
	}
	return out, nil
}

// ClaimDueEnabled atomically claims due enabled jobs using FOR UPDATE SKIP LOCKED
// and sets a bounded lease (`claimed_by`, `claimed_until`) so 2+ gateway replicas
// never double-fire the same scheduled job.
func (s *PostgresStore) ClaimDueEnabled(ctx context.Context, now time.Time, runnerID string, lease time.Duration) ([]ScheduledJob, error) {
	if lease <= 0 {
		lease = defaultRunTimeout
	}
	nowUTC := now.UTC()
	until := nowUTC.Add(lease)
	var claimed []ScheduledJob
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var rows []scheduledJobRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Where("enabled = TRUE AND next_run_at IS NOT NULL AND next_run_at <= ? AND (claimed_until IS NULL OR claimed_until <= ?)", nowUTC, nowUTC).
			Order("next_run_at ASC, id ASC").
			Limit(50).
			Find(&rows).Error; err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		ids := make([]string, len(rows))
		for i, r := range rows {
			ids[i] = r.ID
		}
		if err := tx.Table("scheduled_jobs").
			Where("id IN ?", ids).
			Updates(map[string]any{
				"claimed_by":    runnerID,
				"claimed_until": until,
				"updated_at":    nowUTC,
			}).Error; err != nil {
			return err
		}
		claimed = make([]ScheduledJob, len(rows))
		for i, r := range rows {
			claimed[i] = r.toDomain()
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return claimed, nil
}

func (s *PostgresStore) ReleaseJobLease(ctx context.Context, jobID, runnerID string) error {
	if jobID == "" {
		return nil
	}
	q := s.db.WithContext(ctx).Table("scheduled_jobs").Where("id = ?", jobID)
	if runnerID != "" {
		q = q.Where("claimed_by = ?", runnerID)
	}
	return q.Updates(map[string]any{
		"claimed_by":    "",
		"claimed_until": nil,
	}).Error
}

func (s *PostgresStore) TryClaimCheckinLease(ctx context.Context, agentID, groupID, workspaceID, runnerID string, now time.Time, lease time.Duration) (bool, error) {
	if agentID == "" || groupID == "" {
		return false, nil
	}
	if lease <= 0 {
		lease = defaultRunTimeout
	}
	nowUTC := now.UTC()
	until := nowUTC.Add(lease)
	res := s.db.WithContext(ctx).Exec(`
INSERT INTO agent_checkin_cursors (agent_id, group_id, workspace_id, last_checked_seq, last_checkin_at, last_status, last_error, updated_at, claimed_by, claimed_until)
VALUES (?, ?, ?, 0, ?, '', '', ?, ?, ?)
ON CONFLICT (agent_id, group_id) DO UPDATE
SET claimed_by = EXCLUDED.claimed_by,
    claimed_until = EXCLUDED.claimed_until,
    updated_at = EXCLUDED.updated_at
WHERE agent_checkin_cursors.claimed_until IS NULL OR agent_checkin_cursors.claimed_until <= ?
`, agentID, groupID, workspaceID, nowUTC, nowUTC, runnerID, until, nowUTC)
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected > 0, nil
}

func (s *PostgresStore) CreateRun(ctx context.Context, run ScheduledJobRun) (ScheduledJobRun, error) {
	row := toRunRow(run)
	if err := s.db.WithContext(ctx).Create(&row).Error; err != nil {
		return ScheduledJobRun{}, err
	}
	return row.toDomain(), nil
}

func (s *PostgresStore) UpdateRun(ctx context.Context, run ScheduledJobRun) (ScheduledJobRun, error) {
	row := toRunRow(run)
	res := s.db.WithContext(ctx).
		Model(&scheduledJobRunRow{}).
		Where("id = ?", row.ID).
		Updates(map[string]any{
			"status":      row.Status,
			"message_id":  row.MessageID,
			"error":       row.Error,
			"finished_at": row.FinishedAt,
			"duration_ms": row.DurationMs,
		})
	if res.Error != nil {
		return ScheduledJobRun{}, res.Error
	}
	if res.RowsAffected == 0 {
		return ScheduledJobRun{}, errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务执行记录不存在")
	}
	return row.toDomain(), nil
}

func (s *PostgresStore) ListRuns(ctx context.Context, jobID string, limit int) ([]ScheduledJobRun, error) {
	if limit <= 0 {
		limit = 20
	}
	var rows []scheduledJobRunRow
	if err := s.db.WithContext(ctx).
		Where("job_id = ?", jobID).
		Order("started_at DESC, id DESC").
		Limit(limit).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]ScheduledJobRun, len(rows))
	for i, r := range rows {
		out[i] = r.toDomain()
	}
	return out, nil
}

type agentCheckinCursorRow struct {
	AgentID        string    `gorm:"column:agent_id;primaryKey"`
	GroupID        string    `gorm:"column:group_id;primaryKey"`
	WorkspaceID    string    `gorm:"column:workspace_id"`
	LastCheckedSeq int64     `gorm:"column:last_checked_seq"`
	LastCheckinAt  time.Time `gorm:"column:last_checkin_at"`
	LastStatus     string    `gorm:"column:last_status"`
	LastError      string    `gorm:"column:last_error"`
	UpdatedAt      time.Time `gorm:"column:updated_at"`
}

func (agentCheckinCursorRow) TableName() string { return "agent_checkin_cursors" }

func toCheckinCursorRow(c AgentCheckinCursor) agentCheckinCursorRow {
	return agentCheckinCursorRow{
		AgentID:        c.AgentID,
		GroupID:        c.GroupID,
		WorkspaceID:    c.WorkspaceID,
		LastCheckedSeq: c.LastCheckedSeq,
		LastCheckinAt:  c.LastCheckinAt.UTC(),
		LastStatus:     c.LastStatus,
		LastError:      c.LastError,
		UpdatedAt:      c.UpdatedAt.UTC(),
	}
}

func (r agentCheckinCursorRow) toDomain() AgentCheckinCursor {
	return AgentCheckinCursor{
		AgentID:        r.AgentID,
		GroupID:        r.GroupID,
		WorkspaceID:    r.WorkspaceID,
		LastCheckedSeq: r.LastCheckedSeq,
		LastCheckinAt:  r.LastCheckinAt.UTC(),
		LastStatus:     r.LastStatus,
		LastError:      r.LastError,
		UpdatedAt:      r.UpdatedAt.UTC(),
	}
}

func (s *PostgresStore) GetCheckinCursor(ctx context.Context, agentID, groupID string) (AgentCheckinCursor, bool, error) {
	var row agentCheckinCursorRow
	err := s.db.WithContext(ctx).
		Where("agent_id = ? AND group_id = ?", agentID, groupID).
		First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return AgentCheckinCursor{}, false, nil
	}
	if err != nil {
		return AgentCheckinCursor{}, false, err
	}
	return row.toDomain(), true, nil
}

func (s *PostgresStore) UpsertCheckinCursor(ctx context.Context, cursor AgentCheckinCursor) (AgentCheckinCursor, error) {
	row := toCheckinCursorRow(cursor)
	if err := s.db.WithContext(ctx).
		Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "agent_id"}, {Name: "group_id"}},
			DoUpdates: clause.AssignmentColumns([]string{
				"workspace_id",
				"last_checked_seq",
				"last_checkin_at",
				"last_status",
				"last_error",
				"updated_at",
			}),
		}).
		Create(&row).Error; err != nil {
		return AgentCheckinCursor{}, err
	}
	return row.toDomain(), nil
}

func (s *PostgresStore) DeleteCheckinCursorsForAgent(ctx context.Context, agentID string) error {
	return s.db.WithContext(ctx).
		Where("agent_id = ?", agentID).
		Delete(&agentCheckinCursorRow{}).Error
}

func (s *PostgresStore) DeleteCheckinCursorsForGroup(ctx context.Context, groupID string) error {
	return s.db.WithContext(ctx).
		Where("group_id = ?", groupID).
		Delete(&agentCheckinCursorRow{}).Error
}
