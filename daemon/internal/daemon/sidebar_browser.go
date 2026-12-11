package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	EnvSidebarBrowserURL   = "CHATBOT_SIDEBAR_BROWSER_URL"
	EnvSidebarBrowserToken = "CHATBOT_SIDEBAR_BROWSER_TOKEN"

	defaultSidebarBrowserTimeout   = 30 * time.Second
	maxSidebarBrowserResponseBytes = 8 << 20 // 8 MiB (accommodates screenshotBase64)
)

// SidebarBrowserError represents a non-2xx HTTP response from Electron's
// loopback sidebar browser bridge server.
type SidebarBrowserError struct {
	Status            int
	ErrorCode         string
	Message           string
	LockedByAgentID   string
	LockedByAgentName string
}

func (e *SidebarBrowserError) Error() string {
	owner := ""
	if e.LockedByAgentName != "" && e.LockedByAgentID != "" {
		owner = fmt.Sprintf(" [locked by %s (%s)]", e.LockedByAgentName, e.LockedByAgentID)
	} else if e.LockedByAgentName != "" {
		owner = fmt.Sprintf(" [locked by %s]", e.LockedByAgentName)
	} else if e.LockedByAgentID != "" {
		owner = fmt.Sprintf(" [locked by %s]", e.LockedByAgentID)
	}
	if e.ErrorCode != "" && e.Message != "" {
		return fmt.Sprintf("sidebar browser bridge error %d (%s): %s%s", e.Status, e.ErrorCode, e.Message, owner)
	}
	if e.ErrorCode != "" {
		return fmt.Sprintf("sidebar browser bridge error %d (%s)%s", e.Status, e.ErrorCode, owner)
	}
	if e.Message != "" {
		return fmt.Sprintf("sidebar browser bridge error %d: %s%s", e.Status, e.Message, owner)
	}
	return fmt.Sprintf("sidebar browser bridge error %d%s", e.Status, owner)
}

// IsConflictError reports whether err is a SidebarBrowserError representing a
// 409 Conflict (such as TAB_LOCKED or AGENT_BUSY) from the sidebar browser bridge.
func IsConflictError(err error) bool {
	var bridgeErr *SidebarBrowserError
	if !errors.As(err, &bridgeErr) {
		return false
	}
	return bridgeErr.Status == http.StatusConflict ||
		bridgeErr.ErrorCode == "TAB_LOCKED" ||
		bridgeErr.ErrorCode == "AGENT_BUSY"
}

// SidebarBrowserTab describes an open native sidebar browser tab.
type SidebarBrowserTab struct {
	TabKey            string `json:"tabKey"`
	URL               string `json:"url"`
	Title             string `json:"title"`
	Visible           bool   `json:"visible"`
	LockedByAgentID   string `json:"lockedByAgentId,omitempty"`
	LockedByAgentName string `json:"lockedByAgentName,omitempty"`
	LockBusy          bool   `json:"lockBusy,omitempty"`
}

// SidebarBrowserTabsResponse is returned by GET /v1/tabs.
type SidebarBrowserTabsResponse struct {
	Tabs         []SidebarBrowserTab `json:"tabs"`
	ActiveTabKey string              `json:"activeTabKey"`
}

// SidebarBrowserStatus summarizes bridge reachability and current sidebar tabs.
type SidebarBrowserStatus struct {
	Available    bool                `json:"available"`
	ActiveTabKey string              `json:"activeTabKey,omitempty"`
	TabCount     int                 `json:"tabCount"`
	Tabs         []SidebarBrowserTab `json:"tabs,omitempty"`
}

// SidebarBrowserWebMcpTool describes a WebMCP tool exposed by a guest page.
type SidebarBrowserWebMcpTool struct {
	Name         string         `json:"name"`
	Description  string         `json:"description"`
	InputSchema  map[string]any `json:"inputSchema,omitempty"`
	ReadOnlyHint *bool          `json:"readOnlyHint,omitempty"`
}

// SidebarBrowserWebMcpListResult is returned by POST /v1/webmcp/list.
type SidebarBrowserWebMcpListResult struct {
	OK              bool                       `json:"ok"`
	NativeAvailable bool                       `json:"nativeAvailable"`
	Tools           []SidebarBrowserWebMcpTool `json:"tools"`
	ErrorCode       string                     `json:"errorCode,omitempty"`
	Error           string                     `json:"error,omitempty"`
}

