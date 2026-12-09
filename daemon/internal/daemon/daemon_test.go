package daemon

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"chatbot/daemon/pkg/agent"
	"chatbot/daemon/pkg/protocol"
	"github.com/gorilla/websocket"
)

type fakeBackend struct {
	run func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error)
}

func (f *fakeBackend) Execute(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
	return f.run(ctx, prompt, opts)
}

type mockGateway struct {
	t        *testing.T
	server   *httptest.Server
	upgrader websocket.Upgrader

	mu               sync.Mutex
	wsWriteMu        sync.Mutex
	wsConn           *websocket.Conn
	wsConnected      chan struct{}
	heartbeatCh      chan protocol.HeartbeatPayload
	registerReqs     []protocol.RegisterRequest
	syncedSkills     map[string][]protocol.SkillEntry
	pendingTasks     []protocol.DaemonTask
	startedTaskIDs   []string
	eventsByTask     map[string][]protocol.TaskEvent
	completedByTask  map[string]protocol.TaskCompleteRequest
	failedByTask     map[string]protocol.TaskFailRequest
	completeSignalCh chan string
	failSignalCh     chan string
	wsClaimCount     int
	httpClaimCount   int
}

func newMockGateway(t *testing.T) *mockGateway {
	t.Helper()
	m := &mockGateway{
		t:                t,
		upgrader:         websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }},
		wsConnected:      make(chan struct{}, 4),
		heartbeatCh:      make(chan protocol.HeartbeatPayload, 16),
		syncedSkills:     make(map[string][]protocol.SkillEntry),
		eventsByTask:     make(map[string][]protocol.TaskEvent),
		completedByTask:  make(map[string]protocol.TaskCompleteRequest),
		failedByTask:     make(map[string]protocol.TaskFailRequest),
		completeSignalCh: make(chan string, 16),
		failSignalCh:     make(chan string, 16),
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/auth/me", m.handleAuthMe)
	mux.HandleFunc("/api/v1/daemon/register", m.handleRegister)
	mux.HandleFunc("/api/v1/daemon/ws", m.handleWS)
	mux.HandleFunc("/api/v1/daemon/tasks/claim", m.handleHTTPClaim)
	mux.HandleFunc("/api/v1/daemon/tasks/", m.handleTaskAction)
	mux.HandleFunc("/api/v1/daemon/agents/", m.handleAgentSkills)

	m.server = httptest.NewServer(mux)
	t.Cleanup(m.server.Close)
	return m
}

func writeEnvelope(w http.ResponseWriter, data any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(protocol.APIEnvelope[any]{
		Code: 200,
		Msg:  "OK",
		Data: data,
	})
}

func (m *mockGateway) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer pat_test_token" {
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(protocol.APIEnvelope[any]{Code: 401, Reason: "UNAUTHORIZED", Msg: "invalid token"})
		return
	}
	writeEnvelope(w, protocol.AuthMeResponse{
		Account: protocol.AuthAccount{
			UserID:   "u-1",
			Username: "alice",
			Email:    "alice@example.com",
		},
	})
}

func (m *mockGateway) handleRegister(w http.ResponseWriter, r *http.Request) {
	var req protocol.RegisterRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	m.mu.Lock()
	m.registerReqs = append(m.registerReqs, req)
	m.mu.Unlock()

	runtimes := make([]protocol.RegisteredRuntime, 0, len(req.Agents))
	for _, a := range req.Agents {
		runtimes = append(runtimes, protocol.RegisteredRuntime{
			RuntimeID: "rt-" + a.Platform,
			AgentID:   "agent-" + a.Platform,
			Platform:  a.Platform,
			Name:      a.Name,
		})
	}
	writeEnvelope(w, protocol.RegisterResponse{
		DaemonID: req.DaemonID,
		Runtimes: runtimes,
	})
}

