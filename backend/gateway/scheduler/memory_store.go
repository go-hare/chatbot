package scheduler

import (
	"cmp"
	"context"
	"net/http"
	"slices"
	"sync"
	"time"

	"chatbot/backend/pkg/errno"
)

// MemoryStore is a mutex-protected in-memory Store for unit tests and no-DB runs.
type MemoryStore struct {
	mu       sync.RWMutex
	jobs     map[string]ScheduledJob
	runs     map[string]ScheduledJobRun
	checkins map[string]AgentCheckinCursor
}

var _ Store = (*MemoryStore)(nil)

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		jobs:     make(map[string]ScheduledJob),
		runs:     make(map[string]ScheduledJobRun),
		checkins: make(map[string]AgentCheckinCursor),
	}
}

func checkinCursorKey(agentID, groupID string) string {
	return agentID + "\x00" + groupID
}

func (s *MemoryStore) ListByGroup(_ context.Context, groupID string) ([]ScheduledJob, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	out := make([]ScheduledJob, 0)
	for _, job := range s.jobs {
		if job.GroupID == groupID {
			out = append(out, cloneJob(job))
		}
	}
	slices.SortFunc(out, func(a, b ScheduledJob) int {
		if c := b.CreatedAt.Compare(a.CreatedAt); c != 0 {
			return c
		}
		return cmp.Compare(a.ID, b.ID)
	})
	return out, nil
}

func (s *MemoryStore) ListByWorkspace(_ context.Context, workspaceID string) ([]ScheduledJob, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	out := make([]ScheduledJob, 0)
	for _, job := range s.jobs {
		if job.WorkspaceID == workspaceID {
			out = append(out, cloneJob(job))
		}
	}
	slices.SortFunc(out, func(a, b ScheduledJob) int {
		if c := b.CreatedAt.Compare(a.CreatedAt); c != 0 {
			return c
		}
		return cmp.Compare(a.ID, b.ID)
	})
	return out, nil
}

func (s *MemoryStore) Get(_ context.Context, jobID string) (ScheduledJob, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	job, ok := s.jobs[jobID]
	if !ok {
		return ScheduledJob{}, errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务不存在")
	}
	return cloneJob(job), nil
}

func (s *MemoryStore) Create(_ context.Context, job ScheduledJob) (ScheduledJob, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	saved := cloneJob(job)
	s.jobs[saved.ID] = saved
	return cloneJob(saved), nil
}

func (s *MemoryStore) Update(_ context.Context, job ScheduledJob) (ScheduledJob, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, ok := s.jobs[job.ID]; !ok {
		return ScheduledJob{}, errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务不存在")
	}
	saved := cloneJob(job)
	s.jobs[saved.ID] = saved
	return cloneJob(saved), nil
}

func (s *MemoryStore) Delete(_ context.Context, groupID, jobID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	job, ok := s.jobs[jobID]
	if !ok || (groupID != "" && job.GroupID != groupID) {
		return errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务不存在")
	}
	delete(s.jobs, jobID)
	for runID, run := range s.runs {
		if run.JobID == jobID {
			delete(s.runs, runID)
		}
	}
	return nil
}

func (s *MemoryStore) ListDueEnabled(_ context.Context, now time.Time) ([]ScheduledJob, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	out := make([]ScheduledJob, 0)
	for _, job := range s.jobs {
		if !job.Enabled || job.NextRunAt == nil {
			continue
		}
		if !job.NextRunAt.After(now) {
			out = append(out, cloneJob(job))
		}
	}
	slices.SortFunc(out, func(a, b ScheduledJob) int {
		if c := a.NextRunAt.Compare(*b.NextRunAt); c != 0 {
			return c
		}
		return cmp.Compare(a.ID, b.ID)
	})
	return out, nil
}

func (s *MemoryStore) CreateRun(_ context.Context, run ScheduledJobRun) (ScheduledJobRun, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	saved := cloneRun(run)
	s.runs[saved.ID] = saved
	return cloneRun(saved), nil
}

func (s *MemoryStore) UpdateRun(_ context.Context, run ScheduledJobRun) (ScheduledJobRun, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, ok := s.runs[run.ID]; !ok {
		return ScheduledJobRun{}, errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务执行记录不存在")
	}
	saved := cloneRun(run)
	s.runs[saved.ID] = saved
	return cloneRun(saved), nil
}

func (s *MemoryStore) ListRuns(_ context.Context, jobID string, limit int) ([]ScheduledJobRun, error) {
	if limit <= 0 {
		limit = 20
	}
	s.mu.RLock()
	defer s.mu.RUnlock()

	out := make([]ScheduledJobRun, 0)
	for _, run := range s.runs {
		if run.JobID == jobID {
			out = append(out, cloneRun(run))
		}
	}
	slices.SortFunc(out, func(a, b ScheduledJobRun) int {
		if c := b.StartedAt.Compare(a.StartedAt); c != 0 {
			return c
		}
		return cmp.Compare(b.ID, a.ID)
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (s *MemoryStore) GetCheckinCursor(_ context.Context, agentID, groupID string) (AgentCheckinCursor, bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	cur, ok := s.checkins[checkinCursorKey(agentID, groupID)]
	if !ok {
		return AgentCheckinCursor{}, false, nil
	}
	return cloneCheckinCursor(cur), true, nil
}

func (s *MemoryStore) UpsertCheckinCursor(_ context.Context, cursor AgentCheckinCursor) (AgentCheckinCursor, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	saved := cloneCheckinCursor(cursor)
	s.checkins[checkinCursorKey(saved.AgentID, saved.GroupID)] = saved
	return cloneCheckinCursor(saved), nil
}

func (s *MemoryStore) DeleteCheckinCursorsForAgent(_ context.Context, agentID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	for k, cur := range s.checkins {
		if cur.AgentID == agentID {
			delete(s.checkins, k)
		}
	}
	return nil
}

func (s *MemoryStore) DeleteCheckinCursorsForGroup(_ context.Context, groupID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	for k, cur := range s.checkins {
		if cur.GroupID == groupID {
			delete(s.checkins, k)
		}
	}
	return nil
}
