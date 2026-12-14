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
func (c *localIMClient) CreateAgent(ctx context.Context, req *im.CreateAgentRequest, _ ...callopt.Option) (*im.AgentSender, error) {
	return c.srv.CreateAgent(ctx, req)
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
func (c *localIMClient) ListGroups(ctx context.Context, req *im.ListGroupsRequest, _ ...callopt.Option) (*im.ListGroupsResponse, error) {
	return c.srv.ListGroups(ctx, req)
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
	store := dao.NewMemoryStore()
	cli := &localIMClient{srv: imsvc.New(logic.New(store))}
	responder := sse.NewAgentResponder(cli, sseHub)
	responder.SetDaemonHub(daemonHub)
	handler := imhandler.New(cli, sseHub, responder, secret)
	handler.SetDaemonHub(daemonHub)
	handler.SetWorkspaceMemberRemover(store)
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

	// 5. Subscribe to SSE for ws-default + user:user-self (matching StreamEvents), then send message triggering @Claude (owner turn!)
	sseCh, unsubscribe := sseHub.SubscribeMany([]string{"ws-default", "user:user-self"})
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
	if task2.IsOwnerTurn || task2.SessionKey != "sandbox:grp-arch:agent-claude" || len(task2.AgentConfig.CustomEnv) != 0 || len(task2.AgentConfig.CustomArgs) != 0 || task2.AgentConfig.MCPConfigJSON != "{}" {
		t.Fatalf("non-owner turn leaked owner secrets or wrong hardening: %+v", task2)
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

	// 11. Disconnect fail-safe: first verify transient WS drop lets an actively streaming task finish,
	// then verify permanent WS drop after grace finalizes the message with status=error + disconnect notice.
	daemonHub.SetRunningOrphanGrace(150 * time.Millisecond)

	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 瞬断续传测试","opKey":"daemon-e2e-flap"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send flap message failed: %d", code)
	}
	_ = readDaemonWS(t, wsConn) // task_available
	code, claimFlapEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"macbook-1:claude"}`, pat, "")
	if code != http.StatusOK {
		t.Fatalf("claim flap task failed: %d", code)
	}
	var claimFlap struct {
		Task *daemonws.DaemonTask `json:"task"`
	}
	_ = json.Unmarshal(claimFlapEnv.Data, &claimFlap)
	if claimFlap.Task == nil {
		t.Fatalf("expected flap task, got %s", claimFlapEnv.Data)
	}
	_ = wsConn.Close()
	time.Sleep(60 * time.Millisecond)

	// Daemon keeps streaming via HTTP while WS reconnects -> must succeed with 200!
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claimFlap.Task.TaskID+"/events", `{"events":[{"type":"text","content":"断线重连后依然完整返回结果"}]}`, pat, "")
	if code != http.StatusOK {
		t.Fatalf("events during transient WS disconnect must return 200, got %d", code)
	}
	wsConn, wsStatus = dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=macbook-1&runtimeIds=macbook-1:claude&token="+pat, "")
	if wsStatus != http.StatusSwitchingProtocols {
		t.Fatalf("reconnect ws upgrade failed: %d", wsStatus)
	}
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claimFlap.Task.TaskID+"/complete", `{"output":"断线重连后依然完整返回结果"}`, pat, "")
	if code != http.StatusOK {
		t.Fatalf("complete after transient WS reconnect must return 200, got %d", code)
	}

	// Now test genuine permanent disconnect past grace window -> SSE receives error completion with notice!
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

	code, envSelf := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "", "")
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

	// 1. Before WS connect -> empty runtimes list and GET /api/v1/agents?scope=all reports wakeState="offline" for all agents.
	code, statusEnv := doReq(http.MethodGet, "/api/v1/daemon/status", "", selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon status before connect = %d %+v", code, statusEnv)
	}
	var before statusResp
	if err := json.Unmarshal(statusEnv.Data, &before); err != nil || len(before.Runtimes) != 0 {
		t.Fatalf("expected empty runtimes before connect, got %s", statusEnv.Data)
	}

	assertAgentWakeState := func(scopePath, targetID, want string) {
		t.Helper()
		c, env := doReq(http.MethodGet, scopePath, "", selfLogin.Token, "ws-default")
		if c != http.StatusOK {
			t.Fatalf("GET %s failed: %d", scopePath, c)
		}
		var list []struct {
			ID        string `json:"id"`
			WakeState string `json:"wakeState"`
		}
		if err := json.Unmarshal(env.Data, &list); err != nil {
			t.Fatalf("unmarshal %s failed: %v", scopePath, err)
		}
		for _, a := range list {
			if a.ID == targetID {
				if a.WakeState != want {
					t.Fatalf("GET %s agent %s wakeState = %q, want %q", scopePath, targetID, a.WakeState, want)
				}
				return
			}
		}
		t.Fatalf("GET %s missing agent %s: %s", scopePath, targetID, env.Data)
	}
	assertGroupMemberWakeState := func(groupID, memberID, want string) {
		t.Helper()
		c, env := doReq(http.MethodGet, "/api/v1/groups/"+groupID, "", selfLogin.Token, "ws-default")
		if c != http.StatusOK {
			t.Fatalf("GET group %s failed: %d", groupID, c)
		}
		var g struct {
			Members []struct {
				ID        string `json:"id"`
				WakeState string `json:"wakeState"`
			} `json:"members"`
		}
		if err := json.Unmarshal(env.Data, &g); err != nil {
			t.Fatalf("unmarshal group %s failed: %v", groupID, err)
		}
		for _, m := range g.Members {
			if m.ID == memberID {
				if m.WakeState != want {
					t.Fatalf("group %s member %s wakeState = %q, want %q", groupID, memberID, m.WakeState, want)
				}
				return
			}
		}
		t.Fatalf("group %s missing member %s: %s", groupID, memberID, env.Data)
	}

	assertAgentWakeState("/api/v1/agents?scope=all", "agent-claude", "offline")
	assertAgentWakeState("/api/v1/agents?scope=all", "agent-codex", "offline")
	assertGroupMemberWakeState("grp-arch", "agent-claude", "offline")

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
	// Still offline right after register (WS not connected yet).
	assertAgentWakeState("/api/v1/agents?scope=all", "agent-claude", "offline")

	code, _ = doReq(http.MethodPatch, "/api/v1/agents/agent-claude/wake-mode", `{"kind":"paused"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("set agent-claude wake mode failed: %d", code)
	}

	// 2. Connect WS -> status returns sorted online runtimes and ListAgents/GetGroup overlay wakeState="online".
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

	// ListAgents (?scope=all and workspace-scoped) & GetGroup overlay live online presence truthfully.
	assertAgentWakeState("/api/v1/agents?scope=all", "agent-claude", "online")
	assertAgentWakeState("/api/v1/agents", "agent-claude", "online")
	assertAgentWakeState("/api/v1/agents?scope=all", "agent-antigravity", "offline")
	assertGroupMemberWakeState("grp-arch", "agent-claude", "online")
	assertGroupMemberWakeState("grp-arch", "agent-antigravity", "offline")

	// 3. Disconnect WS -> agent.updated broadcast fires with wakeState="offline", and REST returns "offline".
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
					ID        string `json:"id"`
					WakeState string `json:"wakeState"`
				} `json:"agent"`
			}
			_ = json.Unmarshal(ev.Data, &payload)
			if payload.Agent.ID == "agent-claude" && payload.Agent.WakeState == "offline" {
				gotAgentUpdated = true
			}
		case <-offlineDeadline:
			t.Fatal("timed out waiting for agent.updated (wakeState=offline) SSE after daemon WS disconnect")
		}
	}

	assertAgentWakeState("/api/v1/agents?scope=all", "agent-claude", "offline")
	assertGroupMemberWakeState("grp-arch", "agent-claude", "offline")

	code, afterEnv := doReq(http.MethodGet, "/api/v1/daemon/status", "", selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon status after disconnect = %d", code)
	}
	var after statusResp
	if err := json.Unmarshal(afterEnv.Data, &after); err != nil || len(after.Runtimes) != 0 {
		t.Fatalf("expected empty runtimes after disconnect, got %s", afterEnv.Data)
	}
}

