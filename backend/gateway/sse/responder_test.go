package sse_test

import (
	"context"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/kitex_gen/im/imservice"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/app/client"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/network/standard"
	"github.com/cloudwego/hertz/pkg/protocol"
	"github.com/cloudwego/kitex/client/callopt"
	"github.com/hertz-contrib/websocket"
)

type spyIMClient struct {
	imservice.Client

	mu               sync.Mutex
	createShellCalls int
	finalizedTexts   []string
	nextSeq          int64
}

func (c *spyIMClient) CreateStreamingMessage(_ context.Context, req *im.CreateStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.createShellCalls++
	c.nextSeq++
	return &im.ChatMessage{
		Id:      "msg-shell-" + req.SenderId,
		GroupId: req.GroupId,
		Seq:     c.nextSeq,
		Status:  "streaming",
		Sender:  &im.Sender{Kind: "agent", Id: req.SenderId, Name: req.SenderId},
	}, nil
}

func (c *spyIMClient) FinalizeStreamingMessage(_ context.Context, req *im.FinalizeStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.finalizedTexts = append(c.finalizedTexts, req.Text)
	return &im.ChatMessage{
		Id:      req.MessageId,
		GroupId: req.GroupId,
		Text:    req.Text,
		Status:  req.Status,
	}, nil
}

func (c *spyIMClient) ListMessages(_ context.Context, _ *im.ListMessagesRequest, _ ...callopt.Option) (*im.ListMessagesResponse, error) {
	return &im.ListMessagesResponse{}, nil
}

func (c *spyIMClient) ListAgents(_ context.Context, _ *im.ListAgentsRequest, _ ...callopt.Option) (*im.ListAgentsResponse, error) {
	return &im.ListAgentsResponse{}, nil
}

func (c *spyIMClient) GetAgentEnv(_ context.Context, _ *im.GetAgentEnvRequest, _ ...callopt.Option) (*im.AgentEnvResponse, error) {
	return &im.AgentEnvResponse{}, nil
}

func (c *spyIMClient) shellCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.createShellCalls
}

