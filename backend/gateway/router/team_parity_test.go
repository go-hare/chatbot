package router_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"chatbot/backend/gateway/cluster"
	"chatbot/backend/gateway/daemonws"
	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	imdao "chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	imsvc "chatbot/backend/services/im/service"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/common/ut"
)

func TestTeamParityCredentialsTokensSupplementsAndCancelGrace(t *testing.T) {
	imCli := &localIMClient{srv: imsvc.New(logic.New(imdao.NewMemoryStore()))}
	eventHub := sse.NewEventHub()
	defer eventHub.Close()
	responder := sse.NewAgentResponder(imCli, eventHub)
	defer responder.Shutdown()

	secret := []byte("team-parity-test-secret-key-012345")
	h := imhandler.New(imCli, eventHub, responder, secret)
	taskStore := imdao.NewMemoryDaemonTaskStore()
	tokenStore := imdao.NewMemoryDaemonTokenStore()
	h.SetDaemonTaskStore(taskStore)
	h.SetDaemonTokenStore(tokenStore)

	srv := server.New()
	router.Register(srv, h, secret)

	reqJSON := func(method, path, body, bearer string) (int, map[string]any) {
		t.Helper()
		var opts []ut.Header
		opts = append(opts, ut.Header{Key: "Content-Type", Value: "application/json"})
		if bearer != "" {
			opts = append(opts, ut.Header{Key: "Authorization", Value: "Bearer " + bearer})
		}
		var bodyReader *ut.Body
		if body != "" {
			bodyReader = &ut.Body{Body: strings.NewReader(body), Len: len(body)}
		}
		w := ut.PerformRequest(srv.Engine, method, path, bodyReader, opts...)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}

	// 1. Login as user-self to obtain user JWT
	code, loginResp := reqJSON(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "")
	if code != http.StatusOK {
		t.Fatalf("login failed: %d %+v", code, loginResp)
	}
	userJWT := loginResp["data"].(map[string]any)["token"].(string)

	// 2. Mint dedicated `mdt_` daemon token bound to daemonId="win-box"
	code, mintResp := reqJSON(http.MethodPost, "/api/v1/daemon/tokens", `{"daemonId":"win-box","workspaceId":"ws-default","name":"Windows Workstation"}`, userJWT)
	if code != http.StatusOK {
		t.Fatalf("create daemon token failed: %d %+v", code, mintResp)
	}
	mintData := mintResp["data"].(map[string]any)
	mdt := mintData["plainToken"].(string)
	tokenID := mintData["token"].(map[string]any)["id"].(string)
	if !strings.HasPrefix(mdt, "mdt_") {
		t.Fatalf("expected mdt_ prefix, got %q", mdt)
	}

	// 3. `mdt_` must be FORBIDDEN on non-daemon user routes and on mismatched daemonId
	code, _ = reqJSON(http.MethodGet, "/api/v1/auth/me", "", mdt)
	if code != http.StatusForbidden {
		t.Fatalf("mdt_ on /auth/me = %d, want 403", code)
	}
	code, _ = reqJSON(http.MethodPost, "/api/v1/daemon/register", `{"daemonId":"mac-other","agents":[{"platform":"claude","name":"Claude"}]}`, mdt)
	if code != http.StatusForbidden {
		t.Fatalf("mdt_ bound to win-box registering mac-other = %d, want 403", code)
	}

	// 4. `mdt_` succeeds for its bound daemonId="win-box" with capabilities
	code, regResp := reqJSON(http.MethodPost, "/api/v1/daemon/register", `{"daemonId":"win-box","bootId":"boot-win-1","capabilities":["task_supplement","task_token","cancel_grace"],"agents":[{"platform":"claude","name":"Claude Win"}]}`, mdt)
	if code != http.StatusOK {
		t.Fatalf("mdt_ register win-box failed: %d %+v", code, regResp)
	}
	if !h.DaemonHub().RuntimeSupports("win-box:claude", "task_supplement") {
		t.Fatal("expected RuntimeSupports(win-box:claude, task_supplement) = true")
	}

	// 5. Enqueue a task on Hub 1 (persisted as queued in taskStore), then simulate Gateway restart BEFORE claim!
	shellMsg, shellErr := imCli.CreateStreamingMessage(context.Background(), &im.CreateStreamingMessageRequest{
		WorkspaceId: "ws-default",
		GroupId:     "grp-arch",
		SenderId:    "agent-claude",
	})
	if shellErr != nil || shellMsg == nil {
		t.Fatalf("CreateStreamingMessage failed: %v", shellErr)
	}
	h.DaemonHub().EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-queued-survive",
			RuntimeID:   "win-box:claude",
			AgentID:     "agent-claude",
			Platform:    "claude",
			WorkspaceID: "ws-default",
			GroupID:     "grp-arch",
			MessageID:   shellMsg.Id,
			Prompt:      "重启前排队的问题",
			Workdir:     `D:\work\proj`,
		},
		OwnerUserID: "user-self",
		ActorID:     "user-self",
		AgentName:   "Claude Win",
		EventTopics: []string{"ws-default"},
	})
	recQueued, exists, err := taskStore.GetTask(context.Background(), "task-queued-survive")
	if err != nil || !exists || recQueued.Status != imdao.DaemonTaskStatusQueued {
		t.Fatalf("expected persisted queued task, got rec=%+v exists=%v err=%v", recQueued, exists, err)
	}

	// Restart Gateway (fresh Hub 2 + same taskStore & tokenStore)
	eventHub2 := sse.NewEventHub()
	defer eventHub2.Close()
	h2 := imhandler.New(imCli, eventHub2, nil, secret)
	h2.SetDaemonTaskStore(taskStore)
	h2.SetDaemonTokenStore(tokenStore)
	h2.DaemonHub().BindAgentRuntime("agent-claude", "user-self", "win-box:claude", "claude")
	h2.DaemonHub().SetRuntimeBootID("win-box:claude", "boot-win-1")
	srv2 := server.New()
	router.Register(srv2, h2, secret)

	reqJSON2 := func(method, path, body, bearer string) (int, map[string]any) {
		t.Helper()
		var opts []ut.Header
		opts = append(opts, ut.Header{Key: "Content-Type", Value: "application/json"})
		if bearer != "" {
			opts = append(opts, ut.Header{Key: "Authorization", Value: "Bearer " + bearer})
		}
		var bodyReader *ut.Body
		if body != "" {
			bodyReader = &ut.Body{Body: strings.NewReader(body), Len: len(body)}
		}
		w := ut.PerformRequest(srv2.Engine, method, path, bodyReader, opts...)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}

	// Claim queued task on Gateway 2 using `mdt_` -> restores full payload & mints `mtt_` taskToken!
	code, claimResp := reqJSON2(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"win-box:claude"}`, mdt)
	if code != http.StatusOK {
		t.Fatalf("claim after restart failed: %d %+v", code, claimResp)
	}
	claimedTask := claimResp["data"].(map[string]any)["task"].(map[string]any)
	if claimedTask["taskId"] != "task-queued-survive" || claimedTask["prompt"] != "重启前排队的问题" || claimedTask["workdir"] != `D:\work\proj` {
		t.Fatalf("restored queued task mismatch: %+v", claimedTask)
	}
	mtt, _ := claimedTask["taskToken"].(string)
	if !strings.HasPrefix(mtt, "mtt_") {
		t.Fatalf("expected mtt_ taskToken on claimed task, got %q", mtt)
	}

	// 6. Verify `mtt_` scope: allowed on own task, forbidden on other tasks and non-task routes
	code, _ = reqJSON2(http.MethodGet, "/api/v1/auth/me", "", mtt)
	if code != http.StatusForbidden {
		t.Fatalf("mtt_ on /auth/me = %d, want 403", code)
	}
	code, _ = reqJSON2(http.MethodPost, "/api/v1/daemon/tasks/task-other/events", `{"events":[{"seq":1,"type":"text","content":"nope"}]}`, mtt)
	if code != http.StatusForbidden {
		t.Fatalf("mtt_ on other task = %d, want 403", code)
	}
	code, _ = reqJSON2(http.MethodPost, "/api/v1/daemon/tasks/task-queued-survive/events", `{"events":[{"seq":1,"type":"text","content":"第一段回复。"}]}`, mtt)
	if code != http.StatusOK {
		t.Fatalf("mtt_ on own task events failed: %d", code)
	}

	// 7. Mid-flight supplement: user appends -> daemon claims via `mtt_`
	code, supResp := reqJSON2(http.MethodPost, "/api/v1/daemon/tasks/task-queued-survive/supplements", `{"prompt":"顺便跑一下测试","senderName":"测试 1"}`, userJWT)
	if code != http.StatusOK {
		t.Fatalf("append supplement failed: %d %+v", code, supResp)
	}
	code, claimSupResp := reqJSON2(http.MethodPost, "/api/v1/daemon/tasks/task-queued-survive/supplements/claim", `{}`, mtt)
	if code != http.StatusOK {
		t.Fatalf("claim supplements with mtt_ failed: %d %+v", code, claimSupResp)
	}
	supList := claimSupResp["data"].(map[string]any)["supplements"].([]any)
	if len(supList) != 1 || supList[0].(map[string]any)["prompt"] != "顺便跑一下测试" {
		t.Fatalf("unexpected claimed supplements: %+v", supList)
	}

	// 8. 60s Cancellation drain grace: cancel transitions to `cancelling`, still accepts draining `/events` and `/fail(cancelled=true)`!
	_, cancelled := h2.DaemonHub().CancelGroupTask("grp-arch")
	if !cancelled {
		t.Fatal("expected CancelGroupTask to mark running task cancelling")
	}
	recCancelling, _, _ := taskStore.GetTask(context.Background(), "task-queued-survive")
	if recCancelling.Status != imdao.DaemonTaskStatusCancelling || recCancelling.CancelRequestedAt == nil {
		t.Fatalf("expected status=cancelling with cancel_requested_at, got %+v", recCancelling)
	}
	// Draining final output event during 60s grace must still succeed with 200 OK
	code, _ = reqJSON2(http.MethodPost, "/api/v1/daemon/tasks/task-queued-survive/events", `{"events":[{"seq":2,"type":"text","content":"排空收尾日志。"}]}`, mtt)
	if code != http.StatusOK {
		t.Fatalf("draining events during cancelling grace must succeed, got %d", code)
	}
	code, _ = reqJSON2(http.MethodPost, "/api/v1/daemon/tasks/task-queued-survive/fail", `{"error":"user cancelled","cancelled":true}`, mtt)
	if code != http.StatusOK {
		t.Fatalf("cancel drain ack failed: %d", code)
	}
	recFinal, _, _ := taskStore.GetTask(context.Background(), "task-queued-survive")
	if recFinal.Status != imdao.DaemonTaskStatusCancelled {
		t.Fatalf("expected status=cancelled after drain ack, got %q", recFinal.Status)
	}

	// 9. Revoking `mdt_` immediately invalidates it
	code, _ = reqJSON2(http.MethodDelete, "/api/v1/daemon/tokens/"+tokenID, "", userJWT)
	if code != http.StatusOK {
		t.Fatalf("revoke daemon token failed: %d", code)
	}
	code, _ = reqJSON2(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"win-box:claude"}`, mdt)
	if code != http.StatusUnauthorized {
		t.Fatalf("revoked mdt_ must return 401, got %d", code)
	}
}