func TestOfflineTruthfulBehaviorAndTaskAttachmentsForwarding(t *testing.T) {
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

	code, envSelf := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("login failed: %d %+v", code, envSelf)
	}
	var selfLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envSelf.Data, &selfLogin)

	sseCh, unsubscribe := sseHub.SubscribeMany([]string{"ws-default", "ws-personal", "user:user-self"})
	defer unsubscribe()

	// 1. Unmentioned message in multi-member group (grp-arch) when NO daemon is connected -> NO fake agent message.
	code, beforeListEnv := doReq(http.MethodGet, "/api/v1/groups/grp-arch/messages", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("list grp-arch messages failed: %d", code)
	}
	var beforeMsgs []json.RawMessage
	_ = json.Unmarshal(beforeListEnv.Data, &beforeMsgs)

	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"大家今天有空一起同步下进度吗？","opKey":"human-chat-no-bot"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send unmentioned group message failed: %d", code)
	}

	// Ensure no agent message is created within a brief window.
	quietDeadline := time.After(250 * time.Millisecond)
	for {
		select {
		case ev := <-sseCh:
			if ev.Type == "message.completed" || ev.Type == "agent.thinking" {
				t.Fatalf("unexpected fake agent event for unmentioned offline group chat: %s %s", ev.Type, ev.Data)
			}
			if ev.Type == "message.created" {
				var payload struct {
					GroupID string `json:"groupId"`
					Message struct {
						Sender struct {
							Kind string `json:"kind"`
						} `json:"sender"`
					} `json:"message"`
				}
				_ = json.Unmarshal(ev.Data, &payload)
				if payload.GroupID == "grp-arch" && payload.Message.Sender.Kind == "agent" {
					t.Fatalf("unexpected agent message created for unmentioned offline group chat: %s", ev.Data)
				}
			}
		case <-quietDeadline:
			goto doneQuietCheck
		}
	}
