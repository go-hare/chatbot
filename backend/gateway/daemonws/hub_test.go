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
	hub.SetRunningOrphanGrace(80 * time.Millisecond)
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

func TestHubRunningTaskSurvivesTransientWSDisconnectAndCompletes(t *testing.T) {
	hub := daemonws.NewHub()
	hub.SetRunningOrphanGrace(150 * time.Millisecond)
	defer hub.Close()

	var (
		mu       sync.Mutex
		orphaned []*daemonws.ActiveTask
	)
	hub.SetOnDisconnect(func(tasks []*daemonws.ActiveTask) {
		mu.Lock()
		orphaned = append(orphaned, tasks...)
		mu.Unlock()
	})

	addr := startTestWSServer(t, hub)
	hub.BindAgentRuntime("agent-claude", "user-self", "win-1:claude", "claude")
	conn1 := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=win-1&runtimeIds=win-1:claude")

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, on := hub.OnlineRuntimeForAgent("agent-claude"); on {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-survive-1",
			RuntimeID: "win-1:claude",
			AgentID:   "agent-claude",
			GroupID:   "grp-1",
			MessageID: "msg-1",
		},
		OwnerUserID: "user-self",
	})
	_ = readWSFrame(t, conn1)
	if claimed, ok := hub.ClaimNextTask("user-self", "win-1:claude"); !ok || claimed.TaskID != "task-survive-1" {
		t.Fatalf("ClaimNextTask failed: %+v %v", claimed, ok)
	}

	// Simulate transient WS drop mid-task.
	_ = conn1.Close()
	time.Sleep(70 * time.Millisecond)

	// Daemon is still alive pushing HTTP events -> TouchRunningTask extends grace.
	if _, ok := hub.GetRunningTask("task-survive-1"); !ok {
		t.Fatal("running task was evicted prematurely before disconnect grace elapsed")
	}
	hub.TouchRunningTask("task-survive-1")
	time.Sleep(100 * time.Millisecond)
	if _, ok := hub.GetRunningTask("task-survive-1"); !ok {
		t.Fatal("running task was evicted despite HTTP TouchRunningTask extending grace")
	}

	// Daemon reconnects WS -> grace timer is canceled, task stays alive well past grace.
	conn2 := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=win-1&runtimeIds=win-1:claude")
	defer conn2.Close()
	time.Sleep(220 * time.Millisecond)

	if _, ok := hub.GetRunningTask("task-survive-1"); !ok {
		t.Fatal("running task disappeared after WS reconnected")
	}
	if finished, ok := hub.FinishTask("task-survive-1"); !ok || finished.Task.TaskID != "task-survive-1" {
		t.Fatalf("FinishTask after transient WS drop failed: %+v %v", finished, ok)
	}

	mu.Lock()
	gotOrphans := len(orphaned)
	mu.Unlock()
	if gotOrphans != 0 {
		t.Fatalf("expected 0 orphaned callbacks after transient reconnect, got %d", gotOrphans)
	}
}

