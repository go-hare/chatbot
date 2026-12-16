package daemon

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"chatbot/daemon/pkg/agent"
	"chatbot/daemon/pkg/protocol"
)

func TestShouldRetireSilentResumeThreshold60s(t *testing.T) {
	if shouldRetireSilentResume("cancelled", "sess-1", 59*time.Second, true) {
		t.Fatal("59s silent cancel should not retire session")
	}
	if !shouldRetireSilentResume("cancelled", "sess-1", 60*time.Second, true) {
		t.Fatal("60s silent cancel should retire resumed session")
	}
	if shouldRetireSilentResume("cancelled", "", 2*time.Minute, true) {
		t.Fatal("cold run with empty priorSessionID should not retire")
	}
	if shouldRetireSilentResume("cancelled", "sess-1", 2*time.Minute, false) {
		t.Fatal("run that produced output should not trigger silent-resume retirement")
	}
}

func TestClassifySessionPoisoning(t *testing.T) {
	if reason, ok := classifySessionPoisoning("claude", agent.Result{
		Status: "completed",
		Output: "Conversation too long. Press esc twice to go up a few messages and try again.",
	}); !ok || reason == "" {
		t.Fatalf("expected context-exhausted completion to be classified poisoned, got (%q, %v)", reason, ok)
	}
	if reason, ok := classifySessionPoisoning("claude", agent.Result{
		Status: "failed",
		Error:  `API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.4: text content blocks must be non-empty"}}`,
	}); !ok || reason != FailureReasonAPIInvalidRequest {
		t.Fatalf("expected 400 invalid_request_error to be classified poisoned, got (%q, %v)", reason, ok)
	}
	if reason, ok := classifySessionPoisoning("claude", agent.Result{
		Status: "failed",
		Error:  "dial tcp: i/o timeout",
	}); ok {
		t.Fatalf("transient network failure must not poison session, got (%q, %v)", reason, ok)
	}
	if reason, ok := classifySessionPoisoning("codex", agent.Result{
		Status: "failed",
		Error:  agent.CodexSemanticInactivityMarker + ": no agent progress for 10m",
	}); !ok || reason != FailureReasonCodexSemanticInactivity {
		t.Fatalf("codex semantic inactivity timeout must poison session, got (%q, %v)", reason, ok)
	}
	if reason, ok := classifySessionPoisoning("Codex", agent.Result{
		Status: "failed",
		Error:  "CODEX APP-SERVER NO PROGRESS TIMEOUT after 120s",
	}); !ok || reason != FailureReasonCodexSemanticInactivity {
		t.Fatalf("codex first-turn no-progress timeout must poison session, got (%q, %v)", reason, ok)
	}
	if reason, ok := classifySessionPoisoning("claude", agent.Result{
		Status: "failed",
		Error:  agent.CodexSemanticInactivityMarker + ": quoted in message",
	}); ok {
		t.Fatalf("non-codex provider must not trigger classifyResumeUnsafeTimeout, got (%q, %v)", reason, ok)
	}
	if reason, ok := classifySessionPoisoning("codex", agent.Result{
		Status: "failed",
		Error:  "context deadline exceeded",
	}); ok {
		t.Fatalf("ordinary codex infrastructure timeout must not poison session, got (%q, %v)", reason, ok)
	}
}

func TestClassifyResumeUnsafeTimeout(t *testing.T) {
	if reason, ok := classifyResumeUnsafeTimeout("codex", agent.CodexSemanticInactivityMarker+": 10m"); !ok || reason != FailureReasonCodexSemanticInactivity {
		t.Fatalf("got (%q, %v), want (%q, true)", reason, ok, FailureReasonCodexSemanticInactivity)
	}
	if reason, ok := classifyResumeUnsafeTimeout("codex", agent.CodexFirstTurnNoProgressMarker+": 120s"); !ok || reason != FailureReasonCodexSemanticInactivity {
		t.Fatalf("got (%q, %v), want (%q, true)", reason, ok, FailureReasonCodexSemanticInactivity)
	}
	if reason, ok := classifyResumeUnsafeTimeout("codex", ""); ok {
		t.Fatalf("empty error must not match, got (%q, %v)", reason, ok)
	}
	if reason, ok := classifyResumeUnsafeTimeout("claude", agent.CodexSemanticInactivityMarker); ok {
		t.Fatalf("non-codex must not match, got (%q, %v)", reason, ok)
	}
}