doneQuietCheck:
	code, afterListEnv := doReq(http.MethodGet, "/api/v1/groups/grp-arch/messages", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("list grp-arch messages after failed: %d", code)
	}
	var afterMsgs []json.RawMessage
	_ = json.Unmarshal(afterListEnv.Data, &afterMsgs)
	if len(afterMsgs) != len(beforeMsgs)+1 {
		t.Fatalf("expected exactly +1 human message (no fake bot reply), got before=%d after=%d", len(beforeMsgs), len(afterMsgs))
	}

	// 2. Explicitly @mentioning an offline agent in grp-arch -> honest status="error" notice mentioning chatbot-daemon.
	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 帮我看下这个报错","opKey":"mention-offline-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send @Claude offline message failed: %d", code)
	}
	waitOfflineError := func(groupID string) {
		t.Helper()
		deadline := time.After(3 * time.Second)
		for {
			select {
			case ev := <-sseCh:
				if ev.Type != "message.completed" {
					continue
				}
				var payload struct {
					GroupID string `json:"groupId"`
					Status  string `json:"status"`
					Message struct {
						Status string `json:"status"`
						Text   string `json:"text"`
					} `json:"message"`
				}
				_ = json.Unmarshal(ev.Data, &payload)
				if payload.GroupID != groupID {
					continue
				}
				if payload.Status != "error" || payload.Message.Status != "error" {
					t.Fatalf("expected status=error for offline agent in %s, got %s", groupID, ev.Data)
				}
				if !strings.Contains(payload.Message.Text, "当前未连接本地 Daemon（离线）") || !strings.Contains(payload.Message.Text, "chatbot-daemon start") {
					t.Fatalf("expected honest offline notice mentioning chatbot-daemon in %s, got %q", groupID, payload.Message.Text)
				}
				return
			case <-deadline:
				t.Fatalf("timed out waiting for honest offline error completion in %s", groupID)
			}
		}
	}
	waitOfflineError("grp-arch")

	// 3. Direct DM (grp-dm-claude, IsDirect=true) with offline agent (without @mention) -> honest offline error notice.
	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-dm-claude/messages", `{"text":"私聊测试，不加 @ 符号","opKey":"dm-offline-1"}`, selfLogin.Token, "ws-personal")
	if code != http.StatusOK {
		t.Fatalf("send DM offline message failed: %d", code)
	}
	waitOfflineError("grp-dm-claude")

	// 4. Connect daemon WS and send a message with attachments -> DaemonTask.Attachments delivered intact over WS RPC tasks.claim.
	regBody := `{"daemonId":"att-mbp","agents":[{"platform":"claude","name":"Claude Local"}]}`
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/register", regBody, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon register failed: %d", code)
	}
	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=att-mbp&runtimeIds=att-mbp:claude&token="+selfLogin.Token, "")
	if wsStatus != http.StatusSwitchingProtocols {
		t.Fatalf("daemon ws upgrade failed: %d", wsStatus)
	}
	waitOnline := time.Now().Add(2 * time.Second)
	for time.Now().Before(waitOnline) {
		if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	attPayload := `{
		"text":"@Claude 请看这张架构图和日志",
		"opKey":"msg-with-attachments-1",
		"attachments":[
			{"id":"att-img-1","name":"arch.png","mimeType":"image/png","size":4096,"url":"/api/v1/uploads/u1/arch.png","width":1280,"height":720},
			{"id":"att-log-2","name":"error.log","mimeType":"text/plain","size":512,"url":"/api/v1/uploads/u2/error.log"}
		]
	}`
	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", attPayload, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send message with attachments failed: %d", code)
	}

	availFrame := readDaemonWS(t, wsConn)
	if availFrame.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected task_available, got %s", availFrame.Type)
	}

	writeDaemonWS(t, wsConn, daemonws.EventDaemonRPCRequest, daemonws.RPCRequestPayload{
		RequestID: "claim-att-1",
		Method:    "tasks.claim",
		Body:      json.RawMessage(`{"runtimeId":"att-mbp:claude"}`),
	})
	rpcFrame := readDaemonWS(t, wsConn)
	if rpcFrame.Type != daemonws.EventDaemonRPCResponse {
		t.Fatalf("expected rpc_response, got %s", rpcFrame.Type)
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
	atts := claimRPC.Body.Task.Attachments
	if len(atts) != 2 {
		t.Fatalf("expected 2 attachments in DaemonTask, got %+v", atts)
	}
	if atts[0].ID != "att-img-1" || atts[0].Name != "arch.png" || atts[0].MimeType != "image/png" ||
		atts[0].Size != 4096 || atts[0].URL != "/api/v1/uploads/u1/arch.png" || atts[0].Width != 1280 || atts[0].Height != 720 {
		t.Fatalf("first attachment mismatch: %+v", atts[0])
	}
	if atts[1].ID != "att-log-2" || atts[1].Name != "error.log" || atts[1].MimeType != "text/plain" ||
		atts[1].Size != 512 || atts[1].URL != "/api/v1/uploads/u2/error.log" {
		t.Fatalf("second attachment mismatch: %+v", atts[1])
	}
}

