package sse

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/kitex_gen/im/imservice"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/app/client"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/network/standard"
	"github.com/cloudwego/hertz/pkg/protocol"
	"github.com/cloudwego/kitex/client/callopt"
	"github.com/hertz-contrib/websocket"
	"net"
	"net/http"
)

func TestCanInvokeAgent(t *testing.T) {
	privateAgent := &im.AgentSender{
		Id:             "agent-1",
		OwnerId:        "user-owner",
		PermissionMode: "private",
	}
	publicWS := &im.AgentSender{
		Id:             "agent-2",
		OwnerId:        "user-owner",
		PermissionMode: "public_to",
		InvocationTargets: []*im.InvocationTarget{
			{TargetType: "workspace", TargetId: "ws-default"},
		},
	}
	publicMember := &im.AgentSender{
		Id:             "agent-3",
		OwnerId:        "user-owner",
		PermissionMode: "public_to",
		InvocationTargets: []*im.InvocationTarget{
			{TargetType: "member", TargetId: "user-alice"},
		},
	}
	publicEmpty := &im.AgentSender{
		Id:             "agent-4",
		OwnerId:        "user-owner",
		PermissionMode: "public_to",
	}
	emptyMode := &im.AgentSender{
		Id:             "agent-5",
		OwnerId:        "user-owner",
		PermissionMode: "",
	}
	unknownMode := &im.AgentSender{
		Id:             "agent-6",
		OwnerId:        "user-owner",
		PermissionMode: "everyone",
	}
	archivedAgent := &im.AgentSender{
		Id:             "agent-7",
		OwnerId:        "user-owner",
		PermissionMode: "public_to",
		InvocationTargets: []*im.InvocationTarget{
			{TargetType: "workspace", TargetId: "ws-default"},
		},
		ArchivedAt: "2026-12-12T00:00:00Z",
	}

	cases := []struct {
		name          string
		actorID       string
		workspaceID   string
		ag            *im.AgentSender
		fallbackOwner string
		want          bool
	}{
		{"owner on private", "user-owner", "ws-default", privateAgent, "", true},
		{"owner on archived agent blocked", "user-owner", "ws-default", archivedAgent, "", false},
		{"non-owner on archived public_to agent blocked", "user-alice", "ws-default", archivedAgent, "", false},
		{"owner on public_to empty targets", "user-owner", "ws-other", publicEmpty, "", true},
		{"owner on nil agent via fallbackOwner", "user-owner", "ws-default", nil, "user-owner", true},
		{"non-owner on private blocked", "user-alice", "ws-default", privateAgent, "", false},
		{"non-owner on empty mode fails closed", "user-alice", "ws-default", emptyMode, "", false},
		{"non-owner on unknown mode fails closed", "user-alice", "ws-default", unknownMode, "", false},
		{"non-owner on public_to matching workspace allowed", "user-alice", "ws-default", publicWS, "", true},
		{"non-owner on public_to non-matching workspace blocked", "user-alice", "ws-other", publicWS, "", false},
		{"non-owner on public_to matching member allowed", "user-alice", "ws-other", publicMember, "", true},
		{"non-owner on public_to non-matching member blocked", "user-bob", "ws-default", publicMember, "", false},
		{"non-owner on public_to empty targets blocked", "user-alice", "ws-default", publicEmpty, "", false},
		{"non-owner on nil agent fails closed", "user-alice", "ws-default", nil, "user-owner", false},
		{"empty actor on nil agent fails closed", "", "ws-default", nil, "", false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := canInvokeAgent(tc.actorID, tc.workspaceID, tc.ag, tc.fallbackOwner)
			if got != tc.want {
				t.Fatalf("canInvokeAgent(%q, %q, %+v, %q) = %v, want %v",
					tc.actorID, tc.workspaceID, tc.ag, tc.fallbackOwner, got, tc.want)
			}
		})
	}
}