// SidebarBrowserWebMcpCallRequest is sent to POST /v1/webmcp/call.
type SidebarBrowserWebMcpCallRequest struct {
	TabKey    string `json:"tabKey,omitempty"`
	Name      string `json:"name"`
	ArgsJson  string `json:"argsJson,omitempty"`
	TimeoutMs int    `json:"timeoutMs,omitempty"`
	AgentID   string `json:"agentId,omitempty"`
	AgentName string `json:"agentName,omitempty"`
}

// SidebarBrowserWebMcpCallResult is returned by POST /v1/webmcp/call.
type SidebarBrowserWebMcpCallResult struct {
	OK                bool   `json:"ok"`
	ResultJson        string `json:"resultJson,omitempty"`
	ErrorCode         string `json:"errorCode,omitempty"`
	Error             string `json:"error,omitempty"`
	LockedByAgentID   string `json:"lockedByAgentId,omitempty"`
	LockedByAgentName string `json:"lockedByAgentName,omitempty"`
}

// SidebarBrowserActionRequest is sent to POST /v1/action.
type SidebarBrowserActionRequest struct {
	TabKey            string   `json:"tabKey,omitempty"`
	Kind              string   `json:"kind"`
	URL               string   `json:"url,omitempty"`
	X                 *float64 `json:"x,omitempty"`
	Y                 *float64 `json:"y,omitempty"`
	Selector          string   `json:"selector,omitempty"`
	Text              string   `json:"text,omitempty"`
	Key               string   `json:"key,omitempty"`
	Modifiers         int      `json:"modifiers,omitempty"`
	DeltaX            float64  `json:"deltaX,omitempty"`
	DeltaY            float64  `json:"deltaY,omitempty"`
	ClearFirst        bool     `json:"clearFirst,omitempty"`
	IncludeScreenshot bool     `json:"includeScreenshot,omitempty"`
	AgentID           string   `json:"agentId,omitempty"`
	AgentName         string   `json:"agentName,omitempty"`
}

// SidebarBrowserElement describes an interactive DOM element captured during an action.
type SidebarBrowserElement struct {
	Index    int     `json:"index"`
	Tag      string  `json:"tag"`
	Role     string  `json:"role"`
	Label    string  `json:"label"`
	Selector string  `json:"selector"`
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Width    float64 `json:"width"`
	Height   float64 `json:"height"`
}

// SidebarBrowserActionResult is returned by POST /v1/action.
type SidebarBrowserActionResult struct {
	OK                bool                    `json:"ok"`
	TabKey            string                  `json:"tabKey"`
	URL               string                  `json:"url,omitempty"`
	Title             string                  `json:"title,omitempty"`
	TextSnapshot      string                  `json:"textSnapshot,omitempty"`
	Elements          []SidebarBrowserElement `json:"elements,omitempty"`
	ScreenshotBase64  string                  `json:"screenshotBase64,omitempty"`
	ErrorCode         string                  `json:"errorCode,omitempty"`
	Error             string                  `json:"error,omitempty"`
	LockedByAgentID   string                  `json:"lockedByAgentId,omitempty"`
	LockedByAgentName string                  `json:"lockedByAgentName,omitempty"`
}

// SidebarBrowserOpenTabRequest is sent to POST /v1/tabs/open.
type SidebarBrowserOpenTabRequest struct {
	ScopeID    string `json:"scopeId,omitempty"`
	URL        string `json:"url,omitempty"`
	Background *bool  `json:"background,omitempty"`
	AgentID    string `json:"agentId,omitempty"`
	AgentName  string `json:"agentName,omitempty"`
}

// SidebarBrowserOpenTabResult is returned by POST /v1/tabs/open.
type SidebarBrowserOpenTabResult struct {
	OK      bool   `json:"ok,omitempty"`
	ScopeID string `json:"scopeId"`
	TabID   string `json:"tabId"`
	TabKey  string `json:"tabKey"`
	URL     string `json:"url"`
	Title   string `json:"title"`
}

