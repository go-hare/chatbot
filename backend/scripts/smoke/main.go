package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"chatbot/backend/gateway/daemonws"
	hertzclient "github.com/cloudwego/hertz/pkg/app/client"
	"github.com/cloudwego/hertz/pkg/network/standard"
	"github.com/cloudwego/hertz/pkg/protocol"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/hertz-contrib/websocket"
)

type process struct {
	cmd  *exec.Cmd
	log  *os.File
	done chan struct{}
	err  error
}

func childEnvironment(inherited []string, secret string) []string {
	env := make([]string, 0, len(inherited)+1)
	for _, entry := range inherited {
		key, _, _ := strings.Cut(entry, "=")
		key = strings.ToUpper(key)
		if strings.HasPrefix(key, "JAEGER_") || key == "JWT_SECRET" {
			continue
		}
		env = append(env, entry)
	}
	return append(env, "JWT_SECRET="+secret)
}

func start(binary, config, logPath string, env []string) (*process, error) {
	log, err := os.Create(logPath)
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(binary, "-c", config)
	cmd.Env = env
	cmd.Stdout, cmd.Stderr = log, log
	if err := cmd.Start(); err != nil {
		log.Close()
		return nil, err
	}
	p := &process{cmd: cmd, log: log, done: make(chan struct{})}
	go func() {
		p.err = cmd.Wait()
		log.Close()
		close(p.done)
	}()
	return p, nil
}

func (p *process) stop() error {
	select {
	case <-p.done:
		return nil
	default:
	}
	if runtime.GOOS == "windows" {
		if err := p.cmd.Process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
			return err
		}
	} else {
		if err := p.cmd.Process.Signal(syscall.SIGTERM); err != nil && !errors.Is(err, os.ErrProcessDone) {
			return err
		}
	}
	select {
	case <-p.done:
		return nil
	case <-time.After(8 * time.Second):
		if err := p.cmd.Process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
			return err
		}
		<-p.done
		return nil
	}
}

func freeAddr() (string, error) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	addr := listener.Addr().String()
	return addr, listener.Close()
}

type envelope struct {
	Code   int             `json:"code"`
	Msg    string          `json:"msg"`
	Data   json.RawMessage `json:"data"`
	Reason string          `json:"reason"`
}

type probe struct {
	ctx        context.Context
	client     *http.Client
	base       string
	wrongToken string
}

func (p probe) requestWithCookie(method, path, body, cookie, workspaceID string, status, code int) (envelope, http.Header, error) {
	req, err := http.NewRequestWithContext(p.ctx, method, p.base+path, strings.NewReader(body))
	if err != nil {
		return envelope{}, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Request-ID", "forged-request-id")
	req.Header.Set("X-User-ID", "forged-user")
	if workspaceID != "" {
		req.Header.Set("X-Workspace-ID", workspaceID)
	}
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return envelope{}, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return envelope{}, nil, err
	}
	var result envelope
	if err := json.Unmarshal(data, &result); err != nil {
		return envelope{}, nil, fmt.Errorf("%s %s 不是 JSON: %q", method, path, data)
	}
	var reason string
	switch code {
	case http.StatusBadRequest:
		reason = "INVALID_ARGUMENT"
	case http.StatusUnauthorized:
		reason = "UNAUTHORIZED"
	case http.StatusForbidden:
		reason = "FORBIDDEN"
	case http.StatusNotFound:
		reason = "NOT_FOUND"
	case http.StatusMethodNotAllowed:
		reason = "METHOD_NOT_ALLOWED"
	case http.StatusServiceUnavailable:
		reason = "SERVICE_UNAVAILABLE"
	}
	if resp.StatusCode != status || result.Code != code || result.Reason != reason || result.Msg == "" {
		return result, resp.Header, fmt.Errorf("%s %s 返回 HTTP %d，正文 %s，期望 HTTP %d/code %d/reason %q", method, path, resp.StatusCode, data, status, code, reason)
	}
	return result, resp.Header, nil
}

