package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chatbot/daemon/pkg/agent"
	"chatbot/daemon/pkg/protocol"
	"chatbot/daemon/pkg/taskfailure"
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
	uploads          map[string][]byte
	uploadRedirects  map[string]string
	schedulesByGroup map[string][]protocol.ScheduledJob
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
		uploads:          make(map[string][]byte),
		uploadRedirects:  make(map[string]string),
		schedulesByGroup: make(map[string][]protocol.ScheduledJob),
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
	mux.HandleFunc("/api/v1/uploads/", m.handleUpload)
	mux.HandleFunc("/api/v1/groups/", m.handleGroupSchedules)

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

func (m *mockGateway) handleUpload(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer pat_test_token" {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte("unauthorized"))
		return
	}
	m.mu.Lock()
	redirectTarget, hasRedirect := m.uploadRedirects[r.URL.Path]
	data, ok := m.uploads[r.URL.Path]
	m.mu.Unlock()
	if hasRedirect {
		http.Redirect(w, r, redirectTarget, http.StatusFound)
		return
	}
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte("not found"))
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (m *mockGateway) handleGroupSchedules(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer pat_test_token" {
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(protocol.APIEnvelope[any]{Code: 401, Reason: "UNAUTHORIZED", Msg: "invalid token"})
		return
	}
	trimmed := strings.TrimPrefix(r.URL.Path, "/api/v1/groups/")
	groupID, rest, ok := strings.Cut(trimmed, "/schedules")
	if !ok || groupID == "" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	jobID := strings.TrimPrefix(rest, "/")

	switch r.Method {
	case http.MethodGet:
		m.mu.Lock()
		jobs := append([]protocol.ScheduledJob(nil), m.schedulesByGroup[groupID]...)
		m.mu.Unlock()
		writeEnvelope(w, protocol.ListGroupSchedulesResponse{Jobs: jobs})

	case http.MethodPost:
		var req protocol.CreateScheduledJobRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		enabled := true
		if req.Enabled != nil {
			enabled = *req.Enabled
		}
		job := protocol.ScheduledJob{
			ID:              "job-1",
			WorkspaceID:     "ws-1",
			GroupID:         groupID,
			Name:            req.Name,
			Prompt:          req.Prompt,
			AgentID:         req.AgentID,
			ScheduleType:    req.ScheduleType,
			CronExpr:        req.CronExpr,
			IntervalMinutes: req.IntervalMinutes,
			RunAt:           req.RunAt,
			Timezone:        req.Timezone,
			Enabled:         enabled,
			NextRunAt:       "2026-12-11T09:00:00+08:00",
		}
		m.mu.Lock()
		m.schedulesByGroup[groupID] = append(m.schedulesByGroup[groupID], job)
		m.mu.Unlock()
		writeEnvelope(w, job)

	case http.MethodPatch:
		var req protocol.UpdateScheduledJobRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		m.mu.Lock()
		var updated *protocol.ScheduledJob
		for i := range m.schedulesByGroup[groupID] {
			if m.schedulesByGroup[groupID][i].ID == jobID {
				j := &m.schedulesByGroup[groupID][i]
				if req.Name != nil {
					j.Name = *req.Name
				}
				if req.Enabled != nil {
					j.Enabled = *req.Enabled
				}
				cp := *j
				updated = &cp
				break
			}
		}
		m.mu.Unlock()
		if updated == nil {
			w.WriteHeader(http.StatusNotFound)
			_ = json.NewEncoder(w).Encode(protocol.APIEnvelope[any]{Code: 404, Reason: "NOT_FOUND", Msg: "scheduled job not found"})
			return
		}
		writeEnvelope(w, updated)

	case http.MethodDelete:
		m.mu.Lock()
		jobs := m.schedulesByGroup[groupID]
		found := false
		for i := range jobs {
			if jobs[i].ID == jobID {
				m.schedulesByGroup[groupID] = append(jobs[:i], jobs[i+1:]...)
				found = true
				break
			}
		}
		m.mu.Unlock()
		if !found {
			w.WriteHeader(http.StatusNotFound)
			_ = json.NewEncoder(w).Encode(protocol.APIEnvelope[any]{Code: 404, Reason: "NOT_FOUND", Msg: "scheduled job not found"})
			return
		}
		writeEnvelope(w, map[string]any{"ok": true})

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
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
	t.Cleanup(func() { _ = d.Close() })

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

func TestClientDownloadAttachmentSecurityAndLimits(t *testing.T) {
	gw := newMockGateway(t)

	externalHit := make(chan struct{}, 1)
	externalSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case externalHit <- struct{}{}:
		default:
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("should-never-be-fetched"))
	}))
	t.Cleanup(externalSrv.Close)

	const secretBody = "top-secret attachment content\nline 2"
	gw.mu.Lock()
	gw.uploads["/api/v1/uploads/upl-1/secret.txt"] = []byte(secretBody)
	gw.uploads["/api/v1/uploads/upl-big/too-large.bin"] = bytes.Repeat([]byte("x"), maxAttachmentSizeBytes+128)
	gw.uploadRedirects["/api/v1/uploads/upl-redir/evil.txt"] = externalSrv.URL + "/api/v1/uploads/upl-1/secret.txt"
	gw.mu.Unlock()

	client := NewClient(gw.server.URL, "pat_test_token")
	tmpDir := t.TempDir()

	// 1. SSRF and path traversal vectors must be rejected before any request leaves the client.
	rejectedURLs := []string{
		"",
		externalSrv.URL + "/api/v1/uploads/upl-1/secret.txt",
		"https://evil.example.com/api/v1/uploads/upl-1/secret.txt",
		"http://169.254.169.254/latest/meta-data/",
		"//evil.example.com/api/v1/uploads/upl-1/secret.txt",
		"/api/v1/auth/me",
		"/api/v1/uploads/",
		"/api/v1/uploads/../auth/me",
		"/api/v1/uploads/upl-1/../../etc/passwd",
		"/api/v1/uploads/%2e%2e/auth/me",
		"/api/v1/uploads/upl-1/foo%2f..%2fbar",
		"/api/v1/uploads/upl-1/..\\secret.txt",
		"/api/v1/uploads/upl-redir/evil.txt",
	}
	for i, badURL := range rejectedURLs {
		dest := filepath.Join(tmpDir, "rejected-"+string(rune('a'+i))+".bin")
		if err := client.DownloadAttachment(context.Background(), badURL, dest); err == nil {
			t.Errorf("expected DownloadAttachment(%q) to fail, but succeeded", badURL)
		}
		if _, err := os.Stat(dest); !os.IsNotExist(err) {
			t.Errorf("rejected URL %q left file on disk at %s", badURL, dest)
		}
	}
	select {
	case <-externalHit:
		t.Fatal("SSRF guard breached: external server received a request")
	default:
	}

	// 2. Unauthorized client must fail cleanly and not leave a file.
	badAuthClient := NewClient(gw.server.URL, "pat_wrong")
	unauthDest := filepath.Join(tmpDir, "unauth.txt")
	if err := badAuthClient.DownloadAttachment(context.Background(), "/api/v1/uploads/upl-1/secret.txt", unauthDest); err == nil {
		t.Fatal("expected 401 error with invalid token")
	}
	if _, err := os.Stat(unauthDest); !os.IsNotExist(err) {
		t.Fatalf("failed auth download left file at %s", unauthDest)
	}

	// 3. Valid relative /api/v1/uploads/... path succeeds with Bearer token and 0600 mode.
	okDest := filepath.Join(tmpDir, "secret-rel.txt")
	if err := client.DownloadAttachment(context.Background(), "/api/v1/uploads/upl-1/secret.txt", okDest); err != nil {
		t.Fatalf("DownloadAttachment relative path failed: %v", err)
	}
	gotBytes, err := os.ReadFile(okDest)
	if err != nil {
		t.Fatalf("read downloaded attachment: %v", err)
	}
	if string(gotBytes) != secretBody {
		t.Fatalf("downloaded body = %q, want %q", string(gotBytes), secretBody)
	}
	info, err := os.Stat(okDest)
	if err != nil {
		t.Fatalf("stat downloaded attachment: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("downloaded file mode = %o, want 0600", perm)
	}

	// 4. Same-origin absolute URL matching baseURL + /api/v1/uploads/... also succeeds.
	sameOriginDest := filepath.Join(tmpDir, "secret-abs.txt")
	if err := client.DownloadAttachment(context.Background(), gw.server.URL+"/api/v1/uploads/upl-1/secret.txt", sameOriginDest); err != nil {
		t.Fatalf("DownloadAttachment same-origin URL failed: %v", err)
	}
	gotAbsBytes, err := os.ReadFile(sameOriginDest)
	if err != nil {
		t.Fatalf("read same-origin attachment: %v", err)
	}
	if string(gotAbsBytes) != secretBody {
		t.Fatalf("same-origin body = %q, want %q", string(gotAbsBytes), secretBody)
	}

	// 5. Oversized payload (> 20 MiB) is rejected and partial file is cleaned up.
	bigDest := filepath.Join(tmpDir, "too-large.bin")
	if err := client.DownloadAttachment(context.Background(), "/api/v1/uploads/upl-big/too-large.bin", bigDest); err == nil {
		t.Fatal("expected error for attachment exceeding 20 MiB")
	}
	if _, err := os.Stat(bigDest); !os.IsNotExist(err) {
		t.Fatalf("oversized download left partial file at %s", bigDest)
	}
}

func TestDaemonExecuteTaskStagesAndCleansAttachments(t *testing.T) {
	gw := newMockGateway(t)

	const fileContent = "CONFIDENTIAL_DIAGNOSTIC_TOKEN=42-OK\n"
	gw.mu.Lock()
	gw.uploads["/api/v1/uploads/upl-1/secret.txt"] = []byte(fileContent)
	gw.mu.Unlock()

	cfg := Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-att-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	d, err := New(cfg, logger)
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	var (
		mu             sync.Mutex
		capturedPrompt string
		capturedPath   string
		capturedBody   string
		pathErr        error
	)
	pathRe := regexp.MustCompile("`([^`]+01-secret\\.txt)`")

	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				match := pathRe.FindStringSubmatch(prompt)
				mu.Lock()
				capturedPrompt = prompt
				if len(match) == 2 {
					capturedPath = match[1]
					b, readErr := os.ReadFile(capturedPath)
					if readErr != nil {
						pathErr = readErr
					} else {
						capturedBody = string(b)
					}
				}
				mu.Unlock()

				msgCh := make(chan agent.Message, 2)
				resCh := make(chan agent.Result, 1)
				go func() {
					defer close(msgCh)
					defer close(resCh)
					msgCh <- agent.Message{Type: agent.MessageText, Content: "Analyzed secret.txt"}
					resCh <- agent.Result{
						Status: "completed",
						Output: "Analyzed secret.txt",
					}
				}()
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	task := protocol.DaemonTask{
		TaskID:      "task-att-1",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupName:   "Security",
		SenderName:  "Alice",
		Prompt:      "Inspect the attached diagnostic file.",
		IsOwnerTurn: true,
		Attachments: []protocol.TaskAttachment{
			{
				ID:       "att-1",
				Name:     "../../secret.txt",
				MimeType: "text/plain",
				Size:     int64(len(fileContent)),
				URL:      "/api/v1/uploads/upl-1/secret.txt",
			},
			{
				// Individual download failure must warn & continue rather than crash the task.
				ID:       "att-2",
				Name:     "missing.txt",
				MimeType: "text/plain",
				Size:     10,
				URL:      "/api/v1/uploads/upl-missing/missing.txt",
			},
		},
	}

	d.executeTask(context.Background(), task)

	// Verify task completed normally.
	gw.mu.Lock()
	comp, completed := gw.completedByTask["task-att-1"]
	gw.mu.Unlock()
	if !completed {
		t.Fatal("expected task-att-1 to complete even when one attachment failed to download")
	}
	if comp.Output != "Analyzed secret.txt" {
		t.Fatalf("completion output = %q, want %q", comp.Output, "Analyzed secret.txt")
	}

	// Verify backend saw the staged file on disk with exact contents and prompt instructions.
	mu.Lock()
	prompt := capturedPrompt
	stagedPath := capturedPath
	body := capturedBody
	readErr := pathErr
	mu.Unlock()

	if stagedPath == "" {
		t.Fatalf("expected prompt to contain staged 01-secret.txt path, got:\n%s", prompt)
	}
	if !strings.Contains(prompt, "## 附件文件（已下载到本地，可直接读取分析）") {
		t.Fatalf("prompt missing attachment header:\n%s", prompt)
	}
	if !strings.Contains(prompt, "请使用本地文件读取工具直接读取上述路径中的附件内容后再回答用户问题。") {
		t.Fatalf("prompt missing CLI local-read instruction:\n%s", prompt)
	}
	if strings.Contains(prompt, "missing.txt") {
		t.Fatalf("failed attachment should not appear in prompt:\n%s", prompt)
	}
	if readErr != nil {
		t.Fatalf("fake backend could not read staged attachment at %s: %v", stagedPath, readErr)
	}
	if body != fileContent {
		t.Fatalf("staged attachment contents = %q, want %q", body, fileContent)
	}

	// Verify temp directory and file were cleaned up after executeTask finished.
	if _, err := os.Stat(stagedPath); !os.IsNotExist(err) {
		t.Fatalf("staged file still exists after executeTask completed: %s (err=%v)", stagedPath, err)
	}
	attDir := filepath.Dir(stagedPath)
	if _, err := os.Stat(attDir); !os.IsNotExist(err) {
		t.Fatalf("temp attachment directory was not cleaned up: %s (err=%v)", attDir, err)
	}
}

