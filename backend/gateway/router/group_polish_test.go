package router_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/scheduler"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/pkg/boot"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	imsvc "chatbot/backend/services/im/service"
)

func startGatewayForGroupPolishTest(t *testing.T) (
	addr string,
	sseHub *sse.EventHub,
	daemonHub *daemonws.Hub,
	schedStore *scheduler.MemoryStore,
	workdirStore *dao.MemoryIssueWorkdirStore,
) {
	t.Helper()
	secret := []byte("group-polish-test-secret")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen failed: %v", err)
	}
	addr = ln.Addr().String()
	h, err := boot.NewHertz(boot.HertzOptions{
		Listener: ln,
		Addr:     addr,
	})
	if err != nil {
		t.Fatalf("boot.NewHertz failed: %v", err)
	}
	sseHub = sse.NewEventHub()
	daemonHub = daemonws.NewHub()
	cli := &localIMClient{srv: imsvc.New(logic.New(dao.NewMemoryStore()))}
	responder := sse.NewAgentResponder(cli, sseHub)
	responder.SetDaemonHub(daemonHub)
	schedStore = scheduler.NewMemoryStore()
	schedEngine := scheduler.NewEngine(schedStore, cli, sseHub, daemonHub, responder)
	workdirStore = dao.NewMemoryIssueWorkdirStore()

	handler := imhandler.New(cli, sseHub, responder, secret)
	handler.SetDaemonHub(daemonHub)
	handler.SetScheduler(schedEngine)
	handler.SetIssueWorkdirStore(workdirStore)
	router.Register(h, handler, secret)

	go func() {
		_ = h.Run()
	}()
	t.Cleanup(func() {
		daemonHub.Close()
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
			return addr, sseHub, daemonHub, schedStore, workdirStore
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("gateway group polish test server did not become ready at %s", addr)
	return addr, sseHub, daemonHub, schedStore, workdirStore
}

func TestGroupPolishPerUserPrefsRecallPreviewAndDissolveCleanup(t *testing.T) {
	addr, sseHub, daemonHub, schedStore, workdirStore := startGatewayForGroupPolishTest(t)
	base := "http://" + addr
	httpClient := &http.Client{Timeout: 5 * time.Second}

	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}
	doReq := func(method, path, body, token, wsID string) (int, apiEnv) {
		t.Helper()
		var bodyReader io.Reader
		if body != "" {
			bodyReader = bytes.NewBufferString(body)
		}
		req, err := http.NewRequest(method, base+path, bodyReader)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if wsID != "" {
			req.Header.Set("X-Workspace-ID", wsID)
		}
		resp, err := httpClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s failed: %v", method, path, err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var out apiEnv
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatalf("%s %s non-json response (%d): %s", method, path, resp.StatusCode, raw)
		}
		return resp.StatusCode, out
	}

	// Login as user-self and user-zhou, mint PAT and connect online daemon for agent-claude.
	code, envSelf := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("login self failed: %d %+v", code, envSelf)
	}
	var selfLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envSelf.Data, &selfLogin)

	code, envZhou := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"zhouyun","password":"password123"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("login zhou failed: %d %+v", code, envZhou)
	}
	var zhouLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envZhou.Data, &zhouLogin)

	code, patEnv := doReq(http.MethodPost, "/api/v1/auth/tokens", `{"name":"polish-daemon","expiresInDays":7}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("create PAT failed: %d %+v", code, patEnv)
	}
	var patResp struct {
		PlainToken string `json:"plainToken"`
	}
	_ = json.Unmarshal(patEnv.Data, &patResp)

	regBody := `{"daemonId":"macbook-polish","hostname":"polish-mbp","version":"0.1.0","agents":[{"platform":"claude","name":"Claude Local","cliPath":"/usr/local/bin/claude"}]}`
	if code, regEnv := doReq(http.MethodPost, "/api/v1/daemon/register", regBody, patResp.PlainToken, ""); code != http.StatusOK {
		t.Fatalf("daemon register failed: %d %+v", code, regEnv)
	}
	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=macbook-polish&runtimeIds=macbook-polish:claude&token="+patResp.PlainToken, "")
	if wsStatus != http.StatusSwitchingProtocols {
		t.Fatalf("daemon ws upgrade failed: %d", wsStatus)
	}
	defer wsConn.Close()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Create a shared group owned by user-self with user-zhou and agent-claude.
	code, grpEnv := doReq(http.MethodPost, "/api/v1/groups", `{"name":"Batch3联调群","topic":"初始主题","memberIds":["user-zhou"],"agentIds":["agent-claude"]}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("CreateGroup failed: %d %+v", code, grpEnv)
	}
	var createdGroup struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(grpEnv.Data, &createdGroup)
	groupID := createdGroup.ID

	// Subscribe SSE for both user-self and user-zhou.
	selfSSE, unsubSelf := sseHub.SubscribeMany([]string{"ws-default", "user:user-self"})
	defer unsubSelf()
	zhouSSE, unsubZhou := sseHub.SubscribeMany([]string{"ws-default", "user:user-zhou"})
	defer unsubZhou()

	// =========================================================================
	// 1. Per-user Pinned/Muted via HTTP + no cross-member SSE leakage
	// =========================================================================
	code, pinEnv := doReq(http.MethodPatch, "/api/v1/groups/"+groupID, `{"pinned":true,"muted":true}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("UpdateGroup(pin+mute) failed: %d %+v", code, pinEnv)
	}
	var grpAfterPin struct {
		Pinned bool `json:"pinned"`
		Muted  bool `json:"muted"`
	}
	_ = json.Unmarshal(pinEnv.Data, &grpAfterPin)
	if !grpAfterPin.Pinned || !grpAfterPin.Muted {
		t.Fatalf("UpdateGroup response = %+v, want pinned=true muted=true", grpAfterPin)
	}

	// User B must NOT receive group.updated for User A's personal pin/mute.
	select {
	case ev := <-zhouSSE:
		t.Fatalf("user-zhou unexpectedly received SSE %q on user-self pin/mute: %s", ev.Type, string(ev.Data))
	case <-time.After(150 * time.Millisecond):
	}
	// Drain user-self's private tab sync event if delivered.
	select {
	case ev := <-selfSSE:
		if ev.Type != "group.updated" {
			t.Fatalf("unexpected self SSE event type %q", ev.Type)
		}
	case <-time.After(500 * time.Millisecond):
	}

	// GET group as User A vs User B.
	code, getA := doReq(http.MethodGet, "/api/v1/groups/"+groupID, "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("GetGroup(user-self) failed: %d", code)
	}
	var viewA struct {
		Pinned bool `json:"pinned"`
		Muted  bool `json:"muted"`
	}
	_ = json.Unmarshal(getA.Data, &viewA)
	if !viewA.Pinned || !viewA.Muted {
		t.Fatalf("GetGroup(user-self) = %+v, want pinned=true muted=true", viewA)
	}

	code, getB := doReq(http.MethodGet, "/api/v1/groups/"+groupID, "", zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("GetGroup(user-zhou) failed: %d", code)
	}
	var viewB struct {
		Pinned bool `json:"pinned"`
		Muted  bool `json:"muted"`
	}
	_ = json.Unmarshal(getB.Data, &viewB)
	if viewB.Pinned || viewB.Muted {
		t.Fatalf("GetGroup(user-zhou) leaked prefs = %+v, want pinned=false muted=false", viewB)
	}

	// Shared field update while User A has pinned=true must sanitize pinned/muted in broadcast to User B.
	code, topicEnv := doReq(http.MethodPatch, "/api/v1/groups/"+groupID, `{"topic":"新主题"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("UpdateGroup(topic) failed: %d %+v", code, topicEnv)
	}
	select {
	case ev := <-zhouSSE:
		if ev.Type != "group.updated" {
			t.Fatalf("expected group.updated for topic change, got %q", ev.Type)
		}
		var payload struct {
			Group struct {
				Topic  string `json:"topic"`
				Pinned bool   `json:"pinned"`
				Muted  bool   `json:"muted"`
			} `json:"group"`
		}
		_ = json.Unmarshal(ev.Data, &payload)
		if payload.Group.Topic != "新主题" || payload.Group.Pinned || payload.Group.Muted {
			t.Fatalf("sanitized broadcast group mismatch: %+v", payload.Group)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for group.updated on topic change")
	}
	// Drain selfSSE
	select {
	case <-selfSSE:
	case <-time.After(200 * time.Millisecond):
	}

	// =========================================================================
	// 2. RecallMessage updates LastMessagePreview and broadcasts group.updated
	// =========================================================================
	code, msgEnv := doReq(http.MethodPost, "/api/v1/groups/"+groupID+"/messages", `{"text":"绝密口令12345","opKey":"recall-http-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("SendMessage failed: %d %+v", code, msgEnv)
	}
	var sentMsg struct {
		Seq int64 `json:"seq"`
	}
	_ = json.Unmarshal(msgEnv.Data, &sentMsg)
	// Drain message.created event for zhouSSE.
	select {
	case <-zhouSSE:
	case <-time.After(time.Second):
	}

	code, recallEnv := doReq(http.MethodPost, "/api/v1/groups/"+groupID+"/messages/1/recall", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("RecallMessage failed: %d %+v", code, recallEnv)
	}
	var sawRecalled, sawGroupUpdated bool
	waitRecall := time.After(time.Second)
	for !(sawRecalled && sawGroupUpdated) {
		select {
		case ev := <-zhouSSE:
			switch ev.Type {
			case "message.recalled":
				sawRecalled = true
			case "group.updated":
				var payload struct {
					Group struct {
						ID                 string `json:"id"`
						LastMessagePreview string `json:"lastMessagePreview"`
						Pinned             bool   `json:"pinned"`
						Muted              bool   `json:"muted"`
					} `json:"group"`
				}
				_ = json.Unmarshal(ev.Data, &payload)
				if payload.Group.ID == groupID {
					if payload.Group.LastMessagePreview != "林深 撤回了一条消息" {
						t.Fatalf("group.updated after recall preview = %q, want %q", payload.Group.LastMessagePreview, "林深 撤回了一条消息")
					}
					if strings.Contains(payload.Group.LastMessagePreview, "绝密口令12345") {
						t.Fatalf("recalled text leaked in SSE group.updated: %q", payload.Group.LastMessagePreview)
					}
					if payload.Group.Pinned || payload.Group.Muted {
						t.Fatalf("group.updated after recall leaked pinned/muted: %+v", payload.Group)
					}
					sawGroupUpdated = true
				}
			}
		case <-waitRecall:
			t.Fatalf("missing SSE events after recall: sawRecalled=%v sawGroupUpdated=%v", sawRecalled, sawGroupUpdated)
		}
	}

	// =========================================================================
	// 3. DissolveGroup cancels active task, cleans schedules/workdirs, broadcasts group.dissolved
	// =========================================================================
	// Create a scheduled job + checkin cursor + workdir bound to groupID.
	code, schedEnv := doReq(http.MethodPost, "/api/v1/groups/"+groupID+"/schedules", `{
		"name":"解散清理定时任务",
		"prompt":"巡检一次",
		"agentId":"agent-claude",
		"scheduleType":"interval",
		"intervalMinutes":30,
		"timezone":"Asia/Shanghai"
	}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("CreateScheduledJob failed: %d %+v", code, schedEnv)
	}
	if _, err := schedStore.UpsertCheckinCursor(context.Background(), scheduler.AgentCheckinCursor{
		AgentID:        "agent-claude",
		GroupID:        groupID,
		WorkspaceID:    "ws-default",
		LastCheckedSeq: 1,
		LastCheckinAt:  time.Now().UTC(),
		UpdatedAt:      time.Now().UTC(),
	}); err != nil {
		t.Fatalf("UpsertCheckinCursor failed: %v", err)
	}
	if err := workdirStore.SetIssueWorkdir(context.Background(), "iss-for-dissolve", groupID, "ws-default", "/tmp/dissolve-test-dir", "user-self"); err != nil {
		t.Fatalf("SetIssueWorkdir failed: %v", err)
	}

	// Drain any earlier auto-triggered task from step 2 before starting step 3's explicit @Claude task.
	daemonHub.CancelGroupTask(groupID)
	for {
		if stale, ok := daemonHub.ClaimNextTask("user-self", "macbook-polish:claude"); ok && stale != nil {
			_, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+stale.TaskID+"/complete", `{"output":"drained"}`, selfLogin.Token, "ws-default")
			continue
		}
		break
	}

	// Send a message mentioning @Claude so an active daemon task runs for groupID.
	code, trigEnv := doReq(http.MethodPost, "/api/v1/groups/"+groupID+"/messages", `{"text":"@Claude 启动长任务等待解散取消","opKey":"dissolve-task-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("SendMessage(@Claude) failed: %d %+v", code, trigEnv)
	}

	// Claim the queued daemon task so it is actively running on the daemon runtime.
	var assignedTask *daemonws.DaemonTask
	claimDeadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(claimDeadline) {
		if task, ok := daemonHub.ClaimNextTask("user-self", "macbook-polish:claude"); ok && task != nil && task.GroupID == groupID {
			assignedTask = task
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if assignedTask == nil {
		t.Fatalf("timed out waiting to claim active daemon task for %s", groupID)
	}
	assignedTaskID := assignedTask.TaskID
	if !daemonHub.HasActiveGroupTask(groupID) {
		t.Fatalf("expected active group task for %s before dissolve", groupID)
	}

	// Non-owner user-zhou must get 403 and must NOT cancel the task or delete scheduled jobs!
	code, forbidEnv := doReq(http.MethodDelete, "/api/v1/groups/"+groupID, "", zhouLogin.Token, "ws-default")
	if code != http.StatusForbidden {
		t.Fatalf("non-owner DissolveGroup = %d (%+v), want 403", code, forbidEnv)
	}
	if !daemonHub.HasActiveGroupTask(groupID) {
		t.Fatalf("non-owner forbidden DissolveGroup cancelled active task!")
	}
	if jobs, _ := schedStore.ListByGroup(context.Background(), groupID); len(jobs) != 1 {
		t.Fatalf("non-owner forbidden DissolveGroup deleted scheduled jobs: len=%d", len(jobs))
	}

	// Drain any queued events on zhouSSE before owner dissolves the group.
drainLoop:
	for {
		select {
		case <-zhouSSE:
		default:
			break drainLoop
		}
	}

	// Owner user-self dissolves the group.
	code, dissolveEnv := doReq(http.MethodDelete, "/api/v1/groups/"+groupID, "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("owner DissolveGroup failed: %d %+v", code, dissolveEnv)
	}

	// Verify active daemon task received daemon:task_cancel frame on daemon WS.
	_ = wsConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	sawCancelFrame := false
	for !sawCancelFrame {
		_, raw, err := wsConn.ReadMessage()
		if err != nil {
			t.Fatalf("expected daemon:task_cancel frame on daemon ws after DissolveGroup: %v", err)
		}
		var msg daemonws.WSMessage
		if err := json.Unmarshal(raw, &msg); err == nil && msg.Type == daemonws.EventDaemonTaskCancel {
			var payload daemonws.TaskCancelPayload
			if err := json.Unmarshal(msg.Payload, &payload); err == nil && payload.TaskID == assignedTaskID {
				sawCancelFrame = true
			}
		}
	}
	daemonHub.FinishTask(assignedTaskID)

	// Verify scheduled jobs, checkin cursor, and issue_workdirs were all cleaned up.
	if jobs, err := schedStore.ListByGroup(context.Background(), groupID); err != nil || len(jobs) != 0 {
		t.Fatalf("scheduled jobs not cleaned up on DissolveGroup: len=%d err=%v", len(jobs), err)
	}
	if _, ok, err := schedStore.GetCheckinCursor(context.Background(), "agent-claude", groupID); err != nil || ok {
		t.Fatalf("checkin cursor not cleaned up on DissolveGroup: ok=%v err=%v", ok, err)
	}
	if wd, err := workdirStore.GetWorkdirByGroupID(context.Background(), groupID); err != nil || wd != "" {
		t.Fatalf("issue workdir not cleaned up on DissolveGroup: wd=%q err=%v", wd, err)
	}

	// Verify group.dissolved SSE event was broadcast to user-zhou.
	sawDissolved := false
	waitDissolve := time.After(2 * time.Second)
	for !sawDissolved {
		select {
		case ev := <-zhouSSE:
			if ev.Type == "group.dissolved" {
				var payload struct {
					Type        string `json:"type"`
					WorkspaceID string `json:"workspaceId"`
					GroupID     string `json:"groupId"`
				}
				_ = json.Unmarshal(ev.Data, &payload)
				if payload.Type == "group.dissolved" && payload.WorkspaceID == "ws-default" && payload.GroupID == groupID {
					sawDissolved = true
				}
			}
		case <-waitDissolve:
			t.Fatal("timed out waiting for group.dissolved SSE event")
		}
	}
}