func startResponderTestHub(t *testing.T, userID string, runtimeIDs ...string) *daemonws.Hub {
	t.Helper()
	hub := daemonws.NewHub()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen failed: %v", err)
	}
	addr := ln.Addr().String()
	h := server.New(server.WithListener(ln))
	h.NoHijackConnPool = true
	upgrader := websocket.HertzUpgrader{
		CheckOrigin: func(*app.RequestContext) bool { return true },
	}
	h.GET("/ws", func(_ context.Context, c *app.RequestContext) {
		_ = upgrader.Upgrade(c, func(conn *websocket.Conn) {
			hub.RegisterConn(userID, "d1", runtimeIDs, conn)
		})
	})
	go func() {
		_ = h.Run()
	}()
	t.Cleanup(func() {
		hub.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = h.Shutdown(ctx)
	})

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		conn, dialErr := net.DialTimeout("tcp", addr, 100*time.Millisecond)
		if dialErr == nil {
			_ = conn.Close()
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	cli, err := client.NewClient(client.WithDialer(standard.NewDialer()))
	if err != nil {
		t.Fatalf("hertz client failed: %v", err)
	}
	req, resp := protocol.AcquireRequest(), protocol.AcquireResponse()
	req.SetRequestURI("http://" + addr + "/ws")
	req.SetMethod(http.MethodGet)
	u := &websocket.ClientUpgrader{}
	u.PrepareRequest(req)
	if err := cli.Do(context.Background(), req, resp); err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	conn, err := u.UpgradeResponse(req, resp)
	if err != nil {
		t.Fatalf("ws upgrade failed: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })

	// Drain incoming frames so writePump never blocks.
	go func() {
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()

	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		ready := true
		for _, rt := range runtimeIDs {
			if hub.RuntimeConnectionCount(rt) == 0 {
				ready = false
				break
			}
		}
		if ready {
			return hub
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("runtimes %v did not become online", runtimeIDs)
	return hub
}

func waitForClaim(t *testing.T, hub *daemonws.Hub, userID, runtimeID string, timeout time.Duration) *daemonws.DaemonTask {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if task, ok := hub.ClaimNextTask(userID, runtimeID); ok {
			return task
		}
		time.Sleep(10 * time.Millisecond)
	}
	return nil
}

func TestWakeModeEnforcementOnUnmentionedAndExplicitMessages(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:checkin", "d1:paused", "d1:oncall")
	dh.BindAgentRuntime("agent-checkin", "user-self", "d1:checkin", "claude")
	dh.BindAgentRuntime("agent-paused", "user-self", "d1:paused", "codex")
	dh.BindAgentRuntime("agent-oncall", "user-self", "d1:oncall", "gemini")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()
	spy := &spyIMClient{}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	checkinAgent := dto.Sender{
		Kind: "agent", ID: "agent-checkin", Name: "Checker", OwnerID: "user-self",
		WakeMode: &dto.WakeMode{Kind: "checkin", IntervalMinutes: 15},
	}
	pausedAgent := dto.Sender{
		Kind: "agent", ID: "agent-paused", Name: "Sleeper", OwnerID: "user-self",
		WakeMode: &dto.WakeMode{Kind: "paused"},
	}
	oncallAgent := dto.Sender{
		Kind: "agent", ID: "agent-oncall", Name: "Helper", OwnerID: "user-self",
		WakeMode: &dto.WakeMode{Kind: "oncall"},
	}

	// 1. Group with ONLY checkin and paused agents -> unmentioned message must NOT dispatch.
	groupNoOncall := dto.ChatGroup{
		ID: "grp-no-oncall", WorkspaceID: "ws-1", Name: "Quiet Group",
		Members: []dto.Sender{checkinAgent, pausedAgent},
		Collab:  &dto.GroupCollabConfig{LeadAgentID: checkinAgent.ID},
	}
	responder.TriggerForMessage("ws-1", "user-self", "req-1", groupNoOncall, dto.ChatMessage{
		Seq: 1, Text: "大家看看这个方案", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	time.Sleep(80 * time.Millisecond)
	if spy.shellCount() != 0 {
		t.Fatalf("unmentioned message must not trigger checkin/paused agents, shellCalls=%d", spy.shellCount())
	}

	// 2. Explicit @mention targeting paused agent (online OR offline) must be silently ignored (no task, no offline notice).
	responder.TriggerForMessage("ws-1", "user-self", "req-2", groupNoOncall, dto.ChatMessage{
		Seq: 2, Text: "@Sleeper 请帮我看一下", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	// Also test 1-on-1 DM targeting an offline paused agent.
	offlinePaused := dto.Sender{
		Kind: "agent", ID: "agent-paused-offline", Name: "OfflineSleeper", OwnerID: "user-self",
		WakeMode: &dto.WakeMode{Kind: "paused"},
	}
	dmPaused := dto.ChatGroup{
		ID: "grp-dm-paused", WorkspaceID: "ws-1", IsDirect: true,
		Members: []dto.Sender{offlinePaused},
	}
	responder.TriggerForMessage("ws-1", "user-self", "req-3", dmPaused, dto.ChatMessage{
		Seq: 3, Text: "在吗", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	time.Sleep(80 * time.Millisecond)
	if spy.shellCount() != 0 {
		t.Fatalf("paused agent must ignore explicit @mention and DM without posting notice, shellCalls=%d", spy.shellCount())
	}

	// 3. Explicit @mention targeting checkin agent DOES dispatch.
	responder.TriggerForMessage("ws-1", "user-self", "req-4", groupNoOncall, dto.ChatMessage{
		Seq: 4, Text: "@Checker 立即总结一下", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	task := waitForClaim(t, dh, "user-self", "d1:checkin", time.Second)
	if task == nil || task.AgentID != "agent-checkin" {
		t.Fatalf("expected explicit @mention to dispatch checkin agent, got %+v", task)
	}
	dh.FinishTask(task.TaskID)

	// 4. Group with checkin lead + oncall member -> unmentioned message skips checkin lead and picks oncall agent.
	groupMixed := dto.ChatGroup{
		ID: "grp-mixed", WorkspaceID: "ws-1", Name: "Mixed Group",
		Members: []dto.Sender{checkinAgent, pausedAgent, oncallAgent},
		Collab:  &dto.GroupCollabConfig{LeadAgentID: checkinAgent.ID},
	}
	responder.TriggerForMessage("ws-1", "user-self", "req-5", groupMixed, dto.ChatMessage{
		Seq: 5, Text: "谁来跟进一下这个需求", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	oncallTask := waitForClaim(t, dh, "user-self", "d1:oncall", time.Second)
	if oncallTask == nil || oncallTask.AgentID != "agent-oncall" {
		t.Fatalf("expected unmentioned message to route to oncall agent, got %+v", oncallTask)
	}
	dh.FinishTask(oncallTask.TaskID)
}

func TestTriggerForCheckinSkipsBusyWithoutCancellingOrCreatingShell(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:checkin", "d1:oncall")
	dh.BindAgentRuntime("agent-checkin", "user-self", "d1:checkin", "claude")
	dh.BindAgentRuntime("agent-oncall", "user-self", "d1:oncall", "gemini")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()
	spy := &spyIMClient{}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	// Seed an active (running) task in grp-busy.
	dh.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-existing-1",
			RuntimeID: "d1:oncall",
			AgentID:   "agent-oncall",
			GroupID:   "grp-busy",
		},
		OwnerUserID: "user-self",
	})
	if _, ok := dh.ClaimNextTask("user-self", "d1:oncall"); !ok {
		t.Fatal("failed to claim existing task")
	}

	group := dto.ChatGroup{
		ID: "grp-busy", WorkspaceID: "ws-1", Name: "Busy Group",
	}
	agent := dto.Sender{
		Kind: "agent", ID: "agent-checkin", Name: "Checker", OwnerID: "user-self",
		WakeMode: &dto.WakeMode{Kind: "checkin", IntervalMinutes: 15},
	}

	type termResult struct {
		status string
		msgID  string
		errMsg string
	}
	resCh := make(chan termResult, 1)
	replySeq := int64(42)
	responder.TriggerForCheckin("ws-1", "user-self", "checkin-1", group, agent, "巡检提示词", &replySeq, func(status, messageID, errMsg string) {
		resCh <- termResult{status: status, msgID: messageID, errMsg: errMsg}
	})

	select {
	case res := <-resCh:
		if res.status != "skipped_busy" || !strings.Contains(res.errMsg, "跳过本次巡检") {
			t.Fatalf("expected skipped_busy, got %+v", res)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for skipped_busy callback")
	}

	// Must NOT have created any streaming message shell or cancelled the existing running task.
	if spy.shellCount() != 0 {
		t.Fatalf("busy checkin must not create streaming shell, got %d", spy.shellCount())
	}
	if _, stillRunning := dh.GetRunningTask("task-existing-1"); !stillRunning {
		t.Fatal("busy checkin must not cancel existing running task")
	}

	// Once existing task finishes, TriggerForCheckin succeeds and enqueues a check-in task.
	dh.FinishTask("task-existing-1")
	resCh2 := make(chan termResult, 1)
	responder.TriggerForCheckin("ws-1", "user-self", "checkin-2", group, agent, "巡检提示词-2", &replySeq, func(status, messageID, errMsg string) {
		resCh2 <- termResult{status: status, msgID: messageID, errMsg: errMsg}
	})

	task := waitForClaim(t, dh, "user-self", "d1:checkin", time.Second)
	if task == nil || task.AgentID != "agent-checkin" || task.SenderName != "定时巡检" || task.Prompt != "巡检提示词-2" {
		t.Fatalf("unexpected dispatched checkin task: %+v", task)
	}
	active, ok := dh.GetRunningTask(task.TaskID)
	if !ok {
		t.Fatal("expected checkin task to be running")
	}
	active.NotifyTerminal("succeeded", task.MessageID, "")
	dh.FinishTask(task.TaskID)

	select {
	case res := <-resCh2:
		if res.status != "succeeded" || res.msgID != task.MessageID {
			t.Fatalf("unexpected checkin terminal result: %+v", res)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for checkin succeeded callback")
	}
}
