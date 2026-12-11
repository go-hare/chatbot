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

	sseCh, unsubscribe := sseHub.Subscribe("ws-default")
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