// SidebarBrowserReleaseResult is returned by POST /v1/release.
type SidebarBrowserReleaseResult struct {
	OK       bool   `json:"ok"`
	TabKey   string `json:"tabKey"`
	Released bool   `json:"released,omitempty"`
}

// SidebarBrowserTakeOverResult is returned by POST /v1/takeover.
type SidebarBrowserTakeOverResult struct {
	OK     bool   `json:"ok"`
	TabKey string `json:"tabKey"`
}

// SidebarBrowserClient speaks directly to Electron's loopback sidebar browser
// bridge server (apps/desktop/src/sidebar-agent-bridge-server.ts).
type SidebarBrowserClient struct {
	baseURL string
	token   string
	http    *http.Client
}

// CaptureSidebarBrowserClientFromEnv reads CHATBOT_SIDEBAR_BROWSER_URL and
// CHATBOT_SIDEBAR_BROWSER_TOKEN from the process environment and unconditionally
// removes both variables via os.Unsetenv before returning so child processes
// can never inherit the bridge credentials.
//
// When neither variable is set, CaptureSidebarBrowserClientFromEnv returns (nil, nil).
func CaptureSidebarBrowserClientFromEnv() (*SidebarBrowserClient, error) {
	rawURL := strings.TrimSpace(os.Getenv(EnvSidebarBrowserURL))
	rawToken := strings.TrimSpace(os.Getenv(EnvSidebarBrowserToken))

	// Always scrub immediately, even when configuration is partial or invalid.
	_ = os.Unsetenv(EnvSidebarBrowserURL)
	_ = os.Unsetenv(EnvSidebarBrowserToken)

	if rawURL == "" && rawToken == "" {
		return nil, nil
	}
	if rawURL == "" {
		return nil, errors.New("sidebar browser bridge URL is missing")
	}
	if rawToken == "" {
		return nil, errors.New("sidebar browser bridge token is missing")
	}
	return NewSidebarBrowserClient(rawURL, rawToken)
}

