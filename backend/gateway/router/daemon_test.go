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
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/pkg/boot"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	imsvc "chatbot/backend/services/im/service"
	"github.com/cloudwego/hertz/pkg/app/client"
	"github.com/cloudwego/hertz/pkg/network/standard"
	"github.com/cloudwego/hertz/pkg/protocol"
	"github.com/cloudwego/kitex/client/callopt"
	"github.com/hertz-contrib/websocket"
)

func (c *localIMClient) RegisterDaemonAgent(ctx context.Context, req *im.RegisterDaemonAgentRequest, _ ...callopt.Option) (*im.AgentSender, error) {
	return c.srv.RegisterDaemonAgent(ctx, req)
}
func (c *localIMClient) UpdateAgentRuntimeSkills(ctx context.Context, req *im.UpdateAgentRuntimeSkillsRequest, _ ...callopt.Option) (*im.AgentSender, error) {
	return c.srv.UpdateAgentRuntimeSkills(ctx, req)
}
func (c *localIMClient) ListAgents(ctx context.Context, req *im.ListAgentsRequest, _ ...callopt.Option) (*im.ListAgentsResponse, error) {
	return c.srv.ListAgents(ctx, req)
}
func (c *localIMClient) UpdateAgentWakeMode(ctx context.Context, req *im.UpdateAgentWakeModeRequest, _ ...callopt.Option) (*im.AgentSender, error) {
	return c.srv.UpdateAgentWakeMode(ctx, req)
}
func (c *localIMClient) GetAgentEnv(ctx context.Context, req *im.GetAgentEnvRequest, _ ...callopt.Option) (*im.AgentEnvResponse, error) {
	return c.srv.GetAgentEnv(ctx, req)
}
func (c *localIMClient) PutAgentEnv(ctx context.Context, req *im.PutAgentEnvRequest, _ ...callopt.Option) (*im.AgentEnvResponse, error) {
	return c.srv.PutAgentEnv(ctx, req)
}
func (c *localIMClient) GetGroup(ctx context.Context, req *im.GetGroupRequest, _ ...callopt.Option) (*im.ChatGroup, error) {
	return c.srv.GetGroup(ctx, req)
}
func (c *localIMClient) ListMessages(ctx context.Context, req *im.ListMessagesRequest, _ ...callopt.Option) (*im.ListMessagesResponse, error) {
	return c.srv.ListMessages(ctx, req)
}
func (c *localIMClient) SendMessage(ctx context.Context, req *im.SendMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	return c.srv.SendMessage(ctx, req)
}
func (c *localIMClient) CreateStreamingMessage(ctx context.Context, req *im.CreateStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	return c.srv.CreateStreamingMessage(ctx, req)
}
func (c *localIMClient) FinalizeStreamingMessage(ctx context.Context, req *im.FinalizeStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	return c.srv.FinalizeStreamingMessage(ctx, req)
}

func startGatewayForDaemonTest(t *testing.T) (addr string, sseHub *sse.EventHub, daemonHub *daemonws.Hub) {
	t.Helper()
	secret := []byte("daemon-e2e-test-secret")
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
	handler := imhandler.New(cli, sseHub, responder, secret)
	handler.SetDaemonHub(daemonHub)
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
			return addr, sseHub, daemonHub
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("gateway test server did not become ready at %s", addr)
	return addr, sseHub, daemonHub
}

func dialDaemonWS(t *testing.T, url, bearer string) (*websocket.Conn, int) {
	t.Helper()
	cli, err := client.NewClient(client.WithDialer(standard.NewDialer()))
	if err != nil {
		t.Fatalf("hertz client failed: %v", err)
	}
	req, resp := protocol.AcquireRequest(), protocol.AcquireResponse()
	req.SetRequestURI(url)
	req.SetMethod(http.MethodGet)
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	u := &websocket.ClientUpgrader{}
	u.PrepareRequest(req)
	if err := cli.Do(context.Background(), req, resp); err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	if resp.StatusCode() != http.StatusSwitchingProtocols {
		return nil, resp.StatusCode()
	}
	conn, err := u.UpgradeResponse(req, resp)
	if err != nil {
		t.Fatalf("ws upgrade failed: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn, resp.StatusCode()
}

func readDaemonWS(t *testing.T, conn *websocket.Conn) daemonws.WSMessage {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(4 * time.Second))
	_, raw, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("read ws frame failed: %v", err)
	}
	var msg daemonws.WSMessage
	if err := json.Unmarshal(raw, &msg); err != nil {
		t.Fatalf("unmarshal ws frame failed: %v (%s)", err, raw)
	}
	return msg
}