func (p probe) request(method, path, body, token, workspaceID string, status, code int) (envelope, http.Header, error) {
	req, err := http.NewRequestWithContext(p.ctx, method, p.base+path, strings.NewReader(body))
	if err != nil {
		return envelope{}, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Request-ID", "forged-request-id")
	req.Header.Set("X-User-ID", "forged-user")
	if workspaceID != "" {
		req.Header.Set("X-Workspace-ID", workspaceID)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return envelope{}, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return envelope{}, nil, err
	}
	var result envelope
	if err := json.Unmarshal(data, &result); err != nil {
		return envelope{}, nil, fmt.Errorf("%s %s 不是 JSON: %q", method, path, data)
	}
	var reason string
	switch code {
	case http.StatusBadRequest:
		reason = "INVALID_ARGUMENT"
	case http.StatusUnauthorized:
		reason = "UNAUTHORIZED"
	case http.StatusForbidden:
		reason = "FORBIDDEN"
	case http.StatusNotFound:
		reason = "NOT_FOUND"
	case http.StatusMethodNotAllowed:
		reason = "METHOD_NOT_ALLOWED"
	case http.StatusServiceUnavailable:
		reason = "SERVICE_UNAVAILABLE"
	}
	if resp.StatusCode != status || result.Code != code || result.Reason != reason || result.Msg == "" {
		return result, resp.Header, fmt.Errorf("%s %s 返回 HTTP %d，正文 %s，期望 HTTP %d/code %d/reason %q", method, path, resp.StatusCode, data, status, code, reason)
	}
	return result, resp.Header, nil
}

func (p probe) waitReady(gateway *process) error {
	deadline := time.NewTimer(20 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	var last error
	for {
		if _, _, err := p.request("GET", "/api/v1/ping", "", "", "", 200, 200); err == nil {
			return nil
		} else {
			last = err
		}
		select {
		case <-p.ctx.Done():
			return p.ctx.Err()
		case <-gateway.done:
			return fmt.Errorf("网关提前退出: %v", gateway.err)
		case <-deadline.C:
			return fmt.Errorf("等待真实 RPC 就绪超时: %w", last)
		case <-tick.C:
		}
	}
}

type sseEvent struct {
	Type      string          `json:"type"`
	GroupID   string          `json:"groupId"`
	AgentID   string          `json:"agentId"`
	Thinking  *bool           `json:"thinking"`
	MessageID string          `json:"messageId"`
	PartType  string          `json:"partType"`
	ToolName  string          `json:"toolName"`
	Status    string          `json:"status"`
	Seq       int64           `json:"seq"`
	Message   json.RawMessage `json:"message"`
}

func openSSE(ctx context.Context, url string) (<-chan sseEvent, func(), error) {
	streamCtx, cancel := context.WithCancel(ctx)
	req, err := http.NewRequestWithContext(streamCtx, http.MethodGet, url, nil)
	if err != nil {
		cancel()
		return nil, nil, err
	}
	client := &http.Client{Transport: &http.Transport{Proxy: nil}}
	resp, err := client.Do(req)
	if err != nil {
		cancel()
		return nil, nil, err
	}
	if resp.StatusCode != http.StatusOK || !strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") {
		resp.Body.Close()
		cancel()
		return nil, nil, fmt.Errorf("SSE 连接异常: HTTP %d Content-Type=%q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	ch := make(chan sseEvent, 128)
	ready := make(chan struct{})
	go func() {
		defer close(ch)
		defer resp.Body.Close()
		defer client.CloseIdleConnections()
		scanner := bufio.NewScanner(resp.Body)
		scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		signaled := false
		for scanner.Scan() {
			line := scanner.Text()
			if !signaled && strings.HasPrefix(line, ": connected") {
				close(ready)
				signaled = true
				continue
			}
			if !strings.HasPrefix(line, "data: ") {
				continue
			}
			var ev sseEvent
			if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &ev); err == nil {
				select {
				case ch <- ev:
				case <-streamCtx.Done():
					return
				}
			}
		}
		if !signaled {
			close(ready)
		}
	}()
	select {
	case <-ready:
	case <-time.After(3 * time.Second):
		cancel()
		return nil, nil, fmt.Errorf("等待 SSE connected 握手超时")
	}
	return ch, cancel, nil
}

func (p probe) startSmokeDaemon(token string) (claimedCodex <-chan string, closeFn func(), err error) {
	regBody := `{"daemonId":"smoke-daemon","hostname":"smoke-host","version":"0.1.0","agents":[{"platform":"claude","name":"Claude Local"},{"platform":"codex","name":"Codex Local"}]}`
	if _, _, err := p.request("POST", "/api/v1/daemon/register", regBody, token, "", 200, 200); err != nil {
		return nil, nil, fmt.Errorf("注册 smoke daemon 失败: %w", err)
	}

	wsURL := fmt.Sprintf("%s/api/v1/daemon/ws?daemonId=smoke-daemon&runtimeIds=smoke-daemon:claude,smoke-daemon:codex&token=%s", p.base, token)
	cli, err := hertzclient.NewClient(hertzclient.WithDialer(standard.NewDialer()))
	if err != nil {
		return nil, nil, fmt.Errorf("初始化 WS 客户端失败: %w", err)
	}
	req, resp := protocol.AcquireRequest(), protocol.AcquireResponse()
	req.SetRequestURI(wsURL)
	req.SetMethod(http.MethodGet)
	u := &websocket.ClientUpgrader{}
	u.PrepareRequest(req)
	if err := cli.Do(p.ctx, req, resp); err != nil {
		return nil, nil, fmt.Errorf("连接 smoke daemon WS 失败: %w", err)
	}
	if resp.StatusCode() != http.StatusSwitchingProtocols {
		return nil, nil, fmt.Errorf("smoke daemon WS 握手返回 HTTP %d", resp.StatusCode())
	}
	conn, err := u.UpgradeResponse(req, resp)
	if err != nil {
		return nil, nil, fmt.Errorf("smoke daemon WS 升级失败: %w", err)
	}

	// Wait until /api/v1/daemon/status reports both runtimes online.
	readyDeadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(readyDeadline) {
		statusBody, _, sErr := p.request("GET", "/api/v1/daemon/status", "", token, "", 200, 200)
		if sErr == nil {
			var statusResp struct {
				Runtimes []daemonws.OnlineRuntimeInfo `json:"runtimes"`
			}
			if json.Unmarshal(statusBody.Data, &statusResp) == nil && len(statusResp.Runtimes) == 2 {
				break
			}
		}
		time.Sleep(15 * time.Millisecond)
	}

	codexCh := make(chan string, 4)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			_, raw, readErr := conn.ReadMessage()
			if readErr != nil {
				return
			}
			var msg daemonws.WSMessage
			if json.Unmarshal(raw, &msg) != nil {
				continue
			}
			switch msg.Type {
			case daemonws.EventDaemonTaskAvailable:
				var avail daemonws.TaskAvailablePayload
				if json.Unmarshal(msg.Payload, &avail) != nil || avail.RuntimeID == "" {
					continue
				}
				claimReq, _ := json.Marshal(map[string]string{"runtimeId": avail.RuntimeID})
				claimEnv, _, cErr := p.request("POST", "/api/v1/daemon/tasks/claim", string(claimReq), token, "", 200, 200)
				if cErr != nil {
					continue
				}
				var claimResp struct {
					Task *daemonws.DaemonTask `json:"task"`
				}
				if json.Unmarshal(claimEnv.Data, &claimResp) != nil || claimResp.Task == nil {
					continue
				}
				task := claimResp.Task
				_, _, _ = p.request("POST", "/api/v1/daemon/tasks/"+task.TaskID+"/start", `{"sessionId":"smoke-sess-1"}`, token, "", 200, 200)
				if task.Platform == "codex" {
					select {
					case codexCh <- task.TaskID:
					default:
					}
					continue
				}
				eventsBody := `{"events":[
					{"seq":1,"type":"thinking","content":"Smoke daemon analyzing real task..."},
					{"seq":2,"type":"tool_use","callId":"tc-smoke-1","tool":"Bash","input":{"cmd":"echo ok"}},
					{"seq":3,"type":"tool_result","callId":"tc-smoke-1","tool":"Bash","output":"ok","isError":false},
					{"seq":4,"type":"text","content":"Smoke daemon real streaming reply."}
				]}`
				_, _, _ = p.request("POST", "/api/v1/daemon/tasks/"+task.TaskID+"/events", eventsBody, token, "", 200, 200)
				_, _, _ = p.request("POST", "/api/v1/daemon/tasks/"+task.TaskID+"/complete", `{"output":"Smoke daemon real streaming reply.","sessionId":"smoke-sess-1"}`, token, "", 200, 200)
			case daemonws.EventDaemonTaskCancel:
				var cancelPayload daemonws.TaskCancelPayload
				if json.Unmarshal(msg.Payload, &cancelPayload) != nil || cancelPayload.TaskID == "" {
					continue
				}
				_, _, _ = p.request("POST", "/api/v1/daemon/tasks/"+cancelPayload.TaskID+"/fail", `{"error":"cancelled","cancelled":true}`, token, "", 200, 200)
			}
		}
	}()

	return codexCh, func() {
		_ = conn.Close()
		<-done
	}, nil
}

