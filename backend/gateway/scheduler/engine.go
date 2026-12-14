package scheduler

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/kitex_gen/im/imservice"
	"chatbot/backend/pkg/errno"
	"github.com/bytedance/gopkg/cloud/metainfo"
	"github.com/google/uuid"
)

const (
	defaultTickInterval = 5 * time.Second
	defaultRunTimeout   = 10 * time.Minute
)

// PresenceChecker checks whether a given agent has a live online daemon runtime.
type PresenceChecker interface {
	OnlineRuntimeForAgent(agentID string) (string, bool)
}

// OnlineAgentLister optionally lists all currently online agents (implemented by *daemonws.Hub).
type OnlineAgentLister interface {
	ListOnlineAgents() []daemonws.OnlineAgentRef
}

// GroupTaskChecker optionally reports whether a group currently has an active daemon task
// (implemented by *daemonws.Hub).
type GroupTaskChecker interface {
	HasActiveGroupTask(groupID string) bool
}

// Responder dispatches a scheduled trigger message to the target online agent and reports terminal completion.
type Responder interface {
	TriggerForScheduledJob(
		workspaceID, ownerID, requestID string,
		group dto.ChatGroup,
		agent dto.Sender,
		triggerMsg dto.ChatMessage,
		onTerminal func(status, messageID, errMsg string),
	)
}

// CheckinResponder optionally dispatches non-preemptive periodic check-ins (implemented by *sse.AgentResponder).
type CheckinResponder interface {
	TriggerForCheckin(
		workspaceID, ownerID, requestID string,
		group dto.ChatGroup,
		agent dto.Sender,
		prompt string,
		replyToSeq *int64,
		onTerminal func(status, messageID, errMsg string),
	)
}

// Engine polls due ScheduledJobs, guards against overlap, checks online presence,
// posts trigger messages, dispatches agent runs, and tracks real async completion.
type Engine struct {
	store     Store
	imClient  imservice.Client
	sseHub    *sse.EventHub
	presence  PresenceChecker
	responder Responder

	tickInterval time.Duration
	runTimeout   time.Duration
	nowFunc      func() time.Time
	runnerID     string

	mu              sync.Mutex
	runningJobs     map[string]struct{}
	runningCheckins map[string]struct{}
	started         bool
	cancel          context.CancelFunc
	wg              sync.WaitGroup
}

func NewEngine(
	store Store,
	imClient imservice.Client,
	sseHub *sse.EventHub,
	presence PresenceChecker,
	responder Responder,
) *Engine {
	return &Engine{
		store:           store,
		imClient:        imClient,
		sseHub:          sseHub,
		presence:        presence,
		responder:       responder,
		tickInterval:    defaultTickInterval,
		runTimeout:      defaultRunTimeout,
		nowFunc:         func() time.Time { return time.Now().UTC() },
		runnerID:        "sched-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12],
		runningJobs:     make(map[string]struct{}),
		runningCheckins: make(map[string]struct{}),
	}
}

func (e *Engine) Store() Store {
	if e == nil {
		return nil
	}
	return e.store
}

func (e *Engine) SetTickInterval(d time.Duration) {
	if e == nil || d <= 0 {
		return
	}
	e.mu.Lock()
	e.tickInterval = d
	e.mu.Unlock()
}

func (e *Engine) SetRunTimeout(d time.Duration) {
	if e == nil || d <= 0 {
		return
	}
	e.mu.Lock()
	e.runTimeout = d
	e.mu.Unlock()
}

func (e *Engine) SetNowFunc(fn func() time.Time) {
	if e == nil || fn == nil {
		return
	}
	e.mu.Lock()
	e.nowFunc = fn
	e.mu.Unlock()
}

func (e *Engine) now() time.Time {
	e.mu.Lock()
	fn := e.nowFunc
	e.mu.Unlock()
	if fn == nil {
		return time.Now().UTC()
	}
	return fn().UTC()
}

