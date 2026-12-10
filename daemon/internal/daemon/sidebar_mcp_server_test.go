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
		initResp.Result.ServerInfo.Name != "pachat_browser" ||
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

	// 7. tools/list -> all 7 tools (6 browser + pachat_ask_options) when AllowBrowser is true.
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
		"pachat_browser_open_tab",
		"pachat_browser_list_tabs",
		"pachat_browser_action",
		"pachat_browser_webmcp_list",
		"pachat_browser_webmcp_call",
		"pachat_browser_release",
		"pachat_ask_options",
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

	// 8. Scope with AllowBrowser=false exposes only pachat_ask_options and blocks browser tool calls.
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
	if len(noBrowserListResp.Result.Tools) != 1 || noBrowserListResp.Result.Tools[0].Name != "pachat_ask_options" {
		t.Fatalf("no-browser tools/list = %+v, want only pachat_ask_options", noBrowserListResp.Result.Tools)
	}
	forbiddenRes := callMcpTool(t, ep1, tokNoBrowser, "pachat_browser_open_tab", map[string]any{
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

	// 1. pachat_browser_open_tab defaults background=false and enforces scope & agent identity.
	openRes := callMcpTool(t, ep, tok, "pachat_browser_open_tab", map[string]any{
		"url": "https://www.baidu.com",
	})
	if openRes.IsError {
		t.Fatalf("pachat_browser_open_tab returned error: %+v", openRes)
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
	badURLRes := callMcpTool(t, ep, tok, "pachat_browser_open_tab", map[string]any{
		"url": "file:///etc/passwd",
	})
	if !badURLRes.IsError {
		t.Fatalf("expected isError=true for file:// URL, got %+v", badURLRes)
	}
	if bridge.openTabCalls != prevOpenCalls {
		t.Fatal("invalid URL must be rejected before calling Electron bridge")
	}

	// 2. pachat_browser_list_tabs filters out other-group tabs and clears foreign activeTabKey.
	listRes := callMcpTool(t, ep, tok, "pachat_browser_list_tabs", map[string]any{})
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

	// 3. pachat_browser_action rejects cross-scope tabKey without calling Electron bridge.
	crossRes := callMcpTool(t, ep, tok, "pachat_browser_action", map[string]any{
		"tabKey": "other-group:tab-9",
		"kind":   "snapshot",
	})
	if !crossRes.IsError || !strings.Contains(crossRes.Content[0].Text, "CROSS_SCOPE_FORBIDDEN") {
		t.Fatalf("expected CROSS_SCOPE_FORBIDDEN error, got %+v", crossRes)
	}
	if bridge.actionCalls != 0 {
		t.Fatalf("cross-scope action should never reach bridge, actionCalls=%d", bridge.actionCalls)
	}

	// 4. pachat_browser_action resolves omitted tabKey from current scope, injects agent identity,
	//    and separates screenshotBase64 into an MCP image block without duplicating it in JSON text.
	actRes := callMcpTool(t, ep, tok, "pachat_browser_action", map[string]any{
		"kind":              "snapshot",
		"includeScreenshot": true,
	})
	if actRes.IsError {
		t.Fatalf("pachat_browser_action returned error: %+v", actRes)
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

	lockedRes := callMcpTool(t, ep, tok, "pachat_browser_action", map[string]any{
		"tabKey": "grp-1:tab-1",
		"kind":   "click",
		"selector": "#submit",
	})
	if !lockedRes.IsError {
		t.Fatalf("expected isError=true for 409 TAB_LOCKED, got %+v", lockedRes)
	}
	errText := lockedRes.Content[0].Text
	for _, want := range []string{"TAB_LOCKED", "Codex 工程师", "pachat_browser_open_tab"} {
		if !strings.Contains(errText, want) {
			t.Fatalf("TAB_LOCKED error missing %q: %s", want, errText)
		}
	}
	if strings.Contains(errText, masterSecret) {
		t.Fatalf("error text leaked master secret: %s", errText)
	}

	// 6. pachat_browser_webmcp_list, pachat_browser_webmcp_call, pachat_browser_release scoping & proxying.
	if res := callMcpTool(t, ep, tok, "pachat_browser_webmcp_list", map[string]any{"tabKey": "other-group:tab-9"}); !res.IsError {
		t.Fatalf("expected cross-scope webmcp_list rejection, got %+v", res)
	}
	wmListRes := callMcpTool(t, ep, tok, "pachat_browser_webmcp_list", map[string]any{"tabKey": "grp-1:tab-1"})
	if wmListRes.IsError || !strings.Contains(wmListRes.Content[0].Text, "search_docs") {
		t.Fatalf("unexpected webmcp_list result: %+v", wmListRes)
	}

	if res := callMcpTool(t, ep, tok, "pachat_browser_webmcp_call", map[string]any{"tabKey": "other-group:tab-9", "name": "search_docs"}); !res.IsError {
		t.Fatalf("expected cross-scope webmcp_call rejection, got %+v", res)
	}
	wmCallRes := callMcpTool(t, ep, tok, "pachat_browser_webmcp_call", map[string]any{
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

	if res := callMcpTool(t, ep, tok, "pachat_browser_release", map[string]any{"tabKey": "other-group:tab-9"}); !res.IsError {
		t.Fatalf("expected cross-scope release rejection, got %+v", res)
	}
	relRes := callMcpTool(t, ep, tok, "pachat_browser_release", map[string]any{"tabKey": "grp-1:tab-1"})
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
	noTabRes := callMcpTool(t, ep, tokEmpty, "pachat_browser_action", map[string]any{"kind": "snapshot"})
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
	if len(listResp.Result.Tools) != 1 || listResp.Result.Tools[0].Name != "pachat_ask_options" {
		t.Fatalf("tools/list with nil client = %+v, want only pachat_ask_options", listResp.Result.Tools)
	}
	if listResp.Result.Tools[0].Description == "" || listResp.Result.Tools[0].InputSchema == nil {
		t.Fatalf("pachat_ask_options missing description or inputSchema: %+v", listResp.Result.Tools[0])
	}

	// Browser tools must return isError=true when client is nil.
	openRes := callMcpTool(t, ep, tok, "pachat_browser_open_tab", map[string]any{
		"url": "https://example.test",
	})
	if !openRes.IsError || !strings.Contains(openRes.Content[0].Text, "BROWSER_UNAVAILABLE") {
		t.Fatalf("expected BROWSER_UNAVAILABLE for pachat_browser_open_tab with nil client, got %+v", openRes)
	}
	listTabsRes := callMcpTool(t, ep, tok, "pachat_browser_list_tabs", map[string]any{})
	if !listTabsRes.IsError || !strings.Contains(listTabsRes.Content[0].Text, "BROWSER_UNAVAILABLE") {
		t.Fatalf("expected BROWSER_UNAVAILABLE for pachat_browser_list_tabs with nil client, got %+v", listTabsRes)
	}

	// Single-question shorthand succeeds (including omitted option ids and optional metadata).
	singleRes := callMcpTool(t, ep, tok, "pachat_ask_options", map[string]any{
		"question":      "Which framework should we use?",
		"selectionMode": "single",
		"allowCustom":   true,
		"options": []map[string]any{
			{"label": "Next.js", "description": "App Router + SSR", "recommended": true},
			{"id": "vite", "label": "Vite + React", "description": "Lightweight SPA"},
		},
	})
	if singleRes.IsError || len(singleRes.Content) != 1 {
		t.Fatalf("single-question pachat_ask_options failed: %+v", singleRes)
	}
	var decodedSingle askOptionsToolResult
	if err := json.Unmarshal([]byte(singleRes.Content[0].Text), &decodedSingle); err != nil {
		t.Fatalf("unmarshal single pachat_ask_options result: %v (%s)", err, singleRes.Content[0].Text)
	}
	if !decodedSingle.OK || decodedSingle.Status != "presented_to_user" || decodedSingle.QuestionCount != 1 || decodedSingle.Instruction != askOptionsPresentedInstruction {
		t.Fatalf("unexpected single pachat_ask_options result: %+v", decodedSingle)
	}

	// Multi-question array succeeds and reports exact questionCount.
	multiRes := callMcpTool(t, ep, tok, "pachat_ask_options", map[string]any{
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
		t.Fatalf("multi-question pachat_ask_options failed: %+v", multiRes)
	}
	var decodedMulti askOptionsToolResult
	if err := json.Unmarshal([]byte(multiRes.Content[0].Text), &decodedMulti); err != nil {
		t.Fatalf("unmarshal multi pachat_ask_options result: %v (%s)", err, multiRes.Content[0].Text)
	}
	if !decodedMulti.OK || decodedMulti.Status != "presented_to_user" || decodedMulti.QuestionCount != 2 || decodedMulti.Instruction != askOptionsPresentedInstruction {
		t.Fatalf("unexpected multi pachat_ask_options result: %+v", decodedMulti)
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
		res := callMcpTool(t, ep, tok, "pachat_ask_options", tc.args)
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
		t.Fatalf("unexpected pachat_browser server entry: %+v", srv)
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
		t.Fatalf("pachat_browser server missing: %s", string(merged))
	}

	// 3. Invalid JSON falls back gracefully to valid pachat_browser config while returning warning error.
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
		t.Fatalf("Codex rejected merged pachat_browser MCP config: %v", execErr)
	}
	tomlBytes, err := os.ReadFile(filepath.Join(codexHome, "config.toml"))
	if err != nil {
		t.Fatalf("read generated Codex config.toml: %v", err)
	}
	tomlText := string(tomlBytes)
	for _, want := range []string{
		"[mcp_servers.pachat_browser]",
		`url = "` + endpoint + `"`,
		`experimental_use_rmcp_client = true`,
		`http_headers = { Authorization = "Bearer ` + token + `" }`,
		"[mcp_servers.github]",
	} {
		if !strings.Contains(tomlText, want) {
			t.Fatalf("Codex config.toml missing %q:\n%s", want, tomlText)
		}
	}
	if strings.Contains(tomlText, `type = "http"`) {
		t.Fatalf("Codex config.toml should strip type=\"http\":\n%s", tomlText)
	}
}