func (m *mockGateway) handleAgentSkills(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/api/v1/daemon/agents/")
	agentID, _, _ := strings.Cut(trimmed, "/")
	var req protocol.SyncAgentSkillsRequest
	_ = json.NewDecoder(r.Body).Decode(&req)
	m.mu.Lock()
	m.syncedSkills[agentID] = req.Skills
	m.mu.Unlock()
	writeEnvelope(w, map[string]any{"ok": true})
}

func (m *mockGateway) popTaskForRuntime(runtimeID string) *protocol.DaemonTask {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, task := range m.pendingTasks {
		if runtimeID == "" || task.RuntimeID == "" || task.RuntimeID == runtimeID {
			out := task
			m.pendingTasks = append(m.pendingTasks[:i], m.pendingTasks[i+1:]...)
			return &out
		}
	}
	return nil
}

func (m *mockGateway) handleHTTPClaim(w http.ResponseWriter, r *http.Request) {
	var req protocol.ClaimTaskRequest
	_ = json.NewDecoder(r.Body).Decode(&req)
	m.mu.Lock()
	m.httpClaimCount++
	m.mu.Unlock()
	task := m.popTaskForRuntime(req.RuntimeID)
	writeEnvelope(w, protocol.ClaimTaskResponse{Task: task})
}

func (m *mockGateway) handleTaskAction(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/api/v1/daemon/tasks/")
	taskID, action, _ := strings.Cut(trimmed, "/")

	switch action {
	case "start":
		m.mu.Lock()
		m.startedTaskIDs = append(m.startedTaskIDs, taskID)
		m.mu.Unlock()
	case "events":
		var req protocol.TaskEventsRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		m.mu.Lock()
		m.eventsByTask[taskID] = append(m.eventsByTask[taskID], req.Events...)
		m.mu.Unlock()
	case "complete":
		var req protocol.TaskCompleteRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		m.mu.Lock()
		m.completedByTask[taskID] = req
		m.mu.Unlock()
		m.completeSignalCh <- taskID
	case "fail":
		var req protocol.TaskFailRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		m.mu.Lock()
		m.failedByTask[taskID] = req
		m.mu.Unlock()
		m.failSignalCh <- taskID
	}
	writeEnvelope(w, map[string]any{"ok": true})
}

func (m *mockGateway) handleWS(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer pat_test_token" {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	conn, err := m.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	sendJSON := func(v any) error {
		m.wsWriteMu.Lock()
		defer m.wsWriteMu.Unlock()
		return conn.WriteJSON(v)
	}

	m.mu.Lock()
	m.wsConn = conn
	m.mu.Unlock()
	select {
	case m.wsConnected <- struct{}{}:
	default:
	}

	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		var msg protocol.WSMessage
		if json.Unmarshal(data, &msg) != nil {
			continue
		}
		switch msg.Type {
		case protocol.EventDaemonHeartbeat:
			var hb protocol.HeartbeatPayload
			_ = json.Unmarshal(msg.Payload, &hb)
			select {
			case m.heartbeatCh <- hb:
			default:
			}
			_ = sendJSON(protocol.WSMessage{
				Type: protocol.EventDaemonHeartbeatAck,
				Payload: marshalRaw(protocol.HeartbeatAckPayload{
					DaemonID:   hb.DaemonID,
					Status:     "online",
					RuntimeIDs: hb.RuntimeIDs,
				}),
			})
		case protocol.EventDaemonRPCRequest:
			var rpcReq protocol.RPCRequestPayload
			_ = json.Unmarshal(msg.Payload, &rpcReq)
			if rpcReq.Method == "tasks.claim" {
				var claimReq protocol.ClaimTaskRequest
				_ = json.Unmarshal(rpcReq.Body, &claimReq)
				m.mu.Lock()
				m.wsClaimCount++
				m.mu.Unlock()
				task := m.popTaskForRuntime(claimReq.RuntimeID)
				_ = sendJSON(protocol.WSMessage{
					Type: protocol.EventDaemonRPCResponse,
					Payload: marshalRaw(protocol.RPCResponsePayload{
						RequestID: rpcReq.RequestID,
						Status:    200,
						Body:      marshalRaw(protocol.ClaimTaskResponse{Task: task}),
					}),
				})
			}
		}
	}
}