func (p probe) check() (string, error) {
	// 1. Probes + RPC ping + request_id + 404/405
	for _, path := range []string{"/api/health", "/ready"} {
		body, _, err := p.request("GET", path, "", "", "", 200, 200)
		if err != nil {
			return "", err
		}
		if path == "/ready" && !bytes.Contains(body.Data, []byte(`"scope":"process"`)) {
			return "", fmt.Errorf("/ready 缺少进程级探针范围: %s", body.Data)
		}
	}
	body, header, err := p.request("GET", "/api/v1/ping", "", "", "", 200, 200)
	if err != nil {
		return "", err
	}
	var ping struct {
		Message   string `json:"message"`
		RequestID string `json:"requestId"`
	}
	if err := json.Unmarshal(body.Data, &ping); err != nil {
		return "", err
	}
	if ping.Message != "pong" || ping.RequestID == "" || ping.RequestID != header.Get("X-Request-ID") || ping.RequestID == "forged-request-id" {
		return "", fmt.Errorf("真实 RPC ping 或 request_id 传播失败: %+v", ping)
	}
	if _, err := uuid.Parse(ping.RequestID); err != nil {
		return "", fmt.Errorf("request_id 不是 UUID: %w", err)
	}
	if _, _, err := p.request("GET", "/missing-route", "", "", "", http.StatusNotFound, http.StatusNotFound); err != nil {
		return "", err
	}
	if _, _, err := p.request("POST", "/api/v1/ping", "", "", "", http.StatusMethodNotAllowed, http.StatusMethodNotAllowed); err != nil {
		return "", err
	}
	fmt.Println("PASS 公开探针、真实 RPC ping、request_id 传播、404/405 Reason")

	// 2. JWT rejection
	for _, token := range []string{"", p.wrongToken} {
		if _, _, err := p.request("GET", "/api/v1/groups", "", token, "", http.StatusUnauthorized, http.StatusUnauthorized); err != nil {
			return "", err
		}
		if _, _, err := p.request("GET", "/api/v1/events/stream", "", token, "", http.StatusUnauthorized, http.StatusUnauthorized); err != nil {
			return "", err
		}
	}
	fmt.Println("PASS 无 token 与错误签名被拒绝（REST + SSE）")

	// 3. Real email/username + password login (and confirm legacy dev-session is removed)
	if _, _, err := p.request("POST", "/api/v1/auth/dev-session", `{"userId":"user-self"}`, "", "", http.StatusNotFound, http.StatusNotFound); err != nil {
		return "", err
	}
	type authSessionResp struct {
		Token   string `json:"token"`
		Account struct {
			UserID   string `json:"userId"`
			Username string `json:"username"`
			Email    string `json:"email"`
			User     struct {
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"user"`
		} `json:"account"`
		Workspaces []struct {
			ID          string `json:"id"`
			Kind        string `json:"kind"`
			IssuePrefix string `json:"issuePrefix"`
		} `json:"workspaces"`
	}
	body, loginHdr, err := p.request("POST", "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "", "", 200, 200)
	if err != nil {
		return "", err
	}
	setCookie := loginHdr.Get("Set-Cookie")
	if !strings.Contains(setCookie, "chatbot_session=") || !strings.Contains(strings.ToLower(setCookie), "httponly") {
		return "", fmt.Errorf("login 未签发 HttpOnly chatbot_session Cookie: %q", setCookie)
	}
	var selfSession authSessionResp
	if err := json.Unmarshal(body.Data, &selfSession); err != nil || selfSession.Token == "" || selfSession.Account.UserID != "user-self" || len(selfSession.Workspaces) != 3 {
		return "", fmt.Errorf("login (lin@chatbot.local) 期望 3 个工作空间: %s", body.Data)
	}
	wsKinds := map[string]string{}
	wsPrefixes := map[string]string{}
	for _, w := range selfSession.Workspaces {
		wsKinds[w.ID] = w.Kind
		wsPrefixes[w.ID] = w.IssuePrefix
	}
	if wsKinds["ws-personal"] != "personal" || wsPrefixes["ws-personal"] != "MY" ||
		wsKinds["ws-default"] != "team" || wsPrefixes["ws-default"] != "TASK" ||
		wsKinds["ws-lab"] != "team" || wsPrefixes["ws-lab"] != "LAB" {
		return "", fmt.Errorf("工作空间 kind/prefix 校验失败: kinds=%+v prefixes=%+v", wsKinds, wsPrefixes)
	}

	// Verify /api/v1/auth/me works via HttpOnly Cookie
	meBody, _, err := p.requestWithCookie("GET", "/api/v1/auth/me", "", "chatbot_session="+selfSession.Token, "", 200, 200)
	if err != nil {
		return "", err
	}
	if !bytes.Contains(meBody.Data, []byte(`"userId":"user-self"`)) {
		return "", fmt.Errorf("Cookie 认证 /api/v1/auth/me 返回异常: %s", meBody.Data)
	}

	// Verify username login for user-zhou
	body, _, err = p.request("POST", "/api/v1/auth/login", `{"identifier":"zhouyun","password":"password123"}`, "", "", 200, 200)
	if err != nil {
		return "", err
	}
	var zhouSession authSessionResp
	if err := json.Unmarshal(body.Data, &zhouSession); err != nil || zhouSession.Token == "" || zhouSession.Account.UserID != "user-zhou" || len(zhouSession.Workspaces) != 2 {
		return "", fmt.Errorf("login (zhouyun) 异常: %s", body.Data)
	}

	// Verify Personal Access Token (PAT) create, Bearer auth, list, revoke, and post-revoke 401
	patBody, _, err := p.request("POST", "/api/v1/auth/tokens", `{"name":"smoke-daemon","expiresInDays":7}`, selfSession.Token, "", 200, 200)
	if err != nil {
		return "", err
	}
	var patCreated struct {
		Token struct {
			ID          string `json:"id"`
			TokenPrefix string `json:"tokenPrefix"`
		} `json:"token"`
		PlainToken string `json:"plainToken"`
	}
	if err := json.Unmarshal(patBody.Data, &patCreated); err != nil || !strings.HasPrefix(patCreated.PlainToken, "pat_") || patCreated.Token.ID == "" {
		return "", fmt.Errorf("创建 PAT 返回异常: %s", patBody.Data)
	}
	meByPAT, _, err := p.request("GET", "/api/v1/auth/me", "", patCreated.PlainToken, "", 200, 200)
	if err != nil {
		return "", err
	}
	if !bytes.Contains(meByPAT.Data, []byte(`"userId":"user-self"`)) {
		return "", fmt.Errorf("PAT 认证 /api/v1/auth/me 返回异常: %s", meByPAT.Data)
	}
	if _, _, err := p.request("DELETE", "/api/v1/auth/tokens/"+patCreated.Token.ID, "", selfSession.Token, "", 200, 200); err != nil {
		return "", err
	}
	if _, _, err := p.request("GET", "/api/v1/auth/me", "", patCreated.PlainToken, "", http.StatusUnauthorized, http.StatusUnauthorized); err != nil {
		return "", err
	}
	fmt.Println("PASS 真实账号密码登录（Cookie + Bearer JWT）、/auth/me 与 PAT 创建/鉴权/吊销")

	// 4. Personal-rooted Agents + Org Mounting/Unmounting + Non-owner redaction/403
	body, _, err = p.request("GET", "/api/v1/agents", "", selfSession.Token, "ws-default", 200, 200)
	if err != nil {
		return "", err
	}
	type agentDTO struct {
		ID                  string   `json:"id"`
		OwnerID             string   `json:"ownerId"`
		MCPConfigJSON       string   `json:"mcpConfigJson"`
		MCPConfigRedacted   bool     `json:"mcpConfigRedacted"`
		MountedWorkspaceIDs []string `json:"mountedWorkspaceIds"`
	}
	var agents []agentDTO
	if err := json.Unmarshal(body.Data, &agents); err != nil || len(agents) != 5 {
		return "", fmt.Errorf("ws-default 应返回 5 个已挂载 Agent: %s", body.Data)
	}
	sawRedactedKimi := false
	for _, a := range agents {
		if a.ID == "agent-kimi" && a.OwnerID == "user-zhou" && a.MCPConfigRedacted && a.MCPConfigJSON == "" {
			sawRedactedKimi = true
		}
	}
	if !sawRedactedKimi {
		return "", fmt.Errorf("非所有者未对队友 agent-kimi 脱敏: %s", body.Data)
	}
	if _, _, err := p.request("GET", "/api/v1/agents/agent-kimi/env", "", selfSession.Token, "ws-default", http.StatusForbidden, http.StatusForbidden); err != nil {
		return "", err
	}
	if _, _, err := p.request("GET", "/api/v1/agents/agent-kimi/env", "", zhouSession.Token, "ws-default", 200, 200); err != nil {
		return "", err
	}
	// Non-owner unmount -> 403
	if _, _, err := p.request("DELETE", "/api/v1/workspaces/ws-default/agents/agent-kimi", "", selfSession.Token, "", http.StatusForbidden, http.StatusForbidden); err != nil {
		return "", err
	}
	// ws-lab starts with 1 mounted agent: agent-claude
	body, _, err = p.request("GET", "/api/v1/agents", "", selfSession.Token, "ws-lab", 200, 200)
	if err != nil {
		return "", err
	}
	var labAgents []agentDTO
	if err := json.Unmarshal(body.Data, &labAgents); err != nil || len(labAgents) != 1 || labAgents[0].ID != "agent-claude" {
		return "", fmt.Errorf("ws-lab 初始应仅挂载 agent-claude: %s", body.Data)
	}
	// Mount agent-codex into ws-lab
	body, _, err = p.request("POST", "/api/v1/workspaces/ws-lab/agents/agent-codex", "", selfSession.Token, "", 200, 200)
	if err != nil {
		return "", err
	}
	var mountedCodex agentDTO
	if err := json.Unmarshal(body.Data, &mountedCodex); err != nil || len(mountedCodex.MountedWorkspaceIDs) != 3 {
		return "", fmt.Errorf("挂载 agent-codex 到 ws-lab 返回异常: %s", body.Data)
	}
	body, _, err = p.request("GET", "/api/v1/agents", "", selfSession.Token, "ws-lab", 200, 200)
	if err != nil {
		return "", err
	}
	if err := json.Unmarshal(body.Data, &labAgents); err != nil || len(labAgents) != 2 {
		return "", fmt.Errorf("挂载后 ws-lab 应返回 2 个 Agent: %s", body.Data)
	}
	// Unmount agent-codex from ws-lab without deleting it
	body, _, err = p.request("DELETE", "/api/v1/workspaces/ws-lab/agents/agent-codex", "", selfSession.Token, "", 200, 200)
	if err != nil {
		return "", err
	}
	if err := json.Unmarshal(body.Data, &mountedCodex); err != nil || len(mountedCodex.MountedWorkspaceIDs) != 2 {
		return "", fmt.Errorf("卸载 agent-codex 后 mountedWorkspaceIds 异常: %s", body.Data)
	}
	body, _, err = p.request("GET", "/api/v1/agents?scope=all", "", selfSession.Token, "", 200, 200)
	if err != nil {
		return "", err
	}
	var allAgents []agentDTO
	if err := json.Unmarshal(body.Data, &allAgents); err != nil || len(allAgents) != 5 {
		return "", fmt.Errorf("卸载后全局 Agent 列表仍应保留 5 个去重 Agent: %s", body.Data)
	}
	fmt.Println("PASS 个人归属 Agent 多组织挂载/卸载不删除、全局去重与非所有者脱敏/403 保护")

	// 4b. Global Inbox Groups (?scope=all) + Global Contacts across workspace switch
	body, _, err = p.request("GET", "/api/v1/groups?scope=all", "", selfSession.Token, "ws-default", 200, 200)
	if err != nil {
		return "", err
	}
	var globalGroups []struct {
		ID          string `json:"id"`
		WorkspaceID string `json:"workspaceId"`
	}
	if err := json.Unmarshal(body.Data, &globalGroups); err != nil || len(globalGroups) != 7 {
		return "", fmt.Errorf("GET /api/v1/groups?scope=all 期望 7 个跨空间会话: %s", body.Data)
	}
	seenGroupWS := map[string]bool{}
	for _, g := range globalGroups {
		seenGroupWS[g.WorkspaceID] = true
	}
	if !seenGroupWS["ws-personal"] || !seenGroupWS["ws-default"] || !seenGroupWS["ws-lab"] {
		return "", fmt.Errorf("全局收件箱缺少空间会话: %+v", seenGroupWS)
	}
	body, _, err = p.request("GET", "/api/v1/contacts", "", selfSession.Token, "ws-lab", 200, 200)
	if err != nil {
		return "", err
	}
	var contacts struct {
		Friends        []json.RawMessage `json:"friends"`
		FriendRequests []json.RawMessage `json:"friendRequests"`
	}
	if err := json.Unmarshal(body.Data, &contacts); err != nil || len(contacts.Friends) != 2 || len(contacts.FriendRequests) != 2 {
		return "", fmt.Errorf("切换至 ws-lab 后个人联系人/好友申请丢失: %s", body.Data)
	}
	fmt.Println("PASS 全局收件箱（ws-personal + ws-default + ws-lab）与跨空间全局联系人")

	// 5. Custom Chinese issue status creation + atomic CreateIssue + status system message + delete migration
	body, _, err = p.request("POST", "/api/v1/issue-statuses", `{"name":"待验收","description":"等待最终验收","category":"started","color":"#f59e0b","icon":"three_quarters"}`, selfSession.Token, "ws-default", 200, 200)
	if err != nil {
		return "", err
	}
	var customStatus struct {
		ID  string `json:"id"`
		Key string `json:"key"`
	}
	if err := json.Unmarshal(body.Data, &customStatus); err != nil || customStatus.Key != "started_2" {
		return "", fmt.Errorf("中文自定义状态 key 推导错误: %s", body.Data)
	}
	body, _, err = p.request("POST", "/api/v1/issues", `{"title":"验收自定义状态与直聊","description":"自动建单聊并首条消息","status":"started_2","priority":"high","assigneeIds":["agent-codex"]}`, selfSession.Token, "ws-default", 200, 200)
	if err != nil {
		return "", err
	}
	var createdIssue struct {
		Issue struct {
			ID         string `json:"id"`
			Identifier string `json:"identifier"`
			Status     string `json:"status"`
			GroupID    string `json:"groupId"`
			ChatMode   string `json:"chatMode"`
		} `json:"issue"`
		Group struct {
			ID              string `json:"id"`
			IsDirect        bool   `json:"isDirect"`
			IssueID         string `json:"issueId"`
			IssueIdentifier string `json:"issueIdentifier"`
		} `json:"group"`
		OpeningMessage struct {
			Seq int64 `json:"seq"`
		} `json:"openingMessage"`
	}
	if err := json.Unmarshal(body.Data, &createdIssue); err != nil ||
		createdIssue.Issue.ChatMode != "direct" ||
		!createdIssue.Group.IsDirect ||
		createdIssue.Group.IssueID != createdIssue.Issue.ID ||
		createdIssue.OpeningMessage.Seq != 1 {
		return "", fmt.Errorf("原子创建 Issue 与绑定群聊校验失败: %s", body.Data)
	}
	// Delete custom status and confirm issue migrated to in_review
	if _, _, err := p.request("DELETE", "/api/v1/issue-statuses/"+customStatus.ID+"?fallbackStatusKey=in_review", "", selfSession.Token, "ws-default", 200, 200); err != nil {
		return "", err
	}
	body, _, err = p.request("GET", "/api/v1/issues", "", selfSession.Token, "ws-default", 200, 200)
	if err != nil {
		return "", err
	}
	var allIssues []struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	if err := json.Unmarshal(body.Data, &allIssues); err != nil {
		return "", err
	}
	migrated := false
	for _, it := range allIssues {
		if it.ID == createdIssue.Issue.ID && it.Status == "in_review" {
			migrated = true
		}
	}
	if !migrated {
		return "", fmt.Errorf("删除自定义状态后任务未迁移到 in_review: %s", body.Data)
	}
	fmt.Println("PASS 中文自定义状态(待验收->started_2)、原子 CreateIssue 建聊与删除迁移")

	// 6. Global SSE (workspaceId=all) receiving cross-workspace live events + Idempotent SendMessage + Streaming + Cancel + Recall
	sseCh, closeSSE, err := openSSE(p.ctx, fmt.Sprintf("%s/api/v1/events/stream?token=%s&workspaceId=all", p.base, selfSession.Token))
	if err != nil {
		return "", err
	}
	defer closeSSE()

	// Send a message in ws-personal (grp-dm-claude) and confirm global SSE receives it live!
	if _, _, err := p.request("POST", "/api/v1/groups/grp-dm-claude/messages", `{"text":"个人空间实时同步校验","opKey":"smoke-personal-001"}`, selfSession.Token, "ws-personal", 200, 200); err != nil {
		return "", err
	}
	gotPersonalEvent := false
	personalDeadline := time.After(3 * time.Second)
	for !gotPersonalEvent {
		select {
		case ev, ok := <-sseCh:
			if !ok {
				return "", fmt.Errorf("全局 SSE 流提前关闭")
			}
			if ev.Type == "message.created" && ev.GroupID == "grp-dm-claude" {
				gotPersonalEvent = true
			}
		case <-personalDeadline:
			return "", fmt.Errorf("全局 SSE 未收到 ws-personal (grp-dm-claude) 实时事件")
		}
	}

	// Start a real temporary smoke daemon over /api/v1/daemon/register + /api/v1/daemon/ws
	// so streaming checks exercise the real daemon pipeline instead of simulated replies.
	claimedCodex, closeSmokeDaemon, err := p.startSmokeDaemon(selfSession.Token)
	if err != nil {
		return "", err
	}
	defer closeSmokeDaemon()

	// Send idempotent message twice with same opKey in ws-default (grp-arch) on the SAME global SSE stream
	msgPayload := `{"text":"@Claude 架构师 请审查本次流式协议","opKey":"smoke-op-001"}`
	body1, _, err := p.request("POST", "/api/v1/groups/grp-arch/messages", msgPayload, selfSession.Token, "ws-default", 200, 200)
	if err != nil {
		return "", err
	}
	var sent1, sent2 struct {
		ID  string `json:"id"`
		Seq int64  `json:"seq"`
	}
	if err := json.Unmarshal(body1.Data, &sent1); err != nil || sent1.Seq <= 0 {
		return "", fmt.Errorf("发送消息返回异常: %s", body1.Data)
	}

	// Collect full SSE streaming lifecycle: reasoning, tool-call-start, tool-call-result, text, completed
	var gotThinkingStart, gotReasoning, gotToolStart, gotToolResult, gotText, gotCompleted bool
	streamDeadline := time.After(5 * time.Second)
	for !(gotThinkingStart && gotReasoning && gotToolStart && gotToolResult && gotText && gotCompleted) {
		select {
		case ev, ok := <-sseCh:
			if !ok {
				return "", fmt.Errorf("SSE 流提前关闭")
			}
			if ev.GroupID != "grp-arch" {
				continue
			}
			switch ev.Type {
			case "agent.thinking":
				if ev.Thinking != nil && *ev.Thinking {
					gotThinkingStart = true
				}
			case "message.part.delta":
				switch ev.PartType {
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
				if ev.Status == "sent" {
					gotCompleted = true
				}
			}
		case <-streamDeadline:
			return "", fmt.Errorf("等待 SSE 完整流式事件超时 (thinking=%v reasoning=%v toolStart=%v toolResult=%v text=%v completed=%v)",
				gotThinkingStart, gotReasoning, gotToolStart, gotToolResult, gotText, gotCompleted)
		}
	}

	// Verify idempotent re-send returns exact same message id & seq
	body2, _, err := p.request("POST", "/api/v1/groups/grp-arch/messages", msgPayload, selfSession.Token, "ws-default", 200, 200)
	if err != nil {
		return "", err
	}
	if err := json.Unmarshal(body2.Data, &sent2); err != nil || sent2.ID != sent1.ID || sent2.Seq != sent1.Seq {
		return "", fmt.Errorf("opKey 幂等校验失败: first=%+v second=%+v", sent1, sent2)
	}

	// Trigger a live Codex daemon task and cancel it via /cancel
	if _, _, err := p.request("POST", "/api/v1/groups/grp-arch/messages", `{"text":"@Codex 帮我生成完整报告","opKey":"smoke-op-cancel"}`, selfSession.Token, "ws-default", 200, 200); err != nil {
		return "", err
	}
	select {
	case <-claimedCodex:
	case <-time.After(3 * time.Second):
		return "", fmt.Errorf("等待 smoke daemon 领取 Codex 任务超时")
	}
	if _, _, err := p.request("POST", "/api/v1/groups/grp-arch/cancel", "", selfSession.Token, "ws-default", 200, 200); err != nil {
		return "", err
	}

	// Recall our first message and verify status == recalled
	recallBody, _, err := p.request("POST", fmt.Sprintf("/api/v1/groups/grp-arch/messages/%d/recall", sent1.Seq), "", selfSession.Token, "ws-default", 200, 200)
	if err != nil {
		return "", err
	}
	var recalled struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(recallBody.Data, &recalled); err != nil || recalled.Status != "recalled" {
		return "", fmt.Errorf("撤回消息状态错误: %s", recallBody.Data)
	}
	closeSSE()
	fmt.Println("PASS 全局 SSE（workspaceId=all 跨 ws-personal & ws-default + reasoning/tool-call/text/completed）、幂等发消息、取消生成与撤回")
	return ping.RequestID, nil
}

func run(ctx context.Context) (err error) {
	if _, err := os.Stat("go.mod"); err != nil {
		return fmt.Errorf("请从 backend 根目录运行 go run ./scripts/smoke")
	}
	dir, err := os.MkdirTemp("", "chatbot-backend-smoke-")
	if err != nil {
		return err
	}
	fmt.Println("验证资料保留在", dir)
	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	gatewayBin, imBin := filepath.Join(dir, "gateway"+ext), filepath.Join(dir, "im"+ext)
	for _, target := range []struct{ output, pkg string }{{gatewayBin, "./gateway"}, {imBin, "./services/im/cmd"}} {
		cmd := exec.CommandContext(ctx, "go", "build", "-buildvcs=false", "-o", target.output, target.pkg)
		if output, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("构建 %s 失败: %w\n%s", target.pkg, err, output)
		}
	}
	rpcAddr, err := freeAddr()
	if err != nil {
		return err
	}
	httpAddr, err := freeAddr()
	if err != nil {
		return err
	}
	for httpAddr == rpcAddr {
		httpAddr, err = freeAddr()
		if err != nil {
			return err
		}
	}
	imConfig, gatewayConfig := filepath.Join(dir, "im.yaml"), filepath.Join(dir, "gateway.yaml")
	if err := os.WriteFile(imConfig, fmt.Appendf(nil, "rpc:\n  addr: %s\n  name: im-smoke\nstorage:\n  driver: memory\n", rpcAddr), 0600); err != nil {
		return err
	}
	if err := os.WriteFile(gatewayConfig, fmt.Appendf(nil, "server:\n  addr: %s\nrpc:\n  addr: %s\n  name: im-smoke\n  timeout-ms: 2000\n", httpAddr, rpcAddr), 0600); err != nil {
		return err
	}
	var random [32]byte
	if _, err := rand.Read(random[:]); err != nil {
		return err
	}
	secret := hex.EncodeToString(random[:])
	env := childEnvironment(os.Environ(), secret)
	imProc, err := start(imBin, imConfig, filepath.Join(dir, "im.log"), env)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, imProc.stop()) }()
	gatewayProc, err := start(gatewayBin, gatewayConfig, filepath.Join(dir, "gateway.log"), env)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, gatewayProc.stop()) }()

	wrongToken, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{
		Subject:   "user-self",
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
	}).SignedString([]byte(secret + "wrong-key"))
	if err != nil {
		return err
	}
	client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}
	defer client.CloseIdleConnections()
	p := probe{ctx: ctx, client: client, base: "http://" + httpAddr, wrongToken: wrongToken}
	if err := p.waitReady(gatewayProc); err != nil {
		return err
	}
	requestID, err := p.check()
	if err != nil {
		return err
	}
	if err := imProc.stop(); err != nil {
		return err
	}
	if _, _, err := p.request("GET", "/api/v1/ping", "", "", "", http.StatusServiceUnavailable, http.StatusServiceUnavailable); err != nil {
		return err
	}
	if _, _, err := p.request("GET", "/ready", "", "", "", 200, 200); err != nil {
		return err
	}
	fmt.Println("PASS 下游退出返回 503，进程探针仍可用")
	if err := gatewayProc.stop(); err != nil {
		return err
	}
	for _, name := range []string{"gateway", "im"} {
		data, err := os.ReadFile(filepath.Join(dir, name+".log"))
		if err != nil {
			return err
		}
		if !bytes.Contains(data, []byte(requestID)) {
			return fmt.Errorf("%s 日志缺少跨进程 request_id %s", name, requestID)
		}
		if bytes.Contains(data, []byte(`"subject":"forged-user"`)) {
			return fmt.Errorf("%s 信任了伪造身份 Header", name)
		}
		if name == "gateway" && !bytes.Contains(data, []byte(`"subject":"user-self"`)) {
			return fmt.Errorf("网关日志缺少 JWT 中的认证身份")
		}
	}
	fmt.Println("PASS 两个进程日志包含同一 request_id，JWT 身份未被 Header 覆盖")
	fmt.Println("PASS 真实子进程已退出，smoke 完成")
	return nil
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "FAIL", err)
		os.Exit(1)
	}
}