// NewSidebarBrowserClient validates the loopback HTTP base URL and Bearer token
// and constructs a proxy-free HTTP client with safe timeouts.
func NewSidebarBrowserClient(rawURL, token string) (*SidebarBrowserClient, error) {
	baseURL, err := validateSidebarBrowserURL(rawURL)
	if err != nil {
		return nil, err
	}
	trimmedToken := strings.TrimSpace(token)
	if trimmedToken == "" {
		return nil, errors.New("sidebar browser bridge token is required")
	}
	if strings.ContainsAny(trimmedToken, "\r\n") {
		return nil, errors.New("sidebar browser bridge token contains invalid control characters")
	}

	transport := &http.Transport{
		Proxy: nil,
		DialContext: (&net.Dialer{
			Timeout:   5 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:        10,
		IdleConnTimeout:     30 * time.Second,
		TLSHandshakeTimeout: 5 * time.Second,
	}

	return &SidebarBrowserClient{
		baseURL: baseURL,
		token:   trimmedToken,
		http: &http.Client{
			Timeout:   defaultSidebarBrowserTimeout,
			Transport: transport,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return errors.New("sidebar browser bridge redirects are not allowed")
			},
		},
	}, nil
}

// BaseURL returns the validated loopback base URL.
func (c *SidebarBrowserClient) BaseURL() string {
	if c == nil {
		return ""
	}
	return c.baseURL
}

// String formats the client safely without exposing its Bearer token.
func (c *SidebarBrowserClient) String() string {
	if c == nil {
		return "SidebarBrowserClient(<nil>)"
	}
	return "SidebarBrowserClient(" + c.baseURL + ")"
}

// Health verifies loopback connectivity and Bearer authentication against
// Electron's sidebar browser bridge via GET /v1/tabs.
func (c *SidebarBrowserClient) Health(ctx context.Context) error {
	_, err := c.ListTabs(ctx)
	return err
}

// Status queries GET /v1/tabs and returns a structured availability summary.
func (c *SidebarBrowserClient) Status(ctx context.Context) (*SidebarBrowserStatus, error) {
	tabs, err := c.ListTabs(ctx)
	if err != nil {
		return nil, err
	}
	return &SidebarBrowserStatus{
		Available:    true,
		ActiveTabKey: tabs.ActiveTabKey,
		TabCount:     len(tabs.Tabs),
		Tabs:         tabs.Tabs,
	}, nil
}

// ListTabs calls GET /v1/tabs on the Electron sidebar browser bridge.
func (c *SidebarBrowserClient) ListTabs(ctx context.Context) (*SidebarBrowserTabsResponse, error) {
	var out SidebarBrowserTabsResponse
	if err := c.doJSON(ctx, http.MethodGet, "/v1/tabs", nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ListWebMcpTools calls POST /v1/webmcp/list for tabKey (or the active tab when empty).
func (c *SidebarBrowserClient) ListWebMcpTools(ctx context.Context, tabKey string) (*SidebarBrowserWebMcpListResult, error) {
	payload := struct {
		TabKey string `json:"tabKey,omitempty"`
	}{
		TabKey: strings.TrimSpace(tabKey),
	}
	var out SidebarBrowserWebMcpListResult
	if err := c.doJSON(ctx, http.MethodPost, "/v1/webmcp/list", payload, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// CallWebMcpTool calls POST /v1/webmcp/call to execute a page-provided WebMCP tool.
func (c *SidebarBrowserClient) CallWebMcpTool(ctx context.Context, req SidebarBrowserWebMcpCallRequest) (*SidebarBrowserWebMcpCallResult, error) {
	req.TabKey = strings.TrimSpace(req.TabKey)
	req.Name = strings.TrimSpace(req.Name)
	req.AgentID = strings.TrimSpace(req.AgentID)
	req.AgentName = strings.TrimSpace(req.AgentName)
	if req.Name == "" {
		return nil, errors.New("webmcp tool name is required")
	}
	var out SidebarBrowserWebMcpCallResult
	if err := c.doJSON(ctx, http.MethodPost, "/v1/webmcp/call", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ExecuteAction calls POST /v1/action to run a sidebar browser automation step.
func (c *SidebarBrowserClient) ExecuteAction(ctx context.Context, req SidebarBrowserActionRequest) (*SidebarBrowserActionResult, error) {
	req.TabKey = strings.TrimSpace(req.TabKey)
	req.Kind = strings.TrimSpace(req.Kind)
	req.AgentID = strings.TrimSpace(req.AgentID)
	req.AgentName = strings.TrimSpace(req.AgentName)
	if req.Kind == "" {
		return nil, errors.New("sidebar browser action kind is required")
	}
	var out SidebarBrowserActionResult
	if err := c.doJSON(ctx, http.MethodPost, "/v1/action", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// OpenTab calls POST /v1/tabs/open to create a dedicated sidebar browser tab
// (optionally owned by an agent and opened in the background).
func (c *SidebarBrowserClient) OpenTab(ctx context.Context, req SidebarBrowserOpenTabRequest) (*SidebarBrowserOpenTabResult, error) {
	req.ScopeID = strings.TrimSpace(req.ScopeID)
	req.URL = strings.TrimSpace(req.URL)
	req.AgentID = strings.TrimSpace(req.AgentID)
	req.AgentName = strings.TrimSpace(req.AgentName)
	var out SidebarBrowserOpenTabResult
	if err := c.doJSON(ctx, http.MethodPost, "/v1/tabs/open", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ReleaseTab calls POST /v1/release to release an agent's exclusive control lock on tabKey.
func (c *SidebarBrowserClient) ReleaseTab(ctx context.Context, tabKey, agentID string) (*SidebarBrowserReleaseResult, error) {
	payload := struct {
		TabKey  string `json:"tabKey,omitempty"`
		AgentID string `json:"agentId,omitempty"`
	}{
		TabKey:  strings.TrimSpace(tabKey),
		AgentID: strings.TrimSpace(agentID),
	}
	var out SidebarBrowserReleaseResult
	if err := c.doJSON(ctx, http.MethodPost, "/v1/release", payload, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// TakeOver calls POST /v1/takeover to release agent control on tabKey (or the active tab when empty).
func (c *SidebarBrowserClient) TakeOver(ctx context.Context, tabKey string) (*SidebarBrowserTakeOverResult, error) {
	payload := struct {
		TabKey string `json:"tabKey,omitempty"`
	}{
		TabKey: strings.TrimSpace(tabKey),
	}
	var out SidebarBrowserTakeOverResult
	if err := c.doJSON(ctx, http.MethodPost, "/v1/takeover", payload, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *SidebarBrowserClient) doJSON(ctx context.Context, method, endpointPath string, reqBody any, out any) error {
	if c == nil {
		return errors.New("sidebar browser bridge client is not configured")
	}

	var bodyReader io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return fmt.Errorf("encode sidebar browser request %s %s: %w", method, endpointPath, err)
		}
		bodyReader = bytes.NewReader(raw)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+endpointPath, bodyReader)
	if err != nil {
		return fmt.Errorf("build sidebar browser request %s %s: %w", method, endpointPath, err)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Accept", "application/json")
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("sidebar browser %s %s: %w", method, endpointPath, err)
	}
	defer resp.Body.Close()

	rawResp, err := io.ReadAll(io.LimitReader(resp.Body, maxSidebarBrowserResponseBytes+1))
	if err != nil {
		return fmt.Errorf("read sidebar browser response %s %s: %w", method, endpointPath, err)
	}
	if len(rawResp) > maxSidebarBrowserResponseBytes {
		return fmt.Errorf("sidebar browser response %s %s exceeded %d bytes", method, endpointPath, maxSidebarBrowserResponseBytes)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return parseSidebarBrowserError(resp.StatusCode, rawResp)
	}

	if out == nil || len(bytes.TrimSpace(rawResp)) == 0 {
		return nil
	}
	if err := json.Unmarshal(rawResp, out); err != nil {
		return fmt.Errorf("decode sidebar browser response %s %s: %w", method, endpointPath, err)
	}
	return nil
}

func parseSidebarBrowserError(status int, body []byte) *SidebarBrowserError {
	var parsed struct {
		Error             string `json:"error"`
		ErrorCode         string `json:"errorCode"`
		LockedByAgentID   string `json:"lockedByAgentId"`
		LockedByAgentName string `json:"lockedByAgentName"`
	}
	if json.Unmarshal(body, &parsed) == nil &&
		(parsed.Error != "" || parsed.ErrorCode != "" || parsed.LockedByAgentID != "" || parsed.LockedByAgentName != "") {
		return &SidebarBrowserError{
			Status:            status,
			ErrorCode:         parsed.ErrorCode,
			Message:           parsed.Error,
			LockedByAgentID:   parsed.LockedByAgentID,
			LockedByAgentName: parsed.LockedByAgentName,
		}
	}
	trimmed := strings.TrimSpace(string(body))
	if len(trimmed) > 512 {
		trimmed = trimmed[:512]
	}
	return &SidebarBrowserError{
		Status:  status,
		Message: trimmed,
	}
}

func validateSidebarBrowserURL(rawURL string) (string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", errors.New("sidebar browser bridge URL is required")
	}
	if strings.ContainsAny(trimmed, "\r\n\x00") {
		return "", errors.New("sidebar browser bridge URL contains invalid control characters")
	}

	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("parse sidebar browser bridge URL: %w", err)
	}
	if parsed.Opaque != "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("sidebar browser bridge URL must be a plain loopback origin: %q", rawURL)
	}
	if !strings.EqualFold(parsed.Scheme, "http") {
		return "", fmt.Errorf("sidebar browser bridge URL must use http scheme, got %q", parsed.Scheme)
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return "", fmt.Errorf("sidebar browser bridge URL must not include a path: %q", parsed.Path)
	}

	host := strings.ToLower(strings.TrimSpace(parsed.Hostname()))
	if !isLoopbackBridgeHost(host) {
		return "", fmt.Errorf("sidebar browser bridge URL must target loopback (127.0.0.1, localhost, or ::1), got %q", host)
	}

	if portStr := parsed.Port(); portStr != "" {
		port, convErr := strconv.Atoi(portStr)
		if convErr != nil || port < 1 || port > 65535 {
			return "", fmt.Errorf("sidebar browser bridge URL has invalid port %q", portStr)
		}
	}

	return "http://" + parsed.Host, nil
}

func isLoopbackBridgeHost(host string) bool {
	if host == "localhost" || host == "127.0.0.1" || host == "::1" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