func TestDaemonSidebarBrowserMcpInjectionOwnerBoundaryAndSecretIsolation(t *testing.T) {
	gw := newMockGateway(t)

	const masterSecret = "electron-master-secret-never-expose-999"
	bridge := newMockElectronBridge(t, masterSecret)

	t.Setenv(EnvSidebarBrowserURL, bridge.server.URL)
	t.Setenv(EnvSidebarBrowserToken, masterSecret)

	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))

	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-sidebar-mcp-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, logger)
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	if d.sidebarMcp == nil {
		t.Fatal("expected Daemon.sidebarMcp to be started when sidebar browser bridge is configured")
	}
	if strings.Contains(logs.String(), masterSecret) {
		t.Fatalf("daemon startup logs leaked Electron master secret: %s", logs.String())
	}

	d.mu.Lock()
	d.runtimes["rt-claude"] = runtimeBinding{
		runtimeID: "rt-claude",
		agentID:   "agent-claude",
		platform:  "claude",
		name:      "Claude Architect",
		path:      "/usr/local/bin/claude",
		version:   "2.1.100",
	}
	d.mu.Unlock()

	type capturedExec struct {
		prompt    string
		mcpConfig json.RawMessage
		env       map[string]string
	}
	var (
		mu       sync.Mutex
		captures []capturedExec
	)

	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		envCopy := make(map[string]string, len(acfg.Env))
		for k, v := range acfg.Env {
			envCopy[k] = v
		}
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				mu.Lock()
				captures = append(captures, capturedExec{
					prompt:    prompt,
					mcpConfig: append(json.RawMessage(nil), opts.McpConfig...),
					env:       envCopy,
				})
				mu.Unlock()

				msgCh := make(chan agent.Message, 2)
				resCh := make(chan agent.Result, 1)
				go func() {
					defer close(msgCh)
					defer close(resCh)
					msgCh <- agent.Message{Type: agent.MessageText, Content: "done"}
					resCh <- agent.Result{Status: "completed", Output: "done"}
				}()
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	ownerTask := protocol.DaemonTask{
		TaskID:      "task-owner-1",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-browser-42",
		GroupName:   "Web Ops",
		SenderName:  "Alice",
		Prompt:      "打开百度",
		IsOwnerTurn: true,
		AgentConfig: protocol.TaskAgentConfig{
			MCPConfigJSON: `{"mcpServers":{"existing":{"command":"echo","args":["hi"]}}}`,
		},
	}

	// Execute two owner turns in the same group and one non-owner turn.
	d.executeTask(context.Background(), ownerTask)

	ownerTask2 := ownerTask
	ownerTask2.TaskID = "task-owner-2"
	d.executeTask(context.Background(), ownerTask2)

	nonOwnerTask := ownerTask
	nonOwnerTask.TaskID = "task-guest-3"
	nonOwnerTask.IsOwnerTurn = false
	nonOwnerTask.SenderName = "ExternalGuest"
	d.executeTask(context.Background(), nonOwnerTask)

	mu.Lock()
	if len(captures) != 3 {
		mu.Unlock()
		t.Fatalf("expected 3 captured executions, got %d", len(captures))
	}
	cOwner1, cOwner2, cGuest := captures[0], captures[1], captures[2]
	mu.Unlock()

	// 1. Owner turn 1 & 2 get identical McpConfig bytes (WarmSessionPool stability!).
	if !bytes.Equal(cOwner1.mcpConfig, cOwner2.mcpConfig) {
		t.Fatalf("owner turns in same group produced different McpConfig:\n%s\nvs\n%s", cOwner1.mcpConfig, cOwner2.mcpConfig)
	}
	if strings.Contains(string(cOwner1.mcpConfig), masterSecret) || strings.Contains(cOwner1.prompt, masterSecret) {
		t.Fatal("owner turn leaked Electron master secret into McpConfig or prompt")
	}
	for k, v := range cOwner1.env {
		if strings.Contains(k, "SIDEBAR_BROWSER") || strings.Contains(v, masterSecret) {
			t.Fatalf("owner turn leaked bridge env %s=%q", k, v)
		}
	}
	if !strings.Contains(cOwner1.prompt, "chatbot_browser_open_tab") {
		t.Fatalf("owner turn prompt missing sidebar browser capability hint:\n%s", cOwner1.prompt)
	}
	if !strings.Contains(cOwner1.prompt, "chatbot_ask_options") {
		t.Fatalf("owner turn prompt missing ask_options capability hint:\n%s", cOwner1.prompt)
	}
	if !strings.Contains(cOwner1.prompt, "chatbot_schedule_create") {
		t.Fatalf("owner turn prompt missing schedule tools capability hint:\n%s", cOwner1.prompt)
	}

	// Parse injected chatbot_browser server and call it live over HTTP to verify end-to-end proxying!
	var parsedMCP struct {
		McpServers map[string]struct {
			Type    string            `json:"type"`
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(cOwner1.mcpConfig, &parsedMCP); err != nil {
		t.Fatalf("unmarshal owner McpConfig: %v (%s)", err, string(cOwner1.mcpConfig))
	}
	if _, ok := parsedMCP.McpServers["existing"]; !ok {
		t.Fatalf("existing MCP server was dropped during merge: %s", string(cOwner1.mcpConfig))
	}
	browserSrv, ok := parsedMCP.McpServers[SidebarBrowserMcpServerName]
	if !ok {
		t.Fatalf("chatbot_browser missing from owner McpConfig: %s", string(cOwner1.mcpConfig))
	}
	scopeToken := strings.TrimPrefix(browserSrv.Headers["Authorization"], "Bearer ")
	if scopeToken == "" || scopeToken == masterSecret {
		t.Fatalf("invalid scoped bearer token in owner McpConfig: %q", scopeToken)
	}

	openRes := callMcpTool(t, browserSrv.URL, scopeToken, "chatbot_browser_open_tab", map[string]any{
		"url": "https://www.baidu.com",
	})
	if openRes.IsError {
		t.Fatalf("live MCP call to injected chatbot_browser failed: %+v", openRes)
	}
	bridge.mu.Lock()
	gotOpen := bridge.lastOpenTab
	bridge.mu.Unlock()
	if gotOpen["scopeId"] != "grp-browser-42" || gotOpen["agentId"] != "agent-claude" || gotOpen["agentName"] != "Claude Architect" {
		t.Fatalf("mock Electron bridge received unexpected open_tab identity: %+v", gotOpen)
	}

	// 2. Non-owner turn must NOT receive chatbot_browser MCP server, scope token, master secret, or prompt hint.
	if strings.Contains(string(cGuest.mcpConfig), SidebarBrowserMcpServerName) ||
		strings.Contains(string(cGuest.mcpConfig), scopeToken) ||
		strings.Contains(string(cGuest.mcpConfig), masterSecret) {
		t.Fatalf("non-owner turn must not receive chatbot_browser MCP access: %s", string(cGuest.mcpConfig))
	}
	if strings.Contains(cGuest.prompt, "chatbot_browser_open_tab") ||
		strings.Contains(cGuest.prompt, "chatbot_ask_options") ||
		strings.Contains(cGuest.prompt, "chatbot_schedule_create") {
		t.Fatalf("non-owner turn prompt must not mention local MCP tools:\n%s", cGuest.prompt)
	}
	if !strings.Contains(cGuest.prompt, "non-owner chat participant") {
		t.Fatalf("non-owner turn prompt missing safety reminder:\n%s", cGuest.prompt)
	}
	if strings.Contains(logs.String(), masterSecret) || strings.Contains(logs.String(), scopeToken) {
		t.Fatalf("daemon logs leaked secrets: %s", logs.String())
	}
}

func TestDaemonAskOptionsOnlyWithoutSidebarBrowserBridge(t *testing.T) {
	gw := newMockGateway(t)

	t.Setenv(EnvSidebarBrowserURL, "")
	t.Setenv(EnvSidebarBrowserToken, "")

	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-ask-options-only-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	if d.SidebarBrowser() != nil {
		t.Fatal("expected Daemon.SidebarBrowser() to be nil when bridge env is unset")
	}
	if d.sidebarMcp == nil {
		t.Fatal("expected Daemon.sidebarMcp to start even without CHATBOT_SIDEBAR_BROWSER_URL")
	}

	type capturedExec struct {
		prompt    string
		mcpConfig json.RawMessage
	}
	var (
		mu       sync.Mutex
		captures []capturedExec
	)
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				mu.Lock()
				captures = append(captures, capturedExec{
					prompt:    prompt,
					mcpConfig: append(json.RawMessage(nil), opts.McpConfig...),
				})
				mu.Unlock()

				msgCh := make(chan agent.Message, 1)
				resCh := make(chan agent.Result, 1)
				go func() {
					defer close(msgCh)
					defer close(resCh)
					resCh <- agent.Result{Status: "completed", Output: "ok"}
				}()
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	ownerTask := protocol.DaemonTask{
		TaskID:      "task-ask-owner",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-web-1",
		GroupName:   "Web Mode",
		SenderName:  "Alice",
		Prompt:      "Help me choose a stack",
		IsOwnerTurn: true,
	}
	d.executeTask(context.Background(), ownerTask)

	ownerGlobalTask := ownerTask
	ownerGlobalTask.TaskID = "task-ask-owner-global"
	ownerGlobalTask.GroupID = ""
	d.executeTask(context.Background(), ownerGlobalTask)

	guestTask := ownerTask
	guestTask.TaskID = "task-ask-guest"
	guestTask.IsOwnerTurn = false
	guestTask.SenderName = "Guest"
	d.executeTask(context.Background(), guestTask)

	mu.Lock()
	if len(captures) != 3 {
		mu.Unlock()
		t.Fatalf("expected 3 captured executions, got %d", len(captures))
	}
	cOwner, cOwnerGlobal, cGuest := captures[0], captures[1], captures[2]
	mu.Unlock()

	if !strings.Contains(cOwner.prompt, "chatbot_ask_options") {
		t.Fatalf("owner turn prompt missing chatbot_ask_options guidance:\n%s", cOwner.prompt)
	}
	if !strings.Contains(cOwner.prompt, "chatbot_schedule_create") {
		t.Fatalf("owner turn prompt with groupId missing chatbot_schedule guidance:\n%s", cOwner.prompt)
	}
	if strings.Contains(cOwner.prompt, "chatbot_browser_open_tab") {
		t.Fatalf("owner turn prompt without browser bridge must not advertise sidebar browser tools:\n%s", cOwner.prompt)
	}
	if strings.Contains(cOwnerGlobal.prompt, "chatbot_schedule_create") {
		t.Fatalf("owner turn prompt with empty GroupID must not advertise schedule tools:\n%s", cOwnerGlobal.prompt)
	}

	var parsedMCP struct {
		McpServers map[string]struct {
			Type    string            `json:"type"`
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(cOwner.mcpConfig, &parsedMCP); err != nil {
		t.Fatalf("unmarshal owner McpConfig: %v (%s)", err, string(cOwner.mcpConfig))
	}
	srv, ok := parsedMCP.McpServers[SidebarBrowserMcpServerName]
	if !ok {
		t.Fatalf("owner turn missing injected %s MCP server: %s", SidebarBrowserMcpServerName, string(cOwner.mcpConfig))
	}
	scopeToken := strings.TrimPrefix(srv.Headers["Authorization"], "Bearer ")

	resp, body := postMCPRequest(t, srv.URL, scopeToken, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/list",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("tools/list status = %d, body = %s", resp.StatusCode, string(body))
	}
	var listResp struct {
		Result struct {
			Tools []mcpToolDefinition `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &listResp); err != nil {
		t.Fatalf("unmarshal tools/list: %v", err)
	}
	wantOwnerTools := map[string]bool{
		"chatbot_ask_options":     true,
		"chatbot_schedule_list":   true,
		"chatbot_schedule_create": true,
		"chatbot_schedule_update": true,
		"chatbot_schedule_delete": true,
	}
	if len(listResp.Result.Tools) != len(wantOwnerTools) {
		t.Fatalf("no-browser owner tools/list count = %d (%+v), want %d", len(listResp.Result.Tools), listResp.Result.Tools, len(wantOwnerTools))
	}
	for _, tool := range listResp.Result.Tools {
		if !wantOwnerTools[tool.Name] {
			t.Fatalf("unexpected tool %q in no-browser owner tools/list", tool.Name)
		}
	}

	askRes := callMcpTool(t, srv.URL, scopeToken, "chatbot_ask_options", map[string]any{
		"question": "Pick a language",
		"options": []map[string]any{
			{"label": "Go"},
			{"label": "TypeScript"},
		},
	})
	if askRes.IsError {
		t.Fatalf("chatbot_ask_options call failed: %+v", askRes)
	}
	schedCreateRes := callMcpTool(t, srv.URL, scopeToken, "chatbot_schedule_create", map[string]any{
		"name":         "Morning Check",
		"prompt":       "Check build status",
		"scheduleType": "cron",
		"cronExpr":     "0 9 * * *",
	})
	if schedCreateRes.IsError || !strings.Contains(schedCreateRes.Content[0].Text, `"groupId":"grp-web-1"`) || !strings.Contains(schedCreateRes.Content[0].Text, `"agentId":"agent-claude"`) {
		t.Fatalf("live chatbot_schedule_create failed: %+v", schedCreateRes)
	}
	schedListRes := callMcpTool(t, srv.URL, scopeToken, "chatbot_schedule_list", map[string]any{})
	if schedListRes.IsError || !strings.Contains(schedListRes.Content[0].Text, `"Morning Check"`) {
		t.Fatalf("live chatbot_schedule_list failed: %+v", schedListRes)
	}
	browserRes := callMcpTool(t, srv.URL, scopeToken, "chatbot_browser_open_tab", map[string]any{
		"url": "https://example.test",
	})
	if !browserRes.IsError || !strings.Contains(browserRes.Content[0].Text, "BROWSER_UNAVAILABLE") {
		t.Fatalf("expected BROWSER_UNAVAILABLE when bridge is absent, got %+v", browserRes)
	}

	// Non-owner turn must receive strict empty MCP config "{}" (blocking host
	// ~/.claude.json / ~/.codex/config.toml MCP inheritance) and no local MCP prompt hints.
	if string(bytes.TrimSpace(cGuest.mcpConfig)) != "{}" {
		t.Fatalf("non-owner turn must receive strict empty MCP config {}, got: %q", string(cGuest.mcpConfig))
	}
	if strings.Contains(cGuest.prompt, "chatbot_ask_options") ||
		strings.Contains(cGuest.prompt, "chatbot_browser_open_tab") ||
		strings.Contains(cGuest.prompt, "chatbot_schedule_create") {
		t.Fatalf("non-owner turn prompt must not mention local MCP tools:\n%s", cGuest.prompt)
	}
	if !strings.Contains(cGuest.prompt, "non-owner chat participant") {
		t.Fatalf("non-owner turn prompt missing safety reminder:\n%s", cGuest.prompt)
	}
}

func TestDaemonCodexOwnerTurnProvisionsIsolatedCodexHomeAndCleansUp(t *testing.T) {
	gw := newMockGateway(t)
	bridge := newMockElectronBridge(t, "codex-bridge-secret")

	srcCodexHome := t.TempDir()
	const origConfig = "model = \"gpt-5.4\"\n"
	if err := os.WriteFile(filepath.Join(srcCodexHome, "config.toml"), []byte(origConfig), 0o600); err != nil {
		t.Fatalf("write source config.toml: %v", err)
	}
	if err := os.WriteFile(filepath.Join(srcCodexHome, "auth.json"), []byte(`{"token":"ok"}`), 0o600); err != nil {
		t.Fatalf("write source auth.json: %v", err)
	}
	t.Setenv("CODEX_HOME", srcCodexHome)
	t.Setenv(EnvSidebarBrowserURL, bridge.server.URL)
	t.Setenv(EnvSidebarBrowserToken, "codex-bridge-secret")

	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-codex-home-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}

	var capturedHomes []string
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		capturedHomes = append(capturedHomes, acfg.Env["CODEX_HOME"])
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				msgCh := make(chan agent.Message, 1)
				resCh := make(chan agent.Result, 1)
				go func() {
					defer close(msgCh)
					defer close(resCh)
					resCh <- agent.Result{Status: "completed", Output: "ok"}
				}()
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	task := protocol.DaemonTask{
		TaskID:      "task-codex-1",
		RuntimeID:   "rt-codex",
		AgentID:     "agent-codex",
		Platform:    "codex",
		GroupID:     "grp-codex-1",
		Prompt:      "open page",
		IsOwnerTurn: true,
	}
	d.executeTask(context.Background(), task)
	task.TaskID = "task-codex-2"
	d.executeTask(context.Background(), task)

	if len(capturedHomes) != 2 || capturedHomes[0] == "" {
		t.Fatalf("expected isolated CODEX_HOME on codex owner turns, got %+v", capturedHomes)
	}
	if capturedHomes[0] == srcCodexHome {
		t.Fatalf("isolated CODEX_HOME must not point directly at user CODEX_HOME %q", srcCodexHome)
	}
	if capturedHomes[0] != capturedHomes[1] {
		t.Fatalf("expected stable isolated CODEX_HOME across turns in same scope, got %q vs %q", capturedHomes[0], capturedHomes[1])
	}
	if _, err := os.Stat(filepath.Join(capturedHomes[0], "config.toml")); err != nil {
		t.Fatalf("expected copied config.toml in isolated CODEX_HOME: %v", err)
	}
	if _, err := os.Stat(filepath.Join(capturedHomes[0], "auth.json")); err != nil {
		t.Fatalf("expected linked auth.json in isolated CODEX_HOME: %v", err)
	}

	if err := d.Close(); err != nil {
		t.Fatalf("daemon.Close: %v", err)
	}
	if _, err := os.Stat(capturedHomes[0]); !os.IsNotExist(err) {
		t.Fatalf("isolated CODEX_HOME %q was not cleaned up by Close()", capturedHomes[0])
	}
}

func TestDaemonSubagentParentCallIDAndIsolatedFallback(t *testing.T) {
	gw := newMockGateway(t)

	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-subagent-parent-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 5 * time.Second,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				msgCh := make(chan agent.Message, 32)
				resCh := make(chan agent.Result, 1)

				// Preload the full sequence so drainTaskMessages observes adjacent
				// top-level and subagent chunks without arbitrary timer splits.
				msgCh <- agent.Message{Type: agent.MessageThinking, Content: "main think "}
				msgCh <- agent.Message{Type: agent.MessageText, Content: "main intro "}
				msgCh <- agent.Message{Type: agent.MessageText, Content: "sub part 1 ", ParentCallID: "call-agent-1"}
				msgCh <- agent.Message{Type: agent.MessageText, Content: "sub part 2", ParentCallID: "call-agent-1"}
				msgCh <- agent.Message{Type: agent.MessageThinking, Content: "sub internal thinking", ParentCallID: "call-agent-1"}
				msgCh <- agent.Message{
					Type:         agent.MessageToolUse,
					CallID:       "call-sub-read",
					ParentCallID: "call-agent-1",
					Tool:         "Read",
					Input:        map[string]any{"file_path": "a.go"},
				}
				// Omit ParentCallID on tool_result to exercise callIDToParent fallback.
				msgCh <- agent.Message{
					Type:   agent.MessageToolResult,
					CallID: "call-sub-read",
					Output: "package a",
				}
				msgCh <- agent.Message{Type: agent.MessageText, Content: "sub2 text", ParentCallID: "call-agent-2"}
				msgCh <- agent.Message{
					Type:         agent.MessageToolUse,
					CallID:       "call-sub-grep",
					ParentCallID: "call-agent-2",
					Tool:         "Grep",
				}
				msgCh <- agent.Message{
					Type:         agent.MessageToolResult,
					CallID:       "call-sub-grep",
					ParentCallID: "call-agent-2",
					Output:       "match",
				}
				msgCh <- agent.Message{Type: agent.MessageText, Content: "main outro"}
				close(msgCh)

				// Leave Output empty so executeTask falls back to fallbackTextBuf and reasoningBuf.
				resCh <- agent.Result{Status: "completed", Output: ""}
				close(resCh)

				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	task := protocol.DaemonTask{
		TaskID:      "task-subagent-1",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-1",
		Prompt:      "delegate work",
		IsOwnerTurn: true,
	}
	d.executeTask(context.Background(), task)

	gw.mu.Lock()
	completed, ok := gw.completedByTask[task.TaskID]
	events := append([]protocol.TaskEvent(nil), gw.eventsByTask[task.TaskID]...)
	gw.mu.Unlock()

	if !ok {
		t.Fatalf("expected CompleteTask for %s", task.TaskID)
	}
	if completed.Output != "main intro main outro" {
		t.Fatalf("CompleteTask output = %q, want %q (subagent text leaked into fallback)", completed.Output, "main intro main outro")
	}
	if completed.Reasoning != "main think " {
		t.Fatalf("CompleteTask reasoning = %q, want %q (subagent thinking leaked into reasoning)", completed.Reasoning, "main think ")
	}

	var (
		topTextByEvent []string
		sub1Text       strings.Builder
		sub2Text       strings.Builder
		sawSub1Think   bool
		sawSub1ToolUse bool
		sawSub1ToolRes bool
		sawSub2ToolUse bool
		sawSub2ToolRes bool
	)
	for _, ev := range events {
		// Verify JSON wire field presence/omission matches ParentCallID.
		raw, err := json.Marshal(ev)
		if err != nil {
			t.Fatalf("marshal event %+v: %v", ev, err)
		}
		if ev.ParentCallID == "" && strings.Contains(string(raw), "parentCallId") {
			t.Fatalf("top-level event unexpectedly serialized parentCallId: %s", string(raw))
		}
		if ev.ParentCallID != "" && !strings.Contains(string(raw), `"parentCallId":"`+ev.ParentCallID+`"`) {
			t.Fatalf("subagent event missing expected parentCallId in JSON: %s", string(raw))
		}

		switch ev.Type {
		case protocol.TaskEventText:
			switch ev.ParentCallID {
			case "":
				if strings.Contains(ev.Content, "sub ") || strings.Contains(ev.Content, "sub2") {
					t.Fatalf("top-level text event merged with subagent text: %+v", ev)
				}
				topTextByEvent = append(topTextByEvent, ev.Content)
			case "call-agent-1":
				if strings.Contains(ev.Content, "main ") || strings.Contains(ev.Content, "sub2") {
					t.Fatalf("subagent-1 text event merged with foreign text: %+v", ev)
				}
				sub1Text.WriteString(ev.Content)
			case "call-agent-2":
				if strings.Contains(ev.Content, "main ") || strings.Contains(ev.Content, "sub ") {
					t.Fatalf("subagent-2 text event merged with foreign text: %+v", ev)
				}
				sub2Text.WriteString(ev.Content)
			default:
				t.Fatalf("unexpected text event ParentCallID: %+v", ev)
			}
		case protocol.TaskEventThinking:
			if ev.ParentCallID == "call-agent-1" && ev.Content == "sub internal thinking" {
				sawSub1Think = true
			} else if ev.ParentCallID != "" {
				t.Fatalf("unexpected subagent thinking event: %+v", ev)
			}
		case protocol.TaskEventToolUse:
			if ev.CallID == "call-sub-read" && ev.ParentCallID == "call-agent-1" && ev.Tool == "Read" {
				sawSub1ToolUse = true
			}
			if ev.CallID == "call-sub-grep" && ev.ParentCallID == "call-agent-2" && ev.Tool == "Grep" {
				sawSub2ToolUse = true
			}
		case protocol.TaskEventToolResult:
			if ev.CallID == "call-sub-read" {
				if ev.ParentCallID != "call-agent-1" {
					t.Fatalf("tool_result call-sub-read did not inherit parentCallId via callIDToParent: %+v", ev)
				}
				if ev.Tool != "Read" {
					t.Fatalf("tool_result call-sub-read missing inherited tool name: %+v", ev)
				}
				sawSub1ToolRes = true
			}
			if ev.CallID == "call-sub-grep" {
				if ev.ParentCallID != "call-agent-2" {
					t.Fatalf("tool_result call-sub-grep lost explicit parentCallId: %+v", ev)
				}
				sawSub2ToolRes = true
			}
		}
	}

	if got := strings.Join(topTextByEvent, ""); got != "main intro main outro" {
		t.Fatalf("top-level text events = %q (%v), want %q", got, topTextByEvent, "main intro main outro")
	}
	if len(topTextByEvent) < 2 {
		t.Fatalf("expected main intro and main outro to stay split across subagent events, got %v", topTextByEvent)
	}
	if sub1Text.String() != "sub part 1 sub part 2" {
		t.Fatalf("subagent-1 text = %q, want %q", sub1Text.String(), "sub part 1 sub part 2")
	}
	if sub2Text.String() != "sub2 text" {
		t.Fatalf("subagent-2 text = %q, want %q", sub2Text.String(), "sub2 text")
	}
	if !sawSub1Think || !sawSub1ToolUse || !sawSub1ToolRes || !sawSub2ToolUse || !sawSub2ToolRes {
		t.Fatalf("missing expected subagent events: think=%v sub1Use=%v sub1Res=%v sub2Use=%v sub2Res=%v (events=%+v)",
			sawSub1Think, sawSub1ToolUse, sawSub1ToolRes, sawSub2ToolUse, sawSub2ToolRes, events)
	}
}

func TestNormalizeTaskModel(t *testing.T) {
	cases := []struct {
		name     string
		platform string
		model    string
		want     string
	}{
		{name: "empty", platform: "antigravity", model: "", want: ""},
		{name: "whitespace only", platform: "antigravity", model: "   \t ", want: ""},
		{name: "literal default", platform: "antigravity", model: "default", want: ""},
		{name: "literal DEFAULT uppercase", platform: "opencode", model: "  DEFAULT  ", want: ""},
		{name: "antigravity synthetic default", platform: "antigravity", model: "antigravity-default", want: ""},
		{name: "opencode synthetic default uppercase", platform: "opencode", model: "OPENCODE-DEFAULT", want: ""},
		{name: "padded platform and synthetic default", platform: " antigravity ", model: " Antigravity-Default ", want: ""},
		{name: "real gemini model", platform: "antigravity", model: "gemini-4-neon-high", want: "gemini-4-neon-high"},
		{name: "real claude model with whitespace", platform: "claude", model: "  claude-opus-5-5-high  ", want: "claude-opus-5-5-high"},
		{name: "different platform suffix preserved", platform: "antigravity", model: "opencode-default", want: "opencode-default"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := normalizeTaskModel(tc.platform, tc.model); got != tc.want {
				t.Fatalf("normalizeTaskModel(%q, %q) = %q, want %q", tc.platform, tc.model, got, tc.want)
			}
		})
	}
}

func TestDaemonExecuteTaskNormalizesSyntheticDefaultModel(t *testing.T) {
	gw := newMockGateway(t)

	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-model-norm-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 5 * time.Second,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	var (
		mu             sync.Mutex
		capturedModels []string
	)
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				mu.Lock()
				capturedModels = append(capturedModels, opts.Model)
				mu.Unlock()
				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "ok"}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:    "task-model-default",
		RuntimeID: "rt-antigravity",
		AgentID:   "agent-antigravity",
		Platform:  "antigravity",
		GroupID:   "grp-1",
		Prompt:    "hello",
		AgentConfig: protocol.TaskAgentConfig{
			Model: "antigravity-default",
		},
	})
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:    "task-model-explicit",
		RuntimeID: "rt-antigravity",
		AgentID:   "agent-antigravity",
		Platform:  "antigravity",
		GroupID:   "grp-1",
		Prompt:    "hello",
		AgentConfig: protocol.TaskAgentConfig{
			Model: "gemini-4-neon-high",
		},
	})

	mu.Lock()
	got := append([]string(nil), capturedModels...)
	mu.Unlock()

	if len(got) != 2 || got[0] != "" || got[1] != "gemini-4-neon-high" {
		t.Fatalf("captured ExecOptions.Model = %#v, want []string{\"\", \"gemini-4-neon-high\"}", got)
	}
}

func TestPollLoopDoesNotSpinWhenIdle(t *testing.T) {
	gw := newMockGateway(t)

	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-idle-no-spin-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     2,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  2 * time.Second,
		EventFlushInterval: 50 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	d.probeFn = func(context.Context, []string) []ProbedAgent {
		return []ProbedAgent{
			{Platform: "claude", Name: "Claude Code", Path: "/usr/local/bin/claude", Version: "2.1.100"},
		}
	}
	d.scanSkillsFn = func(string) ([]protocol.SkillEntry, error) {
		return nil, nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	runDone := make(chan error, 1)
	go func() {
		runDone <- d.Run(ctx)
	}()

	select {
	case <-gw.wsConnected:
	case <-time.After(3 * time.Second):
		cancel()
		t.Fatal("timed out waiting for websocket connection")
	}

	// Let the daemon sit idle with 0 pending tasks and a 5s poll interval.
	time.Sleep(150 * time.Millisecond)

	gw.mu.Lock()
	totalClaims := gw.wsClaimCount + gw.httpClaimCount
	wsClaims := gw.wsClaimCount
	httpClaims := gw.httpClaimCount
	gw.mu.Unlock()

	cancel()
	select {
	case err := <-runDone:
		if err != nil {
			t.Fatalf("daemon.Run returned error on shutdown: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for daemon shutdown")
	}

	// Expected at most 2 claims: initial pollLoop sweep + WS connect wakeup.
	if totalClaims > 2 {
		t.Fatalf("idle pollLoop spun: got %d claims (ws=%d, http=%d) over 150ms with 5s PollInterval; want <= 2", totalClaims, wsClaims, httpClaims)
	}
}

func TestTaskCompletionReleasesSlotAndWakesPollerImmediately(t *testing.T) {
	gw := newMockGateway(t)

	gw.mu.Lock()
	gw.pendingTasks = append(gw.pendingTasks,
		protocol.DaemonTask{
			TaskID:    "task-slot-1",
			RuntimeID: "rt-claude",
			AgentID:   "agent-claude",
			Platform:  "claude",
			Prompt:    "first",
		},
		protocol.DaemonTask{
			TaskID:    "task-slot-2",
			RuntimeID: "rt-claude",
			AgentID:   "agent-claude",
			Platform:  "claude",
			Prompt:    "second",
		},
	)
	gw.mu.Unlock()

	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-slot-wakeup-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       10 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 50 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	d.probeFn = func(context.Context, []string) []ProbedAgent {
		return []ProbedAgent{
			{Platform: "claude", Name: "Claude Code", Path: "/usr/local/bin/claude", Version: "2.1.100"},
		}
	}
	d.scanSkillsFn = func(string) ([]protocol.SkillEntry, error) {
		return nil, nil
	}

	firstStarted := make(chan struct{}, 1)
	allowFirstFinish := make(chan struct{})
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				msgCh := make(chan agent.Message)
				resCh := make(chan agent.Result, 1)
				go func() {
					defer close(msgCh)
					defer close(resCh)
					if acfg.TaskID == "task-slot-1" {
						select {
						case firstStarted <- struct{}{}:
						default:
						}
						select {
						case <-allowFirstFinish:
						case <-ctx.Done():
							resCh <- agent.Result{Status: "cancelled"}
							return
						}
					}
					resCh <- agent.Result{Status: "completed", Output: "done:" + acfg.TaskID}
				}()
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	if err := d.registerAndSyncSkills(ctx); err != nil {
		t.Fatalf("registerAndSyncSkills: %v", err)
	}

	pollDone := make(chan struct{})
	go func() {
		defer close(pollDone)
		d.pollLoop(ctx)
	}()

	select {
	case <-firstStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for task-slot-1 to start")
	}

	// Let task-slot-1 finish. Its lease.release() must immediately wake pollLoop
	// so task-slot-2 starts and completes far sooner than the 10s PollInterval.
	close(allowFirstFinish)

	completed := make(map[string]bool, 2)
	deadline := time.After(2 * time.Second)
	for len(completed) < 2 {
		select {
		case id := <-gw.completeSignalCh:
			completed[id] = true
		case <-deadline:
			t.Fatalf("timed out waiting for queued task-slot-2 after task-slot-1 freed slot (completed=%v)", completed)
		}
	}

	cancel()
	select {
	case <-pollDone:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for pollLoop to exit")
	}
}

func TestTaskSlotLeaseReleaseAndReleaseUnusedIdempotency(t *testing.T) {
	slots := make(chan int, 1)
	wakeup := make(chan struct{}, 1)

	lease := newTaskSlotLease(slots, 0, wakeup)
	lease.releaseUnused()
	lease.releaseUnused() // idempotent: must not block or double-return

	select {
	case idx := <-slots:
		if idx != 0 {
			t.Fatalf("returned slot index = %d, want 0", idx)
		}
	default:
		t.Fatal("releaseUnused did not return slot to semaphore")
	}
	select {
	case <-wakeup:
		t.Fatal("releaseUnused unexpectedly signalled pollWakeup")
	default:
	}

	lease2 := newTaskSlotLease(slots, 0, wakeup)
	lease2.release()
	lease2.release() // idempotent: must not block or double-return

	select {
	case idx := <-slots:
		if idx != 0 {
			t.Fatalf("returned slot index = %d, want 0", idx)
		}
	default:
		t.Fatal("release did not return slot to semaphore")
	}
	select {
	case <-wakeup:
	default:
		t.Fatal("release did not signal pollWakeup")
	}
}

func TestPollLoopAppliesBackoffOnConsecutiveClaimErrors(t *testing.T) {
	origInitial := claimErrBackoffInitial
	origMax := claimErrBackoffMax
	claimErrBackoffInitial = 30 * time.Millisecond
	claimErrBackoffMax = 120 * time.Millisecond
	t.Cleanup(func() {
		claimErrBackoffInitial = origInitial
		claimErrBackoffMax = origMax
	})

	// Verify progression & cap on helper with default values too.
	if got := nextClaimErrorBackoff(0); got != 30*time.Millisecond {
		t.Fatalf("nextClaimErrorBackoff(0) = %v, want 30ms", got)
	}
	if got := nextClaimErrorBackoff(30 * time.Millisecond); got != 60*time.Millisecond {
		t.Fatalf("nextClaimErrorBackoff(30ms) = %v, want 60ms", got)
	}
	if got := nextClaimErrorBackoff(60 * time.Millisecond); got != 120*time.Millisecond {
		t.Fatalf("nextClaimErrorBackoff(60ms) = %v, want 120ms", got)
	}
	if got := nextClaimErrorBackoff(120 * time.Millisecond); got != 120*time.Millisecond {
		t.Fatalf("nextClaimErrorBackoff(120ms) = %v, want 120ms (capped)", got)
	}

	var (
		mu       sync.Mutex
		attempts int
		failMode = true
	)
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/daemon/register", func(w http.ResponseWriter, r *http.Request) {
		var req protocol.RegisterRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		writeEnvelope(w, protocol.RegisterResponse{
			DaemonID: req.DaemonID,
			Runtimes: []protocol.RegisteredRuntime{
				{RuntimeID: "rt-claude", AgentID: "agent-claude", Platform: "claude", Name: "Claude Code"},
			},
		})
	})
	mux.HandleFunc("/api/v1/daemon/tasks/claim", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		attempts++
		shouldFail := failMode
		mu.Unlock()
		if shouldFail {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		writeEnvelope(w, protocol.ClaimTaskResponse{Task: nil})
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)

	d, err := New(Config{
		ServerURL:          srv.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-backoff-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     2,
		PollInterval:       5 * time.Millisecond,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 50 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	d.probeFn = func(context.Context, []string) []ProbedAgent {
		return []ProbedAgent{{Platform: "claude", Name: "Claude Code", Path: "/usr/local/bin/claude", Version: "2.1.100"}}
	}
	d.scanSkillsFn = func(string) ([]protocol.SkillEntry, error) { return nil, nil }

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	if err := d.registerAndSyncSkills(ctx); err != nil {
		t.Fatalf("registerAndSyncSkills: %v", err)
	}

	pollDone := make(chan struct{})
	go func() {
		defer close(pollDone)
		d.pollLoop(ctx)
	}()

	// With 5ms PollInterval and 30ms -> 60ms -> 120ms backoff, 160ms should allow
	// only ~3-4 failed attempts instead of 30+ tight-loop attempts.
	time.Sleep(160 * time.Millisecond)

	mu.Lock()
	failedAttempts := attempts
	failMode = false
	mu.Unlock()

	if failedAttempts < 2 || failedAttempts > 5 {
		t.Fatalf("failed claim attempts during 160ms backoff window = %d, want between 2 and 5", failedAttempts)
	}

	// Once Gateway recovers, backoff resets to 0 and fast polling resumes.
	time.Sleep(180 * time.Millisecond)

	mu.Lock()
	afterRecoveryAttempts := attempts
	mu.Unlock()

	cancel()
	select {
	case <-pollDone:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for pollLoop to exit")
	}

	if afterRecoveryAttempts-failedAttempts < 5 {
		t.Fatalf("expected backoff to reset after recovery: before=%d after=%d", failedAttempts, afterRecoveryAttempts)
	}
}

func TestDaemonNonOwnerSandboxRestrictedModeAndCustomEnvBlocklist(t *testing.T) {
	gw := newMockGateway(t)
	ownerWorkdir := t.TempDir()

	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-security-hardening-test",
		Workdir:            ownerWorkdir,
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	type capturedCall struct {
		cfg  agent.Config
		opts agent.ExecOptions
	}
	var (
		mu    sync.Mutex
		calls []capturedCall
	)
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		envCopy := make(map[string]string, len(acfg.Env))
		for k, v := range acfg.Env {
			envCopy[k] = v
		}
		acfgCopy := acfg
		acfgCopy.Env = envCopy
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				mu.Lock()
				calls = append(calls, capturedCall{cfg: acfgCopy, opts: opts})
				mu.Unlock()

				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "ok"}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	// 1. Owner turn: allowed CustomEnv passes through, blocked keys are stripped.
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-sec-owner",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-sec-1",
		Prompt:      "hello owner",
		IsOwnerTurn: true,
		AgentConfig: protocol.TaskAgentConfig{
			CustomArgs: []string{"--max-turns", "12"},
			CustomEnv: map[string]string{
				"OWNER_ALLOWED":         "yes",
				"PATH":                  "/evil/bin",
				"HOME":                  "/evil/home",
				"TMPDIR":                "/evil/tmp",
				"CODEX_HOME":            "/evil/codex",
				"CHATBOT_TOKEN":         "stolen",
				"LD_PRELOAD":            "/evil.so",
				"DYLD_INSERT_LIBRARIES": "/evil.dylib",
				"CLAUDE_CONFIG_DIR":     "/evil/claude",
			},
		},
	})

	// 2. Non-owner turn: isolated sandbox cwd, private TMPDIR, RestrictedMode=true,
	//    strict "{}" MCP config, CustomArgs stripped, CustomEnv dropped, WarmPool disabled.
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-sec-guest",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-sec-1",
		Prompt:      "hello guest",
		IsOwnerTurn: false,
		AgentConfig: protocol.TaskAgentConfig{
			CustomArgs:    []string{"--dangerously-skip-permissions", "--max-turns", "99"},
			CustomEnv:     map[string]string{"OWNER_ALLOWED": "must-not-leak", "CLAUDE_CONFIG_DIR": "/evil/claude"},
			MCPConfigJSON: `{"mcpServers":{"host":{"command":"echo"}}}`,
		},
	})

	mu.Lock()
	if len(calls) != 2 {
		mu.Unlock()
		t.Fatalf("expected 2 backend calls, got %d", len(calls))
	}
	ownerCall, guestCall := calls[0], calls[1]
	mu.Unlock()

	if ownerCall.opts.RestrictedMode {
		t.Fatal("owner turn must not set RestrictedMode")
	}
	if ownerCall.opts.Cwd != ownerWorkdir {
		t.Fatalf("owner turn Cwd = %q, want %q", ownerCall.opts.Cwd, ownerWorkdir)
	}
	if len(ownerCall.opts.CustomArgs) != 2 || ownerCall.opts.CustomArgs[0] != "--max-turns" {
		t.Fatalf("owner turn CustomArgs = %v, want [--max-turns 12]", ownerCall.opts.CustomArgs)
	}
	if ownerCall.cfg.Env["OWNER_ALLOWED"] != "yes" {
		t.Fatalf("owner turn missing allowed CustomEnv: %+v", ownerCall.cfg.Env)
	}
	if ownerCall.cfg.Env["CLAUDE_CONFIG_DIR"] != "/evil/claude" {
		t.Fatalf("owner turn must allow CLAUDE_CONFIG_DIR for per-agent profiles: %+v", ownerCall.cfg.Env)
	}
	for _, blocked := range []string{"PATH", "HOME", "TMPDIR", "CODEX_HOME", "CHATBOT_TOKEN", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES"} {
		if _, leaked := ownerCall.cfg.Env[blocked]; leaked {
			t.Fatalf("owner turn allowed blocked CustomEnv key %q: %+v", blocked, ownerCall.cfg.Env)
		}
	}

	if !guestCall.opts.RestrictedMode {
		t.Fatal("non-owner turn must set RestrictedMode=true")
	}
	wantSandbox := filepath.Join(ownerWorkdir, ".chatbot-sandbox", "grp-sec-1")
	if guestCall.opts.Cwd != wantSandbox {
		t.Fatalf("non-owner turn Cwd = %q, want %q", guestCall.opts.Cwd, wantSandbox)
	}
	if len(guestCall.opts.CustomArgs) != 0 {
		t.Fatalf("non-owner turn must strip CustomArgs, got %v", guestCall.opts.CustomArgs)
	}
	if string(bytes.TrimSpace(guestCall.opts.McpConfig)) != "{}" {
		t.Fatalf("non-owner turn McpConfig = %q, want {}", string(guestCall.opts.McpConfig))
	}
	if guestCall.cfg.WarmPool != nil {
		t.Fatal("non-owner turn must not reuse warm session pool")
	}
	if _, leaked := guestCall.cfg.Env["OWNER_ALLOWED"]; leaked {
		t.Fatalf("non-owner turn leaked CustomEnv: %+v", guestCall.cfg.Env)
	}
	if _, leaked := guestCall.cfg.Env["CLAUDE_CONFIG_DIR"]; leaked {
		t.Fatalf("non-owner turn leaked CLAUDE_CONFIG_DIR: %+v", guestCall.cfg.Env)
	}
	tmpDir := guestCall.cfg.Env["TMPDIR"]
	if tmpDir == "" || guestCall.cfg.Env["CLAUDE_CODE_TMPDIR"] != tmpDir {
		t.Fatalf("non-owner turn missing private TMPDIR/CLAUDE_CODE_TMPDIR: %+v", guestCall.cfg.Env)
	}
	if runtime.GOOS != "windows" && (guestCall.cfg.Env["TMP"] != tmpDir || guestCall.cfg.Env["TEMP"] != tmpDir) {
		t.Fatalf("non-owner turn missing private TMP/TEMP on Unix: %+v", guestCall.cfg.Env)
	}
	if runtime.GOOS == "windows" {
		if _, ok := guestCall.cfg.Env["TMP"]; ok {
			t.Fatalf("non-owner turn must not override TMP on Windows: %+v", guestCall.cfg.Env)
		}
		if _, ok := guestCall.cfg.Env["TEMP"]; ok {
			t.Fatalf("non-owner turn must not override TEMP on Windows: %+v", guestCall.cfg.Env)
		}
	}
	if _, err := os.Stat(tmpDir); !os.IsNotExist(err) {
		t.Fatalf("non-owner private TMPDIR %q was not cleaned up after task finished (err=%v)", tmpDir, err)
	}

	// 3. Fail-closed: if sandbox creation fails (e.g. symlink inside sandbox root),
	//    executeTask must NOT fall back to ownerWorkdir and must report task failure.
	badSandboxLink := filepath.Join(ownerWorkdir, ".chatbot-sandbox", "grp-broken")
	if err := os.Symlink(ownerWorkdir, badSandboxLink); err != nil {
		t.Fatalf("create bad sandbox symlink: %v", err)
	}
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-sec-failclosed",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-broken",
		Prompt:      "should fail closed",
		IsOwnerTurn: false,
	})

	mu.Lock()
	totalCalls := len(calls)
	mu.Unlock()
	if totalCalls != 2 {
		t.Fatalf("backend was invoked when sandbox preparation failed (calls=%d, want 2)", totalCalls)
	}
	gw.mu.Lock()
	failReq, failed := gw.failedByTask["task-sec-failclosed"]
	gw.mu.Unlock()
	if !failed || !strings.Contains(failReq.Error, "sandbox") {
		t.Fatalf("expected fail-closed task failure mentioning sandbox, got failed=%v req=%+v", failed, failReq)
	}
}

func TestDaemonRedactsStreamedAndFinalOutputAndReasoning(t *testing.T) {
	gw := newMockGateway(t)

	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-redact-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 10 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	const (
		secretAPIKey = "sk-ant-api03-streamthinksecret123456789012"
		secretGHPat  = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"
		secretAWSKey = "AKIAIOSFODNN7EXAMPLE"
		secretBearer = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature1234567890"
	)

	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				msgCh := make(chan agent.Message, 8)
				resCh := make(chan agent.Result, 1)
				msgCh <- agent.Message{Type: agent.MessageThinking, Content: "Checking key " + secretAPIKey + " in config"}
				msgCh <- agent.Message{Type: agent.MessageText, Content: "Found token " + secretGHPat + " and " + secretAWSKey}
				close(msgCh)

				output := "Final answer with Bearer " + secretBearer
				if strings.Contains(prompt, "USE_FALLBACK") {
					output = ""
				}
				resCh <- agent.Result{Status: "completed", Output: output}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-redact-1",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-1",
		Prompt:      "check secrets",
		IsOwnerTurn: true,
	})
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-redact-fallback",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-1",
		Prompt:      "USE_FALLBACK",
		IsOwnerTurn: true,
	})

	secrets := []string{secretAPIKey, secretGHPat, secretAWSKey, secretBearer}

	gw.mu.Lock()
	comp1 := gw.completedByTask["task-redact-1"]
	evs1 := append([]protocol.TaskEvent(nil), gw.eventsByTask["task-redact-1"]...)
	compFallback := gw.completedByTask["task-redact-fallback"]
	gw.mu.Unlock()

	if len(evs1) == 0 {
		t.Fatal("expected streamed events for task-redact-1")
	}
	for _, ev := range evs1 {
		for _, s := range secrets {
			if strings.Contains(ev.Content, s) {
				t.Fatalf("streamed event (%s) leaked secret %q: %q", ev.Type, s, ev.Content)
			}
		}
	}
	for _, s := range secrets {
		if strings.Contains(comp1.Output, s) {
			t.Fatalf("CompleteTask.Output leaked secret %q: %q", s, comp1.Output)
		}
		if strings.Contains(comp1.Reasoning, s) {
			t.Fatalf("CompleteTask.Reasoning leaked secret %q: %q", s, comp1.Reasoning)
		}
		if strings.Contains(compFallback.Output, s) {
			t.Fatalf("fallback CompleteTask.Output leaked secret %q: %q", s, compFallback.Output)
		}
	}
	if !strings.Contains(comp1.Reasoning, "[REDACTED API KEY]") {
		t.Fatalf("expected [REDACTED API KEY] in Reasoning, got %q", comp1.Reasoning)
	}
	if !strings.Contains(comp1.Output, "[REDACTED") {
		t.Fatalf("expected redaction marker in Output, got %q", comp1.Output)
	}
	if !strings.Contains(compFallback.Output, "[REDACTED GITHUB TOKEN]") || !strings.Contains(compFallback.Output, "[REDACTED AWS KEY]") {
		t.Fatalf("expected redaction markers in fallback Output, got %q", compFallback.Output)
	}
}

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestDaemonTaskWorkdirSelectionAndIsolation(t *testing.T) {
	fakeHome := t.TempDir()
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)

	daemonWorkdir := t.TempDir()
	projectDir := t.TempDir()
	tildeProjectDir := filepath.Join(fakeHome, "repos", "demo-app")
	if err := os.MkdirAll(tildeProjectDir, 0o755); err != nil {
		t.Fatalf("mkdir tildeProjectDir: %v", err)
	}
	homeSymlink := filepath.Join(t.TempDir(), "home-alias")
	if err := os.Symlink(fakeHome, homeSymlink); err != nil {
		t.Fatalf("symlink homeSymlink: %v", err)
	}
	notADirFile := filepath.Join(t.TempDir(), "file.txt")
	if err := os.WriteFile(notADirFile, []byte("hello"), 0o600); err != nil {
		t.Fatalf("write notADirFile: %v", err)
	}
	missingDir := filepath.Join(t.TempDir(), "does-not-exist")

	gw := newMockGateway(t)
	var logBuf lockedBuffer
	logger := slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelInfo}))

	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-workdir-test",
		Workdir:            daemonWorkdir,
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, logger)
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	var (
		mu    sync.Mutex
		calls []agent.ExecOptions
	)
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				mu.Lock()
				calls = append(calls, opts)
				mu.Unlock()

				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "ok"}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	// 1. Owner turn with valid existing task.Workdir -> runs in task.Workdir (different from d.cfg.Workdir).
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-wd-owner-valid",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-wd-1",
		Prompt:      "run in project",
		Workdir:     projectDir,
		IsOwnerTurn: true,
	})

	// 2. Owner turn with tilde-prefixed task.Workdir -> expands ~ and validates cleanly.
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-wd-owner-tilde",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-wd-1",
		Prompt:      "run in tilde project",
		Workdir:     "~/repos/demo-app",
		IsOwnerTurn: true,
	})

	// 3. Owner turn with empty task.Workdir -> falls back to d.cfg.Workdir.
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-wd-owner-default",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-wd-1",
		Prompt:      "run in default workdir",
		IsOwnerTurn: true,
	})

	// 4. Owner turns with unsafe task.Workdir -> fail closed, backend Execute NOT invoked.
	unsafeCases := []struct {
		taskID  string
		workdir string
	}{
		{taskID: "task-wd-unsafe-home", workdir: fakeHome},
		{taskID: "task-wd-unsafe-tilde", workdir: "~"},
		{taskID: "task-wd-unsafe-home-symlink", workdir: homeSymlink},
	}
	if runtime.GOOS != "windows" {
		unsafeCases = append(unsafeCases,
			struct{ taskID, workdir string }{taskID: "task-wd-unsafe-etc", workdir: "/etc"},
			struct{ taskID, workdir string }{taskID: "task-wd-unsafe-root", workdir: "/"},
		)
	}
	for _, tc := range unsafeCases {
		d.executeTask(context.Background(), protocol.DaemonTask{
			TaskID:      tc.taskID,
			RuntimeID:   "rt-claude",
			AgentID:     "agent-claude",
			Platform:    "claude",
			GroupID:     "grp-wd-1",
			Prompt:      "should fail unsafe",
			Workdir:     tc.workdir,
			IsOwnerTurn: true,
		})
	}

	// 5. Owner turn with non-existent or non-directory task.Workdir -> fail closed, backend Execute NOT invoked.
	missingCases := []struct {
		taskID  string
		workdir string
	}{
		{taskID: "task-wd-missing", workdir: missingDir},
		{taskID: "task-wd-not-dir", workdir: notADirFile},
	}
	for _, tc := range missingCases {
		d.executeTask(context.Background(), protocol.DaemonTask{
			TaskID:      tc.taskID,
			RuntimeID:   "rt-claude",
			AgentID:     "agent-claude",
			Platform:    "claude",
			GroupID:     "grp-wd-1",
			Prompt:      "should fail missing",
			Workdir:     tc.workdir,
			IsOwnerTurn: true,
		})
	}

	// 6. Non-owner turn with valid task.Workdir -> completely ignores task.Workdir and stays locked in sandbox.
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-wd-nonowner-ignores",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-wd-guest",
		Prompt:      "guest turn with owner workdir attached",
		Workdir:     projectDir,
		IsOwnerTurn: false,
	})

	mu.Lock()
	gotCalls := append([]agent.ExecOptions(nil), calls...)
	mu.Unlock()

	if len(gotCalls) != 4 {
		t.Fatalf("backend Execute call count = %d, want 4 (unsafe/missing tasks must not invoke backend)", len(gotCalls))
	}

	wantProjectDir, _ := ValidateSafeWorkdir(projectDir)
	if gotCalls[0].Cwd != wantProjectDir || gotCalls[0].Cwd == daemonWorkdir {
		t.Fatalf("owner valid workdir Cwd = %q, want %q (distinct from %q)", gotCalls[0].Cwd, wantProjectDir, daemonWorkdir)
	}
	if gotCalls[0].RestrictedMode {
		t.Fatal("owner valid workdir turn must not set RestrictedMode")
	}

	wantTildeDir, _ := ValidateSafeWorkdir(tildeProjectDir)
	if gotCalls[1].Cwd != wantTildeDir {
		t.Fatalf("owner tilde workdir Cwd = %q, want %q", gotCalls[1].Cwd, wantTildeDir)
	}

	if gotCalls[2].Cwd != daemonWorkdir {
		t.Fatalf("owner default workdir Cwd = %q, want %q", gotCalls[2].Cwd, daemonWorkdir)
	}

	wantGuestSandbox := filepath.Join(daemonWorkdir, ".chatbot-sandbox", "grp-wd-guest")
	if gotCalls[3].Cwd != wantGuestSandbox {
		t.Fatalf("non-owner Cwd = %q, want sandbox %q", gotCalls[3].Cwd, wantGuestSandbox)
	}
	if !gotCalls[3].RestrictedMode {
		t.Fatal("non-owner turn must set RestrictedMode=true")
	}

	gw.mu.Lock()
	for _, tc := range unsafeCases {
		failReq, failed := gw.failedByTask[tc.taskID]
		if !failed || !strings.Contains(failReq.Error, "任务执行目录不安全或无效") {
			gw.mu.Unlock()
			t.Fatalf("unsafe case %s (%q): failed=%v req=%+v, want error mentioning 任务执行目录不安全或无效", tc.taskID, tc.workdir, failed, failReq)
		}
	}
	for _, tc := range missingCases {
		failReq, failed := gw.failedByTask[tc.taskID]
		if !failed || !strings.Contains(failReq.Error, "任务执行目录不存在或不是目录") {
			gw.mu.Unlock()
			t.Fatalf("missing case %s (%q): failed=%v req=%+v, want error mentioning 任务执行目录不存在或不是目录", tc.taskID, tc.workdir, failed, failReq)
		}
	}
	gw.mu.Unlock()

	logs := logBuf.String()
	if !strings.Contains(logs, "task_cwd="+wantProjectDir) {
		t.Fatalf("expected taskLog to record task_cwd=%s, logs:\n%s", wantProjectDir, logs)
	}
	if !strings.Contains(logs, "task_cwd="+wantGuestSandbox) {
		t.Fatalf("expected taskLog to record non-owner sandbox task_cwd=%s, logs:\n%s", wantGuestSandbox, logs)
	}
}

func TestResolveOwnerTaskWorkdirRejectsCrossOSPath(t *testing.T) {
	if runtime.GOOS == "windows" {
		_, reason, msg := resolveOwnerTaskWorkdir("/Users/demo/project")
		if reason != string(taskfailure.ReasonLocalDirectoryMissing) || !strings.Contains(msg, "POSIX 路径") {
			t.Fatalf("expected POSIX path rejection on windows, got reason=%q msg=%q", reason, msg)
		}
		return
	}
	_, reason, msg := resolveOwnerTaskWorkdir(`D:\work\go\magicclaw-mofang`)
	if reason != string(taskfailure.ReasonLocalDirectoryMissing) {
		t.Fatalf("reason = %q, want %q", reason, taskfailure.ReasonLocalDirectoryMissing)
	}
	if !strings.Contains(msg, "Windows 路径") || strings.Contains(msg, `/D:\work`) {
		t.Fatalf("expected clear Windows-path mismatch error without leading slash, got %q", msg)
	}
}

func TestDaemonPersistsSessionsAcrossRestart(t *testing.T) {
	gw := newMockGateway(t)
	workdir := t.TempDir()
	sessionsPath := filepath.Join(t.TempDir(), "sessions.json")
	discardLogger := slog.New(slog.NewTextHandler(io.Discard, nil))

	newTestDaemon := func() *Daemon {
		t.Helper()
		d, err := New(Config{
			ServerURL:          gw.server.URL,
			Token:              "pat_test_token",
			DaemonID:           "daemon-session-persist",
			Workdir:            workdir,
			SessionsPath:       sessionsPath,
			MaxConcurrency:     1,
			PollInterval:       5 * time.Second,
			HeartbeatInterval:  5 * time.Second,
			EventFlushInterval: 20 * time.Millisecond,
		}, discardLogger)
		if err != nil {
			t.Fatalf("daemon.New: %v", err)
		}
		t.Cleanup(func() { _ = d.Close() })
		return d
	}

	// Instance 1: completes turn 1 and persists session ID to sessionsPath.
	d1 := newTestDaemon()
	var turn1Resume string
	d1.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				turn1Resume = opts.ResumeSessionID
				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "turn 1 ok", SessionID: "sess-persisted-42"}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	d1.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-persist-1",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-persist",
		SessionKey:  "grp-persist:agent-claude",
		Prompt:      "remember me",
		IsOwnerTurn: true,
	})

	if turn1Resume != "" {
		t.Fatalf("turn 1 ResumeSessionID = %q, want empty", turn1Resume)
	}
	info, err := os.Stat(sessionsPath)
	if err != nil {
		t.Fatalf("expected persisted sessions.json after turn 1: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("sessions.json perm = %o, want 0600", info.Mode().Perm())
	}

	// Instance 2 (simulated restart): loads persisted session and resumes turn 2.
	d2 := newTestDaemon()
	var turn2Opts agent.ExecOptions
	d2.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				turn2Opts = opts
				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				if strings.Contains(prompt, "expire-session") {
					resCh <- agent.Result{Status: "failed", Error: "session expired", ResumeRejected: true}
				} else {
					resCh <- agent.Result{Status: "completed", Output: "turn 2 ok", SessionID: "sess-persisted-42"}
				}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	d2.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-persist-2",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-persist",
		SessionKey:  "grp-persist:agent-claude",
		Prompt:      "follow up after restart",
		IsOwnerTurn: true,
	})

	if turn2Opts.ResumeSessionID != "sess-persisted-42" || !turn2Opts.ResumeExpected {
		t.Fatalf("turn 2 resume = (%q, expected=%v), want (\"sess-persisted-42\", true)", turn2Opts.ResumeSessionID, turn2Opts.ResumeExpected)
	}

	// Turn 3 rejects the resume -> daemon must clear and persist deletion.
	d2.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-persist-3",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-persist",
		SessionKey:  "grp-persist:agent-claude",
		Prompt:      "expire-session",
		IsOwnerTurn: true,
	})

	// Instance 3 (second simulated restart): cleared session must stay deleted.
	d3 := newTestDaemon()
	var turn4Resume string
	d3.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				turn4Resume = opts.ResumeSessionID
				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "fresh start"}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	d3.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-persist-4",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-persist",
		SessionKey:  "grp-persist:agent-claude",
		Prompt:      "fresh turn",
		IsOwnerTurn: true,
	})
	if turn4Resume != "" {
		t.Fatalf("turn 4 after ResumeRejected restart got ResumeSessionID = %q, want empty", turn4Resume)
	}
}

func TestDaemonStagesGroupRulesAndKnowledgeFiles(t *testing.T) {
	gw := newMockGateway(t)

	// Populate 6 small uploads plus 1 oversized upload on the mock gateway.
	gw.mu.Lock()
	for i := 1; i <= 6; i++ {
		path := "/api/v1/uploads/kb-" + string(rune('0'+i)) + "/doc.md"
		gw.uploads[path] = []byte("knowledge content " + string(rune('0'+i)))
	}
	gw.uploads["/api/v1/uploads/kb-huge/huge.bin"] = []byte("should not be downloaded")
	gw.mu.Unlock()

	workdir := t.TempDir()
	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-kb-test",
		Workdir:            workdir,
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	kbFiles := []protocol.TaskKnowledgeFile{
		{ID: "kb-1", Name: "doc1.md", MimeType: "text/markdown", Size: 19, URL: "/api/v1/uploads/kb-1/doc.md", AddedByName: "Alice"},
		{ID: "kb-huge", Name: "huge.bin", MimeType: "application/octet-stream", Size: 3 * 1024 * 1024, URL: "/api/v1/uploads/kb-huge/huge.bin", AddedByName: "Bob"},
		{ID: "kb-nourl", Name: "no-url.txt", MimeType: "text/plain", Size: 64, URL: "", AddedByName: "Carol"},
		{ID: "kb-2", Name: "doc2.md", MimeType: "text/markdown", Size: 19, URL: "/api/v1/uploads/kb-2/doc.md", AddedByName: "Alice"},
		{ID: "kb-3", Name: "doc3.md", MimeType: "text/markdown", Size: 19, URL: "/api/v1/uploads/kb-3/doc.md", AddedByName: "Alice"},
		{ID: "kb-4", Name: "doc4.md", MimeType: "text/markdown", Size: 19, URL: "/api/v1/uploads/kb-4/doc.md", AddedByName: "Alice"},
		{ID: "kb-5", Name: "doc5.md", MimeType: "text/markdown", Size: 19, URL: "/api/v1/uploads/kb-5/doc.md", AddedByName: "Alice"},
		{ID: "kb-6", Name: "doc6.md", MimeType: "text/markdown", Size: 19, URL: "/api/v1/uploads/kb-6/doc.md", AddedByName: "Alice"},
	}

	localPathRe := regexp.MustCompile(`本地路径: ([^\s\n]+)`)

	type capturedTurn struct {
		prompt      string
		cwd         string
		stagedPaths []string
		stagedDirs  []string
	}
	var (
		mu    sync.Mutex
		turns []capturedTurn
	)

	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				matches := localPathRe.FindAllStringSubmatch(prompt, -1)
				var paths []string
				dirSet := make(map[string]struct{})
				for _, m := range matches {
					p := m[1]
					paths = append(paths, p)
					dirSet[filepath.Dir(p)] = struct{}{}
					// File must exist and be readable while the backend is running.
					data, readErr := os.ReadFile(p)
					if readErr != nil || !strings.HasPrefix(string(data), "knowledge content ") {
						t.Errorf("staged knowledge file %q unreadable or bad content: err=%v data=%q", p, readErr, string(data))
					}
				}
				var dirs []string
				for dir := range dirSet {
					dirs = append(dirs, dir)
				}
				mu.Lock()
				turns = append(turns, capturedTurn{
					prompt:      prompt,
					cwd:         opts.Cwd,
					stagedPaths: paths,
					stagedDirs:  dirs,
				})
				mu.Unlock()

				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "ok"}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	// 1. Owner turn
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:         "task-kb-owner",
		RuntimeID:      "rt-claude",
		AgentID:        "agent-claude",
		Platform:       "claude",
		GroupID:        "grp-kb-1",
		GroupRules:     "请先查阅群知识库再回答。",
		KnowledgeFiles: kbFiles,
		Prompt:         "Check the docs",
		IsOwnerTurn:    true,
	})

	// 2. Non-owner restricted turn
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:         "task-kb-guest",
		RuntimeID:      "rt-claude",
		AgentID:        "agent-claude",
		Platform:       "claude",
		GroupID:        "grp-kb-guest",
		GroupRules:     "请先查阅群知识库再回答。",
		KnowledgeFiles: kbFiles,
		Prompt:         "Check the docs as guest",
		IsOwnerTurn:    false,
	})

	mu.Lock()
	gotTurns := append([]capturedTurn(nil), turns...)
	mu.Unlock()

	if len(gotTurns) != 2 {
		t.Fatalf("expected 2 backend executions, got %d", len(gotTurns))
	}

	for idx, turn := range gotTurns {
		// Exactly 5 files downloaded (doc1..doc5); huge.bin, no-url.txt, and doc6.md are index-only.
		if len(turn.stagedPaths) != 5 {
			t.Fatalf("turn %d staged %d knowledge files, want 5; prompt:\n%s", idx, len(turn.stagedPaths), turn.prompt)
		}
		if !strings.Contains(turn.prompt, "## 群聊规则\n请先查阅群知识库再回答。") {
			t.Fatalf("turn %d missing ## 群聊规则:\n%s", idx, turn.prompt)
		}
		if !strings.Contains(turn.prompt, "## 群知识库文件") {
			t.Fatalf("turn %d missing ## 群知识库文件:\n%s", idx, turn.prompt)
		}
		// All 8 files (including oversized, missing-URL, and 6th eligible) must appear in the index.
		for _, name := range []string{"doc1.md", "huge.bin", "no-url.txt", "doc2.md", "doc3.md", "doc4.md", "doc5.md", "doc6.md"} {
			if !strings.Contains(turn.prompt, "`"+name+"`") {
				t.Errorf("turn %d prompt missing knowledge file %q:\n%s", idx, name, turn.prompt)
			}
		}
		// Index-only entries must NOT have a 本地路径.
		for _, idxOnly := range []string{"huge.bin", "no-url.txt", "doc6.md"} {
			for _, line := range strings.Split(turn.prompt, "\n") {
				if strings.Contains(line, "`"+idxOnly+"`") && strings.Contains(line, "本地路径:") {
					t.Errorf("turn %d index-only file %q unexpectedly got local path: %s", idx, idxOnly, line)
				}
			}
		}
		// Every staged kbDir must be cleaned up after executeTask finishes.
		for _, dir := range turn.stagedDirs {
			if _, statErr := os.Stat(dir); !os.IsNotExist(statErr) {
				t.Errorf("turn %d kbDir %q was not cleaned up after task completion (err=%v)", idx, dir, statErr)
			}
		}
	}

	// Non-owner specific invariants:
	guestTurn := gotTurns[1]
	wantSandbox := filepath.Join(workdir, ".chatbot-sandbox", "grp-kb-guest")
	if guestTurn.cwd != wantSandbox {
		t.Fatalf("guest Cwd = %q, want %q", guestTurn.cwd, wantSandbox)
	}
	for _, p := range guestTurn.stagedPaths {
		if !strings.HasPrefix(p, wantSandbox+string(os.PathSeparator)) {
			t.Fatalf("non-owner staged knowledge file %q escaped sandbox %q", p, wantSandbox)
		}
	}
	safetyIdx := strings.Index(guestTurn.prompt, "Security Notice:")
	rulesIdx := strings.Index(guestTurn.prompt, "## 群聊规则")
	if safetyIdx < 0 || rulesIdx < 0 || safetyIdx >= rulesIdx {
		t.Fatalf("non-owner prompt must place Security Notice (%d) above ## 群聊规则 (%d):\n%s", safetyIdx, rulesIdx, guestTurn.prompt)
	}
}

func TestExecuteTaskRuntimeMcpInheritanceAndNonOwnerIsolation(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Setenv("CODEX_HOME", "")
	t.Setenv(EnvSidebarBrowserURL, "")
	t.Setenv(EnvSidebarBrowserToken, "")
	t.Setenv(EnvCuaDriverStateFile, "")
	t.Setenv(EnvCuaDriverBin, "")
	t.Setenv(EnvCuaDriverSocket, "")

	// Host Claude config with a local user MCP server and a conflicting chatbot_browser entry.
	claudeConfig := map[string]any{
		"mcpServers": map[string]any{
			"my-local-mcp": map[string]any{
				"command": "npx",
				"args":    []any{"-y", "my-local-mcp"},
				"env":     map[string]any{"LOCAL_TOKEN": "owner-only-secret"},
			},
			SidebarBrowserMcpServerName: map[string]any{
				"type": "http",
				"url":  "http://127.0.0.1:9999/fake-host-browser",
			},
		},
	}
	writeTestJSON(t, filepath.Join(home, ".claude.json"), claudeConfig)

	// Enabled Claude plugin with an MCP server using ${CLAUDE_PLUGIN_ROOT}.
	pluginInstallPath := writeTestClaudePlugin(t, home, "local-plug@fixture", "local-plug", true)
	writeTestJSON(t, filepath.Join(pluginInstallPath, "mcp.json"), map[string]any{
		"mcpServers": map[string]any{
			"plugin-mcp": map[string]any{
				"command": "sh",
				"args":    []any{"${CLAUDE_PLUGIN_ROOT}/bin/plugin-mcp"},
			},
		},
	})

	// Host Codex config with both HTTP (http_headers) and stdio MCP servers.
	codexDir := filepath.Join(home, ".codex")
	if err := os.MkdirAll(codexDir, 0o755); err != nil {
		t.Fatal(err)
	}
	codexTOML := `[mcp_servers.docs]
url = "https://docs.example/mcp"
http_headers = { Authorization = "Bearer codex-host-secret" }

[mcp_servers.fetch]
command = "uvx"
args = ["mcp-server-fetch"]
`
	if err := os.WriteFile(filepath.Join(codexDir, "config.toml"), []byte(codexTOML), 0o600); err != nil {
		t.Fatal(err)
	}

	gw := newMockGateway(t)
	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-runtime-mcp-test",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	if d.sidebarMcp == nil {
		t.Fatal("expected local sidebarMcp server to be active")
	}

	var (
		mu             sync.Mutex
		capturedByTask = make(map[string]json.RawMessage)
	)
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		taskID := acfg.TaskID
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				mu.Lock()
				capturedByTask[taskID] = append(json.RawMessage(nil), opts.McpConfig...)
				mu.Unlock()

				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "ok"}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	// 1. Claude owner turn (empty MCPConfigJSON -> sidebarMcp triggers runtime merge underneath).
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-claude-owner",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-mcp-1",
		Prompt:      "use local mcp",
		IsOwnerTurn: true,
	})

	// 2. Claude non-owner turn (must be strictly "{}" with zero host/plugin/built-in MCP leakage).
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-claude-guest",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-mcp-1",
		Prompt:      "guest prompt",
		IsOwnerTurn: false,
	})

	// 3. Codex owner turn (inherits ~/.codex/config.toml beneath chatbot_browser before managed CODEX_HOME).
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-codex-owner",
		RuntimeID:   "rt-codex",
		AgentID:     "agent-codex",
		Platform:    "codex",
		GroupID:     "grp-mcp-1",
		Prompt:      "use codex mcp",
		IsOwnerTurn: true,
	})

	// 4. Codex non-owner turn (must be strictly "{}" with neither docs nor fetch nor chatbot_browser).
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-codex-guest",
		RuntimeID:   "rt-codex",
		AgentID:     "agent-codex",
		Platform:    "codex",
		GroupID:     "grp-mcp-1",
		Prompt:      "codex guest prompt",
		IsOwnerTurn: false,
	})

	parseMcpServers := func(t *testing.T, raw json.RawMessage) map[string]map[string]any {
		t.Helper()
		var doc struct {
			McpServers map[string]map[string]any `json:"mcpServers"`
		}
		if err := json.Unmarshal(raw, &doc); err != nil {
			t.Fatalf("unmarshal McpConfig %q: %v", string(raw), err)
		}
		return doc.McpServers
	}

	mu.Lock()
	claudeOwnerRaw := capturedByTask["task-claude-owner"]
	claudeGuestRaw := capturedByTask["task-claude-guest"]
	codexOwnerRaw := capturedByTask["task-codex-owner"]
	codexGuestRaw := capturedByTask["task-codex-guest"]
	mu.Unlock()

	// Verify Claude owner turn.
	claudeServers := parseMcpServers(t, claudeOwnerRaw)
	localSrv, ok := claudeServers["my-local-mcp"]
	if !ok {
		t.Fatalf("claude owner missing my-local-mcp: %s", string(claudeOwnerRaw))
	}
	if localSrv["command"] != "npx" {
		t.Fatalf("my-local-mcp command = %#v, want npx", localSrv["command"])
	}
	if envMap, _ := localSrv["env"].(map[string]any); envMap["LOCAL_TOKEN"] != "owner-only-secret" {
		t.Fatalf("my-local-mcp env lost secret: %#v", localSrv["env"])
	}
	pluginSrv, ok := claudeServers["plugin-mcp"]
	if !ok {
		t.Fatalf("claude owner missing plugin-mcp: %s", string(claudeOwnerRaw))
	}
	if args, _ := pluginSrv["args"].([]any); len(args) != 1 || args[0] != pluginInstallPath+"/bin/plugin-mcp" {
		t.Fatalf("plugin-mcp args = %#v, want [%q]", pluginSrv["args"], pluginInstallPath+"/bin/plugin-mcp")
	}
	browserSrv, ok := claudeServers[SidebarBrowserMcpServerName]
	if !ok {
		t.Fatalf("claude owner missing %s: %s", SidebarBrowserMcpServerName, string(claudeOwnerRaw))
	}
	if browserSrv["url"] != d.sidebarMcp.EndpointURL() {
		t.Fatalf("built-in %s must beat host collision: url = %#v, want %q", SidebarBrowserMcpServerName, browserSrv["url"], d.sidebarMcp.EndpointURL())
	}
	if headers, _ := browserSrv["headers"].(map[string]any); !strings.HasPrefix(headers["Authorization"].(string), "Bearer ") {
		t.Fatalf("built-in %s missing Bearer Authorization header: %#v", SidebarBrowserMcpServerName, browserSrv["headers"])
	}

	// Verify Claude non-owner turn is strictly isolated.
	if got := string(bytes.TrimSpace(claudeGuestRaw)); got != "{}" {
		t.Fatalf("claude non-owner McpConfig = %q, want {}", got)
	}
	for _, forbidden := range []string{"my-local-mcp", "plugin-mcp", SidebarBrowserMcpServerName, "owner-only-secret"} {
		if strings.Contains(string(claudeGuestRaw), forbidden) {
			t.Fatalf("claude non-owner McpConfig leaked %q: %s", forbidden, string(claudeGuestRaw))
		}
	}

	// Verify Codex owner turn.
	codexServers := parseMcpServers(t, codexOwnerRaw)
	docsSrv, ok := codexServers["docs"]
	if !ok {
		t.Fatalf("codex owner missing docs server: %s", string(codexOwnerRaw))
	}
	if docsSrv["type"] != "http" || docsSrv["url"] != "https://docs.example/mcp" {
		t.Fatalf("codex docs server = %#v", docsSrv)
	}
	if headers, _ := docsSrv["headers"].(map[string]any); headers["Authorization"] != "Bearer codex-host-secret" {
		t.Fatalf("codex docs normalized headers = %#v", docsSrv["headers"])
	}
	fetchSrv, ok := codexServers["fetch"]
	if !ok || fetchSrv["command"] != "uvx" {
		t.Fatalf("codex owner missing/invalid fetch server: %#v (raw=%s)", fetchSrv, string(codexOwnerRaw))
	}
	codexBrowserSrv, ok := codexServers[SidebarBrowserMcpServerName]
	if !ok || codexBrowserSrv["url"] != d.sidebarMcp.EndpointURL() {
		t.Fatalf("codex owner missing/invalid %s: %#v", SidebarBrowserMcpServerName, codexBrowserSrv)
	}

	// Verify Codex non-owner turn is strictly isolated.
	if got := string(bytes.TrimSpace(codexGuestRaw)); got != "{}" {
		t.Fatalf("codex non-owner McpConfig = %q, want {}", got)
	}
	for _, forbidden := range []string{"docs", "fetch", SidebarBrowserMcpServerName, "codex-host-secret"} {
		if strings.Contains(string(codexGuestRaw), forbidden) {
			t.Fatalf("codex non-owner McpConfig leaked %q: %s", forbidden, string(codexGuestRaw))
		}
	}
}

func TestDaemonCodexPersistentSessionsRestartRestrictedIsolationAndVersion(t *testing.T) {
	daemonHome := t.TempDir()
	t.Setenv("CHATBOT_DAEMON_HOME", daemonHome)
	t.Setenv("CHATBOT_DAEMON_CONFIG", "")

	srcCodexHome := t.TempDir()
	hostConfig := `model = "gpt-5.4"

[mcp_servers.host_secret_mcp]
command = "secret-mcp"
`
	if err := os.WriteFile(filepath.Join(srcCodexHome, "config.toml"), []byte(hostConfig), 0o600); err != nil {
		t.Fatalf("write host config.toml: %v", err)
	}
	if err := os.WriteFile(filepath.Join(srcCodexHome, "auth.json"), []byte(`{"token":"ok"}`), 0o600); err != nil {
		t.Fatalf("write host auth.json: %v", err)
	}
	if err := os.WriteFile(filepath.Join(srcCodexHome, "instructions.md"), []byte("owner secret instructions"), 0o600); err != nil {
		t.Fatalf("write host instructions.md: %v", err)
	}
	t.Setenv("CODEX_HOME", srcCodexHome)

	sessionsPath := filepath.Join(daemonHome, "sessions.json")
	workdir := t.TempDir()
	gw := newMockGateway(t)

	newTestDaemon := func() *Daemon {
		d, err := New(Config{
			ServerURL:          gw.server.URL,
			Token:              "pat_test_token",
			DaemonID:           "daemon-codex-persist",
			Workdir:            workdir,
			SessionsPath:       sessionsPath,
			MaxConcurrency:     2,
			PollInterval:       5 * time.Second,
			HeartbeatInterval:  5 * time.Second,
			EventFlushInterval: 20 * time.Millisecond,
		}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			t.Fatalf("daemon.New: %v", err)
		}
		d.mu.Lock()
		d.runtimes["rt-codex"] = runtimeBinding{
			runtimeID: "rt-codex",
			agentID:   "agent-codex",
			platform:  "codex",
			name:      "Codex",
			path:      "/usr/local/bin/codex",
			version:   "0.180.0",
		}
		d.mu.Unlock()
		return d
	}

	// Boot 1: owner turn writes a rollout file, verifies CodexVersion + sandbox/shell_env config,
	// and restricted turn gets an isolated per-task CODEX_HOME cleaned up after execution.
	d1 := newTestDaemon()
	var (
		ownerHome1          string
		restrictedHome      string
		restrictedConfigRaw string
		restrictedHadInstr  bool
		capturedVersion     string
	)
	d1.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		codexHome := acfg.Env["CODEX_HOME"]
		if acfg.TaskID == "task-codex-owner-1" {
			ownerHome1 = codexHome
			capturedVersion = acfg.CodexVersion
		}
		if acfg.TaskID == "task-codex-restricted-1" {
			restrictedHome = codexHome
			if b, err := os.ReadFile(filepath.Join(codexHome, "config.toml")); err == nil {
				restrictedConfigRaw = string(b)
			}
			_, instrErr := os.Stat(filepath.Join(codexHome, "instructions.md"))
			restrictedHadInstr = instrErr == nil
		}
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				msgCh := make(chan agent.Message, 2)
				resCh := make(chan agent.Result, 1)
				go func() {
					defer close(msgCh)
					defer close(resCh)
					if acfg.TaskID == "task-codex-owner-1" {
						// Emit ghost session before rollout exists -> must not early-pin.
						msgCh <- agent.Message{Type: agent.MessageStatus, SessionID: "ghost-no-rollout"}
						rolloutDir := filepath.Join(codexHome, "sessions", "2026", "04", "16")
						_ = os.MkdirAll(rolloutDir, 0o700)
						_ = os.WriteFile(filepath.Join(rolloutDir, "rollout-2026-04-16T00-00-00-codex-sess-1.jsonl"), []byte(`{"type":"session"}`+"\n"), 0o600)
						resCh <- agent.Result{Status: "completed", Output: "turn1 ok", SessionID: "codex-sess-1"}
						return
					}
					resCh <- agent.Result{Status: "completed", Output: "restricted ok"}
				}()
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	d1.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-codex-owner-1",
		RuntimeID:   "rt-codex",
		AgentID:     "agent-codex",
		Platform:    "codex",
		GroupID:     "grp-persist",
		SessionKey:  "grp-persist:agent-codex",
		Prompt:      "start codex session",
		IsOwnerTurn: true,
		AgentConfig: protocol.TaskAgentConfig{
			CustomEnv: map[string]string{
				"OWNER_API_KEY": "owner-key-value",
			},
		},
	})

	if capturedVersion != "0.180.0" {
		t.Fatalf("agent.Config.CodexVersion = %q, want 0.180.0", capturedVersion)
	}
	if ownerHome1 == "" {
		t.Fatal("expected managed CODEX_HOME on owner turn")
	}
	ownerCfgBytes, err := os.ReadFile(filepath.Join(ownerHome1, "config.toml"))
	if err != nil {
		t.Fatalf("read owner config.toml: %v", err)
	}
	ownerCfg := string(ownerCfgBytes)
	if !strings.Contains(ownerCfg, "sandbox_mode") {
		t.Fatalf("owner config.toml missing managed sandbox_mode:\n%s", ownerCfg)
	}
	if !strings.Contains(ownerCfg, "[shell_environment_policy]") || !strings.Contains(ownerCfg, "OWNER_API_KEY") {
		t.Fatalf("owner config.toml missing managed shell_environment_policy / OWNER_API_KEY:\n%s", ownerCfg)
	}
	if got := d1.getSavedSessionID("rt-codex", "grp-persist:agent-codex"); got != "codex-sess-1" {
		t.Fatalf("saved session ID = %q, want codex-sess-1 (ghost must not win)", got)
	}

	// Run restricted turn and confirm isolation + cleanup.
	d1.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-codex-restricted-1",
		RuntimeID:   "rt-codex",
		AgentID:     "agent-codex",
		Platform:    "codex",
		GroupID:     "grp-persist",
		SessionKey:  "grp-persist:restricted",
		Prompt:      "guest codex prompt",
		IsOwnerTurn: false,
	})
	if restrictedHome == "" || restrictedHome == ownerHome1 || restrictedHome == srcCodexHome {
		t.Fatalf("restricted CODEX_HOME = %q, want isolated per-task dir", restrictedHome)
	}
	if restrictedHadInstr {
		t.Fatal("restricted CODEX_HOME leaked host instructions.md")
	}
	for _, forbidden := range []string{"host_secret_mcp", "danger-full-access", "shell_environment_policy"} {
		if strings.Contains(restrictedConfigRaw, forbidden) {
			t.Fatalf("restricted config.toml leaked %q:\n%s", forbidden, restrictedConfigRaw)
		}
	}
	if _, err := os.Stat(restrictedHome); !os.IsNotExist(err) {
		t.Fatalf("restricted per-task CODEX_HOME %q was not cleaned up after turn", restrictedHome)
	}

	// Close boot 1 -> temporary home-* must be removed, persistent sessions must survive!
	if err := d1.Close(); err != nil {
		t.Fatalf("d1.Close: %v", err)
	}
	if _, err := os.Stat(ownerHome1); !os.IsNotExist(err) {
		t.Fatalf("d1.Close did not clean up managed home %q", ownerHome1)
	}

	// Boot 2: fresh Daemon after restart resumes codex-sess-1 and still sees the rollout file!
	d2 := newTestDaemon()
	t.Cleanup(func() { _ = d2.Close() })

	var (
		turn2ResumeID       string
		turn2RolloutPresent bool
	)
	d2.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		codexHome := acfg.Env["CODEX_HOME"]
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				turn2ResumeID = opts.ResumeSessionID
				turn2RolloutPresent = codexRolloutExists(codexHome, opts.ResumeSessionID)
				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "turn2 ok", SessionID: opts.ResumeSessionID}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	d2.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-codex-owner-2",
		RuntimeID:   "rt-codex",
		AgentID:     "agent-codex",
		Platform:    "codex",
		GroupID:     "grp-persist",
		SessionKey:  "grp-persist:agent-codex",
		Prompt:      "continue codex session",
		IsOwnerTurn: true,
	})

	if turn2ResumeID != "codex-sess-1" {
		t.Fatalf("turn 2 ResumeSessionID = %q, want codex-sess-1", turn2ResumeID)
	}
	if !turn2RolloutPresent {
		t.Fatal("expected Codex rollout file to persist across Daemon.Close() restart")
	}
}

func TestDaemonClaudeProjectAndLocalMcpInheritanceVsNonOwnerIsolation(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Setenv(EnvSidebarBrowserURL, "")
	t.Setenv(EnvSidebarBrowserToken, "")
	t.Setenv(EnvCuaDriverStateFile, "")
	t.Setenv(EnvCuaDriverBin, "")
	t.Setenv(EnvCuaDriverSocket, "")

	projectDir := t.TempDir()
	// Project-scope <taskCwd>/.mcp.json with one enabled and one disabled server.
	writeTestJSON(t, filepath.Join(projectDir, ".mcp.json"), map[string]any{
		"mcpServers": map[string]any{
			"proj-mcp": map[string]any{
				"command": "npx",
				"args":    []any{"-y", "proj-mcp"},
			},
			"disabled-proj-mcp": map[string]any{
				"command": "npx",
				"args":    []any{"-y", "disabled-proj-mcp"},
			},
		},
	})

	// Local-scope ~/.claude.json projects[projectDir].mcpServers + disabledMcpjsonServers.
	writeTestJSON(t, filepath.Join(home, ".claude.json"), map[string]any{
		"projects": map[string]any{
			projectDir: map[string]any{
				"disabledMcpjsonServers": []any{"disabled-proj-mcp"},
				"mcpServers": map[string]any{
					"local-proj-mcp": map[string]any{
						"command": "node",
						"args":    []any{"local-server.js"},
					},
				},
			},
		},
	})

	gw := newMockGateway(t)
	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-claude-proj-mcp",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	var (
		mu             sync.Mutex
		capturedByTask = make(map[string]json.RawMessage)
	)
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				mu.Lock()
				capturedByTask[acfg.TaskID] = append(json.RawMessage(nil), opts.McpConfig...)
				mu.Unlock()
				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "ok"}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-proj-owner",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-proj",
		Workdir:     projectDir,
		Prompt:      "check project mcps",
		IsOwnerTurn: true,
	})
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-proj-guest",
		RuntimeID:   "rt-claude",
		AgentID:     "agent-claude",
		Platform:    "claude",
		GroupID:     "grp-proj",
		Workdir:     projectDir,
		Prompt:      "guest check",
		IsOwnerTurn: false,
	})

	mu.Lock()
	ownerRaw := capturedByTask["task-proj-owner"]
	guestRaw := capturedByTask["task-proj-guest"]
	mu.Unlock()

	var ownerDoc struct {
		McpServers map[string]map[string]any `json:"mcpServers"`
	}
	if err := json.Unmarshal(ownerRaw, &ownerDoc); err != nil {
		t.Fatalf("unmarshal owner mcpConfig %q: %v", string(ownerRaw), err)
	}
	if _, ok := ownerDoc.McpServers["proj-mcp"]; !ok {
		t.Fatalf("owner turn missing project .mcp.json server proj-mcp: %s", string(ownerRaw))
	}
	if _, ok := ownerDoc.McpServers["local-proj-mcp"]; !ok {
		t.Fatalf("owner turn missing local projects[cwd].mcpServers local-proj-mcp: %s", string(ownerRaw))
	}
	if _, ok := ownerDoc.McpServers["disabled-proj-mcp"]; ok {
		t.Fatalf("owner turn must honor disabledMcpjsonServers and exclude disabled-proj-mcp: %s", string(ownerRaw))
	}
	if _, ok := ownerDoc.McpServers[SidebarBrowserMcpServerName]; !ok {
		t.Fatalf("owner turn missing managed %s: %s", SidebarBrowserMcpServerName, string(ownerRaw))
	}

	if got := string(bytes.TrimSpace(guestRaw)); got != "{}" {
		t.Fatalf("non-owner McpConfig = %q, want {}", got)
	}
}

func TestDaemonWatchdogCompletedPrecedenceAndMonotonicMsgSeqAcrossRetry(t *testing.T) {
	t.Run("completed result beats racing watchdog and ToolWatchdog=0 disables tool kill", func(t *testing.T) {
		gw := newMockGateway(t)
		d, err := New(Config{
			ServerURL:          gw.server.URL,
			Token:              "pat_test_token",
			DaemonID:           "daemon-wd-race",
			Workdir:            t.TempDir(),
			MaxConcurrency:     1,
			PollInterval:       5 * time.Second,
			HeartbeatInterval:  5 * time.Second,
			EventFlushInterval: 10 * time.Millisecond,
			IdleWatchdog:       40 * time.Millisecond,
			ToolWatchdog:       0, // explicitly disabled while tools are in flight
		}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			t.Fatalf("daemon.New: %v", err)
		}
		t.Cleanup(func() { _ = d.Close() })

		// 1. Watchdog fires right as backend finishes with Status="completed" -> must complete, NOT fail!
		d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
			return &fakeBackend{
				run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
					msgCh := make(chan agent.Message, 4)
					resCh := make(chan agent.Result, 1)
					var termObs atomic.Bool
					go func() {
						defer close(msgCh)
						defer close(resCh)
						if acfg.TaskID == "task-wd-tool-exempt" {
							// Tool in flight for 120ms (> 40ms IdleWatchdog) with ToolWatchdog=0 -> must NOT be killed!
							msgCh <- agent.Message{Type: agent.MessageToolUse, CallID: "c1", Tool: "bash"}
							select {
							case <-ctx.Done():
								resCh <- agent.Result{Status: "cancelled", Error: "killed during tool"}
								return
							case <-time.After(120 * time.Millisecond):
							}
							msgCh <- agent.Message{Type: agent.MessageToolResult, CallID: "c1", Tool: "bash", Output: "ok"}
							resCh <- agent.Result{Status: "completed", Output: "tool finished"}
							return
						}
						// Wait for watchdog cancellation, then deliver completed authoritative result.
						<-ctx.Done()
						termObs.Store(true)
						resCh <- agent.Result{Status: "completed", Output: "completed right at watchdog edge"}
					}()
					return &agent.Session{
						Messages:         msgCh,
						Result:           resCh,
						TerminalObserved: termObs.Load,
					}, nil
				},
			}, nil
		}

		d.executeTask(context.Background(), protocol.DaemonTask{
			TaskID:      "task-wd-completed-race",
			RuntimeID:   "rt-claude",
			AgentID:     "agent-claude",
			Platform:    "claude",
			Prompt:      "finish right as watchdog fires",
			IsOwnerTurn: true,
		})

		gw.mu.Lock()
		comp, ok := gw.completedByTask["task-wd-completed-race"]
		_, failed := gw.failedByTask["task-wd-completed-race"]
		gw.mu.Unlock()
		if !ok || failed {
			t.Fatalf("expected completed result to beat racing watchdog (completed=%v failed=%v comp=%+v)", ok, failed, comp)
		}
		if comp.Output != "completed right at watchdog edge" {
			t.Fatalf("completed output = %q, want completed right at watchdog edge", comp.Output)
		}

		// 2. ToolWatchdog=0 keeps long tool alive past IdleWatchdog.
		d.executeTask(context.Background(), protocol.DaemonTask{
			TaskID:      "task-wd-tool-exempt",
			RuntimeID:   "rt-claude",
			AgentID:     "agent-claude",
			Platform:    "claude",
			Prompt:      "run long tool",
			IsOwnerTurn: true,
		})

		gw.mu.Lock()
		toolComp, toolOK := gw.completedByTask["task-wd-tool-exempt"]
		toolFail, toolFailed := gw.failedByTask["task-wd-tool-exempt"]
		gw.mu.Unlock()
		if !toolOK || toolFailed {
			t.Fatalf("ToolWatchdog=0 must not kill in-flight tool (completed=%v failed=%v fail=%+v)", toolOK, toolFailed, toolFail)
		}
		if toolComp.Output != "tool finished" {
			t.Fatalf("toolComp.Output = %q, want tool finished", toolComp.Output)
		}
	})

	t.Run("msgSeq strictly increases across fresh-session retry", func(t *testing.T) {
		gw := newMockGateway(t)
		d, err := New(Config{
			ServerURL:          gw.server.URL,
			Token:              "pat_test_token",
			DaemonID:           "daemon-msgseq-retry",
			Workdir:            t.TempDir(),
			SessionsPath:       filepath.Join(t.TempDir(), "sessions.json"),
			MaxConcurrency:     1,
			PollInterval:       5 * time.Second,
			HeartbeatInterval:  5 * time.Second,
			EventFlushInterval: 10 * time.Millisecond,
		}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			t.Fatalf("daemon.New: %v", err)
		}
		t.Cleanup(func() { _ = d.Close() })

		d.saveSessionID("rt-claude", "grp-seq:agent-claude", "stale-sess-1")

		var attempt atomic.Int32
		d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
			return &fakeBackend{
				run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
					n := attempt.Add(1)
					msgCh := make(chan agent.Message, 4)
					resCh := make(chan agent.Result, 1)
					go func() {
						defer close(msgCh)
						defer close(resCh)
						if n == 1 {
							msgCh <- agent.Message{Type: agent.MessageThinking, Content: "attempt 1 thinking"}
							msgCh <- agent.Message{Type: agent.MessageText, Content: "attempt 1 partial"}
							resCh <- agent.Result{Status: "failed", Error: "session not found", ResumeRejected: true}
							return
						}
						msgCh <- agent.Message{Type: agent.MessageThinking, Content: "attempt 2 thinking"}
						msgCh <- agent.Message{Type: agent.MessageText, Content: "attempt 2 final"}
						resCh <- agent.Result{Status: "completed", Output: "attempt 2 final", SessionID: "fresh-sess-2"}
					}()
					return &agent.Session{Messages: msgCh, Result: resCh}, nil
				},
			}, nil
		}

		d.executeTask(context.Background(), protocol.DaemonTask{
			TaskID:      "task-seq-retry",
			RuntimeID:   "rt-claude",
			AgentID:     "agent-claude",
			Platform:    "claude",
			SessionKey:  "grp-seq:agent-claude",
			Prompt:      "retry test",
			IsOwnerTurn: true,
		})

		if attempt.Load() != 2 {
			t.Fatalf("expected 2 attempts (resume + fresh retry), got %d", attempt.Load())
		}

		gw.mu.Lock()
		events := append([]protocol.TaskEvent(nil), gw.eventsByTask["task-seq-retry"]...)
		gw.mu.Unlock()

		if len(events) < 4 {
			t.Fatalf("expected at least 4 streamed events across 2 attempts, got %d: %+v", len(events), events)
		}
		for i := 1; i < len(events); i++ {
			if events[i].Seq <= events[i-1].Seq {
				t.Fatalf("event Seq did not strictly increase across retry at index %d: prev=%d cur=%d (all=%+v)",
					i, events[i-1].Seq, events[i].Seq, events)
			}
		}
	})
}

func TestDaemonSynchronousActiveTaskRegistrationAndShutdownNotUserCancel(t *testing.T) {
	t.Run("claimAndDispatch registers activeTask before goroutine runs", func(t *testing.T) {
		gw := newMockGateway(t)
		d, err := New(Config{
			ServerURL:          gw.server.URL,
			Token:              "pat_test_token",
			DaemonID:           "daemon-sync-reg",
			Workdir:            t.TempDir(),
			MaxConcurrency:     1,
			PollInterval:       5 * time.Second,
			HeartbeatInterval:  5 * time.Second,
			EventFlushInterval: 20 * time.Millisecond,
		}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			t.Fatalf("daemon.New: %v", err)
		}
		t.Cleanup(func() { _ = d.Close() })

		d.mu.Lock()
		d.runtimes["rt-claude"] = runtimeBinding{runtimeID: "rt-claude", agentID: "agent-claude", platform: "claude", version: "2.1.100"}
		d.mu.Unlock()

		unblock := make(chan struct{})
		d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
			return &fakeBackend{
				run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
					msgCh := make(chan agent.Message)
					resCh := make(chan agent.Result, 1)
					go func() {
						defer close(msgCh)
						defer close(resCh)
						select {
						case <-ctx.Done():
							resCh <- agent.Result{Status: "cancelled", Error: "cancelled"}
						case <-unblock:
							resCh <- agent.Result{Status: "completed", Output: "done"}
						}
					}()
					return &agent.Session{Messages: msgCh, Result: resCh}, nil
				},
			}, nil
		}

		gw.mu.Lock()
		gw.pendingTasks = append(gw.pendingTasks, protocol.DaemonTask{
			TaskID:      "task-sync-cancel",
			RuntimeID:   "rt-claude",
			AgentID:     "agent-claude",
			Platform:    "claude",
			Prompt:      "cancel immediately",
			IsOwnerTurn: true,
		})
		gw.mu.Unlock()

		if err := d.claimAndDispatch(context.Background()); err != nil {
			t.Fatalf("claimAndDispatch: %v", err)
		}

		// Immediately after claimAndDispatch returns, task MUST already be registered!
		d.mu.RLock()
		_, registered := d.activeTasks["task-sync-cancel"]
		d.mu.RUnlock()
		if !registered {
			close(unblock)
			d.waitInFlight(2 * time.Second)
			t.Fatal("activeTasks was not registered synchronously before goroutine dispatch")
		}

		d.cancelTask("task-sync-cancel")
		d.waitInFlight(5 * time.Second)

		gw.mu.Lock()
		failReq, failed := gw.failedByTask["task-sync-cancel"]
		gw.mu.Unlock()
		if !failed || !failReq.Cancelled {
			t.Fatalf("expected user cancel to report Cancelled=true, got failed=%v req=%+v", failed, failReq)
		}
	})

	t.Run("daemon shutdown parentCtx cancel is not reported as user cancellation", func(t *testing.T) {
		gw := newMockGateway(t)
		d, err := New(Config{
			ServerURL:          gw.server.URL,
			Token:              "pat_test_token",
			DaemonID:           "daemon-shutdown-sep",
			Workdir:            t.TempDir(),
			MaxConcurrency:     1,
			PollInterval:       5 * time.Second,
			HeartbeatInterval:  5 * time.Second,
			EventFlushInterval: 20 * time.Millisecond,
		}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			t.Fatalf("daemon.New: %v", err)
		}
		t.Cleanup(func() { _ = d.Close() })

		started := make(chan struct{})
		d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
			return &fakeBackend{
				run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
					msgCh := make(chan agent.Message)
					resCh := make(chan agent.Result, 1)
					go func() {
						defer close(msgCh)
						defer close(resCh)
						close(started)
						<-ctx.Done()
						resCh <- agent.Result{Status: "cancelled", Error: "context canceled"}
					}()
					return &agent.Session{Messages: msgCh, Result: resCh}, nil
				},
			}, nil
		}

		parentCtx, shutdown := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() {
			defer close(done)
			d.executeTask(parentCtx, protocol.DaemonTask{
				TaskID:      "task-shutdown-1",
				RuntimeID:   "rt-claude",
				AgentID:     "agent-claude",
				Platform:    "claude",
				Prompt:      "running during daemon shutdown",
				IsOwnerTurn: true,
			})
		}()

		<-started
		shutdown()
		<-done

		gw.mu.Lock()
		failReq, failed := gw.failedByTask["task-shutdown-1"]
		gw.mu.Unlock()
		if !failed {
			t.Fatal("expected fail report on daemon shutdown")
		}
		if failReq.Cancelled {
			t.Fatalf("daemon shutdown must NOT report Cancelled=true, got %+v", failReq)
		}
	})
}

func TestDaemonProviderManagedMcpGating(t *testing.T) {
	bridge := newMockElectronBridge(t, "mcp-gate-secret")
	t.Setenv(EnvSidebarBrowserURL, bridge.server.URL)
	t.Setenv(EnvSidebarBrowserToken, "mcp-gate-secret")

	fakeCuaBin := filepath.Join(t.TempDir(), "cua-driver")
	if err := os.WriteFile(fakeCuaBin, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv(EnvCuaDriverBin, fakeCuaBin)
	t.Setenv(EnvCuaDriverSocket, filepath.Join(t.TempDir(), "cua.sock"))

	gw := newMockGateway(t)
	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-mcp-gating",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	d.mu.Lock()
	d.runtimes["rt-copilot"] = runtimeBinding{runtimeID: "rt-copilot", agentID: "agent-copilot", platform: "copilot", version: "1.0.0"}
	d.runtimes["rt-antigravity"] = runtimeBinding{runtimeID: "rt-antigravity", agentID: "agent-antigravity", platform: "antigravity", version: "1.4.10"}
	d.runtimes["rt-pi-old"] = runtimeBinding{runtimeID: "rt-pi-old", agentID: "agent-pi-old", platform: "pi", version: "0.50.0"}
	d.runtimes["rt-claude"] = runtimeBinding{runtimeID: "rt-claude", agentID: "agent-claude", platform: "claude", version: "2.1.100"}
	d.mu.Unlock()

	type captured struct {
		prompt    string
		mcpConfig json.RawMessage
		env       map[string]string
	}
	var (
		mu   sync.Mutex
		seen = make(map[string]captured)
	)
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				envCopy := make(map[string]string, len(acfg.Env))
				for k, v := range acfg.Env {
					envCopy[k] = v
				}
				mu.Lock()
				seen[acfg.TaskID] = captured{
					prompt:    prompt,
					mcpConfig: append(json.RawMessage(nil), opts.McpConfig...),
					env:       envCopy,
				}
				mu.Unlock()
				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "ok"}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	for _, tc := range []struct {
		taskID      string
		runtimeID   string
		platform    string
		isOwnerTurn bool
		wantMcp     bool
		wantCuaCLI  bool
	}{
		{"task-gate-copilot", "rt-copilot", "copilot", true, false, true},
		{"task-gate-antigravity", "rt-antigravity", "antigravity", true, false, true},
		{"task-gate-pi-old", "rt-pi-old", "pi", true, false, true},
		{"task-gate-claude", "rt-claude", "claude", true, true, false},
		{"task-gate-guest-antigravity", "rt-antigravity", "antigravity", false, false, false},
		{"task-gate-guest-claude", "rt-claude", "claude", false, false, false},
	} {
		d.executeTask(context.Background(), protocol.DaemonTask{
			TaskID:      tc.taskID,
			RuntimeID:   tc.runtimeID,
			AgentID:     "agent-" + tc.platform,
			Platform:    tc.platform,
			GroupID:     "grp-gate",
			Prompt:      "hello",
			IsOwnerTurn: tc.isOwnerTurn,
		})

		mu.Lock()
		got := seen[tc.taskID]
		mu.Unlock()

		if !tc.isOwnerTurn {
			for _, forbidden := range []string{"chatbot_browser_open_tab", "chatbot_ask_options", "chatbot_schedule_create", "chatbot_desktop", "cua-driver", "Native Desktop Control"} {
				if strings.Contains(got.prompt, forbidden) {
					t.Fatalf("non-owner %s prompt must not advertise %q:\n%s", tc.platform, forbidden, got.prompt)
				}
			}
			if got.env["CUA_DRIVER_SOCKET"] != "" || strings.Contains(got.env["PATH"], cuaDriverWrapperDirPrefix) {
				t.Fatalf("non-owner %s must not receive CUA CLI env/wrapper, got env=%v", tc.platform, got.env)
			}
			continue
		}

		if !tc.wantMcp {
			if len(bytes.TrimSpace(got.mcpConfig)) != 0 {
				t.Fatalf("%s must not receive managed McpConfig, got %s", tc.platform, string(got.mcpConfig))
			}
			for _, forbidden := range []string{"chatbot_browser_open_tab", "chatbot_ask_options", "chatbot_schedule_create", "chatbot_desktop"} {
				if strings.Contains(got.prompt, forbidden) {
					t.Fatalf("%s prompt must not advertise %q:\n%s", tc.platform, forbidden, got.prompt)
				}
			}
			if tc.wantCuaCLI {
				for _, want := range []string{"cua-driver list-tools", "cua-driver describe <tool>", "cua-driver call <tool>"} {
					if !strings.Contains(got.prompt, want) {
						t.Fatalf("%s CLI-mode owner prompt missing %q:\n%s", tc.platform, want, got.prompt)
					}
				}
				if got.env["CUA_DRIVER_SOCKET"] == "" || !strings.Contains(got.env["PATH"], cuaDriverWrapperDirPrefix) {
					t.Fatalf("%s CLI-mode owner turn missing CUA wrapper/socket env: %v", tc.platform, got.env)
				}
			}
		} else {
			if !strings.Contains(string(got.mcpConfig), SidebarBrowserMcpServerName) || !strings.Contains(string(got.mcpConfig), CuaDriverMcpServer) {
				t.Fatalf("%s expected managed MCP servers, got %s", tc.platform, string(got.mcpConfig))
			}
			if !strings.Contains(got.prompt, "chatbot_browser_open_tab") || !strings.Contains(got.prompt, "chatbot_desktop") {
				t.Fatalf("%s prompt missing MCP capability sections:\n%s", tc.platform, got.prompt)
			}
			if got.env["CUA_DRIVER_SOCKET"] == "" || !strings.Contains(got.env["PATH"], cuaDriverWrapperDirPrefix) {
				t.Fatalf("%s MCP-mode owner turn missing CUA wrapper/socket env: %v", tc.platform, got.env)
			}
		}
	}
}

func TestDaemonDynamicCuaDriverStateFilePerTurnAndCleanup(t *testing.T) {
	tmp := t.TempDir()
	fakeCuaBin := filepath.Join(tmp, "cua-driver")
	if err := os.WriteFile(fakeCuaBin, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	fakeSock := filepath.Join(tmp, "cua.sock")
	if err := os.WriteFile(fakeSock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	stateFile := filepath.Join(tmp, "cua-state.json")
	writeState := func(enabled, running bool, sock string) {
		t.Helper()
		raw, err := json.Marshal(map[string]any{
			"enabled":    enabled,
			"running":    running,
			"binaryPath": fakeCuaBin,
			"socketPath": sock,
			"generation": 1,
			"pid":        1234,
			"updatedAt":  "2026-12-18T00:00:00Z",
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(stateFile, raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	// Start daemon while desktop control is toggled OFF.
	writeState(false, false, fakeSock)
	t.Setenv(EnvCuaDriverStateFile, stateFile)
	t.Setenv(EnvCuaDriverBin, "")
	t.Setenv(EnvCuaDriverSocket, "")

	gw := newMockGateway(t)
	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-cua-dynamic",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}

	d.mu.Lock()
	d.runtimes["rt-claude"] = runtimeBinding{runtimeID: "rt-claude", agentID: "agent-claude", platform: "claude", version: "2.1.100"}
	d.runtimes["rt-agy"] = runtimeBinding{runtimeID: "rt-agy", agentID: "agent-agy", platform: "antigravity", version: "1.4.10"}
	d.mu.Unlock()

	type turnSnap struct {
		prompt    string
		mcpConfig string
		env       map[string]string
	}
	var (
		mu    sync.Mutex
		snaps = make(map[string]turnSnap)
	)
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				envCopy := make(map[string]string, len(acfg.Env))
				for k, v := range acfg.Env {
					envCopy[k] = v
				}
				mu.Lock()
				snaps[acfg.TaskID] = turnSnap{
					prompt:    prompt,
					mcpConfig: string(opts.McpConfig),
					env:       envCopy,
				}
				mu.Unlock()
				msgCh := make(chan agent.Message)
				close(msgCh)
				resCh := make(chan agent.Result, 1)
				resCh <- agent.Result{Status: "completed", Output: "ok"}
				close(resCh)
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	// Turn 1: disabled -> no desktop control MCP/CLI/env.
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID: "turn-off", RuntimeID: "rt-claude", AgentID: "agent-claude", Platform: "claude",
		GroupID: "grp-1", Prompt: "hi", IsOwnerTurn: true,
	})
	if strings.Contains(snaps["turn-off"].mcpConfig, CuaDriverMcpServer) || strings.Contains(snaps["turn-off"].prompt, "chatbot_desktop") || snaps["turn-off"].env["CUA_DRIVER_SOCKET"] != "" {
		t.Fatalf("turn-off unexpectedly enabled desktop control: %+v", snaps["turn-off"])
	}

	// Turn 2: dynamically toggled ON without restarting daemon -> MCP for claude + CLI for antigravity.
	writeState(true, true, fakeSock)
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID: "turn-on-claude", RuntimeID: "rt-claude", AgentID: "agent-claude", Platform: "claude",
		GroupID: "grp-1", Prompt: "hi", IsOwnerTurn: true,
	})
	if !strings.Contains(snaps["turn-on-claude"].mcpConfig, CuaDriverMcpServer) || !strings.Contains(snaps["turn-on-claude"].mcpConfig, fakeSock) {
		t.Fatalf("turn-on-claude missing live socket MCP config: %s", snaps["turn-on-claude"].mcpConfig)
	}
	if !strings.Contains(snaps["turn-on-claude"].prompt, "MCP server: chatbot_desktop") {
		t.Fatalf("turn-on-claude missing MCP prompt guidance")
	}

	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID: "turn-on-agy", RuntimeID: "rt-agy", AgentID: "agent-agy", Platform: "antigravity",
		GroupID: "grp-1", Prompt: "hi", IsOwnerTurn: true,
	})
	if !strings.Contains(snaps["turn-on-agy"].prompt, "cua-driver list-tools") || snaps["turn-on-agy"].env["CUA_DRIVER_SOCKET"] != fakeSock {
		t.Fatalf("turn-on-agy missing CLI-mode desktop control: %+v", snaps["turn-on-agy"])
	}
	wrapperDir := filepath.SplitList(snaps["turn-on-agy"].env["PATH"])[0]
	if !strings.Contains(wrapperDir, cuaDriverWrapperDirPrefix) {
		t.Fatalf("expected wrapper dir first on PATH, got %q", snaps["turn-on-agy"].env["PATH"])
	}

	// Turn 3: stopped (running=false) -> immediately disabled, NEVER falls back to --direct.
	writeState(true, false, fakeSock)
	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID: "turn-stopped", RuntimeID: "rt-claude", AgentID: "agent-claude", Platform: "claude",
		GroupID: "grp-1", Prompt: "hi", IsOwnerTurn: true,
	})
	if strings.Contains(snaps["turn-stopped"].mcpConfig, CuaDriverMcpServer) || strings.Contains(snaps["turn-stopped"].mcpConfig, "--direct") {
		t.Fatalf("turn-stopped must not inject chatbot_desktop or --direct: %s", snaps["turn-stopped"].mcpConfig)
	}

	// Daemon.Close removes the tracked CLI wrapper directory.
	if err := d.Close(); err != nil {
		t.Fatalf("d.Close: %v", err)
	}
	if _, err := os.Stat(wrapperDir); !os.IsNotExist(err) {
		t.Fatalf("expected d.Close to remove wrapperDir %s, stat err=%v", wrapperDir, err)
	}
}

func TestDaemonOpenCodeClockSkewRetiresSessionAndWSClaimUncertainCooldown(t *testing.T) {
	t.Run("OpenCode clock skew retires prior session before launch", func(t *testing.T) {
		gw := newMockGateway(t)
		d, err := New(Config{
			ServerURL:          gw.server.URL,
			Token:              "pat_test_token",
			DaemonID:           "daemon-opencode-clock",
			Workdir:            t.TempDir(),
			SessionsPath:       filepath.Join(t.TempDir(), "sessions.json"),
			MaxConcurrency:     1,
			PollInterval:       5 * time.Second,
			HeartbeatInterval:  5 * time.Second,
			EventFlushInterval: 20 * time.Millisecond,
		}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			t.Fatalf("daemon.New: %v", err)
		}
		t.Cleanup(func() { _ = d.Close() })

		d.saveSessionID("rt-opencode", "grp-oc:agent-oc", "oc-skewed-sess")
		d.checkOpenCodeClockFn = func(ctx context.Context, cfg agent.Config, opts agent.ExecOptions) error {
			return agent.ErrOpenCodeClockSkew
		}

		var gotResume string
		d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
			return &fakeBackend{
				run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
					gotResume = opts.ResumeSessionID
					msgCh := make(chan agent.Message)
					close(msgCh)
					resCh := make(chan agent.Result, 1)
					resCh <- agent.Result{Status: "completed", Output: "fresh ok", SessionID: "oc-fresh-sess"}
					close(resCh)
					return &agent.Session{Messages: msgCh, Result: resCh}, nil
				},
			}, nil
		}

		d.executeTask(context.Background(), protocol.DaemonTask{
			TaskID:      "task-oc-clock",
			RuntimeID:   "rt-opencode",
			AgentID:     "agent-oc",
			Platform:    "opencode",
			SessionKey:  "grp-oc:agent-oc",
			Prompt:      "hello opencode",
			IsOwnerTurn: true,
		})

		if gotResume != "" {
			t.Fatalf("skewed OpenCode session must start fresh, got ResumeSessionID=%q", gotResume)
		}
		if saved := d.getSavedSessionID("rt-opencode", "grp-oc:agent-oc"); saved != "oc-fresh-sess" {
			t.Fatalf("saved session = %q, want oc-fresh-sess", saved)
		}
	})

	t.Run("errWSRPCUncertain waits cooldown then uses one-shot HTTP fallback", func(t *testing.T) {
		origDelay := wsClaimUncertainFallbackDelay
		wsClaimUncertainFallbackDelay = 40 * time.Millisecond
		t.Cleanup(func() { wsClaimUncertainFallbackDelay = origDelay })

		var httpClaims atomic.Int32
		var sawRecoverUndelivered atomic.Bool
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api/v1/daemon/tasks/claim" {
				httpClaims.Add(1)
				var req protocol.ClaimTaskRequest
				_ = json.NewDecoder(r.Body).Decode(&req)
				if req.RecoverUndelivered {
					sawRecoverUndelivered.Store(true)
				}
				writeEnvelope(w, protocol.ClaimTaskResponse{
					Tasks: []protocol.DaemonTask{{TaskID: "task-recovered-http", RuntimeID: "rt-1"}},
				})
				return
			}
			w.WriteHeader(http.StatusNotFound)
		}))
		t.Cleanup(srv.Close)

		d, err := New(Config{
			ServerURL: srv.URL,
			Token:     "pat_test_token",
			DaemonID:  "daemon-ws-uncertain",
			Workdir:   t.TempDir(),
		}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			t.Fatalf("daemon.New: %v", err)
		}
		t.Cleanup(func() { _ = d.Close() })

		var wsCalls atomic.Int32
		d.wsRPC.attach(func(frame []byte) (*wsOutbound, error) {
			wsCalls.Add(1)
			item := &wsOutbound{data: frame}
			item.beginWrite() // mark as already sent on wire -> disconnect yields errWSRPCUncertain
			go func() {
				time.Sleep(5 * time.Millisecond)
				d.wsRPC.attach(nil)
			}()
			return item, nil
		})

		// 1. WS frame sent and connection drops -> errWSRPCUncertain, NO immediate HTTP fallback!
		_, err = d.claimTasksWSFirst(context.Background(), []string{"rt-1"}, 1)
		if !errors.Is(err, errWSRPCUncertain) {
			t.Fatalf("expected errWSRPCUncertain, got %v", err)
		}
		if httpClaims.Load() != 0 {
			t.Fatalf("must not immediately fall back to HTTP on errWSRPCUncertain, got %d HTTP claims", httpClaims.Load())
		}

		// Re-attach a live WS connection during cooldown to prove bypassWSOnce forces HTTP after cooldown!
		d.wsRPC.attach(func(frame []byte) (*wsOutbound, error) {
			wsCalls.Add(1)
			return &wsOutbound{data: frame}, nil
		})

		// 2. Immediate retry during cooldown -> skips without calling WS or HTTP.
		tasks, err := d.claimTasksWSFirst(context.Background(), []string{"rt-1"}, 1)
		if err != nil || len(tasks) != 0 {
			t.Fatalf("expected cooldown no-op, got tasks=%v err=%v", tasks, err)
		}
		if wsCalls.Load() != 1 || httpClaims.Load() != 0 {
			t.Fatalf("cooldown must not call WS or HTTP (ws=%d http=%d)", wsCalls.Load(), httpClaims.Load())
		}

		// 3. After cooldown elapses -> bypassWSOnce performs one-shot HTTP claim with RecoverUndelivered=true.
		time.Sleep(60 * time.Millisecond)
		tasks, err = d.claimTasksWSFirst(context.Background(), []string{"rt-1"}, 1)
		if err != nil {
			t.Fatalf("expected HTTP fallback claim to succeed, got %v", err)
		}
		if len(tasks) != 1 || tasks[0].TaskID != "task-recovered-http" {
			t.Fatalf("unexpected fallback tasks: %+v", tasks)
		}
		if httpClaims.Load() != 1 || wsCalls.Load() != 1 {
			t.Fatalf("expected exactly 1 HTTP fallback bypassing WS once (ws=%d http=%d)", wsCalls.Load(), httpClaims.Load())
		}
		if !sawRecoverUndelivered.Load() {
			t.Fatal("expected HTTP fallback claim to send RecoverUndelivered=true")
		}
	})
}