func TestCreateAgentMultiRuntimeBindingAndReconnect(t *testing.T) {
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

	// 1. Login as user-self and user-zhou.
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

	// Legacy fake pairing routes must be deleted (405 due to PATCH /api/v1/agents/:id, or 404).
	for _, legacy := range []string{"/api/v1/agents/pairing-codes", "/api/v1/agents/pair"} {
		code, _ = doReq(http.MethodPost, legacy, `{}`, selfLogin.Token, "ws-default")
		if code != http.StatusNotFound && code != http.StatusMethodNotAllowed {
			t.Fatalf("legacy %s = %d, want 404 or 405", legacy, code)
		}
	}

	// 2. Register + connect daemon runtime multi-mbp:claude for user-self.
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/register", `{"daemonId":"multi-mbp","agents":[{"platform":"claude","name":"Claude Local"}]}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon register failed: %d", code)
	}
	wsConn1, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=multi-mbp&runtimeIds=multi-mbp:claude&token="+selfLogin.Token, "")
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
	if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); !online {
		t.Fatal("agent-claude should be online after WS connect")
	}

	// 3. Validation + ownership + group membership guards on POST /api/v1/agents.
	code, _ = doReq(http.MethodPost, "/api/v1/agents", `{"name":"  ","platform":"claude"}`, selfLogin.Token, "")
	if code != http.StatusBadRequest {
		t.Fatalf("blank name should return 400, got %d", code)
	}
	code, _ = doReq(http.MethodPost, "/api/v1/agents", `{"name":"Valid","platform":""}`, selfLogin.Token, "")
	if code != http.StatusBadRequest {
		t.Fatalf("blank platform should return 400, got %d", code)
	}
	// Another user trying to bind user-self's runtime -> 403.
	code, _ = doReq(http.MethodPost, "/api/v1/agents", `{"name":"Hijack","platform":"claude","runtimeId":"multi-mbp:claude"}`, zhouLogin.Token, "")
	if code != http.StatusForbidden {
		t.Fatalf("binding another user's runtime should return 403, got %d", code)
	}
	// Another user trying to add an agent into user-self's personal group -> 403.
	code, _ = doReq(http.MethodPost, "/api/v1/agents", `{"name":"Uninvited","platform":"claude","groupId":"grp-dm-claude"}`, zhouLogin.Token, "")
	if code != http.StatusForbidden {
		t.Fatalf("non-member groupId should return 403, got %d", code)
	}

	// 4. Create a second Claude agent with empty runtimeId (auto-resolves multi-mbp:claude) + groupId=grp-arch.
	sseCh, unsubscribe := sseHub.SubscribeMany([]string{"ws-personal", "ws-default", "user:user-self"})
	defer unsubscribe()

	createBody := `{
		"name": "Claude 前端评审",
		"platform": "Claude",
		"runtimeId": "",
		"intro": "专注前端架构与性能审查",
		"instructions": "优先审查状态流与渲染性能。",
		"model": "",
		"groupId": "grp-arch"
	}`
	code, createEnv := doReq(http.MethodPost, "/api/v1/agents", createBody, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("POST /api/v1/agents failed: %d %+v", code, createEnv)
	}
	var created struct {
		ID                  string   `json:"id"`
		OwnerID             string   `json:"ownerId"`
		WorkspaceID         string   `json:"workspaceId"`
		Name                string   `json:"name"`
		Platform            string   `json:"platform"`
		Badge               string   `json:"badge"`
		WakeState           string   `json:"wakeState"`
		RuntimeID           string   `json:"runtimeId"`
		Intro               string   `json:"intro"`
		Instructions        string   `json:"instructions"`
		Model               string   `json:"model"`
		MountedWorkspaceIDs []string `json:"mountedWorkspaceIds"`
	}
	if err := json.Unmarshal(createEnv.Data, &created); err != nil {
		t.Fatalf("unmarshal created agent failed: %v (%s)", err, createEnv.Data)
	}
	if !strings.HasPrefix(created.ID, "agent-") ||
		created.OwnerID != "user-self" ||
		created.WorkspaceID != "ws-personal" ||
		created.Name != "Claude 前端评审" ||
		created.Platform != "claude" ||
		created.Badge != "Claude" ||
		created.WakeState != "online" ||
		created.RuntimeID != "multi-mbp:claude" ||
		created.Intro != "专注前端架构与性能审查" ||
		created.Instructions != "优先审查状态流与渲染性能。" ||
		created.Model != "" {
		t.Fatalf("created agent fields mismatch: %+v", created)
	}
	hasPersonal, hasDefault := false, false
	for _, ws := range created.MountedWorkspaceIDs {
		if ws == "ws-personal" {
			hasPersonal = true
		}
		if ws == "ws-default" {
			hasDefault = true
		}
	}
	if !hasPersonal || !hasDefault {
		t.Fatalf("expected agent mounted in both ws-personal and ws-default, got %v", created.MountedWorkspaceIDs)
	}

	// Verify SSE broadcasted both agent.updated and group.updated containing the new online agent.
	var gotAgentCreatedSSE, gotGroupUpdatedSSE bool
	sseDeadline := time.After(3 * time.Second)
	for !(gotAgentCreatedSSE && gotGroupUpdatedSSE) {
		select {
		case ev := <-sseCh:
			switch ev.Type {
			case "agent.updated":
				var p struct {
					Agent struct {
						ID        string `json:"id"`
						WakeState string `json:"wakeState"`
					} `json:"agent"`
				}
				_ = json.Unmarshal(ev.Data, &p)
				if p.Agent.ID == created.ID && p.Agent.WakeState == "online" {
					gotAgentCreatedSSE = true
				}
			case "group.updated":
				var p struct {
					Group struct {
						ID      string `json:"id"`
						Members []struct {
							ID        string `json:"id"`
							WakeState string `json:"wakeState"`
						} `json:"members"`
					} `json:"group"`
				}
				_ = json.Unmarshal(ev.Data, &p)
				if p.Group.ID == "grp-arch" {
					for _, m := range p.Group.Members {
						if m.ID == created.ID && m.WakeState == "online" {
							gotGroupUpdatedSSE = true
						}
					}
				}
			}
		case <-sseDeadline:
			t.Fatalf("missing SSE events after POST /api/v1/agents: agent.updated=%v group.updated=%v", gotAgentCreatedSSE, gotGroupUpdatedSSE)
		}
	}

	// Verify GET /api/v1/groups/grp-arch has both Claude agents online.
	code, grpEnv := doReq(http.MethodGet, "/api/v1/groups/grp-arch", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("GET grp-arch failed: %d", code)
	}
	var grpData struct {
		Members []struct {
			ID        string `json:"id"`
			WakeState string `json:"wakeState"`
		} `json:"members"`
	}
	_ = json.Unmarshal(grpEnv.Data, &grpData)
	seenPrimary, seenSecond := false, false
	for _, m := range grpData.Members {
		if m.ID == "agent-claude" && m.WakeState == "online" {
			seenPrimary = true
		}
		if m.ID == created.ID && m.WakeState == "online" {
			seenSecond = true
		}
	}
	if !seenPrimary || !seenSecond {
		t.Fatalf("expected both Claude agents online in grp-arch: primary=%v second=%v members=%+v", seenPrimary, seenSecond, grpData.Members)
	}

	// 5. Dispatch BOTH Claude agents in grp-arch to the same real daemon and verify each receives its own instructions!
	claimAndComplete := func(ws *websocket.Conn, runtimeID string) *daemonws.DaemonTask {
		t.Helper()
		avail := readDaemonWS(t, ws)
		if avail.Type != daemonws.EventDaemonTaskAvailable {
			t.Fatalf("expected task_available, got %s", avail.Type)
		}
		code, claimEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"`+runtimeID+`"}`, selfLogin.Token, "")
		if code != http.StatusOK {
			t.Fatalf("claim failed: %d %+v", code, claimEnv)
		}
		var claimed struct {
			Task *daemonws.DaemonTask `json:"task"`
		}
		if err := json.Unmarshal(claimEnv.Data, &claimed); err != nil || claimed.Task == nil {
			t.Fatalf("unexpected claim response: %s", claimEnv.Data)
		}
		code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claimed.Task.TaskID+"/complete", `{"output":"done"}`, selfLogin.Token, "")
		if code != http.StatusOK {
			t.Fatalf("complete failed: %d", code)
		}
		return claimed.Task
	}

	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 前端评审 请审查虚拟列表渲染性能","opKey":"multi-claude-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send to second claude failed: %d", code)
	}
	taskFE := claimAndComplete(wsConn1, "multi-mbp:claude")
	if taskFE.AgentID != created.ID || taskFE.AgentConfig.Instructions != "优先审查状态流与渲染性能。" {
		t.Fatalf("second Claude task mismatch: agentId=%q instructions=%q", taskFE.AgentID, taskFE.AgentConfig.Instructions)
	}

	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 架构师 请审查后端状态机","opKey":"multi-claude-2"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send to primary claude failed: %d", code)
	}
	taskArch := claimAndComplete(wsConn1, "multi-mbp:claude")
	if taskArch.AgentID != "agent-claude" || taskArch.AgentConfig.Instructions == "优先审查状态流与渲染性能。" {
		t.Fatalf("primary Claude task mismatch: agentId=%q instructions=%q", taskArch.AgentID, taskArch.AgentConfig.Instructions)
	}

	// 6. Disconnect WS -> both agents go offline; re-register with a NEW daemonId and reconnect -> BOTH re-bind and come back online!
	_ = wsConn1.Close()
	offlineDeadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(offlineDeadline) {
		_, on1 := daemonHub.OnlineRuntimeForAgent("agent-claude")
		_, on2 := daemonHub.OnlineRuntimeForAgent(created.ID)
		if !on1 && !on2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, on2 := daemonHub.OnlineRuntimeForAgent(created.ID); on2 {
		t.Fatal("second Claude agent should be offline after WS disconnect")
	}

	code, _ = doReq(http.MethodPost, "/api/v1/daemon/register", `{"daemonId":"multi-mbp-v2","agents":[{"platform":"claude","name":"Claude Local"}]}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon re-register failed: %d", code)
	}
	wsConn2, wsStatus2 := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=multi-mbp-v2&runtimeIds=multi-mbp-v2:claude&token="+selfLogin.Token, "")
	if wsStatus2 != http.StatusSwitchingProtocols {
		t.Fatalf("daemon reconnect ws upgrade failed: %d", wsStatus2)
	}

	reconnectDeadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(reconnectDeadline) {
		rt1, on1 := daemonHub.OnlineRuntimeForAgent("agent-claude")
		rt2, on2 := daemonHub.OnlineRuntimeForAgent(created.ID)
		if on1 && on2 && rt1 == "multi-mbp-v2:claude" && rt2 == "multi-mbp-v2:claude" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	rt1, on1 := daemonHub.OnlineRuntimeForAgent("agent-claude")
	rt2, on2 := daemonHub.OnlineRuntimeForAgent(created.ID)
	if !on1 || !on2 || rt1 != "multi-mbp-v2:claude" || rt2 != "multi-mbp-v2:claude" {
		t.Fatalf("expected BOTH Claude agents re-bound to multi-mbp-v2:claude after reconnect, got primary=(%q,%v) second=(%q,%v)", rt1, on1, rt2, on2)
	}

	// Verify GET /api/v1/agents?scope=all shows both online and second agent dispatches on the new runtime.
	code, listEnv := doReq(http.MethodGet, "/api/v1/agents?scope=all", "", selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("GET /api/v1/agents?scope=all failed: %d", code)
	}
	var allAgents []struct {
		ID        string `json:"id"`
		WakeState string `json:"wakeState"`
	}
	_ = json.Unmarshal(listEnv.Data, &allAgents)
	onlinePrimary, onlineSecond := false, false
	for _, a := range allAgents {
		if a.ID == "agent-claude" && a.WakeState == "online" {
			onlinePrimary = true
		}
		if a.ID == created.ID && a.WakeState == "online" {
			onlineSecond = true
		}
	}
	if !onlinePrimary || !onlineSecond {
		t.Fatalf("expected both Claude agents online in ListAgents after reconnect: primary=%v second=%v", onlinePrimary, onlineSecond)
	}

	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 前端评审 重连后再次检查","opKey":"multi-claude-3"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send after reconnect failed: %d", code)
	}
	taskAfterReconnect := claimAndComplete(wsConn2, "multi-mbp-v2:claude")
	if taskAfterReconnect.AgentID != created.ID || taskAfterReconnect.RuntimeID != "multi-mbp-v2:claude" || taskAfterReconnect.AgentConfig.Instructions != "优先审查状态流与渲染性能。" {
		t.Fatalf("task after reconnect mismatch: %+v", taskAfterReconnect)
	}
}