func TestHubListOnlineRuntimesForUserAndOfflineCallback(t *testing.T) {
	hub := daemonws.NewHub()
	type offlineEvent struct {
		ownerID   string
		agentID   string
		runtimeID string
	}
	var (
		mu      sync.Mutex
		offline []offlineEvent
	)
	offlineCh := make(chan offlineEvent, 8)
	hub.SetOnRuntimeOffline(func(ownerID, agentID, runtimeID string) {
		ev := offlineEvent{ownerID: ownerID, agentID: agentID, runtimeID: runtimeID}
		mu.Lock()
		offline = append(offline, ev)
		mu.Unlock()
		offlineCh <- ev
	})

	addr := startTestWSServer(t, hub)
	hub.BindAgentRuntime("agent-opencode", "user-self", "d1:opencode", "opencode")
	hub.BindAgentRuntime("agent-claude", "user-self", "d1:claude", "claude")
	hub.BindAgentRuntime("agent-other", "user-other", "d2:codex", "codex")

	if got := hub.ListOnlineRuntimesForUser("user-self"); len(got) != 0 {
		t.Fatalf("expected 0 online runtimes before connect, got %+v", got)
	}

	conn1 := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:opencode,d1:claude")
	connOther := dialTestWS(t, "http://"+addr+"/ws?userId=user-other&daemonId=d2&runtimeIds=d2:codex")
	_ = connOther

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(hub.ListOnlineRuntimesForUser("user-self")) == 2 && len(hub.ListOnlineRuntimesForUser("user-other")) == 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	got := hub.ListOnlineRuntimesForUser("user-self")
	if len(got) != 2 {
		t.Fatalf("expected 2 online runtimes for user-self, got %+v", got)
	}
	// Must be sorted by Platform then RuntimeID (claude before opencode).
	if got[0].Platform != "claude" || got[0].RuntimeID != "d1:claude" || got[0].AgentID != "agent-claude" || got[0].DaemonID != "d1" || !got[0].Online {
		t.Fatalf("unexpected first runtime: %+v", got[0])
	}
	if got[1].Platform != "opencode" || got[1].RuntimeID != "d1:opencode" || got[1].AgentID != "agent-opencode" || got[1].DaemonID != "d1" || !got[1].Online {
		t.Fatalf("unexpected second runtime: %+v", got[1])
	}

	// Open a second connection for d1:claude so closing conn1 only takes d1:opencode offline.
	conn2 := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:claude")
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if hub.RuntimeConnectionCount("d1:claude") == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	_ = conn1.Close()
	select {
	case ev := <-offlineCh:
		if ev.ownerID != "user-self" || ev.agentID != "agent-opencode" || ev.runtimeID != "d1:opencode" {
			t.Fatalf("unexpected offline event after closing conn1: %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for d1:opencode offline event")
	}

	if rem := hub.ListOnlineRuntimesForUser("user-self"); len(rem) != 1 || rem[0].RuntimeID != "d1:claude" {
		t.Fatalf("expected only d1:claude to remain online, got %+v", rem)
	}

	_ = conn2.Close()
	select {
	case ev := <-offlineCh:
		if ev.ownerID != "user-self" || ev.agentID != "agent-claude" || ev.runtimeID != "d1:claude" {
			t.Fatalf("unexpected offline event after closing conn2: %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for d1:claude offline event")
	}

	if rem := hub.ListOnlineRuntimesForUser("user-self"); len(rem) != 0 {
		t.Fatalf("expected 0 online runtimes after closing all conns, got %+v", rem)
	}
}

func TestHubFindOnlineRuntimeForPlatformAndRuntimeOwner(t *testing.T) {
	hub := daemonws.NewHub()
	addr := startTestWSServer(t, hub)

	if owner, ok := hub.RuntimeOwner("d1:claude"); ok || owner != "" {
		t.Fatalf("expected unregistered runtime to have no owner, got (%q, %v)", owner, ok)
	}
	if rt, ok := hub.FindOnlineRuntimeForPlatform("user-self", "claude"); ok || rt != "" {
		t.Fatalf("expected no online runtime before connect, got (%q, %v)", rt, ok)
	}

	hub.BindAgentRuntime("agent-claude", "user-self", "d1:claude", "claude")
	if owner, ok := hub.RuntimeOwner("d1:claude"); !ok || owner != "user-self" {
		t.Fatalf("RuntimeOwner(d1:claude) = (%q, %v), want (user-self, true)", owner, ok)
	}
	// Still offline before WS connect
	if rt, ok := hub.FindOnlineRuntimeForPlatform("user-self", "claude"); ok || rt != "" {
		t.Fatalf("expected offline runtime not returned by FindOnlineRuntimeForPlatform, got (%q, %v)", rt, ok)
	}

	conn := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:claude,d1:codex")
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(hub.ListOnlineRuntimesForUser("user-self")) == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	if rt, ok := hub.FindOnlineRuntimeForPlatform("user-self", "CLAUDE"); !ok || rt != "d1:claude" {
		t.Fatalf("FindOnlineRuntimeForPlatform(user-self, CLAUDE) = (%q, %v), want (d1:claude, true)", rt, ok)
	}
	if rt, ok := hub.FindOnlineRuntimeForPlatform("user-self", "codex"); !ok || rt != "d1:codex" {
		t.Fatalf("FindOnlineRuntimeForPlatform(user-self, codex) = (%q, %v), want (d1:codex, true)", rt, ok)
	}
	if rt, ok := hub.FindOnlineRuntimeForPlatform("user-other", "claude"); ok || rt != "" {
		t.Fatalf("other user must not see user-self runtime, got (%q, %v)", rt, ok)
	}
	if owner, ok := hub.RuntimeOwner("d1:codex"); !ok || owner != "user-self" {
		t.Fatalf("RuntimeOwner(d1:codex) = (%q, %v), want (user-self, true)", owner, ok)
	}

	_ = conn.Close()
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, ok := hub.FindOnlineRuntimeForPlatform("user-self", "claude"); !ok {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if rt, ok := hub.FindOnlineRuntimeForPlatform("user-self", "claude"); ok || rt != "" {
		t.Fatalf("expected offline after WS close, got (%q, %v)", rt, ok)
	}
}

func TestHubListOnlineAgentsAndHasActiveGroupTask(t *testing.T) {
	hub := daemonws.NewHub()
	addr := startTestWSServer(t, hub)

	hub.BindAgentRuntime("agent-z", "user-b", "d2:codex", "codex")
	hub.BindAgentRuntime("agent-a", "", "d1:claude", "claude") // empty binding owner -> falls back to runtimeOwner
	hub.BindAgentRuntime("agent-offline", "user-a", "d3:gemini", "gemini")

	if got := hub.ListOnlineAgents(); len(got) != 0 {
		t.Fatalf("expected 0 online agents before WS connects, got %+v", got)
	}

	connA := dialTestWS(t, "http://"+addr+"/ws?userId=user-a&daemonId=d1&runtimeIds=d1:claude")
	connB := dialTestWS(t, "http://"+addr+"/ws?userId=user-b&daemonId=d2&runtimeIds=d2:codex")
	_ = connB

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(hub.ListOnlineAgents()) == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	got := hub.ListOnlineAgents()
	if len(got) != 2 {
		t.Fatalf("expected 2 online agents, got %+v", got)
	}
	if got[0].AgentID != "agent-a" || got[0].OwnerID != "user-a" || got[0].RuntimeID != "d1:claude" {
		t.Fatalf("unexpected first online agent: %+v", got[0])
	}
	if got[1].AgentID != "agent-z" || got[1].OwnerID != "user-b" || got[1].RuntimeID != "d2:codex" {
		t.Fatalf("unexpected second online agent: %+v", got[1])
	}

	// HasActiveGroupTask lifecycle: idle -> pending -> running -> finished -> idle
	if hub.HasActiveGroupTask("grp-busy") {
		t.Fatal("expected grp-busy to be idle initially")
	}

	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-pending-1",
			RuntimeID: "d1:claude",
			AgentID:   "agent-a",
			GroupID:   "grp-busy",
		},
		OwnerUserID: "user-a",
	})
	_ = readWSFrame(t, connA) // drain task_available

	if !hub.HasActiveGroupTask("grp-busy") {
		t.Fatal("expected HasActiveGroupTask=true while task is pending")
	}
	if !hub.HasActiveGroupTask(" grp-busy ") {
		t.Fatal("expected HasActiveGroupTask to trim groupID")
	}

	if _, ok := hub.ClaimNextTask("user-a", "d1:claude"); !ok {
		t.Fatal("ClaimNextTask failed")
	}
	if !hub.HasActiveGroupTask("grp-busy") {
		t.Fatal("expected HasActiveGroupTask=true while task is running")
	}

	if _, ok := hub.FinishTask("task-pending-1"); !ok {
		t.Fatal("FinishTask failed")
	}
	if hub.HasActiveGroupTask("grp-busy") {
		t.Fatal("expected HasActiveGroupTask=false after FinishTask")
	}

	// Pending task cancelled via CancelGroupTask clears HasActiveGroupTask immediately.
	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-pending-2",
			RuntimeID: "d1:claude",
			AgentID:   "agent-a",
			GroupID:   "grp-busy",
		},
		OwnerUserID: "user-a",
	})
	_ = readWSFrame(t, connA)
	if !hub.HasActiveGroupTask("grp-busy") {
		t.Fatal("expected HasActiveGroupTask=true for second pending task")
	}
	if _, cancelled := hub.CancelGroupTask("grp-busy"); !cancelled {
		t.Fatal("CancelGroupTask failed")
	}
	if hub.HasActiveGroupTask("grp-busy") {
		t.Fatal("expected HasActiveGroupTask=false after pending task cancelled")
	}
}