func TestShouldRetryWithFreshSession(t *testing.T) {
	if !shouldRetryWithFreshSession(agent.Result{Status: "failed", ResumeRejected: true, Error: "No conversation found"}, "sess-old", 0, "claude") {
		t.Fatal("expected retry on ResumeRejected with 0 tools")
	}
	if shouldRetryWithFreshSession(agent.Result{Status: "failed", ResumeRejected: true, Error: "No conversation found"}, "sess-old", 1, "claude") {
		t.Fatal("must not retry after a tool already ran")
	}
	if !shouldRetryWithFreshSession(agent.Result{
		Status: "failed",
		Error:  `API Error: 400 invalid_request_error: messages.2: text content blocks must be non-empty`,
	}, "sess-old", 0, "claude") {
		t.Fatal("expected retry on unresumable history error with 0 tools")
	}
	if !shouldRetryWithFreshSession(agent.Result{
		Status: "failed",
		Error:  "API Error: 400 This session was blocked due to a previous usage policy refusal. Please start a new session.",
	}, "sess-old", 0, "claude") {
		t.Fatal("expected retry on usage-policy blocked session with 0 tools")
	}
	if reason, ok := classifySessionPoisoning("claude", agent.Result{
		Status: "failed",
		Error:  "API Error: 400 This session was blocked due to a previous usage policy refusal. Please start a new session.",
	}); !ok || reason != FailureReasonAPIInvalidRequest {
		t.Fatalf("expected usage-policy blocked session to be classified poisoned, got (%q, %v)", reason, ok)
	}
	if shouldRetryWithFreshSession(agent.Result{Status: "failed", Error: "429 rate limit exceeded"}, "sess-old", 0, "claude") {
		t.Fatal("must not retry fresh session on rate limit")
	}
}

