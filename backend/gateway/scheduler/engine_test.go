package scheduler_test

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/scheduler"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/kitex_gen/im/imservice"
	"chatbot/backend/pkg/boot"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	imsvc "chatbot/backend/services/im/service"
	"github.com/cloudwego/kitex/client/callopt"
)

type testIMClient struct {
	imservice.Client
	srv *imsvc.Handler

	mu       sync.Mutex
	sentMsgs []string
}

func (c *testIMClient) GetGroup(ctx context.Context, req *im.GetGroupRequest, _ ...callopt.Option) (*im.ChatGroup, error) {
	return c.srv.GetGroup(ctx, req)
}

func (c *testIMClient) ListAgents(ctx context.Context, req *im.ListAgentsRequest, _ ...callopt.Option) (*im.ListAgentsResponse, error) {
	return c.srv.ListAgents(ctx, req)
}

func (c *testIMClient) SendMessage(ctx context.Context, req *im.SendMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	c.mu.Lock()
	c.sentMsgs = append(c.sentMsgs, req.Text)
	c.mu.Unlock()
	return c.srv.SendMessage(ctx, req)
}

func (c *testIMClient) sentCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.sentMsgs)
}

type fakePresence struct {
	mu     sync.RWMutex
	online map[string]string
}

func (p *fakePresence) setOnline(agentID, runtimeID string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.online == nil {
		p.online = make(map[string]string)
	}
	if runtimeID == "" {
		delete(p.online, agentID)
	} else {
		p.online[agentID] = runtimeID
	}
}

func (p *fakePresence) OnlineRuntimeForAgent(agentID string) (string, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	rt, ok := p.online[agentID]
	return rt, ok
}

type dispatchedCall struct {
	workspaceID string
	ownerID     string
	group       dto.ChatGroup
	agent       dto.Sender
	triggerMsg  dto.ChatMessage
	onTerminal  func(status, messageID, errMsg string)
}

type fakeResponder struct {
	ch chan dispatchedCall
}

func newFakeResponder() *fakeResponder {
	return &fakeResponder{ch: make(chan dispatchedCall, 16)}
}

func (r *fakeResponder) TriggerForScheduledJob(
	workspaceID, ownerID, _ string,
	group dto.ChatGroup,
	agent dto.Sender,
	triggerMsg dto.ChatMessage,
	onTerminal func(status, messageID, errMsg string),
) {
	r.ch <- dispatchedCall{
		workspaceID: workspaceID,
		ownerID:     ownerID,
		group:       group,
		agent:       agent,
		triggerMsg:  triggerMsg,
		onTerminal:  onTerminal,
	}
}

