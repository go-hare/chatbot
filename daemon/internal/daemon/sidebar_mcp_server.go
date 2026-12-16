package daemon

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"chatbot/daemon/pkg/protocol"
)

const (
	// SidebarBrowserMcpServerName is the canonical MCP server key injected into
	// agent MCP configs. It uses ASCII alphanumeric + "_" to satisfy Codex's
	// bare TOML key requirement.
	SidebarBrowserMcpServerName = "chatbot_browser"

	defaultMcpProtocolVersion = "2025-03-26"
	defaultScheduleTimezone   = "Asia/Shanghai"
	maxSidebarMcpRequestBytes = 2 << 20 // 2 MiB
	sidebarMcpTokenBytes      = 32
)

// SidebarMcpScope binds a daemon-issued MCP bearer token to a single chat group
// scope, agent identity, and capability set so cross-group tabs cannot be
// observed or controlled and browser tools stay gated to capable sessions.
type SidebarMcpScope struct {
	ScopeID      string
	AgentID      string
	AgentName    string
	AllowBrowser bool
}

func normalizeSidebarMcpScope(scope SidebarMcpScope) SidebarMcpScope {
	scope.ScopeID = strings.TrimSpace(scope.ScopeID)
	if scope.ScopeID == "" {
		scope.ScopeID = "global"
	}
	scope.AgentID = strings.TrimSpace(scope.AgentID)
	scope.AgentName = strings.TrimSpace(scope.AgentName)
	return scope
}

// SidebarBrowserMcpServer exposes local ChatBot MCP tools (interactive option
// cards and, when configured, Electron's sidebar browser) to local agent CLIs
// over a scoped, loopback-only MCP Streamable HTTP endpoint (/mcp).
//
// Electron's master CHATBOT_SIDEBAR_BROWSER_TOKEN stays strictly inside client
// memory; spawned agents only receive per-scope random bearer tokens.
type SidebarBrowserMcpServer struct {
	client       *SidebarBrowserClient
	logger       *slog.Logger
	listener     net.Listener
	server       *http.Server
	endpointURL  string
	allowedHosts map[string]struct{}

	mu            sync.RWMutex
	gatewayClient *Client
	scopesByKey   map[SidebarMcpScope]string
	scopesByToken map[string]SidebarMcpScope

	closeOnce sync.Once
	serveDone chan struct{}
}

// NewSidebarBrowserMcpServer starts a loopback-only MCP Streamable HTTP server
// bound to 127.0.0.1:0. When client is non-nil, scoped browser tool calls are
// proxied to Electron's sidebar browser bridge; when client is nil, the server
// still serves non-browser interactive tools such as chatbot_ask_options.
func NewSidebarBrowserMcpServer(client *SidebarBrowserClient, logger *slog.Logger) (*SidebarBrowserMcpServer, error) {
	if logger == nil {
		logger = slog.Default()
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen sidebar browser MCP server: %w", err)
	}
	tcpAddr, ok := ln.Addr().(*net.TCPAddr)
	if !ok {
		_ = ln.Close()
		return nil, fmt.Errorf("unexpected sidebar browser MCP listener address %T", ln.Addr())
	}

	port := tcpAddr.Port
	s := &SidebarBrowserMcpServer{
		client:      client,
		logger:      logger,
		listener:    ln,
		endpointURL: fmt.Sprintf("http://127.0.0.1:%d/mcp", port),
		allowedHosts: map[string]struct{}{
			fmt.Sprintf("127.0.0.1:%d", port): {},
			fmt.Sprintf("localhost:%d", port): {},
		},
		scopesByKey:   make(map[SidebarMcpScope]string),
		scopesByToken: make(map[string]SidebarMcpScope),
		serveDone:     make(chan struct{}),
	}

	s.server = &http.Server{
		Handler:           http.HandlerFunc(s.handleHTTP),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		defer close(s.serveDone)
		if serveErr := s.server.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			s.logger.Warn("sidebar browser MCP server exited unexpectedly", "error", serveErr)
		}
	}()

	return s, nil
}

// EndpointURL returns the loopback HTTP URL serving MCP Streamable HTTP (/mcp).
func (s *SidebarBrowserMcpServer) EndpointURL() string {
	if s == nil {
		return ""
	}
	return s.endpointURL
}

// SetGatewayClient attaches an optional gateway REST client so the MCP server
// can expose group-scoped scheduled job management tools.
func (s *SidebarBrowserMcpServer) SetGatewayClient(c *Client) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.gatewayClient = c
	s.mu.Unlock()
}

func (s *SidebarBrowserMcpServer) getGatewayClient() *Client {
	if s == nil {
		return nil
	}
	s.mu.RLock()
	c := s.gatewayClient
	s.mu.RUnlock()
	return c
}

// IssueScope returns the loopback endpoint URL and a stable 32-byte random hex
// bearer token for the given (ScopeID, AgentID, AgentName, AllowBrowser) tuple.
//
// Stability within a server instance keeps WarmSessionPool fingerprints
// identical across turns in the same group while isolating different scopes.
func (s *SidebarBrowserMcpServer) IssueScope(scope SidebarMcpScope) (endpointURL, bearerToken string) {
	if s == nil {
		return "", ""
	}
	norm := normalizeSidebarMcpScope(scope)
	if s.client == nil {
		norm.AllowBrowser = false
	}

	s.mu.RLock()
	if existing, ok := s.scopesByKey[norm]; ok {
		s.mu.RUnlock()
		return s.endpointURL, existing
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.scopesByKey[norm]; ok {
		return s.endpointURL, existing
	}
	token := generateSidebarMcpHex(sidebarMcpTokenBytes)
	s.scopesByKey[norm] = token
	s.scopesByToken[token] = norm
	return s.endpointURL, token
}

// Close gracefully shuts down the loopback MCP server. It is safe to call more than once.
func (s *SidebarBrowserMcpServer) Close() error {
	if s == nil {
		return nil
	}
	var closeErr error
	s.closeOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if err := s.server.Shutdown(ctx); err != nil {
			closeErr = s.server.Close()
		}
		<-s.serveDone
	})
	return closeErr
}

