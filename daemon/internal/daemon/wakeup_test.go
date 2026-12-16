package daemon

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync"
	"testing"
	"time"

	"chatbot/daemon/pkg/protocol"
	"github.com/gorilla/websocket"
)

func TestDaemonWSLoopReRegistersBeforeReconnecting(t *testing.T) {
	origBackoff := wsInitialBackoff
	wsInitialBackoff = 15 * time.Millisecond
	t.Cleanup(func() {
		wsInitialBackoff = origBackoff
	})

	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	var (
		mu              sync.Mutex
		events          []string
		registerAttempt int
		firstWSConn     *websocket.Conn
	)
	firstWSConnected := make(chan struct{}, 1)
	secondWSConnected := make(chan struct{}, 1)

	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/daemon/register", func(w http.ResponseWriter, r *http.Request) {
		var req protocol.RegisterRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		mu.Lock()
		registerAttempt++
		attempt := registerAttempt
		if attempt == 2 {
			events = append(events, "register:502")
			mu.Unlock()
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		events = append(events, "register:200")
		runtimeID := "rt-claude-v1"
		if attempt >= 3 {
			runtimeID = "rt-claude-v2"
		}
		mu.Unlock()

		writeEnvelope(w, protocol.RegisterResponse{
			DaemonID: req.DaemonID,
			Runtimes: []protocol.RegisteredRuntime{
				{
					RuntimeID: runtimeID,
					AgentID:   "agent-claude",
					Platform:  "claude",
					Name:      "Claude Code",
				},
			},
		})
	})

	mux.HandleFunc("/api/v1/daemon/ws", func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()

		runtimeIDs := r.URL.Query().Get("runtimeIds")
		mu.Lock()
		events = append(events, "ws:"+runtimeIDs)
		isFirst := firstWSConn == nil
		if isFirst {
			firstWSConn = conn
		}
		mu.Unlock()

		if isFirst {
			select {
			case firstWSConnected <- struct{}{}:
			default:
			}
		} else {
			select {
			case secondWSConnected <- struct{}{}:
			default:
			}
		}

		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	})

	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)

	d, err := New(Config{
		ServerURL:          srv.URL,
		Token:              "pat_test_token",
		DaemonID:           "daemon-ws-reregister-test",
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

	d.probeFn = func(context.Context, []string) []ProbedAgent {
		return []ProbedAgent{
			{Platform: "claude", Name: "Claude Code", Path: "/usr/local/bin/claude", Version: "2.1.100"},
		}
	}
	d.scanSkillsFn = func(string) ([]protocol.SkillEntry, error) {
		return nil, nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	if err := d.registerAndSyncSkills(ctx); err != nil {
		t.Fatalf("initial registerAndSyncSkills: %v", err)
	}

	loopDone := make(chan struct{})
	go func() {
		defer close(loopDone)
		d.runWSLoop(ctx)
	}()

	select {
	case <-firstWSConnected:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for initial websocket connection")
	}

	mu.Lock()
	connToDrop := firstWSConn
	mu.Unlock()
	if err := connToDrop.Close(); err != nil {
		t.Fatalf("close initial websocket: %v", err)
	}

	select {
	case <-secondWSConnected:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for reconnected websocket after re-registration")
	}

	cancel()
	select {
	case <-loopDone:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for runWSLoop to exit")
	}

	mu.Lock()
	gotEvents := append([]string(nil), events...)
	mu.Unlock()

	wantEvents := []string{
		"register:200",
		"ws:rt-claude-v1",
		"register:502",
		"register:200",
		"ws:rt-claude-v2",
	}
	if !reflect.DeepEqual(gotEvents, wantEvents) {
		t.Fatalf("unexpected reconnect sequence:\n got: %v\nwant: %v", gotEvents, wantEvents)
	}
}

func TestDaemonWSPingRefreshesReadDeadlineAndRepliesPong(t *testing.T) {
	origPongWait := wsPongWait
	wsPongWait = 120 * time.Millisecond
	t.Cleanup(func() {
		wsPongWait = origPongWait
	})

	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	pongPayloads := make(chan string, 4)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()

		conn.SetPongHandler(func(appData string) error {
			select {
			case pongPayloads <- appData:
			default:
			}
			return nil
		})

		done := make(chan struct{})
		go func() {
			defer close(done)
			for {
				if _, _, err := conn.ReadMessage(); err != nil {
					return
				}
			}
		}()

		// Send 4 pings every 50ms (200ms total > wsPongWait of 120ms) with no data frames.
		// If SetPingHandler did not refresh SetReadDeadline, the client would disconnect at 120ms.
		for _, payload := range []string{"p1", "p2", "p3", "p4"} {
			time.Sleep(50 * time.Millisecond)
			if err := conn.WriteControl(websocket.PingMessage, []byte(payload), time.Now().Add(time.Second)); err != nil {
				return
			}
		}
		<-done
	}))
	t.Cleanup(srv.Close)

	d, err := New(Config{
		ServerURL:          srv.URL,
		Token:              "pat_ping_test",
		DaemonID:           "daemon-ping-1",
		Workdir:            t.TempDir(),
		MaxConcurrency:     1,
		HeartbeatInterval:  10 * time.Second,
		EventFlushInterval: 20 * time.Millisecond,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	connDone := make(chan error, 1)
	go func() {
		_, runErr := d.runWSConnection(ctx)
		connDone <- runErr
	}()

	var got []string
	deadline := time.After(3 * time.Second)
	for len(got) < 4 {
		select {
		case p := <-pongPayloads:
			got = append(got, p)
		case runErr := <-connDone:
			t.Fatalf("websocket disconnected prematurely before receiving 4 pongs (got %v): %v", got, runErr)
		case <-deadline:
			t.Fatalf("timed out waiting for 4 pong replies, got %v", got)
		}
	}
	want := []string{"p1", "p2", "p3", "p4"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("pong payloads = %v, want %v", got, want)
	}
	cancel()
	select {
	case <-connDone:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for runWSConnection to exit")
	}
}