func TestHubConcurrentGroupAgentConcurrencyAndSelectiveCancel(t *testing.T) {
	hub := daemonws.NewHub()
	var (
		cbMu           sync.Mutex
		pendingCancels []string
	)
	hub.SetOnPendingCancel(func(cancelled *daemonws.ActiveTask) {
		cbMu.Lock()
		pendingCancels = append(pendingCancels, cancelled.Task.TaskID)
		cbMu.Unlock()
	})

	addr := startTestWSServer(t, hub)
	hub.BindAgentRuntime("agent-a", "user-self", "d1:claude", "claude")
	hub.BindAgentRuntime("agent-b", "user-self", "d1:codex", "codex")
	hub.BindAgentRuntime("agent-c", "user-self", "d1:gemini", "gemini")

	connA := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:claude")
	connB := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:codex")
	connC := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:gemini")

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(hub.ListOnlineAgents()) == 3 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Enqueue agent-a and agent-b in the same group concurrently.
	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-a",
			RuntimeID: "d1:claude",
			AgentID:   "agent-a",
			GroupID:   "grp-multi",
			MessageID: "msg-a",
		},
		OwnerUserID: "user-self",
	})
	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-b",
			RuntimeID: "d1:codex",
			AgentID:   "agent-b",
			GroupID:   "grp-multi",
			MessageID: "msg-b",
		},
		OwnerUserID: "user-self",
	})
	_ = readWSFrame(t, connA) // task_available
	_ = readWSFrame(t, connB) // task_available

	if !hub.HasActiveGroupTask("grp-multi") {
		t.Fatal("expected HasActiveGroupTask=true")
	}
	if !hub.HasActiveGroupAgentTask("grp-multi", "agent-a") || !hub.HasActiveGroupAgentTask("grp-multi", "agent-b") {
		t.Fatal("expected both agent-a and agent-b to be active in grp-multi")
	}
	if hub.HasActiveGroupAgentTask("grp-multi", "agent-c") {
		t.Fatal("agent-c should not be active in grp-multi")
	}

	// Claim both so they run concurrently.
	if task, ok := hub.ClaimNextTask("user-self", "d1:claude"); !ok || task.TaskID != "task-a" {
		t.Fatalf("ClaimNextTask(agent-a) = (%+v, %v)", task, ok)
	}
	if task, ok := hub.ClaimNextTask("user-self", "d1:codex"); !ok || task.TaskID != "task-b" {
		t.Fatalf("ClaimNextTask(agent-b) = (%+v, %v)", task, ok)
	}

	// CancelGroupAgentTask cancels only agent-a; agent-b remains running and group stays active.
	cancelledID, cancelled := hub.CancelGroupAgentTask("grp-multi", "agent-a")
	if !cancelled || cancelledID != "task-a" {
		t.Fatalf("CancelGroupAgentTask(agent-a) = (%q, %v), want (task-a, true)", cancelledID, cancelled)
	}
	cancelFrameA := readWSFrame(t, connA)
	if cancelFrameA.Type != daemonws.EventDaemonTaskCancel {
		t.Fatalf("expected task_cancel on connA, got %s", cancelFrameA.Type)
	}
	var payloadA daemonws.TaskCancelPayload
	if err := json.Unmarshal(cancelFrameA.Payload, &payloadA); err != nil || payloadA.TaskID != "task-a" {
		t.Fatalf("unexpected cancel payload on connA: %s", cancelFrameA.Payload)
	}

	// Finish agent-a after receiving cancel; agent-b must still be running and group active.
	hub.FinishTask("task-a")
	if hub.HasActiveGroupAgentTask("grp-multi", "agent-a") {
		t.Fatal("agent-a should no longer be active after FinishTask")
	}
	if !hub.HasActiveGroupAgentTask("grp-multi", "agent-b") {
		t.Fatal("agent-b must remain active after cancelling agent-a")
	}
	if !hub.HasActiveGroupTask("grp-multi") {
		t.Fatal("HasActiveGroupTask must remain true while agent-b is still running")
	}

	// Enqueue pending task for agent-c in the same group, then CancelGroupTask must cancel BOTH agent-b (running) and agent-c (pending).
	termC := make(chan string, 1)
	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-c-pending",
			RuntimeID: "d1:gemini",
			AgentID:   "agent-c",
			GroupID:   "grp-multi",
			MessageID: "msg-c",
		},
		OwnerUserID: "user-self",
		OnTerminal: func(status, _, _ string) {
			termC <- status
		},
	})
	_ = readWSFrame(t, connC) // task_available

	firstID, ok := hub.CancelGroupTask("grp-multi")
	if !ok || firstID == "" {
		t.Fatalf("CancelGroupTask(grp-multi) = (%q, %v), want cancelled", firstID, ok)
	}

	cancelFrameB := readWSFrame(t, connB)
	if cancelFrameB.Type != daemonws.EventDaemonTaskCancel {
		t.Fatalf("expected task_cancel on connB, got %s", cancelFrameB.Type)
	}
	var payloadB daemonws.TaskCancelPayload
	if err := json.Unmarshal(cancelFrameB.Payload, &payloadB); err != nil || payloadB.TaskID != "task-b" {
		t.Fatalf("unexpected cancel payload on connB: %s", cancelFrameB.Payload)
	}

	cancelFrameC := readWSFrame(t, connC)
	if cancelFrameC.Type != daemonws.EventDaemonTaskCancel {
		t.Fatalf("expected task_cancel on connC, got %s", cancelFrameC.Type)
	}
	var payloadC daemonws.TaskCancelPayload
	if err := json.Unmarshal(cancelFrameC.Payload, &payloadC); err != nil || payloadC.TaskID != "task-c-pending" {
		t.Fatalf("unexpected cancel payload on connC: %s", cancelFrameC.Payload)
	}

	select {
	case st := <-termC:
		if st != "failed" {
			t.Fatalf("expected pending task-c terminal status=failed, got %q", st)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for task-c NotifyTerminal")
	}

	cbMu.Lock()
	gotPending := append([]string(nil), pendingCancels...)
	cbMu.Unlock()
	if len(gotPending) != 1 || gotPending[0] != "task-c-pending" {
		t.Fatalf("expected onPendingCancel=[task-c-pending], got %v", gotPending)
	}

	if hub.HasActiveGroupAgentTask("grp-multi", "agent-c") {
		t.Fatal("pending task-c should be cleared immediately on CancelGroupTask")
	}
	hub.FinishTask("task-b")
	if hub.HasActiveGroupTask("grp-multi") {
		t.Fatal("HasActiveGroupTask should be false once all tasks finish")
	}
}

