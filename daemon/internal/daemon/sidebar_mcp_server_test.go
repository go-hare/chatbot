package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"chatbot/daemon/pkg/agent"
	"chatbot/daemon/pkg/protocol"
)

type mockElectronBridge struct {
	mu             sync.Mutex
	masterToken    string
	tabs           []SidebarBrowserTab
	activeTabKey   string
	lastOpenTab    map[string]any
	lastAction     map[string]any
	lastWebMcpList map[string]any
	lastWebMcpCall map[string]any
	lastRelease    map[string]any
	actionCalls    int
	openTabCalls   int
	actionHandler  func(w http.ResponseWriter, body map[string]any)
	webMcpHandler  func(w http.ResponseWriter, body map[string]any)
	server         *httptest.Server
}

func newMockElectronBridge(t *testing.T, masterToken string) *mockElectronBridge {
	t.Helper()
	b := &mockElectronBridge{
		masterToken: masterToken,
	}
	b.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+b.masterToken {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"invalid master token"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/tabs":
			b.mu.Lock()
			resp := SidebarBrowserTabsResponse{
				Tabs:         append([]SidebarBrowserTab(nil), b.tabs...),
				ActiveTabKey: b.activeTabKey,
			}
			b.mu.Unlock()
			_ = json.NewEncoder(w).Encode(resp)

		case "/v1/tabs/open":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			b.mu.Lock()
			b.openTabCalls++
			b.lastOpenTab = body
			scopeID, _ := body["scopeId"].(string)
			urlStr, _ := body["url"].(string)
			b.mu.Unlock()
			_ = json.NewEncoder(w).Encode(SidebarBrowserOpenTabResult{
				OK:      true,
				ScopeID: scopeID,
				TabID:   "tab-new-1",
				TabKey:  scopeID + ":tab-new-1",
				URL:     urlStr,
				Title:   "Opened Page",
			})

		case "/v1/action":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			b.mu.Lock()
			b.actionCalls++
			b.lastAction = body
			handler := b.actionHandler
			b.mu.Unlock()
			if handler != nil {
				handler(w, body)
				return
			}
			tabKey, _ := body["tabKey"].(string)
			res := SidebarBrowserActionResult{
				OK:           true,
				TabKey:       tabKey,
				URL:          "https://example.test/page",
				Title:        "Example Page",
				TextSnapshot: "Hello from sidebar browser",
			}
			if includeShot, _ := body["includeScreenshot"].(bool); includeShot {
				res.ScreenshotBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
			}
			_ = json.NewEncoder(w).Encode(res)

		case "/v1/webmcp/list":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			b.mu.Lock()
			b.lastWebMcpList = body
			b.mu.Unlock()
			_ = json.NewEncoder(w).Encode(SidebarBrowserWebMcpListResult{
				OK:              true,
				NativeAvailable: true,
				Tools: []SidebarBrowserWebMcpTool{
					{Name: "search_docs", Description: "Search page docs"},
				},
			})

		case "/v1/webmcp/call":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			b.mu.Lock()
			b.lastWebMcpCall = body
			handler := b.webMcpHandler
			b.mu.Unlock()
			if handler != nil {
				handler(w, body)
				return
			}
			_ = json.NewEncoder(w).Encode(SidebarBrowserWebMcpCallResult{
				OK:         true,
				ResultJson: `{"hits":3}`,
			})

		case "/v1/release":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			b.mu.Lock()
			b.lastRelease = body
			b.mu.Unlock()
			tabKey, _ := body["tabKey"].(string)
			_ = json.NewEncoder(w).Encode(SidebarBrowserReleaseResult{
				OK:       true,
				TabKey:   tabKey,
				Released: true,
			})

		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":"not found"}`))
		}
	}))
	t.Cleanup(b.server.Close)
	return b
}

func postMCPRequest(t *testing.T, endpoint, bearer string, hostOverride string, payload any) (*http.Response, []byte) {
	t.Helper()
	var raw []byte
	switch v := payload.(type) {
	case string:
		raw = []byte(v)
	default:
		var err error
		raw, err = json.Marshal(payload)
		if err != nil {
			t.Fatalf("marshal MCP request: %v", err)
		}
	}
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("new HTTP request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	if hostOverride != "" {
		req.Host = hostOverride
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", endpoint, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read response body: %v", err)
	}
	return resp, body
}

