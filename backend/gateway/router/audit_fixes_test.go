package router_test

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"chatbot/backend/gateway/cluster"
	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/pkg/boot"
	imdao "chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	imsvc "chatbot/backend/services/im/service"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/cloudwego/kitex/client/callopt"
)

func startLiveGatewayForAuditTest(
	t *testing.T,
	taskStore imdao.DaemonTaskStore,
	tokenStore imdao.DaemonTokenStore,
	runtimeStore imdao.DaemonRuntimeStore,
) (addr string, handler *imhandler.Handler, sseHub *sse.EventHub, secret []byte) {
	t.Helper()
	secret = []byte("audit-fixes-live-test-secret")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	addr = ln.Addr().String()
	h, err := boot.NewHertz(boot.HertzOptions{Listener: ln, Addr: addr})
	if err != nil {
		t.Fatalf("boot.NewHertz: %v", err)
	}
	store := imdao.NewMemoryStore()
	cli := &localIMClient{srv: imsvc.New(logic.New(store))}
	sseHub = sse.NewEventHub()
	responder := sse.NewAgentResponder(cli, sseHub)
	handler = imhandler.New(cli, sseHub, responder, secret)
	if taskStore != nil {
		handler.SetDaemonTaskStore(taskStore)
	}
	if tokenStore != nil {
		handler.SetDaemonTokenStore(tokenStore)
	}
	if runtimeStore != nil {
		handler.SetDaemonRuntimeStore(runtimeStore)
	}
	handler.SetTokenCache(cluster.NewMemoryTokenCache())
	router.Register(h, handler, secret)

	go func() {
		_ = h.Run()
	}()
	t.Cleanup(func() {
		handler.DaemonHub().Close()
		responder.Shutdown()
		sseHub.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = h.Shutdown(ctx)
	})

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		conn, dialErr := net.DialTimeout("tcp", addr, 100*time.Millisecond)
		if dialErr == nil {
			_ = conn.Close()
			return addr, handler, sseHub, secret
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("live gateway failed to start on %s", addr)
	return
}

// 1. Runtime ownership hijack guard (403 Forbidden + preserves original owner)
func TestAuditFix_RuntimeHijackRejected403(t *testing.T) {
	secret := []byte("hijack-test-secret")
	store := imdao.NewMemoryStore()
	cli := &localIMClient{srv: imsvc.New(logic.New(store))}
	sseHub := sse.NewEventHub()
	defer sseHub.Close()
	responder := sse.NewAgentResponder(cli, sseHub)
	defer responder.Shutdown()

	h := server.Default()
	handler := imhandler.New(cli, sseHub, responder, secret)
	rtStore := imdao.NewMemoryDaemonRuntimeStore()
	handler.SetDaemonRuntimeStore(rtStore)
	router.Register(h, handler, secret)

	tokenA := makeParityTestJWT(t, secret, "user-self")
	tokenB := makeParityTestJWT(t, secret, "user-zhou")

	body := `{"daemonId":"shared-mbp","bootId":"boot-a","agents":[{"platform":"claude","name":"Claude A"}]}`
	wA := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/register",
		&ut.Body{Body: strings.NewReader(body), Len: len(body)},
		ut.Header{Key: "Authorization", Value: "Bearer " + tokenA},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if wA.Code != http.StatusOK {
		t.Fatalf("user-self register status=%d body=%s", wA.Code, wA.Body.String())
	}

	// User B attempts to hijack shared-mbp:claude -> MUST receive 403 Forbidden.
	bodyB := `{"daemonId":"shared-mbp","bootId":"boot-b","agents":[{"platform":"claude","name":"Hijack Claude"}]}`
	wB := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/register",
		&ut.Body{Body: strings.NewReader(bodyB), Len: len(bodyB)},
		ut.Header{Key: "Authorization", Value: "Bearer " + tokenB},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if wB.Code != http.StatusForbidden {
		t.Fatalf("runtime hijack expected 403, got %d body=%s", wB.Code, wB.Body.String())
	}
	if owner, ok := handler.DaemonHub().RuntimeOwner("shared-mbp:claude"); !ok || owner != "user-self" {
		t.Fatalf("hub RuntimeOwner changed after hijack: (%q, %v)", owner, ok)
	}
	// Direct BindAgentRuntime call from foreign owner must also refuse to overwrite runtimeOwner.
	handler.DaemonHub().BindAgentRuntime("agent-evil", "user-zhou", "shared-mbp:claude", "claude")
	if owner, ok := handler.DaemonHub().RuntimeOwner("shared-mbp:claude"); !ok || owner != "user-self" {
		t.Fatalf("BindAgentRuntime overwrote owner: (%q, %v)", owner, ok)
	}
}

// 2. Multi-node boot_id & capabilities freshness (no stale local cache poisoning)
func TestAuditFix_MultiNodeBootIDAndCapsFreshness(t *testing.T) {
	secret := []byte("multinode-boot-secret")
	store := imdao.NewMemoryStore()
	cli := &localIMClient{srv: imsvc.New(logic.New(store))}
	sharedRTStore := imdao.NewMemoryDaemonRuntimeStore()

	hubA := sse.NewEventHub()
	defer hubA.Close()
	hA := imhandler.New(cli, hubA, nil, secret)
	hA.SetDaemonRuntimeStore(sharedRTStore)
	engA := server.Default()
	router.Register(engA, hA, secret)

	hubB := sse.NewEventHub()
	defer hubB.Close()
	hB := imhandler.New(cli, hubB, nil, secret)
	hB.SetDaemonRuntimeStore(sharedRTStore)
	engB := server.Default()
	router.Register(engB, hB, secret)

	tok := makeParityTestJWT(t, secret, "user-self")

	// Register boot-1 without task_supplement on Node A.
	reg1 := `{"daemonId":"multi-pc","bootId":"boot-1","capabilities":[],"agents":[{"platform":"claude","name":"Claude"}]}`
	w1 := ut.PerformRequest(engA.Engine, http.MethodPost, "/api/v1/daemon/register",
		&ut.Body{Body: strings.NewReader(reg1), Len: len(reg1)},
		ut.Header{Key: "Authorization", Value: "Bearer " + tok},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if w1.Code != http.StatusOK {
		t.Fatalf("node A register status=%d body=%s", w1.Code, w1.Body.String())
	}
	if got := hA.DaemonHub().RuntimeBootID("multi-pc:claude"); got != "boot-1" {
		t.Fatalf("node A bootId = %q, want boot-1", got)
	}
	if hA.DaemonHub().RuntimeSupports("multi-pc:claude", "task_supplement") {
		t.Fatal("node A should not report task_supplement before upgrade")
	}

	// Daemon restarts & re-registers boot-2 WITH task_supplement on Node B.
	reg2 := `{"daemonId":"multi-pc","bootId":"boot-2","capabilities":["task_supplement"],"agents":[{"platform":"claude","name":"Claude"}]}`
	w2 := ut.PerformRequest(engB.Engine, http.MethodPost, "/api/v1/daemon/register",
		&ut.Body{Body: strings.NewReader(reg2), Len: len(reg2)},
		ut.Header{Key: "Authorization", Value: "Bearer " + tok},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if w2.Code != http.StatusOK {
		t.Fatalf("node B register status=%d body=%s", w2.Code, w2.Body.String())
	}

	// Node A MUST immediately see boot-2 and task_supplement=true from shared runtime store!
	if got := hA.DaemonHub().RuntimeBootID("multi-pc:claude"); got != "boot-2" {
		t.Fatalf("node A stale RuntimeBootID = %q, want boot-2", got)
	}
	if !hA.DaemonHub().RuntimeSupports("multi-pc:claude", "task_supplement") {
		t.Fatal("node A stale RuntimeSupports returned false, want true")
	}

	// A stale heartbeat with boot-1 must NOT overwrite boot-2 in runtime store.
	if err := sharedRTStore.TouchRuntimeHeartbeat(context.Background(), []string{"multi-pc:claude"}, "boot-1"); err != nil {
		t.Fatalf("TouchRuntimeHeartbeat: %v", err)
	}
	rec, ok, _ := sharedRTStore.GetRuntimeByID(context.Background(), "multi-pc:claude")
	if !ok || rec.BootID != "boot-2" {
		t.Fatalf("heartbeat clobbered boot_id to %q, want boot-2", rec.BootID)
	}
}

// 3. /start 409 on cancelling & stale claim + GET /daemon/tasks/:id/status + WS reconnect cancel replay + mtt_ runtime check
func TestAuditFix_Start409OnCancellingAndStaleClaimAndStatusEndpointAndWSReplay(t *testing.T) {
	taskStore := imdao.NewMemoryDaemonTaskStore()
	rtStore := imdao.NewMemoryDaemonRuntimeStore()
	addr, handler, _, secret := startLiveGatewayForAuditTest(t, taskStore, nil, rtStore)
	userTok := makeParityTestJWT(t, secret, "user-self")

	dh := handler.DaemonHub()
	dh.BindAgentRuntime("ag-1", "user-self", "pc-f:claude", "claude")
	dh.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-f-1",
			RuntimeID:   "pc-f:claude",
			AgentID:     "ag-1",
			WorkspaceID: "ws-default",
			GroupID:     "grp-f-1",
			MessageID:   "msg-f-1",
		},
		OwnerUserID: "user-self",
		ActorID:     "user-self",
	})

	doHTTP := func(method, path, body, tok string) (int, []byte) {
		t.Helper()
		req, _ := http.NewRequest(method, "http://"+addr+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+tok)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s failed: %v", method, path, err)
		}
		defer resp.Body.Close()
		var buf strings.Builder
		b := make([]byte, 4096)
		for {
			n, rErr := resp.Body.Read(b)
			if n > 0 {
				buf.Write(b[:n])
			}
			if rErr != nil {
				break
			}
		}
		return resp.StatusCode, []byte(buf.String())
	}

	// Claim #1 -> mints mtt_ with ClaimGen=1
	code, raw1 := doHTTP(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"pc-f:claude"}`, userTok)
	if code != http.StatusOK {
		t.Fatalf("claim 1 status=%d body=%s", code, raw1)
	}
	var c1 struct {
		Data struct {
			Task daemonws.DaemonTask `json:"task"`
		} `json:"data"`
	}
	_ = json.Unmarshal(raw1, &c1)
	mtt1 := c1.Data.Task.TaskToken
	if mtt1 == "" {
		t.Fatal("expected mtt_ token on claim 1")
	}

	// GET /api/v1/daemon/tasks/:id/status with mtt1 -> 200 dispatched, terminal=false
	code, stRaw := doHTTP(http.MethodGet, "/api/v1/daemon/tasks/task-f-1/status", "", mtt1)
	if code != http.StatusOK || !strings.Contains(string(stRaw), `"status":"dispatched"`) || !strings.Contains(string(stRaw), `"terminal":false`) {
		t.Fatalf("status endpoint = (%d, %s)", code, stRaw)
	}

	// Mint an mtt_ with WRONG runtimeId -> MUST be rejected with 403!
	wrongRTMTT, err := imhandler.MintTaskTokenWithClaimGen(secret, "user-self", "task-f-1", "other-pc:claude", 1, time.Hour)
	if err != nil {
		t.Fatalf("MintTaskTokenWithClaimGen: %v", err)
	}
	code, wrongBody := doHTTP(http.MethodGet, "/api/v1/daemon/tasks/task-f-1/status", "", wrongRTMTT)
	if code != http.StatusForbidden {
		t.Fatalf("mismatched runtimeId mtt_ expected 403, got %d body=%s", code, wrongBody)
	}

	// Claim #2 via recoverUndelivered (heldTaskIds=[]) -> increments ClaimGen=2 and mints mtt2!
	code, raw2 := doHTTP(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeIds":["pc-f:claude"],"recoverUndelivered":true,"heldTaskIds":[]}`, userTok)
	if code != http.StatusOK {
		t.Fatalf("claim 2 status=%d body=%s", code, raw2)
	}
	var c2 struct {
		Data struct {
			Tasks []daemonws.DaemonTask `json:"tasks"`
		} `json:"data"`
	}
	_ = json.Unmarshal(raw2, &c2)
	if len(c2.Data.Tasks) != 1 || c2.Data.Tasks[0].TaskToken == "" {
		t.Fatalf("expected reclaimed task with mtt2, got %s", raw2)
	}
	mtt2 := c2.Data.Tasks[0].TaskToken

	// Stale worker using mtt1 calling /start MUST get 409 Conflict (TASK_STALE_CLAIM)!
	code, staleBody := doHTTP(http.MethodPost, "/api/v1/daemon/tasks/task-f-1/start", `{"sessionId":"s1"}`, mtt1)
	if code != http.StatusConflict || !strings.Contains(string(staleBody), "TASK_STALE_CLAIM") {
		t.Fatalf("stale /start expected 409 TASK_STALE_CLAIM, got %d body=%s", code, staleBody)
	}
	// Stale worker using mtt1 calling /prepare-lease MUST also get 409 Conflict (TASK_STALE_CLAIM)!
	code, staleLease := doHTTP(http.MethodPost, "/api/v1/daemon/tasks/task-f-1/prepare-lease", "", mtt1)
	if code != http.StatusConflict || !strings.Contains(string(staleLease), "TASK_STALE_CLAIM") {
		t.Fatalf("stale /prepare-lease expected 409 TASK_STALE_CLAIM, got %d body=%s", code, staleLease)
	}

	// Valid worker using mtt2 starts cleanly -> 200 OK.
	code, okStart := doHTTP(http.MethodPost, "/api/v1/daemon/tasks/task-f-1/start", `{"sessionId":"s2"}`, mtt2)
	if code != http.StatusOK {
		t.Fatalf("valid /start status=%d body=%s", code, okStart)
	}

	// Cancel the running task -> status becomes cancelling.
	dh.CancelGroupAgentTaskByActor("grp-f-1", "ag-1", "user-self")

	// /start while cancelling MUST return 409 TASK_CANCELLED!
	code, cancelStart := doHTTP(http.MethodPost, "/api/v1/daemon/tasks/task-f-1/start", `{"sessionId":"s2"}`, mtt2)
	if code != http.StatusConflict || !strings.Contains(string(cancelStart), "TASK_CANCELLED") {
		t.Fatalf("cancelling /start expected 409 TASK_CANCELLED, got %d body=%s", code, cancelStart)
	}
	// /prepare-lease while cancelling MUST return 409 TASK_CANCELLED!
	code, cancelLease := doHTTP(http.MethodPost, "/api/v1/daemon/tasks/task-f-1/prepare-lease", "", mtt2)
	if code != http.StatusConflict || !strings.Contains(string(cancelLease), "TASK_CANCELLED") {
		t.Fatalf("cancelling /prepare-lease expected 409 TASK_CANCELLED, got %d body=%s", code, cancelLease)
	}
	// GET /status reports cancelling, terminal=false.
	code, stCancel := doHTTP(http.MethodGet, "/api/v1/daemon/tasks/task-f-1/status", "", mtt2)
	if code != http.StatusOK || !strings.Contains(string(stCancel), `"status":"cancelling"`) || !strings.Contains(string(stCancel), `"terminal":false`) {
		t.Fatalf("cancelling status endpoint = (%d, %s)", code, stCancel)
	}

	// Reconnect daemon WS -> server MUST replay daemon:task_cancel for task-f-1!
	wsURL := "http://" + addr + "/api/v1/daemon/ws?daemonId=pc-f&runtimeIds=pc-f:claude"
	conn, wsStatus := dialDaemonWS(t, wsURL, userTok)
	if wsStatus != http.StatusSwitchingProtocols || conn == nil {
		t.Fatalf("dial daemon ws failed: status=%d", wsStatus)
	}
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	_, msgBytes, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("expected replayed daemon:task_cancel on WS reconnect, err=%v", err)
	}
	var wsMsg daemonws.WSMessage
	if err := json.Unmarshal(msgBytes, &wsMsg); err != nil {
		t.Fatalf("unmarshal ws frame: %v", err)
	}
	if wsMsg.Type != daemonws.EventDaemonTaskCancel || !strings.Contains(string(wsMsg.Payload), `"task-f-1"`) {
		t.Fatalf("expected daemon:task_cancel for task-f-1, got type=%q payload=%s", wsMsg.Type, wsMsg.Payload)
	}
}

