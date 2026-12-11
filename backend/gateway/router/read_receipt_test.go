package router_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/kitex_gen/im"
	"github.com/cloudwego/kitex/client/callopt"
)

func (c *localIMClient) CreateGroup(ctx context.Context, req *im.CreateGroupRequest, _ ...callopt.Option) (*im.ChatGroup, error) {
	return c.srv.CreateGroup(ctx, req)
}

func (c *localIMClient) MarkGroupRead(ctx context.Context, req *im.MarkGroupReadRequest, _ ...callopt.Option) (*im.ChatGroup, error) {
	return c.srv.MarkGroupRead(ctx, req)
}

func TestReadReceiptsSSEAndPersistenceForHumanAndAgent(t *testing.T) {
	addr, sseHub, daemonHub := startGatewayForDaemonTest(t)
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

	// Login as user-self and user-zhou, mint PAT for daemon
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

	code, patEnv := doReq(http.MethodPost, "/api/v1/auth/tokens", `{"name":"read-receipt-daemon","expiresInDays":7}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("create PAT failed: %d %+v", code, patEnv)
	}
	var patResp struct {
		PlainToken string `json:"plainToken"`
	}
	_ = json.Unmarshal(patEnv.Data, &patResp)

	// Register & connect agent-claude online (leave agent-codex offline)
	regBody := `{"daemonId":"macbook-rr","hostname":"rr-mbp","version":"0.1.0","agents":[{"platform":"claude","name":"Claude Local","cliPath":"/usr/local/bin/claude"}]}`
	if code, regEnv := doReq(http.MethodPost, "/api/v1/daemon/register", regBody, patResp.PlainToken, ""); code != http.StatusOK {
		t.Fatalf("daemon register failed: %d %+v", code, regEnv)
	}
	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=macbook-rr&runtimeIds=macbook-rr:claude&token="+patResp.PlainToken, "")
	if wsStatus != http.StatusSwitchingProtocols {
		t.Fatalf("daemon ws upgrade failed: %d", wsStatus)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	sseCh, unsubscribe := sseHub.SubscribeMany([]string{"ws-default", "user:user-self"})
	defer unsubscribe()

	// 1. user-self sends message mentioning online @Claude -> expect group.read SSE with readerId=agent-claude
	code, msgEnv := doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 验证已读回执","opKey":"rr-msg-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send message failed: %d %+v", code, msgEnv)
	}
	var sentMsg struct {
		Seq int64 `json:"seq"`
	}
	_ = json.Unmarshal(msgEnv.Data, &sentMsg)

	// Drain WS task_available so daemon stream definitely created the shell
	availFrame := readDaemonWS(t, wsConn)
	if availFrame.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected daemon:task_available, got %s", availFrame.Type)
	}

	var gotAgentRead bool
	agentReadDeadline := time.After(3 * time.Second)
	for !gotAgentRead {
		select {
		case ev := <-sseCh:
			if ev.Type != "group.read" {
				continue
			}
			var m map[string]any
			_ = json.Unmarshal(ev.Data, &m)
			if m["groupId"] == "grp-arch" && m["readerId"] == "agent-claude" {
				if int64(m["readSeq"].(float64)) != sentMsg.Seq {
					t.Fatalf("agent group.read readSeq = %v, want %d", m["readSeq"], sentMsg.Seq)
				}
				gotAgentRead = true
			}
		case <-agentReadDeadline:
			t.Fatal("timed out waiting for agent group.read SSE with readerId=agent-claude")
		}
	}

	// 2. user-zhou calls POST /api/v1/groups/grp-arch/read -> expect group.read SSE with readerId=user-zhou
	targetSeq := sentMsg.Seq + 1
	readBody, _ := json.Marshal(map[string]any{"readSeq": targetSeq})
	code, readEnv := doReq(http.MethodPost, "/api/v1/groups/grp-arch/read", string(readBody), zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("MarkGroupRead failed: %d %+v", code, readEnv)
	}

	var gotHumanRead bool
	humanReadDeadline := time.After(3 * time.Second)
	for !gotHumanRead {
		select {
		case ev := <-sseCh:
			if ev.Type != "group.read" {
				continue
			}
			var m map[string]any
			_ = json.Unmarshal(ev.Data, &m)
			if m["groupId"] == "grp-arch" && m["readerId"] == "user-zhou" {
				if int64(m["readSeq"].(float64)) != targetSeq {
					t.Fatalf("human group.read readSeq = %v, want %d", m["readSeq"], targetSeq)
				}
				gotHumanRead = true
			}
		case <-humanReadDeadline:
			t.Fatal("timed out waiting for human group.read SSE with readerId=user-zhou")
		}
	}

	// 3. Offline @Codex mention must NOT publish group.read for agent-codex or add agent-codex to prior messages
	code, offMsgEnv := doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Codex 离线测试","opKey":"rr-msg-offline"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send offline mention failed: %d %+v", code, offMsgEnv)
	}
	var offSent struct {
		Seq int64 `json:"seq"`
	}
	_ = json.Unmarshal(offMsgEnv.Data, &offSent)

	var gotOfflineCompleted bool
	offlineDeadline := time.After(3 * time.Second)
	for !gotOfflineCompleted {
		select {
		case ev := <-sseCh:
			var m map[string]any
			_ = json.Unmarshal(ev.Data, &m)
			if ev.Type == "group.read" && m["groupId"] == "grp-arch" && m["readerId"] == "agent-codex" {
				t.Fatalf("offline agent-codex must not emit group.read SSE: %s", ev.Data)
			}
			if ev.Type == "message.completed" && m["groupId"] == "grp-arch" && m["status"] == "error" {
				gotOfflineCompleted = true
			}
		case <-offlineDeadline:
			t.Fatal("timed out waiting for offline notice message.completed")
		}
	}

	// 4. Verify persisted readByIds via GET /api/v1/groups/grp-arch/messages
	code, listEnv := doReq(http.MethodGet, "/api/v1/groups/grp-arch/messages", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("list messages failed: %d %+v", code, listEnv)
	}
	var msgs []struct {
		Seq       int64    `json:"seq"`
		ReadByIDs []string `json:"readByIds"`
	}
	if err := json.Unmarshal(listEnv.Data, &msgs); err != nil {
		t.Fatalf("unmarshal messages failed: %v", err)
	}
	bySeq := make(map[int64][]string, len(msgs))
	for _, m := range msgs {
		bySeq[m.Seq] = m.ReadByIDs
	}
	if !slices.Contains(bySeq[sentMsg.Seq], "agent-claude") || !slices.Contains(bySeq[sentMsg.Seq], "user-zhou") {
		t.Fatalf("sentMsg seq %d readByIds = %v, want agent-claude and user-zhou", sentMsg.Seq, bySeq[sentMsg.Seq])
	}
	if !slices.Contains(bySeq[targetSeq], "agent-claude") || !slices.Contains(bySeq[targetSeq], "user-zhou") {
		t.Fatalf("streaming shell seq %d readByIds = %v, want agent-claude and user-zhou", targetSeq, bySeq[targetSeq])
	}
	if slices.Contains(bySeq[offSent.Seq], "agent-codex") {
		t.Fatalf("offline mention seq %d readByIds = %v, must NOT contain offline agent-codex", offSent.Seq, bySeq[offSent.Seq])
	}
}

func TestDirectChatCrossUserSSEAndReadReceipts(t *testing.T) {
	addr, sseHub, _ := startGatewayForDaemonTest(t)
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

	// Human A (user-self) creates a DM with Human B (user-zhou) in ws-personal (where user-zhou is NOT a workspace member).
	code, dmEnv := doReq(http.MethodPost, "/api/v1/groups", `{"name":"周云","memberIds":["user-zhou"],"isDirect":true}`, selfLogin.Token, "ws-personal")
	if code != http.StatusOK {
		t.Fatalf("create DM failed: %d %+v", code, dmEnv)
	}
	var dm struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	_ = json.Unmarshal(dmEnv.Data, &dm)
	if dm.ID == "" || dm.Name != "周云" {
		t.Fatalf("unexpected DM created for A: %+v", dm)
	}

	// Subscribe each user to their own user topic (matching StreamEvents) WITHOUT subscribing user-zhou to ws-personal.
	selfSSE, unsubSelf := sseHub.Subscribe("user:user-self")
	defer unsubSelf()
	zhouSSE, unsubZhou := sseHub.Subscribe("user:user-zhou")
	defer unsubZhou()
	// Subscribe a non-member bystander to ws-personal, ws-default, and GlobalScope to assert private DM SSE NEVER leaks.
	bystanderWS, unsubBystanderWS := sseHub.SubscribeMany([]string{"ws-personal", "ws-default", "user:user-outsider"})
	defer unsubBystanderWS()
	globalSSE, unsubGlobal := sseHub.Subscribe("*")
	defer unsubGlobal()

	// 1. Human A sends seq 1 -> HTTP response preserves sender.isSelf=true, while SSE message.created strips sender.isSelf=false
	// and delivers ONLY to user:user-self & user:user-zhou (NOT workspace or GlobalScope!).
	code, m1Env := doReq(http.MethodPost, "/api/v1/groups/"+dm.ID+"/messages", `{"text":"嗨周云","opKey":"gw-dm-1"}`, selfLogin.Token, "ws-personal")
	if code != http.StatusOK {
		t.Fatalf("send seq 1 failed: %d %+v", code, m1Env)
	}
	var httpMsg1 struct {
		Sender struct {
			ID     string `json:"id"`
			IsSelf bool   `json:"isSelf"`
		} `json:"sender"`
	}
	if err := json.Unmarshal(m1Env.Data, &httpMsg1); err != nil || httpMsg1.Sender.ID != "user-self" || !httpMsg1.Sender.IsSelf {
		t.Fatalf("HTTP SendMessage response should keep sender.isSelf=true: %s", m1Env.Data)
	}
	select {
	case ev := <-zhouSSE:
		if ev.Type != "message.created" {
			t.Fatalf("expected message.created for user-zhou, got %s (%s)", ev.Type, ev.Data)
		}
		var m struct {
			GroupID string `json:"groupId"`
			Message struct {
				Sender struct {
					ID     string `json:"id"`
					IsSelf bool   `json:"isSelf"`
				} `json:"sender"`
			} `json:"message"`
		}
		_ = json.Unmarshal(ev.Data, &m)
		if m.GroupID != dm.ID {
			t.Fatalf("unexpected groupId in message.created: %+v", m)
		}
		if m.Message.Sender.IsSelf {
			t.Fatalf("broadcast SSE message.created must have sender.isSelf=false, got true (%s)", ev.Data)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for message.created on user:user-zhou")
	}

	// Verify non-member workspace subscriber & GlobalScope received ZERO events for private DM.
	select {
	case ev := <-bystanderWS:
		t.Fatalf("private DM leaked SSE event to non-member workspace subscriber: %s (%s)", ev.Type, ev.Data)
	case <-time.After(40 * time.Millisecond):
	}
	select {
	case ev := <-globalSSE:
		t.Fatalf("private DM leaked SSE event to GlobalScope subscriber: %s (%s)", ev.Type, ev.Data)
	case <-time.After(40 * time.Millisecond):
	}

	// Verify cross-workspace DM remains visible to Human B on reload via GET /api/v1/groups?scope=all!
	code, zhouListEnv := doReq(http.MethodGet, "/api/v1/groups?scope=all", "", zhouLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("zhou ListGroups failed: %d %+v", code, zhouListEnv)
	}
	var zhouGroups []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if err := json.Unmarshal(zhouListEnv.Data, &zhouGroups); err != nil {
		t.Fatalf("unmarshal zhou groups failed: %v", err)
	}
	foundDMForZhou := false
	for _, g := range zhouGroups {
		if g.ID == dm.ID {
			foundDMForZhou = true
			if g.Name != "林深" {
				t.Fatalf("cross-workspace DM display name for user-zhou = %q, want 林深", g.Name)
			}
		}
	}
	if !foundDMForZhou {
		t.Fatalf("cross-workspace DM %s missing from user-zhou ListGroups(scope=all): %+v", dm.ID, zhouGroups)
	}

	// Drain user-self's own message.created so we cleanly observe Human B's reply events next.
	select {
	case <-selfSSE:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out draining user-self message.created")
	}

	// 2. Human B replies seq 2 -> Human A receives BOTH message.created AND group.read (readerId=user-zhou, readSeq=1).
	code, m2Env := doReq(http.MethodPost, "/api/v1/groups/"+dm.ID+"/messages", `{"text":"在的林深","opKey":"gw-dm-2"}`, zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send seq 2 failed: %d %+v", code, m2Env)
	}
	var gotReplyMsg, gotReplyRead bool
	deadline := time.After(2 * time.Second)
	for !(gotReplyMsg && gotReplyRead) {
		select {
		case ev := <-selfSSE:
			var m map[string]any
			_ = json.Unmarshal(ev.Data, &m)
			if ev.Type == "message.created" && m["groupId"] == dm.ID {
				gotReplyMsg = true
			}
			if ev.Type == "group.read" && m["groupId"] == dm.ID && m["readerId"] == "user-zhou" {
				if int64(m["readSeq"].(float64)) != 1 {
					t.Fatalf("reply group.read readSeq = %v, want 1", m["readSeq"])
				}
				gotReplyRead = true
			}
		case <-deadline:
			t.Fatalf("timed out waiting for reply events on user:user-self (msg=%v read=%v)", gotReplyMsg, gotReplyRead)
		}
	}

	// Drain user-zhou's own reply events before checking Human A's MarkGroupRead broadcast.
	for i := 0; i < 2; i++ {
		select {
		case <-zhouSSE:
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out draining user-zhou reply event %d", i)
		}
	}

	// 3. Human A calls MarkGroupRead(seq 2) -> Human B receives group.read (readerId=user-self, readSeq=2) even for ws-personal DM.
	code, readEnv := doReq(http.MethodPost, "/api/v1/groups/"+dm.ID+"/read", `{"readSeq":2}`, selfLogin.Token, "ws-personal")
	if code != http.StatusOK {
		t.Fatalf("MarkGroupRead failed: %d %+v", code, readEnv)
	}
	select {
	case ev := <-zhouSSE:
		if ev.Type != "group.read" {
			t.Fatalf("expected group.read on user:user-zhou, got %s (%s)", ev.Type, ev.Data)
		}
		var m map[string]any
		_ = json.Unmarshal(ev.Data, &m)
		if m["groupId"] != dm.ID || m["readerId"] != "user-self" || int64(m["readSeq"].(float64)) != 2 {
			t.Fatalf("unexpected group.read payload for user-zhou: %+v", m)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for group.read on user:user-zhou")
	}
}