// Start launches the periodic scheduler loop until ctx is cancelled or Stop is called.
func (e *Engine) Start(ctx context.Context) {
	if e == nil {
		return
	}
	e.mu.Lock()
	if e.started {
		e.mu.Unlock()
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	runCtx, cancel := context.WithCancel(ctx)
	e.cancel = cancel
	e.started = true
	interval := e.tickInterval
	e.wg.Add(1)
	e.mu.Unlock()

	go func() {
		defer e.wg.Done()
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				e.Tick(runCtx)
			}
		}
	}()
}

// Stop stops the background scheduler loop and waits for it to exit.
func (e *Engine) Stop() {
	if e == nil {
		return
	}
	e.mu.Lock()
	if !e.started {
		e.mu.Unlock()
		return
	}
	cancel := e.cancel
	e.started = false
	e.cancel = nil
	e.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	e.wg.Wait()
}

// Tick evaluates all enabled due jobs once at current time, then ticks periodic check-ins.
func (e *Engine) Tick(ctx context.Context) {
	if e == nil || e.store == nil {
		return
	}
	now := e.now()
	var (
		due []ScheduledJob
		err error
	)
	if ls, ok := e.store.(LeaseStore); ok {
		due, err = ls.ClaimDueEnabled(ctx, now, e.runnerID, e.runTimeout)
	} else {
		due, err = e.store.ListDueEnabled(ctx, now)
	}
	if err != nil {
		slog.Warn("查询到期定时任务失败", "error", err)
	} else {
		for _, job := range due {
			if ctx.Err() != nil {
				return
			}
			if _, err := e.TriggerJob(ctx, job, TriggerScheduled); err != nil {
				slog.Warn("触发到期定时任务失败", "job_id", job.ID, "error", err)
			}
		}
	}
	if ctx.Err() == nil {
		e.TickCheckins(ctx)
	}
}

func (e *Engine) releaseRunning(jobID string) {
	e.mu.Lock()
	delete(e.runningJobs, jobID)
	e.mu.Unlock()
	if ls, ok := e.store.(LeaseStore); ok {
		relCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = ls.ReleaseJobLease(relCtx, jobID, e.runnerID)
		cancel()
	}
}

func (e *Engine) advanceScheduleIfScheduled(job *ScheduledJob, triggerType string, ref time.Time) {
	if triggerType != TriggerScheduled {
		return
	}
	if job.ScheduleType == ScheduleTypeOnce {
		job.Enabled = false
		job.NextRunAt = nil
		return
	}
	next, err := ComputeNextRun(job.Spec(), ref)
	if err != nil {
		job.Enabled = false
		job.NextRunAt = nil
		return
	}
	job.NextRunAt = next
}

func (e *Engine) PublishScheduleUpdated(job ScheduledJob) {
	if e == nil || e.sseHub == nil {
		return
	}
	e.sseHub.Publish(job.WorkspaceID, "schedule.updated", map[string]any{
		"type":        "schedule.updated",
		"workspaceId": job.WorkspaceID,
		"groupId":     job.GroupID,
		"job":         job,
	})
}

func (e *Engine) PublishScheduleDeleted(workspaceID, groupID, jobID string) {
	if e == nil || e.sseHub == nil {
		return
	}
	e.sseHub.Publish(workspaceID, "schedule.deleted", map[string]any{
		"type":        "schedule.deleted",
		"workspaceId": workspaceID,
		"groupId":     groupID,
		"jobId":       jobID,
	})
}

// CleanupJobsForRemovedMember deletes scheduled jobs in workspaceID owned by removedUserID
// or targeting any agent in unmountedAgentIDs, broadcasting schedule.deleted for each removed job.
func (e *Engine) CleanupJobsForRemovedMember(ctx context.Context, workspaceID, removedUserID string, unmountedAgentIDs []string) error {
	if e == nil || e.store == nil {
		return nil
	}
	wsID := strings.TrimSpace(workspaceID)
	if wsID == "" {
		return nil
	}
	jobs, err := e.store.ListByWorkspace(ctx, wsID)
	if err != nil {
		return err
	}
	agentSet := make(map[string]bool, len(unmountedAgentIDs))
	for _, id := range unmountedAgentIDs {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			agentSet[trimmed] = true
		}
	}
	for _, job := range jobs {
		if job.OwnerID != removedUserID && !agentSet[job.AgentID] {
			continue
		}
		if err := e.store.Delete(ctx, job.GroupID, job.ID); err != nil {
			slog.Warn("移除成员后清理定时任务失败", "workspace_id", wsID, "job_id", job.ID, "error", err)
			continue
		}
		e.PublishScheduleDeleted(wsID, job.GroupID, job.ID)
	}
	for agentID := range agentSet {
		if err := e.store.DeleteCheckinCursorsForAgent(ctx, agentID); err != nil {
			slog.Warn("移除成员后清理定时巡检游标失败", "workspace_id", wsID, "agent_id", agentID, "error", err)
		}
	}
	return nil
}