func TestExecuteTaskRetriesWithFreshSessionOnResumeRejected(t *testing.T) {
	var (
		mu             sync.Mutex
		completedText  string
		completedSID   string
		failedCount    int
		seenResumeIDs  []string
		pinnedSessions []string
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/start"):
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		case strings.HasSuffix(r.URL.Path, "/session"):
			var req protocol.PinTaskSessionRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			mu.Lock()
			pinnedSessions = append(pinnedSessions, req.SessionID)
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		case strings.HasSuffix(r.URL.Path, "/events"):
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		case strings.HasSuffix(r.URL.Path, "/supplements/claim"):
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"supplements":[]}`))
		case strings.HasSuffix(r.URL.Path, "/complete"):
			var req protocol.TaskCompleteRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			mu.Lock()
			completedText = req.Output
			completedSID = req.SessionID
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		case strings.HasSuffix(r.URL.Path, "/fail"):
			mu.Lock()
			failedCount++
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			w.WriteHeader(http.StatusOK)
		}
	}))
	defer srv.Close()

	tmpDir := t.TempDir()
	sessionsPath := filepath.Join(tmpDir, "sessions.json")
	cfg := Config{
		ServerURL:          srv.URL,
		Token:              "pat_test",
		DaemonID:           "daemon-test",
		Workdir:            tmpDir,
		SessionsPath:       sessionsPath,
		TerminalReportDir:  filepath.Join(tmpDir, "reports"),
		MaxConcurrency:     1,
		EventFlushInterval: 10 * time.Millisecond,
		IdleWatchdog:       5 * time.Second,
		ToolWatchdog:       10 * time.Second,
	}
	d, err := New(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer d.warmPool.Close()

	rtID := "daemon-test:claude"
	sessionKey := "grp-1:agent-1"
	d.saveSessionID(rtID, sessionKey, "sess-poisoned")
	d.mu.Lock()
	d.runtimes[rtID] = runtimeBinding{
		runtimeID: rtID,
		platform:  "claude",
		agentID:   "agent-1",
		name:      "Claude",
	}
	d.mu.Unlock()

	d.backendFactory = func(platform string, cfg agent.Config) (agent.Backend, error) {
		return &fakeRetryBackend{
			onExec: func(opts agent.ExecOptions) (agent.Result, []agent.Message) {
				mu.Lock()
				seenResumeIDs = append(seenResumeIDs, opts.ResumeSessionID)
				mu.Unlock()
				if opts.ResumeSessionID != "" {
					return agent.Result{
						Status:         "failed",
						Error:          "No conversation found with session ID: " + opts.ResumeSessionID,
						SessionID:      "",
						ResumeRejected: true,
					}, []agent.Message{{Type: agent.MessageStatus, Status: "running", SessionID: opts.ResumeSessionID}}
				}
				return agent.Result{
						Status:    "completed",
						Output:    "recovered on fresh session",
						SessionID: "sess-fresh-1",
					}, []agent.Message{
						{Type: agent.MessageStatus, Status: "running", SessionID: "sess-fresh-1"},
						{Type: agent.MessageText, Content: "recovered on fresh session"},
					}
			},
		}, nil
	}

	task := protocol.DaemonTask{
		TaskID:      "task-fresh-retry-1",
		RuntimeID:   rtID,
		Platform:    "claude",
		GroupID:     "grp-1",
		AgentID:     "agent-1",
		SessionKey:  sessionKey,
		Prompt:      "继续",
		IsOwnerTurn: true,
	}
	d.executeTask(context.Background(), task)

	mu.Lock()
	defer mu.Unlock()
	if failedCount != 0 {
		t.Fatalf("expected 0 /fail reports after successful fresh-session retry, got %d", failedCount)
	}
	if completedText != "recovered on fresh session" {
		t.Fatalf("completed output = %q, want %q", completedText, "recovered on fresh session")
	}
	if completedSID != "sess-fresh-1" {
		t.Fatalf("completed session_id = %q, want %q", completedSID, "sess-fresh-1")
	}
	if len(seenResumeIDs) != 2 || seenResumeIDs[0] != "sess-poisoned" || seenResumeIDs[1] != "" {
		t.Fatalf("seenResumeIDs = %v, want [sess-poisoned \"\"]", seenResumeIDs)
	}
	if got := d.getSavedSessionID(rtID, sessionKey); got != "sess-fresh-1" {
		t.Fatalf("persisted session = %q, want %q", got, "sess-fresh-1")
	}
}

type fakeRetryBackend struct {
	onExec func(opts agent.ExecOptions) (agent.Result, []agent.Message)
}

func (b *fakeRetryBackend) Execute(_ context.Context, _ string, opts agent.ExecOptions) (*agent.Session, error) {
	res, msgs := b.onExec(opts)
	msgCh := make(chan agent.Message, len(msgs))
	for _, m := range msgs {
		msgCh <- m
	}
	close(msgCh)
	resCh := make(chan agent.Result, 1)
	resCh <- res
	close(resCh)
	return &agent.Session{Messages: msgCh, Result: resCh}, nil
}

func TestRotatingLogWriterRotatesAndBoundsBackups(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "daemon.log")
	w, err := OpenDaemonLogWriter(logPath, 32, 2)
	if err != nil {
		t.Fatalf("OpenDaemonLogWriter: %v", err)
	}
	for i := 0; i < 6; i++ {
		if _, err := w.Write([]byte("0123456789abcdef0123456789\n")); err != nil {
			t.Fatalf("Write %d: %v", i, err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	for _, p := range []string{logPath, logPath + ".1", logPath + ".2"} {
		info, err := os.Stat(p)
		if err != nil {
			t.Fatalf("expected %s to exist: %v", p, err)
		}
		if info.Size() == 0 {
			t.Fatalf("expected %s to be non-empty", p)
		}
	}
	if _, err := os.Stat(logPath + ".3"); !os.IsNotExist(err) {
		t.Fatalf("expected %s to not exist with maxBackups=2, got err=%v", logPath+".3", err)
	}
}