func TestSidebarBrowserMcpServerProtocolAuthAndTokens(t *testing.T) {
	t.Parallel()

	const masterSecret = "electron-master-bridge-secret-xyz"
	bridge := newMockElectronBridge(t, masterSecret)
	client, err := NewSidebarBrowserClient(bridge.server.URL, masterSecret)
	if err != nil {
		t.Fatalf("NewSidebarBrowserClient: %v", err)
	}
	mcpSrv, err := NewSidebarBrowserMcpServer(client, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("NewSidebarBrowserMcpServer: %v", err)
	}
	t.Cleanup(func() { _ = mcpSrv.Close() })

	// 1. Stable token per (ScopeID, AgentID, AgentName, AllowBrowser) and distinct across scopes/agents.
	ep1, tok1 := mcpSrv.IssueScope(SidebarMcpScope{ScopeID: "grp-a", AgentID: "agent-1", AgentName: "Claude", AllowBrowser: true})
	ep2, tok2 := mcpSrv.IssueScope(SidebarMcpScope{ScopeID: " grp-a ", AgentID: " agent-1 ", AgentName: " Claude ", AllowBrowser: true})
	_, tokOtherGroup := mcpSrv.IssueScope(SidebarMcpScope{ScopeID: "grp-b", AgentID: "agent-1", AgentName: "Claude", AllowBrowser: true})
	_, tokOtherAgent := mcpSrv.IssueScope(SidebarMcpScope{ScopeID: "grp-a", AgentID: "agent-2", AgentName: "Codex", AllowBrowser: true})
	_, tokNoBrowser := mcpSrv.IssueScope(SidebarMcpScope{ScopeID: "grp-a", AgentID: "agent-1", AgentName: "Claude", AllowBrowser: false})

	if ep1 == "" || ep1 != ep2 || !strings.HasPrefix(ep1, "http://127.0.0.1:") || !strings.HasSuffix(ep1, "/mcp") {
		t.Fatalf("unexpected endpoint URL: %q / %q", ep1, ep2)
	}
	if tok1 != tok2 {
		t.Fatalf("expected stable token for identical scope, got %q != %q", tok1, tok2)
	}
	if len(tok1) != 64 {
		t.Fatalf("expected 64-char hex token (32 bytes), got len=%d (%q)", len(tok1), tok1)
	}
	if tok1 == masterSecret || tokOtherGroup == masterSecret || tokOtherAgent == masterSecret {
		t.Fatal("scope token must never equal master Electron bridge secret")
	}
	if tok1 == tokOtherGroup || tok1 == tokOtherAgent || tokOtherGroup == tokOtherAgent {
		t.Fatal("distinct scopes/agents must receive distinct tokens")
	}

	// 2. Auth and Host header guards.
	resp, _ := postMCPRequest(t, ep1, "", "", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"})
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing bearer status = %d, want 401", resp.StatusCode)
	}

	resp, _ = postMCPRequest(t, ep1, "wrong-token", "", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"})
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong bearer status = %d, want 401", resp.StatusCode)
	}

	resp, _ = postMCPRequest(t, ep1, masterSecret, "", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"})
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("master bridge secret must not authenticate to MCP server: status = %d, want 401", resp.StatusCode)
	}

	resp, _ = postMCPRequest(t, ep1, tok1, "evil.example.com:8080", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"})
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("bad Host header status = %d, want 403", resp.StatusCode)
	}

	// localhost:<port> must be accepted by the DNS rebinding guard.
	port := strings.TrimSuffix(strings.TrimPrefix(ep1, "http://127.0.0.1:"), "/mcp")
	resp, _ = postMCPRequest(t, ep1, tok1, "localhost:"+port, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("localhost Host header status = %d, want 200", resp.StatusCode)
	}

	// 3. GET -> 405 Method Not Allowed, DELETE -> 200 OK.
	getReq, _ := http.NewRequest(http.MethodGet, ep1, nil)
	getReq.Header.Set("Authorization", "Bearer "+tok1)
	getResp, err := http.DefaultClient.Do(getReq)
	if err != nil {
		t.Fatalf("GET /mcp: %v", err)
	}
	_ = getResp.Body.Close()
	if getResp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("GET /mcp status = %d, want 405", getResp.StatusCode)
	}

	delReq, _ := http.NewRequest(http.MethodDelete, ep1, nil)
	delReq.Header.Set("Authorization", "Bearer "+tok1)
	delResp, err := http.DefaultClient.Do(delReq)
	if err != nil {
		t.Fatalf("DELETE /mcp: %v", err)
	}
	_ = delResp.Body.Close()
	if delResp.StatusCode != http.StatusOK {
		t.Fatalf("DELETE /mcp status = %d, want 200", delResp.StatusCode)
	}

	// 4. initialize (echo version & default version).
	resp, body := postMCPRequest(t, ep1, tok1, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params":  map[string]any{"protocolVersion": "2025-06-18"},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("initialize status = %d, body = %s", resp.StatusCode, string(body))
	}
	if resp.Header.Get("Mcp-Session-Id") == "" {
		t.Fatal("expected Mcp-Session-Id response header on initialize")
	}
	var initResp struct {
		Result struct {
			ProtocolVersion string `json:"protocolVersion"`
			Capabilities    struct {
				Tools struct {
					ListChanged bool `json:"listChanged"`
				} `json:"tools"`
			} `json:"capabilities"`
			ServerInfo struct {
				Name    string `json:"name"`
				Version string `json:"version"`
			} `json:"serverInfo"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &initResp); err != nil {
		t.Fatalf("unmarshal initialize response: %v (%s)", err, string(body))
	}
	if initResp.Result.ProtocolVersion != "2025-06-18" ||
		initResp.Result.ServerInfo.Name != "chatbot_browser" ||
		initResp.Result.ServerInfo.Version != "1.0.0" {
		t.Fatalf("unexpected initialize result: %+v", initResp.Result)
	}

	_, bodyDefault := postMCPRequest(t, ep1, tok1, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "initialize",
	})
	var initDefaultResp struct {
		Result struct {
			ProtocolVersion string `json:"protocolVersion"`
		} `json:"result"`
	}
	if err := json.Unmarshal(bodyDefault, &initDefaultResp); err != nil {
		t.Fatalf("unmarshal default initialize response: %v", err)
	}
	if initDefaultResp.Result.ProtocolVersion != "2025-03-26" {
		t.Fatalf("default protocolVersion = %q, want 2025-03-26", initDefaultResp.Result.ProtocolVersion)
	}

	// 5. notifications/initialized -> 202 Accepted with empty body.
	resp, body = postMCPRequest(t, ep1, tok1, "", map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	})
	if resp.StatusCode != http.StatusAccepted || len(body) != 0 {
		t.Fatalf("notifications/initialized = (%d, %q), want (202, empty)", resp.StatusCode, string(body))
	}

	// 6. ping -> {}.
	resp, body = postMCPRequest(t, ep1, tok1, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "ping",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("ping status = %d", resp.StatusCode)
	}
	var pingResp struct {
		Result map[string]any `json:"result"`
	}
	if err := json.Unmarshal(body, &pingResp); err != nil || pingResp.Result == nil || len(pingResp.Result) != 0 {
		t.Fatalf("unexpected ping response: %s", string(body))
	}

	// 7. tools/list -> all 7 tools (6 browser + chatbot_ask_options) when AllowBrowser is true.
	resp, body = postMCPRequest(t, ep1, tok1, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "tools/list",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("tools/list status = %d", resp.StatusCode)
	}
	var listResp struct {
		Result struct {
			Tools []mcpToolDefinition `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &listResp); err != nil {
		t.Fatalf("unmarshal tools/list: %v", err)
	}
	wantTools := []string{
		"chatbot_browser_open_tab",
		"chatbot_browser_list_tabs",
		"chatbot_browser_action",
		"chatbot_browser_webmcp_list",
		"chatbot_browser_webmcp_call",
		"chatbot_browser_release",
		"chatbot_ask_options",
	}
	if len(listResp.Result.Tools) != len(wantTools) {
		t.Fatalf("tools/list count = %d, want %d", len(listResp.Result.Tools), len(wantTools))
	}
	gotNames := make(map[string]bool, len(listResp.Result.Tools))
	for _, tool := range listResp.Result.Tools {
		gotNames[tool.Name] = true
		if tool.Description == "" || tool.InputSchema == nil {
			t.Fatalf("tool %q missing description or inputSchema", tool.Name)
		}
	}
	for _, name := range wantTools {
		if !gotNames[name] {
			t.Fatalf("tools/list missing expected tool %q", name)
		}
	}

	// 8. Scope with AllowBrowser=false exposes only chatbot_ask_options and blocks browser tool calls.
	if tokNoBrowser == tok1 {
		t.Fatal("AllowBrowser=false scope must receive a distinct token from AllowBrowser=true")
	}
	resp, body = postMCPRequest(t, ep1, tokNoBrowser, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      5,
		"method":  "tools/list",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("tools/list (no-browser) status = %d", resp.StatusCode)
	}
	var noBrowserListResp struct {
		Result struct {
			Tools []mcpToolDefinition `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &noBrowserListResp); err != nil {
		t.Fatalf("unmarshal no-browser tools/list: %v", err)
	}
	if len(noBrowserListResp.Result.Tools) != 1 || noBrowserListResp.Result.Tools[0].Name != "chatbot_ask_options" {
		t.Fatalf("no-browser tools/list = %+v, want only chatbot_ask_options", noBrowserListResp.Result.Tools)
	}
	forbiddenRes := callMcpTool(t, ep1, tokNoBrowser, "chatbot_browser_open_tab", map[string]any{
		"url": "https://example.test",
	})
	if !forbiddenRes.IsError || !strings.Contains(forbiddenRes.Content[0].Text, "BROWSER_FORBIDDEN") {
		t.Fatalf("expected BROWSER_FORBIDDEN error when AllowBrowser=false, got %+v", forbiddenRes)
	}
}

func callMcpTool(t *testing.T, endpoint, token, toolName string, args map[string]any) mcpToolCallResult {
	t.Helper()
	resp, body := postMCPRequest(t, endpoint, token, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      10,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      toolName,
			"arguments": args,
		},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("tools/call %s HTTP status = %d, body = %s", toolName, resp.StatusCode, string(body))
	}
	var rpcResp struct {
		Result *mcpToolCallResult `json:"result"`
		Error  *mcpJSONRPCError   `json:"error"`
	}
	if err := json.Unmarshal(body, &rpcResp); err != nil {
		t.Fatalf("unmarshal tools/call %s: %v (%s)", toolName, err, string(body))
	}
	if rpcResp.Error != nil {
		t.Fatalf("unexpected JSON-RPC error for %s: %+v", toolName, rpcResp.Error)
	}
	if rpcResp.Result == nil {
		t.Fatalf("missing result for %s: %s", toolName, string(body))
	}
	return *rpcResp.Result
}

func TestSidebarBrowserMcpToolsScopingProxyingAndErrors(t *testing.T) {
	t.Parallel()

	const masterSecret = "master-secret-tools-test"
	bridge := newMockElectronBridge(t, masterSecret)
	bridge.tabs = []SidebarBrowserTab{
		{TabKey: "grp-1:tab-1", URL: "https://one.example.test", Title: "One", Visible: true},
		{TabKey: "other-group:tab-9", URL: "https://secret.example.test", Title: "Secret Other Group", Visible: true},
	}
	bridge.activeTabKey = "other-group:tab-9"

	client, err := NewSidebarBrowserClient(bridge.server.URL, masterSecret)
	if err != nil {
		t.Fatalf("NewSidebarBrowserClient: %v", err)
	}
	mcpSrv, err := NewSidebarBrowserMcpServer(client, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("NewSidebarBrowserMcpServer: %v", err)
	}
	t.Cleanup(func() { _ = mcpSrv.Close() })

	ep, tok := mcpSrv.IssueScope(SidebarMcpScope{
		ScopeID:      "grp-1",
		AgentID:      "agent-claude-1",
		AgentName:    "Claude Code",
		AllowBrowser: true,
	})

	// 1. chatbot_browser_open_tab defaults background=false and enforces scope & agent identity.
	openRes := callMcpTool(t, ep, tok, "chatbot_browser_open_tab", map[string]any{
		"url": "https://www.baidu.com",
	})
	if openRes.IsError {
		t.Fatalf("chatbot_browser_open_tab returned error: %+v", openRes)
	}
	bridge.mu.Lock()
	gotOpen := bridge.lastOpenTab
	bridge.mu.Unlock()
	if gotOpen["scopeId"] != "grp-1" || gotOpen["agentId"] != "agent-claude-1" ||
		gotOpen["agentName"] != "Claude Code" || gotOpen["url"] != "https://www.baidu.com" ||
		gotOpen["background"] != false {
		t.Fatalf("unexpected proxied open_tab payload: %+v", gotOpen)
	}

	// Invalid URL scheme rejected before hitting Electron bridge.
	prevOpenCalls := bridge.openTabCalls
	badURLRes := callMcpTool(t, ep, tok, "chatbot_browser_open_tab", map[string]any{
		"url": "file:///etc/passwd",
	})
	if !badURLRes.IsError {
		t.Fatalf("expected isError=true for file:// URL, got %+v", badURLRes)
	}
	if bridge.openTabCalls != prevOpenCalls {
		t.Fatal("invalid URL must be rejected before calling Electron bridge")
	}

	// 2. chatbot_browser_list_tabs filters out other-group tabs and clears foreign activeTabKey.
	listRes := callMcpTool(t, ep, tok, "chatbot_browser_list_tabs", map[string]any{})
	if listRes.IsError || len(listRes.Content) != 1 {
		t.Fatalf("unexpected list_tabs result: %+v", listRes)
	}
	var tabsResp SidebarBrowserTabsResponse
	if err := json.Unmarshal([]byte(listRes.Content[0].Text), &tabsResp); err != nil {
		t.Fatalf("unmarshal list_tabs payload: %v", err)
	}
	if len(tabsResp.Tabs) != 1 || tabsResp.Tabs[0].TabKey != "grp-1:tab-1" {
		t.Fatalf("cross-group isolation broken in list_tabs: %+v", tabsResp.Tabs)
	}
	if tabsResp.ActiveTabKey != "" {
		t.Fatalf("expected foreign activeTabKey to be cleared, got %q", tabsResp.ActiveTabKey)
	}

	// 3. chatbot_browser_action rejects cross-scope tabKey without calling Electron bridge.
	crossRes := callMcpTool(t, ep, tok, "chatbot_browser_action", map[string]any{
		"tabKey": "other-group:tab-9",
		"kind":   "snapshot",
	})
	if !crossRes.IsError || !strings.Contains(crossRes.Content[0].Text, "CROSS_SCOPE_FORBIDDEN") {
		t.Fatalf("expected CROSS_SCOPE_FORBIDDEN error, got %+v", crossRes)
	}
	if bridge.actionCalls != 0 {
		t.Fatalf("cross-scope action should never reach bridge, actionCalls=%d", bridge.actionCalls)
	}

	// 4. chatbot_browser_action resolves omitted tabKey from current scope, injects agent identity,
	//    and separates screenshotBase64 into an MCP image block without duplicating it in JSON text.
	actRes := callMcpTool(t, ep, tok, "chatbot_browser_action", map[string]any{
		"kind":              "snapshot",
		"includeScreenshot": true,
	})
	if actRes.IsError {
		t.Fatalf("chatbot_browser_action returned error: %+v", actRes)
	}
	if len(actRes.Content) != 2 {
		t.Fatalf("expected 2 content blocks (text + image), got %d: %+v", len(actRes.Content), actRes.Content)
	}
	if actRes.Content[0].Type != "text" || strings.Contains(actRes.Content[0].Text, "screenshotBase64") {
		t.Fatalf("text block should omit screenshotBase64: %+v", actRes.Content[0])
	}
	if actRes.Content[1].Type != "image" || actRes.Content[1].MimeType != "image/png" || actRes.Content[1].Data == "" {
		t.Fatalf("expected PNG image content block, got %+v", actRes.Content[1])
	}
	bridge.mu.Lock()
	gotAction := bridge.lastAction
	bridge.mu.Unlock()
	if gotAction["tabKey"] != "grp-1:tab-1" || gotAction["agentId"] != "agent-claude-1" || gotAction["agentName"] != "Claude Code" {
		t.Fatalf("unexpected proxied action body: %+v", gotAction)
	}

	// 5. 409 TAB_LOCKED returns MCP tool result with isError=true, owner details, and suggestion.
	bridge.mu.Lock()
	bridge.actionHandler = func(w http.ResponseWriter, _ map[string]any) {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{
			"ok": false,
			"errorCode": "TAB_LOCKED",
			"error": "Tab is currently controlled by another agent",
			"lockedByAgentId": "agent-codex-2",
			"lockedByAgentName": "Codex 工程师"
		}`))
	}
	bridge.mu.Unlock()

	lockedRes := callMcpTool(t, ep, tok, "chatbot_browser_action", map[string]any{
		"tabKey":   "grp-1:tab-1",
		"kind":     "click",
		"selector": "#submit",
	})
	if !lockedRes.IsError {
		t.Fatalf("expected isError=true for 409 TAB_LOCKED, got %+v", lockedRes)
	}
	errText := lockedRes.Content[0].Text
	for _, want := range []string{"TAB_LOCKED", "Codex 工程师", "chatbot_browser_open_tab"} {
		if !strings.Contains(errText, want) {
			t.Fatalf("TAB_LOCKED error missing %q: %s", want, errText)
		}
	}
	if strings.Contains(errText, masterSecret) {
		t.Fatalf("error text leaked master secret: %s", errText)
	}

	// 6. chatbot_browser_webmcp_list, chatbot_browser_webmcp_call, chatbot_browser_release scoping & proxying.
	if res := callMcpTool(t, ep, tok, "chatbot_browser_webmcp_list", map[string]any{"tabKey": "other-group:tab-9"}); !res.IsError {
		t.Fatalf("expected cross-scope webmcp_list rejection, got %+v", res)
	}
	wmListRes := callMcpTool(t, ep, tok, "chatbot_browser_webmcp_list", map[string]any{"tabKey": "grp-1:tab-1"})
	if wmListRes.IsError || !strings.Contains(wmListRes.Content[0].Text, "search_docs") {
		t.Fatalf("unexpected webmcp_list result: %+v", wmListRes)
	}

	if res := callMcpTool(t, ep, tok, "chatbot_browser_webmcp_call", map[string]any{"tabKey": "other-group:tab-9", "name": "search_docs"}); !res.IsError {
		t.Fatalf("expected cross-scope webmcp_call rejection, got %+v", res)
	}
	wmCallRes := callMcpTool(t, ep, tok, "chatbot_browser_webmcp_call", map[string]any{
		"tabKey":    "grp-1:tab-1",
		"name":      "search_docs",
		"timeoutMs": 5000,
	})
	if wmCallRes.IsError || len(wmCallRes.Content) != 1 {
		t.Fatalf("unexpected webmcp_call result: %+v", wmCallRes)
	}
	var decodedWMCall SidebarBrowserWebMcpCallResult
	if err := json.Unmarshal([]byte(wmCallRes.Content[0].Text), &decodedWMCall); err != nil {
		t.Fatalf("unmarshal webmcp_call result: %v (%s)", err, wmCallRes.Content[0].Text)
	}
	if !decodedWMCall.OK || decodedWMCall.ResultJson != `{"hits":3}` {
		t.Fatalf("unexpected decoded webmcp_call result: %+v", decodedWMCall)
	}
	bridge.mu.Lock()
	gotWMCall := bridge.lastWebMcpCall
	bridge.mu.Unlock()
	if gotWMCall["argsJson"] != "{}" || gotWMCall["agentId"] != "agent-claude-1" || gotWMCall["agentName"] != "Claude Code" {
		t.Fatalf("unexpected proxied webmcp_call body: %+v", gotWMCall)
	}

	if res := callMcpTool(t, ep, tok, "chatbot_browser_release", map[string]any{"tabKey": "other-group:tab-9"}); !res.IsError {
		t.Fatalf("expected cross-scope release rejection, got %+v", res)
	}
	relRes := callMcpTool(t, ep, tok, "chatbot_browser_release", map[string]any{"tabKey": "grp-1:tab-1"})
	if relRes.IsError {
		t.Fatalf("unexpected release result: %+v", relRes)
	}
	bridge.mu.Lock()
	gotRel := bridge.lastRelease
	bridge.mu.Unlock()
	if gotRel["tabKey"] != "grp-1:tab-1" || gotRel["agentId"] != "agent-claude-1" {
		t.Fatalf("unexpected proxied release body: %+v", gotRel)
	}

	// 7. Action without tabKey in an empty scope returns clear error.
	_, tokEmpty := mcpSrv.IssueScope(SidebarMcpScope{ScopeID: "grp-empty", AgentID: "agent-1", AgentName: "Claude", AllowBrowser: true})
	noTabRes := callMcpTool(t, ep, tokEmpty, "chatbot_browser_action", map[string]any{"kind": "snapshot"})
	if !noTabRes.IsError || !strings.Contains(noTabRes.Content[0].Text, "NO_TAB_IN_SCOPE") {
		t.Fatalf("expected NO_TAB_IN_SCOPE error, got %+v", noTabRes)
	}
}