// DeleteJobsByGroup deletes all scheduled jobs and checkin cursors for groupID,
// broadcasting schedule.deleted for each removed job.
func (e *Engine) DeleteJobsByGroup(ctx context.Context, groupID string) error {
	if e == nil || e.store == nil {
		return nil
	}
	gid := strings.TrimSpace(groupID)
	if gid == "" {
		return nil
	}
	jobs, err := e.store.ListByGroup(ctx, gid)
	if err != nil {
		return err
	}
	for _, job := range jobs {
		if err := e.store.Delete(ctx, gid, job.ID); err != nil {
			if errno.Code(err) != http.StatusNotFound {
				slog.Warn("解散群聊后清理定时任务失败", "group_id", gid, "job_id", job.ID, "error", err)
			}
			continue
		}
		e.PublishScheduleDeleted(job.WorkspaceID, gid, job.ID)
	}
	if err := e.store.DeleteCheckinCursorsForGroup(ctx, gid); err != nil {
		return err
	}
	return nil
}

func newRunID() string {
	return "srun-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
}

// NewJobID generates a unique identifier for a ScheduledJob.
func NewJobID() string {
	return "sjob-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
}

// TriggerJob executes or skips a scheduled job for both periodic ticks ("scheduled") and manual runs ("manual").
func (e *Engine) TriggerJob(ctx context.Context, job ScheduledJob, triggerType string) (ScheduledJobRun, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if triggerType != TriggerManual {
		triggerType = TriggerScheduled
	}

	// Refresh latest state from store if available.
	if latest, err := e.store.Get(ctx, job.ID); err == nil {
		job = latest
	}
	now := e.now()

	// 1. Atomic overlap check & lock acquisition.
	e.mu.Lock()
	if _, running := e.runningJobs[job.ID]; running {
		e.mu.Unlock()

		e.advanceScheduleIfScheduled(&job, triggerType, now)
		fin := now
		run := ScheduledJobRun{
			ID:          newRunID(),
			JobID:       job.ID,
			GroupID:     job.GroupID,
			AgentID:     job.AgentID,
			TriggerType: triggerType,
			Status:      RunStatusSkippedOverlap,
			Error:       "上一次定时任务仍在执行中，跳过本次触发",
			StartedAt:   now,
			FinishedAt:  &fin,
			DurationMs:  0,
		}
		savedRun, err := e.store.CreateRun(ctx, run)
		if err != nil {
			return ScheduledJobRun{}, err
		}
		lastAt := now
		job.LastRunAt = &lastAt
		job.LastStatus = RunStatusSkippedOverlap
		job.LastError = run.Error
		job.UpdatedAt = now
		if updatedJob, uErr := e.store.Update(ctx, job); uErr == nil {
			e.PublishScheduleUpdated(updatedJob)
		}
		return savedRun, nil
	}
	e.runningJobs[job.ID] = struct{}{}
	runTimeout := e.runTimeout
	e.mu.Unlock()

	handedOff := false
	defer func() {
		if !handedOff {
			e.releaseRunning(job.ID)
		}
	}()

	// 2. Advance nextRunAt / disable once BEFORE dispatch so a crash never causes an infinite fire loop.
	e.advanceScheduleIfScheduled(&job, triggerType, now)

	// 3. Check agent online presence via daemonHub.
	online := false
	if e.presence != nil {
		_, online = e.presence.OnlineRuntimeForAgent(job.AgentID)
	}
	if !online {
		fin := now
		run := ScheduledJobRun{
			ID:          newRunID(),
			JobID:       job.ID,
			GroupID:     job.GroupID,
			AgentID:     job.AgentID,
			TriggerType: triggerType,
			Status:      RunStatusSkippedOffline,
			Error:       "Agent 当前离线，跳过本次定时执行",
			StartedAt:   now,
			FinishedAt:  &fin,
			DurationMs:  0,
		}
		savedRun, err := e.store.CreateRun(ctx, run)
		if err != nil {
			return ScheduledJobRun{}, err
		}
		lastAt := now
		job.LastRunAt = &lastAt
		job.LastStatus = RunStatusSkippedOffline
		job.LastError = run.Error
		job.UpdatedAt = now
		if updatedJob, uErr := e.store.Update(ctx, job); uErr == nil {
			e.PublishScheduleUpdated(updatedJob)
		}
		return savedRun, nil
	}

	// 4. Fetch group as job.OwnerID and verify target agent is still a member of job.GroupID.
	rpcCtx := metainfo.WithPersistentValue(ctx, "user_id", job.OwnerID)
	recordFailure := func(errMsg string) (ScheduledJobRun, error) {
		fin := e.now()
		dur := fin.Sub(now).Milliseconds()
		if dur < 0 {
			dur = 0
		}
		run := ScheduledJobRun{
			ID:          newRunID(),
			JobID:       job.ID,
			GroupID:     job.GroupID,
			AgentID:     job.AgentID,
			TriggerType: triggerType,
			Status:      RunStatusFailed,
			Error:       errMsg,
			StartedAt:   now,
			FinishedAt:  &fin,
			DurationMs:  dur,
		}
		savedRun, err := e.store.CreateRun(ctx, run)
		if err != nil {
			return ScheduledJobRun{}, err
		}
		lastAt := now
		job.LastRunAt = &lastAt
		job.LastStatus = RunStatusFailed
		job.LastError = errMsg
		job.UpdatedAt = fin
		if updatedJob, uErr := e.store.Update(ctx, job); uErr == nil {
			e.PublishScheduleUpdated(updatedJob)
		}
		return savedRun, nil
	}

	if e.imClient == nil {
		return recordFailure("IM RPC 客户端未就绪")
	}
	groupResp, err := e.imClient.GetGroup(rpcCtx, &im.GetGroupRequest{
		WorkspaceId: "all",
		GroupId:     job.GroupID,
	})
	if err != nil {
		return recordFailure("获取群聊信息失败: " + err.Error())
	}
	groupDTO := dto.FromGroup(groupResp)
	var targetAgent *dto.Sender
	for i := range groupDTO.Members {
		m := &groupDTO.Members[i]
		if m.Kind == "agent" && m.ID == job.AgentID {
			targetAgent = m
			break
		}
	}
	if targetAgent == nil {
		return recordFailure("目标 Agent 已不在该群聊中")
	}
	const agentUnavailableMsg = "Agent 已归档或已暂停，跳过本次定时任务"
	if targetAgent.WakeMode != nil && strings.EqualFold(strings.TrimSpace(targetAgent.WakeMode.Kind), "paused") {
		return recordFailure(agentUnavailableMsg)
	}
	if agResp, agErr := e.imClient.ListAgents(rpcCtx, &im.ListAgentsRequest{WorkspaceId: "all"}); agErr == nil && agResp != nil {
		for _, ag := range agResp.GetAgents() {
			if ag != nil && ag.Id == job.AgentID {
				if strings.TrimSpace(ag.ArchivedAt) != "" || strings.EqualFold(strings.TrimSpace(ag.WakeModeKind), "paused") {
					return recordFailure(agentUnavailableMsg)
				}
				break
			}
		}
	}
	job.AgentName = targetAgent.Name
	if groupDTO.WorkspaceID != "" {
		job.WorkspaceID = groupDTO.WorkspaceID
	}

	// Persist advanced schedule state right before sending trigger message so crashes cannot re-fire.
	lastAt := now
	job.LastRunAt = &lastAt
	job.LastStatus = RunStatusRunning
	job.LastError = ""
	job.UpdatedAt = now
	if _, err := e.store.Update(ctx, job); err != nil {
		return ScheduledJobRun{}, err
	}

	// 5. Send clearly marked trigger message via imClient.SendMessage as job.OwnerID.
	runID := newRunID()
	triggerText := "⏰ 定时任务「" + job.Name + "」\n@" + targetAgent.Name + " " + job.Prompt
	msgResp, err := e.imClient.SendMessage(rpcCtx, &im.SendMessageRequest{
		WorkspaceId: groupDTO.WorkspaceID,
		GroupId:     job.GroupID,
		Text:        triggerText,
		OpKey:       "sched-" + runID,
	})
	if err != nil {
		return recordFailure("发送定时任务触发消息失败: " + err.Error())
	}
	triggerMsg := dto.FromMessage(msgResp)
	if e.sseHub != nil {
		broadcastMsg := triggerMsg
		broadcastMsg.Sender.IsSelf = false
		e.sseHub.PublishGroupEvent(&groupDTO, groupDTO.WorkspaceID, "message.created", map[string]any{
			"type":        "message.created",
			"workspaceId": groupDTO.WorkspaceID,
			"groupId":     job.GroupID,
			"message":     broadcastMsg,
		})
	}

	// 6. Insert running ScheduledJobRun & broadcast schedule.updated.
	run := ScheduledJobRun{
		ID:          runID,
		JobID:       job.ID,
		GroupID:     job.GroupID,
		AgentID:     job.AgentID,
		TriggerType: triggerType,
		Status:      RunStatusRunning,
		MessageID:   triggerMsg.ID,
		StartedAt:   now,
	}
	savedRun, err := e.store.CreateRun(ctx, run)
	if err != nil {
		return ScheduledJobRun{}, err
	}
	e.PublishScheduleUpdated(job)

	// 7. Wire async completion callback guarded by sync.Once + safety timeout.
	doneCh := make(chan struct{})
	var finishOnce sync.Once
	onTerminal := func(status, replyMessageID, errMsg string) {
		finishOnce.Do(func() {
			close(doneCh)
			defer e.releaseRunning(job.ID)

			fin := e.now()
			if status != RunStatusSucceeded && status != RunStatusFailed {
				status = RunStatusFailed
			}
			cleanErr := strings.TrimSpace(errMsg)
			if status == RunStatusFailed && cleanErr == "" {
				cleanErr = "定时任务执行失败"
			}
			finalMsgID := savedRun.MessageID
			if trimmed := strings.TrimSpace(replyMessageID); trimmed != "" {
				finalMsgID = trimmed
			}
			dur := fin.Sub(savedRun.StartedAt).Milliseconds()
			if dur < 0 {
				dur = 0
			}

			updatedRun := savedRun
			updatedRun.Status = status
			updatedRun.MessageID = finalMsgID
			updatedRun.Error = cleanErr
			updatedRun.FinishedAt = &fin
			updatedRun.DurationMs = dur

			bgCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, uErr := e.store.UpdateRun(bgCtx, updatedRun); uErr != nil {
				slog.Warn("更新定时任务执行记录失败", "job_id", job.ID, "run_id", savedRun.ID, "error", uErr)
			}

			latestJob, gErr := e.store.Get(bgCtx, job.ID)
			if gErr != nil {
				return
			}
			latestJob.LastStatus = status
			latestJob.LastError = cleanErr
			latestJob.UpdatedAt = fin
			if savedJob, sErr := e.store.Update(bgCtx, latestJob); sErr == nil {
				e.PublishScheduleUpdated(savedJob)
			}
		})
	}

	if runTimeout > 0 {
		go func() {
			t := time.NewTimer(runTimeout)
			defer t.Stop()
			select {
			case <-doneCh:
			case <-t.C:
				onTerminal(RunStatusFailed, "", "定时任务执行超时")
			}
		}()
	}

	handedOff = true
	if e.responder == nil {
		onTerminal(RunStatusFailed, "", "Agent Responder 未就绪")
		return savedRun, nil
	}
	e.responder.TriggerForScheduledJob(
		groupDTO.WorkspaceID,
		job.OwnerID,
		"sched-"+savedRun.ID,
		groupDTO,
		*targetAgent,
		triggerMsg,
		onTerminal,
	)
	return savedRun, nil
}
