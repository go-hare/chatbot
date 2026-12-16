package daemon

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chatbot/daemon/pkg/agent"
	"chatbot/daemon/pkg/protocol"
	"chatbot/daemon/pkg/taskfailure"
	"github.com/pelletier/go-toml/v2"
)

// High #1: Concurrent owner Codex WarmPool UAF prevention + cross-task sessions lock.
func TestCodexPrepareHomeEphemeralFlagAndSessionWriterLockSerialization(t *testing.T) {
	daemonHome := t.TempDir()
	t.Setenv("CHATBOT_DAEMON_HOME", daemonHome)
	t.Setenv("CHATBOT_DAEMON_CONFIG", "")
	srcCodexHome := t.TempDir()
	if err := os.WriteFile(filepath.Join(srcCodexHome, "config.toml"), []byte("model = \"gpt-5.4\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODEX_HOME", srcCodexHome)

	d := &Daemon{
		logger:           slog.New(slog.NewTextHandler(io.Discard, nil)),
		codexHomes:       make(map[string]string),
		inUseCodexScopes: make(map[string]int),
		activeCodexHomes: make(map[string]struct{}),
	}
	t.Cleanup(func() { _ = d.Close() })

	// First owner acquisition is reusable (ephemeral=false).
	home1, eph1, cleanup1, err := d.prepareTaskCodexHome("owner:g1:a1:r1", "", "0.180.0", false, nil, nil, nil, d.logger)
	if err != nil {
		t.Fatalf("first prepareTaskCodexHome: %v", err)
	}
	if eph1 {
		t.Fatal("expected first owner CODEX_HOME to be reusable (ephemeral=false)")
	}

	// Concurrent same-scope acquisition returns ephemeral=true so caller disables WarmPool.
	home2, eph2, cleanup2, err := d.prepareTaskCodexHome("owner:g1:a1:r1", "", "0.180.0", false, nil, nil, nil, d.logger)
	if err != nil {
		t.Fatalf("concurrent prepareTaskCodexHome: %v", err)
	}
	if !eph2 {
		t.Fatal("expected concurrent same-scope CODEX_HOME fallback to return ephemeral=true")
	}
	if home2 == home1 {
		t.Fatalf("concurrent fallback must not share CODEX_HOME dir %q", home1)
	}
	cleanup2()
	if _, err := os.Stat(home2); !os.IsNotExist(err) {
		t.Fatalf("ephemeral fallback CODEX_HOME %q was not removed on cleanup", home2)
	}
	cleanup1()

	// Restricted acquisition always returns ephemeral=true.
	rHome, rEph, rCleanup, err := d.prepareTaskCodexHome("restricted:g1:a1:r1", "", "0.180.0", true, nil, nil, nil, d.logger)
	if err != nil {
		t.Fatalf("restricted prepareTaskCodexHome: %v", err)
	}
	if !rEph {
		t.Fatal("expected restricted CODEX_HOME to return ephemeral=true")
	}
	rCleanup()
	if _, err := os.Stat(rHome); !os.IsNotExist(err) {
		t.Fatalf("restricted CODEX_HOME %q was not removed on cleanup", rHome)
	}

	// Verify advisory session store writer lock serializes two concurrent holders
	// and respects context cancellation while waiting.
	storeDir := filepath.Join(daemonHome, "codex-sessions", "scope-lock-test")
	lock1, err := acquireCodexSessionWriterLock(context.Background(), storeDir, nil)
	if err != nil {
		t.Fatalf("acquire lock1: %v", err)
	}

	waited := atomic.Bool{}
	cancelCtx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
	defer cancel()
	if _, err := acquireCodexSessionWriterLock(cancelCtx, storeDir, func() { waited.Store(true) }); err == nil {
		t.Fatal("expected second acquire on held store lock to time out while lock1 is held")
	}
	if !waited.Load() {
		t.Fatal("expected onWait callback when contending on held session store lock")
	}

	acquired2 := make(chan struct{})
	go func() {
		lock2, err := acquireCodexSessionWriterLock(context.Background(), storeDir, nil)
		if err == nil {
			close(acquired2)
			lock2.Release()
		}
	}()

	select {
	case <-acquired2:
		t.Fatal("lock2 acquired before lock1 was released")
	case <-time.After(60 * time.Millisecond):
	}

	lock1.Release()
	select {
	case <-acquired2:
	case <-time.After(2 * time.Second):
		t.Fatal("lock2 did not acquire after lock1 was released")
	}
}

func TestDaemonConcurrentSameScopeCodexTurnsSerializedWithoutOverlap(t *testing.T) {
	daemonHome := t.TempDir()
	t.Setenv("CHATBOT_DAEMON_HOME", daemonHome)
	t.Setenv("CHATBOT_DAEMON_CONFIG", "")
	srcCodexHome := t.TempDir()
	if err := os.WriteFile(filepath.Join(srcCodexHome, "config.toml"), []byte("model = \"gpt-5.4\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODEX_HOME", srcCodexHome)

	gw := newMockGateway(t)
	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-codex-serial",
		Workdir:            t.TempDir(),
		SessionsPath:       filepath.Join(daemonHome, "sessions.json"),
		MaxConcurrency:     2,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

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

	var inFlight atomic.Int32
	var maxOverlap atomic.Int32
	turn1Entered := make(chan struct{})
	releaseTurn1 := make(chan struct{})

	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				cur := inFlight.Add(1)
				for {
					prev := maxOverlap.Load()
					if cur <= prev || maxOverlap.CompareAndSwap(prev, cur) {
						break
					}
				}
				msgCh := make(chan agent.Message)
				resCh := make(chan agent.Result, 1)
				go func() {
					defer inFlight.Add(-1)
					defer close(msgCh)
					defer close(resCh)
					if acfg.TaskID == "task-codex-serial-1" {
						close(turn1Entered)
						<-releaseTurn1
					}
					resCh <- agent.Result{Status: "completed", Output: "ok"}
				}()
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		d.executeTask(context.Background(), protocol.DaemonTask{
			TaskID:      "task-codex-serial-1",
			RuntimeID:   "rt-codex",
			AgentID:     "agent-codex",
			Platform:    "codex",
			GroupID:     "grp-serial",
			SessionKey:  "grp-serial:agent-codex",
			Prompt:      "turn 1",
			IsOwnerTurn: true,
		})
	}()

	<-turn1Entered
	go func() {
		defer wg.Done()
		d.executeTask(context.Background(), protocol.DaemonTask{
			TaskID:      "task-codex-serial-2",
			RuntimeID:   "rt-codex",
			AgentID:     "agent-codex",
			Platform:    "codex",
			GroupID:     "grp-serial",
			SessionKey:  "grp-serial:agent-codex",
			Prompt:      "turn 2",
			IsOwnerTurn: true,
		})
	}()

	time.Sleep(80 * time.Millisecond)
	close(releaseTurn1)
	wg.Wait()

	if got := maxOverlap.Load(); got != 1 {
		t.Fatalf("same-scope Codex turns overlapped (max in-flight=%d, want 1)", got)
	}
}

// High #2: Poisoned "completed" turns must FAIL instead of reporting complete.
func TestDaemonPoisonedCompletedTurnReportsFailAndRetiresSession(t *testing.T) {
	cases := []struct {
		name           string
		output         string
		wantReasonHint string
	}{
		{
			name:           "prompt too long cannot be compacted",
			output:         "Prompt is too long · A single-exchange conversation cannot be compacted; please start a new session.",
			wantReasonHint: string(taskfailure.ReasonAgentContextOverflow),
		},
		{
			name:           "iteration limit",
			output:         "I reached the iteration limit before finishing.",
			wantReasonHint: FailureReasonIterationLimit,
		},
		{
			name:           "fallback meta message",
			output:         "Please put your final update inside the content string.",
			wantReasonHint: FailureReasonAgentFallbackMsg,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gw := newMockGateway(t)
			d, err := New(Config{
				ServerURL:          gw.server.URL,
				Token:              "pat_test_token",
				DaemonID:           "daemon-poisoned",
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

			d.mu.Lock()
			d.runtimes["rt-claude"] = runtimeBinding{
				runtimeID: "rt-claude",
				agentID:   "agent-claude",
				platform:  "claude",
				name:      "Claude",
				path:      "/usr/local/bin/claude",
				version:   "2.1.50",
			}
			d.mu.Unlock()

			d.saveSessionID("rt-claude", "sess-key-poison", "prior-sess-1")

			d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
				return &fakeBackend{
					run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
						msgCh := make(chan agent.Message)
						close(msgCh)
						resCh := make(chan agent.Result, 1)
						resCh <- agent.Result{
							Status:    "completed",
							Output:    tc.output,
							SessionID: "poisoned-sess-99",
						}
						close(resCh)
						return &agent.Session{Messages: msgCh, Result: resCh}, nil
					},
				}, nil
			}

			taskID := "task-poison-" + strings.ReplaceAll(tc.name, " ", "-")
			d.executeTask(context.Background(), protocol.DaemonTask{
				TaskID:      taskID,
				RuntimeID:   "rt-claude",
				AgentID:     "agent-claude",
				Platform:    "claude",
				GroupID:     "grp-poison",
				SessionKey:  "sess-key-poison",
				Prompt:      "do work",
				IsOwnerTurn: true,
			})

			gw.mu.Lock()
			_, gotComplete := gw.completedByTask[taskID]
			failReq, gotFail := gw.failedByTask[taskID]
			gw.mu.Unlock()

			if gotComplete {
				t.Fatalf("poisoned completed turn must NOT report /complete")
			}
			if !gotFail {
				t.Fatalf("poisoned completed turn must report /fail")
			}
			if failReq.Cancelled {
				t.Fatalf("poisoned completed turn must set cancelled=false")
			}
			if !strings.Contains(failReq.Error, tc.wantReasonHint) {
				t.Fatalf("fail error = %q, expected classified reason %q", failReq.Error, tc.wantReasonHint)
			}
			if got := d.getSavedSessionID("rt-claude", "sess-key-poison"); got != "" {
				t.Fatalf("expected poisoned session to be deleted from SessionStore, still got %q", got)
			}
		})
	}
}