func TestHubPreemptionAndRapidDoubleSendCancelsAllWithoutOrphans(t *testing.T) {
	hub := daemonws.NewHub()
	var (
		cbMu           sync.Mutex
		pendingCancels []string
	)
	hub.SetOnPendingCancel(func(cancelled *daemonws.ActiveTask) {
		cbMu.Lock()
		pendingCancels = append(pendingCancels, cancelled.Task.TaskID)
		cbMu.Unlock()
	})

	addr := startTestWSServer(t, hub)
	hub.BindAgentRuntime("agent-a", "user-self", "d1:claude", "claude")
	conn := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:claude")

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, online := hub.OnlineRuntimeForAgent("agent-a"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Enqueue and claim task-1 (running).
	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-1",
			RuntimeID: "d1:claude",
			AgentID:   "agent-a",
			GroupID:   "grp-rapid",
			MessageID: "msg-1",
		},
		OwnerUserID: "user-self",
	})
	_ = readWSFrame(t, conn) // task_available task-1
	if claimed, ok := hub.ClaimNextTask("user-self", "d1:claude"); !ok || claimed.TaskID != "task-1" {
		t.Fatalf("ClaimNextTask(task-1) = (%+v, %v)", claimed, ok)
	}

	// Simulate rapid double-send / preemption: task-2 and task-3 enqueued for the SAME (grp-rapid, agent-a)
	// while task-1 is still running (has not finished yet).
	term2 := make(chan string, 1)
	term3 := make(chan string, 1)
	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-2",
			RuntimeID: "d1:claude",
			AgentID:   "agent-a",
			GroupID:   "grp-rapid",
			MessageID: "msg-2",
		},
		OwnerUserID: "user-self",
		OnTerminal:  func(status, _, _ string) { term2 <- status },
	})
	_ = readWSFrame(t, conn) // task_available task-2
	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-3",
			RuntimeID: "d1:claude",
			AgentID:   "agent-a",
			GroupID:   "grp-rapid",
			MessageID: "msg-3",
		},
		OwnerUserID: "user-self",
		OnTerminal:  func(status, _, _ string) { term3 <- status },
	})
	_ = readWSFrame(t, conn) // task_available task-3

	// CancelGroupAgentTask must cancel ALL THREE tasks (running task-1 + pending task-2 & task-3) with zero orphans.
	firstID, ok := hub.CancelGroupAgentTask("grp-rapid", "agent-a")
	if !ok || firstID == "" {
		t.Fatalf("CancelGroupAgentTask = (%q, %v), want cancelled", firstID, ok)
	}

	gotCancelIDs := make(map[string]bool)
	for i := 0; i < 3; i++ {
		frame := readWSFrame(t, conn)
		if frame.Type != daemonws.EventDaemonTaskCancel {
			t.Fatalf("frame %d expected task_cancel, got %s", i, frame.Type)
		}
		var payload daemonws.TaskCancelPayload
		if err := json.Unmarshal(frame.Payload, &payload); err != nil {
			t.Fatalf("unmarshal cancel payload failed: %v", err)
		}
		gotCancelIDs[payload.TaskID] = true
	}
	for _, wantID := range []string{"task-1", "task-2", "task-3"} {
		if !gotCancelIDs[wantID] {
			t.Fatalf("expected cancel frame for %q, got %v", wantID, gotCancelIDs)
		}
	}

	for _, ch := range []chan string{term2, term3} {
		select {
		case st := <-ch:
			if st != "failed" {
				t.Fatalf("expected pending task terminal status=failed, got %q", st)
			}
		case <-time.After(time.Second):
			t.Fatal("timed out waiting for pending task NotifyTerminal")
		}
	}

	cbMu.Lock()
	gotPending := append([]string(nil), pendingCancels...)
	cbMu.Unlock()
	if len(gotPending) != 2 {
		t.Fatalf("expected 2 onPendingCancel callbacks, got %v", gotPending)
	}

	// task-1 is still in h.running until daemon acknowledges FinishTask -> group/agent still reported active.
	if !hub.HasActiveGroupAgentTask("grp-rapid", "agent-a") || !hub.HasActiveGroupTask("grp-rapid") {
		t.Fatal("expected running task-1 to remain visible in HasActiveGroup* until FinishTask")
	}

	// Subsequent CancelGroupTask must STILL find running task-1 (no orphan!).
	againID, againOK := hub.CancelGroupTask("grp-rapid")
	if !againOK || againID != "task-1" {
		t.Fatalf("second CancelGroupTask = (%q, %v), want (task-1, true)", againID, againOK)
	}
	frame := readWSFrame(t, conn)
	if frame.Type != daemonws.EventDaemonTaskCancel {
		t.Fatalf("expected second task_cancel for task-1, got %s", frame.Type)
	}

	// Once task-1 finishes, nothing remains active or claimable.
	hub.FinishTask("task-1")
	if hub.HasActiveGroupAgentTask("grp-rapid", "agent-a") || hub.HasActiveGroupTask("grp-rapid") {
		t.Fatal("expected group/agent idle after FinishTask(task-1)")
	}
	if next, ok := hub.ClaimNextTask("user-self", "d1:claude"); ok || next != nil {
		t.Fatalf("expected empty pending queue after cancelling pending tasks, got %+v", next)
	}
}