// MergeSidebarBrowserMcpConfig merges the chatbot_browser HTTP MCP server entry
// into an existing Claude-style MCP config JSON object while preserving all
// existing top-level keys and servers.
//
// If existing is malformed JSON, MergeSidebarBrowserMcpConfig still returns a
// valid fallback MCP config containing chatbot_browser along with a non-nil error
// so the caller can log a warning and proceed safely.
func MergeSidebarBrowserMcpConfig(existing json.RawMessage, endpointURL, bearerToken string) (json.RawMessage, error) {
	entryRaw, err := json.Marshal(map[string]any{
		"type": "http",
		"url":  endpointURL,
		"headers": map[string]string{
			"Authorization": "Bearer " + bearerToken,
		},
	})
	if err != nil {
		return nil, fmt.Errorf("marshal sidebar browser MCP entry: %w", err)
	}

	buildFallback := func() json.RawMessage {
		out, _ := json.Marshal(map[string]any{
			"mcpServers": map[string]json.RawMessage{
				SidebarBrowserMcpServerName: entryRaw,
			},
		})
		return out
	}

	trimmed := bytes.TrimSpace(existing)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return buildFallback(), nil
	}

	var top map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &top); err != nil || top == nil {
		if err == nil {
			err = errors.New("mcp_config must be a JSON object")
		}
		return buildFallback(), fmt.Errorf("parse existing mcp_config: %w", err)
	}

	servers := make(map[string]json.RawMessage)
	var warnErr error
	if rawServers, ok := top["mcpServers"]; ok {
		trimmedServers := bytes.TrimSpace(rawServers)
		if len(trimmedServers) > 0 && !bytes.Equal(trimmedServers, []byte("null")) {
			if err := json.Unmarshal(trimmedServers, &servers); err != nil || servers == nil {
				if err == nil {
					err = errors.New("mcpServers must be a JSON object")
				}
				warnErr = fmt.Errorf("parse existing mcpServers: %w", err)
				servers = make(map[string]json.RawMessage)
			}
		}
	}

	servers[SidebarBrowserMcpServerName] = entryRaw
	serversRaw, err := json.Marshal(servers)
	if err != nil {
		return buildFallback(), fmt.Errorf("marshal mcpServers: %w", err)
	}
	top["mcpServers"] = serversRaw

	merged, err := json.Marshal(top)
	if err != nil {
		return buildFallback(), fmt.Errorf("marshal merged mcp_config: %w", err)
	}
	return json.RawMessage(merged), warnErr
}

func (s *SidebarBrowserMcpServer) authenticateToken(presented string) (SidebarMcpScope, bool) {
	if presented == "" {
		return SidebarMcpScope{}, false
	}
	presentedBytes := []byte(presented)

	s.mu.RLock()
	defer s.mu.RUnlock()

	var matched SidebarMcpScope
	found := false
	for issued, scope := range s.scopesByToken {
		if subtle.ConstantTimeCompare(presentedBytes, []byte(issued)) == 1 {
			matched = scope
			found = true
		}
	}
	return matched, found
}

func (s *SidebarBrowserMcpServer) handleHTTP(w http.ResponseWriter, r *http.Request) {
	host := strings.ToLower(strings.TrimSpace(r.Host))
	if _, ok := s.allowedHosts[host]; !ok {
		writeJSONStatus(w, http.StatusForbidden, map[string]any{"error": "forbidden host"})
		return
	}

	if r.URL.Path != "/mcp" {
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "not found"})
		return
	}

	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	scheme, token, ok := strings.Cut(authHeader, " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		w.Header().Set("WWW-Authenticate", "Bearer")
		writeJSONStatus(w, http.StatusUnauthorized, map[string]any{"error": "missing bearer authorization"})
		return
	}
	scope, valid := s.authenticateToken(strings.TrimSpace(token))
	if !valid {
		w.Header().Set("WWW-Authenticate", "Bearer")
		writeJSONStatus(w, http.StatusUnauthorized, map[string]any{"error": "invalid bearer token"})
		return
	}

	switch r.Method {
	case http.MethodGet:
		w.Header().Set("Allow", "POST, DELETE")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	case http.MethodDelete:
		w.WriteHeader(http.StatusOK)
		return
	case http.MethodPost:
		s.handleJSONRPC(w, r, scope)
		return
	default:
		w.Header().Set("Allow", "POST, DELETE")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
}

type mcpJSONRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type mcpJSONRPCResponse struct {
	JSONRPC string           `json:"jsonrpc"`
	ID      json.RawMessage  `json:"id"`
	Result  any              `json:"result,omitempty"`
	Error   *mcpJSONRPCError `json:"error,omitempty"`
}

type mcpJSONRPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type mcpContentBlock struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
}

type mcpToolCallResult struct {
	Content []mcpContentBlock `json:"content"`
	IsError bool              `json:"isError,omitempty"`
}

func (s *SidebarBrowserMcpServer) handleJSONRPC(w http.ResponseWriter, r *http.Request, scope SidebarMcpScope) {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxSidebarMcpRequestBytes+1))
	if err != nil {
		writeJSONStatus(w, http.StatusBadRequest, mcpJSONRPCResponse{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   &mcpJSONRPCError{Code: -32700, Message: "failed to read request body"},
		})
		return
	}
	if len(body) > maxSidebarMcpRequestBytes {
		writeJSONStatus(w, http.StatusRequestEntityTooLarge, mcpJSONRPCResponse{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   &mcpJSONRPCError{Code: -32600, Message: "request body exceeds maximum allowed size"},
		})
		return
	}

	var req mcpJSONRPCRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeJSONStatus(w, http.StatusBadRequest, mcpJSONRPCResponse{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   &mcpJSONRPCError{Code: -32700, Message: "invalid JSON-RPC payload"},
		})
		return
	}

	method := strings.TrimSpace(req.Method)
	if method == "" {
		writeJSONStatus(w, http.StatusBadRequest, mcpJSONRPCResponse{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   &mcpJSONRPCError{Code: -32600, Message: "missing JSON-RPC method"},
		})
		return
	}

	trimmedID := bytes.TrimSpace(req.ID)
	if len(trimmedID) == 0 ||
		method == "notifications/initialized" ||
		method == "notifications/cancelled" ||
		strings.HasPrefix(method, "notifications/") {
		w.WriteHeader(http.StatusAccepted)
		return
	}

	switch method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		if len(bytes.TrimSpace(req.Params)) > 0 {
			_ = json.Unmarshal(req.Params, &params)
		}
		protoVer := strings.TrimSpace(params.ProtocolVersion)
		if protoVer == "" {
			protoVer = defaultMcpProtocolVersion
		}
		w.Header().Set("Mcp-Session-Id", generateSidebarMcpHex(16))
		writeJSONStatus(w, http.StatusOK, mcpJSONRPCResponse{
			JSONRPC: "2.0",
			ID:      trimmedID,
			Result: map[string]any{
				"protocolVersion": protoVer,
				"capabilities": map[string]any{
					"tools": map[string]any{
						"listChanged": false,
					},
				},
				"serverInfo": map[string]any{
					"name":    SidebarBrowserMcpServerName,
					"version": "1.0.0",
				},
			},
		})

	case "ping":
		writeJSONStatus(w, http.StatusOK, mcpJSONRPCResponse{
			JSONRPC: "2.0",
			ID:      trimmedID,
			Result:  map[string]any{},
		})

	case "tools/list":
		writeJSONStatus(w, http.StatusOK, mcpJSONRPCResponse{
			JSONRPC: "2.0",
			ID:      trimmedID,
			Result: map[string]any{
				"tools": sidebarMcpToolDefinitions(s.browserAllowed(scope), s.schedulesAllowed(scope)),
			},
		})

	case "tools/call":
		var params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil || strings.TrimSpace(params.Name) == "" {
			writeJSONStatus(w, http.StatusOK, mcpJSONRPCResponse{
				JSONRPC: "2.0",
				ID:      trimmedID,
				Error:   &mcpJSONRPCError{Code: -32602, Message: "invalid tools/call params"},
			})
			return
		}
		res, rpcErr := s.callTool(r.Context(), scope, strings.TrimSpace(params.Name), params.Arguments)
		if rpcErr != nil {
			writeJSONStatus(w, http.StatusOK, mcpJSONRPCResponse{
				JSONRPC: "2.0",
				ID:      trimmedID,
				Error:   rpcErr,
			})
			return
		}
		writeJSONStatus(w, http.StatusOK, mcpJSONRPCResponse{
			JSONRPC: "2.0",
			ID:      trimmedID,
			Result:  res,
		})

	default:
		writeJSONStatus(w, http.StatusOK, mcpJSONRPCResponse{
			JSONRPC: "2.0",
			ID:      trimmedID,
			Error:   &mcpJSONRPCError{Code: -32601, Message: fmt.Sprintf("method not found: %s", method)},
		})
	}
}