// High #3: Envelope-level HTTP 200 errors (code >= 400), doJSONWithRetry, GetTaskStatus & WS reconnect reconcile.
func TestEnvelopeErrorClassificationRetryAndDecodeErrors(t *testing.T) {
	// 1. EffectiveStatus & terminal queue classification for HTTP 200 envelope errors.
	env404 := &APIError{Status: http.StatusOK, Code: 404, Reason: "TASK_NOT_FOUND", Msg: "task not found"}
	if env404.EffectiveStatus() != 404 {
		t.Fatalf("EffectiveStatus(200/404) = %d, want 404", env404.EffectiveStatus())
	}
	if !isAPIStatusError(env404, http.StatusNotFound) {
		t.Fatal("isAPIStatusError must match envelope 404")
	}
	if isTransientTerminalError(context.Background(), env404) {
		t.Fatal("envelope 404 must not be classified as transient")
	}
	if perm, notFound := isPermanentTerminalRejection(env404); !perm || !notFound {
		t.Fatalf("isPermanentTerminalRejection(200/404 TASK_NOT_FOUND) = (%v, %v), want (true, true)", perm, notFound)
	}

	env503 := &APIError{Status: http.StatusOK, Code: 503, Msg: "service unavailable"}
	if env503.EffectiveStatus() != 503 {
		t.Fatalf("EffectiveStatus(200/503) = %d, want 503", env503.EffectiveStatus())
	}
	if !isTransientTerminalError(context.Background(), env503) {
		t.Fatal("envelope 503 must be classified as transient")
	}
	if perm, _ := isPermanentTerminalRejection(env503); perm {
		t.Fatal("envelope 503 must not be permanent rejection")
	}

	// 2. HTTP 200 with envelope code 400 must NOT retry; HTTP 200 with envelope 503 MUST retry.
	var badReqAttempts atomic.Int32
	var malformedAttempts atomic.Int32
	var cancelRetryAttempts atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		switch r.URL.Path {
		case "/env-400":
			badReqAttempts.Add(1)
			_, _ = w.Write([]byte(`{"code":400,"msg":"invalid payload"}`))
		case "/bad-json":
			malformedAttempts.Add(1)
			_, _ = w.Write([]byte(`{not-valid-json`))
		case "/env-503":
			cancelRetryAttempts.Add(1)
			_, _ = w.Write([]byte(`{"code":503,"msg":"backend restarting"}`))
		}
	}))
	defer srv.Close()

	cli := NewClient(srv.URL, "pat_test")
	if err := cli.doJSONWithRetry(context.Background(), http.MethodPost, "/env-400", map[string]any{}, nil, []time.Duration{5 * time.Millisecond, 5 * time.Millisecond}); err == nil {
		t.Fatal("expected error for envelope 400")
	}
	if got := badReqAttempts.Load(); got != 1 {
		t.Fatalf("envelope 400 was retried %d times, want 1", got)
	}

	var decoded map[string]any
	if err := cli.doJSONWithRetry(context.Background(), http.MethodGet, "/bad-json", nil, &decoded, []time.Duration{5 * time.Millisecond, 5 * time.Millisecond}); err == nil {
		t.Fatal("expected decode error for malformed 200 OK JSON")
	}
	if got := malformedAttempts.Load(); got != 1 {
		t.Fatalf("malformed 200 OK JSON was retried %d times, want 1", got)
	}

	// 3. Cancellation during backoff sleep returns lastErr (the APIError), not context.Canceled.
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	err := cli.doJSONWithRetry(ctx, http.MethodPost, "/env-503", map[string]any{}, nil, []time.Duration{5 * time.Second})
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.EffectiveStatus() != 503 {
		t.Fatalf("expected lastErr (APIError 503) when backoff sleep cancelled, got %v", err)
	}
}