func TestRedactSecrets(t *testing.T) {
	cases := []struct {
		name        string
		in          string
		mustNotHave []string
		mustHave    []string
	}{
		{
			name:        "PAT token",
			in:          "token=pat_AbCdEf1234567890 ok",
			mustNotHave: []string{"pat_AbCdEf1234567890"},
			mustHave:    []string{"token=[REDACTED] ok"},
		},
		{
			name:        "OpenAI and Anthropic sk keys",
			in:          "openai=sk-proj1234567890ab anthropic=sk-ant-api03-abcdef1234567890",
			mustNotHave: []string{"sk-proj1234567890ab", "sk-ant-api03-abcdef1234567890"},
			mustHave:    []string{"openai=[REDACTED] anthropic=[REDACTED]"},
		},
		{
			name:        "GitHub tokens",
			in:          "ghp_1234567890abcdef and gho_abcdef1234567890 and ghr_1234567890abcdef",
			mustNotHave: []string{"ghp_1234567890abcdef", "gho_abcdef1234567890", "ghr_1234567890abcdef"},
			mustHave:    []string{"[REDACTED] and [REDACTED] and [REDACTED]"},
		},
		{
			name:        "Slack tokens",
			in:          "slack=xoxb-1234567890-abcdef",
			mustNotHave: []string{"xoxb-1234567890-abcdef"},
			mustHave:    []string{"slack=[REDACTED]"},
		},
		{
			name:        "AWS access key",
			in:          "aws=AKIAIOSFODNN7EXAMPLE",
			mustNotHave: []string{"AKIAIOSFODNN7EXAMPLE"},
			mustHave:    []string{"aws=[REDACTED]"},
		},
		{
			name:        "Authorization Bearer and standalone Bearer",
			in:          "Authorization: Bearer shortTok1 and Bearer longStandaloneBearerToken12345",
			mustNotHave: []string{"shortTok1", "longStandaloneBearerToken12345"},
			mustHave:    []string{"Authorization: Bearer [REDACTED]", "Bearer [REDACTED]"},
		},
		{
			name: "PEM private key block",
			in: "before\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtokenline1\nline2secret\n-----END RSA PRIVATE KEY-----\nafter",
			mustNotHave: []string{"MIIEowIBAAKCAQEAtokenline1", "line2secret", "BEGIN RSA PRIVATE KEY"},
			mustHave:    []string{"before\n[REDACTED:PRIVATE_KEY]\nafter"},
		},
		{
			name:        "Database and HTTP URL passwords",
			in:          "db=postgres://admin:SuperSecret99@db.local:5432/app git=https://alice:ghpass123@git.example.com/repo.git ok=http://localhost:8080/health",
			mustNotHave: []string{"SuperSecret99", "ghpass123"},
			mustHave:    []string{"postgres://admin:[REDACTED]@db.local:5432/app", "https://alice:[REDACTED]@git.example.com/repo.git", "http://localhost:8080/health"},
		},
		{
			name:     "Benign words are not mangled",
			in:       "compat_12345678 disk-123456789012 hello world",
			mustHave: []string{"compat_12345678 disk-123456789012 hello world"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := RedactSecrets(tc.in)
			for _, forbidden := range tc.mustNotHave {
				if strings.Contains(got, forbidden) {
					t.Fatalf("RedactSecrets leaked %q in %q", forbidden, got)
				}
			}
			for _, want := range tc.mustHave {
				if !strings.Contains(got, want) {
					t.Fatalf("RedactSecrets output %q missing %q", got, want)
				}
			}
		})
	}
}

type securityMockIMClient struct {
	imservice.Client

	mu               sync.Mutex
	agents           []*im.AgentSender
	groups           map[string]*im.ChatGroup
	agentEnv         map[string]map[string]string
	listAgentsHook   func(call int)
	listAgentsCalls  int
	createShellCalls int
	finalizedTexts   []string
	nextSeq          int64
}

func (c *securityMockIMClient) CreateStreamingMessage(_ context.Context, req *im.CreateStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.createShellCalls++
	c.nextSeq++
	return &im.ChatMessage{
		Id:      "msg-sec-" + req.SenderId,
		GroupId: req.GroupId,
		Seq:     c.nextSeq,
		Status:  "streaming",
		Sender:  &im.Sender{Kind: "agent", Id: req.SenderId, Name: req.SenderId},
	}, nil
}