func writeDaemonWS(t *testing.T, conn *websocket.Conn, msgType string, payload any) {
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
		t.Fatalf("write ws frame failed: %v", err)
	}
}

func TestDaemonControlPlaneEndToEndLiveStreamingAndCancel(t *testing.T) {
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

	// 1. Login as user-self and user-zhou, then mint a PAT for the daemon
	code, envSelf := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@pachat.local","password":"password123"}`, "", "")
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

	code, patEnv := doReq(http.MethodPost, "/api/v1/auth/tokens", `{"name":"local-daemon","expiresInDays":7}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("create PAT failed: %d %+v", code, patEnv)
	}
	var patResp struct {
		PlainToken string `json:"plainToken"`
	}
	_ = json.Unmarshal(patEnv.Data, &patResp)
	pat := patResp.PlainToken

	// Configure a custom env var on agent-claude so we can verify owner vs non-owner env gating!
	code, _ = doReq(http.MethodPut, "/api/v1/agents/agent-claude/env", `{"env":{"ANTHROPIC_BASE_URL":"https://owner-secret.example"}}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("put agent env failed: %d", code)
	}

	// 2. Register daemon agents (one matching seeded agent-claude, one brand-new platform opencode)
	regBody := `{
		"daemonId":"macbook-1",
		"hostname":"apples-mbp",
		"version":"0.1.0",
		"agents":[
			{"platform":"claude","name":"Claude Local","cliPath":"/usr/local/bin/claude","cliVersion":"1.2.3","workdir":"/tmp","skills":[{"id":"rsk-1","key":"code-review","name":"Code Review","root":"provider","enabled":true,"sourcePath":"~/.claude/skills/code-review/SKILL.md"}]},
			{"platform":"opencode","name":"OpenCode Local","cliPath":"/usr/local/bin/opencode"}
		]
	}`
	code, regEnv := doReq(http.MethodPost, "/api/v1/daemon/register", regBody, pat, "")
	if code != http.StatusOK {
		t.Fatalf("daemon register failed: %d %+v", code, regEnv)
	}
	var regData struct {
		DaemonID string `json:"daemonId"`
		Runtimes []struct {
			RuntimeID string `json:"runtimeId"`
			AgentID   string `json:"agentId"`
			Platform  string `json:"platform"`
			Name      string `json:"name"`
		} `json:"runtimes"`
	}
	if err := json.Unmarshal(regEnv.Data, &regData); err != nil || regData.DaemonID != "macbook-1" || len(regData.Runtimes) != 2 {
		t.Fatalf("unexpected register response: %s", regEnv.Data)
	}
	if regData.Runtimes[0].AgentID != "agent-claude" || regData.Runtimes[0].RuntimeID != "macbook-1:claude" {
		t.Fatalf("expected claude to match seeded agent-claude, got %+v", regData.Runtimes[0])
	}
	if regData.Runtimes[1].AgentID == "" || regData.Runtimes[1].RuntimeID != "macbook-1:opencode" {
		t.Fatalf("expected new opencode agent, got %+v", regData.Runtimes[1])
	}

	// 3. Unauthorized WS connect rejected with 401
	_, unauthStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=macbook-1&runtimeIds=macbook-1:claude", "")
	if unauthStatus != http.StatusUnauthorized {
		t.Fatalf("unauthenticated daemon ws should return 401, got %d", unauthStatus)
	}

	// Connect real WS authenticated via ?token=<pat>
	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=macbook-1&runtimeIds=macbook-1:claude,macbook-1:opencode&token="+pat, "")
	if wsStatus != http.StatusSwitchingProtocols {
		t.Fatalf("daemon ws upgrade failed: %d", wsStatus)
	}

	// Wait for hub to mark agent-claude online
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); !online {
		t.Fatal("agent-claude should be online after WS connect")
	}

	// 4. Heartbeat over WS -> HeartbeatAck
	writeDaemonWS(t, wsConn, daemonws.EventDaemonHeartbeat, daemonws.HeartbeatPayload{
		DaemonID:   "macbook-1",
		RuntimeIDs: []string{"macbook-1:claude"},
	})
	hbAck := readDaemonWS(t, wsConn)
	if hbAck.Type != daemonws.EventDaemonHeartbeatAck {
		t.Fatalf("expected heartbeat_ack, got %s", hbAck.Type)
	}

	// 5. Subscribe to SSE for ws-default, then send message triggering @Claude (owner turn!)
	sseCh, unsubscribe := sseHub.Subscribe("ws-default")
	defer unsubscribe()

	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 请分析真实本地流式链路","opKey":"daemon-e2e-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send message failed: %d", code)
	}

	// 6. Daemon receives daemon:task_available over WS
	availFrame := readDaemonWS(t, wsConn)
	if availFrame.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected daemon:task_available, got %s", availFrame.Type)
	}
	var avail daemonws.TaskAvailablePayload
	_ = json.Unmarshal(availFrame.Payload, &avail)
	if avail.RuntimeID != "macbook-1:claude" || avail.TaskID == "" {
		t.Fatalf("unexpected task_available: %s", availFrame.Payload)
	}

	// 7. Daemon claims task over WS RPC (tasks.claim)
	writeDaemonWS(t, wsConn, daemonws.EventDaemonRPCRequest, daemonws.RPCRequestPayload{
		RequestID: "claim-req-1",
		Method:    "tasks.claim",
		Body:      json.RawMessage(`{"runtimeId":"macbook-1:claude"}`),
	})
	rpcFrame := readDaemonWS(t, wsConn)
	if rpcFrame.Type != daemonws.EventDaemonRPCResponse {
		t.Fatalf("expected daemon:rpc_response, got %s", rpcFrame.Type)
	}
	var claimRPC struct {
		RequestID string `json:"requestId"`
		Status    int    `json:"status"`
		Body      struct {
			Task *daemonws.DaemonTask `json:"task"`
		} `json:"body"`
	}
	if err := json.Unmarshal(rpcFrame.Payload, &claimRPC); err != nil || claimRPC.Status != 200 || claimRPC.Body.Task == nil {
		t.Fatalf("unexpected ws rpc claim response: %s", rpcFrame.Payload)
	}
	task := claimRPC.Body.Task
	if !task.IsOwnerTurn || task.SessionKey != "grp-arch:agent-claude" || task.AgentConfig.CustomEnv["ANTHROPIC_BASE_URL"] != "https://owner-secret.example" {
		t.Fatalf("owner turn task fields mismatch: %+v", task)
	}
	if len(task.History) == 0 {
		t.Fatalf("expected recent group history in DaemonTask, got empty")
	}

	// 8. Start + non-owner 403 guard + push live events -> verify SSE deltas -> complete
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+task.TaskID+"/start", `{"sessionId":"cli-sess-001"}`, pat, "")
	if code != http.StatusOK {
		t.Fatalf("task start failed: %d", code)
	}
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+task.TaskID+"/events", `{"events":[{"seq":1,"type":"text","content":"hijack"}]}`, zhouLogin.Token, "")
	if code != http.StatusForbidden {
		t.Fatalf("non-owner pushing task events must be 403, got %d", code)
	}

	eventsPayload := `{"events":[
		{"seq":1,"type":"thinking","content":"Inspecting repository..."},
		{"seq":2,"type":"tool_use","callId":"tc-live-1","tool":"Bash","input":{"cmd":"git status"}},
		{"seq":3,"type":"tool_result","callId":"tc-live-1","tool":"Bash","output":"clean tree","isError":false},
		{"seq":4,"type":"text","content":"Real CLI reply from local daemon."}
	]}`
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+task.TaskID+"/events", eventsPayload, pat, "")
	if code != http.StatusOK {
		t.Fatalf("task events failed: %d", code)
	}
	code, compEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/"+task.TaskID+"/complete", `{"output":"Real CLI reply from local daemon.","sessionId":"cli-sess-001"}`, pat, "")
	if code != http.StatusOK {
		t.Fatalf("task complete failed: %d %+v", code, compEnv)
	}

	// Drain SSE and verify all live streaming event types arrived
	var gotReasoning, gotToolStart, gotToolResult, gotText, gotCompleted, gotThinkingFalse bool
	drainDeadline := time.After(3 * time.Second)
	for !(gotReasoning && gotToolStart && gotToolResult && gotText && gotCompleted && gotThinkingFalse) {
		select {
		case ev := <-sseCh:
			var m map[string]any
			_ = json.Unmarshal(ev.Data, &m)
			if m["groupId"] != "grp-arch" {
				continue
			}
			switch ev.Type {
			case "message.part.delta":
				switch m["partType"] {
				case "reasoning":
					gotReasoning = true
				case "tool-call-start":
					gotToolStart = true
				case "tool-call-result":
					gotToolResult = true
				case "text":
					gotText = true
				}
			case "message.completed":
				if m["messageId"] == task.MessageID && m["status"] == "sent" {
					gotCompleted = true
				}
			case "agent.thinking":
				if thinking, ok := m["thinking"].(bool); ok && !thinking {
					gotThinkingFalse = true
				}
			}
		case <-drainDeadline:
			t.Fatalf("missing SSE events: reasoning=%v toolStart=%v toolResult=%v text=%v completed=%v thinkingFalse=%v",
				gotReasoning, gotToolStart, gotToolResult, gotText, gotCompleted, gotThinkingFalse)
		}
	}

	// Verify persisted message via REST
	code, listMsgsEnv := doReq(http.MethodGet, "/api/v1/groups/grp-arch/messages", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK || !strings.Contains(string(listMsgsEnv.Data), "Real CLI reply from local daemon.") {
		t.Fatalf("persisted daemon reply missing: %d %s", code, listMsgsEnv.Data)
	}

	// 9. Non-owner turn (user-zhou mentions @Claude) -> sandbox SessionKey + no CustomEnv + Cancel -> WS task_cancel -> /fail
	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 帮周云看看这个问题","opKey":"daemon-e2e-zhou"}`, zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("zhou send message failed: %d", code)
	}
	avail2 := readDaemonWS(t, wsConn)
	if avail2.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected second task_available, got %s", avail2.Type)
	}
	// Claim via HTTP POST /api/v1/daemon/tasks/claim
	code, claimHTTPEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"macbook-1:claude"}`, pat, "")
	if code != http.StatusOK {
		t.Fatalf("http claim failed: %d %+v", code, claimHTTPEnv)
	}
	var claimHTTP struct {
		Task *daemonws.DaemonTask `json:"task"`
	}
	if err := json.Unmarshal(claimHTTPEnv.Data, &claimHTTP); err != nil || claimHTTP.Task == nil {
		t.Fatalf("expected non-null task from http claim: %s", claimHTTPEnv.Data)
	}
	task2 := claimHTTP.Task
	if task2.IsOwnerTurn || task2.SessionKey != "sandbox:grp-arch:agent-claude" || len(task2.AgentConfig.CustomEnv) != 0 || task2.AgentConfig.MCPConfigJSON != "" {
		t.Fatalf("non-owner turn leaked owner secrets or wrong sessionKey: %+v", task2)
	}

	// Cancel group streaming -> daemon receives daemon:task_cancel over WS!
	code, cancelEnv := doReq(http.MethodPost, "/api/v1/groups/grp-arch/cancel", "", zhouLogin.Token, "ws-default")
	if code != http.StatusOK || !strings.Contains(string(cancelEnv.Data), `"cancelled":true`) {
		t.Fatalf("cancel failed: %d %s", code, cancelEnv.Data)
	}
	cancelFrame := readDaemonWS(t, wsConn)
	if cancelFrame.Type != daemonws.EventDaemonTaskCancel {
		t.Fatalf("expected daemon:task_cancel, got %s", cancelFrame.Type)
	}
	var cancelPayload daemonws.TaskCancelPayload
	_ = json.Unmarshal(cancelFrame.Payload, &cancelPayload)
	if cancelPayload.TaskID != task2.TaskID {
		t.Fatalf("task_cancel taskId = %q, want %q", cancelPayload.TaskID, task2.TaskID)
	}
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+task2.TaskID+"/fail", `{"error":"user cancelled","cancelled":true}`, pat, "")
	if code != http.StatusOK {
		t.Fatalf("fail cancelled task failed: %d", code)
	}

	// Verify SSE got cancelled message.completed
	gotCancelled := false
	cancelDeadline := time.After(2 * time.Second)
	for !gotCancelled {
		select {
		case ev := <-sseCh:
			var m map[string]any
			_ = json.Unmarshal(ev.Data, &m)
			if ev.Type == "message.completed" && m["messageId"] == task2.MessageID && m["status"] == "cancelled" {
				gotCancelled = true
			}
		case <-cancelDeadline:
			t.Fatal("timed out waiting for cancelled message.completed SSE")
		}
	}

	// 10. Daemon skills sync endpoint + ownership enforcement
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/agents/agent-claude/skills", `{"skills":[{"key":"pstack","name":"PStack","root":"plugin","plugin":"pstack","enabled":true}]}`, zhouLogin.Token, "")
	if code != http.StatusForbidden {
		t.Fatalf("non-owner updating daemon agent skills must be 403, got %d", code)
	}
	code, skillsEnv := doReq(http.MethodPost, "/api/v1/daemon/agents/agent-claude/skills", `{"skills":[{"key":"pstack","name":"PStack","root":"plugin","plugin":"pstack","enabled":true}]}`, pat, "")
	if code != http.StatusOK || !strings.Contains(string(skillsEnv.Data), `"key":"pstack"`) {
		t.Fatalf("update daemon agent skills failed: %d %s", code, skillsEnv.Data)
	}

	// 11. Disconnect fail-safe: trigger a 3rd live task, claim it, drop WS -> SSE receives error completion automatically!
	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 断线测试","opKey":"daemon-e2e-drop"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send drop message failed: %d", code)
	}
	_ = readDaemonWS(t, wsConn) // task_available
	code, claimDropEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"macbook-1:claude"}`, pat, "")
	if code != http.StatusOK {
		t.Fatalf("claim drop task failed: %d", code)
	}
	var claimDrop struct {
		Task *daemonws.DaemonTask `json:"task"`
	}
	_ = json.Unmarshal(claimDropEnv.Data, &claimDrop)
	if claimDrop.Task == nil {
		t.Fatalf("expected task before drop, got %s", claimDropEnv.Data)
	}
	_ = wsConn.Close()

	gotDropErr := false
	dropDeadline := time.After(3 * time.Second)
	for !gotDropErr {
		select {
		case ev := <-sseCh:
			var m map[string]any
			_ = json.Unmarshal(ev.Data, &m)
			if ev.Type == "message.completed" && m["messageId"] == claimDrop.Task.MessageID && m["status"] == "error" {
				gotDropErr = true
			}
		case <-dropDeadline:
			t.Fatal("timed out waiting for error message.completed after daemon WS disconnect")
		}
	}
}

