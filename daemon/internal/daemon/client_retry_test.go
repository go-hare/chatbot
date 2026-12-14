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
