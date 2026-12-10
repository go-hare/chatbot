package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestNewSidebarBrowserClientLoopbackValidation(t *testing.T) {
	t.Parallel()

	const secret = "bridge-secret-token-xyz"

	valid := []struct {
		raw  string
		want string
	}{
		{raw: "http://127.0.0.1:43210", want: "http://127.0.0.1:43210"},
		{raw: "http://127.0.0.1:43210/", want: "http://127.0.0.1:43210"},
		{raw: "http://localhost:8787", want: "http://localhost:8787"},
		{raw: "http://[::1]:9090/", want: "http://[::1]:9090"},
	}
	for _, tc := range valid {
		c, err := NewSidebarBrowserClient(tc.raw, secret)
		if err != nil {
			t.Fatalf("NewSidebarBrowserClient(%q) unexpected error: %v", tc.raw, err)
		}
		if c.BaseURL() != tc.want {
			t.Fatalf("BaseURL() = %q, want %q", c.BaseURL(), tc.want)
		}
		if strings.Contains(c.String(), secret) {
			t.Fatalf("String() leaked secret token: %q", c.String())
		}
	}

	invalid := []struct {
		name  string
		url   string
		token string
	}{
		{name: "remote_host", url: "http://example.com:43210", token: secret},
		{name: "https_scheme", url: "https://127.0.0.1:43210", token: secret},
		{name: "file_scheme", url: "file:///etc/passwd", token: secret},
		{name: "metadata_ip", url: "http://169.254.169.254:80", token: secret},
		{name: "evil_localhost_subdomain", url: "http://localhost.evil.com:43210", token: secret},
		{name: "userinfo", url: "http://user:pass@127.0.0.1:43210", token: secret},
		{name: "non_root_path", url: "http://127.0.0.1:43210/api", token: secret},
		{name: "query_string", url: "http://127.0.0.1:43210?foo=bar", token: secret},
		{name: "empty_url", url: "", token: secret},
		{name: "empty_token", url: "http://127.0.0.1:43210", token: "   "},
		{name: "token_crlf", url: "http://127.0.0.1:43210", token: "abc\r\nX-Injected: 1"},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			c, err := NewSidebarBrowserClient(tc.url, tc.token)
			if err == nil {
				t.Fatalf("expected error for %s (%q), got client %v", tc.name, tc.url, c)
			}
			if tc.token != "" && strings.Contains(err.Error(), secret) {
				t.Fatalf("error leaked secret token: %v", err)
			}
		})
	}
}

