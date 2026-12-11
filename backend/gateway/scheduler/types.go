package scheduler

import "time"

const (
	ScheduleTypeCron     = "cron"
	ScheduleTypeInterval = "interval"
	ScheduleTypeOnce     = "once"

	TriggerScheduled = "scheduled"
	TriggerManual    = "manual"

	RunStatusRunning        = "running"
	RunStatusSucceeded      = "succeeded"
	RunStatusFailed         = "failed"
	RunStatusSkippedOffline = "skipped_offline"
	RunStatusSkippedOverlap = "skipped_overlap"

	DefaultTimezone    = "Asia/Shanghai"
	MinIntervalMinutes = 1
	MaxIntervalMinutes = 10080

	CheckinStatusBaseline    = "baseline"
	CheckinStatusIdle        = "idle"
	CheckinStatusRunning     = "running"
	CheckinStatusSucceeded   = "succeeded"
	CheckinStatusFailed      = "failed"
	CheckinStatusSkippedBusy = "skipped_busy"
)

// AgentCheckinCursor tracks the per-(agent, group) progress of periodic check-ins.
type AgentCheckinCursor struct {
	AgentID        string    `json:"agentId"`
	GroupID        string    `json:"groupId"`
	WorkspaceID    string    `json:"workspaceId"`
	LastCheckedSeq int64     `json:"lastCheckedSeq"`
	LastCheckinAt  time.Time `json:"lastCheckinAt"`
	LastStatus     string    `json:"lastStatus,omitempty"`
	LastError      string    `json:"lastError,omitempty"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

// ScheduleSpec captures the scheduling parameters of a job.
type ScheduleSpec struct {
	ScheduleType    string `json:"scheduleType"`
	CronExpr        string `json:"cronExpr,omitempty"`
	IntervalMinutes int    `json:"intervalMinutes,omitempty"`
	RunAt           string `json:"runAt,omitempty"`
	Timezone        string `json:"timezone,omitempty"`
}

// ScheduledJob represents one persistent scheduled task bound to a group and an owned agent.
type ScheduledJob struct {
	ID              string     `json:"id"`
	WorkspaceID     string     `json:"workspaceId"`
	GroupID         string     `json:"groupId"`
	Name            string     `json:"name"`
	Prompt          string     `json:"prompt"`
	AgentID         string     `json:"agentId"`
	AgentName       string     `json:"agentName"`
	OwnerID         string     `json:"ownerId"`
	ScheduleType    string     `json:"scheduleType"`
	CronExpr        string     `json:"cronExpr,omitempty"`
	IntervalMinutes int        `json:"intervalMinutes,omitempty"`
	RunAt           string     `json:"runAt,omitempty"`
	Timezone        string     `json:"timezone"`
	Enabled         bool       `json:"enabled"`
	NextRunAt       *time.Time `json:"nextRunAt"`
	LastRunAt       *time.Time `json:"lastRunAt"`
	LastStatus      string     `json:"lastStatus,omitempty"`
	LastError       string     `json:"lastError,omitempty"`
	CreatedAt       time.Time  `json:"createdAt"`
	UpdatedAt       time.Time  `json:"updatedAt"`
}

// Spec extracts the ScheduleSpec for computing next run times.
func (j ScheduledJob) Spec() ScheduleSpec {
	return ScheduleSpec{
		ScheduleType:    j.ScheduleType,
		CronExpr:        j.CronExpr,
		IntervalMinutes: j.IntervalMinutes,
		RunAt:           j.RunAt,
		Timezone:        j.Timezone,
	}
}

// ScheduledJobRun records a single execution or skip attempt of a ScheduledJob.
type ScheduledJobRun struct {
	ID          string     `json:"id"`
	JobID       string     `json:"jobId"`
	GroupID     string     `json:"groupId"`
	AgentID     string     `json:"agentId"`
	TriggerType string     `json:"triggerType"`
	Status      string     `json:"status"`
	MessageID   string     `json:"messageId,omitempty"`
	Error       string     `json:"error,omitempty"`
	StartedAt   time.Time  `json:"startedAt"`
	FinishedAt  *time.Time `json:"finishedAt"`
	DurationMs  int64      `json:"durationMs"`
}

// CreateJobInput is the request payload for creating a scheduled job.
type CreateJobInput struct {
	Name            string `json:"name"`
	Prompt          string `json:"prompt"`
	AgentID         string `json:"agentId"`
	ScheduleType    string `json:"scheduleType"`
	CronExpr        string `json:"cronExpr"`
	IntervalMinutes int    `json:"intervalMinutes"`
	RunAt           string `json:"runAt"`
	Timezone        string `json:"timezone"`
	Enabled         *bool  `json:"enabled"`
}

// UpdateJobInput is the partial-update request payload for patching a scheduled job.
type UpdateJobInput struct {
	Name            *string `json:"name"`
	Prompt          *string `json:"prompt"`
	AgentID         *string `json:"agentId"`
	ScheduleType    *string `json:"scheduleType"`
	CronExpr        *string `json:"cronExpr"`
	IntervalMinutes *int    `json:"intervalMinutes"`
	RunAt           *string `json:"runAt"`
	Timezone        *string `json:"timezone"`
	Enabled         *bool   `json:"enabled"`
}

func cloneTimePtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	v := t.UTC()
	return &v
}

func cloneJob(j ScheduledJob) ScheduledJob {
	j.NextRunAt = cloneTimePtr(j.NextRunAt)
	j.LastRunAt = cloneTimePtr(j.LastRunAt)
	j.CreatedAt = j.CreatedAt.UTC()
	j.UpdatedAt = j.UpdatedAt.UTC()
	return j
}

func cloneRun(r ScheduledJobRun) ScheduledJobRun {
	r.StartedAt = r.StartedAt.UTC()
	r.FinishedAt = cloneTimePtr(r.FinishedAt)
	return r
}

func cloneCheckinCursor(c AgentCheckinCursor) AgentCheckinCursor {
	c.LastCheckinAt = c.LastCheckinAt.UTC()
	c.UpdatedAt = c.UpdatedAt.UTC()
	return c
}