// 4. Mid-flight supplement terminal-race falls through to enqueue a new task
func TestAuditFix_SupplementTerminalRaceFallsThroughToNewTask(t *testing.T) {
	secret := []byte("sup-race-secret")
	store := imdao.NewMemoryStore()
	cli := &localIMClient{srv: imsvc.New(logic.New(store))}
	sseHub := sse.NewEventHub()
	defer sseHub.Close()
	responder := sse.NewAgentResponder(cli, sseHub)
	defer responder.Shutdown()

	handler := imhandler.New(cli, sseHub, responder, secret)
	taskStore := imdao.NewMemoryDaemonTaskStore()
	handler.SetDaemonTaskStore(taskStore)
	rtStore := imdao.NewMemoryDaemonRuntimeStore()
	handler.SetDaemonRuntimeStore(rtStore)

	// Start a live WS so the runtime is online and claims work.
	addr, liveH, _, liveSecret := startLiveGatewayForAuditTest(t, taskStore, nil, rtStore)
	userTok := makeParityTestJWT(t, liveSecret, "user-self")

	// Register daemon agent with task_supplement capability.
	regBody := `{"daemonId":"sup-pc","bootId":"boot-sup","capabilities":["task_supplement"],"agents":[{"platform":"claude","name":"SupClaude"}]}`
	req, _ := http.NewRequest(http.MethodPost, "http://"+addr+"/api/v1/daemon/register", strings.NewReader(regBody))
	req.Header.Set("Authorization", "Bearer "+userTok)
	req.Header.Set("Content-Type", "application/json")
	regResp, err := http.DefaultClient.Do(req)
	if err != nil || regResp.StatusCode != http.StatusOK {
		t.Fatalf("register failed: err=%v resp=%+v", err, regResp)
	}
	var regData struct {
		Data struct {
			Runtimes []struct {
				RuntimeID string `json:"runtimeId"`
				AgentID   string `json:"agentId"`
			} `json:"runtimes"`
		} `json:"data"`
	}
	_ = json.NewDecoder(regResp.Body).Decode(&regData)
	_ = regResp.Body.Close()
	agentID := regData.Data.Runtimes[0].AgentID
	rtID := regData.Data.Runtimes[0].RuntimeID

	wsConn, wsStatus := dialDaemonWS(t, "http://"+addr+"/api/v1/daemon/ws?daemonId=sup-pc&runtimeIds="+rtID, userTok)
	if wsStatus != http.StatusSwitchingProtocols || wsConn == nil {
		t.Fatalf("dial ws status=%d", wsStatus)
	}

	// Create a group containing SupClaude.
	grpBody := `{"name":"Sup Race Group","agentIds":["` + agentID + `"]}`
	grpReq, _ := http.NewRequest(http.MethodPost, "http://"+addr+"/api/v1/groups", strings.NewReader(grpBody))
	grpReq.Header.Set("Authorization", "Bearer "+userTok)
	grpReq.Header.Set("Content-Type", "application/json")
	grpResp, err := http.DefaultClient.Do(grpReq)
	if err != nil || grpResp.StatusCode != http.StatusOK {
		t.Fatalf("create group failed: %v", err)
	}
	var grpData struct {
		Data dto.ChatGroup `json:"data"`
	}
	_ = json.NewDecoder(grpResp.Body).Decode(&grpData)
	_ = grpResp.Body.Close()
	groupID := grpData.Data.ID

	// Simulate an in-memory running task that JUST finished in DB (terminal race!):
	// Hub still has task-raced in h.running, but Postgres/taskStore already transitioned it to succeeded.
	ctx := context.Background()
	_ = taskStore.EnqueueTask(ctx, imdao.DaemonTaskRecord{
		TaskID:      "task-raced",
		RuntimeID:   rtID,
		AgentID:     agentID,
		OwnerUserID: "user-self",
		WorkspaceID: grpData.Data.WorkspaceID,
		GroupID:     groupID,
		MessageID:   "msg-old",
		IsOwnerTurn: true,
	})
	_, _, _ = taskStore.ClaimNextQueuedTask(ctx, "user-self", rtID, "boot-sup", "")
	_, _, _ = taskStore.TransitionTaskTerminal(ctx, "task-raced", imdao.DaemonTaskStatusSucceeded)

	liveH.DaemonHub().RehydrateRunningTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-raced",
			RuntimeID:   rtID,
			AgentID:     agentID,
			WorkspaceID: grpData.Data.WorkspaceID,
			GroupID:     groupID,
			MessageID:   "msg-old",
			SessionKey:  groupID + ":" + agentID,
			IsOwnerTurn: true,
		},
		OwnerUserID: "user-self",
		IsOwnerTurn: true,
		Started:     true,
	})

	// Send a user message mentioning @SupClaude -> supplement attempt hits ErrTaskNotSupplementable
	// and MUST fall through to enqueue a BRAND NEW task instead of stranding the message!
	msgBody := `{"text":"@SupClaude 新的问题"}`
	msgReq, _ := http.NewRequest(http.MethodPost, "http://"+addr+"/api/v1/groups/"+groupID+"/messages", strings.NewReader(msgBody))
	msgReq.Header.Set("Authorization", "Bearer "+userTok)
	msgReq.Header.Set("Content-Type", "application/json")
	msgResp, err := http.DefaultClient.Do(msgReq)
	if err != nil || msgResp.StatusCode != http.StatusOK {
		t.Fatalf("send message failed: %v", err)
	}
	_ = msgResp.Body.Close()

	// Wait for the newly enqueued task to appear in taskStore.
	deadline := time.Now().Add(3 * time.Second)
	foundNewTask := false
	for time.Now().Before(deadline) {
		queued, _ := taskStore.ListQueuedTasksByRuntime(ctx, rtID, 10)
		for _, q := range queued {
			if q.TaskID != "task-raced" && q.GroupID == groupID {
				foundNewTask = true
				break
			}
		}
		if foundNewTask {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !foundNewTask {
		t.Fatal("supplement terminal race stranded user message instead of enqueueing a new task")
	}
	_ = handler
}

// 5. TaskEvent.Seq ordering/dedup + \x00 NUL strip + 409 on terminal events
func TestAuditFix_TaskEventSeqDedupAndNULStrip(t *testing.T) {
	secret := []byte("seq-nul-secret")
	store := imdao.NewMemoryStore()
	cli := &localIMClient{srv: imsvc.New(logic.New(store))}
	sseHub := sse.NewEventHub()
	defer sseHub.Close()
	h := server.Default()
	handler := imhandler.New(cli, sseHub, nil, secret)
	taskStore := imdao.NewMemoryDaemonTaskStore()
	handler.SetDaemonTaskStore(taskStore)
	router.Register(h, handler, secret)

	ctx := context.Background()
	userTok := makeParityTestJWT(t, secret, "user-self")
	dh := handler.DaemonHub()
	dh.BindAgentRuntime("ag-seq", "user-self", "pc-seq:claude", "claude")

	// Create a real group + streaming message shell so CompleteDaemonTask persists it cleanly.
	grp, err := store.CreateGroup(ctx, imdao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "Seq Group",
		AgentIDs:    []string{"agent-claude"},
	})
	if err != nil {
		t.Fatalf("CreateGroup: %v", err)
	}
	shell, err := store.CreateStreamingMessage(ctx, "ws-default", grp.ID, "agent-claude", "user-self", nil)
	if err != nil {
		t.Fatalf("CreateStreamingMessage: %v", err)
	}

	dh.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-seq-1",
			RuntimeID:   "pc-seq:claude",
			AgentID:     "agent-claude",
			WorkspaceID: "ws-default",
			GroupID:     grp.ID,
			MessageID:   shell.ID,
		},
		OwnerUserID: "user-self",
		ActorID:     "user-self",
	})
	claimed, ok := dh.ClaimNextTask("user-self", "pc-seq:claude")
	if !ok {
		t.Fatal("failed to claim task-seq-1")
	}

	// Push out-of-order batch [seq=2, seq=1] containing \x00 NUL bytes in text and tool output.
	batch1 := `{"events":[{"seq":2,"type":"text","content":"world\u0000!"},{"seq":1,"type":"text","content":"hello\u0000 "},{"seq":3,"type":"tool_use","callId":"c1","tool":"bash\u0000","input":{"cmd":"echo\u0000 hi"}},{"seq":4,"type":"tool_result","callId":"c1","output":"ok\u0000done"}]}`
	w1 := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tasks/task-seq-1/events",
		&ut.Body{Body: strings.NewReader(batch1), Len: len(batch1)},
		ut.Header{Key: "Authorization", Value: "Bearer " + claimed.TaskToken},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if w1.Code != http.StatusOK {
		t.Fatalf("events batch 1 status=%d body=%s", w1.Code, w1.Body.String())
	}

	// Replay seq 1..4 (duplicates) plus new seq 5 -> ONLY seq 5 should be appended!
	batch2 := `{"events":[{"seq":1,"type":"text","content":"hello "},{"seq":2,"type":"text","content":"world!"},{"seq":5,"type":"text","content":" end\u0000"}]}`
	w2 := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tasks/task-seq-1/events",
		&ut.Body{Body: strings.NewReader(batch2), Len: len(batch2)},
		ut.Header{Key: "Authorization", Value: "Bearer " + claimed.TaskToken},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if w2.Code != http.StatusOK || !strings.Contains(w2.Body.String(), `"accepted":1`) {
		t.Fatalf("events batch 2 expected accepted=1, got %d body=%s", w2.Code, w2.Body.String())
	}

	rec, exists, _ := taskStore.GetTask(ctx, "task-seq-1")
	if !exists {
		t.Fatal("task-seq-1 not found in store")
	}
	if rec.TextBuf != "hello world! end" {
		t.Fatalf("TextBuf = %q, want %q", rec.TextBuf, "hello world! end")
	}
	if strings.ContainsRune(rec.TextBuf, '\x00') || strings.ContainsRune(rec.PartsJSON, '\x00') {
		t.Fatalf("NUL byte leaked into persisted task state: text=%q parts=%q", rec.TextBuf, rec.PartsJSON)
	}
	if rec.LastEventSeq != 5 {
		t.Fatalf("LastEventSeq = %d, want 5", rec.LastEventSeq)
	}

	// Complete task -> subsequent PushDaemonTaskEvents MUST return 409 Conflict!
	wComp := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tasks/task-seq-1/complete",
		&ut.Body{Body: strings.NewReader(`{}`), Len: 2},
		ut.Header{Key: "Authorization", Value: "Bearer " + claimed.TaskToken},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if wComp.Code != http.StatusOK {
		t.Fatalf("complete status=%d body=%s", wComp.Code, wComp.Body.String())
	}
	batch3 := `{"events":[{"seq":6,"type":"text","content":"late"}]}`
	wLate := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tasks/task-seq-1/events",
		&ut.Body{Body: strings.NewReader(batch3), Len: len(batch3)},
		ut.Header{Key: "Authorization", Value: "Bearer " + claimed.TaskToken},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if wLate.Code != http.StatusConflict {
		t.Fatalf("push events to terminal task expected 409, got %d body=%s", wLate.Code, wLate.Body.String())
	}
	_ = userTok
}