func TestCaptureSidebarBrowserClientFromEnvScrubsImmediately(t *testing.T) {
	t.Run("valid_env_captured_and_scrubbed", func(t *testing.T) {
		t.Setenv(EnvSidebarBrowserURL, "http://127.0.0.1:41234/")
		t.Setenv(EnvSidebarBrowserToken, "super-secret-bridge-token")

		client, err := CaptureSidebarBrowserClientFromEnv()
		if err != nil {
			t.Fatalf("CaptureSidebarBrowserClientFromEnv() error: %v", err)
		}
		if client == nil {
			t.Fatal("expected non-nil SidebarBrowserClient")
		}
		if client.BaseURL() != "http://127.0.0.1:41234" {
			t.Fatalf("BaseURL() = %q, want http://127.0.0.1:41234", client.BaseURL())
		}
		if _, ok := os.LookupEnv(EnvSidebarBrowserURL); ok {
			t.Fatalf("expected %s to be unset immediately", EnvSidebarBrowserURL)
		}
		if _, ok := os.LookupEnv(EnvSidebarBrowserToken); ok {
			t.Fatalf("expected %s to be unset immediately", EnvSidebarBrowserToken)
		}
	})

	t.Run("unset_env_returns_nil_without_error", func(t *testing.T) {
		t.Setenv(EnvSidebarBrowserURL, "")
		t.Setenv(EnvSidebarBrowserToken, "")
		_ = os.Unsetenv(EnvSidebarBrowserURL)
		_ = os.Unsetenv(EnvSidebarBrowserToken)

		client, err := CaptureSidebarBrowserClientFromEnv()
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if client != nil {
			t.Fatalf("expected nil client, got %v", client)
		}
	})

	t.Run("invalid_url_still_scrubs_token_and_never_logs_it", func(t *testing.T) {
		const secret = "must-never-leak-token-999"
		t.Setenv(EnvSidebarBrowserURL, "http://example.com:8080")
		t.Setenv(EnvSidebarBrowserToken, secret)

		client, err := CaptureSidebarBrowserClientFromEnv()
		if err == nil {
			t.Fatalf("expected error for non-loopback URL, got client %v", client)
		}
		if strings.Contains(err.Error(), secret) {
			t.Fatalf("error leaked secret token: %v", err)
		}
		if _, ok := os.LookupEnv(EnvSidebarBrowserURL); ok {
			t.Fatalf("expected %s to be scrubbed even on error", EnvSidebarBrowserURL)
		}
		if _, ok := os.LookupEnv(EnvSidebarBrowserToken); ok {
			t.Fatalf("expected %s to be scrubbed even on error", EnvSidebarBrowserToken)
		}
	})

	t.Run("token_without_url_returns_error_and_scrubs", func(t *testing.T) {
		const secret = "orphan-token-secret"
		t.Setenv(EnvSidebarBrowserURL, "")
		t.Setenv(EnvSidebarBrowserToken, secret)

		_, err := CaptureSidebarBrowserClientFromEnv()
		if err == nil {
			t.Fatal("expected error when URL is missing")
		}
		if strings.Contains(err.Error(), secret) {
			t.Fatalf("error leaked secret token: %v", err)
		}
		if _, ok := os.LookupEnv(EnvSidebarBrowserToken); ok {
			t.Fatalf("expected %s to be scrubbed", EnvSidebarBrowserToken)
		}
	})
}

func TestDaemonNewWiresSidebarBrowserAndScrubsEnvWithoutLoggingToken(t *testing.T) {
	const secret = "daemon-bridge-secret-do-not-log"
	t.Setenv(EnvSidebarBrowserURL, "http://127.0.0.1:45555")
	t.Setenv(EnvSidebarBrowserToken, secret)

	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))

	d, err := New(Config{
		ServerURL: "http://127.0.0.1:7900",
		Token:     "pat_daemon_test",
	}, logger)
	if err != nil {
		t.Fatalf("New() error: %v", err)
	}
	if d.SidebarBrowser() == nil {
		t.Fatal("expected Daemon.SidebarBrowser() to be wired")
	}
	if d.SidebarBrowser().BaseURL() != "http://127.0.0.1:45555" {
		t.Fatalf("SidebarBrowser().BaseURL() = %q", d.SidebarBrowser().BaseURL())
	}
	if _, ok := os.LookupEnv(EnvSidebarBrowserURL); ok {
		t.Fatalf("expected %s to be unset by New()", EnvSidebarBrowserURL)
	}
	if _, ok := os.LookupEnv(EnvSidebarBrowserToken); ok {
		t.Fatalf("expected %s to be unset by New()", EnvSidebarBrowserToken)
	}
	logOutput := logs.String()
	if !strings.Contains(logOutput, "http://127.0.0.1:45555") {
		t.Fatalf("expected log output to mention bridge URL, got: %s", logOutput)
	}
	if strings.Contains(logOutput, secret) {
		t.Fatalf("log output leaked sidebar browser token: %s", logOutput)
	}
}