func (s *SidebarBrowserMcpServer) browserAllowed(scope SidebarMcpScope) bool {
	return s != nil && s.client != nil && scope.AllowBrowser
}

func isValidScheduleGroupID(scopeID string) bool {
	trimmed := strings.TrimSpace(scopeID)
	return trimmed != "" && trimmed != "global"
}

func (s *SidebarBrowserMcpServer) schedulesAllowed(scope SidebarMcpScope) bool {
	return s != nil && s.getGatewayClient() != nil && isValidScheduleGroupID(scope.ScopeID)
}

func (s *SidebarBrowserMcpServer) requireBrowserAccess(scope SidebarMcpScope) *mcpToolCallResult {
	if s.client == nil {
		return mcpToolError("BROWSER_UNAVAILABLE", "sidebar browser is not available in this session", "", "", "")
	}
	if !scope.AllowBrowser {
		return mcpToolError("BROWSER_FORBIDDEN", "sidebar browser tools are not enabled for this scope", "", "", "")
	}
	return nil
}

func (s *SidebarBrowserMcpServer) requireScheduleAccess(scope SidebarMcpScope) (*Client, *mcpToolCallResult) {
	gw := s.getGatewayClient()
	if gw == nil {
		return nil, mcpToolError("SCHEDULE_UNAVAILABLE", "scheduled job management is not available in this session", "", "", "")
	}
	if !isValidScheduleGroupID(scope.ScopeID) {
		return nil, mcpToolError("INVALID_SCOPE", "scheduled job tools require a specific chat group scope and cannot be used in global scope", "", "", "")
	}
	return gw, nil
}

func (s *SidebarBrowserMcpServer) callTool(
	ctx context.Context,
	scope SidebarMcpScope,
	name string,
	rawArgs json.RawMessage,
) (*mcpToolCallResult, *mcpJSONRPCError) {
	switch name {
	case "chatbot_ask_options":
		return s.toolAskOptions(rawArgs), nil
	case "chatbot_schedule_list":
		return s.toolScheduleList(ctx, scope), nil
	case "chatbot_schedule_create":
		return s.toolScheduleCreate(ctx, scope, rawArgs), nil
	case "chatbot_schedule_update":
		return s.toolScheduleUpdate(ctx, scope, rawArgs), nil
	case "chatbot_schedule_delete":
		return s.toolScheduleDelete(ctx, scope, rawArgs), nil
	case "chatbot_browser_open_tab",
		"chatbot_browser_list_tabs",
		"chatbot_browser_action",
		"chatbot_browser_webmcp_list",
		"chatbot_browser_webmcp_call",
		"chatbot_browser_release":
		if errRes := s.requireBrowserAccess(scope); errRes != nil {
			return errRes, nil
		}
		switch name {
		case "chatbot_browser_open_tab":
			return s.toolOpenTab(ctx, scope, rawArgs), nil
		case "chatbot_browser_list_tabs":
			return s.toolListTabs(ctx, scope), nil
		case "chatbot_browser_action":
			return s.toolAction(ctx, scope, rawArgs), nil
		case "chatbot_browser_webmcp_list":
			return s.toolWebMcpList(ctx, scope, rawArgs), nil
		case "chatbot_browser_webmcp_call":
			return s.toolWebMcpCall(ctx, scope, rawArgs), nil
		case "chatbot_browser_release":
			return s.toolRelease(ctx, scope, rawArgs), nil
		}
	}
	return nil, &mcpJSONRPCError{Code: -32602, Message: fmt.Sprintf("unknown tool: %s", name)}
}

const askOptionsPresentedInstruction = "The interactive option card has been shown to the user in chat. End this turn now with at most one brief sentence (do not repeat the options in plain text) and wait for the user's selection."