func (m *mockGateway) pushWSEvent(eventType string, payload any) {
	m.mu.Lock()
	conn := m.wsConn
	m.mu.Unlock()
	if conn == nil {
		m.t.Fatal("ws not connected")
	}
	m.wsWriteMu.Lock()
	defer m.wsWriteMu.Unlock()
	_ = conn.WriteJSON(protocol.WSMessage{
		Type:    eventType,
		Payload: marshalRaw(payload),
	})
}

func TestClientGetAuthMe(t *testing.T) {
	gw := newMockGateway(t)
	client := NewClient(gw.server.URL, "pat_test_token")
	me, err := client.GetAuthMe(context.Background())
	if err != nil {
		t.Fatalf("GetAuthMe: %v", err)
	}
	if me.Account.Username != "alice" || me.Account.Email != "alice@example.com" {
		t.Fatalf("unexpected account: %+v", me.Account)
	}

	badClient := NewClient(gw.server.URL, "pat_wrong")
	if _, err := badClient.GetAuthMe(context.Background()); err == nil {
		t.Fatal("expected error for unauthorized token")
	}
}

func TestDaemonWSClaimStreamBatchingSessionAndCancel(t *testing.T) {
	gw := newMockGateway(t)

	cfg := Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-integration-1",
		Workdir:            t.TempDir(),
		MaxConcurrency:     2,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  2 * time.Second,
		EventFlushInterval: 40 * time.Millisecond,
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	d, err := New(cfg, logger)
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}

	d.probeFn = func(context.Context, []string) []ProbedAgent {
		return []ProbedAgent{
			{Platform: "claude", Name: "Claude Code", Command: "claude", Path: "/usr/local/bin/claude", Version: "2.1.100"},
		}
	}
	d.scanSkillsFn = func(platform string) ([]protocol.SkillEntry, error) {
		return []protocol.SkillEntry{
			{Key: "demo-skill", Name: "demo-skill", Root: "provider", Enabled: true},
		}, nil
	}

	var execMu sync.Mutex
	var capturedEnvs []map[string]string
	var capturedResumes []string
	cancelStarted := make(chan struct{}, 1)

	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		envCopy := make(map[string]string, len(acfg.Env))
		for k, v := range acfg.Env {
			envCopy[k] = v
		}
		execMu.Lock()
		capturedEnvs = append(capturedEnvs, envCopy)
		execMu.Unlock()

		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				execMu.Lock()
				capturedResumes = append(capturedResumes, opts.ResumeSessionID)
				execMu.Unlock()

				msgCh := make(chan agent.Message, 16)
				resCh := make(chan agent.Result, 1)

				if strings.Contains(prompt, "CANCEL_ME") {
					go func() {
						defer close(msgCh)
						defer close(resCh)
						msgCh <- agent.Message{Type: agent.MessageThinking, Content: "working..."}
						select {
						case cancelStarted <- struct{}{}:
						default:
						}
						<-ctx.Done()
						resCh <- agent.Result{Status: "cancelled", Error: "cancelled by user"}
					}()
					return &agent.Session{Messages: msgCh, Result: resCh}, nil
				}

				go func() {
					defer close(msgCh)
					defer close(resCh)
					msgCh <- agent.Message{Type: agent.MessageThinking, Content: "step 1 "}
					msgCh <- agent.Message{Type: agent.MessageThinking, Content: "step 2"}
					msgCh <- agent.Message{
						Type:   agent.MessageToolUse,
						CallID: "call-1",
						Tool:   "bash",
						Input:  map[string]any{"command": "echo ok", "api_key": "sk-ant-api03-secretvalue123456789012345"},
					}
					msgCh <- agent.Message{
						Type:   agent.MessageToolResult,
						CallID: "call-1",
						Tool:   "bash",
						Output: strings.Repeat("a", toolOutputPreviewBudget+256),
					}
					msgCh <- agent.Message{Type: agent.MessageText, Content: "Hello "}
					msgCh <- agent.Message{Type: agent.MessageText, Content: "world!"}
					resCh <- agent.Result{
						Status:    "completed",
						Output:    "Hello world!",
						SessionID: "sess-claude-001",
						Usage: map[string]agent.TokenUsage{
							"claude-sonnet-4-6": {InputTokens: 120, OutputTokens: 45},
						},
					}
				}()
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	runDone := make(chan error, 1)
	go func() {
		runDone <- d.Run(ctx)
	}()

	// Wait for WS connection and initial heartbeat.
	select {
	case <-gw.wsConnected:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for daemon websocket connection")
	}
	select {
	case hb := <-gw.heartbeatCh:
		if hb.DaemonID != "daemon-integration-1" || len(hb.RuntimeIDs) != 1 || hb.RuntimeIDs[0] != "rt-claude" {
			t.Fatalf("unexpected heartbeat: %+v", hb)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for daemon heartbeat")
	}

	// Verify skill sync happened on startup.
	gw.mu.Lock()
	synced := gw.syncedSkills["agent-claude"]
	gw.mu.Unlock()
	if len(synced) != 1 || synced[0].Key != "demo-skill" {
		t.Fatalf("expected synced skills for agent-claude, got %+v", synced)
	}

	// Turn 1 (owner turn with CustomEnv) -> pushed via daemon:task_available -> claimed via WS RPC!
	gw.mu.Lock()
	gw.pendingTasks = append(gw.pendingTasks, protocol.DaemonTask{
		TaskID:      "task-1",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupName:   "Core",
		SenderName:  "Alice",
		Prompt:      "Say hello",
		SessionKey:  "grp-1:agent-claude",
		IsOwnerTurn: true,
		AgentConfig: protocol.TaskAgentConfig{
			Model:     "claude-sonnet-4-6",
			CustomEnv: map[string]string{"OWNER_SECRET": "top-secret"},
		},
	})
	gw.mu.Unlock()
	gw.pushWSEvent(protocol.EventDaemonTaskAvailable, protocol.TaskAvailablePayload{
		RuntimeID: "rt-claude",
		TaskID:    "task-1",
	})

	select {
	case id := <-gw.completeSignalCh:
		if id != "task-1" {
			t.Fatalf("completed %q, want task-1", id)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for task-1 completion")
	}

	gw.mu.Lock()
	comp := gw.completedByTask["task-1"]
	evs := append([]protocol.TaskEvent(nil), gw.eventsByTask["task-1"]...)
	wsClaims := gw.wsClaimCount
	gw.mu.Unlock()

	if wsClaims == 0 {
		t.Fatalf("expected WS RPC tasks.claim to be used, got wsClaimCount=%d", wsClaims)
	}
	if comp.Output != "Hello world!" || comp.SessionID != "sess-claude-001" {
		t.Fatalf("unexpected task-1 completion: %+v", comp)
	}
	if comp.Reasoning != "step 1 step 2" {
		t.Fatalf("reasoning = %q, want %q", comp.Reasoning, "step 1 step 2")
	}
	if comp.Usage["claude-sonnet-4-6"].InputTokens != 120 || comp.Usage["claude-sonnet-4-6"].OutputTokens != 45 {
		t.Fatalf("unexpected usage: %+v", comp.Usage)
	}

	// Verify event types, secret redaction, and tool output truncation.
	var sawThinking, sawToolUse, sawToolResult, sawText bool
	for _, ev := range evs {
		switch ev.Type {
		case protocol.TaskEventThinking:
			sawThinking = true
		case protocol.TaskEventToolUse:
			sawToolUse = true
			if val, _ := ev.Input["api_key"].(string); strings.Contains(val, "secretvalue") {
				t.Fatalf("tool_use input was not redacted: %+v", ev.Input)
			}
		case protocol.TaskEventToolResult:
			sawToolResult = true
			if len(ev.Output) > toolOutputPreviewBudget {
				t.Fatalf("tool_result output exceeded preview budget: %d > %d", len(ev.Output), toolOutputPreviewBudget)
			}
		case protocol.TaskEventText:
			sawText = true
		}
	}
	if !sawThinking || !sawToolUse || !sawToolResult || !sawText {
		t.Fatalf("missing expected event kinds in %+v", evs)
	}

	// Turn 2 (non-owner turn with same SessionKey) -> must resume session AND drop CustomEnv!
	gw.mu.Lock()
	gw.pendingTasks = append(gw.pendingTasks, protocol.DaemonTask{
		TaskID:      "task-2",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		SenderName:  "Guest",
		Prompt:      "Follow up",
		SessionKey:  "grp-1:agent-claude",
		IsOwnerTurn: false,
		AgentConfig: protocol.TaskAgentConfig{
			CustomEnv: map[string]string{"OWNER_SECRET": "must-not-leak"},
		},
	})
	gw.mu.Unlock()
	gw.pushWSEvent(protocol.EventDaemonTaskAvailable, protocol.TaskAvailablePayload{
		RuntimeID: "rt-claude",
		TaskID:    "task-2",
	})

	select {
	case id := <-gw.completeSignalCh:
		if id != "task-2" {
			t.Fatalf("completed %q, want task-2", id)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for task-2 completion")
	}

	execMu.Lock()
	if len(capturedEnvs) < 2 || len(capturedResumes) < 2 {
		execMu.Unlock()
		t.Fatalf("expected 2 executions, got envs=%d resumes=%d", len(capturedEnvs), len(capturedResumes))
	}
	if capturedEnvs[0]["OWNER_SECRET"] != "top-secret" {
		t.Errorf("turn 1 owner env missing: %+v", capturedEnvs[0])
	}
	if _, leaked := capturedEnvs[1]["OWNER_SECRET"]; leaked {
		t.Errorf("turn 2 non-owner leaked CustomEnv: %+v", capturedEnvs[1])
	}
	if capturedResumes[1] != "sess-claude-001" {
		t.Errorf("turn 2 ResumeSessionID = %q, want sess-claude-001", capturedResumes[1])
	}
	execMu.Unlock()

	// Turn 3: cancel an in-flight task via daemon:task_cancel!
	gw.mu.Lock()
	gw.pendingTasks = append(gw.pendingTasks, protocol.DaemonTask{
		TaskID:      "task-cancel-3",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		Prompt:      "CANCEL_ME long task",
		IsOwnerTurn: true,
	})
	gw.mu.Unlock()
	gw.pushWSEvent(protocol.EventDaemonTaskAvailable, protocol.TaskAvailablePayload{
		RuntimeID: "rt-claude",
		TaskID:    "task-cancel-3",
	})

	select {
	case <-cancelStarted:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for cancellable task to start")
	}

	gw.pushWSEvent(protocol.EventDaemonTaskCancel, protocol.TaskCancelPayload{
		RuntimeID: "rt-claude",
		TaskID:    "task-cancel-3",
	})

	select {
	case id := <-gw.failSignalCh:
		if id != "task-cancel-3" {
			t.Fatalf("failed %q, want task-cancel-3", id)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for cancelled task fail report")
	}

	gw.mu.Lock()
	failReq := gw.failedByTask["task-cancel-3"]
	gw.mu.Unlock()
	if !failReq.Cancelled {
		t.Fatalf("expected Cancelled=true in fail report, got %+v", failReq)
	}

	// Graceful shutdown
	cancel()
	select {
	case err := <-runDone:
		if err != nil {
			t.Fatalf("daemon.Run returned error on shutdown: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for daemon shutdown")
	}
}