func TestGetTaskStatusAndReconcileActiveTaskCancellations(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/daemon/tasks/t-cancelled/status":
			_, _ = w.Write([]byte(`{"code":200,"data":{"taskId":"t-cancelled","status":"cancelled"}}`))
		case "/api/v1/daemon/tasks/t-running/status":
			_, _ = w.Write([]byte(`{"code":200,"data":{"taskId":"t-running","status":"running"}}`))
		case "/api/v1/daemon/tasks/t-old-gw/status":
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":404,"msg":"route not found"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":404,"msg":"route not found"}`))
		}
	}))
	defer srv.Close()

	cli := NewClient(srv.URL, "pat_test")
	// Older gateway 404 route-not-found must return (nil, nil).
	st, err := cli.GetTaskStatus(context.Background(), "t-old-gw")
	if err != nil || st != nil {
		t.Fatalf("GetTaskStatus(route 404) = (%#v, %v), want (nil, nil)", st, err)
	}

	d := &Daemon{
		client:      cli,
		logger:      slog.New(slog.NewTextHandler(io.Discard, nil)),
		activeTasks: make(map[string]*activeTaskHandle),
	}
	ctx1, cancel1 := context.WithCancel(context.Background())
	defer cancel1()
	ctx2, cancel2 := context.WithCancel(context.Background())
	defer cancel2()
	h1 := d.registerActiveTask("t-cancelled", cancel1)
	h2 := d.registerActiveTask("t-running", cancel2)

	d.reconcileActiveTaskCancellations(context.Background())

	if !h1.userCancelled.Load() || ctx1.Err() == nil {
		t.Fatal("expected cancelled task to be cancelled during WS reconnect reconciliation")
	}
	if h2.userCancelled.Load() || ctx2.Err() != nil {
		t.Fatal("running task must not be cancelled during reconciliation")
	}
}

// High #4 (env blocking)
func TestBlockedEnvKeysIncludeCursorVars(t *testing.T) {
	for _, key := range []string{"CURSOR_DATA_DIR", "cursor_data_dir", "CURSOR_MCP_AUTH_SOURCE", "cursor_mcp_auth_source"} {
		if !isBlockedEnvKey(key) {
			t.Fatalf("expected %q to be blocked in CustomEnv", key)
		}
	}
}

// High #5: Owner Codex fail-closed, models_cache.json fingerprinting, auto-memory disabled, SemanticInactivityTimeout, CHATBOT_TASK_ENV_FILE.
func TestDaemonOwnerCodexHomeFailsClosedWhenPrepareFails(t *testing.T) {
	// Place a regular file at CHATBOT_DAEMON_HOME so creating codex-homes / codex-sessions fails.
	blockerFile := filepath.Join(t.TempDir(), "not-a-dir")
	if err := os.WriteFile(blockerFile, []byte("block"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CHATBOT_DAEMON_HOME", blockerFile)
	t.Setenv("CHATBOT_DAEMON_CONFIG", "")
	t.Setenv("CODEX_HOME", t.TempDir())

	gw := newMockGateway(t)
	d, err := New(Config{
		ServerURL:          gw.server.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-codex-failclosed",
		Workdir:            t.TempDir(),
		SessionsPath:       filepath.Join(t.TempDir(), "sessions.json"),
		TerminalReportDir:  t.TempDir(),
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
	d.runtimes["rt-codex"] = runtimeBinding{
		runtimeID: "rt-codex",
		agentID:   "agent-codex",
		platform:  "codex",
		name:      "Codex",
		path:      "/usr/local/bin/codex",
		version:   "0.180.0",
	}
	d.mu.Unlock()

	backendCalled := false
	d.backendFactory = func(provider string, acfg agent.Config) (agent.Backend, error) {
		backendCalled = true
		return nil, errors.New("should never be called")
	}

	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-codex-owner-failclosed",
		RuntimeID:   "rt-codex",
		AgentID:     "agent-codex",
		Platform:    "codex",
		GroupID:     "grp-failclosed",
		SessionKey:  "grp-failclosed:agent-codex",
		Prompt:      "hello",
		IsOwnerTurn: true,
	})

	if backendCalled {
		t.Fatal("owner Codex turn must fail closed instead of falling back to ambient ~/.codex")
	}
	gw.mu.Lock()
	_, gotFail := gw.failedByTask["task-codex-owner-failclosed"]
	gw.mu.Unlock()
	if !gotFail {
		t.Fatal("expected owner Codex prepare failure to report /fail")
	}
}

func TestCodexModelsCacheFingerprintCopyAndInvalidation(t *testing.T) {
	sharedHome := t.TempDir()
	taskHome := t.TempDir()

	catalogPath := filepath.Join(sharedHome, "custom-catalog.json")
	if err := os.WriteFile(catalogPath, []byte(`{"models":["m1"]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfgA := "model = \"gpt-5.4\"\nmodel_provider = \"provider-a\"\nmodel_catalog_json = \"custom-catalog.json\"\n"
	if err := os.WriteFile(filepath.Join(sharedHome, "config.toml"), []byte(cfgA), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedHome, "models_cache.json"), []byte(`{"provider":"a"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	if err := prepareOwnerCodexHomeContents(taskHome, sharedHome, true, codexHomePrepareOptions{
		CodexVersion:     "0.180.0",
		AllowTaskEnvFile: true,
		inheritedEnv:     []string{"PATH=/usr/bin"},
		Logger:           logger,
	}, logger); err != nil {
		t.Fatalf("prepareOwnerCodexHomeContents(fresh): %v", err)
	}

	// models_cache.json must be a regular copy, NOT a symlink to sharedHome.
	dstCache := filepath.Join(taskHome, "models_cache.json")
	fi, err := os.Lstat(dstCache)
	if err != nil {
		t.Fatalf("lstat dst models_cache.json: %v", err)
	}
	if fi.Mode()&os.ModeSymlink != 0 {
		t.Fatal("models_cache.json must be copied, not symlinked to shared ~/.codex")
	}

	// Mutating task-local cache is preserved when config fingerprint is unchanged.
	if err := os.WriteFile(dstCache, []byte(`{"provider":"a-refreshed"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := prepareOwnerCodexHomeContents(taskHome, sharedHome, false, codexHomePrepareOptions{
		CodexVersion: "0.180.0",
		inheritedEnv: []string{"PATH=/usr/bin"},
		Logger:       logger,
	}, logger); err != nil {
		t.Fatalf("prepareOwnerCodexHomeContents(reuse same config): %v", err)
	}
	got, _ := os.ReadFile(dstCache)
	if string(got) != `{"provider":"a-refreshed"}` {
		t.Fatalf("expected task-local models_cache.json preserved on unchanged config, got %q", string(got))
	}

	// Switching provider in shared config.toml must invalidate stale models_cache.json!
	cfgB := "model = \"gpt-5.4\"\nmodel_provider = \"provider-b\"\nmodel_catalog_json = \"custom-catalog.json\"\n"
	if err := os.WriteFile(filepath.Join(sharedHome, "config.toml"), []byte(cfgB), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := prepareOwnerCodexHomeContents(taskHome, sharedHome, false, codexHomePrepareOptions{
		CodexVersion: "0.180.0",
		inheritedEnv: []string{"PATH=/usr/bin"},
		Logger:       logger,
	}, logger); err != nil {
		t.Fatalf("prepareOwnerCodexHomeContents(provider switch): %v", err)
	}
	if _, err := os.Stat(dstCache); !os.IsNotExist(err) {
		t.Fatalf("expected stale models_cache.json to be dropped after provider switch, stat err=%v", err)
	}
}

func TestEnsureCodexMemoryDisabledAndShellEnvTaskEnvFile(t *testing.T) {
	t.Setenv(ChatbotCodexMemoryEnv, "")
	cfgPath := filepath.Join(t.TempDir(), "config.toml")
	initial := `model = "gpt-5.4"

[features]
memories = true
keep_me = true

[memories]
generate_memories = true
use_memories = true
custom_opt = "stay"
`
	if err := os.WriteFile(cfgPath, []byte(initial), 0o600); err != nil {
		t.Fatal(err)
	}

	// Run twice to verify idempotency and valid TOML.
	for i := 0; i < 2; i++ {
		if err := ensureCodexMemoryDisabled(cfgPath, true, nil); err != nil {
			t.Fatalf("pass %d: ensureCodexMemoryDisabled: %v", i, err)
		}
	}
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	var parsed struct {
		Features map[string]any `toml:"features"`
		Memories map[string]any `toml:"memories"`
	}
	if err := toml.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("generated config.toml invalid TOML: %v\n%s", err, string(raw))
	}
	if parsed.Features["memories"] != false || parsed.Features["keep_me"] != true {
		t.Fatalf("unexpected [features]: %#v", parsed.Features)
	}
	if parsed.Memories["generate_memories"] != false || parsed.Memories["use_memories"] != false || parsed.Memories["custom_opt"] != "stay" {
		t.Fatalf("unexpected [memories]: %#v", parsed.Memories)
	}

	// Verify CHATBOT_TASK_ENV_FILE is allowed when explicit, denied when only inherited.
	inherited := []string{"PATH=/usr/bin", agent.TaskEnvFileEnv + "=/tmp/inherited.json", "CHATBOT_TOKEN=secret"}
	explicitOnly := map[string]string{agent.TaskEnvFileEnv: "/tmp/task.json", "CHATBOT_TOKEN": "blocked"}
	gotWithExplicit := codexShellEnvAllowlist(inherited, explicitOnly, []string{"CHATBOT_TOKEN"})
	wantWithExplicit := []string{agent.TaskEnvFileEnv, "PATH"}
	if !reflect.DeepEqual(gotWithExplicit, wantWithExplicit) {
		t.Fatalf("allowlist with explicit TaskEnvFileEnv = %#v, want %#v", gotWithExplicit, wantWithExplicit)
	}
	gotInheritedOnly := codexShellEnvAllowlist(inherited, nil, nil)
	if !reflect.DeepEqual(gotInheritedOnly, []string{"PATH"}) {
		t.Fatalf("allowlist with inherited-only TaskEnvFileEnv = %#v, want [PATH]", gotInheritedOnly)
	}
}

func TestCodexSemanticInactivityTimeoutAndLiveSupplementGating(t *testing.T) {
	t.Setenv("CHATBOT_CODEX_SEMANTIC_INACTIVITY_TIMEOUT", "")
	d := &Daemon{
		cfg: Config{
			IdleWatchdog: 15 * time.Minute,
			ToolWatchdog: 30 * time.Minute,
		},
	}
	if got := d.resolveCodexSemanticInactivityTimeout(); got != 30*time.Minute {
		t.Fatalf("resolveCodexSemanticInactivityTimeout() = %v, want 30m", got)
	}
	d.cfg.ToolWatchdog = 5 * time.Minute
	d.cfg.IdleWatchdog = 5 * time.Minute
	if got := d.resolveCodexSemanticInactivityTimeout(); got != 10*time.Minute {
		t.Fatalf("resolveCodexSemanticInactivityTimeout(small watchdogs) = %v, want 10m floor", got)
	}

	for _, enabled := range []string{"claude", "codex", "pi", "omp", "grok"} {
		if !providerSupportsLiveTaskSupplement(enabled) {
			t.Fatalf("expected providerSupportsLiveTaskSupplement(%q) == true", enabled)
		}
	}
	for _, disabled := range []string{"cursor", "antigravity", "opencode", "copilot"} {
		if providerSupportsLiveTaskSupplement(disabled) {
			t.Fatalf("expected providerSupportsLiveTaskSupplement(%q) == false", disabled)
		}
	}
}

// Medium #6: Claude .mcp.json fail-soft + canonical symlink path matching.
func TestClaudeMcpJsonFailSoftAndCanonicalProjectLookup(t *testing.T) {
	home := t.TempDir()
	realWorkdir := t.TempDir()
	linkParent := t.TempDir()
	symlinkWorkdir := filepath.Join(linkParent, "proj-link")
	if err := os.Symlink(realWorkdir, symlinkWorkdir); err != nil {
		t.Skipf("symlink unsupported: %v", err)
	}

	// Write malformed <workdir>/.mcp.json AND valid ~/.claude.json with user + local project keyed via symlink!
	if err := os.WriteFile(filepath.Join(realWorkdir, ".mcp.json"), []byte(`{bad json`), 0o600); err != nil {
		t.Fatal(err)
	}
	claudeJSON, err := json.Marshal(map[string]any{
		"mcpServers": map[string]any{
			"user-srv": map[string]any{"command": "user-bin"},
		},
		"projects": map[string]any{
			symlinkWorkdir: map[string]any{
				"mcpServers": map[string]any{
					"local-srv": map[string]any{"command": "local-bin"},
				},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".claude.json"), claudeJSON, 0o600); err != nil {
		t.Fatal(err)
	}

	servers, supported, err := loadClaudeRuntimeMcpServerConfigs(home, realWorkdir, nil)
	if err != nil {
		t.Fatalf("malformed .mcp.json must fail-soft, got error: %v", err)
	}
	if !supported {
		t.Fatal("expected supported=true")
	}
	if _, ok := servers["user-srv"]; !ok {
		t.Fatalf("user-srv from ~/.claude.json was dropped: %#v", servers)
	}
	if _, ok := servers["local-srv"]; !ok {
		t.Fatalf("local-srv under symlinked project key was not matched: %#v", servers)
	}
}

// Medium #7: HTTP/2 keepalive transport, custom CA roots, and untimeouted downloadHTTP client.
func TestHTTPTransportResilienceAndRootCALoading(t *testing.T) {
	cli := NewClient("https://example.com", "pat_test")
	tr, ok := cli.http.Transport.(*http.Transport)
	if !ok || tr == nil {
		t.Fatalf("expected dedicated *http.Transport, got %T", cli.http.Transport)
	}
	if tr == http.DefaultTransport {
		t.Fatal("client must clone http.DefaultTransport rather than mutating global default")
	}
	if tr.HTTP2 == nil || tr.HTTP2.SendPingTimeout != 15*time.Second || tr.HTTP2.PingTimeout != 10*time.Second {
		t.Fatalf("unexpected HTTP2 ping config: %+v", tr.HTTP2)
	}
	if cli.downloadHTTP == nil || cli.downloadHTTP.Timeout != 0 {
		t.Fatalf("downloadHTTP must have Timeout=0, got %+v", cli.downloadHTTP)
	}

	// Generate a self-signed PEM certificate to test buildDaemonRootCAs on darwin/windows vs linux.
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "test-ca"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		IsCA:         true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})

	poolDarwin, warnsDarwin := buildDaemonRootCAs(daemonRootCASources{
		goos: "darwin",
		getenv: func(k string) string {
			if k == "SSL_CERT_FILE" {
				return "/fake/ca.pem"
			}
			return ""
		},
		readFile:   func(string) ([]byte, error) { return pemBytes, nil },
		systemPool: func() (*x509.CertPool, error) { return x509.NewCertPool(), nil },
	})
	if poolDarwin == nil || len(warnsDarwin) != 0 {
		t.Fatalf("expected darwin SSL_CERT_FILE to load cleanly, pool=%v warns=%v", poolDarwin, warnsDarwin)
	}
	poolLinux, _ := buildDaemonRootCAs(daemonRootCASources{
		goos: "linux",
		getenv: func(k string) string {
			if k == "SSL_CERT_FILE" {
				return "/fake/ca.pem"
			}
			return ""
		},
		readFile:   func(string) ([]byte, error) { return pemBytes, nil },
		systemPool: func() (*x509.CertPool, error) { return x509.NewCertPool(), nil },
	})
	if poolLinux != nil {
		t.Fatal("linux already honors SSL_CERT_FILE natively and should return nil extra pool")
	}
}

// Medium #8: Empty skills sync clears deleted skills + Windows path case-insensitive relativizeHomePath.
func TestLocalSkillsEmptySyncClearsDeletedSkillsAndWindowsPathCase(t *testing.T) {
	if got := relativizeHomePathForOS(`c:\Users\Alice\.claude\skills\foo`, `C:\Users\Alice`, "windows"); got != "~/.claude/skills/foo" {
		t.Fatalf("relativizeHomePathForOS(windows) = %q, want ~/.claude/skills/foo", got)
	}
	if got := relativizeHomePathForOS(`C:\Users\Alice`, `c:\users\alice`, "windows"); got != "~" {
		t.Fatalf("relativizeHomePathForOS(windows exact) = %q, want ~", got)
	}

	var mu sync.Mutex
	var synced [][]protocol.SkillEntry
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/daemon/register":
			_, _ = w.Write([]byte(`{"code":200,"data":{"daemonId":"d-skills","runtimes":[{"runtimeId":"rt-1","agentId":"agent-1","platform":"claude","name":"Claude"}]}}`))
		case "/api/v1/daemon/agents/agent-1/skills":
			var req protocol.SyncAgentSkillsRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			mu.Lock()
			synced = append(synced, req.Skills)
			mu.Unlock()
			_, _ = w.Write([]byte(`{"code":200,"data":{}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	currentSkills := []protocol.SkillEntry{{Key: "my-skill", Name: "my-skill", Enabled: true}}
	d, err := New(Config{
		ServerURL:          srv.URL,
		Token:              "pat_test",
		DaemonID:           "d-skills",
		Workdir:            t.TempDir(),
		SessionsPath:       filepath.Join(t.TempDir(), "sessions.json"),
		TerminalReportDir:  t.TempDir(),
		MaxConcurrency:     1,
		PollInterval:       5 * time.Second,
		HeartbeatInterval:  5 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	d.scanSkillsFn = func(platform string) ([]protocol.SkillEntry, error) {
		return currentSkills, nil
	}

	probed := []ProbedAgent{{Platform: "claude", Name: "Claude", Path: "/usr/local/bin/claude", Version: "2.1.50"}}
	if err := d.registerProbedAgents(context.Background(), probed); err != nil {
		t.Fatalf("first registerProbedAgents: %v", err)
	}

	// User deletes all local skills -> ScanLocalSkills succeeds with empty slice.
	currentSkills = []protocol.SkillEntry{}
	if err := d.registerProbedAgents(context.Background(), probed); err != nil {
		t.Fatalf("second registerProbedAgents: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(synced) != 2 {
		t.Fatalf("expected 2 SyncAgentSkills calls (initial + empty clear), got %d: %#v", len(synced), synced)
	}
	if len(synced[1]) != 0 || synced[1] == nil {
		t.Fatalf("expected second sync to send non-nil empty slice [], got %#v", synced[1])
	}
	d.mu.RLock()
	cachedLen := len(d.runtimes["rt-1"].skills)
	d.mu.RUnlock()
	if cachedLen != 0 {
		t.Fatalf("expected cached runtime skills cleared to 0, still got %d", cachedLen)
	}
}

// Medium #9: Agent probe ChatGPT.app bundle paths & login shell script hardening.
func TestAgentProbeCodexBundlesAndLoginShellCanonicalization(t *testing.T) {
	if runtime.GOOS == "darwin" {
		paths := codexDesktopAppBundlePaths()
		joined := strings.Join(paths, "\n")
		for _, want := range []string{
			"/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
			"/Applications/ChatGPT.app/Contents/Resources/codex",
			"/Applications/Codex.app/Contents/Resources/codex",
		} {
			if !strings.Contains(joined, want) {
				t.Fatalf("codexDesktopAppBundlePaths missing %q:\n%s", want, joined)
			}
		}
	}

	script := buildLoginShellResolveScript("__MARKER__")
	for _, want := range []string{"unalias", "unset -f", "pwd -P"} {
		if !strings.Contains(script, want) {
			t.Fatalf("login shell script missing %q: %s", want, script)
		}
	}
	if loginShellResolveFlag("/bin/zsh") != "-ilc" || loginShellResolveFlag("/bin/bash") != "-ilc" || loginShellResolveFlag("/bin/sh") != "-lc" {
		t.Fatal("unexpected loginShellResolveFlag mapping")
	}

	if runtime.GOOS != "windows" {
		// Create a symlinked bin dir (simulating fnm/nvm multishell) and verify
		// resolveAgentsViaLoginShell canonicalizes it via pwd -P.
		realBin := t.TempDir()
		realTool := filepath.Join(realBin, "chatbot-probe-test-bin")
		if err := os.WriteFile(realTool, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		linkBin := filepath.Join(t.TempDir(), "multishell-bin")
		if err := os.Symlink(realBin, linkBin); err != nil {
			t.Skipf("symlink unsupported: %v", err)
		}
		t.Setenv("SHELL", "/bin/sh")
		t.Setenv("PATH", linkBin+string(os.PathListSeparator)+os.Getenv("PATH"))
		got := resolveAgentsViaLoginShell(context.Background(), []string{"chatbot-probe-test-bin"})
		wantDir, _ := filepath.EvalSymlinks(realBin)
		wantPath := filepath.Join(wantDir, "chatbot-probe-test-bin")
		if got["chatbot-probe-test-bin"] != wantPath {
			t.Fatalf("resolved path = %q, want canonical %q", got["chatbot-probe-test-bin"], wantPath)
		}
	}
}

// Medium #11: Atomic writes refuse symlinks + GC prunes stale (>30d) Codex session stores.
func TestAtomicWritesRefuseSymlinksAndGCPrunesStaleCodexSessions(t *testing.T) {
	dir := t.TempDir()
	realTarget := filepath.Join(dir, "real.json")
	if err := os.WriteFile(realTarget, []byte(`{"orig":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	symSess := filepath.Join(dir, "sessions-link.json")
	symCfg := filepath.Join(dir, "config-link.json")
	if err := os.Symlink(realTarget, symSess); err == nil {
		if err := writeSessionsAtomic(symSess, []byte(`{}`)); err == nil {
			t.Fatal("writeSessionsAtomic must refuse overwriting a symlink")
		}
	}
	if err := os.Symlink(realTarget, symCfg); err == nil {
		if err := writeConfigAtomic(symCfg, []byte(`{}`)); err == nil {
			t.Fatal("writeConfigAtomic must refuse overwriting a symlink")
		}
	}

	// Codex session store GC: >30d untouched store is pruned; active scope & recent store are kept.
	sessionsRoot := t.TempDir()
	now := time.Now()
	oldTime := now.Add(-35 * 24 * time.Hour)
	recentTime := now.Add(-5 * 24 * time.Hour)

	staleStore := filepath.Join(sessionsRoot, "stale-scope-hash")
	activeStore := filepath.Join(sessionsRoot, "active-scope-hash")
	recentStore := filepath.Join(sessionsRoot, "recent-scope-hash")
	for _, p := range []string{staleStore, activeStore, recentStore} {
		if err := os.MkdirAll(p, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(staleStore, "rollout.jsonl"), []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(activeStore, "rollout.jsonl"), []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(recentStore, "rollout.jsonl"), []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_ = os.Chtimes(filepath.Join(staleStore, "rollout.jsonl"), oldTime, oldTime)
	_ = os.Chtimes(staleStore, oldTime, oldTime)
	_ = os.Chtimes(filepath.Join(activeStore, "rollout.jsonl"), oldTime, oldTime)
	_ = os.Chtimes(activeStore, oldTime, oldTime)
	_ = os.Chtimes(filepath.Join(recentStore, "rollout.jsonl"), recentTime, recentTime)
	_ = os.Chtimes(recentStore, recentTime, recentTime)

	removed := runDaemonTempGCWithSessionsIn(
		"",
		"",
		sessionsRoot,
		now,
		defaultDaemonTempGCMaxAge,
		defaultCodexSessionsGCMaxAge,
		map[string]struct{}{activeStore: {}},
		nil,
	)
	if removed != 1 {
		t.Fatalf("removed = %d, want 1", removed)
	}
	if _, err := os.Stat(staleStore); !os.IsNotExist(err) {
		t.Fatalf("expected stale (>30d) Codex session store to be pruned, stat err=%v", err)
	}
	if _, err := os.Stat(activeStore); err != nil {
		t.Fatalf("active Codex session store must not be pruned: %v", err)
	}
	if _, err := os.Stat(recentStore); err != nil {
		t.Fatalf("recent (<30d) Codex session store must not be pruned: %v", err)
	}
}