// 6. DeregisterDaemon immediately closes local WS and reports runtime offline
func TestAuditFix_DeregisterDaemonImmediatelyOffline(t *testing.T) {
	rtStore := imdao.NewMemoryDaemonRuntimeStore()
	addr, handler, _, secret := startLiveGatewayForAuditTest(t, nil, nil, rtStore)
	tok := makeParityTestJWT(t, secret, "user-self")

	// Register and open WS.
	regBody := `{"daemonId":"dereg-pc","bootId":"b1","agents":[{"platform":"claude","name":"DeregClaude"}]}`
	regReq, _ := http.NewRequest(http.MethodPost, "http://"+addr+"/api/v1/daemon/register", strings.NewReader(regBody))
	regReq.Header.Set("Authorization", "Bearer "+tok)
	regReq.Header.Set("Content-Type", "application/json")
	regResp, err := http.DefaultClient.Do(regReq)
	if err != nil || regResp.StatusCode != http.StatusOK {
		t.Fatalf("register failed: %v", err)
	}
	_ = regResp.Body.Close()

	wsConn, wsStatus := dialDaemonWS(t, "http://"+addr+"/api/v1/daemon/ws?daemonId=dereg-pc&runtimeIds=dereg-pc:claude", tok)
	if wsStatus != http.StatusSwitchingProtocols || wsConn == nil {
		t.Fatalf("dial ws status=%d", wsStatus)
	}

	// Wait until runtime reports online.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if handler.DaemonHub().RuntimeConnectionCount("dereg-pc:claude") > 0 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if handler.DaemonHub().RuntimeConnectionCount("dereg-pc:claude") == 0 {
		t.Fatal("expected runtime online before deregister")
	}

	// Call POST /api/v1/daemon/deregister -> runtime MUST immediately report offline!
	deregBody := `{"daemonId":"dereg-pc","runtimeIds":["dereg-pc:claude"]}`
	dReq, _ := http.NewRequest(http.MethodPost, "http://"+addr+"/api/v1/daemon/deregister", strings.NewReader(deregBody))
	dReq.Header.Set("Authorization", "Bearer "+tok)
	dReq.Header.Set("Content-Type", "application/json")
	dResp, err := http.DefaultClient.Do(dReq)
	if err != nil || dResp.StatusCode != http.StatusOK {
		t.Fatalf("deregister failed: %v", err)
	}
	_ = dResp.Body.Close()

	if cnt := handler.DaemonHub().RuntimeConnectionCount("dereg-pc:claude"); cnt != 0 {
		t.Fatalf("expected 0 local connections right after deregister, got %d", cnt)
	}
	if list := handler.DaemonHub().ListOnlineRuntimesForUser("user-self"); len(list) != 0 {
		t.Fatalf("expected empty online runtimes right after deregister, got %+v", list)
	}
}