type askOptionItem struct {
	ID          string `json:"id,omitempty"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Recommended bool   `json:"recommended,omitempty"`
}

type askOptionsQuestion struct {
	ID            string          `json:"id,omitempty"`
	Question      string          `json:"question"`
	Options       []askOptionItem `json:"options"`
	SelectionMode string          `json:"selectionMode,omitempty"`
	AllowCustom   *bool           `json:"allowCustom,omitempty"`
	MinSelections *int            `json:"minSelections,omitempty"`
	MaxSelections *int            `json:"maxSelections,omitempty"`
}

type askOptionsArgs struct {
	Question      string               `json:"question,omitempty"`
	Options       []askOptionItem      `json:"options,omitempty"`
	SelectionMode string               `json:"selectionMode,omitempty"`
	AllowCustom   *bool                `json:"allowCustom,omitempty"`
	MinSelections *int                 `json:"minSelections,omitempty"`
	MaxSelections *int                 `json:"maxSelections,omitempty"`
	Questions     []askOptionsQuestion `json:"questions,omitempty"`
}

type askOptionsToolResult struct {
	OK            bool   `json:"ok"`
	Status        string `json:"status"`
	QuestionCount int    `json:"questionCount"`
	Instruction   string `json:"instruction"`
}

func validateAskOptionsArgs(rawArgs json.RawMessage) ([]askOptionsQuestion, error) {
	var args askOptionsArgs
	if err := decodeToolArgs(rawArgs, &args); err != nil {
		return nil, err
	}

	var questions []askOptionsQuestion
	if len(args.Questions) > 0 {
		questions = make([]askOptionsQuestion, len(args.Questions))
		copy(questions, args.Questions)
	} else if strings.TrimSpace(args.Question) != "" || len(args.Options) > 0 {
		questions = []askOptionsQuestion{
			{
				Question:      args.Question,
				Options:       args.Options,
				SelectionMode: args.SelectionMode,
				AllowCustom:   args.AllowCustom,
				MinSelections: args.MinSelections,
				MaxSelections: args.MaxSelections,
			},
		}
	} else {
		return nil, errors.New("must provide either a non-empty questions array or question with options")
	}

	for qi := range questions {
		q := &questions[qi]
		q.ID = strings.TrimSpace(q.ID)
		if q.ID == "" {
			q.ID = fmt.Sprintf("question_%d", qi+1)
		}
		q.Question = strings.TrimSpace(q.Question)
		if q.Question == "" {
			return nil, fmt.Errorf("questions[%d].question must be non-empty", qi)
		}

		mode := strings.TrimSpace(q.SelectionMode)
		if mode == "" {
			mode = "single"
		}
		if mode != "single" && mode != "multi" {
			return nil, fmt.Errorf("questions[%d].selectionMode must be \"single\" or \"multi\", got %q", qi, q.SelectionMode)
		}
		q.SelectionMode = mode

		if q.MinSelections != nil && *q.MinSelections < 0 {
			return nil, fmt.Errorf("questions[%d].minSelections must be >= 0", qi)
		}
		if q.MaxSelections != nil && *q.MaxSelections < 1 {
			return nil, fmt.Errorf("questions[%d].maxSelections must be >= 1", qi)
		}
		if q.MinSelections != nil && q.MaxSelections != nil && *q.MinSelections > *q.MaxSelections {
			return nil, fmt.Errorf("questions[%d].minSelections (%d) cannot exceed maxSelections (%d)", qi, *q.MinSelections, *q.MaxSelections)
		}

		if len(q.Options) < 2 {
			return nil, fmt.Errorf("questions[%d].options must contain at least 2 options", qi)
		}
		normalizedOpts := make([]askOptionItem, len(q.Options))
		for oi, opt := range q.Options {
			label := strings.TrimSpace(opt.Label)
			if label == "" {
				return nil, fmt.Errorf("questions[%d].options[%d].label must be non-empty", qi, oi)
			}
			id := strings.TrimSpace(opt.ID)
			if id == "" {
				id = fmt.Sprintf("option_%d", oi+1)
			}
			normalizedOpts[oi] = askOptionItem{
				ID:          id,
				Label:       label,
				Description: strings.TrimSpace(opt.Description),
				Recommended: opt.Recommended,
			}
		}
		q.Options = normalizedOpts
	}

	return questions, nil
}

func (s *SidebarBrowserMcpServer) toolAskOptions(rawArgs json.RawMessage) *mcpToolCallResult {
	questions, err := validateAskOptionsArgs(rawArgs)
	if err != nil {
		return mcpToolError("INVALID_ARGS", err.Error(), "", "", "")
	}
	return mcpToolJSONSuccess(askOptionsToolResult{
		OK:            true,
		Status:        "presented_to_user",
		QuestionCount: len(questions),
		Instruction:   askOptionsPresentedInstruction,
	})
}

func isValidScheduleType(t string) bool {
	switch t {
	case "cron", "interval", "once":
		return true
	default:
		return false
	}
}

func (s *SidebarBrowserMcpServer) toolScheduleList(ctx context.Context, scope SidebarMcpScope) *mcpToolCallResult {
	gw, errRes := s.requireScheduleAccess(scope)
	if errRes != nil {
		return errRes
	}
	jobs, err := gw.ListGroupSchedules(ctx, scope.ScopeID)
	if err != nil {
		return mcpToolErrorFromGateway(err)
	}
	if jobs == nil {
		jobs = []protocol.ScheduledJob{}
	}
	return mcpToolJSONSuccess(protocol.ListGroupSchedulesResponse{Jobs: jobs})
}

func (s *SidebarBrowserMcpServer) toolScheduleCreate(ctx context.Context, scope SidebarMcpScope, rawArgs json.RawMessage) *mcpToolCallResult {
	gw, errRes := s.requireScheduleAccess(scope)
	if errRes != nil {
		return errRes
	}
	agentID := strings.TrimSpace(scope.AgentID)
	if agentID == "" {
		return mcpToolError("SCHEDULE_AGENT_REQUIRED", "current MCP scope is missing a bound agentId", "", "", "")
	}

	var args struct {
		Name            string `json:"name"`
		Prompt          string `json:"prompt"`
		ScheduleType    string `json:"scheduleType"`
		CronExpr        string `json:"cronExpr,omitempty"`
		IntervalMinutes int    `json:"intervalMinutes,omitempty"`
		RunAt           string `json:"runAt,omitempty"`
		Timezone        string `json:"timezone,omitempty"`
		Enabled         *bool  `json:"enabled,omitempty"`
	}
	if err := decodeToolArgs(rawArgs, &args); err != nil {
		return mcpToolError("INVALID_ARGS", err.Error(), "", "", "")
	}

	name := strings.TrimSpace(args.Name)
	if name == "" {
		return mcpToolError("INVALID_ARGS", "name is required", "", "", "")
	}
	prompt := strings.TrimSpace(args.Prompt)
	if prompt == "" {
		return mcpToolError("INVALID_ARGS", "prompt is required", "", "", "")
	}
	scheduleType := strings.TrimSpace(args.ScheduleType)
	if !isValidScheduleType(scheduleType) {
		return mcpToolError("INVALID_ARGS", fmt.Sprintf("scheduleType must be one of cron|interval|once, got %q", scheduleType), "", "", "")
	}

	cronExpr := strings.TrimSpace(args.CronExpr)
	runAt := strings.TrimSpace(args.RunAt)
	switch scheduleType {
	case "cron":
		if cronExpr == "" {
			return mcpToolError("INVALID_ARGS", "cronExpr is required when scheduleType is \"cron\"", "", "", "")
		}
	case "interval":
		if args.IntervalMinutes <= 0 {
			return mcpToolError("INVALID_ARGS", "intervalMinutes must be > 0 when scheduleType is \"interval\"", "", "", "")
		}
	case "once":
		if runAt == "" {
			return mcpToolError("INVALID_ARGS", "runAt is required when scheduleType is \"once\"", "", "", "")
		}
	}

	tz := strings.TrimSpace(args.Timezone)
	if tz == "" {
		tz = defaultScheduleTimezone
	}
	enabled := true
	if args.Enabled != nil {
		enabled = *args.Enabled
	}

	job, err := gw.CreateGroupSchedule(ctx, scope.ScopeID, protocol.CreateScheduledJobRequest{
		Name:            name,
		Prompt:          prompt,
		AgentID:         agentID,
		ScheduleType:    scheduleType,
		CronExpr:        cronExpr,
		IntervalMinutes: args.IntervalMinutes,
		RunAt:           runAt,
		Timezone:        tz,
		Enabled:         &enabled,
	})
	if err != nil {
		return mcpToolErrorFromGateway(err)
	}
	return mcpToolJSONSuccess(job)
}

func (s *SidebarBrowserMcpServer) toolScheduleUpdate(ctx context.Context, scope SidebarMcpScope, rawArgs json.RawMessage) *mcpToolCallResult {
	gw, errRes := s.requireScheduleAccess(scope)
	if errRes != nil {
		return errRes
	}

	var args struct {
		JobID           string  `json:"jobId"`
		Name            *string `json:"name,omitempty"`
		Prompt          *string `json:"prompt,omitempty"`
		ScheduleType    *string `json:"scheduleType,omitempty"`
		CronExpr        *string `json:"cronExpr,omitempty"`
		IntervalMinutes *int    `json:"intervalMinutes,omitempty"`
		RunAt           *string `json:"runAt,omitempty"`
		Timezone        *string `json:"timezone,omitempty"`
		Enabled         *bool   `json:"enabled,omitempty"`
	}
	if err := decodeToolArgs(rawArgs, &args); err != nil {
		return mcpToolError("INVALID_ARGS", err.Error(), "", "", "")
	}

	jobID := strings.TrimSpace(args.JobID)
	if jobID == "" {
		return mcpToolError("INVALID_ARGS", "jobId is required", "", "", "")
	}

	req := protocol.UpdateScheduledJobRequest{
		IntervalMinutes: args.IntervalMinutes,
		Enabled:         args.Enabled,
	}
	hasUpdate := args.IntervalMinutes != nil || args.Enabled != nil

	if args.IntervalMinutes != nil && *args.IntervalMinutes <= 0 {
		return mcpToolError("INVALID_ARGS", "intervalMinutes must be > 0", "", "", "")
	}
	if args.Name != nil {
		v := strings.TrimSpace(*args.Name)
		if v == "" {
			return mcpToolError("INVALID_ARGS", "name cannot be empty", "", "", "")
		}
		req.Name = &v
		hasUpdate = true
	}
	if args.Prompt != nil {
		v := strings.TrimSpace(*args.Prompt)
		if v == "" {
			return mcpToolError("INVALID_ARGS", "prompt cannot be empty", "", "", "")
		}
		req.Prompt = &v
		hasUpdate = true
	}
	if args.ScheduleType != nil {
		v := strings.TrimSpace(*args.ScheduleType)
		if !isValidScheduleType(v) {
			return mcpToolError("INVALID_ARGS", fmt.Sprintf("scheduleType must be one of cron|interval|once, got %q", v), "", "", "")
		}
		req.ScheduleType = &v
		hasUpdate = true
	}
	if args.CronExpr != nil {
		v := strings.TrimSpace(*args.CronExpr)
		req.CronExpr = &v
		hasUpdate = true
	}
	if args.RunAt != nil {
		v := strings.TrimSpace(*args.RunAt)
		req.RunAt = &v
		hasUpdate = true
	}
	if args.Timezone != nil {
		v := strings.TrimSpace(*args.Timezone)
		if v == "" {
			return mcpToolError("INVALID_ARGS", "timezone cannot be empty", "", "", "")
		}
		req.Timezone = &v
		hasUpdate = true
	}
	if !hasUpdate {
		return mcpToolError("INVALID_ARGS", "at least one field to update must be provided", "", "", "")
	}

	job, err := gw.UpdateGroupSchedule(ctx, scope.ScopeID, jobID, req)
	if err != nil {
		return mcpToolErrorFromGateway(err)
	}
	return mcpToolJSONSuccess(job)
}

func (s *SidebarBrowserMcpServer) toolScheduleDelete(ctx context.Context, scope SidebarMcpScope, rawArgs json.RawMessage) *mcpToolCallResult {
	gw, errRes := s.requireScheduleAccess(scope)
	if errRes != nil {
		return errRes
	}

	var args struct {
		JobID string `json:"jobId"`
	}
	if err := decodeToolArgs(rawArgs, &args); err != nil {
		return mcpToolError("INVALID_ARGS", err.Error(), "", "", "")
	}
	jobID := strings.TrimSpace(args.JobID)
	if jobID == "" {
		return mcpToolError("INVALID_ARGS", "jobId is required", "", "", "")
	}

	if err := gw.DeleteGroupSchedule(ctx, scope.ScopeID, jobID); err != nil {
		return mcpToolErrorFromGateway(err)
	}
	return mcpToolJSONSuccess(map[string]any{
		"ok":      true,
		"deleted": true,
		"jobId":   jobID,
		"groupId": scope.ScopeID,
	})
}

func (s *SidebarBrowserMcpServer) toolOpenTab(ctx context.Context, scope SidebarMcpScope, rawArgs json.RawMessage) *mcpToolCallResult {
	var args struct {
		URL        string `json:"url"`
		Background *bool  `json:"background,omitempty"`
	}
	if err := decodeToolArgs(rawArgs, &args); err != nil {
		return mcpToolError("INVALID_ARGS", err.Error(), "", "", "")
	}
	validURL, err := validateSidebarMcpWebURL(args.URL)
	if err != nil {
		return mcpToolError("INVALID_URL", err.Error(), "", "", "")
	}
	bg := false
	if args.Background != nil {
		bg = *args.Background
	}

	res, err := s.client.OpenTab(ctx, SidebarBrowserOpenTabRequest{
		ScopeID:    scope.ScopeID,
		URL:        validURL,
		Background: &bg,
		AgentID:    scope.AgentID,
		AgentName:  scope.AgentName,
	})
	if err != nil {
		return mcpToolErrorFromBridge(err)
	}
	return mcpToolJSONSuccess(res)
}

func (s *SidebarBrowserMcpServer) toolListTabs(ctx context.Context, scope SidebarMcpScope) *mcpToolCallResult {
	resp, err := s.client.ListTabs(ctx)
	if err != nil {
		return mcpToolErrorFromBridge(err)
	}

	filtered := make([]SidebarBrowserTab, 0, len(resp.Tabs))
	for _, tab := range resp.Tabs {
		if isTabKeyInScope(tab.TabKey, scope.ScopeID) {
			filtered = append(filtered, tab)
		}
	}
	activeTabKey := ""
	if isTabKeyInScope(resp.ActiveTabKey, scope.ScopeID) {
		activeTabKey = resp.ActiveTabKey
	}

	return mcpToolJSONSuccess(SidebarBrowserTabsResponse{
		Tabs:         filtered,
		ActiveTabKey: activeTabKey,
	})
}

var allowedSidebarActionKinds = map[string]struct{}{
	"navigate": {},
	"snapshot": {},
	"click":    {},
	"type":     {},
	"scroll":   {},
	"press":    {},
	"back":     {},
	"forward":  {},
	"reload":   {},
}

func (s *SidebarBrowserMcpServer) toolAction(ctx context.Context, scope SidebarMcpScope, rawArgs json.RawMessage) *mcpToolCallResult {
	var args struct {
		TabKey            string   `json:"tabKey,omitempty"`
		Kind              string   `json:"kind"`
		URL               string   `json:"url,omitempty"`
		Selector          string   `json:"selector,omitempty"`
		X                 *float64 `json:"x,omitempty"`
		Y                 *float64 `json:"y,omitempty"`
		Text              string   `json:"text,omitempty"`
		Key               string   `json:"key,omitempty"`
		Modifiers         int      `json:"modifiers,omitempty"`
		DeltaX            float64  `json:"deltaX,omitempty"`
		DeltaY            float64  `json:"deltaY,omitempty"`
		ClearFirst        bool     `json:"clearFirst,omitempty"`
		IncludeScreenshot bool     `json:"includeScreenshot,omitempty"`
	}
	if err := decodeToolArgs(rawArgs, &args); err != nil {
		return mcpToolError("INVALID_ARGS", err.Error(), "", "", "")
	}

	kind := strings.TrimSpace(args.Kind)
	if _, ok := allowedSidebarActionKinds[kind]; !ok {
		return mcpToolError(
			"INVALID_ACTION_KIND",
			fmt.Sprintf("kind must be one of navigate|snapshot|click|type|scroll|press|back|forward|reload, got %q", kind),
			"",
			"",
			"",
		)
	}

	tabKey := strings.TrimSpace(args.TabKey)
	if tabKey == "" {
		resolved, errResult := s.resolveScopedActiveTabKey(ctx, scope)
		if errResult != nil {
			return errResult
		}
		tabKey = resolved
	} else if !isTabKeyInScope(tabKey, scope.ScopeID) {
		return mcpToolError(
			"CROSS_SCOPE_FORBIDDEN",
			fmt.Sprintf("tabKey %q does not belong to current scope %q", tabKey, scope.ScopeID),
			"",
			"",
			"Use chatbot_browser_list_tabs to inspect tabs in this group or chatbot_browser_open_tab to open a new one.",
		)
	}

	navURL := strings.TrimSpace(args.URL)
	if kind == "navigate" {
		validURL, err := validateSidebarMcpWebURL(navURL)
		if err != nil {
			return mcpToolError("INVALID_URL", err.Error(), "", "", "")
		}
		navURL = validURL
	}

	res, err := s.client.ExecuteAction(ctx, SidebarBrowserActionRequest{
		TabKey:            tabKey,
		Kind:              kind,
		URL:               navURL,
		Selector:          args.Selector,
		X:                 args.X,
		Y:                 args.Y,
		Text:              args.Text,
		Key:               args.Key,
		Modifiers:         args.Modifiers,
		DeltaX:            args.DeltaX,
		DeltaY:            args.DeltaY,
		ClearFirst:        args.ClearFirst,
		IncludeScreenshot: args.IncludeScreenshot,
		AgentID:           scope.AgentID,
		AgentName:         scope.AgentName,
	})
	if err != nil {
		return mcpToolErrorFromBridge(err)
	}
	if !res.OK && (res.ErrorCode != "" || res.Error != "") {
		return mcpToolError(res.ErrorCode, res.Error, res.LockedByAgentID, res.LockedByAgentName, conflictHint(res.ErrorCode))
	}

	if res.ScreenshotBase64 != "" {
		screenshot := res.ScreenshotBase64
		textPayload := *res
		textPayload.ScreenshotBase64 = ""
		textJSON, _ := json.Marshal(textPayload)
		return &mcpToolCallResult{
			Content: []mcpContentBlock{
				{Type: "text", Text: string(textJSON)},
				{Type: "image", Data: screenshot, MimeType: "image/png"},
			},
		}
	}
	return mcpToolJSONSuccess(res)
}

func (s *SidebarBrowserMcpServer) resolveScopedActiveTabKey(ctx context.Context, scope SidebarMcpScope) (string, *mcpToolCallResult) {
	tabsResp, err := s.client.ListTabs(ctx)
	if err != nil {
		return "", mcpToolErrorFromBridge(err)
	}
	if isTabKeyInScope(tabsResp.ActiveTabKey, scope.ScopeID) {
		return tabsResp.ActiveTabKey, nil
	}
	var firstInScope string
	for _, tab := range tabsResp.Tabs {
		if !isTabKeyInScope(tab.TabKey, scope.ScopeID) {
			continue
		}
		if tab.Visible {
			return tab.TabKey, nil
		}
		if firstInScope == "" {
			firstInScope = tab.TabKey
		}
	}
	if firstInScope != "" {
		return firstInScope, nil
	}
	return "", mcpToolError(
		"NO_TAB_IN_SCOPE",
		fmt.Sprintf("no sidebar browser tab is currently open in scope %q", scope.ScopeID),
		"",
		"",
		"Call chatbot_browser_open_tab with a URL first to open a sidebar browser tab in this group.",
	)
}

func (s *SidebarBrowserMcpServer) toolWebMcpList(ctx context.Context, scope SidebarMcpScope, rawArgs json.RawMessage) *mcpToolCallResult {
	var args struct {
		TabKey string `json:"tabKey"`
	}
	if err := decodeToolArgs(rawArgs, &args); err != nil {
		return mcpToolError("INVALID_ARGS", err.Error(), "", "", "")
	}
	tabKey := strings.TrimSpace(args.TabKey)
	if !isTabKeyInScope(tabKey, scope.ScopeID) {
		return mcpToolError(
			"CROSS_SCOPE_FORBIDDEN",
			fmt.Sprintf("tabKey %q is required and must belong to current scope %q", tabKey, scope.ScopeID),
			"",
			"",
			"Use chatbot_browser_list_tabs to find a tabKey in this group.",
		)
	}

	res, err := s.client.ListWebMcpTools(ctx, tabKey)
	if err != nil {
		return mcpToolErrorFromBridge(err)
	}
	if !res.OK && (res.ErrorCode != "" || res.Error != "") {
		return mcpToolError(res.ErrorCode, res.Error, "", "", "")
	}
	return mcpToolJSONSuccess(res)
}

func (s *SidebarBrowserMcpServer) toolWebMcpCall(ctx context.Context, scope SidebarMcpScope, rawArgs json.RawMessage) *mcpToolCallResult {
	var args struct {
		TabKey    string `json:"tabKey"`
		Name      string `json:"name"`
		ArgsJson  string `json:"argsJson,omitempty"`
		TimeoutMs int    `json:"timeoutMs,omitempty"`
	}
	if err := decodeToolArgs(rawArgs, &args); err != nil {
		return mcpToolError("INVALID_ARGS", err.Error(), "", "", "")
	}
	tabKey := strings.TrimSpace(args.TabKey)
	if !isTabKeyInScope(tabKey, scope.ScopeID) {
		return mcpToolError(
			"CROSS_SCOPE_FORBIDDEN",
			fmt.Sprintf("tabKey %q is required and must belong to current scope %q", tabKey, scope.ScopeID),
			"",
			"",
			"Use chatbot_browser_list_tabs to find a tabKey in this group.",
		)
	}
	name := strings.TrimSpace(args.Name)
	if name == "" {
		return mcpToolError("INVALID_ARGS", "name is required", "", "", "")
	}
	argsJSON := strings.TrimSpace(args.ArgsJson)
	if argsJSON == "" {
		argsJSON = "{}"
	}

	res, err := s.client.CallWebMcpTool(ctx, SidebarBrowserWebMcpCallRequest{
		TabKey:    tabKey,
		Name:      name,
		ArgsJson:  argsJSON,
		TimeoutMs: args.TimeoutMs,
		AgentID:   scope.AgentID,
		AgentName: scope.AgentName,
	})
	if err != nil {
		return mcpToolErrorFromBridge(err)
	}
	if !res.OK && (res.ErrorCode != "" || res.Error != "") {
		return mcpToolError(res.ErrorCode, res.Error, res.LockedByAgentID, res.LockedByAgentName, conflictHint(res.ErrorCode))
	}
	return mcpToolJSONSuccess(res)
}

func (s *SidebarBrowserMcpServer) toolRelease(ctx context.Context, scope SidebarMcpScope, rawArgs json.RawMessage) *mcpToolCallResult {
	var args struct {
		TabKey string `json:"tabKey"`
	}
	if err := decodeToolArgs(rawArgs, &args); err != nil {
		return mcpToolError("INVALID_ARGS", err.Error(), "", "", "")
	}
	tabKey := strings.TrimSpace(args.TabKey)
	if !isTabKeyInScope(tabKey, scope.ScopeID) {
		return mcpToolError(
			"CROSS_SCOPE_FORBIDDEN",
			fmt.Sprintf("tabKey %q is required and must belong to current scope %q", tabKey, scope.ScopeID),
			"",
			"",
			"Use chatbot_browser_list_tabs to find a tabKey in this group.",
		)
	}

	res, err := s.client.ReleaseTab(ctx, tabKey, scope.AgentID)
	if err != nil {
		return mcpToolErrorFromBridge(err)
	}
	return mcpToolJSONSuccess(res)
}

func isTabKeyInScope(tabKey, scopeID string) bool {
	trimmed := strings.TrimSpace(tabKey)
	prefix := scopeID + ":"
	return strings.HasPrefix(trimmed, prefix) && len(trimmed) > len(prefix)
}

func validateSidebarMcpWebURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("url is required")
	}
	if strings.ContainsAny(trimmed, "\r\n\x00") {
		return "", errors.New("url contains invalid control characters")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid url: %w", err)
	}
	if !strings.EqualFold(parsed.Scheme, "http") && !strings.EqualFold(parsed.Scheme, "https") {
		return "", fmt.Errorf("url must use http or https scheme, got %q", parsed.Scheme)
	}
	if strings.TrimSpace(parsed.Host) == "" {
		return "", errors.New("url must include a host")
	}
	return parsed.String(), nil
}

func decodeToolArgs(raw json.RawMessage, dst any) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	if err := json.Unmarshal(trimmed, dst); err != nil {
		return fmt.Errorf("invalid tool arguments: %w", err)
	}
	return nil
}

func mcpToolJSONSuccess(payload any) *mcpToolCallResult {
	data, err := json.Marshal(payload)
	if err != nil {
		return mcpToolError("ENCODE_ERROR", err.Error(), "", "", "")
	}
	return &mcpToolCallResult{
		Content: []mcpContentBlock{
			{Type: "text", Text: string(data)},
		},
	}
}

func mcpToolErrorFromBridge(err error) *mcpToolCallResult {
	var bridgeErr *SidebarBrowserError
	if errors.As(err, &bridgeErr) {
		msg := bridgeErr.Message
		if msg == "" {
			msg = bridgeErr.Error()
		}
		code := bridgeErr.ErrorCode
		if code == "" {
			code = fmt.Sprintf("HTTP_%d", bridgeErr.Status)
		}
		return mcpToolError(code, msg, bridgeErr.LockedByAgentID, bridgeErr.LockedByAgentName, conflictHint(code))
	}
	return mcpToolError("BRIDGE_ERROR", err.Error(), "", "", "")
}

func mcpToolErrorFromGateway(err error) *mcpToolCallResult {
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		code := strings.TrimSpace(apiErr.Reason)
		if code == "" {
			code = fmt.Sprintf("HTTP_%d", apiErr.Status)
		}
		msg := strings.TrimSpace(apiErr.Msg)
		if msg == "" {
			msg = apiErr.Error()
		}
		return mcpToolError(code, msg, "", "", "")
	}
	return mcpToolError("GATEWAY_ERROR", err.Error(), "", "", "")
}

func conflictHint(code string) string {
	switch code {
	case "TAB_LOCKED":
		return "This tab is controlled by another agent. Call chatbot_browser_open_tab to open a dedicated new tab and work in parallel without disturbing them."
	case "AGENT_BUSY":
		return "You already hold a lock on another tab. Call chatbot_browser_release on that tab before controlling another tab."
	default:
		return ""
	}
}

func mcpToolError(code, message, lockedByID, lockedByName, hint string) *mcpToolCallResult {
	payload := map[string]any{
		"ok":    false,
		"error": message,
	}
	if code != "" {
		payload["errorCode"] = code
	}
	if lockedByID != "" {
		payload["lockedByAgentId"] = lockedByID
	}
	if lockedByName != "" {
		payload["lockedByAgentName"] = lockedByName
	}
	if hint != "" {
		payload["hint"] = hint
	}
	data, _ := json.Marshal(payload)
	return &mcpToolCallResult{
		Content: []mcpContentBlock{
			{Type: "text", Text: string(data)},
		},
		IsError: true,
	}
}

func writeJSONStatus(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func generateSidebarMcpHex(numBytes int) string {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		panic(fmt.Sprintf("crypto/rand failed: %v", err))
	}
	return hex.EncodeToString(buf)
}

type mcpToolDefinition struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

func askOptionItemSchema() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"id": map[string]any{
				"type":        "string",
				"description": "Stable option identifier (auto-derived from index if omitted).",
			},
			"label": map[string]any{
				"type":        "string",
				"description": "Short, clear display label for the option.",
			},
			"description": map[string]any{
				"type":        "string",
				"description": "Optional brief explanation or tradeoff for this option.",
			},
			"recommended": map[string]any{
				"type":        "boolean",
				"description": "Set true on the recommended option when you have a clear recommendation.",
			},
		},
		"required": []string{"label"},
	}
}

func askQuestionSchemaProperties(includeID bool) map[string]any {
	props := map[string]any{
		"question": map[string]any{
			"type":        "string",
			"description": "The question shown above the selectable options.",
		},
		"options": map[string]any{
			"type":        "array",
			"items":       askOptionItemSchema(),
			"minItems":    2,
			"description": "At least 2 selectable options.",
		},
		"selectionMode": map[string]any{
			"type":        "string",
			"enum":        []string{"single", "multi"},
			"description": "Selection mode: \"single\" (default) or \"multi\".",
		},
		"allowCustom": map[string]any{
			"type":        "boolean",
			"description": "Whether the user may enter a custom \"Other\" response. Defaults to true.",
		},
		"minSelections": map[string]any{
			"type":        "integer",
			"minimum":     0,
			"description": "Optional minimum number of selections when selectionMode is \"multi\".",
		},
		"maxSelections": map[string]any{
			"type":        "integer",
			"minimum":     1,
			"description": "Optional maximum number of selections when selectionMode is \"multi\".",
		},
	}
	if includeID {
		props["id"] = map[string]any{
			"type":        "string",
			"description": "Optional stable identifier for this question.",
		}
	}
	return props
}

func askOptionsToolDefinition() mcpToolDefinition {
	topProps := askQuestionSchemaProperties(false)
	topProps["questions"] = map[string]any{
		"type":     "array",
		"minItems": 1,
		"items": map[string]any{
			"type":       "object",
			"properties": askQuestionSchemaProperties(true),
			"required":   []string{"question", "options"},
		},
		"description": "Multi-question form. Provide either this non-empty questions array OR top-level question + options.",
	}
	return mcpToolDefinition{
		Name:        "chatbot_ask_options",
		Description: "Render an interactive single-select, multi-select, custom-other, or multi-question option card in ChatBot chat so the user can click to answer. Returns immediately; end your turn briefly after calling it and wait for the user's reply.",
		InputSchema: map[string]any{
			"type":       "object",
			"properties": topProps,
		},
	}
}

func scheduleToolDefinitions() []mcpToolDefinition {
	return []mcpToolDefinition{
		{
			Name:        "chatbot_schedule_list",
			Description: "List all scheduled jobs configured in the current chat group.",
			InputSchema: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			Name:        "chatbot_schedule_create",
			Description: "Create a recurring or one-time scheduled job in the current chat group bound to this agent.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"name": map[string]any{
						"type":        "string",
						"description": "Short descriptive name for the scheduled job.",
					},
					"prompt": map[string]any{
						"type":        "string",
						"description": "Prompt or instruction the agent will execute whenever the schedule triggers.",
					},
					"scheduleType": map[string]any{
						"type":        "string",
						"enum":        []string{"cron", "interval", "once"},
						"description": "Schedule cadence type: \"cron\", \"interval\", or \"once\".",
					},
					"cronExpr": map[string]any{
						"type":        "string",
						"description": "5-field cron expression (required when scheduleType is \"cron\", e.g. \"0 9 * * 1-5\").",
					},
					"intervalMinutes": map[string]any{
						"type":        "integer",
						"minimum":     1,
						"description": "Repeat interval in minutes (required when scheduleType is \"interval\").",
					},
					"runAt": map[string]any{
						"type":        "string",
						"description": "One-time execution timestamp in RFC3339 format (required when scheduleType is \"once\").",
					},
					"timezone": map[string]any{
						"type":        "string",
						"description": "IANA timezone name (defaults to \"Asia/Shanghai\").",
					},
					"enabled": map[string]any{
						"type":        "boolean",
						"description": "Whether the scheduled job starts enabled (defaults to true).",
					},
				},
				"required": []string{"name", "prompt", "scheduleType"},
			},
		},
		{
			Name:        "chatbot_schedule_update",
			Description: "Update an existing scheduled job in the current chat group (edit name, prompt, cadence, timezone, or pause/resume via enabled).",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"jobId": map[string]any{
						"type":        "string",
						"description": "ID of the scheduled job to update.",
					},
					"name": map[string]any{
						"type":        "string",
						"description": "Updated name for the scheduled job.",
					},
					"prompt": map[string]any{
						"type":        "string",
						"description": "Updated prompt or instruction to run on each trigger.",
					},
					"scheduleType": map[string]any{
						"type":        "string",
						"enum":        []string{"cron", "interval", "once"},
						"description": "Updated cadence type: \"cron\", \"interval\", or \"once\".",
					},
					"cronExpr": map[string]any{
						"type":        "string",
						"description": "Updated 5-field cron expression.",
					},
					"intervalMinutes": map[string]any{
						"type":        "integer",
						"minimum":     1,
						"description": "Updated repeat interval in minutes.",
					},
					"runAt": map[string]any{
						"type":        "string",
						"description": "Updated one-time RFC3339 execution timestamp.",
					},
					"timezone": map[string]any{
						"type":        "string",
						"description": "Updated IANA timezone name.",
					},
					"enabled": map[string]any{
						"type":        "boolean",
						"description": "Set false to pause or true to resume the scheduled job.",
					},
				},
				"required": []string{"jobId"},
			},
		},
		{
			Name:        "chatbot_schedule_delete",
			Description: "Delete a scheduled job from the current chat group.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"jobId": map[string]any{
						"type":        "string",
						"description": "ID of the scheduled job to delete.",
					},
				},
				"required": []string{"jobId"},
			},
		},
	}
}

func sidebarMcpToolDefinitions(includeBrowser, includeSchedules bool) []mcpToolDefinition {
	var tools []mcpToolDefinition
	if includeBrowser {
		tools = append(tools,
			mcpToolDefinition{
				Name:        "chatbot_browser_open_tab",
				Description: "Open a new web page in ChatBot's right-hand sidebar browser within the current conversation group. Defaults to foreground (background=false) so the user immediately sees the page.",
				InputSchema: map[string]any{
					"type": "object",
					"properties": map[string]any{
						"url": map[string]any{
							"type":        "string",
							"description": "HTTP or HTTPS URL to open in the sidebar browser.",
						},
						"background": map[string]any{
							"type":        "boolean",
							"description": "When true, open the tab in the background without stealing focus from the currently visible tab. Defaults to false.",
						},
					},
					"required": []string{"url"},
				},
			},
			mcpToolDefinition{
				Name:        "chatbot_browser_list_tabs",
				Description: "List open tabs in ChatBot's sidebar browser scoped to the current conversation group, including active tab and agent lock ownership.",
				InputSchema: map[string]any{
					"type":       "object",
					"properties": map[string]any{},
				},
			},
			mcpToolDefinition{
				Name:        "chatbot_browser_action",
				Description: "Perform a browser automation step (navigate, snapshot, click, type, scroll, press, back, forward, reload) on a sidebar browser tab in the current conversation group. If tabKey is omitted, targets the active tab in this group.",
				InputSchema: map[string]any{
					"type": "object",
					"properties": map[string]any{
						"tabKey": map[string]any{
							"type":        "string",
							"description": "Optional scoped tabKey from chatbot_browser_open_tab or chatbot_browser_list_tabs. Defaults to the active tab in this conversation group.",
						},
						"kind": map[string]any{
							"type":        "string",
							"enum":        []string{"navigate", "snapshot", "click", "type", "scroll", "press", "back", "forward", "reload"},
							"description": "Browser action kind to execute.",
						},
						"url": map[string]any{
							"type":        "string",
							"description": "Target HTTP/HTTPS URL (required when kind is navigate).",
						},
						"selector": map[string]any{
							"type":        "string",
							"description": "CSS selector for click or type actions.",
						},
						"x": map[string]any{
							"type":        "number",
							"description": "Viewport X coordinate for pointer actions.",
						},
						"y": map[string]any{
							"type":        "number",
							"description": "Viewport Y coordinate for pointer actions.",
						},
						"text": map[string]any{
							"type":        "string",
							"description": "Text to type when kind is type.",
						},
						"key": map[string]any{
							"type":        "string",
							"description": "Key name when kind is press (e.g. Enter, Tab, Escape).",
						},
						"modifiers": map[string]any{
							"type":        "integer",
							"description": "Optional keyboard modifier bitmask.",
						},
						"deltaX": map[string]any{
							"type":        "number",
							"description": "Horizontal scroll delta in pixels when kind is scroll.",
						},
						"deltaY": map[string]any{
							"type":        "number",
							"description": "Vertical scroll delta in pixels when kind is scroll.",
						},
						"clearFirst": map[string]any{
							"type":        "boolean",
							"description": "When true, clear existing field contents before typing.",
						},
						"includeScreenshot": map[string]any{
							"type":        "boolean",
							"description": "When true, return a PNG screenshot image block alongside the DOM/text snapshot.",
						},
					},
					"required": []string{"kind"},
				},
			},
			mcpToolDefinition{
				Name:        "chatbot_browser_webmcp_list",
				Description: "List WebMCP tools exposed natively by the web page loaded in a sidebar browser tab within the current conversation group.",
				InputSchema: map[string]any{
					"type": "object",
					"properties": map[string]any{
						"tabKey": map[string]any{
							"type":        "string",
							"description": "Scoped tabKey of the sidebar browser tab.",
						},
					},
					"required": []string{"tabKey"},
				},
			},
			mcpToolDefinition{
				Name:        "chatbot_browser_webmcp_call",
				Description: "Invoke a page-provided WebMCP tool on a sidebar browser tab within the current conversation group.",
				InputSchema: map[string]any{
					"type": "object",
					"properties": map[string]any{
						"tabKey": map[string]any{
							"type":        "string",
							"description": "Scoped tabKey of the sidebar browser tab.",
						},
						"name": map[string]any{
							"type":        "string",
							"description": "WebMCP tool name returned by chatbot_browser_webmcp_list.",
						},
						"argsJson": map[string]any{
							"type":        "string",
							"description": "JSON-encoded arguments object for the WebMCP tool. Defaults to \"{}\".",
						},
						"timeoutMs": map[string]any{
							"type":        "integer",
							"description": "Optional execution timeout in milliseconds.",
						},
					},
					"required": []string{"tabKey", "name"},
				},
			},
			mcpToolDefinition{
				Name:        "chatbot_browser_release",
				Description: "Release this agent's exclusive control lock on a sidebar browser tab when automation is complete.",
				InputSchema: map[string]any{
					"type": "object",
					"properties": map[string]any{
						"tabKey": map[string]any{
							"type":        "string",
							"description": "Scoped tabKey of the sidebar browser tab to release.",
						},
					},
					"required": []string{"tabKey"},
				},
			},
		)
	}
	tools = append(tools, askOptionsToolDefinition())
	if includeSchedules {
		tools = append(tools, scheduleToolDefinitions()...)
	}
	return tools
}
