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

func TestTeamParitySecurityAndMultiNodeStatelessHardening(t *testing.T) {
	imCli := &localIMClient{srv: imsvc.New(logic.New(imdao.NewMemoryStore()))}
	secret := []byte("team-parity-hardening-secret-012345")

	// Shared cluster stores (Postgres + Redis equivalents)
	taskStore := imdao.NewMemoryDaemonTaskStore()
	tokenStore := imdao.NewMemoryDaemonTokenStore()
	runtimeStore := imdao.NewMemoryDaemonRuntimeStore()
	liveness := cluster.NewMemoryLivenessStore()
	bus := cluster.NewInMemoryRelayBus()

	relayA := bus.NewNode("gw-a")
	relayB := bus.NewNode("gw-b")
	defer relayA.Close()
	defer relayB.Close()

	makeNode := func(relay cluster.Relay) (*imhandler.Handler, *server.Hertz, func()) {
		evHub := sse.NewEventHub()
		evHub.SetRelay(relay)
		resp := sse.NewAgentResponder(imCli, evHub)
		h := imhandler.New(imCli, evHub, resp, secret)
		h.SetDaemonTaskStore(taskStore)
		h.SetDaemonTokenStore(tokenStore)
		h.SetDaemonRuntimeStore(runtimeStore)
		h.DaemonHub().SetRelay(relay)
		h.DaemonHub().SetLivenessStore(liveness)
		relay.Start(context.Background(), func(ev cluster.SSERelayMessage) {
			evHub.DeliverRemote(ev.Topics, ev.IncludeGlobal, ev.EventType, ev.Data)
		}, func(sig cluster.DaemonSignal) {
			h.DaemonHub().HandleRemoteSignal(sig)
		})
		srv := server.New()
		router.Register(srv, h, secret)
		cleanup := func() {
			resp.Shutdown()
			h.DaemonHub().Close()
			evHub.Close()
		}
		return h, srv, cleanup
	}

	hA, srvA, cleanA := makeNode(relayA)
	defer cleanA()
	hB, srvB, cleanB := makeNode(relayB)
	defer cleanB()

	doReq := func(srv *server.Hertz, method, path, body, bearer string) (int, map[string]any, string) {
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
		return w.Code, out, w.Body.String()
	}

	// 1. Login and mint workspace-scoped mdt_ token
	code, loginResp, _ := doReq(srvA, http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "")
	if code != http.StatusOK {
		t.Fatalf("login failed: %d %+v", code, loginResp)
	}
	userJWT := loginResp["data"].(map[string]any)["token"].(string)

	code, mintResp, _ := doReq(srvA, http.MethodPost, "/api/v1/daemon/tokens", `{"daemonId":"node-a-box","workspaceId":"ws-default","name":"Node A Box"}`, userJWT)
	if code != http.StatusOK {
		t.Fatalf("create daemon token failed: %d %+v", code, mintResp)
	}
	mdt := mintResp["data"].(map[string]any)["plainToken"].(string)

	// 2. Register daemon ONLY on Node A; mark alive in shared liveness store
	code, regResp, _ := doReq(srvA, http.MethodPost, "/api/v1/daemon/register", `{"daemonId":"node-a-box","bootId":"boot-a-1","capabilities":["task_supplement"],"agents":[{"platform":"claude","name":"Claude Cluster"}]}`, mdt)
	if code != http.StatusOK {
		t.Fatalf("register on Node A failed: %d %+v", code, regResp)
	}
	runtimesArr := regResp["data"].(map[string]any)["runtimes"].([]any)
	agentID := runtimesArr[0].(map[string]any)["agentId"].(string)
	if err := liveness.MarkAlive(context.Background(), cluster.RuntimeLiveness{
		RuntimeID: "node-a-box:claude",
		OwnerID:   "user-self",
		DaemonID:  "node-a-box",
		BootID:    "boot-a-1",
		NodeID:    "gw-a",
	}, 45*time.Second); err != nil {
		t.Fatalf("MarkAlive failed: %v", err)
	}

	// P0-5: Node B (never saw register or WS!) resolves agent online via DaemonRuntimeStore + LivenessStore!
	rtOnB, onlineOnB := hB.DaemonHub().OnlineRuntimeForAgent(agentID)
	if !onlineOnB || rtOnB != "node-a-box:claude" {
		t.Fatalf("Node B OnlineRuntimeForAgent(%s) = (%q, %v), want (node-a-box:claude, true)", agentID, rtOnB, onlineOnB)
	}

	// Configure secret CustomEnv & MCPConfigJSON on agentID via user JWT
	code, _, _ = doReq(srvA, http.MethodPatch, "/api/v1/agents/"+agentID+"/config", `{"mcpConfigJson":"{\"mcpServers\":{\"secretSrv\":{\"command\":\"node\"}}}"}`, userJWT)
	if code != http.StatusOK {
		t.Fatalf("update agent mcpConfigJson failed: %d", code)
	}
	code, _, _ = doReq(srvA, http.MethodPut, "/api/v1/agents/"+agentID+"/env", `{"env":{"OPENAI_API_KEY":"sk-super-secret-env-999"}}`, userJWT)
	if code != http.StatusOK {
		t.Fatalf("update agent env failed: %d", code)
	}

	// P0-2: Enqueue a task in ws-other AND a task in ws-default; workspace-scoped mdt_ must ONLY claim ws-default!
	hA.DaemonHub().EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-other-ws",
			RuntimeID:   "node-a-box:claude",
			AgentID:     agentID,
			Platform:    "claude",
			WorkspaceID: "ws-other",
			GroupID:     "grp-other",
			MessageID:   "msg-other-ws",
			Prompt:      "other ws",
		},
		OwnerUserID: "user-self",
		ActorID:     "user-self",
		IsOwnerTurn: true,
	})

	shellDefault, shellErr := imCli.CreateStreamingMessage(context.Background(), &im.CreateStreamingMessageRequest{
		WorkspaceId: "ws-default",
		GroupId:     "grp-arch",
		SenderId:    agentID,
	})
	if shellErr != nil || shellDefault == nil {
		t.Fatalf("CreateStreamingMessage failed: %v", shellErr)
	}
	hA.DaemonHub().EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-multi-node-1",
			RuntimeID:   "node-a-box:claude",
			AgentID:     agentID,
			Platform:    "claude",
			WorkspaceID: "ws-default",
			GroupID:     "grp-arch",
			MessageID:   shellDefault.Id,
			Prompt:      "cross node test",
			IsOwnerTurn: true,
			AgentConfig: daemonws.TaskAgentConfig{
				CustomEnv:     map[string]string{"OPENAI_API_KEY": "sk-super-secret-env-999"},
				MCPConfigJSON: `{"mcpServers":{"secretSrv":{"command":"node"}}}`,
			},
		},
		OwnerUserID: "user-self",
		ActorID:     "user-self",
		IsOwnerTurn: true,
		EventTopics: []string{"ws-default"},
	})

	// P0-3: Verify DB task_payload_json stripped plaintext CustomEnv & MCPConfigJSON!
	recBeforeClaim, exists, _ := taskStore.GetTask(context.Background(), "task-multi-node-1")
	if !exists {
		t.Fatal("expected task-multi-node-1 persisted in DB")
	}
	if strings.Contains(recBeforeClaim.TaskPayloadJSON, "sk-super-secret-env-999") || strings.Contains(recBeforeClaim.TaskPayloadJSON, "secretSrv") {
		t.Fatalf("P0-3 VIOLATION: plaintext secrets persisted in task_payload_json: %s", recBeforeClaim.TaskPayloadJSON)
	}

	// Claim on Node B using ws-default scoped mdt_ -> skips ws-other, claims task-multi-node-1, re-hydrates secrets!
	code, claimResp, _ := doReq(srvB, http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"node-a-box:claude"}`, mdt)
	if code != http.StatusOK {
		t.Fatalf("cross-node claim on Node B failed: %d %+v", code, claimResp)
	}
	claimed := claimResp["data"].(map[string]any)["task"].(map[string]any)
	if claimed["taskId"] != "task-multi-node-1" {
		t.Fatalf("workspace-scoped mdt_ claimed wrong task: %+v", claimed)
	}
	agentCfg := claimed["agentConfig"].(map[string]any)
	envMap, _ := agentCfg["customEnv"].(map[string]any)
	if envMap["OPENAI_API_KEY"] != "sk-super-secret-env-999" {
		t.Fatalf("expected live re-hydrated CustomEnv on owner claim, got %+v", envMap)
	}
	if !strings.Contains(agentCfg["mcpConfigJson"].(string), "secretSrv") {
		t.Fatalf("expected live re-hydrated MCPConfigJSON on owner claim, got %q", agentCfg["mcpConfigJson"])
	}
	mtt := claimed["taskToken"].(string)

	// Verify DB state is `dispatched`, then `/start` transitions to `running`!
	recDispatched, _, _ := taskStore.GetTask(context.Background(), "task-multi-node-1")
	if recDispatched.Status != imdao.DaemonTaskStatusDispatched {
		t.Fatalf("status after claim = %q, want dispatched", recDispatched.Status)
	}
	code, _, _ = doReq(srvB, http.MethodPost, "/api/v1/daemon/tasks/task-multi-node-1/start", `{"sessionId":"sess-1"}`, mtt)
	if code != http.StatusOK {
		t.Fatalf("start failed: %d", code)
	}
	recRunning, _, _ := taskStore.GetTask(context.Background(), "task-multi-node-1")
	if recRunning.Status != imdao.DaemonTaskStatusRunning {
		t.Fatalf("status after /start = %q, want running", recRunning.Status)
	}

	// P0-1: Both `mtt_` and `mdt_` MUST be forbidden on POST /supplements!
	code, _, _ = doReq(srvB, http.MethodPost, "/api/v1/daemon/tasks/task-multi-node-1/supplements", `{"prompt":"injected"}`, mtt)
	if code != http.StatusForbidden {
		t.Fatalf("P0-1 VIOLATION: mtt_ on POST /supplements = %d, want 403", code)
	}
	code, _, _ = doReq(srvB, http.MethodPost, "/api/v1/daemon/tasks/task-multi-node-1/supplements", `{"prompt":"injected"}`, mdt)
	if code != http.StatusForbidden {
		t.Fatalf("P0-1 VIOLATION: mdt_ on POST /supplements = %d, want 403", code)
	}

	// P1-9: `mdt_` is allowed to reach GET /api/v1/uploads/* (returns 404 for nonexistent file, NOT 403!)
	code, _, _ = doReq(srvA, http.MethodGet, "/api/v1/uploads/nonexistent/file.txt", "", mdt)
	if code == http.StatusForbidden || code == http.StatusUnauthorized {
		t.Fatalf("P1-9 VIOLATION: mdt_ blocked on GET /api/v1/uploads/* with %d", code)
	}

	// P0-5: Chunk 1 on Node A, Chunk 2 on Node B -> atomic DB merge preserves BOTH chunks!
	code, _, _ = doReq(srvA, http.MethodPost, "/api/v1/daemon/tasks/task-multi-node-1/events", `{"events":[{"seq":1,"type":"text","content":"第一部分-"}]}`, mtt)
	if code != http.StatusOK {
		t.Fatalf("Node A /events failed: %d", code)
	}
	code, _, _ = doReq(srvB, http.MethodPost, "/api/v1/daemon/tasks/task-multi-node-1/events", `{"events":[{"seq":2,"type":"text","content":"第二部分"}]}`, mtt)
	if code != http.StatusOK {
		t.Fatalf("Node B /events failed: %d", code)
	}
	recMerged, _, _ := taskStore.GetTask(context.Background(), "task-multi-node-1")
	if recMerged.TextBuf != "第一部分-第二部分" {
		t.Fatalf("cross-node atomic progress merge lost chunk: got %q, want %q", recMerged.TextBuf, "第一部分-第二部分")
	}

	// P0-5 + P1-8: Node A cancels the task running on Node B; daemon then calls /complete -> MUST settle as `cancelled` (not `succeeded`) AND evict Node B's h.running!
	if _, ok := hA.DaemonHub().CancelGroupTaskByActor("grp-arch", "user-self"); !ok {
		t.Fatal("Node A CancelGroupTaskByActor failed to cancel Node B's task")
	}
	recCancelling, _, _ := taskStore.GetTask(context.Background(), "task-multi-node-1")
	if recCancelling.Status != imdao.DaemonTaskStatusCancelling || recCancelling.CancelledByID != "user-self" {
		t.Fatalf("expected cancelling by user-self, got status=%q by=%q", recCancelling.Status, recCancelling.CancelledByID)
	}
	// Daemon finishes late and hits /complete on Node A -> must converge to cancelled & preserve merged text!
	code, compResp, _ := doReq(srvA, http.MethodPost, "/api/v1/daemon/tasks/task-multi-node-1/complete", `{"output":"stale"}`, mtt)
	if code != http.StatusOK {
		t.Fatalf("late /complete on cancelling task failed: %d %+v", code, compResp)
	}
	recFinal, _, _ := taskStore.GetTask(context.Background(), "task-multi-node-1")
	if recFinal.Status != imdao.DaemonTaskStatusCancelled {
		t.Fatalf("P1-8 VIOLATION: /complete on cancelling task settled as %q, want cancelled", recFinal.Status)
	}
	if recFinal.TaskPayloadJSON != "" {
		t.Fatalf("expected task_payload_json cleared on terminal state, got %q", recFinal.TaskPayloadJSON)
	}
	// Verify SignalTaskFinished evicted Node B's h.running!
	evictDeadline := time.Now().Add(time.Second)
	for time.Now().Before(evictDeadline) {
		if _, stillRunning := hB.DaemonHub().GetRunningTask("task-multi-node-1"); !stillRunning {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, stillRunning := hB.DaemonHub().GetRunningTask("task-multi-node-1"); stillRunning {
		t.Fatal("P0-5 VIOLATION: Node B h.running was not evicted after Node A finished task")
	}

	// Deregister endpoint marks runtime offline in DB + LivenessStore immediately
	code, deregResp, _ := doReq(srvA, http.MethodPost, "/api/v1/daemon/deregister", `{"daemonId":"node-a-box","runtimeIds":["node-a-box:claude"]}`, mdt)
	if code != http.StatusOK {
		t.Fatalf("POST /api/v1/daemon/deregister failed: %d %+v", code, deregResp)
	}
	if _, alive, _ := liveness.IsAlive(context.Background(), "node-a-box:claude"); alive {
		t.Fatal("expected runtime liveness removed after /deregister")
	}
	if recRT, ok, _ := runtimeStore.GetRuntimeByID(context.Background(), "node-a-box:claude"); !ok || recRT.Status != "offline" {
		t.Fatalf("expected runtime status=offline in DB after /deregister, got %+v", recRT)
	}

	// Prometheus /metrics endpoint
	code, _, rawMetrics := doReq(srvA, http.MethodGet, "/metrics", "", "")
	if code != http.StatusOK || !strings.Contains(rawMetrics, "chatbot_daemon_claims_total") {
		t.Fatalf("GET /metrics failed: code=%d body=%q", code, rawMetrics)
	}
}

func TestAuditHotfixSecurityAndMultiNodeRegressions(t *testing.T) {
	imCli := &localIMClient{srv: imsvc.New(logic.New(imdao.NewMemoryStore()))}
	secret := []byte("audit-hotfix-regression-secret-012345")

	taskStore := imdao.NewMemoryDaemonTaskStore()
	tokenStore := imdao.NewMemoryDaemonTokenStore()
	runtimeStore := imdao.NewMemoryDaemonRuntimeStore()
	liveness := cluster.NewMemoryLivenessStore()
	bus := cluster.NewInMemoryRelayBus()

	relayA := bus.NewNode("gw-a")
	relayB := bus.NewNode("gw-b")
	defer relayA.Close()
	defer relayB.Close()

	makeNode := func(relay cluster.Relay) (*imhandler.Handler, *server.Hertz, func()) {
		evHub := sse.NewEventHub()
		evHub.SetRelay(relay)
		resp := sse.NewAgentResponder(imCli, evHub)
		h := imhandler.New(imCli, evHub, resp, secret)
		h.SetDaemonTaskStore(taskStore)
		h.SetDaemonTokenStore(tokenStore)
		h.SetDaemonRuntimeStore(runtimeStore)
		h.DaemonHub().SetRelay(relay)
		h.DaemonHub().SetLivenessStore(liveness)
		relay.Start(context.Background(), func(ev cluster.SSERelayMessage) {
			evHub.DeliverRemote(ev.Topics, ev.IncludeGlobal, ev.EventType, ev.Data)
		}, func(sig cluster.DaemonSignal) {
			h.DaemonHub().HandleRemoteSignal(sig)
		})
		srv := server.New()
		router.Register(srv, h, secret)
		return h, srv, func() {
			resp.Shutdown()
			h.DaemonHub().Close()
			evHub.Close()
		}
	}

	hA, srvA, cleanA := makeNode(relayA)
	defer cleanA()
	hB, srvB, cleanB := makeNode(relayB)
	defer cleanB()

	doReqHdr := func(srv *server.Hertz, method, path, body, bearer string, extra ...ut.Header) (int, map[string]any, string) {
		t.Helper()
		opts := []ut.Header{{Key: "Content-Type", Value: "application/json"}}
		if bearer != "" {
			opts = append(opts, ut.Header{Key: "Authorization", Value: "Bearer " + bearer})
		}
		opts = append(opts, extra...)
		var bodyReader *ut.Body
		if body != "" {
			bodyReader = &ut.Body{Body: strings.NewReader(body), Len: len(body)}
		}
		w := ut.PerformRequest(srv.Engine, method, path, bodyReader, opts...)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out, w.Body.String()
	}

	// 1. P0-1: Stripping "mtt_" prefix from a task token MUST NEVER authenticate as a user session JWT!
	mtt, err := imhandler.MintTaskToken(secret, "user-self", "task-sec-1", "mac:claude", time.Hour)
	if err != nil {
		t.Fatalf("MintTaskToken failed: %v", err)
	}
	stripped := strings.TrimPrefix(mtt, imhandler.TaskTokenPrefix)
	code, _, _ := doReqHdr(srvA, http.MethodGet, "/api/v1/auth/me", "", stripped)
	if code != http.StatusUnauthorized {
		t.Fatalf("P0-1 REGRESSION: stripped mtt_ token authenticated on /auth/me with status %d, want 401", code)
	}
	// Also verify mtt_ is rejected on GET /api/v1/uploads/*
	code, _, _ = doReqHdr(srvA, http.MethodGet, "/api/v1/uploads/u1/file.txt", "", mtt)
	if code != http.StatusForbidden {
		t.Fatalf("P1-1 REGRESSION: mtt_ on GET /api/v1/uploads/* = %d, want 403", code)
	}

	// 2. P1-2: /metrics rejects proxied public X-Forwarded-For without METRICS_AUTH_TOKEN, and honors METRICS_AUTH_TOKEN!
	code, _, _ = doReqHdr(srvA, http.MethodGet, "/metrics", "", "", ut.Header{Key: "X-Forwarded-For", Value: "203.0.113.5"})
	if code != http.StatusForbidden {
		t.Fatalf("P1-2 REGRESSION: public X-Forwarded-For on /metrics = %d, want 403", code)
	}
	t.Setenv("METRICS_AUTH_TOKEN", "prom-secret-token")
	code, _, _ = doReqHdr(srvA, http.MethodGet, "/metrics", "", "")
	if code != http.StatusUnauthorized {
		t.Fatalf("P1-2 REGRESSION: missing METRICS_AUTH_TOKEN on /metrics = %d, want 401", code)
	}
	code, _, rawM := doReqHdr(srvA, http.MethodGet, "/metrics", "", "prom-secret-token")
	if code != http.StatusOK || !strings.Contains(rawM, "chatbot_daemon_claims_total") {
		t.Fatalf("P1-2 REGRESSION: valid METRICS_AUTH_TOKEN on /metrics failed: %d", code)
	}

	// 3. P0-3 & P0-4: Register on Node A -> Node B enforces RuntimeOwner across nodes AND resolves secondary bound agents!
	code, loginResp, _ := doReqHdr(srvA, http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "")
	if code != http.StatusOK {
		t.Fatalf("login failed: %d", code)
	}
	userJWT := loginResp["data"].(map[string]any)["token"].(string)

	code, mintResp, _ := doReqHdr(srvA, http.MethodPost, "/api/v1/daemon/tokens", `{"daemonId":"box-sec","workspaceId":"ws-default","name":"Box Sec"}`, userJWT)
	if code != http.StatusOK {
		t.Fatalf("create daemon token failed: %d", code)
	}
	mdt := mintResp["data"].(map[string]any)["plainToken"].(string)

	code, _, _ = doReqHdr(srvA, http.MethodPost, "/api/v1/daemon/register", `{"daemonId":"box-sec","bootId":"boot-sec-1","agents":[{"platform":"claude","name":"Claude Primary"}]}`, mdt)
	if code != http.StatusOK {
		t.Fatalf("register on Node A failed: %d", code)
	}
	if err := liveness.MarkAlive(context.Background(), cluster.RuntimeLiveness{
		RuntimeID: "box-sec:claude",
		OwnerID:   "user-self",
		DaemonID:  "box-sec",
		BootID:    "boot-sec-1",
		NodeID:    "gw-a",
		ConnID:    "conn-a-1",
	}, 45*time.Second); err != nil {
		t.Fatalf("MarkAlive failed: %v", err)
	}

	// Node B (never saw register) MUST know RuntimeOwner("box-sec:claude") == "user-self" (blocks cross-tenant hijack!)
	ownerOnB, okOwnerB := hB.DaemonHub().RuntimeOwner("box-sec:claude")
	if !okOwnerB || ownerOnB != "user-self" {
		t.Fatalf("P0-3 REGRESSION: Node B RuntimeOwner = (%q, %v), want (user-self, true)", ownerOnB, okOwnerB)
	}

	// Create a secondary custom agent on Node A bound to box-sec:claude -> Node B MUST see it online!
	code, createAgResp, _ := doReqHdr(srvA, http.MethodPost, "/api/v1/agents", `{"name":"Custom Sec Agent","platform":"claude","runtimeId":"box-sec:claude"}`, userJWT)
	if code != http.StatusOK {
		t.Fatalf("CreateAgent failed: %d %+v", code, createAgResp)
	}
	customAgentID := createAgResp["data"].(map[string]any)["id"].(string)
	rtOnB, onlineOnB := hB.DaemonHub().OnlineRuntimeForAgent(customAgentID)
	if !onlineOnB || rtOnB != "box-sec:claude" {
		t.Fatalf("P0-4 REGRESSION: Node B OnlineRuntimeForAgent(secondary=%s) = (%q, %v), want (box-sec:claude, true)", customAgentID, rtOnB, onlineOnB)
	}

	// 4. P0-2 & P1-6: Cross-node enqueue with OnTerminal waiter -> completed on Node B -> Node A wakes OnTerminal AND HasActiveGroupTask becomes false!
	shellMsg, _ := imCli.CreateStreamingMessage(context.Background(), &im.CreateStreamingMessageRequest{
		WorkspaceId: "ws-default",
		GroupId:     "grp-arch",
		SenderId:    customAgentID,
	})
	termCh := make(chan string, 1)
	hA.DaemonHub().EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-cross-node-waiter",
			RuntimeID:   "box-sec:claude",
			AgentID:     customAgentID,
			Platform:    "claude",
			WorkspaceID: "ws-default",
			GroupID:     "grp-arch",
			MessageID:   shellMsg.Id,
			Prompt:      "cross node waiter test",
		},
		OwnerUserID: "user-self",
		ActorID:     "user-self",
		OnTerminal: func(status, messageID, errMsg string) {
			termCh <- status
		},
	})
	if !hB.DaemonHub().HasActiveGroupTask("grp-arch") {
		t.Fatal("P1-6 REGRESSION: Node B HasActiveGroupTask(grp-arch) = false while task is queued in DB")
	}

	// Claim and complete on Node B
	code, claimResp, _ := doReqHdr(srvB, http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"box-sec:claude"}`, mdt)
	if code != http.StatusOK {
		t.Fatalf("claim on Node B failed: %d %+v", code, claimResp)
	}
	claimedTask := claimResp["data"].(map[string]any)["task"].(map[string]any)
	taskTok := claimedTask["taskToken"].(string)

	// Verify CancelStreaming records cancelled_by_id = "user-self" in DB!
	code, _, _ = doReqHdr(srvA, http.MethodPost, "/api/v1/groups/grp-arch/cancel", `{}`, userJWT)
	if code != http.StatusOK {
		t.Fatalf("CancelStreaming failed: %d", code)
	}
	recAfterCancel, _, _ := taskStore.GetTask(context.Background(), "task-cross-node-waiter")
	if recAfterCancel.CancelledByID != "user-self" {
		t.Fatalf("P1-6 REGRESSION: CancelStreaming did not record cancelled_by_id=user-self, got %q", recAfterCancel.CancelledByID)
	}

	// Complete on Node B -> settles as cancelled and fires OnTerminal on Node A via SignalTaskFinished!
	code, _, _ = doReqHdr(srvB, http.MethodPost, "/api/v1/daemon/tasks/task-cross-node-waiter/fail", `{"error":"cancelled","cancelled":true}`, taskTok)
	if code != http.StatusOK {
		t.Fatalf("fail on Node B failed: %d", code)
	}
	select {
	case st := <-termCh:
		if st == "" {
			t.Fatal("expected non-empty terminal status on Node A waiter")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("P0-5 REGRESSION: Node A OnTerminal waiter was not notified when Node B settled task")
	}
	if hA.DaemonHub().HasActiveGroupTask("grp-arch") {
		t.Fatal("P0-2 REGRESSION: Node A HasActiveGroupTask(grp-arch) still true after Node B settled task")
	}
}