func TestDaemonMultiUserSecurityVisibilityAndSecretRedaction(t *testing.T) {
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

	// 1. Login owner (user-self) and teammate (user-zhou).
	code, envSelf := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "", "")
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

	// 2. Register & connect daemon for agent-claude.
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/register", `{"daemonId":"sec-mbp","agents":[{"platform":"claude","name":"Claude Local"}]}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon register failed: %d", code)
	}
	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=sec-mbp&runtimeIds=sec-mbp:claude&token="+selfLogin.Token, "")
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

	sseCh, unsubscribe := sseHub.SubscribeMany([]string{"ws-default", "user:user-self", "user:user-zhou"})
	defer unsubscribe()

	waitPermissionNotice := func(groupID string) {
		t.Helper()
		wait := time.After(2 * time.Second)
		for {
			select {
			case ev := <-sseCh:
				if ev.Type != "message.completed" {
					continue
				}
				var p struct {
					GroupID string `json:"groupId"`
					Status  string `json:"status"`
					Message struct {
						Text string `json:"text"`
					} `json:"message"`
				}
				_ = json.Unmarshal(ev.Data, &p)
				if p.GroupID == groupID && p.Status == "error" && strings.Contains(p.Message.Text, "仅所有者可调用") {
					return
				}
			case <-wait:
				t.Fatalf("timed out waiting for permission denied notice in %s", groupID)
			}
		}
	}

	// 3. Switch agent-claude to private -> non-owner @mention is blocked and posts permission notice.
	code, _ = doReq(http.MethodPatch, "/api/v1/agents/agent-claude/config", `{"permissionMode":"private"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("update agent-claude to private failed: %d", code)
	}

	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 帮我看私有仓库","opKey":"sec-priv-zhou-1"}`, zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("zhou send failed: %d", code)
	}
	waitPermissionNotice("grp-arch")

	// Verify NO task was queued for the daemon.
	code, claimEmptyEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"sec-mbp:claude"}`, selfLogin.Token, "")
	if code != http.StatusOK || !strings.Contains(string(claimEmptyEnv.Data), `"task":null`) {
		t.Fatalf("private agent must not enqueue task for non-owner: %d %s", code, claimEmptyEnv.Data)
	}

	// Owner @mention on private agent STILL dispatches.
	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 所有者测试","opKey":"sec-priv-owner-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("owner send failed: %d", code)
	}
	availOwner := readDaemonWS(t, wsConn)
	if availOwner.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected task_available for owner on private agent, got %s", availOwner.Type)
	}
	code, claimOwnerEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"sec-mbp:claude"}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("claim owner task failed: %d", code)
	}
	var claimOwner struct {
		Task *daemonws.DaemonTask `json:"task"`
	}
	_ = json.Unmarshal(claimOwnerEnv.Data, &claimOwner)
	if claimOwner.Task == nil || !claimOwner.Task.IsOwnerTurn {
		t.Fatalf("expected owner task on private agent, got %s", claimOwnerEnv.Data)
	}
	// Verify fallback completion output + reasoning secret redaction!
	fallbackBody := `{"output":"Owner fallback pat_owner12345678 and sk-proj1234567890abcdef","reasoning":"Checking ghp_1234567890abcdef"}`
	code, compOwnerEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claimOwner.Task.TaskID+"/complete", fallbackBody, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("complete owner task failed: %d %+v", code, compOwnerEnv)
	}
	if strings.Contains(string(compOwnerEnv.Data), "pat_owner12345678") ||
		strings.Contains(string(compOwnerEnv.Data), "sk-proj1234567890abcdef") ||
		strings.Contains(string(compOwnerEnv.Data), "ghp_1234567890abcdef") {
		t.Fatalf("complete fallback output/reasoning leaked secrets: %s", compOwnerEnv.Data)
	}

	// 4. Switch agent-claude to public_to ws-default + restricted toolDetailsVisibility + customArgs/MCP.
	cfgBody := `{
		"permissionMode":"public_to",
		"invocationTargets":[{"targetType":"workspace","targetId":"ws-default"}],
		"toolDetailsVisibility":"restricted",
		"customArgs":["--dangerously-skip-permissions"],
		"mcpConfigJson":"{\"mcpServers\":{\"internal\":{\"command\":\"node\"}}}"
	}`
	code, _ = doReq(http.MethodPatch, "/api/v1/agents/agent-claude/config", cfgBody, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("update agent-claude config failed: %d", code)
	}

	// Non-owner @mention in ws-default now dispatches with hardened config.
	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude 帮我看日志","opKey":"sec-pub-zhou-1"}`, zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("zhou send on public_to failed: %d", code)
	}
	availPub := readDaemonWS(t, wsConn)
	if availPub.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected task_available for public_to non-owner, got %s", availPub.Type)
	}
	code, claimPubEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"sec-mbp:claude"}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("claim public_to task failed: %d", code)
	}
	var claimPub struct {
		Task *daemonws.DaemonTask `json:"task"`
	}
	_ = json.Unmarshal(claimPubEnv.Data, &claimPub)
	if claimPub.Task == nil {
		t.Fatalf("expected claimed task, got %s", claimPubEnv.Data)
	}
	if claimPub.Task.IsOwnerTurn ||
		claimPub.Task.AgentConfig.CustomEnv != nil ||
		claimPub.Task.AgentConfig.CustomArgs != nil ||
		claimPub.Task.AgentConfig.MCPConfigJSON != "{}" {
		t.Fatalf("non-owner task config not hardened: %+v", claimPub.Task.AgentConfig)
	}

	// 5. Push streaming events with tool details & secrets -> verify restricted hiding + secret redaction on SSE & persisted msg.
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claimPub.Task.TaskID+"/start", `{"sessionId":"sess-sec-1"}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("start failed: %d", code)
	}

	rawEvents := map[string]any{
		"events": []map[string]any{
			{"seq": 1, "type": "thinking", "content": "Inspecting Authorization: Bearer mySecretJwtToken123456"},
			{"seq": 2, "type": "tool_use", "callId": "tc-sec-1", "tool": "Bash", "input": map[string]any{"cmd": "cat /etc/secret_env"}},
			{"seq": 3, "type": "tool_result", "callId": "tc-sec-1", "tool": "Bash", "output": "PRIVATE_TOOL_RAW_OUTPUT=12345", "isError": false},
			{"seq": 4, "type": "text", "content": "Found pat_live98765432, sk-ant-api03-secret12345678, ghp_secretToken1234567, postgres://dbuser:dbpass99@db:5432/prod and\n-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQ\n-----END PRIVATE KEY-----"},
		},
	}
	rawEventsJSON, _ := json.Marshal(rawEvents)
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claimPub.Task.TaskID+"/events", string(rawEventsJSON), selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("push events failed: %d", code)
	}
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claimPub.Task.TaskID+"/complete", `{}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("complete failed: %d", code)
	}

	var sawThinking, sawToolStart, sawToolResult, sawText, sawCompleted bool
	drain := time.After(3 * time.Second)
	for !(sawThinking && sawToolStart && sawToolResult && sawText && sawCompleted) {
		select {
		case ev := <-sseCh:
			var m map[string]any
			_ = json.Unmarshal(ev.Data, &m)
			if m["messageId"] != claimPub.Task.MessageID {
				continue
			}
			rawStr := string(ev.Data)
			for _, leaked := range []string{
				"mySecretJwtToken123456",
				"/etc/secret_env",
				"PRIVATE_TOOL_RAW_OUTPUT=12345",
				"pat_live98765432",
				"sk-ant-api03-secret12345678",
				"ghp_secretToken1234567",
				"dbpass99",
				"MIIEvAIBADANBgkqhkiG9w0BAQ",
			} {
				if strings.Contains(rawStr, leaked) {
					t.Fatalf("SSE %s leaked sensitive string %q: %s", ev.Type, leaked, rawStr)
				}
			}
			switch ev.Type {
			case "message.part.delta":
				switch m["partType"] {
				case "reasoning":
					if !strings.Contains(m["textDelta"].(string), "[REDACTED]") {
						t.Fatalf("expected redacted reasoning delta, got %+v", m)
					}
					sawThinking = true
				case "tool-call-start":
					if m["argsText"] != "[受限工具调用详情已隐藏]" {
						t.Fatalf("restricted tool_use argsText = %v, want [受限工具调用详情已隐藏]", m["argsText"])
					}
					sawToolStart = true
				case "tool-call-result":
					if m["result"] != "[受限工具输出已隐藏]" {
						t.Fatalf("restricted tool_result output = %v, want [受限工具输出已隐藏]", m["result"])
					}
					sawToolResult = true
				case "text":
					if !strings.Contains(m["textDelta"].(string), "[REDACTED]") || !strings.Contains(m["textDelta"].(string), "[REDACTED:PRIVATE_KEY]") {
						t.Fatalf("expected redacted text delta, got %+v", m)
					}
					sawText = true
				}
			case "message.completed":
				if m["status"] == "sent" {
					sawCompleted = true
				}
			}
		case <-drain:
			t.Fatalf("missing SSE events: thinking=%v toolStart=%v toolResult=%v text=%v completed=%v",
				sawThinking, sawToolStart, sawToolResult, sawText, sawCompleted)
		}
	}

	// Verify persisted message via REST also hides restricted tool details & scrubs secrets.
	code, listEnv := doReq(http.MethodGet, "/api/v1/groups/grp-arch/messages", "", zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("list messages failed: %d", code)
	}
	listRaw := string(listEnv.Data)
	for _, leaked := range []string{
		"mySecretJwtToken123456",
		"/etc/secret_env",
		"PRIVATE_TOOL_RAW_OUTPUT=12345",
		"pat_live98765432",
		"sk-ant-api03-secret12345678",
		"ghp_secretToken1234567",
		"dbpass99",
		"MIIEvAIBADANBgkqhkiG9w0BAQ",
	} {
		if strings.Contains(listRaw, leaked) {
			t.Fatalf("persisted message leaked %q: %s", leaked, listRaw)
		}
	}
	if !strings.Contains(listRaw, "[受限工具调用详情已隐藏]") || !strings.Contains(listRaw, "[受限工具输出已隐藏]") {
		t.Fatalf("expected persisted restricted tool placeholders in %s", listRaw)
	}
}