func TestHubPerGroupAgentFIFOSerializationAndFinishWakeup(t *testing.T) {
	hub := daemonws.NewHub()
	addr := startTestWSServer(t, hub)
	hub.BindAgentRuntime("agent-lead", "user-self", "d1:lead", "claude")
	conn := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:lead")

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, online := hub.OnlineRuntimeForAgent("agent-lead"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Enqueue two tasks for (grp-1, agent-lead) and one task for (grp-2, agent-lead) on the same runtime.
	for _, spec := range []struct {
		taskID  string
		groupID string
	}{
		{"task-g1-first", "grp-1"},
		{"task-g1-second", "grp-1"},
		{"task-g2-first", "grp-2"},
	} {
		hub.EnqueueTask(&daemonws.ActiveTask{
			Task: daemonws.DaemonTask{
				TaskID:    spec.taskID,
				RuntimeID: "d1:lead",
				AgentID:   "agent-lead",
				GroupID:   spec.groupID,
			},
			OwnerUserID: "user-self",
		})
		_ = readWSFrame(t, conn) // drain task_available
	}

	// 1st claim gets task-g1-first.
	t1, ok := hub.ClaimNextTask("user-self", "d1:lead")
	if !ok || t1.TaskID != "task-g1-first" {
		t.Fatalf("1st claim = (%+v, %v), want task-g1-first", t1, ok)
	}

	// 2nd claim MUST skip task-g1-second (since (grp-1, agent-lead) is running) and claim task-g2-first!
	t2, ok := hub.ClaimNextTask("user-self", "d1:lead")
	if !ok || t2.TaskID != "task-g2-first" {
		t.Fatalf("2nd claim = (%+v, %v), want task-g2-first", t2, ok)
	}

	// 3rd claim returns nothing while task-g1-first is still running.
	if t3, ok := hub.ClaimNextTask("user-self", "d1:lead"); ok || t3 != nil {
		t.Fatalf("3rd claim must block while (grp-1, agent-lead) is running, got (%+v, %v)", t3, ok)
	}

	// FinishTask(task-g1-first) must wake the daemon with EventDaemonTaskAvailable for task-g1-second!
	hub.FinishTask("task-g1-first")
	wakeup := readWSFrame(t, conn)
	if wakeup.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected task_available wakeup after FinishTask, got %s", wakeup.Type)
	}
	var payload daemonws.TaskAvailablePayload
	if err := json.Unmarshal(wakeup.Payload, &payload); err != nil || payload.TaskID != "task-g1-second" || payload.RuntimeID != "d1:lead" {
		t.Fatalf("unexpected wakeup payload: %s", wakeup.Payload)
	}

	// Now ClaimNextTask returns task-g1-second in FIFO order.
	t4, ok := hub.ClaimNextTask("user-self", "d1:lead")
	if !ok || t4.TaskID != "task-g1-second" {
		t.Fatalf("claim after FinishTask = (%+v, %v), want task-g1-second", t4, ok)
	}
	hub.FinishTask("task-g2-first")
	hub.FinishTask("task-g1-second")
}