func newTestJob(id, schedType string, nextRunAt *time.Time) scheduler.ScheduledJob {
	now := time.Now().UTC()
	j := scheduler.ScheduledJob{
		ID:           id,
		WorkspaceID:  "ws-default",
		GroupID:      "grp-arch",
		Name:         "每日巡检",
		Prompt:       "总结今日仓库变更",
		AgentID:      "agent-claude",
		AgentName:    "Claude",
		OwnerID:      "user-self",
		ScheduleType: schedType,
		Timezone:     "Asia/Shanghai",
		Enabled:      true,
		NextRunAt:    nextRunAt,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	switch schedType {
	case scheduler.ScheduleTypeInterval:
		j.IntervalMinutes = 15
	case scheduler.ScheduleTypeOnce:
		if nextRunAt != nil {
			j.RunAt = nextRunAt.UTC().Format(time.RFC3339)
		}
	case scheduler.ScheduleTypeCron:
		j.CronExpr = "*/5 * * * *"
	}
	return j
}

func TestEngineOfflineSkipDoesNotSpamChat(t *testing.T) {
	store := scheduler.NewMemoryStore()
	cli := &testIMClient{srv: imsvc.New(logic.New(dao.NewMemoryStore()))}
	hub := sse.NewEventHub()
	defer hub.Close()
	pres := &fakePresence{} // agent-claude offline
	resp := newFakeResponder()

	eng := scheduler.NewEngine(store, cli, hub, pres, resp)
	sseCh, unsub := hub.SubscribeMany([]string{"ws-default", "user:user-self"})
	defer unsub()

	dueAt := time.Now().UTC().Add(-time.Minute)
	job, err := store.Create(context.Background(), newTestJob("sjob-offline", scheduler.ScheduleTypeInterval, &dueAt))
	if err != nil {
		t.Fatal(err)
	}

	run, err := eng.TriggerJob(context.Background(), job, scheduler.TriggerScheduled)
	if err != nil {
		t.Fatalf("TriggerJob failed: %v", err)
	}
	if run.Status != scheduler.RunStatusSkippedOffline || !strings.Contains(run.Error, "离线") {
		t.Fatalf("expected skipped_offline run, got %+v", run)
	}
	if cli.sentCount() != 0 {
		t.Fatalf("offline skip must not send chat message, sent=%d", cli.sentCount())
	}

	updated, err := store.Get(context.Background(), job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.LastStatus != scheduler.RunStatusSkippedOffline || updated.NextRunAt == nil || !updated.NextRunAt.After(time.Now().UTC().Add(10*time.Minute)) {
		t.Fatalf("job should advance nextRunAt and record skipped_offline: %+v", updated)
	}

	select {
	case ev := <-sseCh:
		if ev.Type != "schedule.updated" {
			t.Fatalf("expected schedule.updated SSE, got %s", ev.Type)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for schedule.updated SSE")
	}
}

func TestEngineOverlapSkipAndAsyncSuccessAndFailure(t *testing.T) {
	store := scheduler.NewMemoryStore()
	cli := &testIMClient{srv: imsvc.New(logic.New(dao.NewMemoryStore()))}
	hub := sse.NewEventHub()
	defer hub.Close()
	pres := &fakePresence{}
	pres.setOnline("agent-claude", "daemon-1:claude")
	resp := newFakeResponder()

	eng := scheduler.NewEngine(store, cli, hub, pres, resp)
	sseCh, unsub := hub.SubscribeMany([]string{"ws-default", "user:user-self"})
	defer unsub()

	dueAt := time.Now().UTC().Add(-time.Minute)
	job, err := store.Create(context.Background(), newTestJob("sjob-overlap", scheduler.ScheduleTypeInterval, &dueAt))
	if err != nil {
		t.Fatal(err)
	}

	// 1. Trigger first run -> enters running state and dispatches to responder.
	run1, err := eng.TriggerJob(context.Background(), job, scheduler.TriggerScheduled)
	if err != nil {
		t.Fatalf("first TriggerJob failed: %v", err)
	}
	if run1.Status != scheduler.RunStatusRunning || run1.MessageID == "" {
		t.Fatalf("expected running run with trigger messageId, got %+v", run1)
	}
	var call1 dispatchedCall
	select {
	case call1 = <-resp.ch:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for responder dispatch")
	}
	if !strings.Contains(call1.triggerMsg.Text, "⏰ 定时任务「每日巡检」") || !strings.Contains(call1.triggerMsg.Text, "@Claude") {
		t.Fatalf("unexpected trigger message text: %q", call1.triggerMsg.Text)
	}

	// 2. While run1 is still running, trigger again -> must be skipped_overlap!
	run2, err := eng.TriggerJob(context.Background(), job, scheduler.TriggerManual)
	if err != nil {
		t.Fatalf("second TriggerJob failed: %v", err)
	}
	if run2.Status != scheduler.RunStatusSkippedOverlap {
		t.Fatalf("expected skipped_overlap while first run active, got %+v", run2)
	}
	select {
	case unexpected := <-resp.ch:
		t.Fatalf("overlap run must not dispatch to responder: %+v", unexpected)
	default:
	}

	// 3. Complete run1 asynchronously with succeeded + reply message ID.
	call1.onTerminal(scheduler.RunStatusSucceeded, "msg-reply-100", "")

	runs, err := store.ListRuns(context.Background(), job.ID, 10)
	if err != nil || len(runs) != 2 {
		t.Fatalf("expected 2 runs, got %+v err=%v", runs, err)
	}
	var foundRun1 *scheduler.ScheduledJobRun
	for i := range runs {
		if runs[i].ID == run1.ID {
			foundRun1 = &runs[i]
		}
	}
	if foundRun1 == nil || foundRun1.Status != scheduler.RunStatusSucceeded || foundRun1.MessageID != "msg-reply-100" || foundRun1.FinishedAt == nil {
		t.Fatalf("run1 not updated to succeeded properly: %+v", foundRun1)
	}

	jobAfterSuccess, _ := store.Get(context.Background(), job.ID)
	if jobAfterSuccess.LastStatus != scheduler.RunStatusSucceeded || jobAfterSuccess.LastError != "" {
		t.Fatalf("job lastStatus should be succeeded: %+v", jobAfterSuccess)
	}

	// 4. Lock is released -> next manual run dispatches and fails asynchronously.
	run3, err := eng.TriggerJob(context.Background(), jobAfterSuccess, scheduler.TriggerManual)
	if err != nil || run3.Status != scheduler.RunStatusRunning {
		t.Fatalf("third TriggerJob after release failed: run=%+v err=%v", run3, err)
	}
	var call3 dispatchedCall
	select {
	case call3 = <-resp.ch:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for third dispatch")
	}
	call3.onTerminal(scheduler.RunStatusFailed, "", "CLI 进程异常退出")

	jobAfterFail, _ := store.Get(context.Background(), job.ID)
	if jobAfterFail.LastStatus != scheduler.RunStatusFailed || jobAfterFail.LastError != "CLI 进程异常退出" {
		t.Fatalf("job lastStatus should be failed: %+v", jobAfterFail)
	}

	// Drain SSE and confirm both message.created and schedule.updated arrived.
	var sawMsgCreated, sawSchedFailed bool
	deadline := time.After(time.Second)
	for !(sawMsgCreated && sawSchedFailed) {
		select {
		case ev := <-sseCh:
			if ev.Type == "message.created" {
				sawMsgCreated = true
			}
			if ev.Type == "schedule.updated" {
				var payload struct {
					Job scheduler.ScheduledJob `json:"job"`
				}
				_ = json.Unmarshal(ev.Data, &payload)
				if payload.Job.LastStatus == scheduler.RunStatusFailed {
					sawSchedFailed = true
				}
			}
		case <-deadline:
			t.Fatalf("missing SSE events: msgCreated=%v schedFailed=%v", sawMsgCreated, sawSchedFailed)
		}
	}
}

func TestEngineBackgroundTickerOnceAutoDisableAndTimeout(t *testing.T) {
	store := scheduler.NewMemoryStore()
	cli := &testIMClient{srv: imsvc.New(logic.New(dao.NewMemoryStore()))}
	hub := sse.NewEventHub()
	defer hub.Close()
	pres := &fakePresence{}
	pres.setOnline("agent-claude", "daemon-1:claude")
	resp := newFakeResponder()

	eng := scheduler.NewEngine(store, cli, hub, pres, resp)
	eng.SetTickInterval(15 * time.Millisecond)
	eng.SetRunTimeout(60 * time.Millisecond)

	dueAt := time.Now().UTC().Add(-5 * time.Second)
	job, err := store.Create(context.Background(), newTestJob("sjob-once", scheduler.ScheduleTypeOnce, &dueAt))
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	eng.Start(ctx)
	defer eng.Stop()

	// Wait for ticker to dispatch the due once job.
	select {
	case <-resp.ch:
		// Intentionally do NOT invoke onTerminal to verify safety timeout fires!
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for background ticker to dispatch due once job")
	}

	// Immediately after dispatch, once job must be disabled and nextRunAt == nil so it never re-fires.
	afterDispatch, err := store.Get(context.Background(), job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if afterDispatch.Enabled || afterDispatch.NextRunAt != nil {
		t.Fatalf("once job should auto-disable before dispatch: %+v", afterDispatch)
	}

	// Wait for safety timeout to mark the run failed and release the lock.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		j, _ := store.Get(context.Background(), job.ID)
		if j.LastStatus == scheduler.RunStatusFailed && strings.Contains(j.LastError, "超时") {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	j, _ := store.Get(context.Background(), job.ID)
	t.Fatalf("safety timeout did not mark stuck run failed: %+v", j)
}

func TestPostgresStoreSchedulerPersistence(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_DSN"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_DSN 未设置，跳过 Postgres 定时任务持久化测试")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	db, err := boot.InitDB(ctx, boot.DatabaseConf{
		DSN:                    dsn,
		MaxOpenConns:           5,
		MaxIdleConns:           2,
		ConnMaxLifetimeSeconds: 300,
		SQLLogLevel:            "warn",
	})
	if err != nil {
		t.Fatalf("boot.InitDB failed: %v", err)
	}
	defer db.Close()

	store, err := scheduler.NewPostgresStore(db)
	if err != nil {
		t.Fatalf("NewPostgresStore failed: %v", err)
	}
	// Idempotent re-init must succeed.
	if _, err := scheduler.NewPostgresStore(db); err != nil {
		t.Fatalf("second NewPostgresStore failed: %v", err)
	}

	due := time.Now().UTC().Add(-time.Minute).Truncate(time.Microsecond)
	job := newTestJob("sjob-pg-test-1", scheduler.ScheduleTypeCron, &due)
	t.Cleanup(func() {
		_ = store.Delete(context.Background(), job.GroupID, job.ID)
	})

	created, err := store.Create(ctx, job)
	if err != nil || created.ID != job.ID {
		t.Fatalf("Create failed: %+v %v", created, err)
	}
	list, err := store.ListByGroup(ctx, job.GroupID)
	if err != nil || len(list) == 0 {
		t.Fatalf("ListByGroup failed: %+v %v", list, err)
	}
	dueJobs, err := store.ListDueEnabled(ctx, time.Now().UTC())
	if err != nil || len(dueJobs) == 0 {
		t.Fatalf("ListDueEnabled failed: %+v %v", dueJobs, err)
	}

	now := time.Now().UTC().Truncate(time.Microsecond)
	run, err := store.CreateRun(ctx, scheduler.ScheduledJobRun{
		ID:          "srun-pg-test-1",
		JobID:       job.ID,
		GroupID:     job.GroupID,
		AgentID:     job.AgentID,
		TriggerType: scheduler.TriggerManual,
		Status:      scheduler.RunStatusRunning,
		MessageID:   "msg-1",
		StartedAt:   now,
	})
	if err != nil {
		t.Fatalf("CreateRun failed: %v", err)
	}
	fin := now.Add(2 * time.Second)
	run.Status = scheduler.RunStatusSucceeded
	run.FinishedAt = &fin
	run.DurationMs = 2000
	if _, err := store.UpdateRun(ctx, run); err != nil {
		t.Fatalf("UpdateRun failed: %v", err)
	}
	runs, err := store.ListRuns(ctx, job.ID, 20)
	if err != nil || len(runs) != 1 || runs[0].Status != scheduler.RunStatusSucceeded || runs[0].DurationMs != 2000 {
		t.Fatalf("ListRuns mismatch: %+v %v", runs, err)
	}
	if err := store.Delete(ctx, job.GroupID, job.ID); err != nil {
		t.Fatalf("Delete failed: %v", err)
	}
}

func TestEngineSkipsPausedAndArchivedAgents(t *testing.T) {
	ctx := context.Background()
	memDAO := dao.NewMemoryStore()
	cli := &testIMClient{srv: imsvc.New(logic.New(memDAO))}
	schedStore := scheduler.NewMemoryStore()
	hub := sse.NewEventHub()
	defer hub.Close()
	pres := &fakePresence{}
	pres.setOnline("agent-claude", "daemon-1:claude")
	resp := newFakeResponder()

	eng := scheduler.NewEngine(schedStore, cli, hub, pres, resp)

	// 1. Pause agent-claude -> TriggerJob must NOT send trigger message or dispatch responder.
	if _, err := memDAO.UpdateAgentWakeMode(ctx, "ws-default", "agent-claude", "paused", 0); err != nil {
		t.Fatalf("UpdateAgentWakeMode(paused) failed: %v", err)
	}
	dueAt := time.Now().UTC().Add(-time.Minute)
	job, err := schedStore.Create(ctx, newTestJob("sjob-paused", scheduler.ScheduleTypeInterval, &dueAt))
	if err != nil {
		t.Fatal(err)
	}

	pausedRun, err := eng.TriggerJob(ctx, job, scheduler.TriggerScheduled)
	if err != nil {
		t.Fatalf("TriggerJob(paused) returned error: %v", err)
	}
	if pausedRun.Status != scheduler.RunStatusFailed || pausedRun.Error != "Agent 已归档或已暂停，跳过本次定时任务" {
		t.Fatalf("expected paused guard failure, got %+v", pausedRun)
	}
	if cli.sentCount() != 0 {
		t.Fatalf("paused agent must not post trigger message, sent=%d", cli.sentCount())
	}
	select {
	case unexpected := <-resp.ch:
		t.Fatalf("paused agent must not dispatch to responder: %+v", unexpected)
	default:
	}

	// 2. Restore wake mode to oncall, then archive agent-claude -> TriggerJob must still skip cleanly.
	if _, err := memDAO.UpdateAgentWakeMode(ctx, "ws-default", "agent-claude", "oncall", 0); err != nil {
		t.Fatalf("UpdateAgentWakeMode(oncall) failed: %v", err)
	}
	archived := true
	if _, err := memDAO.UpdateAgentConfig(ctx, "ws-default", "agent-claude", dao.UpdateAgentConfigPatch{
		Archived: &archived,
	}); err != nil {
		t.Fatalf("UpdateAgentConfig(archived=true) failed: %v", err)
	}

	archivedRun, err := eng.TriggerJob(ctx, job, scheduler.TriggerManual)
	if err != nil {
		t.Fatalf("TriggerJob(archived) returned error: %v", err)
	}
	if archivedRun.Status != scheduler.RunStatusFailed || archivedRun.Error != "Agent 已归档或已暂停，跳过本次定时任务" {
		t.Fatalf("expected archived guard failure, got %+v", archivedRun)
	}
	if cli.sentCount() != 0 {
		t.Fatalf("archived agent must not post trigger message, sent=%d", cli.sentCount())
	}
	select {
	case unexpected := <-resp.ch:
		t.Fatalf("archived agent must not dispatch to responder: %+v", unexpected)
	default:
	}
}