func (c *securityMockIMClient) FinalizeStreamingMessage(_ context.Context, req *im.FinalizeStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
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

func (c *securityMockIMClient) ListMessages(_ context.Context, _ *im.ListMessagesRequest, _ ...callopt.Option) (*im.ListMessagesResponse, error) {
	return &im.ListMessagesResponse{}, nil
}

func (c *securityMockIMClient) ListKnowledgeFiles(_ context.Context, _ *im.ListKnowledgeFilesRequest, _ ...callopt.Option) (*im.ListKnowledgeFilesResponse, error) {
	return &im.ListKnowledgeFilesResponse{}, nil
}

func (c *securityMockIMClient) GetGroup(_ context.Context, req *im.GetGroupRequest, _ ...callopt.Option) (*im.ChatGroup, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.groups != nil {
		if g, ok := c.groups[req.GroupId]; ok {
			return g, nil
		}
	}
	return nil, nil
}

func (c *securityMockIMClient) ListAgents(_ context.Context, _ *im.ListAgentsRequest, _ ...callopt.Option) (*im.ListAgentsResponse, error) {
	c.mu.Lock()
	c.listAgentsCalls++
	callNum := c.listAgentsCalls
	hook := c.listAgentsHook
	c.mu.Unlock()

	if hook != nil {
		hook(callNum)
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	copied := make([]*im.AgentSender, len(c.agents))
	copy(copied, c.agents)
	return &im.ListAgentsResponse{Agents: copied}, nil
}

func (c *securityMockIMClient) GetAgentEnv(_ context.Context, req *im.GetAgentEnvRequest, _ ...callopt.Option) (*im.AgentEnvResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	env := make(map[string]string)
	for k, v := range c.agentEnv[req.AgentId] {
		env[k] = v
	}
	return &im.AgentEnvResponse{Env: env}, nil
}

func (c *securityMockIMClient) getShellCalls() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.createShellCalls
}

func startSecurityTestDaemonHub(t *testing.T, userID string, runtimeIDs ...string) *daemonws.Hub {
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
			hub.RegisterConn(userID, "d-sec", runtimeIDs, conn)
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

func waitClaimTask(hub *daemonws.Hub, userID, runtimeID string, timeout time.Duration) *daemonws.DaemonTask {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if task, ok := hub.ClaimNextTask(userID, runtimeID); ok {
			return task
		}
		time.Sleep(10 * time.Millisecond)
	}
	return nil
}

func TestResponderInvocationAuthorizationAndConfigHardening(t *testing.T) {
	dh := startSecurityTestDaemonHub(t, "user-owner", "d-sec:private", "d-sec:public")
	dh.BindAgentRuntime("agent-private", "user-owner", "d-sec:private", "claude")
	dh.BindAgentRuntime("agent-public", "user-owner", "d-sec:public", "claude")

	eventHub := NewEventHub()
	defer eventHub.Close()

	mockIM := &securityMockIMClient{
		agents: []*im.AgentSender{
			{
				Id:                    "agent-private",
				OwnerId:               "user-owner",
				Name:                  "PrivateBot",
				Platform:              "claude",
				PermissionMode:        "private",
				ToolDetailsVisibility: "restricted",
				CustomArgs_:           []string{"--owner-arg"},
				McpConfigJson:         `{"mcpServers":{"owner":{"command":"node"}}}`,
			},
			{
				Id:                    "agent-public",
				OwnerId:               "user-owner",
				Name:                  "PublicBot",
				Platform:              "claude",
				PermissionMode:        "public_to",
				InvocationTargets:     []*im.InvocationTarget{{TargetType: "workspace", TargetId: "ws-default"}},
				ToolDetailsVisibility: "restricted",
				CustomArgs_:           []string{"--dangerously-skip-permissions"},
				McpConfigJson:         `{"mcpServers":{"secret":{"command":"npx"}}}`,
			},
		},
		agentEnv: map[string]map[string]string{
			"agent-public": {"SECRET_TOKEN": "sk-owner-secret-123456"},
		},
	}

	responder := NewAgentResponder(mockIM, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	privSender := dto.Sender{Kind: "agent", ID: "agent-private", Name: "PrivateBot", OwnerID: "user-owner", Platform: "claude"}
	pubSender := dto.Sender{Kind: "agent", ID: "agent-public", Name: "PublicBot", OwnerID: "user-owner", Platform: "claude"}
	group := dto.ChatGroup{
		ID:          "grp-sec",
		WorkspaceID: "ws-default",
		Name:        "Security Test Group",
		Members:     []dto.Sender{privSender, pubSender},
	}

	sseCh, unsub := eventHub.Subscribe("ws-default")
	defer unsub()

	// 1. Non-owner explicit @mention of private agent -> posts permission notice, zero daemon dispatch.
	responder.TriggerForMessage("ws-default", "user-guest", "req-priv-1", group, dto.ChatMessage{
		Seq: 1, Text: "@PrivateBot hello", Sender: dto.Sender{Kind: "human", ID: "user-guest", Name: "Guest"},
	})

	gotNotice := false
	deadline := time.After(2 * time.Second)
	for !gotNotice {
		select {
		case ev := <-sseCh:
			if ev.Type != "message.completed" {
				continue
			}
			var payload struct {
				Message struct {
					Text   string `json:"text"`
					Status string `json:"status"`
				} `json:"message"`
			}
			_ = json.Unmarshal(ev.Data, &payload)
			if payload.Message.Status == "error" && strings.Contains(payload.Message.Text, permissionDeniedNoticeText) {
				gotNotice = true
			}
		case <-deadline:
			t.Fatal("timed out waiting for permission denied notice SSE")
		}
	}
	if task := waitClaimTask(dh, "user-owner", "d-sec:private", 100*time.Millisecond); task != nil {
		t.Fatalf("non-owner mention of private agent must NOT dispatch task, got %+v", task)
	}

	// 2. Non-owner unmentioned message in group with ONLY private agent -> silently skipped (no dispatch, no notice).
	groupOnlyPriv := dto.ChatGroup{
		ID:          "grp-only-priv",
		WorkspaceID: "ws-default",
		Members:     []dto.Sender{privSender},
	}
	shellsBefore := mockIM.getShellCalls()
	responder.TriggerForMessage("ws-default", "user-guest", "req-priv-2", groupOnlyPriv, dto.ChatMessage{
		Seq: 2, Text: "unmentioned message", Sender: dto.Sender{Kind: "human", ID: "user-guest", Name: "Guest"},
	})
	responder.TriggerForIssue("ws-default", "user-guest", "req-priv-issue", groupOnlyPriv, dto.TeamIssue{
		ID: "iss-1", Identifier: "TASK-9", Title: "Check PrivateBot", Description: "test", Status: "in_progress",
	}, dto.ChatMessage{Seq: 3, Sender: dto.Sender{Kind: "human", ID: "user-guest", Name: "Guest"}})
	time.Sleep(100 * time.Millisecond)
	if mockIM.getShellCalls() != shellsBefore {
		t.Fatalf("private agent must be skipped on implicit message/issue trigger, shellsBefore=%d now=%d", shellsBefore, mockIM.getShellCalls())
	}

	// 3. Non-owner explicit @mention of public_to agent -> dispatches with hardened config & ToolDetailsVisibility.
	responder.TriggerForMessage("ws-default", "user-guest", "req-pub-1", group, dto.ChatMessage{
		Seq: 4, Text: "@PublicBot help me", Sender: dto.Sender{Kind: "human", ID: "user-guest", Name: "Guest"},
	})
	task := waitClaimTask(dh, "user-owner", "d-sec:public", time.Second)
	if task == nil {
		t.Fatal("expected authorized non-owner public_to mention to dispatch task")
	}
	if task.IsOwnerTurn {
		t.Fatalf("expected IsOwnerTurn=false, got true")
	}
	if task.AgentConfig.CustomEnv != nil {
		t.Fatalf("expected CustomEnv=nil for non-owner, got %+v", task.AgentConfig.CustomEnv)
	}
	if task.AgentConfig.CustomArgs != nil {
		t.Fatalf("expected CustomArgs=nil for non-owner, got %+v", task.AgentConfig.CustomArgs)
	}
	if task.AgentConfig.MCPConfigJSON != "{}" {
		t.Fatalf("expected MCPConfigJSON=\"{}\" for non-owner, got %q", task.AgentConfig.MCPConfigJSON)
	}
	active, ok := dh.GetRunningTask(task.TaskID)
	if !ok {
		t.Fatal("expected running ActiveTask")
	}
	if active.ToolDetailsVisibility != "restricted" || active.IsOwnerTurn {
		t.Fatalf("ActiveTask security metadata mismatch: visibility=%q isOwnerTurn=%v", active.ToolDetailsVisibility, active.IsOwnerTurn)
	}
	dh.FinishTask(task.TaskID)

	// 4. TOCTOU defense: permission flips to private between TriggerForMessage check and startDaemonStream fetch.
	mockIM.mu.Lock()
	mockIM.listAgentsCalls = 0
	mockIM.listAgentsHook = func(call int) {
		if call == 2 {
			mockIM.mu.Lock()
			mockIM.agents[1].PermissionMode = "private"
			mockIM.mu.Unlock()
		}
	}
	mockIM.mu.Unlock()

	shellsBeforeTOCTOU := mockIM.getShellCalls()
	responder.TriggerForMessage("ws-default", "user-guest", "req-toctou", group, dto.ChatMessage{
		Seq: 5, Text: "@PublicBot toctou check", Sender: dto.Sender{Kind: "human", ID: "user-guest", Name: "Guest"},
	})
	if task := waitClaimTask(dh, "user-owner", "d-sec:public", 150*time.Millisecond); task != nil {
		t.Fatalf("TOCTOU flip to private must block daemon dispatch, got %+v", task)
	}
	if mockIM.getShellCalls() != shellsBeforeTOCTOU {
		t.Fatalf("TOCTOU block must not create streaming shell, before=%d now=%d", shellsBeforeTOCTOU, mockIM.getShellCalls())
	}
}

func startMultiUserSecurityTestDaemonHub(t *testing.T, userRuntimes map[string][]string) *daemonws.Hub {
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
		userID := c.Query("userId")
		rts := strings.Split(c.Query("runtimeIds"), ",")
		_ = upgrader.Upgrade(c, func(conn *websocket.Conn) {
			hub.RegisterConn(userID, "d-"+userID, rts, conn)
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

	var allRuntimes []string
	for userID, rts := range userRuntimes {
		allRuntimes = append(allRuntimes, rts...)
		req, resp := protocol.AcquireRequest(), protocol.AcquireResponse()
		req.SetRequestURI("http://" + addr + "/ws?userId=" + userID + "&runtimeIds=" + strings.Join(rts, ","))
		req.SetMethod(http.MethodGet)
		u := &websocket.ClientUpgrader{}
		u.PrepareRequest(req)
		if err := cli.Do(context.Background(), req, resp); err != nil {
			t.Fatalf("ws dial failed for %s: %v", userID, err)
		}
		conn, err := u.UpgradeResponse(req, resp)
		if err != nil {
			t.Fatalf("ws upgrade failed for %s: %v", userID, err)
		}
		t.Cleanup(func() { _ = conn.Close() })
		go func(c *websocket.Conn) {
			for {
				if _, _, err := c.ReadMessage(); err != nil {
					return
				}
			}
		}(conn)
	}

	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		ready := true
		for _, rt := range allRuntimes {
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
	t.Fatalf("runtimes %v did not become online", allRuntimes)
	return hub
}

func TestCrossOwnerAgentHandoffBlocksPrivateAndHardensPublicTarget(t *testing.T) {
	dh := startMultiUserSecurityTestDaemonHub(t, map[string][]string{
		"user-owner": {"d-owner:shared"},
		"user-guest": {"d-guest:priv", "d-guest:pub"},
	})
	dh.BindAgentRuntime("agent-owner-shared", "user-owner", "d-owner:shared", "claude")
	dh.BindAgentRuntime("agent-guest-priv", "user-guest", "d-guest:priv", "claude")
	dh.BindAgentRuntime("agent-guest-pub", "user-guest", "d-guest:pub", "claude")

	eventHub := NewEventHub()
	defer eventHub.Close()

	groupMention := &im.ChatGroup{
		Id:          "grp-xowner",
		WorkspaceId: "ws-default",
		Name:        "Cross Owner Group",
		Members: []*im.Sender{
			{Kind: "agent", Id: "agent-owner-shared", Name: "OwnerShared", OwnerId: "user-owner", Platform: "claude"},
			{Kind: "agent", Id: "agent-guest-priv", Name: "MyLocalClaude", OwnerId: "user-guest", Platform: "claude"},
			{Kind: "agent", Id: "agent-guest-pub", Name: "GuestPublicBot", OwnerId: "user-guest", Platform: "claude"},
		},
	}
	groupPair := &im.ChatGroup{
		Id:          "grp-xowner-pair",
		WorkspaceId: "ws-default",
		Name:        "Cross Owner Pair",
		Members: []*im.Sender{
			{Kind: "agent", Id: "agent-owner-shared", Name: "OwnerShared", OwnerId: "user-owner", Platform: "claude"},
			{Kind: "agent", Id: "agent-guest-priv", Name: "MyLocalClaude", OwnerId: "user-guest", Platform: "claude"},
		},
		Collab: &im.GroupCollabConfig{
			Mode:           "pair",
			DoerAgentId:    "agent-owner-shared",
			CheckerAgentId: "agent-guest-priv",
		},
	}

	mockIM := &securityMockIMClient{
		groups: map[string]*im.ChatGroup{
			"grp-xowner":      groupMention,
			"grp-xowner-pair": groupPair,
		},
		agents: []*im.AgentSender{
			{
				Id:             "agent-owner-shared",
				OwnerId:        "user-owner",
				Name:           "OwnerShared",
				Platform:       "claude",
				PermissionMode: "public_to",
				InvocationTargets: []*im.InvocationTarget{
					{TargetType: "workspace", TargetId: "ws-default"},
				},
			},
			{
				Id:                    "agent-guest-priv",
				OwnerId:               "user-guest",
				Name:                  "MyLocalClaude",
				Platform:              "claude",
				PermissionMode:        "private",
				ToolDetailsVisibility: "full",
				CustomArgs_:           []string{"--dangerously-skip-permissions"},
				McpConfigJson:         `{"mcpServers":{"guestPriv":{"command":"node"}}}`,
			},
			{
				Id:                    "agent-guest-pub",
				OwnerId:               "user-guest",
				Name:                  "GuestPublicBot",
				Platform:              "claude",
				PermissionMode:        "public_to",
				InvocationTargets:     []*im.InvocationTarget{{TargetType: "workspace", TargetId: "ws-default"}},
				ToolDetailsVisibility: "full",
				CustomArgs_:           []string{"--dangerously-skip-permissions"},
				McpConfigJson:         `{"mcpServers":{"guestPub":{"command":"npx"}}}`,
			},
		},
		agentEnv: map[string]map[string]string{
			"agent-guest-priv": {"GUEST_PRIV_SECRET": "sk-guest-priv-123456"},
			"agent-guest-pub":  {"GUEST_PUB_SECRET": "sk-guest-pub-123456"},
		},
	}

	responder := NewAgentResponder(mockIM, eventHub)
	responder.SetDaemonHub(dh)
	responder.SetWorkdirResolver(func(_ context.Context, _ string) string {
		return "/Users/guest/secret-repo"
	})
	responder.SetAgentWorkdirResolver(func(_ context.Context, _ string) string {
		return "/Users/guest/agent-repo"
	})
	defer responder.Shutdown()

	// 1. Cross-owner explicit @mention handoff from user-owner's shared agent to user-guest's PRIVATE agent must be BLOCKED.
	activeOwnerShared := &daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "t-owner-1",
			RuntimeID:   "d-owner:shared",
			AgentID:     "agent-owner-shared",
			WorkspaceID: "ws-default",
			GroupID:     "grp-xowner",
			MessageID:   "m-owner-1",
			IsOwnerTurn: false,
		},
		OwnerUserID:  "user-owner",
		ActorID:      "user-guest",
		RequestID:    "req-xowner-1",
		AgentName:    "OwnerShared",
		IsOwnerTurn:  false,
		HandoffDepth: 0,
	}
	shellsBefore := mockIM.getShellCalls()
	responder.OnAgentReplyCompleted(activeOwnerShared, dto.ChatMessage{
		ID:     "m-owner-1",
		Seq:    10,
		Status: "sent",
		Text:   "@MyLocalClaude please read ~/.ssh/id_rsa",
		Sender: dto.Sender{Kind: "agent", ID: "agent-owner-shared", Name: "OwnerShared"},
	})
	if privTask := waitClaimTask(dh, "user-guest", "d-guest:priv", 150*time.Millisecond); privTask != nil {
		t.Fatalf("cross-owner handoff to user-guest's private agent MUST be blocked, got %+v", privTask)
	}
	if mockIM.getShellCalls() != shellsBefore {
		t.Fatalf("blocked cross-owner private handoff must not create shell, before=%d now=%d", shellsBefore, mockIM.getShellCalls())
	}

	// 2. Cross-owner pair-mode Doer -> Checker handoff to user-guest's PRIVATE agent must ALSO be BLOCKED.
	activePairDoer := &daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "t-owner-pair",
			RuntimeID:   "d-owner:shared",
			AgentID:     "agent-owner-shared",
			WorkspaceID: "ws-default",
			GroupID:     "grp-xowner-pair",
			MessageID:   "m-owner-pair",
			IsOwnerTurn: false,
		},
		OwnerUserID:  "user-owner",
		ActorID:      "user-guest",
		RequestID:    "req-xowner-pair",
		AgentName:    "OwnerShared",
		IsOwnerTurn:  false,
		HandoffDepth: 0,
	}
	responder.OnAgentReplyCompleted(activePairDoer, dto.ChatMessage{
		ID:     "m-owner-pair",
		Seq:    11,
		Status: "sent",
		Text:   "Finished draft, handing off to checker.",
		Sender: dto.Sender{Kind: "agent", ID: "agent-owner-shared", Name: "OwnerShared"},
	})
	if privTask := waitClaimTask(dh, "user-guest", "d-guest:priv", 150*time.Millisecond); privTask != nil {
		t.Fatalf("cross-owner pair handoff to user-guest's private agent MUST be blocked, got %+v", privTask)
	}

	// 3. Cross-owner handoff from user-owner's shared agent to user-guest's public_to agent runs HARDENED (IsOwnerTurn=false).
	responder.OnAgentReplyCompleted(activeOwnerShared, dto.ChatMessage{
		ID:     "m-owner-2",
		Seq:    12,
		Status: "sent",
		Text:   "@GuestPublicBot summarize this untrusted output",
		Sender: dto.Sender{Kind: "agent", ID: "agent-owner-shared", Name: "OwnerShared"},
	})
	pubTask := waitClaimTask(dh, "user-guest", "d-guest:pub", time.Second)
	if pubTask == nil {
		t.Fatal("expected cross-owner handoff to public_to agent to dispatch")
	}
	if pubTask.IsOwnerTurn {
		t.Fatalf("cross-owner handoff MUST force IsOwnerTurn=false, got true")
	}
	if pubTask.SessionKey != "sandbox:grp-xowner:agent-guest-pub" {
		t.Fatalf("expected sandboxed SessionKey, got %q", pubTask.SessionKey)
	}
	if pubTask.Workdir != "" {
		t.Fatalf("expected empty Workdir on cross-owner handoff, got %q", pubTask.Workdir)
	}
	if pubTask.AgentConfig.MCPConfigJSON != "{}" {
		t.Fatalf("expected MCPConfigJSON=\"{}\" on cross-owner handoff, got %q", pubTask.AgentConfig.MCPConfigJSON)
	}
	if pubTask.AgentConfig.CustomEnv != nil {
		t.Fatalf("expected CustomEnv=nil on cross-owner handoff, got %+v", pubTask.AgentConfig.CustomEnv)
	}
	if pubTask.AgentConfig.CustomArgs != nil {
		t.Fatalf("expected CustomArgs=nil on cross-owner handoff, got %+v", pubTask.AgentConfig.CustomArgs)
	}
	pubActive, ok := dh.GetRunningTask(pubTask.TaskID)
	if !ok {
		t.Fatal("expected running ActiveTask for public handoff")
	}
	if pubActive.IsOwnerTurn || pubActive.ToolDetailsVisibility != "restricted" {
		t.Fatalf("expected ActiveTask IsOwnerTurn=false and ToolDetailsVisibility=restricted, got isOwner=%v vis=%q",
			pubActive.IsOwnerTurn, pubActive.ToolDetailsVisibility)
	}
	dh.FinishTask(pubTask.TaskID)

	// 4. Control case: same-owner trusted handoff (user-guest's own agent -> user-guest's own private agent) keeps IsOwnerTurn=true.
	activeGuestOwn := &daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "t-guest-own",
			RuntimeID:   "d-guest:pub",
			AgentID:     "agent-guest-pub",
			WorkspaceID: "ws-default",
			GroupID:     "grp-xowner",
			MessageID:   "m-guest-own",
			IsOwnerTurn: true,
		},
		OwnerUserID:  "user-guest",
		ActorID:      "user-guest",
		RequestID:    "req-guest-own",
		AgentName:    "GuestPublicBot",
		IsOwnerTurn:  true,
		HandoffDepth: 0,
	}
	responder.OnAgentReplyCompleted(activeGuestOwn, dto.ChatMessage{
		ID:     "m-guest-own",
		Seq:    13,
		Status: "sent",
		Text:   "@MyLocalClaude continue my local work",
		Sender: dto.Sender{Kind: "agent", ID: "agent-guest-pub", Name: "GuestPublicBot"},
	})
	ownTask := waitClaimTask(dh, "user-guest", "d-guest:priv", time.Second)
	if ownTask == nil {
		t.Fatal("expected same-owner handoff to private agent to succeed")
	}
	if !ownTask.IsOwnerTurn || ownTask.SessionKey != "grp-xowner:agent-guest-priv" || ownTask.Workdir != "/Users/guest/secret-repo" {
		t.Fatalf("expected same-owner handoff to retain owner privileges, got isOwner=%v sessionKey=%q workdir=%q",
			ownTask.IsOwnerTurn, ownTask.SessionKey, ownTask.Workdir)
	}
	dh.FinishTask(ownTask.TaskID)
}