// 7. Local disk upload missing or corrupt .meta.json MUST fail closed (404 / 500)
func TestAuditFix_LocalUploadMissingOrCorruptMetaFailClosed(t *testing.T) {
	secret := []byte("upload-failclosed-secret")
	store := imdao.NewMemoryStore()
	cli := &localIMClient{srv: imsvc.New(logic.New(store))}
	sseHub := sse.NewEventHub()
	defer sseHub.Close()

	h := server.Default()
	handler := imhandler.New(cli, sseHub, nil, secret)
	tmpDir := t.TempDir()
	handler.SetUploadsDir(tmpDir)
	router.Register(h, handler, secret)

	tok := makeParityTestJWT(t, secret, "user-self")

	// Case A: upload file exists on disk, .meta.json is MISSING -> MUST return 404 (not 200!).
	dirMissing := filepath.Join(tmpDir, "upl-missingmeta1")
	if err := os.MkdirAll(dirMissing, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dirMissing, "secret.txt"), []byte("private data"), 0o644); err != nil {
		t.Fatalf("write file: %v", err)
	}
	wMissing := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/uploads/upl-missingmeta1/secret.txt", nil,
		ut.Header{Key: "Authorization", Value: "Bearer " + tok},
	)
	if wMissing.Code != http.StatusNotFound {
		t.Fatalf("missing .meta.json expected 404 fail-closed, got %d body=%s", wMissing.Code, wMissing.Body.String())
	}

	// Case B: .meta.json is CORRUPT JSON -> MUST return 500 (not 200!).
	dirCorrupt := filepath.Join(tmpDir, "upl-corruptmeta1")
	if err := os.MkdirAll(dirCorrupt, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dirCorrupt, "secret.txt"), []byte("private data"), 0o644); err != nil {
		t.Fatalf("write file: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dirCorrupt, ".meta.json"), []byte("{not-json"), 0o644); err != nil {
		t.Fatalf("write corrupt meta: %v", err)
	}
	wCorrupt := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/uploads/upl-corruptmeta1/secret.txt", nil,
		ut.Header{Key: "Authorization", Value: "Bearer " + tok},
	)
	if wCorrupt.Code != http.StatusInternalServerError {
		t.Fatalf("corrupt .meta.json expected 500 fail-closed, got %d body=%s", wCorrupt.Code, wCorrupt.Body.String())
	}
}