func TestMultiNodeClusterRelaySSEAndDaemonLiveness(t *testing.T) {
	bus := cluster.NewInMemoryRelayBus()
	liveness := cluster.NewMemoryLivenessStore()

	relayA := bus.NewNode("gw-a")
	relayB := bus.NewNode("gw-b")
	defer relayA.Close()
	defer relayB.Close()

	sseA := sse.NewEventHub()
	sseB := sse.NewEventHub()
	defer sseA.Close()
	defer sseB.Close()
	sseA.SetRelay(relayA)
	sseB.SetRelay(relayB)

	dhA := daemonws.NewHub()
	dhB := daemonws.NewHub()
	defer dhA.Close()
	defer dhB.Close()
	dhA.SetRelay(relayA)
	dhB.SetRelay(relayB)
	dhA.SetLivenessStore(liveness)
	dhB.SetLivenessStore(liveness)

	relayA.Start(context.Background(), func(ev cluster.SSERelayMessage) {
		sseA.DeliverRemote(ev.Topics, ev.IncludeGlobal, ev.EventType, ev.Data)
	}, func(sig cluster.DaemonSignal) {
		dhA.HandleRemoteSignal(sig)
	})
	relayB.Start(context.Background(), func(ev cluster.SSERelayMessage) {
		sseB.DeliverRemote(ev.Topics, ev.IncludeGlobal, ev.EventType, ev.Data)
	}, func(sig cluster.DaemonSignal) {
		dhB.HandleRemoteSignal(sig)
	})

	// Client subscribes to SSE on Node A; Node B publishes an event -> arrives on Node A!
	subA, unsubA := sseA.Subscribe("ws-cluster")
	defer unsubA()
	sseB.Publish("ws-cluster", "workspace.member.joined", map[string]any{"workspaceId": "ws-cluster", "member": "alice"})
	select {
	case ev := <-subA:
		if ev.Type != "workspace.member.joined" || !strings.Contains(string(ev.Data), "alice") {
			t.Fatalf("unexpected relayed SSE event on Node A: %+v", ev)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for cross-node SSE relay")
	}

	// Runtime is alive on Node B (via shared LivenessStore) -> Node A detects it online!
	if err := liveness.MarkAlive(context.Background(), cluster.RuntimeLiveness{
		RuntimeID: "mac-b:claude",
		OwnerID:   "user-1",
		DaemonID:  "mac-b",
		NodeID:    "gw-b",
	}, 45*time.Second); err != nil {
		t.Fatalf("MarkAlive failed: %v", err)
	}
	dhA.BindAgentRuntime("agent-b", "user-1", "mac-b:claude", "claude")
	rt, online := dhA.OnlineRuntimeForAgent("agent-b")
	if !online || rt != "mac-b:claude" {
		t.Fatalf("expected Node A to detect cluster-alive runtime mac-b:claude, got (%q, %v)", rt, online)
	}
	list := dhA.ListOnlineRuntimesForUser("user-1")
	if len(list) != 1 || list[0].RuntimeID != "mac-b:claude" {
		t.Fatalf("expected ListOnlineRuntimesForUser to include cluster runtime, got %+v", list)
	}
}
