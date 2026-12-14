package daemon

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestDoJSONWithRetryRetriesTransient5xxThenSucceeds(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if n < 3 {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"code":502,"msg":"gateway restarting"}`))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"code":200,"data":{"completed":true}}`))
	}))
	defer srv.Close()

	cli := NewClient(srv.URL, "pat_test")
	schedule := []time.Duration{5 * time.Millisecond, 5 * time.Millisecond, 5 * time.Millisecond}
	var out map[string]any
	if err := cli.doJSONWithRetry(context.Background(), http.MethodPost, "/api/v1/daemon/tasks/t1/complete", map[string]any{"output": "ok"}, &out, schedule); err != nil {
		t.Fatalf("expected transient 502 retry to succeed, got %v", err)
	}
	if got := attempts.Load(); got != 3 {
		t.Fatalf("expected 3 attempts, got %d", got)
	}
}

func TestDoJSONWithRetryDoesNotRetryClient4xx(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"code":404,"msg":"not found"}`))
	}))
	defer srv.Close()

	cli := NewClient(srv.URL, "pat_test")
	schedule := []time.Duration{5 * time.Millisecond, 5 * time.Millisecond}
	err := cli.doJSONWithRetry(context.Background(), http.MethodPost, "/api/v1/daemon/tasks/t1/complete", map[string]any{}, nil, schedule)
	if err == nil {
		t.Fatal("expected 404 error")
	}
	if got := attempts.Load(); got != 1 {
		t.Fatalf("404 must not be retried, got %d attempts", got)
	}
}

func TestClientWithTokenAndClaimTaskSupplements(t *testing.T) {
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":200,"data":{"supplements":[{"id":"sup-1","taskId":"t1","senderName":"测试 1","prompt":"顺便查下日志"}]}}`))
	}))
	defer srv.Close()

	baseCli := NewClient(srv.URL, "pat_base")
	taskCli := baseCli.WithToken("mtt_scoped_task_token")
	sups, err := taskCli.ClaimTaskSupplements(context.Background(), "t1")
	if err != nil {
		t.Fatalf("ClaimTaskSupplements failed: %v", err)
	}
	if gotAuth != "Bearer mtt_scoped_task_token" {
		t.Fatalf("Authorization = %q, want Bearer mtt_scoped_task_token", gotAuth)
	}
	if len(sups) != 1 || sups[0].Prompt != "顺便查下日志" {
		t.Fatalf("unexpected supplements: %+v", sups)
	}
	if baseCli.Token() != "pat_base" {
		t.Fatalf("base client token mutated: %q", baseCli.Token())
	}
}

func TestDoJSONWithRetryRetriesPerAttemptHTTPClientTimeout(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts.Add(1)
		if n == 1 {
			time.Sleep(120 * time.Millisecond)
			w.WriteHeader(http.StatusOK)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"code":200,"data":{"completed":true}}`))
	}))
	defer srv.Close()

	cli := NewClient(srv.URL, "mtt_test")
	cli.http.Timeout = 40 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	schedule := []time.Duration{5 * time.Millisecond, 5 * time.Millisecond}
	var out map[string]any
	if err := cli.doJSONWithRetry(ctx, http.MethodPost, "/api/v1/daemon/tasks/t1/complete", map[string]any{"output": "ok"}, &out, schedule); err != nil {
		t.Fatalf("P1-6 regression: expected per-attempt http.Client.Timeout to retry and succeed, got %v", err)
	}
	if got := attempts.Load(); got != 2 {
		t.Fatalf("expected 2 attempts after first attempt timeout, got %d", got)
	}
}

func TestClientDeregister(t *testing.T) {
	var gotPath, gotMethod string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotMethod = r.Method
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":200,"data":{"deregistered":true}}`))
	}))
	defer srv.Close()

	cli := NewClient(srv.URL, "mdt_test")
	if err := cli.Deregister(context.Background(), "mac-1", []string{"mac-1:claude"}); err != nil {
		t.Fatalf("Deregister failed: %v", err)
	}
	if gotMethod != http.MethodPost || gotPath != "/api/v1/daemon/deregister" {
		t.Fatalf("unexpected deregister request: %s %s", gotMethod, gotPath)
	}
}