// 8. Revoking mdt_ or pat_ immediately terminates active Daemon WS connections
func TestAuditFix_RevokedDaemonTokenAndPATCloseActiveWS(t *testing.T) {
	tokenStore := imdao.NewMemoryDaemonTokenStore()
	addr, handler, _, secret := startLiveGatewayForAuditTest(t, nil, tokenStore, nil)
	userTok := makeParityTestJWT(t, secret, "user-self")

	// 8a. Create mdt_ token and connect WS with it.
	createDTReq, _ := http.NewRequest(http.MethodPost, "http://"+addr+"/api/v1/daemon/tokens", strings.NewReader(`{"daemonId":"rev-pc","name":"rev-mdt"}`))
	createDTReq.Header.Set("Authorization", "Bearer "+userTok)
	createDTReq.Header.Set("Content-Type", "application/json")
	createDTResp, err := http.DefaultClient.Do(createDTReq)
	if err != nil || createDTResp.StatusCode != http.StatusOK {
		t.Fatalf("create daemon token failed: %v", err)
	}
	var dtData struct {
		Data struct {
			PlainToken string `json:"plainToken"`
			Token      struct {
				ID string `json:"id"`
			} `json:"token"`
		} `json:"data"`
	}
	_ = json.NewDecoder(createDTResp.Body).Decode(&dtData)
	_ = createDTResp.Body.Close()

	wsMDT, mdtStatus := dialDaemonWS(t, "http://"+addr+"/api/v1/daemon/ws?daemonId=rev-pc&runtimeIds=rev-pc:claude", dtData.Data.PlainToken)
	if mdtStatus != http.StatusSwitchingProtocols || wsMDT == nil {
		t.Fatalf("dial ws with mdt_ status=%d", mdtStatus)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && handler.DaemonHub().RuntimeConnectionCount("rev-pc:claude") == 0 {
		time.Sleep(15 * time.Millisecond)
	}
	if handler.DaemonHub().RuntimeConnectionCount("rev-pc:claude") == 0 {
		t.Fatal("mdt_ WS did not register")
	}

	// Revoke mdt_ -> active WS MUST be closed immediately!
	revReq, _ := http.NewRequest(http.MethodDelete, "http://"+addr+"/api/v1/daemon/tokens/"+dtData.Data.Token.ID, nil)
	revReq.Header.Set("Authorization", "Bearer "+userTok)
	revResp, err := http.DefaultClient.Do(revReq)
	if err != nil || revResp.StatusCode != http.StatusOK {
		t.Fatalf("revoke daemon token failed: %v", err)
	}
	_ = revResp.Body.Close()

	_ = wsMDT.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, readErr := wsMDT.ReadMessage(); readErr == nil {
		t.Fatal("expected mdt_ WS to close immediately upon revocation")
	}
	if cnt := handler.DaemonHub().RuntimeConnectionCount("rev-pc:claude"); cnt != 0 {
		t.Fatalf("expected 0 connections after mdt_ revoke, got %d", cnt)
	}

	// 8b. Create PAT and connect WS with it, then revoke PAT -> active WS MUST close immediately!
	patReq, _ := http.NewRequest(http.MethodPost, "http://"+addr+"/api/v1/auth/tokens", strings.NewReader(`{"name":"rev-pat"}`))
	patReq.Header.Set("Authorization", "Bearer "+userTok)
	patReq.Header.Set("Content-Type", "application/json")
	patResp, err := http.DefaultClient.Do(patReq)
	if err != nil || patResp.StatusCode != http.StatusOK {
		t.Fatalf("create PAT failed: %v", err)
	}
	var patData struct {
		Data struct {
			PlainToken string `json:"plainToken"`
			Token      struct {
				ID string `json:"id"`
			} `json:"token"`
		} `json:"data"`
	}
	_ = json.NewDecoder(patResp.Body).Decode(&patData)
	_ = patResp.Body.Close()

	wsPAT, patStatus := dialDaemonWS(t, "http://"+addr+"/api/v1/daemon/ws?daemonId=pat-pc&runtimeIds=pat-pc:claude", patData.Data.PlainToken)
	if patStatus != http.StatusSwitchingProtocols || wsPAT == nil {
		t.Fatalf("dial ws with pat_ status=%d", patStatus)
	}

	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && handler.DaemonHub().RuntimeConnectionCount("pat-pc:claude") == 0 {
		time.Sleep(15 * time.Millisecond)
	}
	if handler.DaemonHub().RuntimeConnectionCount("pat-pc:claude") == 0 {
		t.Fatal("pat_ WS did not register")
	}

	revPATReq, _ := http.NewRequest(http.MethodDelete, "http://"+addr+"/api/v1/auth/tokens/"+patData.Data.Token.ID, nil)
	revPATReq.Header.Set("Authorization", "Bearer "+userTok)
	revPATResp, err := http.DefaultClient.Do(revPATReq)
	if err != nil || revPATResp.StatusCode != http.StatusOK {
		t.Fatalf("revoke PAT failed: %v", err)
	}
	_ = revPATResp.Body.Close()

	_ = wsPAT.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, readErr := wsPAT.ReadMessage(); readErr == nil {
		t.Fatal("expected pat_ WS to close immediately upon PAT revocation")
	}
}

// 9. Duplicate SendMessage opKey does NOT re-broadcast message.created or re-trigger agent task
func TestAuditFix_SendMessageDuplicateOpKeySuppressesBroadcastAndTrigger(t *testing.T) {
	secret := []byte("opkey-dedup-secret")
	store := imdao.NewMemoryStore()
	cli := &localIMClient{srv: imsvc.New(logic.New(store))}
	sseHub := sse.NewEventHub()
	defer sseHub.Close()
	responder := sse.NewAgentResponder(cli, sseHub)
	defer responder.Shutdown()

	h := server.Default()
	handler := imhandler.New(cli, sseHub, responder, secret)
	router.Register(h, handler, secret)

	ctx := context.Background()
	grp, err := store.CreateGroup(ctx, imdao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "OpKey Dedup Group",
	})
	if err != nil {
		t.Fatalf("CreateGroup: %v", err)
	}
	userTok := makeParityTestJWT(t, secret, "user-self")

	sseCh, unsub := sseHub.SubscribeMany([]string{"ws-default", "user:user-self"})
	defer unsub()

	body := `{"text":"幂等测试消息","opKey":"client-op-42"}`
	w1 := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/groups/"+grp.ID+"/messages",
		&ut.Body{Body: strings.NewReader(body), Len: len(body)},
		ut.Header{Key: "Authorization", Value: "Bearer " + userTok},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if w1.Code != http.StatusOK {
		t.Fatalf("send 1 status=%d body=%s", w1.Code, w1.Body.String())
	}

	// Expect exactly 1 message.created event from send 1.
	gotCreated := 0
	select {
	case ev := <-sseCh:
		if ev.Type == "message.created" {
			gotCreated++
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for first message.created")
	}

	// Retry exact same opKey -> HTTP 200 with same message, ZERO additional message.created SSE!
	w2 := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/groups/"+grp.ID+"/messages",
		&ut.Body{Body: strings.NewReader(body), Len: len(body)},
		ut.Header{Key: "Authorization", Value: "Bearer " + userTok},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if w2.Code != http.StatusOK {
		t.Fatalf("send 2 status=%d body=%s", w2.Code, w2.Body.String())
	}
	select {
	case ev := <-sseCh:
		if ev.Type == "message.created" {
			t.Fatalf("duplicate opKey re-broadcast message.created: %s", ev.Data)
		}
	case <-time.After(80 * time.Millisecond):
	}
	if gotCreated != 1 {
		t.Fatalf("expected 1 message.created, got %d", gotCreated)
	}
}

type failingHydrationClient struct {
	*localIMClient
	mu             sync.Mutex
	failGetAgentEn bool
}

func (c *failingHydrationClient) GetAgentEnv(ctx context.Context, req *im.GetAgentEnvRequest, opts ...callopt.Option) (*im.AgentEnvResponse, error) {
	c.mu.Lock()
	shouldFail := c.failGetAgentEn
	c.mu.Unlock()
	if shouldFail {
		return nil, errors.New("imservice transient timeout")
	}
	return c.localIMClient.GetAgentEnv(ctx, req, opts...)
}

// 10. Owner-turn hydration failure requeues task instead of executing without secrets,
// and EvictRunningTasksForOldBoot skips PendingTerminalTaskIDs.
func TestAuditFix_OwnerHydrationFailureRequeuesAndPendingTerminalPreserved(t *testing.T) {
	secret := []byte("hydrate-requeue-secret")
	store := imdao.NewMemoryStore()
	baseCli := &localIMClient{srv: imsvc.New(logic.New(store))}
	failCli := &failingHydrationClient{localIMClient: baseCli, failGetAgentEn: true}

	sseHub := sse.NewEventHub()
	defer sseHub.Close()
	handler := imhandler.New(failCli, sseHub, nil, secret)
	taskStore := imdao.NewMemoryDaemonTaskStore()
	handler.SetDaemonTaskStore(taskStore)

	dh := handler.DaemonHub()
	dh.BindAgentRuntime("agent-claude", "user-self", "hyd-pc:claude", "claude")
	dh.SetRuntimeBootID("hyd-pc:claude", "boot-1")

	// Enqueue an owner turn.
	dh.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-hyd-1",
			RuntimeID:   "hyd-pc:claude",
			AgentID:     "agent-claude",
			WorkspaceID: "ws-default",
			GroupID:     "grp-hyd",
			MessageID:   "msg-hyd",
			IsOwnerTurn: true,
		},
		OwnerUserID: "user-self",
		IsOwnerTurn: true,
	})

	// While GetAgentEnv fails, claim MUST fail and requeue task back to queued (NOT run without secrets!).
	if claimed, ok := dh.ClaimNextTask("user-self", "hyd-pc:claude"); ok || claimed != nil {
		t.Fatalf("expected claim to fail when owner env hydration fails, got %+v", claimed)
	}
	rec, ok, _ := taskStore.GetTask(context.Background(), "task-hyd-1")
	if !ok || rec.Status != imdao.DaemonTaskStatusQueued {
		t.Fatalf("expected task requeued to queued after hydration failure, got status=%q", rec.Status)
	}

	// Once GetAgentEnv recovers, claim succeeds!
	failCli.mu.Lock()
	failCli.failGetAgentEn = false
	failCli.mu.Unlock()
	if claimed, ok := dh.ClaimNextTask("user-self", "hyd-pc:claude"); !ok || claimed == nil || claimed.TaskID != "task-hyd-1" {
		t.Fatalf("expected claim to succeed after IMService recovers, got (%+v, %v)", claimed, ok)
	}

	// EvictRunningTasksForOldBoot with task-hyd-1 in skipTaskIDs MUST NOT evict it!
	evicted := dh.EvictRunningTasksForOldBoot([]string{"hyd-pc:claude"}, "boot-2", "task-hyd-1")
	if len(evicted) != 0 {
		t.Fatalf("expected pending terminal task skipped from eviction, got %d evicted", len(evicted))
	}
	if _, stillRunning := dh.GetRunningTask("task-hyd-1"); !stillRunning {
		t.Fatal("pending terminal task was unexpectedly removed from h.running")
	}
}
