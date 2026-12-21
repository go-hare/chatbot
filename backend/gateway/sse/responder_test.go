package sse_test

import (
	"context"
	"encoding/json"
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
	createShellHook  func(req *im.CreateStreamingMessageRequest)
	finalizedTexts   []string
	finalizedReqs    []*im.FinalizeStreamingMessageRequest
	nextSeq          int64
	messages         []*im.ChatMessage
	agents           []*im.AgentSender
	groups           map[string]*im.ChatGroup
	knowledgeFiles   []*im.KnowledgeFile
}

func (c *spyIMClient) CreateStreamingMessage(_ context.Context, req *im.CreateStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	c.mu.Lock()
	c.createShellCalls++
	c.nextSeq++
	seq := c.nextSeq
	hook := c.createShellHook
	c.mu.Unlock()
	if hook != nil {
		hook(req)
	}
	return &im.ChatMessage{
		Id:      "msg-shell-" + req.SenderId,
		GroupId: req.GroupId,
		Seq:     seq,
		Status:  "streaming",
		Sender:  &im.Sender{Kind: "agent", Id: req.SenderId, Name: req.SenderId},
	}, nil
}

func (c *spyIMClient) FinalizeStreamingMessage(_ context.Context, req *im.FinalizeStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.finalizedTexts = append(c.finalizedTexts, req.Text)
	c.finalizedReqs = append(c.finalizedReqs, req)
	return &im.ChatMessage{
		Id:      req.MessageId,
		GroupId: req.GroupId,
		Text:    req.Text,
		Status:  req.Status,
	}, nil
}

func (c *spyIMClient) ListMessages(_ context.Context, _ *im.ListMessagesRequest, _ ...callopt.Option) (*im.ListMessagesResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return &im.ListMessagesResponse{Messages: c.messages}, nil
}

func (c *spyIMClient) ListAgents(_ context.Context, _ *im.ListAgentsRequest, _ ...callopt.Option) (*im.ListAgentsResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return &im.ListAgentsResponse{Agents: c.agents}, nil
}

func (c *spyIMClient) GetGroup(_ context.Context, req *im.GetGroupRequest, _ ...callopt.Option) (*im.ChatGroup, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.groups != nil {
		if g, ok := c.groups[req.GroupId]; ok {
			return g, nil
		}
	}
	return nil, nil
}

func (c *spyIMClient) GetAgentEnv(_ context.Context, _ *im.GetAgentEnvRequest, _ ...callopt.Option) (*im.AgentEnvResponse, error) {
	return &im.AgentEnvResponse{}, nil
}

func (c *spyIMClient) ListKnowledgeFiles(_ context.Context, _ *im.ListKnowledgeFilesRequest, _ ...callopt.Option) (*im.ListKnowledgeFilesResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return &im.ListKnowledgeFilesResponse{Files: c.knowledgeFiles}, nil
}

func (c *spyIMClient) shellCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.createShellCalls
}

func (c *spyIMClient) getFinalizedTexts() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]string, len(c.finalizedTexts))
	copy(out, c.finalizedTexts)
	return out
}

func (c *spyIMClient) getFinalizedReqs() []*im.FinalizeStreamingMessageRequest {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]*im.FinalizeStreamingMessageRequest, len(c.finalizedReqs))
	copy(out, c.finalizedReqs)
	return out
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