func TestHubEnqueueTaskIfOnlineAtomicCheck(t *testing.T) {
	hub := daemonws.NewHub()
	addr := startTestWSServer(t, hub)
	hub.BindAgentRuntime("agent-a", "user-self", "d1:claude", "claude")

	// Offline: EnqueueTaskIfOnline returns false and does NOT leak into pending queue.
	ok := hub.EnqueueTaskIfOnline(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-offline",
			RuntimeID: "d1:claude",
			AgentID:   "agent-a",
			GroupID:   "grp-offline",
		},
		OwnerUserID: "user-self",
	})
	if ok {
		t.Fatal("expected EnqueueTaskIfOnline=false while runtime is offline")
	}
	if hub.HasActiveGroupTask("grp-offline") || hub.HasActiveGroupAgentTask("grp-offline", "agent-a") {
		t.Fatal("offline EnqueueTaskIfOnline must not leak task into pending queue")
	}

	// Connect runtime and verify no leaked task is claimable, while a new EnqueueTaskIfOnline succeeds.
	conn := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:claude")
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, online := hub.OnlineRuntimeForAgent("agent-a"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	if leaked, claimed := hub.ClaimNextTask("user-self", "d1:claude"); claimed || leaked != nil {
		t.Fatalf("found leaked task after reconnect: %+v", leaked)
	}

	ok = hub.EnqueueTaskIfOnline(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:    "task-online",
			RuntimeID: "d1:claude",
			AgentID:   "agent-a",
			GroupID:   "grp-online",
		},
		OwnerUserID: "user-self",
	})
	if !ok {
		t.Fatal("expected EnqueueTaskIfOnline=true when runtime is online")
	}
	avail := readWSFrame(t, conn)
	if avail.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected task_available frame, got %s", avail.Type)
	}
	claimed, claimedOK := hub.ClaimNextTask("user-self", "d1:claude")
	if !claimedOK || claimed.TaskID != "task-online" {
		t.Fatalf("ClaimNextTask = (%+v, %v), want task-online", claimed, claimedOK)
	}
	hub.FinishTask("task-online")
}