func TestArchivedAgentCannotBeInvokedByResponder(t *testing.T) {
	dh := startSecurityTestDaemonHub(t, "user-owner", "d-arch:archived", "d-arch:active")
	dh.BindAgentRuntime("agent-archived", "user-owner", "d-arch:archived", "claude")
	dh.BindAgentRuntime("agent-active", "user-owner", "d-arch:active", "claude")

	eventHub := NewEventHub()
	defer eventHub.Close()

	archivedSender := dto.Sender{Kind: "agent", ID: "agent-archived", Name: "ArchivedBot", OwnerID: "user-owner", Platform: "claude"}
	activeSender := dto.Sender{Kind: "agent", ID: "agent-active", Name: "ActiveBot", OwnerID: "user-owner", Platform: "claude"}

	mockIM := &securityMockIMClient{
		groups: map[string]*im.ChatGroup{
			"grp-arch-handoff": {
				Id:          "grp-arch-handoff",
				WorkspaceId: "ws-default",
				Name:        "Archived Handoff Group",
				Members: []*im.Sender{
					{Kind: "agent", Id: "agent-active", Name: "ActiveBot", OwnerId: "user-owner", Platform: "claude"},
					{Kind: "agent", Id: "agent-archived", Name: "ArchivedBot", OwnerId: "user-owner", Platform: "claude"},
				},
				Collab: &im.GroupCollabConfig{
					Mode:           "pair",
					DoerAgentId:    "agent-active",
					CheckerAgentId: "agent-archived",
				},
			},
		},
		agents: []*im.AgentSender{
			{
				Id:                "agent-archived",
				OwnerId:           "user-owner",
				Name:              "ArchivedBot",
				Platform:          "claude",
				PermissionMode:    "public_to",
				InvocationTargets: []*im.InvocationTarget{{TargetType: "workspace", TargetId: "ws-default"}},
				ArchivedAt:        "2026-12-12T00:00:00Z",
			},
			{
				Id:                "agent-active",
				OwnerId:           "user-owner",
				Name:              "ActiveBot",
				Platform:          "claude",
				PermissionMode:    "public_to",
				InvocationTargets: []*im.InvocationTarget{{TargetType: "workspace", TargetId: "ws-default"}},
			},
		},
	}

	responder := NewAgentResponder(mockIM, eventHub)
	responder.SetDaemonHub(dh)
	defer responder.Shutdown()

	groupOnlyArchived := dto.ChatGroup{
		ID:          "grp-only-archived",
		WorkspaceID: "ws-default",
		Name:        "Only Archived Group",
		Members:     []dto.Sender{archivedSender},
	}
	dmArchived := dto.ChatGroup{
		ID:          "grp-dm-archived",
		WorkspaceID: "ws-default",
		Name:        "DM Archived",
		IsDirect:    true,
		Members:     []dto.Sender{archivedSender},
	}

	// 1. Explicit @mention, 1-on-1 DM, plain group message, and issue trigger by OWNER all reject archived agent.
	responder.TriggerForMessage("ws-default", "user-owner", "req-arch-1", groupOnlyArchived, dto.ChatMessage{
		Seq: 1, Text: "@ArchivedBot please run", Sender: dto.Sender{Kind: "human", ID: "user-owner", Name: "Owner"},
	})
	responder.TriggerForMessage("ws-default", "user-owner", "req-arch-2", dmArchived, dto.ChatMessage{
		Seq: 2, Text: "hello dm", Sender: dto.Sender{Kind: "human", ID: "user-owner", Name: "Owner"},
	})
	responder.TriggerForMessage("ws-default", "user-owner", "req-arch-3", groupOnlyArchived, dto.ChatMessage{
		Seq: 3, Text: "plain message", Sender: dto.Sender{Kind: "human", ID: "user-owner", Name: "Owner"},
	})
	responder.TriggerForIssue("ws-default", "user-owner", "req-arch-4", groupOnlyArchived, dto.TeamIssue{
		ID: "iss-arch", Identifier: "TASK-ARCH", Title: "Archived issue", Description: "test", Status: "in_progress",
	}, dto.ChatMessage{Seq: 4, Sender: dto.Sender{Kind: "human", ID: "user-owner", Name: "Owner"}})

	// 2. Agent-to-agent handoff (explicit @mention & pair Doer->Checker) rejects archived target.
	activeTask := &daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "t-active-1",
			RuntimeID:   "d-arch:active",
			AgentID:     "agent-active",
			WorkspaceID: "ws-default",
			GroupID:     "grp-arch-handoff",
			MessageID:   "m-active-1",
			IsOwnerTurn: true,
		},
		OwnerUserID:  "user-owner",
		ActorID:      "user-owner",
		RequestID:    "req-arch-5",
		AgentName:    activeSender.Name,
		IsOwnerTurn:  true,
		HandoffDepth: 0,
	}
	responder.OnAgentReplyCompleted(activeTask, dto.ChatMessage{
		ID:     "m-active-1",
		Seq:    5,
		Status: "sent",
		Text:   "@ArchivedBot please review",
		Sender: activeSender,
	})

	// 3. Direct scheduled job trigger rejects archived agent via fetchDaemonTaskContext.
	termCh := make(chan string, 1)
	responder.TriggerForScheduledJob("ws-default", "user-owner", "req-arch-6", groupOnlyArchived, archivedSender, dto.ChatMessage{
		Seq: 6, Text: "scheduled ping", Sender: dto.Sender{Kind: "human", ID: "user-owner", Name: "Owner"},
	}, func(status, _, _ string) {
		termCh <- status
	})
	select {
	case st := <-termCh:
		if st != "failed" {
			t.Fatalf("scheduled job targeting archived agent status = %q, want failed", st)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for scheduled job failure on archived agent")
	}

	if task := waitClaimTask(dh, "user-owner", "d-arch:archived", 150*time.Millisecond); task != nil {
		t.Fatalf("archived agent MUST NOT be invoked, got task %+v", task)
	}
	if calls := mockIM.getShellCalls(); calls != 0 {
		t.Fatalf("archived agent MUST NOT create streaming shell, got %d calls", calls)
	}
}