func TestDaemonStatusEndpointAndLivePresenceOverlay(t *testing.T) {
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

	// Unauthenticated status call returns 401.
	code, _ := doReq(http.MethodGet, "/api/v1/daemon/status", "", "", "")
	if code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated daemon status = %d, want 401", code)
	}

	code, envSelf := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@pachat.local","password":"password123"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("login self failed: %d", code)
	}
	var selfLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envSelf.Data, &selfLogin)

	code, envZhou := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"zhouyun","password":"password123"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("login zhou failed: %d", code)
	}
	var zhouLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envZhou.Data, &zhouLogin)

	type statusResp struct {
		Runtimes []daemonws.OnlineRuntimeInfo `json:"runtimes"`
	}

	// 1. Before WS connect -> empty runtimes list.
	code, statusEnv := doReq(http.MethodGet, "/api/v1/daemon/status", "", selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon status before connect = %d %+v", code, statusEnv)
	}
	var before statusResp
	if err := json.Unmarshal(statusEnv.Data, &before); err != nil || len(before.Runtimes) != 0 {
		t.Fatalf("expected empty runtimes before connect, got %s", statusEnv.Data)
	}

	// Register daemon agents (codex + claude), then switch agent-claude persisted wake mode to paused (yielded).
	regBody := `{
		"daemonId":"status-mbp",
		"agents":[
			{"platform":"codex","name":"Codex Local"},
			{"platform":"claude","name":"Claude Local"}
		]
	}`
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/register", regBody, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon register failed: %d", code)
	}
	code, _ = doReq(http.MethodPatch, "/api/v1/agents/agent-claude/wake-mode", `{"kind":"paused"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("set agent-claude wake mode failed: %d", code)
	}

	// 2. Connect WS -> status returns sorted online runtimes and ListAgents overlays wakeState="online".
	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=status-mbp&runtimeIds=status-mbp:codex,status-mbp:claude&token="+selfLogin.Token, "")
	if wsStatus != http.StatusSwitchingProtocols {
		t.Fatalf("daemon ws upgrade failed: %d", wsStatus)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(daemonHub.ListOnlineRuntimesForUser("user-self")) == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	code, statusEnv = doReq(http.MethodGet, "/api/v1/daemon/status", "", selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon status while connected = %d %+v", code, statusEnv)
	}
	var connected statusResp
	if err := json.Unmarshal(statusEnv.Data, &connected); err != nil || len(connected.Runtimes) != 2 {
		t.Fatalf("expected 2 online runtimes, got %s", statusEnv.Data)
	}
	if connected.Runtimes[0].Platform != "claude" || connected.Runtimes[0].AgentID != "agent-claude" || connected.Runtimes[0].RuntimeID != "status-mbp:claude" || connected.Runtimes[0].DaemonID != "status-mbp" || !connected.Runtimes[0].Online {
		t.Fatalf("unexpected first connected runtime: %+v", connected.Runtimes[0])
	}
	if connected.Runtimes[1].Platform != "codex" || connected.Runtimes[1].RuntimeID != "status-mbp:codex" || !connected.Runtimes[1].Online {
		t.Fatalf("unexpected second connected runtime: %+v", connected.Runtimes[1])
	}

	// Another user must not see user-self's runtimes.
	code, zhouStatusEnv := doReq(http.MethodGet, "/api/v1/daemon/status", "", zhouLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("zhou daemon status = %d", code)
	}
	var zhouStatus statusResp
	if err := json.Unmarshal(zhouStatusEnv.Data, &zhouStatus); err != nil || len(zhouStatus.Runtimes) != 0 {
		t.Fatalf("expected 0 runtimes for zhou, got %s", zhouStatusEnv.Data)
	}

	// ListAgents overlays live online presence even though agent-claude persisted wakeState is "yielded".
	code, agentsEnv := doReq(http.MethodGet, "/api/v1/agents", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("list agents failed: %d", code)
	}
	var agents []struct {
		ID        string `json:"id"`
		WakeState string `json:"wakeState"`
	}
	if err := json.Unmarshal(agentsEnv.Data, &agents); err != nil {
		t.Fatalf("unmarshal agents failed: %v", err)
	}
	foundClaudeOnline := false
	for _, a := range agents {
		if a.ID == "agent-claude" && a.WakeState == "online" {
			foundClaudeOnline = true
		}
	}
	if !foundClaudeOnline {
		t.Fatalf("expected agent-claude wakeState=online overlay while WS connected, got %s", agentsEnv.Data)
	}

	// 3. Disconnect WS -> agent.updated broadcast fires and /api/v1/daemon/status returns empty runtimes.
	sseCh, unsubscribe := sseHub.Subscribe("ws-default")
	defer unsubscribe()

	_ = wsConn.Close()

	gotAgentUpdated := false
	offlineDeadline := time.After(3 * time.Second)
	for !gotAgentUpdated {
		select {
		case ev := <-sseCh:
			if ev.Type != "agent.updated" {
				continue
			}
			var payload struct {
				Agent struct {
					ID string `json:"id"`
				} `json:"agent"`
			}
			_ = json.Unmarshal(ev.Data, &payload)
			if payload.Agent.ID == "agent-claude" {
				gotAgentUpdated = true
			}
		case <-offlineDeadline:
			t.Fatal("timed out waiting for agent.updated SSE after daemon WS disconnect")
		}
	}

	code, afterEnv := doReq(http.MethodGet, "/api/v1/daemon/status", "", selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon status after disconnect = %d", code)
	}
	var after statusResp
	if err := json.Unmarshal(afterEnv.Data, &after); err != nil || len(after.Runtimes) != 0 {
		t.Fatalf("expected empty runtimes after disconnect, got %s", afterEnv.Data)
	}
}
