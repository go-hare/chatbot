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
	"sync/atomic"
	"testing"
	"time"

	"chatbot/daemon/pkg/agent"
	"chatbot/daemon/pkg/protocol"
)

func TestTerminalReportQueueSurvivesRestartAndReplaysOnRecovery(t *testing.T) {
	var (
		mu             sync.Mutex
		failComplete   atomic.Bool
		completedTasks = make(map[string]protocol.TaskCompleteRequest)
	)
	failComplete.Store(true)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/complete") {
			if failComplete.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"code":503,"reason":"UNAVAILABLE","msg":"gateway restarting"}`))
				return
			}
			var req protocol.TaskCompleteRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			trimmed := strings.TrimPrefix(r.URL.Path, "/api/v1/daemon/tasks/")
			taskID, _, _ := strings.Cut(trimmed, "/")
			mu.Lock()
			completedTasks[taskID] = req
			mu.Unlock()
			writeEnvelope(w, map[string]any{"completed": true})
			return
		}
		writeEnvelope(w, map[string]any{"ok": true})
	}))
	defer srv.Close()

	reportDir := t.TempDir()
	cfg := Config{
		ServerURL:         srv.URL,
		Token:             "mdt_secret_token_never_persist",
		DaemonID:          "daemon-crash-test",
		Workdir:           t.TempDir(),
		TerminalReportDir: reportDir,
	}

	// Instance 1: gateway is 503 -> deliverTerminalReportOnce persists report to disk.
	d1, err := New(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("New d1: %v", err)
	}
	defer d1.Close()

	rep := pendingTerminalReport{
		TaskID: "task-outbox-1",
		Kind:   terminalReportKindComplete,
		Complete: &protocol.TaskCompleteRequest{
			Output:    "durable answer",
			SessionID: "sess-durable-1",
		},
	}
	if err := d1.terminalReports.save(rep); err != nil {
		t.Fatalf("save pending report: %v", err)
	}
	settled, delErr := d1.deliverTerminalReportOnce(context.Background(), d1.client.WithToken("mtt_ephemeral_never_persist"), rep)
	if settled || delErr == nil {
		t.Fatalf("expected unsettled transient 503, got settled=%v err=%v", settled, delErr)
	}

	// Verify file on disk has 0600 perms and contains NO bearer tokens!
	reportPath := d1.terminalReports.filePathForTask("task-outbox-1")
	info, err := os.Stat(reportPath)
	if err != nil {
		t.Fatalf("expected persisted report on disk: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600 file perms, got %o", info.Mode().Perm())
	}
	rawBytes, _ := os.ReadFile(reportPath)
	if strings.Contains(string(rawBytes), "mdt_secret_token") || strings.Contains(string(rawBytes), "mtt_ephemeral") {
		t.Fatalf("security violation: bearer token leaked into disk outbox file: %s", string(rawBytes))
	}

	// Verify holdTask is atomic (second insert returns false to block duplicate execution)
	// and claimRecoveryHeldTaskIDs includes the persisted disk report!
	if !d1.holdTask("task-inflight-2") {
		t.Fatalf("first holdTask should succeed")
	}
	if d1.holdTask("task-inflight-2") {
		t.Fatalf("duplicate holdTask must return false")
	}
	held, ok := d1.claimRecoveryHeldTaskIDs()
	if !ok || len(held) != 2 || held[0] != "task-inflight-2" || held[1] != "task-outbox-1" {
		t.Fatalf("expected union of held + on-disk task IDs, got (%+v, %v)", held, ok)
	}

	// Simulate daemon restart: brand-new Daemon instance d2 with same TerminalReportDir, gateway recovers (200).
	failComplete.Store(false)
	d2, err := New(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("New d2: %v", err)
	}
	defer d2.Close()

	if rem := d2.replayPendingTerminalReportsOnce(context.Background()); rem != 0 {
		t.Fatalf("expected 0 remaining reports after replay, got %d", rem)
	}

	mu.Lock()
	got, ok := completedTasks["task-outbox-1"]
	mu.Unlock()
	if !ok || got.Output != "durable answer" || got.SessionID != "sess-durable-1" {
		t.Fatalf("expected replayed completion on gateway, got (%+v, %v)", got, ok)
	}
	if _, err := os.Stat(reportPath); !os.IsNotExist(err) {
		t.Fatalf("expected acknowledged report file to be deleted, stat err=%v", err)
	}
}

func TestTerminalReportQueuePermanentQuarantineAndTmpRecovery(t *testing.T) {
	var (
		mu          sync.Mutex
		failCompCnt int
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/complete") {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"code":400,"reason":"INVALID_ARGUMENT","msg":"payload rejected"}`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/fail") {
			mu.Lock()
			failCompCnt++
			mu.Unlock()
			writeEnvelope(w, map[string]any{"failed": true})
			return
		}
		writeEnvelope(w, map[string]any{"ok": true})
	}))
	defer srv.Close()

	reportDir := t.TempDir()
	d, err := New(Config{
		ServerURL:         srv.URL,
		Token:             "mdt_quarantine_test",
		DaemonID:          "daemon-q-1",
		Workdir:           t.TempDir(),
		TerminalReportDir: reportDir,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer d.Close()

	now := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	d.terminalReports.nowFunc = func() time.Time { return now }

	// Test orphaned .tmp file recovery in list().
	tmpName := d.terminalReports.fileNameForTask("task-tmp-recover") + ".tmp.deadbeef"
	tmpData, _ := json.Marshal(pendingTerminalReport{
		Version:   1,
		TaskID:    "task-tmp-recover",
		Kind:      terminalReportKindFail,
		Fail:      &protocol.TaskFailRequest{Error: "crash mid-write"},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err := os.WriteFile(filepath.Join(d.terminalReports.dir, tmpName), tmpData, 0o600); err != nil {
		t.Fatalf("write tmp: %v", err)
	}
	listed, err := d.terminalReports.list()
	if err != nil || len(listed) != 1 || listed[0].TaskID != "task-tmp-recover" {
		t.Fatalf("expected orphaned .tmp recovery, got (%+v, %v)", listed, err)
	}
	_ = d.terminalReports.delete("task-tmp-recover")

	// Test permanent rejection quarantine requires >= 3 rejections AND >= 10 minutes elapsed.
	rep := pendingTerminalReport{
		TaskID:   "task-bad-400",
		Kind:     terminalReportKindComplete,
		Complete: &protocol.TaskCompleteRequest{Output: "bad"},
	}
	_ = d.terminalReports.save(rep)

	// Attempt 1 & 2 (t=0, t=2m): must NOT quarantine yet.
	for i := 0; i < 2; i++ {
		cur, _, _ := d.terminalReports.get("task-bad-400")
		settled, _ := d.deliverTerminalReportOnce(context.Background(), d.client, cur)
		if settled {
			t.Fatalf("attempt %d must not quarantine early", i+1)
		}
		now = now.Add(2 * time.Minute)
	}
	// Attempt 3 at t=4m (< 10m): still must NOT quarantine!
	cur, _, _ := d.terminalReports.get("task-bad-400")
	if settled, _ := d.deliverTerminalReportOnce(context.Background(), d.client, cur); settled {
		t.Fatalf("attempt 3 before 10m window must not quarantine yet")
	}

	// Attempt 4 at t=11m (>= 3 rejections AND >= 10m): MUST quarantine to failed/ AND send compensation /fail!
	now = now.Add(7 * time.Minute)
	cur, _, _ = d.terminalReports.get("task-bad-400")
	if settled, _ := d.deliverTerminalReportOnce(context.Background(), d.client, cur); !settled {
		t.Fatalf("attempt 4 after >=3 rejections and >=10m must quarantine")
	}

	if _, exists, _ := d.terminalReports.get("task-bad-400"); exists {
		t.Fatalf("quarantined report must be removed from pending dir")
	}
	failedPath := filepath.Join(d.terminalReports.failedDir, d.terminalReports.fileNameForTask("task-bad-400"))
	if _, err := os.Stat(failedPath); err != nil {
		t.Fatalf("expected quarantined report in failed/, err=%v", err)
	}
	mu.Lock()
	gotFailComp := failCompCnt
	mu.Unlock()
	if gotFailComp != 1 {
		t.Fatalf("expected 1 compensation /fail call for quarantined complete report, got %d", gotFailComp)
	}
}

func TestDaemonPrepareLeaseExtenderAndEarlySessionPin(t *testing.T) {
	var (
		mu          sync.Mutex
		leaseCount  int
		pinnedSids  []string
		started     bool
		completed   bool
		pinSignalCh = make(chan string, 2)
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		trimmed := strings.TrimPrefix(r.URL.Path, "/api/v1/daemon/tasks/")
		_, action, _ := strings.Cut(trimmed, "/")
		switch action {
		case "prepare-lease":
			mu.Lock()
			leaseCount++
			mu.Unlock()
		case "start":
			mu.Lock()
			started = true
			mu.Unlock()
		case "session":
			var req protocol.PinTaskSessionRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			mu.Lock()
			pinnedSids = append(pinnedSids, req.SessionID)
			mu.Unlock()
			select {
			case pinSignalCh <- req.SessionID:
			default:
			}
		case "complete":
			mu.Lock()
			completed = true
			mu.Unlock()
		}
		if strings.HasPrefix(r.URL.Path, "/api/v1/uploads/") {
			// Slow attachment download so prepare-lease extender ticks at least once!
			time.Sleep(120 * time.Millisecond)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("attachment-bytes"))
			return
		}
		writeEnvelope(w, map[string]any{"ok": true})
	}))
	defer srv.Close()

	d, err := New(Config{
		ServerURL:         srv.URL,
		Token:             "mdt_lease_test",
		DaemonID:          "daemon-lease-1",
		Workdir:           t.TempDir(),
		TerminalReportDir: t.TempDir(),
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer d.Close()
	d.prepareLeaseInterval = 35 * time.Millisecond
	d.backendFactory = func(provider string, cfg agent.Config) (agent.Backend, error) {
		return &fakeBackend{
			run: func(ctx context.Context, prompt string, opts agent.ExecOptions) (*agent.Session, error) {
				msgCh := make(chan agent.Message, 4)
				resCh := make(chan agent.Result, 1)
				go func() {
					msgCh <- agent.Message{Type: agent.MessageStatus, Status: "running", SessionID: "sess-early-pin-99"}
					msgCh <- agent.Message{Type: agent.MessageText, Content: "done"}
					close(msgCh)
					resCh <- agent.Result{Status: "completed", Output: "done", SessionID: "sess-early-pin-99"}
					close(resCh)
				}()
				return &agent.Session{Messages: msgCh, Result: resCh}, nil
			},
		}, nil
	}

	d.executeTask(context.Background(), protocol.DaemonTask{
		TaskID:      "task-lease-pin-1",
		RuntimeID:   "daemon-lease-1:claude",
		Platform:    "claude",
		IsOwnerTurn: true,
		SessionKey:  "grp-1:agent-1",
		Prompt:      "hello",
		Attachments: []protocol.TaskAttachment{
			{ID: "upl-1", Name: "doc.txt", MimeType: "text/plain", Size: 16, URL: "/api/v1/uploads/upl-1/doc.txt"},
		},
	})

	select {
	case sid := <-pinSignalCh:
		if sid != "sess-early-pin-99" {
			t.Fatalf("unexpected pinned session ID: %q", sid)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for early PinTaskSession call")
	}

	mu.Lock()
	defer mu.Unlock()
	if leaseCount < 1 {
		t.Fatalf("expected prepare-lease to fire during slow staging, got count=%d", leaseCount)
	}
	if !started || !completed {
		t.Fatalf("expected started=%v completed=%v", started, completed)
	}
	if len(pinnedSids) != 1 || pinnedSids[0] != "sess-early-pin-99" {
		t.Fatalf("expected exactly 1 early session pin, got %+v", pinnedSids)
	}
}

func TestIsPermanentTerminalRejectionRoute404VsTaskNotFound(t *testing.T) {
	cases := []struct {
		name           string
		err            error
		wantPermanent  bool
		wantIsNotFound bool
	}{
		{
			name:           "gateway route 404 chinese with NOT_FOUND reason is transient",
			err:            &APIError{Status: http.StatusNotFound, Reason: "NOT_FOUND", Msg: "路由不存在"},
			wantPermanent:  false,
			wantIsNotFound: false,
		},
		{
			name:           "gateway route 404 english with NOT_FOUND reason is transient",
			err:            &APIError{Status: http.StatusNotFound, Reason: "NOT_FOUND", Msg: "Route Not Found"},
			wantPermanent:  false,
			wantIsNotFound: false,
		},
		{
			name:           "generic proxy 404 with NOT_FOUND reason is transient",
			err:            &APIError{Status: http.StatusNotFound, Reason: "NOT_FOUND", Msg: "404 page not found"},
			wantPermanent:  false,
			wantIsNotFound: false,
		},
		{
			name:           "semantic TASK_NOT_FOUND reason is permanent not-found",
			err:            &APIError{Status: http.StatusNotFound, Reason: "TASK_NOT_FOUND", Msg: "missing"},
			wantPermanent:  true,
			wantIsNotFound: true,
		},
		{
			name:           "semantic task not found english msg is permanent not-found",
			err:            &APIError{Status: http.StatusNotFound, Reason: "NOT_FOUND", Msg: "task not found"},
			wantPermanent:  true,
			wantIsNotFound: true,
		},
		{
			name:           "semantic task not found chinese msg is permanent not-found",
			err:            &APIError{Status: http.StatusNotFound, Reason: "NOT_FOUND", Msg: "任务不存在"},
			wantPermanent:  true,
			wantIsNotFound: true,
		},
		{
			name:           "400 bad request is permanent non-notfound",
			err:            &APIError{Status: http.StatusBadRequest, Reason: "INVALID_ARGUMENT", Msg: "bad"},
			wantPermanent:  true,
			wantIsNotFound: false,
		},
		{
			name:           "403 forbidden is permanent non-notfound",
			err:            &APIError{Status: http.StatusForbidden, Reason: "FORBIDDEN", Msg: "denied"},
			wantPermanent:  true,
			wantIsNotFound: false,
		},
		{
			name:           "503 unavailable is transient",
			err:            &APIError{Status: http.StatusServiceUnavailable, Reason: "UNAVAILABLE", Msg: "restarting"},
			wantPermanent:  false,
			wantIsNotFound: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			perm, notFound := isPermanentTerminalRejection(tc.err)
			if perm != tc.wantPermanent || notFound != tc.wantIsNotFound {
				t.Fatalf("isPermanentTerminalRejection(%v) = (%v, %v), want (%v, %v)", tc.err, perm, notFound, tc.wantPermanent, tc.wantIsNotFound)
			}
		})
	}
}

func TestTerminalReportQueuePreservesCorruptFutureVersionAndFailsClosed(t *testing.T) {
	reportDir := t.TempDir()
	d, err := New(Config{
		ServerURL:         "http://127.0.0.1:7900",
		Token:             "mdt_corrupt_test",
		DaemonID:          "daemon-corrupt-1",
		Workdir:           t.TempDir(),
		TerminalReportDir: reportDir,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer d.Close()

	// Save one valid report.
	validRep := pendingTerminalReport{
		TaskID:   "task-valid-1",
		Kind:     terminalReportKindComplete,
		Complete: &protocol.TaskCompleteRequest{Output: "ok"},
	}
	if err := d.terminalReports.save(validRep); err != nil {
		t.Fatalf("save valid: %v", err)
	}

	// Write a future schema version file (must be rejected & preserved).
	futurePath := d.terminalReports.filePathForTask("task-future-v2")
	futureRaw, _ := json.Marshal(pendingTerminalReport{
		Version:  99,
		TaskID:   "task-future-v2",
		Kind:     terminalReportKindComplete,
		Complete: &protocol.TaskCompleteRequest{Output: "future"},
	})
	if err := os.WriteFile(futurePath, futureRaw, 0o600); err != nil {
		t.Fatal(err)
	}

	// Write a hash-mismatched file (must be rejected & preserved).
	mismatchPath := filepath.Join(d.terminalReports.dir, "not-matching-hash.json")
	mismatchRaw, _ := json.Marshal(pendingTerminalReport{
		Version: 1,
		TaskID:  "task-mismatch-1",
		Kind:    terminalReportKindFail,
		Fail:    &protocol.TaskFailRequest{Error: "err"},
	})
	if err := os.WriteFile(mismatchPath, mismatchRaw, 0o600); err != nil {
		t.Fatal(err)
	}

	// Write a corrupt .tmp file (must be preserved, never deleted).
	corruptTmpPath := filepath.Join(d.terminalReports.dir, d.terminalReports.fileNameForTask("task-corrupt-tmp")+".tmp.abcdef")
	if err := os.WriteFile(corruptTmpPath, []byte("{truncated"), 0o600); err != nil {
		t.Fatal(err)
	}

	reports, listErr := d.terminalReports.list()
	if listErr == nil {
		t.Fatal("expected list() to return joined error for future-version/mismatch/corrupt files")
	}
	if len(reports) != 1 || reports[0].TaskID != "task-valid-1" {
		t.Fatalf("expected valid report to still be returned alongside errors, got %+v", reports)
	}

	// All bad files must remain preserved on disk.
	for _, p := range []string{futurePath, mismatchPath, corruptTmpPath} {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("expected %s to be preserved on disk, stat err=%v", p, err)
		}
	}

	// claimRecoveryHeldTaskIDs must fail closed (ok=false) when list() has errors.
	if held, ok := d.claimRecoveryHeldTaskIDs(); ok {
		t.Fatalf("expected claimRecoveryHeldTaskIDs to fail closed on corrupt queue, got (%+v, true)", held)
	}
}

func TestTerminalReportQuarantineHappensBeforeFailCompensation(t *testing.T) {
	var (
		mu                       sync.Mutex
		failedFileExistedOnComp  bool
		pendingFileRemovedOnComp bool
		failCompCalls            int
	)
	var failedPath, pendingPath string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/complete") {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"code":400,"reason":"INVALID_ARGUMENT","msg":"rejected"}`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/fail") {
			mu.Lock()
			failCompCalls++
			_, fErr := os.Stat(failedPath)
			_, pErr := os.Stat(pendingPath)
			failedFileExistedOnComp = fErr == nil
			pendingFileRemovedOnComp = os.IsNotExist(pErr)
			mu.Unlock()
			writeEnvelope(w, map[string]any{"failed": true})
			return
		}
		writeEnvelope(w, map[string]any{"ok": true})
	}))
	defer srv.Close()

	d, err := New(Config{
		ServerURL:         srv.URL,
		Token:             "mdt_order_test",
		DaemonID:          "daemon-order-1",
		Workdir:           t.TempDir(),
		TerminalReportDir: t.TempDir(),
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer d.Close()

	now := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	d.terminalReports.nowFunc = func() time.Time { return now }
	first := now.Add(-15 * time.Minute)
	rep := pendingTerminalReport{
		Version:                   1,
		TaskID:                    "task-order-1",
		Kind:                      terminalReportKindComplete,
		Complete:                  &protocol.TaskCompleteRequest{Output: "precious output"},
		PermanentRejectionCount:   2,
		FirstPermanentRejectionAt: &first,
	}
	if err := d.terminalReports.save(rep); err != nil {
		t.Fatal(err)
	}
	failedPath = filepath.Join(d.terminalReports.failedDir, d.terminalReports.fileNameForTask(rep.TaskID))
	pendingPath = d.terminalReports.filePathForTask(rep.TaskID)

	settled, _ := d.deliverTerminalReportOnce(context.Background(), d.client, rep)
	if !settled {
		t.Fatal("expected report to be quarantined and settled")
	}
	mu.Lock()
	defer mu.Unlock()
	if failCompCalls != 1 {
		t.Fatalf("failCompCalls = %d, want 1", failCompCalls)
	}
	if !failedFileExistedOnComp || !pendingFileRemovedOnComp {
		t.Fatalf("expected quarantine to complete BEFORE /fail compensation (failedExisted=%v pendingRemoved=%v)", failedFileExistedOnComp, pendingFileRemovedOnComp)
	}
}
