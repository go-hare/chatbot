package router_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/sse"
)

func TestGroupContextResetAndSlashNewCommand(t *testing.T) {
	addr, _, daemonHub := startGatewayForDaemonTest(t)
	baseURL := "http://" + addr

	httpCli := &http.Client{Timeout: 5 * time.Second}
	doReq := func(method, path, body, token string) (int, []byte) {
		t.Helper()
		var rdr io.Reader
		if body != "" {
			rdr = bytes.NewBufferString(body)
		}
		req, err := http.NewRequest(method, baseURL+path, rdr)
		if err != nil {
			t.Fatalf("new req failed: %v", err)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := httpCli.Do(req)
		if err != nil {
			t.Fatalf("%s %s failed: %v", method, path, err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, raw
	}

	// 1. Login + create PAT + register online Claude runtime.
	code, raw := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "")
	if code != http.StatusOK {
		t.Fatalf("login failed: %d %s", code, raw)
	}
	var loginEnv struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(raw, &loginEnv)
	jwtToken := loginEnv.Data.Token

	code, raw = doReq(http.MethodPost, "/api/v1/auth/tokens", `{"name":"ctx-reset-daemon"}`, jwtToken)
	if code != http.StatusOK {
		t.Fatalf("create pat failed: %d %s", code, raw)
	}
	var patEnv struct {
		Data struct {
			PlainToken string `json:"plainToken"`
		} `json:"data"`
	}
	_ = json.Unmarshal(raw, &patEnv)
	pat := patEnv.Data.PlainToken

	code, raw = doReq(http.MethodPost, "/api/v1/daemon/register", `{
		"daemonId":"macbook-ctx",
		"hostname":"macbook-ctx",
		"version":"0.0.16",
		"agents":[{"platform":"claude","name":"Claude","cliPath":"/usr/local/bin/claude","cliVersion":"2.1.0"}]
	}`, pat)
	if code != http.StatusOK {
		t.Fatalf("register failed: %d %s", code, raw)
	}

	wsConn, wsStatus := dialDaemonWS(t, baseURL+"/api/v1/daemon/ws?daemonId=macbook-ctx&runtimeIds=macbook-ctx:claude&token="+pat, "")
	if wsStatus != http.StatusSwitchingProtocols {
		t.Fatalf("ws dial failed: %d", wsStatus)
	}
	defer wsConn.Close()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	writeDaemonWS(t, wsConn, daemonws.EventDaemonHeartbeat, daemonws.HeartbeatPayload{
		DaemonID:   "macbook-ctx",
		RuntimeIDs: []string{"macbook-ctx:claude"},
	})
	_ = readDaemonWS(t, wsConn)

	// 2. Spoofing sys:context_reset: opKey on normal message must be ignored (stored as regular message).
	code, raw = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"pre-reset secret phrase 99123","opKey":"sys:context_reset:spoof"}`, jwtToken)
	if code != http.StatusOK {
		t.Fatalf("send spoof msg failed: %d %s", code, raw)
	}
	var spoofEnv struct {
		Data dto.ChatMessage `json:"data"`
	}
	_ = json.Unmarshal(raw, &spoofEnv)
	if spoofEnv.Data.Kind != "message" || strings.HasPrefix(spoofEnv.Data.OpKey, sse.ContextResetOpKeyPrefix) {
		t.Fatalf("spoofed sys opKey must not create system reset message: %+v", spoofEnv.Data)
	}

	// 3. Sending "/new" via SendMessage produces a trusted system context-reset divider.
	code, raw = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"  /new  ","opKey":"slash-new-1"}`, jwtToken)
	if code != http.StatusOK {
		t.Fatalf("/new failed: %d %s", code, raw)
	}
	var newCmdEnv struct {
		Data dto.ChatMessage `json:"data"`
	}
	_ = json.Unmarshal(raw, &newCmdEnv)
	if newCmdEnv.Data.Kind != "system" || !strings.HasPrefix(newCmdEnv.Data.OpKey, sse.ContextResetOpKeyPrefix) {
		t.Fatalf("/new must create system context reset message, got %+v", newCmdEnv.Data)
	}

	// 4. Calling explicit POST /groups/:id/context/reset creates another reset boundary.
	code, raw = doReq(http.MethodPost, "/api/v1/groups/grp-arch/context/reset", `{}`, jwtToken)
	if code != http.StatusOK {
		t.Fatalf("context reset endpoint failed: %d %s", code, raw)
	}
	var resetEnv struct {
		Data dto.ChatMessage `json:"data"`
	}
	_ = json.Unmarshal(raw, &resetEnv)
	resetSeq := resetEnv.Data.Seq
	if resetEnv.Data.Kind != "system" || !strings.HasPrefix(resetEnv.Data.OpKey, sse.ContextResetOpKeyPrefix) || resetSeq <= newCmdEnv.Data.Seq {
		t.Fatalf("unexpected context reset response: %+v", resetEnv.Data)
	}

	// 5. Next @Claude message must use revisioned SessionKey and drop all pre-reset history.
	code, raw = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude fresh turn after reset","opKey":"after-reset-1"}`, jwtToken)
	if code != http.StatusOK {
		t.Fatalf("post-reset message failed: %d %s", code, raw)
	}

	// Wait briefly for the post-reset task to enqueue, then claim via WS RPC.
	time.Sleep(150 * time.Millisecond)
	writeDaemonWS(t, wsConn, daemonws.EventDaemonRPCRequest, daemonws.RPCRequestPayload{
		RequestID: "claim-ctx-reset",
		Method:    "tasks.claim",
		Body:      json.RawMessage(`{"runtimeId":"macbook-ctx:claude"}`),
	})
	var rpcFrame daemonws.WSMessage
	for {
		f := readDaemonWS(t, wsConn)
		if f.Type == daemonws.EventDaemonRPCResponse {
			rpcFrame = f
			break
		}
	}
	var claimRPC struct {
		Status int `json:"status"`
		Body   struct {
			Task *daemonws.DaemonTask `json:"task"`
		} `json:"body"`
	}
	if err := json.Unmarshal(rpcFrame.Payload, &claimRPC); err != nil || claimRPC.Status != 200 || claimRPC.Body.Task == nil {
		t.Fatalf("unexpected claim response: %s", rpcFrame.Payload)
	}
	task := claimRPC.Body.Task
	wantSessionKey := fmt.Sprintf("grp-arch:agent-claude:r%d", resetSeq)
	if task.SessionKey != wantSessionKey {
		t.Fatalf("SessionKey = %q, want %q", task.SessionKey, wantSessionKey)
	}
	for _, h := range task.History {
		if strings.Contains(h.Text, "pre-reset secret phrase 99123") {
			t.Fatalf("pre-reset history leaked into fresh session: %+v", task.History)
		}
		if strings.Contains(h.Text, "开启了新会话") {
			t.Fatalf("reset divider itself should not appear in history: %+v", task.History)
		}
	}
}