func TestSidebarMcpServerNilClientAndAskOptions(t *testing.T) {
	t.Parallel()

	mcpSrv, err := NewSidebarBrowserMcpServer(nil, nil)
	if err != nil {
		t.Fatalf("NewSidebarBrowserMcpServer(nil, nil): %v", err)
	}
	t.Cleanup(func() { _ = mcpSrv.Close() })

	// Even when AllowBrowser is requested, a nil client must never expose or execute browser tools.
	ep, tok := mcpSrv.IssueScope(SidebarMcpScope{
		ScopeID:      "grp-web",
		AgentID:      "agent-1",
		AgentName:    "Claude",
		AllowBrowser: true,
	})

	resp, body := postMCPRequest(t, ep, tok, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/list",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("tools/list status = %d, body = %s", resp.StatusCode, string(body))
	}
	var listResp struct {
		Result struct {
			Tools []mcpToolDefinition `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &listResp); err != nil {
		t.Fatalf("unmarshal tools/list: %v", err)
	}
	if len(listResp.Result.Tools) != 1 || listResp.Result.Tools[0].Name != "chatbot_ask_options" {
		t.Fatalf("tools/list with nil client = %+v, want only chatbot_ask_options", listResp.Result.Tools)
	}
	if listResp.Result.Tools[0].Description == "" || listResp.Result.Tools[0].InputSchema == nil {
		t.Fatalf("chatbot_ask_options missing description or inputSchema: %+v", listResp.Result.Tools[0])
	}

	// Browser tools must return isError=true when client is nil.
	openRes := callMcpTool(t, ep, tok, "chatbot_browser_open_tab", map[string]any{
		"url": "https://example.test",
	})
	if !openRes.IsError || !strings.Contains(openRes.Content[0].Text, "BROWSER_UNAVAILABLE") {
		t.Fatalf("expected BROWSER_UNAVAILABLE for chatbot_browser_open_tab with nil client, got %+v", openRes)
	}
	listTabsRes := callMcpTool(t, ep, tok, "chatbot_browser_list_tabs", map[string]any{})
	if !listTabsRes.IsError || !strings.Contains(listTabsRes.Content[0].Text, "BROWSER_UNAVAILABLE") {
		t.Fatalf("expected BROWSER_UNAVAILABLE for chatbot_browser_list_tabs with nil client, got %+v", listTabsRes)
	}

	// Single-question shorthand succeeds (including omitted option ids and optional metadata).
	singleRes := callMcpTool(t, ep, tok, "chatbot_ask_options", map[string]any{
		"question":      "Which framework should we use?",
		"selectionMode": "single",
		"allowCustom":   true,
		"options": []map[string]any{
			{"label": "Next.js", "description": "App Router + SSR", "recommended": true},
			{"id": "vite", "label": "Vite + React", "description": "Lightweight SPA"},
		},
	})
	if singleRes.IsError || len(singleRes.Content) != 1 {
		t.Fatalf("single-question chatbot_ask_options failed: %+v", singleRes)
	}
	var decodedSingle askOptionsToolResult
	if err := json.Unmarshal([]byte(singleRes.Content[0].Text), &decodedSingle); err != nil {
		t.Fatalf("unmarshal single chatbot_ask_options result: %v (%s)", err, singleRes.Content[0].Text)
	}
	if !decodedSingle.OK || decodedSingle.Status != "presented_to_user" || decodedSingle.QuestionCount != 1 || decodedSingle.Instruction != askOptionsPresentedInstruction {
		t.Fatalf("unexpected single chatbot_ask_options result: %+v", decodedSingle)
	}

	// Multi-question array succeeds and reports exact questionCount.
	multiRes := callMcpTool(t, ep, tok, "chatbot_ask_options", map[string]any{
		"questions": []map[string]any{
			{
				"id":            "q-deploy",
				"question":      "Where should we deploy?",
				"selectionMode": "single",
				"options": []map[string]any{
					{"id": "fly", "label": "Fly.io", "recommended": true},
					{"id": "vercel", "label": "Vercel"},
				},
			},
			{
				"question":      "Which features do you want enabled?",
				"selectionMode": "multi",
				"minSelections": 1,
				"maxSelections": 2,
				"allowCustom":   false,
				"options": []map[string]any{
					{"label": "Dark mode"},
					{"label": "Audit log"},
					{"label": "Webhooks"},
				},
			},
		},
	})
	if multiRes.IsError || len(multiRes.Content) != 1 {
		t.Fatalf("multi-question chatbot_ask_options failed: %+v", multiRes)
	}
	var decodedMulti askOptionsToolResult
	if err := json.Unmarshal([]byte(multiRes.Content[0].Text), &decodedMulti); err != nil {
		t.Fatalf("unmarshal multi chatbot_ask_options result: %v (%s)", err, multiRes.Content[0].Text)
	}
	if !decodedMulti.OK || decodedMulti.Status != "presented_to_user" || decodedMulti.QuestionCount != 2 || decodedMulti.Instruction != askOptionsPresentedInstruction {
		t.Fatalf("unexpected multi chatbot_ask_options result: %+v", decodedMulti)
	}

	// Invalid payloads must return isError=true with INVALID_ARGS.
	invalidCases := []struct {
		name string
		args map[string]any
	}{
		{
			name: "empty args",
			args: map[string]any{},
		},
		{
			name: "fewer than 2 options",
			args: map[string]any{
				"question": "Pick one",
				"options":  []map[string]any{{"label": "Only option"}},
			},
		},
		{
			name: "empty question",
			args: map[string]any{
				"question": "   ",
				"options": []map[string]any{
					{"label": "A"},
					{"label": "B"},
				},
			},
		},
		{
			name: "empty option label",
			args: map[string]any{
				"question": "Pick one",
				"options": []map[string]any{
					{"label": "A"},
					{"label": "  "},
				},
			},
		},
		{
			name: "invalid selectionMode",
			args: map[string]any{
				"question":      "Pick one",
				"selectionMode": "multiple",
				"options": []map[string]any{
					{"label": "A"},
					{"label": "B"},
				},
			},
		},
		{
			name: "minSelections exceeds maxSelections",
			args: map[string]any{
				"question":      "Pick items",
				"selectionMode": "multi",
				"minSelections": 3,
				"maxSelections": 2,
				"options": []map[string]any{
					{"label": "A"},
					{"label": "B"},
				},
			},
		},
		{
			name: "multi-question with invalid second question",
			args: map[string]any{
				"questions": []map[string]any{
					{
						"question": "Valid first",
						"options":  []map[string]any{{"label": "A"}, {"label": "B"}},
					},
					{
						"question": "Too few options",
						"options":  []map[string]any{{"label": "Only one"}},
					},
				},
			},
		},
	}

	for _, tc := range invalidCases {
		res := callMcpTool(t, ep, tok, "chatbot_ask_options", tc.args)
		if !res.IsError || len(res.Content) == 0 || !strings.Contains(res.Content[0].Text, "INVALID_ARGS") {
			t.Fatalf("case %q: expected INVALID_ARGS with isError=true, got %+v", tc.name, res)
		}
	}
}

func TestMergeSidebarBrowserMcpConfigAndCodexCompatibility(t *testing.T) {
	t.Parallel()

	const endpoint = "http://127.0.0.1:48123/mcp"
	const token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

	// 1. Empty existing config.
	emptyMerged, err := MergeSidebarBrowserMcpConfig(nil, endpoint, token)
	if err != nil {
		t.Fatalf("MergeSidebarBrowserMcpConfig(nil) error: %v", err)
	}
	emptyMergedAgain, err := MergeSidebarBrowserMcpConfig(nil, endpoint, token)
	if err != nil {
		t.Fatalf("second MergeSidebarBrowserMcpConfig(nil) error: %v", err)
	}
	if !bytes.Equal(emptyMerged, emptyMergedAgain) {
		t.Fatalf("expected deterministic output for WarmSessionPool fingerprint, got:\n%s\nvs\n%s", emptyMerged, emptyMergedAgain)
	}

	var parsed struct {
		McpServers map[string]struct {
			Type    string            `json:"type"`
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(emptyMerged, &parsed); err != nil {
		t.Fatalf("unmarshal merged config: %v", err)
	}
	srv, ok := parsed.McpServers[SidebarBrowserMcpServerName]
	if !ok {
		t.Fatalf("missing %s server in %s", SidebarBrowserMcpServerName, string(emptyMerged))
	}
	if srv.Type != "http" || srv.URL != endpoint || srv.Headers["Authorization"] != "Bearer "+token {
		t.Fatalf("unexpected chatbot_browser server entry: %+v", srv)
	}

	// 2. Preserves existing servers and extra top-level keys.
	existing := json.RawMessage(`{"customFlag":true,"mcpServers":{"github":{"command":"npx","args":["-y","@modelcontextprotocol/server-github"]}}}`)
	merged, err := MergeSidebarBrowserMcpConfig(existing, endpoint, token)
	if err != nil {
		t.Fatalf("MergeSidebarBrowserMcpConfig(existing) error: %v", err)
	}
	var mergedMap map[string]any
	if err := json.Unmarshal(merged, &mergedMap); err != nil {
		t.Fatalf("unmarshal merged: %v", err)
	}
	if mergedMap["customFlag"] != true {
		t.Fatalf("top-level customFlag was not preserved: %s", string(merged))
	}
	servers := mergedMap["mcpServers"].(map[string]any)
	if _, ok := servers["github"]; !ok {
		t.Fatalf("existing github server was lost: %s", string(merged))
	}
	if _, ok := servers[SidebarBrowserMcpServerName]; !ok {
		t.Fatalf("chatbot_browser server missing: %s", string(merged))
	}

	// 3. Invalid JSON falls back gracefully to valid chatbot_browser config while returning warning error.
	fallback, warnErr := MergeSidebarBrowserMcpConfig(json.RawMessage(`{not-valid-json`), endpoint, token)
	if warnErr == nil {
		t.Fatal("expected warning error for invalid existing JSON")
	}
	if !strings.Contains(string(fallback), SidebarBrowserMcpServerName) || !strings.Contains(string(fallback), endpoint) {
		t.Fatalf("expected valid fallback config, got: %s", string(fallback))
	}

	// 4. Codex renderCodexMcpServersBlock / ensureCodexMcpConfig compatibility check via real codex backend.
	if runtime.GOOS == "windows" {
		return
	}
	codexHome := t.TempDir()
	fakeCodex := filepath.Join(t.TempDir(), "fake-codex")
	if err := os.WriteFile(fakeCodex, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatalf("write fake codex: %v", err)
	}
	backend, err := agent.ResolveBackend("codex", agent.Config{
		ExecutablePath: fakeCodex,
		Env:            map[string]string{"CODEX_HOME": codexHome},
		Logger:         slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatalf("ResolveBackend(codex): %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	sess, execErr := backend.Execute(ctx, "hello", agent.ExecOptions{
		Cwd:       t.TempDir(),
		McpConfig: merged,
	})
	if sess != nil {
		go func() {
			for range sess.Messages {
			}
		}()
		select {
		case <-sess.Result:
		case <-ctx.Done():
		}
	}
	// Fake codex exits immediately so Execute may return a handshake error after writing config.toml;
	// what must NOT fail is ensureCodexMcpConfig / renderCodexMcpServersBlock.
	if execErr != nil && strings.Contains(execErr.Error(), "apply codex mcp_config") {
		t.Fatalf("Codex rejected merged chatbot_browser MCP config: %v", execErr)
	}
	tomlBytes, err := os.ReadFile(filepath.Join(codexHome, "config.toml"))
	if err != nil {
		t.Fatalf("read generated Codex config.toml: %v", err)
	}
	tomlText := string(tomlBytes)
	for _, want := range []string{
		"[mcp_servers.chatbot_browser]",
		`url = "` + endpoint + `"`,
		`http_headers = { Authorization = "Bearer ` + token + `" }`,
		"[mcp_servers.github]",
	} {
		if !strings.Contains(tomlText, want) {
			t.Fatalf("Codex config.toml missing %q:\n%s", want, tomlText)
		}
	}
	if strings.Contains(tomlText, `type = "http"`) || strings.Contains(tomlText, `experimental_use_rmcp_client`) {
		t.Fatalf("Codex config.toml should strip type=\"http\" and experimental_use_rmcp_client:\n%s", tomlText)
	}
}

func TestSidebarMcpServerScheduleToolsAndIsolation(t *testing.T) {
	t.Parallel()

	const patToken = "pat_schedule_secret_token_987"
	var (
		mu          sync.Mutex
		jobsByGroup = map[string][]protocol.ScheduledJob{
			"grp-1": {
				{
					ID:           "job-existing",
					WorkspaceID:  "ws-1",
					GroupID:      "grp-1",
					Name:         "Morning Brief",
					Prompt:       "Give daily status",
					AgentID:      "agent-claude-1",
					ScheduleType: "cron",
					CronExpr:     "0 9 * * *",
					Timezone:     "Asia/Shanghai",
					Enabled:      true,
					NextRunAt:    "2026-12-11T09:00:00+08:00",
				},
			},
			"grp-other": {
				{
					ID:              "job-secret",
					WorkspaceID:     "ws-1",
					GroupID:         "grp-other",
					Name:            "Secret Other Group Job",
					Prompt:          "Top secret",
					AgentID:         "agent-other",
					ScheduleType:    "interval",
					IntervalMinutes: 60,
					Timezone:        "Asia/Shanghai",
					Enabled:         true,
				},
			},
		}
		lastCreateGroup string
		lastCreateBody  map[string]any
		lastPatchGroup  string
		lastPatchJobID  string
		lastPatchBody   map[string]any
		lastDeleteGroup string
		lastDeleteJobID string
		gatewayHits     int
		forceStatus     int
		forceReason     string
		forceMsg        string
	)

	gwSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+patToken {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(protocol.APIEnvelope[any]{
				Code:   401,
				Reason: "UNAUTHORIZED",
				Msg:    "invalid bearer token",
			})
			return
		}
		mu.Lock()
		gatewayHits++
		errStatus, errReason, errMsg := forceStatus, forceReason, forceMsg
		mu.Unlock()

		if errStatus != 0 {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(errStatus)
			_ = json.NewEncoder(w).Encode(protocol.APIEnvelope[any]{
				Code:   errStatus,
				Reason: errReason,
				Msg:    errMsg,
			})
			return
		}

		// Parse /api/v1/groups/{groupId}/schedules[/{jobId}]
		trimmed := strings.TrimPrefix(r.URL.Path, "/api/v1/groups/")
		groupID, rest, ok := strings.Cut(trimmed, "/schedules")
		if !ok || groupID == "" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		jobID := strings.TrimPrefix(rest, "/")

		switch r.Method {
		case http.MethodGet:
			mu.Lock()
			list := append([]protocol.ScheduledJob(nil), jobsByGroup[groupID]...)
			mu.Unlock()
			writeEnvelope(w, protocol.ListGroupSchedulesResponse{Jobs: list})

		case http.MethodPost:
			var rawBody map[string]any
			if err := json.NewDecoder(r.Body).Decode(&rawBody); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			var req protocol.CreateScheduledJobRequest
			rawBytes, _ := json.Marshal(rawBody)
			_ = json.Unmarshal(rawBytes, &req)
			enabled := true
			if req.Enabled != nil {
				enabled = *req.Enabled
			}
			created := protocol.ScheduledJob{
				ID:              "job-created-1",
				WorkspaceID:     "ws-1",
				GroupID:         groupID,
				Name:            req.Name,
				Prompt:          req.Prompt,
				AgentID:         req.AgentID,
				ScheduleType:    req.ScheduleType,
				CronExpr:        req.CronExpr,
				IntervalMinutes: req.IntervalMinutes,
				RunAt:           req.RunAt,
				Timezone:        req.Timezone,
				Enabled:         enabled,
				NextRunAt:       "2026-12-11T09:00:00+08:00",
			}
			mu.Lock()
			lastCreateGroup = groupID
			lastCreateBody = rawBody
			jobsByGroup[groupID] = append(jobsByGroup[groupID], created)
			mu.Unlock()
			writeEnvelope(w, created)

		case http.MethodPatch:
			var rawBody map[string]any
			if err := json.NewDecoder(r.Body).Decode(&rawBody); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			var req protocol.UpdateScheduledJobRequest
			rawBytes, _ := json.Marshal(rawBody)
			_ = json.Unmarshal(rawBytes, &req)
			mu.Lock()
			lastPatchGroup = groupID
			lastPatchJobID = jobID
			lastPatchBody = rawBody
			var updated *protocol.ScheduledJob
			for i := range jobsByGroup[groupID] {
				if jobsByGroup[groupID][i].ID == jobID {
					j := &jobsByGroup[groupID][i]
					if req.Name != nil {
						j.Name = *req.Name
					}
					if req.Prompt != nil {
						j.Prompt = *req.Prompt
					}
					if req.CronExpr != nil {
						j.CronExpr = *req.CronExpr
					}
					if req.Enabled != nil {
						j.Enabled = *req.Enabled
					}
					cp := *j
					updated = &cp
					break
				}
			}
			mu.Unlock()
			if updated == nil {
				w.WriteHeader(http.StatusNotFound)
				_ = json.NewEncoder(w).Encode(protocol.APIEnvelope[any]{
					Code:   404,
					Reason: "NOT_FOUND",
					Msg:    "scheduled job not found",
				})
				return
			}
			writeEnvelope(w, updated)

		case http.MethodDelete:
			mu.Lock()
			lastDeleteGroup = groupID
			lastDeleteJobID = jobID
			jobs := jobsByGroup[groupID]
			found := false
			for i := range jobs {
				if jobs[i].ID == jobID {
					jobsByGroup[groupID] = append(jobs[:i], jobs[i+1:]...)
					found = true
					break
				}
			}
			mu.Unlock()
			if !found {
				w.WriteHeader(http.StatusNotFound)
				_ = json.NewEncoder(w).Encode(protocol.APIEnvelope[any]{
					Code:   404,
					Reason: "NOT_FOUND",
					Msg:    "scheduled job not found",
				})
				return
			}
			writeEnvelope(w, map[string]any{"ok": true})

		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	t.Cleanup(gwSrv.Close)

	mcpSrv, err := NewSidebarBrowserMcpServer(nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("NewSidebarBrowserMcpServer: %v", err)
	}
	t.Cleanup(func() { _ = mcpSrv.Close() })

	ep, tok := mcpSrv.IssueScope(SidebarMcpScope{
		ScopeID:   "grp-1",
		AgentID:   "agent-claude-1",
		AgentName: "Claude Code",
	})
	_, tokGlobal := mcpSrv.IssueScope(SidebarMcpScope{
		ScopeID:   "",
		AgentID:   "agent-claude-1",
		AgentName: "Claude Code",
	})

	// 1. Before SetGatewayClient, schedule tools are not listed and return SCHEDULE_UNAVAILABLE.
	unavailRes := callMcpTool(t, ep, tok, "chatbot_schedule_list", map[string]any{})
	if !unavailRes.IsError || !strings.Contains(unavailRes.Content[0].Text, "SCHEDULE_UNAVAILABLE") {
		t.Fatalf("expected SCHEDULE_UNAVAILABLE without gatewayClient, got %+v", unavailRes)
	}

	// 2. Attach gateway client -> tools/list exposes all 4 schedule tools for group scope,
	//    but omits them for global scope.
	mcpSrv.SetGatewayClient(NewClient(gwSrv.URL, patToken))

	listToolsForToken := func(token string) []string {
		resp, body := postMCPRequest(t, ep, token, "", map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"method":  "tools/list",
		})
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("tools/list HTTP status = %d", resp.StatusCode)
		}
		var out struct {
			Result struct {
				Tools []mcpToolDefinition `json:"tools"`
			} `json:"result"`
		}
		if err := json.Unmarshal(body, &out); err != nil {
			t.Fatalf("unmarshal tools/list: %v", err)
		}
		names := make([]string, 0, len(out.Result.Tools))
		for _, tool := range out.Result.Tools {
			if tool.Description == "" || tool.InputSchema == nil {
				t.Fatalf("tool %q missing description or inputSchema", tool.Name)
			}
			names = append(names, tool.Name)
		}
		return names
	}

	groupTools := listToolsForToken(tok)
	wantGroupTools := []string{
		"chatbot_ask_options",
		"chatbot_schedule_list",
		"chatbot_schedule_create",
		"chatbot_schedule_update",
		"chatbot_schedule_delete",
	}
	if len(groupTools) != len(wantGroupTools) {
		t.Fatalf("group tools/list = %v, want %v", groupTools, wantGroupTools)
	}
	groupToolSet := make(map[string]bool, len(groupTools))
	for _, n := range groupTools {
		groupToolSet[n] = true
	}
	for _, want := range wantGroupTools {
		if !groupToolSet[want] {
			t.Fatalf("group tools/list missing %q: %v", want, groupTools)
		}
	}

	globalTools := listToolsForToken(tokGlobal)
	if len(globalTools) != 1 || globalTools[0] != "chatbot_ask_options" {
		t.Fatalf("global scope tools/list = %v, want only [chatbot_ask_options]", globalTools)
	}

	// 3. Global scope calls to any schedule tool are rejected before touching gateway.
	for _, toolName := range []string{
		"chatbot_schedule_list",
		"chatbot_schedule_create",
		"chatbot_schedule_update",
		"chatbot_schedule_delete",
	} {
		res := callMcpTool(t, ep, tokGlobal, toolName, map[string]any{"jobId": "job-1"})
		if !res.IsError || !strings.Contains(res.Content[0].Text, "INVALID_SCOPE") {
			t.Fatalf("%s in global scope expected INVALID_SCOPE error, got %+v", toolName, res)
		}
	}
	mu.Lock()
	hitsAfterGlobal := gatewayHits
	mu.Unlock()
	if hitsAfterGlobal != 0 {
		t.Fatalf("global scope schedule calls must never hit gateway, got %d hits", hitsAfterGlobal)
	}

	// 4. chatbot_schedule_list returns only grp-1 jobs (cross-group isolation).
	listRes := callMcpTool(t, ep, tok, "chatbot_schedule_list", map[string]any{})
	if listRes.IsError || len(listRes.Content) != 1 {
		t.Fatalf("chatbot_schedule_list failed: %+v", listRes)
	}
	var listPayload protocol.ListGroupSchedulesResponse
	if err := json.Unmarshal([]byte(listRes.Content[0].Text), &listPayload); err != nil {
		t.Fatalf("unmarshal schedule list: %v", err)
	}
	if len(listPayload.Jobs) != 1 || listPayload.Jobs[0].ID != "job-existing" || listPayload.Jobs[0].GroupID != "grp-1" {
		t.Fatalf("unexpected schedule list result: %+v", listPayload)
	}

	// 5. chatbot_schedule_create enforces scope.ScopeID & scope.AgentID, defaults timezone=Asia/Shanghai & enabled=true.
	createRes := callMcpTool(t, ep, tok, "chatbot_schedule_create", map[string]any{
		"name":         "Weekday CI Check",
		"prompt":       "Check CI health and post summary",
		"scheduleType": "cron",
		"cronExpr":     "0 9 * * 1-5",
		"groupId":      "grp-other",
		"agentId":      "agent-hijack",
	})
	if createRes.IsError || len(createRes.Content) != 1 {
		t.Fatalf("chatbot_schedule_create failed: %+v", createRes)
	}
	var createdJob protocol.ScheduledJob
	if err := json.Unmarshal([]byte(createRes.Content[0].Text), &createdJob); err != nil {
		t.Fatalf("unmarshal created job: %v", err)
	}
	if createdJob.ID != "job-created-1" || createdJob.GroupID != "grp-1" || createdJob.AgentID != "agent-claude-1" || createdJob.Timezone != "Asia/Shanghai" || !createdJob.Enabled {
		t.Fatalf("unexpected created job: %+v", createdJob)
	}
	mu.Lock()
	gotCreateGroup := lastCreateGroup
	gotCreateBody := lastCreateBody
	mu.Unlock()
	if gotCreateGroup != "grp-1" {
		t.Fatalf("create hit group %q, want grp-1", gotCreateGroup)
	}
	if gotCreateBody["agentId"] != "agent-claude-1" || gotCreateBody["timezone"] != "Asia/Shanghai" || gotCreateBody["enabled"] != true {
		t.Fatalf("unexpected proxied create body: %+v", gotCreateBody)
	}

	// Missing required args rejected before hitting gateway.
	mu.Lock()
	hitsBeforeBad := gatewayHits
	mu.Unlock()
	badCreate := callMcpTool(t, ep, tok, "chatbot_schedule_create", map[string]any{
		"name":         "Missing Cron",
		"prompt":       "Hello",
		"scheduleType": "cron",
	})
	if !badCreate.IsError || !strings.Contains(badCreate.Content[0].Text, "INVALID_ARGS") {
		t.Fatalf("expected INVALID_ARGS for missing cronExpr, got %+v", badCreate)
	}
	mu.Lock()
	if gatewayHits != hitsBeforeBad {
		mu.Unlock()
		t.Fatal("invalid create args should be rejected before hitting gateway")
	}
	mu.Unlock()

	// 6. chatbot_schedule_update pauses/edits job within scope.ScopeID and ignores agentId spoofing.
	updateRes := callMcpTool(t, ep, tok, "chatbot_schedule_update", map[string]any{
		"jobId":   "job-created-1",
		"name":    "Weekday CI Check (Paused)",
		"enabled": false,
		"agentId": "agent-hijack",
	})
	if updateRes.IsError || len(updateRes.Content) != 1 {
		t.Fatalf("chatbot_schedule_update failed: %+v", updateRes)
	}
	var updatedJob protocol.ScheduledJob
	if err := json.Unmarshal([]byte(updateRes.Content[0].Text), &updatedJob); err != nil {
		t.Fatalf("unmarshal updated job: %v", err)
	}
	if updatedJob.Name != "Weekday CI Check (Paused)" || updatedJob.Enabled {
		t.Fatalf("unexpected updated job: %+v", updatedJob)
	}
	mu.Lock()
	if lastPatchGroup != "grp-1" || lastPatchJobID != "job-created-1" {
		mu.Unlock()
		t.Fatalf("patch targeted (%q, %q), want (grp-1, job-created-1)", lastPatchGroup, lastPatchJobID)
	}
	if _, spoofed := lastPatchBody["agentId"]; spoofed {
		mu.Unlock()
		t.Fatalf("patch body must not forward spoofed agentId: %+v", lastPatchBody)
	}
	mu.Unlock()

	// 7. chatbot_schedule_delete deletes job in scope.ScopeID.
	delRes := callMcpTool(t, ep, tok, "chatbot_schedule_delete", map[string]any{
		"jobId": "job-created-1",
	})
	if delRes.IsError || !strings.Contains(delRes.Content[0].Text, `"deleted":true`) {
		t.Fatalf("chatbot_schedule_delete failed: %+v", delRes)
	}
	mu.Lock()
	if lastDeleteGroup != "grp-1" || lastDeleteJobID != "job-created-1" {
		mu.Unlock()
		t.Fatalf("delete targeted (%q, %q), want (grp-1, job-created-1)", lastDeleteGroup, lastDeleteJobID)
	}
	mu.Unlock()

	// 8. Gateway API validation / auth / not-found errors return clean MCP isError: true without leaking PAT.
	errorCases := []struct {
		status int
		reason string
		msg    string
	}{
		{http.StatusBadRequest, "INVALID_CRON", "invalid cron expression: expected 5 fields"},
		{http.StatusForbidden, "FORBIDDEN", "only the job owner may modify this schedule"},
		{http.StatusNotFound, "NOT_FOUND", "scheduled job not found"},
	}
	for _, tc := range errorCases {
		mu.Lock()
		forceStatus, forceReason, forceMsg = tc.status, tc.reason, tc.msg
		mu.Unlock()

		errRes := callMcpTool(t, ep, tok, "chatbot_schedule_create", map[string]any{
			"name":         "Bad Cron Job",
			"prompt":       "Run check",
			"scheduleType": "cron",
			"cronExpr":     "not a cron",
		})
		if !errRes.IsError || len(errRes.Content) != 1 {
			t.Fatalf("status %d expected MCP isError=true, got %+v", tc.status, errRes)
		}
		text := errRes.Content[0].Text
		if !strings.Contains(text, tc.reason) || !strings.Contains(text, tc.msg) {
			t.Fatalf("status %d error text missing (%q, %q): %s", tc.status, tc.reason, tc.msg, text)
		}
		if strings.Contains(text, patToken) {
			t.Fatalf("error text leaked daemon PAT token: %s", text)
		}
	}
}
