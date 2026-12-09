package daemonws_test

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
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/app/client"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/network/standard"
	"github.com/cloudwego/hertz/pkg/protocol"
	"github.com/hertz-contrib/websocket"
)

func startTestWSServer(t *testing.T, hub *daemonws.Hub) string {
	t.Helper()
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
		daemonID := c.Query("daemonId")
		runtimeIDs := strings.Split(c.Query("runtimeIds"), ",")
		_ = upgrader.Upgrade(c, func(conn *websocket.Conn) {
			hub.RegisterConn(userID, daemonID, runtimeIDs, conn)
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
	// Wait until TCP accepts connections.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		conn, dialErr := net.DialTimeout("tcp", addr, 100*time.Millisecond)
		if dialErr == nil {
			_ = conn.Close()
			return addr
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("hertz ws test server did not become ready at %s", addr)
	return addr
}

func dialTestWS(t *testing.T, url string) *websocket.Conn {
	t.Helper()
	cli, err := client.NewClient(client.WithDialer(standard.NewDialer()))
	if err != nil {
		t.Fatalf("hertz client failed: %v", err)
	}
	req, resp := protocol.AcquireRequest(), protocol.AcquireResponse()
	req.SetRequestURI(url)
	req.SetMethod(http.MethodGet)
	u := &websocket.ClientUpgrader{}
	u.PrepareRequest(req)
	if err := cli.Do(context.Background(), req, resp); err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	conn, err := u.UpgradeResponse(req, resp)
	if err != nil {
		t.Fatalf("ws upgrade failed: %v (status=%d)", err, resp.StatusCode())
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func readWSFrame(t *testing.T, conn *websocket.Conn) daemonws.WSMessage {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	_, raw, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("read ws message failed: %v", err)
	}
	var msg daemonws.WSMessage
	if err := json.Unmarshal(raw, &msg); err != nil {
		t.Fatalf("unmarshal ws message failed: %v (%s)", err, raw)
	}
	return msg
}

func writeWSFrame(t *testing.T, conn *websocket.Conn, msgType string, payload any) {
	t.Helper()
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(daemonws.WSMessage{Type: msgType, Payload: rawPayload})
	if err != nil {
		t.Fatal(err)
	}
	_ = conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
	if err := conn.WriteMessage(websocket.TextMessage, raw); err != nil {
		t.Fatalf("write ws message failed: %v", err)
	}
}

func TestHubRegisterConnectHeartbeatAndWSRPC(t *testing.T) {
	hub := daemonws.NewHub()
	addr := startTestWSServer(t, hub)

	hub.BindAgentRuntime("agent-claude", "user-self", "d1:claude", "claude")
	if _, online := hub.OnlineRuntimeForAgent("agent-claude"); online {
		t.Fatal("agent should be offline before WS connects")
	}

	conn := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:claude")

	// Wait briefly for server registration.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if rt, online := hub.OnlineRuntimeForAgent("agent-claude"); online && rt == "d1:claude" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	rt, online := hub.OnlineRuntimeForAgent("agent-claude")
	if !online || rt != "d1:claude" {
		t.Fatalf("OnlineRuntimeForAgent = (%q, %v), want (d1:claude, true)", rt, online)
	}

	// Heartbeat -> HeartbeatAck
	writeWSFrame(t, conn, daemonws.EventDaemonHeartbeat, daemonws.HeartbeatPayload{
		DaemonID:   "d1",
		RuntimeIDs: []string{"d1:claude"},
	})
	ackMsg := readWSFrame(t, conn)
	if ackMsg.Type != daemonws.EventDaemonHeartbeatAck {
		t.Fatalf("expected heartbeat_ack, got %s", ackMsg.Type)
	}
	var ack daemonws.HeartbeatAckPayload
	if err := json.Unmarshal(ackMsg.Payload, &ack); err != nil || ack.Status != "ok" || len(ack.RuntimeIDs) != 1 || ack.RuntimeIDs[0] != "d1:claude" {
		t.Fatalf("unexpected heartbeat ack: %s", ackMsg.Payload)
	}

	// Enqueue task -> daemon:task_available pushed over WS
	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-1",
			RuntimeID:   "d1:claude",
			AgentID:     "agent-claude",
			Platform:    "claude",
			WorkspaceID: "ws-default",
			GroupID:     "grp-1",
			MessageID:   "msg-1",
			Prompt:      "hello daemon",
			SessionKey:  "grp-1:agent-claude",
			IsOwnerTurn: true,
		},
		OwnerUserID: "user-self",
		ActorID:     "user-self",
	})

	availMsg := readWSFrame(t, conn)
	if availMsg.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected task_available, got %s", availMsg.Type)
	}
	var avail daemonws.TaskAvailablePayload
	if err := json.Unmarshal(availMsg.Payload, &avail); err != nil || avail.TaskID != "task-1" || avail.RuntimeID != "d1:claude" {
		t.Fatalf("unexpected task_available payload: %s", availMsg.Payload)
	}

	// Ownership enforcement on ClaimNextTask
	if task, ok := hub.ClaimNextTask("user-other", "d1:claude"); ok || task != nil {
		t.Fatalf("other user should not be able to claim task: %+v", task)
	}

	// Claim over WS RPC (tasks.claim)
	writeWSFrame(t, conn, daemonws.EventDaemonRPCRequest, daemonws.RPCRequestPayload{
		RequestID: "rpc-1",
		Method:    "tasks.claim",
		Body:      json.RawMessage(`{"runtimeId":"d1:claude"}`),
	})
	rpcMsg := readWSFrame(t, conn)
	if rpcMsg.Type != daemonws.EventDaemonRPCResponse {
		t.Fatalf("expected rpc_response, got %s", rpcMsg.Type)
	}
	var rpcResp struct {
		RequestID string `json:"requestId"`
		Status    int    `json:"status"`
		Body      struct {
			Task *daemonws.DaemonTask `json:"task"`
		} `json:"body"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(rpcMsg.Payload, &rpcResp); err != nil {
		t.Fatalf("unmarshal rpc response failed: %v", err)
	}
	if rpcResp.RequestID != "rpc-1" || rpcResp.Status != http.StatusOK || rpcResp.Body.Task == nil || rpcResp.Body.Task.TaskID != "task-1" {
		t.Fatalf("unexpected rpc claim response: %s", rpcMsg.Payload)
	}

	// Second claim returns null task
	writeWSFrame(t, conn, daemonws.EventDaemonRPCRequest, daemonws.RPCRequestPayload{
		RequestID: "rpc-2",
		Method:    "tasks.claim",
		Body:      json.RawMessage(`{"runtimeId":"d1:claude"}`),
	})
	rpcMsg2 := readWSFrame(t, conn)
	var rpcResp2 struct {
		RequestID string `json:"requestId"`
		Status    int    `json:"status"`
		Body      struct {
			Task *daemonws.DaemonTask `json:"task"`
		} `json:"body"`
	}
	if err := json.Unmarshal(rpcMsg2.Payload, &rpcResp2); err != nil || rpcResp2.Status != http.StatusOK || rpcResp2.Body.Task != nil {
		t.Fatalf("expected empty task on second claim, got %s", rpcMsg2.Payload)
	}

	// Unauthorized runtime over WS RPC -> 403
	writeWSFrame(t, conn, daemonws.EventDaemonRPCRequest, daemonws.RPCRequestPayload{
		RequestID: "rpc-3",
		Method:    "tasks.claim",
		Body:      json.RawMessage(`{"runtimeId":"other:runtime"}`),
	})
	rpcMsg3 := readWSFrame(t, conn)
	var rpcResp3 daemonws.RPCResponsePayload
	if err := json.Unmarshal(rpcMsg3.Payload, &rpcResp3); err != nil || rpcResp3.Status != http.StatusForbidden {
		t.Fatalf("expected 403 for unauthorized runtime, got %s", rpcMsg3.Payload)
	}

	// Running task lookup & finish
	if running, ok := hub.GetRunningTask("task-1"); !ok || running.Task.Prompt != "hello daemon" {
		t.Fatalf("GetRunningTask failed: %+v %v", running, ok)
	}
	if finished, ok := hub.FinishTask("task-1"); !ok || finished.Task.TaskID != "task-1" {
		t.Fatalf("FinishTask failed: %+v %v", finished, ok)
	}
	if _, ok := hub.GetRunningTask("task-1"); ok {
		t.Fatal("task should no longer be running after FinishTask")
	}
}

func TestHubCancelAndDisconnectFailSafe(t *testing.T) {
	hub := daemonws.NewHub()
	var (
		mu       sync.Mutex
		orphaned []*daemonws.ActiveTask
	)
	doneCh := make(chan struct{}, 1)
	hub.SetOnDisconnect(func(tasks []*daemonws.ActiveTask) {
		mu.Lock()
		orphaned = append(orphaned, tasks...)
		mu.Unlock()
		select {
		case doneCh <- struct{}{}:
		default:
		}
	})

	addr := startTestWSServer(t, hub)
	hub.BindAgentRuntime("agent-codex", "user-self", "d2:codex", "codex")
	conn := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d2&runtimeIds=d2:codex")

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, online := hub.OnlineRuntimeForAgent("agent-codex"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-cancel-1",
			RuntimeID: "d2:codex",
			AgentID:   "agent-codex",
			GroupID:   "grp-cancel",
		},
		OwnerUserID: "user-self",
	})
	_ = readWSFrame(t, conn) // task_available

	task, ok := hub.ClaimNextTask("user-self", "d2:codex")
	if !ok || task.TaskID != "task-cancel-1" {
		t.Fatalf("ClaimNextTask failed: %+v %v", task, ok)
	}

	// CancelGroupTask pushes daemon:task_cancel over WS
	cancelledID, cancelled := hub.CancelGroupTask("grp-cancel")
	if !cancelled || cancelledID != "task-cancel-1" {
		t.Fatalf("CancelGroupTask = (%q, %v), want (task-cancel-1, true)", cancelledID, cancelled)
	}
	cancelMsg := readWSFrame(t, conn)
	if cancelMsg.Type != daemonws.EventDaemonTaskCancel {
		t.Fatalf("expected task_cancel, got %s", cancelMsg.Type)
	}
	var cancelPayload daemonws.TaskCancelPayload
	if err := json.Unmarshal(cancelMsg.Payload, &cancelPayload); err != nil || cancelPayload.TaskID != "task-cancel-1" || cancelPayload.RuntimeID != "d2:codex" {
		t.Fatalf("unexpected task_cancel payload: %s", cancelMsg.Payload)
	}

	// Close WS while task is still running -> onDisconnect fires with orphaned task
	_ = conn.Close()
	select {
	case <-doneCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for onDisconnect callback")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(orphaned) != 1 || orphaned[0].Task.TaskID != "task-cancel-1" {
		t.Fatalf("unexpected orphaned tasks: %+v", orphaned)
	}
	if _, online := hub.OnlineRuntimeForAgent("agent-codex"); online {
		t.Fatal("agent should be offline after disconnect")
	}
	if _, stillRunning := hub.GetRunningTask("task-cancel-1"); stillRunning {
		t.Fatal("orphaned task should be removed from running map")
	}
}
