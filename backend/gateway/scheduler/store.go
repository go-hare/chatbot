package scheduler

import (
	"context"
	"time"
)

// Store persists scheduled jobs and their execution runs.
type Store interface {
	ListByGroup(ctx context.Context, groupID string) ([]ScheduledJob, error)
	ListByWorkspace(ctx context.Context, workspaceID string) ([]ScheduledJob, error)
	Get(ctx context.Context, jobID string) (ScheduledJob, error)
	Create(ctx context.Context, job ScheduledJob) (ScheduledJob, error)
	Update(ctx context.Context, job ScheduledJob) (ScheduledJob, error)
	Delete(ctx context.Context, groupID, jobID string) error
	ListDueEnabled(ctx context.Context, now time.Time) ([]ScheduledJob, error)
	CreateRun(ctx context.Context, run ScheduledJobRun) (ScheduledJobRun, error)
	UpdateRun(ctx context.Context, run ScheduledJobRun) (ScheduledJobRun, error)
	ListRuns(ctx context.Context, jobID string, limit int) ([]ScheduledJobRun, error)
	GetCheckinCursor(ctx context.Context, agentID, groupID string) (AgentCheckinCursor, bool, error)
	UpsertCheckinCursor(ctx context.Context, cursor AgentCheckinCursor) (AgentCheckinCursor, error)
	DeleteCheckinCursorsForAgent(ctx context.Context, agentID string) error
	DeleteCheckinCursorsForGroup(ctx context.Context, groupID string) error
}

// LeaseStore is an optional multi-node extension implemented by PostgresStore
// so 2+ gateway replicas never double-fire due scheduled jobs or check-ins.
type LeaseStore interface {
	ClaimDueEnabled(ctx context.Context, now time.Time, runnerID string, lease time.Duration) ([]ScheduledJob, error)
	ReleaseJobLease(ctx context.Context, jobID, runnerID string) error
	TryClaimCheckinLease(ctx context.Context, agentID, groupID, workspaceID, runnerID string, now time.Time, lease time.Duration) (bool, error)
}