func TestHubEnforcesMaxConcurrentTasksAcrossGroupsAndWakesOnFinish(t *testing.T) {
	hub := daemonws.NewHub()
	addr := startTestWSServer(t, hub)
	hub.BindAgentRuntime("agent-a", "user-self", "d1:claude", "claude")
	hub.BindAgentRuntime("agent-b", "user-self", "d1:claude", "claude")

	conn1 := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d1&runtimeIds=d1:claude")
	conn2 := dialTestWS(t, "http://"+addr+"/ws?userId=user-self&daemonId=d2&runtimeIds=d2:claude")

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if hub.RuntimeConnectionCount("d1:claude") > 0 && hub.RuntimeConnectionCount("d2:claude") > 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Enqueue two tasks for agent-a in DIFFERENT groups (MaxConcurrentTasks=1) and one for agent-b on d1:claude.
	for _, task := range []daemonws.DaemonTask{
		{
			TaskID:         "task-a-g1",
			RuntimeID:      "d1:claude",
			AgentID:        "agent-a",
			GroupID:        "grp-1",
			KnowledgeFiles: []daemonws.TaskKnowledgeFile{{ID: "kf-1", Name: "spec.md"}},
			AgentConfig:    daemonws.TaskAgentConfig{MaxConcurrentTasks: 1},
		},
		{
			TaskID:      "task-a-g2",
			RuntimeID:   "d1:claude",
			AgentID:     "agent-a",
			GroupID:     "grp-2",
			AgentConfig: daemonws.TaskAgentConfig{MaxConcurrentTasks: 1},
		},
		{
			TaskID:      "task-b-g3",
			RuntimeID:   "d1:claude",
			AgentID:     "agent-b",
			GroupID:     "grp-3",
			AgentConfig: daemonws.TaskAgentConfig{MaxConcurrentTasks: 1},
		},
	} {
		hub.EnqueueTask(&daemonws.ActiveTask{
			Task:        task,
			OwnerUserID: "user-self",
		})
		_ = readWSFrame(t, conn1) // drain initial task_available
	}

	// 1st claim gets task-a-g1; verify KnowledgeFiles are cloned safely.
	t1, ok := hub.ClaimNextTask("user-self", "d1:claude")
	if !ok || t1.TaskID != "task-a-g1" {
		t.Fatalf("1st claim = (%+v, %v), want task-a-g1", t1, ok)
	}
	t1.KnowledgeFiles[0].Name = "mutated.md"
	running1, ok := hub.GetRunningTask("task-a-g1")
	if !ok || running1.Task.KnowledgeFiles[0].Name != "spec.md" {
		t.Fatalf("expected cloneDaemonTask to isolate KnowledgeFiles, got %+v", running1)
	}

	// 2nd claim MUST skip task-a-g2 (agent-a already at MaxConcurrentTasks=1) and claim task-b-g3!
	t2, ok := hub.ClaimNextTask("user-self", "d1:claude")
	if !ok || t2.TaskID != "task-b-g3" {
		t.Fatalf("2nd claim = (%+v, %v), want task-b-g3", t2, ok)
	}

	// 3rd claim returns nothing while task-a-g1 is still running.
	if t3, ok := hub.ClaimNextTask("user-self", "d1:claude"); ok || t3 != nil {
		t.Fatalf("3rd claim must block due to agent-a MaxConcurrentTasks=1, got (%+v, %v)", t3, ok)
	}

	// Finishing task-b-g3 must NOT wake task-a-g2 (still blocked by task-a-g1).
	hub.FinishTask("task-b-g3")
	if t3, ok := hub.ClaimNextTask("user-self", "d1:claude"); ok || t3 != nil {
		t.Fatalf("task-a-g2 must stay blocked until task-a-g1 finishes, got (%+v, %v)", t3, ok)
	}

	// Finishing task-a-g1 MUST wake d1:claude with EventDaemonTaskAvailable for task-a-g2!
	hub.FinishTask("task-a-g1")
	wakeup1 := readWSFrame(t, conn1)
	if wakeup1.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected task_available wakeup on d1:claude, got %s", wakeup1.Type)
	}
	var payload1 daemonws.TaskAvailablePayload
	if err := json.Unmarshal(wakeup1.Payload, &payload1); err != nil || payload1.TaskID != "task-a-g2" || payload1.RuntimeID != "d1:claude" {
		t.Fatalf("unexpected wakeup payload on d1:claude: %s", wakeup1.Payload)
	}

	// Now task-a-g2 is claimable.
	t4, ok := hub.ClaimNextTask("user-self", "d1:claude")
	if !ok || t4.TaskID != "task-a-g2" {
		t.Fatalf("claim after FinishTask(task-a-g1) = (%+v, %v), want task-a-g2", t4, ok)
	}

	// Enqueue another task for agent-a on a DIFFERENT runtime (d2:claude) while task-a-g2 is running on d1:claude.
	hub.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-a-g4-rt2",
			RuntimeID:   "d2:claude",
			AgentID:     "agent-a",
			GroupID:     "grp-4",
			AgentConfig: daemonws.TaskAgentConfig{MaxConcurrentTasks: 1},
		},
		OwnerUserID: "user-self",
	})
	_ = readWSFrame(t, conn2) // drain initial task_available

	// Blocked on d2:claude while task-a-g2 is running on d1:claude.
	if blocked, ok := hub.ClaimNextTask("user-self", "d2:claude"); ok || blocked != nil {
		t.Fatalf("cross-runtime task must block on agent-a MaxConcurrentTasks=1, got (%+v, %v)", blocked, ok)
	}

	// Finishing task-a-g2 on d1:claude MUST wake d2:claude for task-a-g4-rt2!
	hub.FinishTask("task-a-g2")
	wakeup2 := readWSFrame(t, conn2)
	if wakeup2.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected cross-runtime task_available wakeup on d2:claude, got %s", wakeup2.Type)
	}
	var payload2 daemonws.TaskAvailablePayload
	if err := json.Unmarshal(wakeup2.Payload, &payload2); err != nil || payload2.TaskID != "task-a-g4-rt2" || payload2.RuntimeID != "d2:claude" {
		t.Fatalf("unexpected cross-runtime wakeup payload: %s", wakeup2.Payload)
	}

	t5, ok := hub.ClaimNextTask("user-self", "d2:claude")
	if !ok || t5.TaskID != "task-a-g4-rt2" {
		t.Fatalf("cross-runtime claim after FinishTask = (%+v, %v), want task-a-g4-rt2", t5, ok)
	}
	hub.FinishTask("task-a-g4-rt2")
}