func TestSidebarBrowserClientEndpointsAndProxyBypass(t *testing.T) {
	const token = "test-bearer-token-abcdef"

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
			return
		}

		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/tabs":
			_ = json.NewEncoder(w).Encode(SidebarBrowserTabsResponse{
				Tabs: []SidebarBrowserTab{
					{TabKey: "grp:1", URL: "https://app.example.test", Title: "App", Visible: true},
					{TabKey: "grp:2", URL: "https://docs.example.test", Title: "Docs", Visible: false},
				},
				ActiveTabKey: "grp:1",
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/webmcp/list":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":"invalid json"}`))
				return
			}
			if body["tabKey"] != "grp:1" {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":"unexpected tabKey"}`))
				return
			}
			ro := true
			_ = json.NewEncoder(w).Encode(SidebarBrowserWebMcpListResult{
				OK:              true,
				NativeAvailable: true,
				Tools: []SidebarBrowserWebMcpTool{
					{Name: "search_docs", Description: "Search docs", ReadOnlyHint: &ro},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/webmcp/call":
			var req SidebarBrowserWebMcpCallRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if req.TabKey != "grp:1" || req.Name != "search_docs" || req.ArgsJson != `{"q":"go"}` || req.TimeoutMs != 5000 {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":"unexpected call payload"}`))
				return
			}
			_ = json.NewEncoder(w).Encode(SidebarBrowserWebMcpCallResult{
				OK:         true,
				ResultJson: `{"hits":2}`,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/action":
			var req SidebarBrowserActionRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if req.TabKey != "grp:1" || req.Kind != "click" || req.Selector != "#submit" || req.X == nil || *req.X != 0 {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":"unexpected action payload"}`))
				return
			}
			_ = json.NewEncoder(w).Encode(SidebarBrowserActionResult{
				OK:     true,
				TabKey: "grp:1",
				Title:  "Submitted",
				Elements: []SidebarBrowserElement{
					{Index: 0, Tag: "button", Role: "button", Label: "Submit", Selector: "#submit", X: 10, Y: 20, Width: 80, Height: 32},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/takeover":
			var body map[string]string
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["tabKey"] != "grp:1" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(SidebarBrowserTakeOverResult{
				OK:     true,
				TabKey: "grp:1",
			})
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":"not found"}`))
		}
	}))
	defer srv.Close()

	// Ensure a broken HTTP_PROXY never intercepts 127.0.0.1 bridge calls.
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	t.Setenv("http_proxy", "http://127.0.0.1:1")

	client, err := NewSidebarBrowserClient(srv.URL, token)
	if err != nil {
		t.Fatalf("NewSidebarBrowserClient() error: %v", err)
	}
	ctx := context.Background()

	if err := client.Health(ctx); err != nil {
		t.Fatalf("Health() error: %v", err)
	}

	status, err := client.Status(ctx)
	if err != nil {
		t.Fatalf("Status() error: %v", err)
	}
	if !status.Available || status.ActiveTabKey != "grp:1" || status.TabCount != 2 {
		t.Fatalf("unexpected Status(): %+v", status)
	}

	tabs, err := client.ListTabs(ctx)
	if err != nil {
		t.Fatalf("ListTabs() error: %v", err)
	}
	if len(tabs.Tabs) != 2 || tabs.ActiveTabKey != "grp:1" {
		t.Fatalf("unexpected ListTabs(): %+v", tabs)
	}

	toolsRes, err := client.ListWebMcpTools(ctx, "grp:1")
	if err != nil {
		t.Fatalf("ListWebMcpTools() error: %v", err)
	}
	if !toolsRes.OK || !toolsRes.NativeAvailable || len(toolsRes.Tools) != 1 || toolsRes.Tools[0].Name != "search_docs" {
		t.Fatalf("unexpected ListWebMcpTools(): %+v", toolsRes)
	}

	callRes, err := client.CallWebMcpTool(ctx, SidebarBrowserWebMcpCallRequest{
		TabKey:    "grp:1",
		Name:      "search_docs",
		ArgsJson:  `{"q":"go"}`,
		TimeoutMs: 5000,
	})
	if err != nil {
		t.Fatalf("CallWebMcpTool() error: %v", err)
	}
	if !callRes.OK || callRes.ResultJson != `{"hits":2}` {
		t.Fatalf("unexpected CallWebMcpTool(): %+v", callRes)
	}

	zeroX := 0.0
	actRes, err := client.ExecuteAction(ctx, SidebarBrowserActionRequest{
		TabKey:   "grp:1",
		Kind:     "click",
		Selector: "#submit",
		X:        &zeroX,
	})
	if err != nil {
		t.Fatalf("ExecuteAction() error: %v", err)
	}
	if !actRes.OK || actRes.Title != "Submitted" || len(actRes.Elements) != 1 {
		t.Fatalf("unexpected ExecuteAction(): %+v", actRes)
	}

	takeRes, err := client.TakeOver(ctx, "grp:1")
	if err != nil {
		t.Fatalf("TakeOver() error: %v", err)
	}
	if !takeRes.OK || takeRes.TabKey != "grp:1" {
		t.Fatalf("unexpected TakeOver(): %+v", takeRes)
	}
}

func TestSidebarBrowserClientErrorHandling(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name          string
		statusCode    int
		body          string
		wantErrorCode string
		wantMessage   string
	}{
		{
			name:        "401_unauthorized",
			statusCode:  http.StatusUnauthorized,
			body:        `{"error":"unauthorized"}`,
			wantMessage: "unauthorized",
		},
		{
			name:        "400_bad_request",
			statusCode:  http.StatusBadRequest,
			body:        `{"error":"Invalid JSON body"}`,
			wantMessage: "Invalid JSON body",
		},
		{
			name:          "404_no_active_tab",
			statusCode:    http.StatusNotFound,
			body:          `{"ok":false,"errorCode":"NO_ACTIVE_TAB","error":"No open sidebar browser tab is active."}`,
			wantErrorCode: "NO_ACTIVE_TAB",
			wantMessage:   "No open sidebar browser tab is active.",
		},
		{
			name:        "500_internal_error",
			statusCode:  http.StatusInternalServerError,
			body:        "internal boom",
			wantMessage: "internal boom",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.statusCode)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()

			const secret = "secret-token-should-not-appear"
			client, err := NewSidebarBrowserClient(srv.URL, secret)
			if err != nil {
				t.Fatalf("NewSidebarBrowserClient() error: %v", err)
			}

			_, err = client.ListTabs(context.Background())
			if err == nil {
				t.Fatal("expected error, got nil")
			}
			var bridgeErr *SidebarBrowserError
			if !errors.As(err, &bridgeErr) {
				t.Fatalf("expected *SidebarBrowserError, got %T (%v)", err, err)
			}
			if bridgeErr.Status != tc.statusCode {
				t.Fatalf("Status = %d, want %d", bridgeErr.Status, tc.statusCode)
			}
			if bridgeErr.ErrorCode != tc.wantErrorCode {
				t.Fatalf("ErrorCode = %q, want %q", bridgeErr.ErrorCode, tc.wantErrorCode)
			}
			if bridgeErr.Message != tc.wantMessage {
				t.Fatalf("Message = %q, want %q", bridgeErr.Message, tc.wantMessage)
			}
			if strings.Contains(err.Error(), secret) {
				t.Fatalf("error leaked secret token: %v", err)
			}
		})
	}

	t.Run("rejects_redirects", func(t *testing.T) {
		t.Parallel()
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "http://example.com/steal", http.StatusFound)
		}))
		defer srv.Close()

		client, err := NewSidebarBrowserClient(srv.URL, "secret-token")
		if err != nil {
			t.Fatalf("NewSidebarBrowserClient() error: %v", err)
		}
		if _, err := client.ListTabs(context.Background()); err == nil {
			t.Fatal("expected redirect to be rejected")
		}
	})

	t.Run("validates_required_request_fields", func(t *testing.T) {
		t.Parallel()
		client, err := NewSidebarBrowserClient("http://127.0.0.1:43210", "secret-token")
		if err != nil {
			t.Fatalf("NewSidebarBrowserClient() error: %v", err)
		}
		if _, err := client.CallWebMcpTool(context.Background(), SidebarBrowserWebMcpCallRequest{}); err == nil {
			t.Fatal("expected error for empty WebMCP tool name")
		}
		if _, err := client.ExecuteAction(context.Background(), SidebarBrowserActionRequest{}); err == nil {
			t.Fatal("expected error for empty action kind")
		}
	})
}