func TestMultiMentionConcurrentDispatchAndLongestNameMatch(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:claude", "d1:codex")
	dh.BindAgentRuntime("agent-short", "user-self", "d1:claude", "claude")
	dh.BindAgentRuntime("agent-long", "user-self", "d1:codex", "codex")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()
	spy := &spyIMClient{}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	agentShort := dto.Sender{Kind: "agent", ID: "agent-short", Name: "Claude", Platform: "claude", OwnerID: "user-self"}
	agentLong := dto.Sender{Kind: "agent", ID: "agent-long", Name: "Claude Code", Platform: "codex", OwnerID: "user-self"}
	group := dto.ChatGroup{
		ID:          "grp-multi",
		WorkspaceID: "ws-1",
		Name:        "Multi Mention Group",
		Members:     []dto.Sender{agentShort, agentLong},
	}

	// 1. Longest-prefix match: "@Claude Code" must ONLY trigger agent-long, NOT agent-short.
	responder.TriggerForMessage("ws-1", "user-self", "req-long", group, dto.ChatMessage{
		Seq: 1, Text: "@Claude Code 请帮我看一下这段代码", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	longTask := waitForClaim(t, dh, "user-self", "d1:codex", time.Second)
	if longTask == nil || longTask.AgentID != "agent-long" {
		t.Fatalf("expected agent-long to be dispatched, got %+v", longTask)
	}
	if shortTask := waitForClaim(t, dh, "user-self", "d1:claude", 120*time.Millisecond); shortTask != nil {
		t.Fatalf("@Claude Code must not also trigger shorter @Claude, got %+v", shortTask)
	}
	dh.FinishTask(longTask.TaskID)

	// 2. Multi-@mention: "@Claude @Claude Code" triggers BOTH concurrently without cancelling each other.
	responder.TriggerForMessage("ws-1", "user-self", "req-both", group, dto.ChatMessage{
		Seq: 2, Text: "@Claude @Claude Code 请并行分析一下", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	taskA := waitForClaim(t, dh, "user-self", "d1:claude", time.Second)
	taskB := waitForClaim(t, dh, "user-self", "d1:codex", time.Second)
	if taskA == nil || taskA.AgentID != "agent-short" {
		t.Fatalf("expected agent-short to be dispatched in multi-mention, got %+v", taskA)
	}
	if taskB == nil || taskB.AgentID != "agent-long" {
		t.Fatalf("expected agent-long to be dispatched in multi-mention, got %+v", taskB)
	}
	if !dh.HasActiveGroupAgentTask("grp-multi", "agent-short") || !dh.HasActiveGroupAgentTask("grp-multi", "agent-long") {
		t.Fatal("expected both agent-short and agent-long to be active concurrently in grp-multi")
	}
	dh.FinishTask(taskA.TaskID)
	dh.FinishTask(taskB.TaskID)
}

func TestBroadcastMentionAllAgents(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:a", "d1:b", "d1:paused")
	dh.BindAgentRuntime("agent-a", "user-self", "d1:a", "claude")
	dh.BindAgentRuntime("agent-b", "user-self", "d1:b", "codex")
	dh.BindAgentRuntime("agent-paused", "user-self", "d1:paused", "gemini")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()
	spy := &spyIMClient{
		agents: []*im.AgentSender{
			{Id: "agent-a", OwnerId: "user-self", PermissionMode: "private"},
			{Id: "agent-b", OwnerId: "user-other", PermissionMode: "public_to", InvocationTargets: []*im.InvocationTarget{{TargetType: "workspace", TargetId: "ws-1"}}},
			{Id: "agent-private", OwnerId: "user-other", PermissionMode: "private"},
			{Id: "agent-offline", OwnerId: "user-self", PermissionMode: "private"},
			{Id: "agent-paused", OwnerId: "user-self", PermissionMode: "private"},
		},
	}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	group := dto.ChatGroup{
		ID:          "grp-all",
		WorkspaceID: "ws-1",
		Members: []dto.Sender{
			{Kind: "agent", ID: "agent-a", Name: "AgentA", OwnerID: "user-self"},
			{Kind: "agent", ID: "agent-b", Name: "AgentB", OwnerID: "user-other"},
			{Kind: "agent", ID: "agent-private", Name: "PrivateBot", OwnerID: "user-other"},
			{Kind: "agent", ID: "agent-offline", Name: "OfflineBot", OwnerID: "user-self"},
			{Kind: "agent", ID: "agent-paused", Name: "PausedBot", OwnerID: "user-self", WakeMode: &dto.WakeMode{Kind: "paused"}},
		},
	}

	// "@所有agent" triggers all online authorized non-paused agents; skips unauthorized/offline/paused silently.
	responder.TriggerForMessage("ws-1", "user-self", "req-all-zh", group, dto.ChatMessage{
		Seq: 1, Text: "@所有agent 大家各自汇报一下进度", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	taskA := waitForClaim(t, dh, "user-self", "d1:a", time.Second)
	taskB := waitForClaim(t, dh, "user-self", "d1:b", time.Second)
	if taskA == nil || taskB == nil {
		t.Fatalf("expected both online authorized agents dispatched, got taskA=%+v taskB=%+v", taskA, taskB)
	}
	if pausedTask := waitForClaim(t, dh, "user-self", "d1:paused", 100*time.Millisecond); pausedTask != nil {
		t.Fatalf("paused agent must not be triggered by @所有agent, got %+v", pausedTask)
	}
	if notices := spy.getFinalizedTexts(); len(notices) != 0 {
		t.Fatalf("broadcast @所有agent must silently skip unauthorized/offline agents when online agents dispatched, got notices=%v", notices)
	}
	dh.FinishTask(taskA.TaskID)
	dh.FinishTask(taskB.TaskID)

	// "@all agents" (case-insensitive) also works.
	responder.TriggerForMessage("ws-1", "user-self", "req-all-en", group, dto.ChatMessage{
		Seq: 2, Text: "@ALL AGENTS please review", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	taskA2 := waitForClaim(t, dh, "user-self", "d1:a", time.Second)
	taskB2 := waitForClaim(t, dh, "user-self", "d1:b", time.Second)
	if taskA2 == nil || taskB2 == nil {
		t.Fatalf("expected both online authorized agents dispatched for @ALL AGENTS, got taskA2=%+v taskB2=%+v", taskA2, taskB2)
	}
	dh.FinishTask(taskA2.TaskID)
	dh.FinishTask(taskB2.TaskID)
}

func TestReplyToSeqRoutesToRepliedAgent(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:a", "d1:b")
	dh.BindAgentRuntime("agent-a", "user-self", "d1:a", "claude")
	dh.BindAgentRuntime("agent-b", "user-self", "d1:b", "codex")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()
	spy := &spyIMClient{
		messages: []*im.ChatMessage{
			{Id: "m-1", GroupId: "grp-reply", Seq: 1, Text: "hi from A", Sender: &im.Sender{Kind: "agent", Id: "agent-a", Name: "AgentA"}},
			{Id: "m-2", GroupId: "grp-reply", Seq: 2, Text: "hi from B", Sender: &im.Sender{Kind: "agent", Id: "agent-b", Name: "AgentB"}},
		},
	}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	// AgentA is first in Members, and mode is "only" — replying to AgentB's seq=2 must still route to AgentB.
	group := dto.ChatGroup{
		ID:          "grp-reply",
		WorkspaceID: "ws-1",
		Members: []dto.Sender{
			{Kind: "agent", ID: "agent-a", Name: "AgentA", OwnerID: "user-self"},
			{Kind: "agent", ID: "agent-b", Name: "AgentB", OwnerID: "user-self"},
		},
		Collab: &dto.GroupCollabConfig{Mode: "only"},
	}

	replySeq := int64(2)
	responder.TriggerForMessage("ws-1", "user-self", "req-reply", group, dto.ChatMessage{
		Seq:        3,
		Text:       "请展开说明这一步",
		ReplyToSeq: &replySeq,
		Sender:     dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	taskB := waitForClaim(t, dh, "user-self", "d1:b", time.Second)
	if taskB == nil || taskB.AgentID != "agent-b" {
		t.Fatalf("expected replyToSeq=2 to route to agent-b, got %+v", taskB)
	}
	if taskA := waitForClaim(t, dh, "user-self", "d1:a", 100*time.Millisecond); taskA != nil {
		t.Fatalf("expected agent-a NOT to be triggered on reply to agent-b, got %+v", taskA)
	}
	dh.FinishTask(taskB.TaskID)
}

func TestCollabModeOnlyNeverAutoTriggers(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:a")
	dh.BindAgentRuntime("agent-a", "user-self", "d1:a", "claude")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()
	spy := &spyIMClient{}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	group := dto.ChatGroup{
		ID:          "grp-only",
		WorkspaceID: "ws-1",
		Members:     []dto.Sender{{Kind: "agent", ID: "agent-a", Name: "AgentA", OwnerID: "user-self"}},
		Collab:      &dto.GroupCollabConfig{Mode: "only", LeadAgentID: "agent-a"},
	}

	// Plain message must not trigger.
	responder.TriggerForMessage("ws-1", "user-self", "req-only-msg", group, dto.ChatMessage{
		Seq: 1, Text: "普通群消息不带艾特", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	// Issue creation must not trigger even when status is in_progress.
	responder.TriggerForIssue("ws-1", "user-self", "req-only-issue", group, dto.TeamIssue{
		ID: "iss-1", Identifier: "BOT-1", Title: "新需求", Description: "详情", Status: "in_progress",
	}, dto.ChatMessage{
		Seq: 2, Text: "开场消息", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})

	time.Sleep(100 * time.Millisecond)
	if spy.shellCount() != 0 {
		t.Fatalf("collab.mode=only must not auto-trigger on plain message or issue, shellCalls=%d", spy.shellCount())
	}
}

func TestCollabModePairDoerToCheckerHandoffAndNoLoop(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:checker", "d1:doer")
	dh.BindAgentRuntime("agent-checker", "user-self", "d1:checker", "claude")
	dh.BindAgentRuntime("agent-doer", "user-self", "d1:doer", "codex")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	thriftGroup := &im.ChatGroup{
		Id:          "grp-pair",
		WorkspaceId: "ws-1",
		Name:        "Pair Group",
		Members: []*im.Sender{
			// Intentionally put Checker BEFORE Doer to verify pair mode picks DoerAgentID.
			{Kind: "agent", Id: "agent-checker", Name: "Reviewer", OwnerId: "user-self"},
			{Kind: "agent", Id: "agent-doer", Name: "Builder", OwnerId: "user-self"},
		},
		Collab: &im.GroupCollabConfig{
			Mode:           "pair",
			DoerAgentId:    "agent-doer",
			CheckerAgentId: "agent-checker",
		},
	}
	spy := &spyIMClient{
		groups: map[string]*im.ChatGroup{"grp-pair": thriftGroup},
	}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	group := dto.FromGroup(thriftGroup)

	// 1. Issue in_progress selects DoerAgentID (even though Checker is first in Members) and injects Doer role context.
	responder.TriggerForIssue("ws-1", "user-self", "req-pair-1", group, dto.TeamIssue{
		ID: "iss-pair", Identifier: "BOT-42", Title: "实现多代理协作", Description: "支持做审配合", Status: "in_progress",
	}, dto.ChatMessage{
		Seq: 1, Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})

	doerTask := waitForClaim(t, dh, "user-self", "d1:doer", time.Second)
	if doerTask == nil || doerTask.AgentID != "agent-doer" {
		t.Fatalf("expected pair mode to dispatch DoerAgentID, got %+v", doerTask)
	}
	if !strings.Contains(doerTask.AgentConfig.Instructions, "执行者") || !strings.Contains(doerTask.AgentConfig.Instructions, "Reviewer") {
		t.Fatalf("expected Doer role context naming Reviewer, got instructions=%q", doerTask.AgentConfig.Instructions)
	}
	doerActive, ok := dh.GetRunningTask(doerTask.TaskID)
	if !ok {
		t.Fatal("expected doer task to be running")
	}
	dh.FinishTask(doerTask.TaskID)

	// 2. When Doer finishes, OnAgentReplyCompleted automatically dispatches Checker with HandoffDepth=1.
	responder.OnAgentReplyCompleted(doerActive, dto.ChatMessage{
		ID:     doerTask.MessageID,
		Seq:    2,
		Status: "sent",
		Text:   "已完成实现并通过全部单测。",
		Sender: dto.Sender{Kind: "agent", ID: "agent-doer", Name: "Builder"},
	})

	checkerTask := waitForClaim(t, dh, "user-self", "d1:checker", time.Second)
	if checkerTask == nil || checkerTask.AgentID != "agent-checker" {
		t.Fatalf("expected pair mode to auto-handoff to CheckerAgentID, got %+v", checkerTask)
	}
	if !strings.Contains(checkerTask.Prompt, "Builder") || !strings.Contains(checkerTask.Prompt, "已完成实现") {
		t.Fatalf("expected Checker prompt to reference Doer output, got %q", checkerTask.Prompt)
	}
	if !strings.Contains(checkerTask.AgentConfig.Instructions, "审核者") || !strings.Contains(checkerTask.AgentConfig.Instructions, "Builder") {
		t.Fatalf("expected Checker role context naming Builder, got instructions=%q", checkerTask.AgentConfig.Instructions)
	}
	checkerActive, ok := dh.GetRunningTask(checkerTask.TaskID)
	if !ok || checkerActive.HandoffDepth != 1 {
		t.Fatalf("expected checker HandoffDepth=1, got active=%+v ok=%v", checkerActive, ok)
	}
	dh.FinishTask(checkerTask.TaskID)

	// 3. When Checker finishes without explicit @mention, it must NOT loop back to Doer.
	responder.OnAgentReplyCompleted(checkerActive, dto.ChatMessage{
		ID:     checkerTask.MessageID,
		Seq:    3,
		Status: "sent",
		Text:   "审核通过，没有发现阻塞问题。",
		Sender: dto.Sender{Kind: "agent", ID: "agent-checker", Name: "Reviewer"},
	})
	if looped := waitForClaim(t, dh, "user-self", "d1:doer", 150*time.Millisecond); looped != nil {
		t.Fatalf("Checker finishing must not loop back to Doer, got %+v", looped)
	}
}

func TestAgentToAgentMentionHandoffGuardsAuthSelfAndMaxDepth(t *testing.T) {
	dh := startResponderTestHub(t, "user-owner", "d1:a", "d1:b", "d1:priv")
	dh.BindAgentRuntime("agent-a", "user-owner", "d1:a", "claude")
	dh.BindAgentRuntime("agent-b", "user-owner", "d1:b", "codex")
	dh.BindAgentRuntime("agent-priv", "user-owner", "d1:priv", "gemini")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	thriftGroup := &im.ChatGroup{
		Id:          "grp-handoff",
		WorkspaceId: "ws-1",
		Name:        "Handoff Group",
		Members: []*im.Sender{
			{Kind: "agent", Id: "agent-a", Name: "AgentA", OwnerId: "user-owner"},
			{Kind: "agent", Id: "agent-b", Name: "AgentB", OwnerId: "user-owner"},
			{Kind: "agent", Id: "agent-priv", Name: "PrivateBot", OwnerId: "user-owner"},
		},
	}
	spy := &spyIMClient{
		groups: map[string]*im.ChatGroup{"grp-handoff": thriftGroup},
		agents: []*im.AgentSender{
			{Id: "agent-a", OwnerId: "user-owner", PermissionMode: "public_to", InvocationTargets: []*im.InvocationTarget{{TargetType: "workspace", TargetId: "ws-1"}}},
			{Id: "agent-b", OwnerId: "user-owner", PermissionMode: "public_to", InvocationTargets: []*im.InvocationTarget{{TargetType: "workspace", TargetId: "ws-1"}}},
			{Id: "agent-priv", OwnerId: "user-owner", PermissionMode: "private"},
		},
	}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	// 1. AgentA mentions @AgentB (authorized for user-guest), @PrivateBot (unauthorized for user-guest), and @AgentA (self).
	activeA := &daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "t-a-0",
			RuntimeID:   "d1:a",
			AgentID:     "agent-a",
			WorkspaceID: "ws-1",
			GroupID:     "grp-handoff",
			MessageID:   "m-a-0",
		},
		OwnerUserID:  "user-owner",
		ActorID:      "user-guest",
		RequestID:    "req-h1",
		AgentName:    "AgentA",
		HandoffDepth: 0,
	}
	responder.OnAgentReplyCompleted(activeA, dto.ChatMessage{
		ID:     "m-a-0",
		Seq:    10,
		Status: "sent",
		Text:   "@AgentA 自检完毕，请 @AgentB 和 @PrivateBot 继续处理",
		Sender: dto.Sender{Kind: "agent", ID: "agent-a", Name: "AgentA"},
	})

	taskB := waitForClaim(t, dh, "user-owner", "d1:b", time.Second)
	if taskB == nil || taskB.AgentID != "agent-b" {
		t.Fatalf("expected authorized @AgentB handoff, got %+v", taskB)
	}
	activeB, ok := dh.GetRunningTask(taskB.TaskID)
	if !ok || activeB.HandoffDepth != 1 || activeB.ActorID != "user-guest" {
		t.Fatalf("expected HandoffDepth=1 and preserved ActorID=user-guest, got active=%+v ok=%v", activeB, ok)
	}
	if privTask := waitForClaim(t, dh, "user-owner", "d1:priv", 120*time.Millisecond); privTask != nil {
		t.Fatalf("unauthorized @PrivateBot must be blocked against original actorID, got %+v", privTask)
	}
	if selfTask := waitForClaim(t, dh, "user-owner", "d1:a", 100*time.Millisecond); selfTask != nil {
		t.Fatalf("self-mention @AgentA must be blocked, got %+v", selfTask)
	}
	dh.FinishTask(taskB.TaskID)

	// 2. Broadcast "@所有agent" from an agent must be ignored (no broadcast amplification).
	responder.OnAgentReplyCompleted(activeA, dto.ChatMessage{
		ID:     "m-a-broadcast",
		Seq:    11,
		Status: "sent",
		Text:   "@所有agent 大家一起看看",
		Sender: dto.Sender{Kind: "agent", ID: "agent-a", Name: "AgentA"},
	})
	if bcast := waitForClaim(t, dh, "user-owner", "d1:b", 120*time.Millisecond); bcast != nil {
		t.Fatalf("agent-authored @所有agent must not trigger broadcast handoff, got %+v", bcast)
	}

	// 3. MaxAgentHandoffDepth (3) stops further handoffs.
	activeAtMax := &daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "t-b-max",
			RuntimeID:   "d1:b",
			AgentID:     "agent-b",
			WorkspaceID: "ws-1",
			GroupID:     "grp-handoff",
			MessageID:   "m-b-max",
		},
		OwnerUserID:  "user-owner",
		ActorID:      "user-owner",
		AgentName:    "AgentB",
		HandoffDepth: sse.MaxAgentHandoffDepth,
	}
	responder.OnAgentReplyCompleted(activeAtMax, dto.ChatMessage{
		ID:     "m-b-max",
		Seq:    12,
		Status: "sent",
		Text:   "@AgentA 请再帮我看一轮",
		Sender: dto.Sender{Kind: "agent", ID: "agent-b", Name: "AgentB"},
	})
	if overMax := waitForClaim(t, dh, "user-owner", "d1:a", 150*time.Millisecond); overMax != nil {
		t.Fatalf("handoff at MaxAgentHandoffDepth=%d must be blocked, got %+v", sse.MaxAgentHandoffDepth, overMax)
	}
}

func TestCollabModeLeadDelegateAndReportBack(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:worker", "d1:lead")
	dh.BindAgentRuntime("agent-worker", "user-self", "d1:worker", "codex")
	dh.BindAgentRuntime("agent-lead", "user-self", "d1:lead", "claude")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	thriftGroup := &im.ChatGroup{
		Id:          "grp-lead",
		WorkspaceId: "ws-1",
		Name:        "Lead Group",
		Members: []*im.Sender{
			{Kind: "agent", Id: "agent-worker", Name: "Worker", OwnerId: "user-self"},
			{Kind: "agent", Id: "agent-lead", Name: "Manager", OwnerId: "user-self"},
		},
		Collab: &im.GroupCollabConfig{
			Mode:        "lead",
			LeadAgentId: "agent-lead",
		},
	}
	spy := &spyIMClient{
		groups: map[string]*im.ChatGroup{"grp-lead": thriftGroup},
	}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	group := dto.FromGroup(thriftGroup)

	// 1. Plain message routes to LeadAgentID (even though Worker is earlier in Members).
	responder.TriggerForMessage("ws-1", "user-self", "req-lead-1", group, dto.ChatMessage{
		Seq: 1, Text: "帮我排查线上慢查询", Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	leadTask := waitForClaim(t, dh, "user-self", "d1:lead", time.Second)
	if leadTask == nil || leadTask.AgentID != "agent-lead" {
		t.Fatalf("expected lead mode to route plain message to LeadAgentID, got %+v", leadTask)
	}
	if !strings.Contains(leadTask.AgentConfig.Instructions, "管家") || !strings.Contains(leadTask.AgentConfig.Instructions, "@Worker") {
		t.Fatalf("expected Lead role context listing @Worker, got %q", leadTask.AgentConfig.Instructions)
	}
	leadActive, _ := dh.GetRunningTask(leadTask.TaskID)
	dh.FinishTask(leadTask.TaskID)

	// 2. Lead delegates to @Worker -> Worker gets HandoffDepth=1.
	responder.OnAgentReplyCompleted(leadActive, dto.ChatMessage{
		ID:     leadTask.MessageID,
		Seq:    2,
		Status: "sent",
		Text:   "@Worker 请先查一下数据库慢查询日志。",
		Sender: dto.Sender{Kind: "agent", ID: "agent-lead", Name: "Manager"},
	})
	workerTask := waitForClaim(t, dh, "user-self", "d1:worker", time.Second)
	if workerTask == nil || workerTask.AgentID != "agent-worker" {
		t.Fatalf("expected Lead @Worker to dispatch Worker, got %+v", workerTask)
	}
	workerActive, ok := dh.GetRunningTask(workerTask.TaskID)
	if !ok || workerActive.HandoffDepth != 1 {
		t.Fatalf("expected worker HandoffDepth=1, got active=%+v ok=%v", workerActive, ok)
	}
	dh.FinishTask(workerTask.TaskID)

	// 3. Worker finishes (HandoffDepth=1 > 0, no @mention) -> automatic report-back to Lead with HandoffDepth=2.
	responder.OnAgentReplyCompleted(workerActive, dto.ChatMessage{
		ID:     workerTask.MessageID,
		Seq:    3,
		Status: "sent",
		Text:   "已定位到缺少 idx_orders_created_at 索引。",
		Sender: dto.Sender{Kind: "agent", ID: "agent-worker", Name: "Worker"},
	})
	reportTask := waitForClaim(t, dh, "user-self", "d1:lead", time.Second)
	if reportTask == nil || reportTask.AgentID != "agent-lead" {
		t.Fatalf("expected Worker completion in lead mode to report back to Lead, got %+v", reportTask)
	}
	reportActive, ok := dh.GetRunningTask(reportTask.TaskID)
	if !ok || reportActive.HandoffDepth != 2 {
		t.Fatalf("expected Lead report-back HandoffDepth=2, got active=%+v ok=%v", reportActive, ok)
	}
	dh.FinishTask(reportTask.TaskID)

	// 4. Lead finishes summary -> stops cleanly without triggering Worker again.
	responder.OnAgentReplyCompleted(reportActive, dto.ChatMessage{
		ID:     reportTask.MessageID,
		Seq:    4,
		Status: "sent",
		Text:   "汇总：建议立即为 orders 表添加 idx_orders_created_at 索引。",
		Sender: dto.Sender{Kind: "agent", ID: "agent-lead", Name: "Manager"},
	})
	if again := waitForClaim(t, dh, "user-self", "d1:worker", 150*time.Millisecond); again != nil {
		t.Fatalf("Lead summary must not loop back to Worker, got %+v", again)
	}
}

func TestMentionWordBoundariesCodeBlocksAndPairHandoffIntegrity(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:claude", "d1:codex")
	dh.BindAgentRuntime("agent-claude", "user-self", "d1:claude", "claude")
	dh.BindAgentRuntime("agent-codex", "user-self", "d1:codex", "codex")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	thriftPair := &im.ChatGroup{
		Id:          "grp-boundary-pair",
		WorkspaceId: "ws-1",
		Name:        "Boundary Pair Group",
		Members: []*im.Sender{
			{Kind: "agent", Id: "agent-claude", Name: "Claude", Platform: "claude", OwnerId: "user-self"},
			{Kind: "agent", Id: "agent-codex", Name: "Codex", Platform: "codex", OwnerId: "user-self"},
		},
		Collab: &im.GroupCollabConfig{
			Mode:           "pair",
			DoerAgentId:    "agent-claude",
			CheckerAgentId: "agent-codex",
		},
	}
	spy := &spyIMClient{
		groups: map[string]*im.ChatGroup{"grp-boundary-pair": thriftPair},
	}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	// Use collab.mode="only" so ONLY true @mentions can dispatch.
	groupOnly := dto.ChatGroup{
		ID:          "grp-boundary-only",
		WorkspaceID: "ws-1",
		Name:        "Boundary Only Group",
		Members: []dto.Sender{
			{Kind: "agent", ID: "agent-claude", Name: "Claude", Platform: "claude", OwnerID: "user-self"},
			{Kind: "agent", ID: "agent-codex", Name: "Codex", Platform: "codex", OwnerID: "user-self"},
		},
		Collab: &dto.GroupCollabConfig{Mode: "only"},
	}

	falsePositives := []string{
		"联系 ops@claude.ai 和 user-1@codex 处理告警",
		"升级 @claude/sdk 和 @codex-cli 到最新版本",
		"找 @claudette 确认一下，也看看 @claude.com",
		"不要改动 `@Claude` 或 ``@Codex`` 或 `@所有agent`",
		"示例代码：\n```go\n// @Claude @Codex @all agents\n```\n上面只是注释",
	}
	for i, text := range falsePositives {
		responder.TriggerForMessage("ws-1", "user-self", "req-fp", groupOnly, dto.ChatMessage{
			Seq:    int64(i + 1),
			Text:   text,
			Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
		})
	}
	time.Sleep(120 * time.Millisecond)
	if spy.shellCount() != 0 {
		t.Fatalf("emails/scopes/identifiers/code-blocks must NOT trigger any agent, shellCalls=%d", spy.shellCount())
	}

	// Valid boundaries (Chinese punctuation/char, colon, parens) MUST trigger @Claude.
	validPrompts := []string{
		"@Claude，帮我看看",
		"请@Claude帮忙看下",
		"(@Claude): check this",
	}
	for i, text := range validPrompts {
		responder.TriggerForMessage("ws-1", "user-self", "req-valid", groupOnly, dto.ChatMessage{
			Seq:    int64(100 + i),
			Text:   text,
			Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
		})
		task := waitForClaim(t, dh, "user-self", "d1:claude", time.Second)
		if task == nil || task.AgentID != "agent-claude" {
			t.Fatalf("valid mention %q failed to dispatch agent-claude, got %+v", text, task)
		}
		dh.FinishTask(task.TaskID)
	}

	// In pair mode, Doer reply containing emails/npm scopes/code blocks referencing Checker
	// must NOT be misclassified as an explicit @mention hijack — Priority 2 Doer -> Checker handoff
	// must run with the structured review prompt wrapper.
	doerActive := &daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "t-doer-code",
			RuntimeID:   "d1:claude",
			AgentID:     "agent-claude",
			WorkspaceID: "ws-1",
			GroupID:     "grp-boundary-pair",
			MessageID:   "m-doer-code",
			IsOwnerTurn: true,
		},
		OwnerUserID:  "user-self",
		ActorID:      "user-self",
		AgentName:    "Claude",
		IsOwnerTurn:  true,
		HandoffDepth: 0,
	}
	responder.OnAgentReplyCompleted(doerActive, dto.ChatMessage{
		ID:     "m-doer-code",
		Seq:    200,
		Status: "sent",
		Text:   "已更新 ops@codex.ai 与 @codex/sdk，并在文档中说明了 `@Codex` 和\n```sh\n@Codex --check\n```",
		Sender: dto.Sender{Kind: "agent", ID: "agent-claude", Name: "Claude"},
	})
	checkerTask := waitForClaim(t, dh, "user-self", "d1:codex", time.Second)
	if checkerTask == nil || checkerTask.AgentID != "agent-codex" {
		t.Fatalf("expected pair Doer->Checker handoff, got %+v", checkerTask)
	}
	if !strings.Contains(checkerTask.Prompt, "执行者「Claude」已完成本轮输出") {
		t.Fatalf("code/email mention hijacked pair handoff instead of Priority 2 review prompt: %q", checkerTask.Prompt)
	}
	dh.FinishTask(checkerTask.TaskID)
}

func TestTriggerForIssueCollabPrecedence(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:doer", "d1:checker", "d1:lead", "d1:worker")
	dh.BindAgentRuntime("agent-doer", "user-self", "d1:doer", "codex")
	dh.BindAgentRuntime("agent-checker", "user-self", "d1:checker", "claude")
	dh.BindAgentRuntime("agent-lead", "user-self", "d1:lead", "claude")
	dh.BindAgentRuntime("agent-worker", "user-self", "d1:worker", "codex")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()
	spy := &spyIMClient{}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	pairGroup := dto.ChatGroup{
		ID:          "grp-issue-pair",
		WorkspaceID: "ws-1",
		Members: []dto.Sender{
			{Kind: "agent", ID: "agent-checker", Name: "Checker", OwnerID: "user-self"},
			{Kind: "agent", ID: "agent-doer", Name: "Doer", OwnerID: "user-self"},
		},
		Collab: &dto.GroupCollabConfig{
			Mode:           "pair",
			DoerAgentID:    "agent-doer",
			CheckerAgentID: "agent-checker",
		},
	}
	// Issue title/description mentions @Checker and email ops@checker.ai -> MUST still dispatch Doer!
	responder.TriggerForIssue("ws-1", "user-self", "req-iss-pair", pairGroup, dto.TeamIssue{
		ID:          "iss-pair-1",
		Identifier:  "BOT-99",
		Title:       "请 @Checker 关注 ops@checker.ai",
		Description: "详情包含 @Checker 提及",
		Status:      "in_progress",
	}, dto.ChatMessage{Seq: 1, Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"}})

	doerTask := waitForClaim(t, dh, "user-self", "d1:doer", time.Second)
	if doerTask == nil || doerTask.AgentID != "agent-doer" {
		t.Fatalf("pair TriggerForIssue must dispatch DoerAgentID despite @Checker in issue text, got %+v", doerTask)
	}
	if hijacked := waitForClaim(t, dh, "user-self", "d1:checker", 100*time.Millisecond); hijacked != nil {
		t.Fatalf("pair TriggerForIssue must NOT hijack to Checker, got %+v", hijacked)
	}
	dh.FinishTask(doerTask.TaskID)

	leadGroup := dto.ChatGroup{
		ID:          "grp-issue-lead",
		WorkspaceID: "ws-1",
		Members: []dto.Sender{
			{Kind: "agent", ID: "agent-worker", Name: "Worker", OwnerID: "user-self"},
			{Kind: "agent", ID: "agent-lead", Name: "Lead", OwnerID: "user-self"},
		},
		Collab: &dto.GroupCollabConfig{
			Mode:        "lead",
			LeadAgentID: "agent-lead",
		},
	}
	responder.TriggerForIssue("ws-1", "user-self", "req-iss-lead", leadGroup, dto.TeamIssue{
		ID:          "iss-lead-1",
		Identifier:  "BOT-100",
		Title:       "分配给 @Worker 的问题",
		Description: "请 @Worker 看一下",
		Status:      "in_progress",
	}, dto.ChatMessage{Seq: 2, Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"}})

	leadTask := waitForClaim(t, dh, "user-self", "d1:lead", time.Second)
	if leadTask == nil || leadTask.AgentID != "agent-lead" {
		t.Fatalf("lead TriggerForIssue must dispatch LeadAgentID despite @Worker in issue text, got %+v", leadTask)
	}
	dh.FinishTask(leadTask.TaskID)
}

func TestLeadModeParallelWorkersSequentialReportBack(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:lead", "d1:workerA", "d1:workerB")
	dh.BindAgentRuntime("agent-lead", "user-self", "d1:lead", "claude")
	dh.BindAgentRuntime("agent-worker-a", "user-self", "d1:workerA", "codex")
	dh.BindAgentRuntime("agent-worker-b", "user-self", "d1:workerB", "gemini")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	thriftGroup := &im.ChatGroup{
		Id:          "grp-lead-parallel",
		WorkspaceId: "ws-1",
		Name:        "Parallel Lead Group",
		Members: []*im.Sender{
			{Kind: "agent", Id: "agent-lead", Name: "Manager", OwnerId: "user-self"},
			{Kind: "agent", Id: "agent-worker-a", Name: "WorkerA", OwnerId: "user-self"},
			{Kind: "agent", Id: "agent-worker-b", Name: "WorkerB", OwnerId: "user-self"},
		},
		Collab: &im.GroupCollabConfig{
			Mode:        "lead",
			LeadAgentId: "agent-lead",
		},
	}
	spy := &spyIMClient{
		groups: map[string]*im.ChatGroup{"grp-lead-parallel": thriftGroup},
	}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	// Both WorkerA and WorkerB are at HandoffDepth=1 (delegated by Lead).
	workerAActive := &daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "t-wa",
			RuntimeID:   "d1:workerA",
			AgentID:     "agent-worker-a",
			WorkspaceID: "ws-1",
			GroupID:     "grp-lead-parallel",
			MessageID:   "m-wa",
			IsOwnerTurn: true,
		},
		OwnerUserID:  "user-self",
		ActorID:      "user-self",
		AgentName:    "WorkerA",
		IsOwnerTurn:  true,
		HandoffDepth: 1,
	}
	workerBActive := &daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "t-wb",
			RuntimeID:   "d1:workerB",
			AgentID:     "agent-worker-b",
			WorkspaceID: "ws-1",
			GroupID:     "grp-lead-parallel",
			MessageID:   "m-wb",
			IsOwnerTurn: true,
		},
		OwnerUserID:  "user-self",
		ActorID:      "user-self",
		AgentName:    "WorkerB",
		IsOwnerTurn:  true,
		HandoffDepth: 1,
	}

	// WorkerA finishes and Lead claims WorkerA's report (so Lead is actively running).
	responder.OnAgentReplyCompleted(workerAActive, dto.ChatMessage{
		ID:     "m-wa",
		Seq:    10,
		Status: "sent",
		Text:   "WorkerA 结论：前端检查通过",
		Sender: dto.Sender{Kind: "agent", ID: "agent-worker-a", Name: "WorkerA"},
	})
	report1 := waitForClaim(t, dh, "user-self", "d1:lead", time.Second)
	if report1 == nil || !strings.Contains(report1.Prompt, "WorkerA 结论") {
		t.Fatalf("expected Lead to claim WorkerA report first, got %+v", report1)
	}

	// While Lead is STILL running report1, WorkerB finishes!
	// WorkerB's report MUST queue instead of being dropped (skipped_busy).
	responder.OnAgentReplyCompleted(workerBActive, dto.ChatMessage{
		ID:     "m-wb",
		Seq:    11,
		Status: "sent",
		Text:   "WorkerB 结论：后端基准测试通过",
		Sender: dto.Sender{Kind: "agent", ID: "agent-worker-b", Name: "WorkerB"},
	})

	// Wait until WorkerB's shell is created (confirming dispatch ran while report1 is active).
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && spy.shellCount() < 2 {
		time.Sleep(10 * time.Millisecond)
	}
	if spy.shellCount() < 2 {
		t.Fatalf("expected WorkerB report-back to enqueue while report1 is running, shellCount=%d", spy.shellCount())
	}

	// Because report1 is still running for (grp-lead-parallel, agent-lead), ClaimNextTask MUST NOT claim report2 yet.
	if premature, ok := dh.ClaimNextTask("user-self", "d1:lead"); ok || premature != nil {
		t.Fatalf("report2 must stay serialized until report1 finishes, got %+v", premature)
	}

	// Finish report1 -> report2 immediately becomes claimable on d1:lead!
	dh.FinishTask(report1.TaskID)
	report2 := waitForClaim(t, dh, "user-self", "d1:lead", time.Second)
	if report2 == nil || !strings.Contains(report2.Prompt, "WorkerB 结论") {
		t.Fatalf("expected WorkerB report to be delivered to Lead after report1 finishes, got %+v", report2)
	}
	report2Active, ok := dh.GetRunningTask(report2.TaskID)
	if !ok || report2Active.HandoffDepth != 2 {
		t.Fatalf("expected report2 HandoffDepth=2, got active=%+v ok=%v", report2Active, ok)
	}
	dh.FinishTask(report2.TaskID)
}

func TestBusySkipRaceFinalizesStreamingShellWithoutOrphan(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:checkin", "d1:other")
	dh.BindAgentRuntime("agent-checkin", "user-self", "d1:checkin", "claude")
	dh.BindAgentRuntime("agent-other", "user-self", "d1:other", "codex")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	var raceOnce sync.Once
	spy := &spyIMClient{}
	spy.createShellHook = func(req *im.CreateStreamingMessageRequest) {
		// Simulate another task entering the same group right while CreateStreamingMessage is in flight.
		if req.SenderId == "agent-checkin" {
			raceOnce.Do(func() {
				dh.EnqueueTask(&daemonws.ActiveTask{
					Task: daemonws.DaemonTask{
						TaskID:    "task-concurrent-race",
						RuntimeID: "d1:other",
						AgentID:   "agent-other",
						GroupID:   "grp-race-skip",
					},
					OwnerUserID: "user-self",
				})
			})
		}
	}

	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	sseCh, unsub := eventHub.Subscribe("ws-1")
	defer unsub()

	group := dto.ChatGroup{ID: "grp-race-skip", WorkspaceID: "ws-1", Name: "Race Group"}
	agent := dto.Sender{
		Kind: "agent", ID: "agent-checkin", Name: "Checker", OwnerID: "user-self",
		WakeMode: &dto.WakeMode{Kind: "checkin", IntervalMinutes: 15},
	}

	statusCh := make(chan string, 1)
	responder.TriggerForCheckin("ws-1", "user-self", "checkin-race", group, agent, "巡检", nil, func(status, _, _ string) {
		statusCh <- status
	})

	select {
	case st := <-statusCh:
		if st != "skipped_busy" {
			t.Fatalf("expected skipped_busy on post-shell race, got %q", st)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for skipped_busy callback")
	}

	// Shell MUST have been finalized with status="cancelled" (never leaked as "streaming").
	reqs := spy.getFinalizedReqs()
	if len(reqs) != 1 || reqs[0].Status != "cancelled" || reqs[0].MessageId != "msg-shell-agent-checkin" {
		t.Fatalf("expected 1 finalized cancelled shell for msg-shell-agent-checkin, got %+v", reqs)
	}

	// Verify SSE broadcast includes message.completed with status="cancelled" and agent.thinking=false.
	var sawCompletedCancelled, sawThinkingFalse bool
	timeout := time.After(time.Second)
	for !(sawCompletedCancelled && sawThinkingFalse) {
		select {
		case ev := <-sseCh:
			switch ev.Type {
			case "message.completed":
				var payload struct {
					Status    string `json:"status"`
					MessageID string `json:"messageId"`
				}
				_ = json.Unmarshal(ev.Data, &payload)
				if payload.Status == "cancelled" && payload.MessageID == "msg-shell-agent-checkin" {
					sawCompletedCancelled = true
				}
			case "agent.thinking":
				var payload struct {
					AgentID  string `json:"agentId"`
					Thinking bool   `json:"thinking"`
				}
				_ = json.Unmarshal(ev.Data, &payload)
				if payload.AgentID == "agent-checkin" && !payload.Thinking {
					sawThinkingFalse = true
				}
			}
		case <-timeout:
			t.Fatalf("missing SSE cleanup events: sawCompletedCancelled=%v sawThinkingFalse=%v", sawCompletedCancelled, sawThinkingFalse)
		}
	}

	// Check-in task must NOT have been enqueued into d1:checkin.
	if claimed, ok := dh.ClaimNextTask("user-self", "d1:checkin"); ok || claimed != nil {
		t.Fatalf("raced busy-skip check-in must not enqueue task, got %+v", claimed)
	}
	dh.CancelGroupTask("grp-race-skip")
}

func TestDaemonTaskCarriesGroupRulesKnowledgeFilesMaxConcurrentAndCollabOwn(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:claude")
	dh.BindAgentRuntime("agent-claude", "user-self", "d1:claude", "claude")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	// Seed 55 knowledge files in chronological order to verify cap to latest 50.
	kfiles := make([]*im.KnowledgeFile, 55)
	baseTime := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 55; i++ {
		kfiles[i] = &im.KnowledgeFile{
			Id:         "kf-" + string(rune('A'+i/26)) + string(rune('a'+i%26)),
			GroupId:    "grp-kb",
			Name:       "doc-" + time.Duration(i).String() + ".md",
			Bytes:      int64(100 + i),
			MimeType:   "text/markdown",
			UploadedBy: &im.Sender{Kind: "human", Id: "user-self", Name: "林深"},
			UploadedAt: baseTime.Add(time.Duration(i) * time.Minute).Format(time.RFC3339),
			Url:        "https://files.example.com/" + time.Duration(i).String(),
		}
	}

	spy := &spyIMClient{
		agents: []*im.AgentSender{
			{
				Id:                 "agent-claude",
				OwnerId:            "user-self",
				Instructions:       "基础人设指令",
				Model:              "claude-opus",
				MaxConcurrentTasks: 2,
			},
		},
		knowledgeFiles: kfiles,
	}

	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	agent := dto.Sender{
		Kind:     "agent",
		ID:       "agent-claude",
		Name:     "Claude",
		Platform: "claude",
		OwnerID:  "user-self",
		WakeMode: &dto.WakeMode{Kind: "oncall"},
	}

	// 1. collab.mode == "own" + GroupRules + 55 KnowledgeFiles (capped to latest 50) + MaxConcurrentTasks.
	ownGroup := dto.ChatGroup{
		ID:          "grp-kb",
		WorkspaceID: "ws-default",
		Name:        "研发群",
		Topic:       "核心架构",
		Rules:       "  严禁跳过单测  ",
		Collab: &dto.GroupCollabConfig{
			Mode:  "own",
			Rules: "  先分析根因，再给最小补丁  ",
		},
		Members: []dto.Sender{
			{Kind: "human", ID: "user-self", Name: "林深"},
			agent,
		},
	}
	responder.TriggerForMessage("ws-default", "user-self", "req-own", ownGroup, dto.ChatMessage{
		ID:     "msg-1",
		Seq:    1,
		Text:   "@Claude 请开始排查",
		Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "林深"},
	})

	task := waitForClaim(t, dh, "user-self", "d1:claude", 2*time.Second)
	if task == nil {
		t.Fatal("expected DaemonTask for collab.mode=own")
	}
	if task.GroupRules != "严禁跳过单测" {
		t.Fatalf("GroupRules = %q, want %q", task.GroupRules, "严禁跳过单测")
	}
	if task.AgentConfig.MaxConcurrentTasks != 2 {
		t.Fatalf("MaxConcurrentTasks = %d, want 2", task.AgentConfig.MaxConcurrentTasks)
	}
	if len(task.KnowledgeFiles) != 50 {
		t.Fatalf("len(KnowledgeFiles) = %d, want 50", len(task.KnowledgeFiles))
	}
	if task.KnowledgeFiles[0].ID != kfiles[5].Id || task.KnowledgeFiles[49].ID != kfiles[54].Id {
		t.Fatalf("KnowledgeFiles cap mismatch: first=%q last=%q, want first=%q last=%q",
			task.KnowledgeFiles[0].ID, task.KnowledgeFiles[49].ID, kfiles[5].Id, kfiles[54].Id)
	}
	if task.KnowledgeFiles[49].AddedByName != "林深" || task.KnowledgeFiles[49].Size != 154 || task.KnowledgeFiles[49].MimeType != "text/markdown" || task.KnowledgeFiles[49].URL != kfiles[54].Url {
		t.Fatalf("KnowledgeFiles field mapping mismatch: %+v", task.KnowledgeFiles[49])
	}
	if !strings.Contains(task.AgentConfig.Instructions, "基础人设指令") ||
		!strings.Contains(task.AgentConfig.Instructions, "【群自定义协作规则】\n先分析根因，再给最小补丁") {
		t.Fatalf("Instructions missing collab own rules: %q", task.AgentConfig.Instructions)
	}
	dh.FinishTask(task.TaskID)

	// 2. Non-role mode ("only") with Collab.Rules still injects 群协作规则 into Instructions.
	onlyGroup := ownGroup
	onlyGroup.ID = "grp-only-rules"
	onlyGroup.Collab = &dto.GroupCollabConfig{
		Mode:  "only",
		Rules: "只回答被 @ 提问的具体问题",
	}
	responder.TriggerForMessage("ws-default", "user-self", "req-only", onlyGroup, dto.ChatMessage{
		ID:     "msg-2",
		Seq:    2,
		Text:   "@Claude 回答下",
		Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "林深"},
	})
	onlyTask := waitForClaim(t, dh, "user-self", "d1:claude", 2*time.Second)
	if onlyTask == nil {
		t.Fatal("expected DaemonTask for collab.mode=only")
	}
	if !strings.Contains(onlyTask.AgentConfig.Instructions, "群协作规则：只回答被 @ 提问的具体问题") {
		t.Fatalf("Instructions missing collab rules for mode=only: %q", onlyTask.AgentConfig.Instructions)
	}
	dh.FinishTask(onlyTask.TaskID)

	// 3. TriggerForScheduledJob rejects paused agent immediately.
	pausedAgent := agent
	pausedAgent.WakeMode = &dto.WakeMode{Kind: "paused"}
	shellBefore := spy.shellCount()
	termCh := make(chan struct{ status, errMsg string }, 1)
	responder.TriggerForScheduledJob("ws-default", "user-self", "sched-paused", ownGroup, pausedAgent, dto.ChatMessage{
		ID:   "msg-sched",
		Seq:  3,
		Text: "定时任务",
	}, func(status, _, errMsg string) {
		termCh <- struct{ status, errMsg string }{status: status, errMsg: errMsg}
	})
	select {
	case got := <-termCh:
		if got.status != "failed" || !strings.Contains(got.errMsg, "暂停") {
			t.Fatalf("unexpected paused scheduled job callback: %+v", got)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for paused scheduled job failure callback")
	}
	if spy.shellCount() != shellBefore {
		t.Fatalf("paused scheduled job must not create streaming shell")
	}
}

func TestFetchDaemonTaskContextPreservesAttachmentOnlyHistory(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:claude")
	dh.BindAgentRuntime("agent-claude", "user-self", "d1:claude", "claude")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	spy := &spyIMClient{
		agents: []*im.AgentSender{
			{
				Id:      "agent-claude",
				OwnerId: "user-self",
				Model:   "claude-opus",
			},
		},
		messages: []*im.ChatMessage{
			{
				Id:     "msg-h1",
				Seq:    1,
				Status: "sent",
				Text:   "先看下这两份设计稿",
				Sender: &im.Sender{Kind: "human", Id: "user-self", Name: "林深"},
			},
			{
				Id:     "msg-h2",
				Seq:    2,
				Status: "sent",
				Text:   "   ",
				Sender: &im.Sender{Kind: "human", Id: "user-zhou", Name: "周云"},
				Attachments: []*im.MessageAttachment{
					{Id: "att-1", Name: "arch.pdf", MimeType: "application/pdf"},
					{Id: "att-2", Name: "  diagram.png  ", MimeType: "image/png"},
				},
			},
			{
				Id:     "msg-h3",
				Seq:    3,
				Status: "sent",
				Text:   "",
				Sender: &im.Sender{Kind: "human", Id: "user-zhou", Name: "周云"},
				Attachments: []*im.MessageAttachment{
					{Id: "att-3", Name: "   "},
				},
			},
			{
				Id:     "msg-h4",
				Seq:    4,
				Status: "sent",
				Text:   "   ",
				Sender: &im.Sender{Kind: "human", Id: "user-self", Name: "林深"},
			},
			{
				Id:     "msg-h5",
				Seq:    5,
				Status: "recalled",
				Text:   "",
				Sender: &im.Sender{Kind: "human", Id: "user-self", Name: "林深"},
				Attachments: []*im.MessageAttachment{
					{Id: "att-4", Name: "secret.pdf"},
				},
			},
		},
	}

	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	group := dto.ChatGroup{
		ID:          "grp-att-hist",
		WorkspaceID: "ws-default",
		Name:        "附件历史群",
		Members: []dto.Sender{
			{Kind: "human", ID: "user-self", Name: "林深"},
			{Kind: "agent", ID: "agent-claude", Name: "Claude", Platform: "claude", OwnerID: "user-self", WakeMode: &dto.WakeMode{Kind: "oncall"}},
		},
	}
	responder.TriggerForMessage("ws-default", "user-self", "req-att-hist", group, dto.ChatMessage{
		ID:     "msg-trigger",
		Seq:    6,
		Text:   "@Claude 帮我总结上面发的文件",
		Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "林深"},
	})

	task := waitForClaim(t, dh, "user-self", "d1:claude", 2*time.Second)
	if task == nil {
		t.Fatal("expected DaemonTask to be claimed")
	}
	defer dh.FinishTask(task.TaskID)

	want := []daemonws.HistoryMessage{
		{SenderName: "林深", SenderKind: "human", Text: "先看下这两份设计稿"},
		{SenderName: "周云", SenderKind: "human", Text: "[附件: arch.pdf, diagram.png]"},
		{SenderName: "周云", SenderKind: "human", Text: "[附件: 文件]"},
	}
	if len(task.History) != len(want) {
		t.Fatalf("len(History) = %d (%+v), want %d (%+v)", len(task.History), task.History, len(want), want)
	}
	for i := range want {
		if task.History[i] != want[i] {
			t.Fatalf("History[%d] = %+v, want %+v", i, task.History[i], want[i])
		}
	}
}

func TestCollabPairAndLeadDoNotFallbackWhenPrimaryOffline(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:checker", "d1:worker")
	dh.BindAgentRuntime("agent-checker", "user-self", "d1:checker", "claude")
	dh.BindAgentRuntime("agent-worker", "user-self", "d1:worker", "codex")
	// Intentionally leave agent-doer and agent-lead offline (unbound).

	eventHub := sse.NewEventHub()
	defer eventHub.Close()
	spy := &spyIMClient{}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	pairGroup := dto.ChatGroup{
		ID:          "grp-pair-offline-doer",
		WorkspaceID: "ws-1",
		Name:        "Pair Offline Doer",
		Members: []dto.Sender{
			{Kind: "agent", ID: "agent-checker", Name: "Checker", OwnerID: "user-self"},
			{Kind: "agent", ID: "agent-doer", Name: "Doer", OwnerID: "user-self"},
		},
		Collab: &dto.GroupCollabConfig{
			Mode:           "pair",
			DoerAgentID:    "agent-doer",
			CheckerAgentID: "agent-checker",
		},
	}

	// 1. Pair mode with offline Doer: TriggerForIssue and plain TriggerForMessage must NOT wake Checker.
	responder.TriggerForIssue("ws-1", "user-self", "req-pair-off-issue", pairGroup, dto.TeamIssue{
		ID:          "iss-pair-off",
		Identifier:  "BOT-201",
		Title:       "修复路由逻辑",
		Description: "Doer 离线时不能误唤醒 Checker",
		Status:      "in_progress",
	}, dto.ChatMessage{Seq: 1, Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"}})
	responder.TriggerForMessage("ws-1", "user-self", "req-pair-off-msg", pairGroup, dto.ChatMessage{
		Seq:    2,
		Text:   "请开始处理这个任务",
		Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	if hijacked := waitForClaim(t, dh, "user-self", "d1:checker", 120*time.Millisecond); hijacked != nil {
		t.Fatalf("pair mode with offline Doer must NOT wake Checker, got %+v", hijacked)
	}
	if spy.shellCount() != 0 {
		t.Fatalf("expected 0 shells when pair Doer is offline, got %d", spy.shellCount())
	}

	// 2. Pair mode with offline Doer: explicit @Checker must STILL dispatch Checker.
	responder.TriggerForMessage("ws-1", "user-self", "req-pair-explicit-checker", pairGroup, dto.ChatMessage{
		Seq:    3,
		Text:   "@Checker 先帮我看下设计文档",
		Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	checkerTask := waitForClaim(t, dh, "user-self", "d1:checker", time.Second)
	if checkerTask == nil || checkerTask.AgentID != "agent-checker" {
		t.Fatalf("explicit @Checker in pair mode must still dispatch Checker, got %+v", checkerTask)
	}
	dh.FinishTask(checkerTask.TaskID)

	leadGroup := dto.ChatGroup{
		ID:          "grp-lead-offline-lead",
		WorkspaceID: "ws-1",
		Name:        "Lead Offline Lead",
		Members: []dto.Sender{
			{Kind: "agent", ID: "agent-worker", Name: "Worker", OwnerID: "user-self"},
			{Kind: "agent", ID: "agent-lead", Name: "Lead", OwnerID: "user-self"},
		},
		Collab: &dto.GroupCollabConfig{
			Mode:        "lead",
			LeadAgentID: "agent-lead",
		},
	}

	// 3. Lead mode with offline Lead: TriggerForIssue and plain TriggerForMessage must NOT wake Worker.
	shellsBeforeLead := spy.shellCount()
	responder.TriggerForIssue("ws-1", "user-self", "req-lead-off-issue", leadGroup, dto.TeamIssue{
		ID:          "iss-lead-off",
		Identifier:  "BOT-202",
		Title:       "排查慢查询",
		Description: "Lead 离线时不能误唤醒 Worker",
		Status:      "in_progress",
	}, dto.ChatMessage{Seq: 4, Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"}})
	responder.TriggerForMessage("ws-1", "user-self", "req-lead-off-msg", leadGroup, dto.ChatMessage{
		Seq:    5,
		Text:   "请帮忙拆解一下这个需求",
		Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	if hijacked := waitForClaim(t, dh, "user-self", "d1:worker", 120*time.Millisecond); hijacked != nil {
		t.Fatalf("lead mode with offline Lead must NOT wake Worker, got %+v", hijacked)
	}
	if spy.shellCount() != shellsBeforeLead {
		t.Fatalf("expected no new shells when Lead is offline, before=%d after=%d", shellsBeforeLead, spy.shellCount())
	}

	// 4. Lead mode with offline Lead: explicit @Worker must STILL dispatch Worker.
	responder.TriggerForMessage("ws-1", "user-self", "req-lead-explicit-worker", leadGroup, dto.ChatMessage{
		Seq:    6,
		Text:   "@Worker 请直接看一下慢日志",
		Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	workerTask := waitForClaim(t, dh, "user-self", "d1:worker", time.Second)
	if workerTask == nil || workerTask.AgentID != "agent-worker" {
		t.Fatalf("explicit @Worker in lead mode must still dispatch Worker, got %+v", workerTask)
	}
	dh.FinishTask(workerTask.TaskID)
}

func TestTriggerForIssueAndStatusChangeOnlyRunsInProgress(t *testing.T) {
	dh := startResponderTestHub(t, "user-self", "d1:claude")
	dh.BindAgentRuntime("agent-claude", "user-self", "d1:claude", "claude")

	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	spy := &spyIMClient{
		messages: []*im.ChatMessage{
			{
				Id:      "msg-open-1",
				GroupId: "grp-iss-status",
				Seq:     1,
				Sender:  &im.Sender{Kind: "human", Id: "user-self", Name: "Lin"},
				Text:    "【BOT-301】测试任务",
			},
		},
	}
	responder := sse.NewAgentResponder(spy, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	group := dto.ChatGroup{
		ID:          "grp-iss-status",
		WorkspaceID: "ws-1",
		Members:     []dto.Sender{{Kind: "agent", ID: "agent-claude", Name: "Claude", OwnerID: "user-self"}},
	}
	humanMsg := dto.ChatMessage{Seq: 1, Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"}}

	// 1. Non-in_progress statuses must NOT trigger on create or status change.
	for _, st := range []string{"", "backlog", "todo", "in_review", "done", "cancelled"} {
		iss := dto.TeamIssue{ID: "iss-1", Identifier: "BOT-301", Title: "测试任务", Description: "详情", Status: st}
		responder.TriggerForIssue("ws-1", "user-self", "req-st-"+st, group, iss, humanMsg)
		responder.TriggerForIssueStatusChange("ws-1", "user-self", "req-sc-"+st, group, iss, humanMsg)
	}
	if task := waitForClaim(t, dh, "user-self", "d1:claude", 120*time.Millisecond); task != nil {
		t.Fatalf("non-in_progress issue must not dispatch daemon task, got %+v", task)
	}
	if spy.shellCount() != 0 {
		t.Fatalf("expected 0 shells for non-in_progress issues, got %d", spy.shellCount())
	}

	// 2. First transition into in_progress with no prior agent message MUST dispatch once.
	inProgressIssue := dto.TeamIssue{
		ID:          "iss-1",
		Identifier:  "BOT-301",
		Title:       "测试任务",
		Description: "拖到进行中再跑",
		Status:      "in_progress",
	}
	statusMsg := dto.ChatMessage{Seq: 2, Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"}}
	responder.TriggerForIssueStatusChange("ws-1", "user-self", "req-go-1", group, inProgressIssue, statusMsg)
	task := waitForClaim(t, dh, "user-self", "d1:claude", time.Second)
	if task == nil || task.AgentID != "agent-claude" {
		t.Fatalf("expected transition to in_progress to dispatch agent-claude, got %+v", task)
	}

	// 3. While task is active, another trigger must NOT dispatch a duplicate task.
	shellsBeforeDup := spy.shellCount()
	responder.TriggerForIssueStatusChange("ws-1", "user-self", "req-go-active", group, inProgressIssue, statusMsg)
	if dup := waitForClaim(t, dh, "user-self", "d1:claude", 120*time.Millisecond); dup != nil {
		t.Fatalf("active group task must prevent duplicate dispatch, got %+v", dup)
	}
	if spy.shellCount() != shellsBeforeDup {
		t.Fatalf("expected no duplicate shell while active, before=%d after=%d", shellsBeforeDup, spy.shellCount())
	}
	dh.FinishTask(task.TaskID)

	// 4. Once an agent message exists in history, moving back into in_progress must NOT re-run the initial prompt.
	spy.mu.Lock()
	spy.messages = append(spy.messages, &im.ChatMessage{
		Id:      task.MessageID,
		GroupId: "grp-iss-status",
		Seq:     3,
		Sender:  &im.Sender{Kind: "agent", Id: "agent-claude", Name: "Claude"},
		Text:    "已完成首轮执行",
	})
	spy.mu.Unlock()
	shellsBeforeReenter := spy.shellCount()
	responder.TriggerForIssueStatusChange("ws-1", "user-self", "req-go-2", group, inProgressIssue, dto.ChatMessage{
		Seq: 4, Sender: dto.Sender{Kind: "human", ID: "user-self", Name: "Lin"},
	})
	if rerun := waitForClaim(t, dh, "user-self", "d1:claude", 120*time.Millisecond); rerun != nil {
		t.Fatalf("re-entering in_progress after prior agent reply must not auto-rerun, got %+v", rerun)
	}
	if spy.shellCount() != shellsBeforeReenter {
		t.Fatalf("expected no new shell on re-entering in_progress, before=%d after=%d", shellsBeforeReenter, spy.shellCount())
	}

	// 5. Collab mode "only" must NOT auto-dispatch even when entering in_progress with no agent history.
	onlyGroup := dto.ChatGroup{
		ID:          "grp-iss-only",
		WorkspaceID: "ws-1",
		Members:     []dto.Sender{{Kind: "agent", ID: "agent-claude", Name: "Claude", OwnerID: "user-self"}},
		Collab:      &dto.GroupCollabConfig{Mode: "only"},
	}
	spy.mu.Lock()
	spy.messages = nil
	spy.mu.Unlock()
	shellsBeforeOnly := spy.shellCount()
	responder.TriggerForIssueStatusChange("ws-1", "user-self", "req-only-start", onlyGroup, inProgressIssue, statusMsg)
	if onlyTask := waitForClaim(t, dh, "user-self", "d1:claude", 120*time.Millisecond); onlyTask != nil {
		t.Fatalf("collab.mode=only must not auto-dispatch on in_progress, got %+v", onlyTask)
	}
	if spy.shellCount() != shellsBeforeOnly {
		t.Fatalf("expected no shell for collab.mode=only, before=%d after=%d", shellsBeforeOnly, spy.shellCount())
	}
}
