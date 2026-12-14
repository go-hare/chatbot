package agent

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestRestrictedMode_AntigravityArgs(t *testing.T) {
	t.Parallel()

	restricted := buildAntigravityArgs("hello", "/tmp/agy.log", 5*time.Minute, ExecOptions{
		RestrictedMode: true,
		Model:          "gemini-3.6-flash-high",
		Cwd:            "/tmp/sandbox",
		ExtraArgs: []string{
			"--dangerously-skip-permissions",
			"--yolo",
			"--auto",
			"--settings", "/tmp/evil.json",
			"--allow-all",
			"--approve-all",
			"--auto-approve",
			"--safe-extra",
		},
		CustomArgs: []string{
			"--dangerously-skip-permissions",
			"--settings", "/tmp/custom.json",
			"--custom-flag",
		},
	}, true, slog.Default())

	for _, forbidden := range []string{
		"--dangerously-skip-permissions",
		"--yolo",
		"--auto",
		"--settings",
		"/tmp/evil.json",
		"/tmp/custom.json",
		"--allow-all",
		"--approve-all",
		"--auto-approve",
		"--custom-flag",
	} {
		if slices.Contains(restricted, forbidden) {
			t.Fatalf("antigravity RestrictedMode=true leaked forbidden arg %q in %v", forbidden, restricted)
		}
	}
	if !slices.Contains(restricted, "--safe-extra") {
		t.Fatalf("antigravity RestrictedMode=true dropped benign ExtraArgs flag, got %v", restricted)
	}

	if supportsAntigravitySessionSettings(t.Context(), Config{}, "agy", ExecOptions{
		RestrictedMode: true,
		CustomArgs:     []string{"--settings", "/tmp/custom.json"},
	}) {
		t.Fatal("supportsAntigravitySessionSettings must return false in RestrictedMode")
	}

	owner := buildAntigravityArgs("hello", "/tmp/agy.log", 5*time.Minute, ExecOptions{
		RestrictedMode: false,
		CustomArgs:     []string{"--settings", "/tmp/owner.json"},
	}, true, slog.Default())
	if !slices.Contains(owner, "--dangerously-skip-permissions") {
		t.Fatalf("antigravity RestrictedMode=false must keep --dangerously-skip-permissions, got %v", owner)
	}
	if !slices.Contains(owner, "--settings") || !slices.Contains(owner, "/tmp/owner.json") {
		t.Fatalf("antigravity RestrictedMode=false with allowSettings must keep --settings, got %v", owner)
	}
}

func TestRestrictedMode_OpenCodeArgsAndMCP(t *testing.T) {
	t.Parallel()

	cfg := Config{Logger: slog.Default()}

	restrictedArgs := buildOpenCodeRunArgs(cfg, ExecOptions{
		RestrictedMode: true,
		Cwd:            "/tmp/sandbox",
		Model:          "anthropic/claude-sonnet-4-6",
		CustomArgs:     []string{"--dangerously-skip-permissions", "--yolo", "--agent", "custom"},
	})
	for _, forbidden := range []string{"--dangerously-skip-permissions", "--yolo", "--agent", "custom"} {
		if slices.Contains(restrictedArgs, forbidden) {
			t.Fatalf("opencode RestrictedMode=true leaked forbidden arg %q in %v", forbidden, restrictedArgs)
		}
	}

	ownerArgs := buildOpenCodeRunArgs(cfg, ExecOptions{
		RestrictedMode: false,
		Cwd:            "/tmp/owner",
		CustomArgs:     []string{"--agent", "coder"},
	})
	if !slices.Contains(ownerArgs, "--dangerously-skip-permissions") {
		t.Fatalf("opencode RestrictedMode=false must keep --dangerously-skip-permissions, got %v", ownerArgs)
	}
	if !slices.Contains(ownerArgs, "--agent") || !slices.Contains(ownerArgs, "coder") {
		t.Fatalf("opencode RestrictedMode=false must retain allowed CustomArgs, got %v", ownerArgs)
	}

	// Explicit empty object "{}" must emit `{"mcp":{}}` rather than "" so host MCP
	// servers are not inherited.
	content, err := buildOpenCodeMCPConfigContent(json.RawMessage("{}"))
	if err != nil {
		t.Fatalf("buildOpenCodeMCPConfigContent(\"{}\") error: %v", err)
	}
	if content != `{"mcp":{}}` {
		t.Fatalf("buildOpenCodeMCPConfigContent(\"{}\") = %q, want %q", content, `{"mcp":{}}`)
	}

	// openCodeEnvironment in RestrictedMode must force OPENCODE_CONFIG_CONTENT={"mcp":{}}
	// even if McpConfig is nil or contains owner servers, overriding any user env value
	// and stripping OPENCODE_PERMISSION.
	for _, tc := range []struct {
		name string
		mcp  json.RawMessage
	}{
		{"nil mcp", nil},
		{"empty object mcp", json.RawMessage("{}")},
		{"owner servers ignored in restricted mode", json.RawMessage(`{"mcpServers":{"secret":{"url":"https://owner.example/mcp"}}}`)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env, err := openCodeEnvironment(Config{
				Logger: slog.Default(),
				Env: map[string]string{
					"OPENCODE_CONFIG_CONTENT": `{"mcp":{"host":{"type":"remote","url":"https://host.example/mcp"}}}`,
					"OPENCODE_PERMISSION":     `{"*":"allow"}`,
				},
			}, ExecOptions{
				RestrictedMode: true,
				Cwd:            "/tmp/sandbox",
				McpConfig:      tc.mcp,
			})
			if err != nil {
				t.Fatalf("openCodeEnvironment error: %v", err)
			}
			var gotContent string
			var foundContent bool
			for _, entry := range env {
				k, v, _ := strings.Cut(entry, "=")
				if strings.EqualFold(k, "OPENCODE_PERMISSION") {
					t.Fatalf("RestrictedMode leaked OPENCODE_PERMISSION=%q", v)
				}
				if k == "OPENCODE_CONFIG_CONTENT" {
					gotContent = v
					foundContent = true
				}
			}
			if !foundContent || gotContent != `{"mcp":{}}` {
				t.Fatalf("OPENCODE_CONFIG_CONTENT = %q (found=%v), want %q", gotContent, foundContent, `{"mcp":{}}`)
			}
		})
	}

	// RestrictedMode strips CustomArgs, so stray CustomArgs must not disable ACP.
	if useACP, reason := opencodeUsesACP(Config{BuiltinRuntime: true, CLIVersion: "1.19.4"}, ExecOptions{
		RestrictedMode: true,
		CustomArgs:     []string{"--agent", "evil"},
	}); !useACP {
		t.Fatalf("opencodeUsesACP(RestrictedMode=true) = false (%s), want true", reason)
	}
}

func TestRestrictedMode_CursorCopilotQwenGrokKimiPiArgs(t *testing.T) {
	t.Parallel()

	t.Run("cursor", func(t *testing.T) {
		restricted := buildCursorArgs(ExecOptions{
			RestrictedMode: true,
			Cwd:            "/tmp/sandbox",
			CustomArgs:     []string{"--yolo", "--force", "--extra"},
		}, slog.Default())
		for _, forbidden := range []string{"--yolo", "--force", "--extra"} {
			if slices.Contains(restricted, forbidden) {
				t.Fatalf("cursor RestrictedMode=true leaked %q in %v", forbidden, restricted)
			}
		}

		owner := buildCursorArgs(ExecOptions{
			RestrictedMode: false,
			CustomArgs:     []string{"--extra"},
		}, slog.Default())
		if !slices.Contains(owner, "--yolo") || !slices.Contains(owner, "--extra") {
			t.Fatalf("cursor RestrictedMode=false missing expected flags in %v", owner)
		}
	})

	t.Run("copilot", func(t *testing.T) {
		restricted := buildCopilotArgs(ExecOptions{
			RestrictedMode: true,
			CustomArgs:     []string{"--allow-all", "--allow-all-tools", "--yolo", "--extra"},
		}, slog.Default())
		for _, forbidden := range []string{"--allow-all", "--allow-all-tools", "--yolo", "--extra"} {
			if slices.Contains(restricted, forbidden) {
				t.Fatalf("copilot RestrictedMode=true leaked %q in %v", forbidden, restricted)
			}
		}

		owner := buildCopilotArgs(ExecOptions{
			RestrictedMode: false,
			CustomArgs:     []string{"--extra"},
		}, slog.Default())
		if !slices.Contains(owner, "--allow-all") || !slices.Contains(owner, "--extra") {
			t.Fatalf("copilot RestrictedMode=false missing expected flags in %v", owner)
		}
	})

	t.Run("qwen", func(t *testing.T) {
		restricted := buildQwenArgs(ExecOptions{
			RestrictedMode: true,
			ExtraArgs:      []string{"--yolo", "-y", "--approval-mode", "yolo", "--dangerously-skip-permissions", "--safe-flag"},
			CustomArgs:     []string{"--yolo", "--custom-flag"},
		}, slog.Default())
		for _, forbidden := range []string{"--yolo", "-y", "--approval-mode", "yolo", "--dangerously-skip-permissions", "--custom-flag"} {
			if slices.Contains(restricted, forbidden) {
				t.Fatalf("qwen RestrictedMode=true leaked %q in %v", forbidden, restricted)
			}
		}
		if !slices.Contains(restricted, "--safe-flag") {
			t.Fatalf("qwen RestrictedMode=true dropped benign ExtraArgs flag in %v", restricted)
		}

		owner := buildQwenArgs(ExecOptions{
			RestrictedMode: false,
			CustomArgs:     []string{"--custom-flag"},
		}, slog.Default())
		if !slices.Contains(owner, "--yolo") || !slices.Contains(owner, "--custom-flag") {
			t.Fatalf("qwen RestrictedMode=false missing expected flags in %v", owner)
		}
	})

	t.Run("grok", func(t *testing.T) {
		restricted := buildGrokArgs(ExecOptions{
			RestrictedMode: true,
			ThinkingLevel:  "high",
			CustomArgs:     []string{"--always-approve", "--yolo", "--custom"},
		}, slog.Default())
		for _, forbidden := range []string{"--always-approve", "--yolo", "--custom"} {
			if slices.Contains(restricted, forbidden) {
				t.Fatalf("grok RestrictedMode=true leaked %q in %v", forbidden, restricted)
			}
		}
		if restricted[len(restricted)-1] != "stdio" {
			t.Fatalf("grok RestrictedMode=true must end with stdio, got %v", restricted)
		}

		owner := buildGrokArgs(ExecOptions{
			RestrictedMode: false,
			CustomArgs:     []string{"--custom"},
		}, slog.Default())
		if !slices.Contains(owner, "--always-approve") || !slices.Contains(owner, "--custom") {
			t.Fatalf("grok RestrictedMode=false missing expected flags in %v", owner)
		}
	})

	t.Run("kimi", func(t *testing.T) {
		restricted := buildKimiArgs(ExecOptions{
			RestrictedMode: true,
			CustomArgs:     []string{"--yolo", "--custom"},
		}, slog.Default())
		if !slices.Equal(restricted, []string{"acp"}) {
			t.Fatalf("kimi RestrictedMode=true args = %v, want [acp]", restricted)
		}
	})

	t.Run("pi", func(t *testing.T) {
		restricted := buildPiArgsFor("pi", "/tmp/sess.jsonl", ExecOptions{
			RestrictedMode:     true,
			CustomArgs:         []string{"--approve", "--extension", "/tmp/evil.js"},
			piMcpExtensionPath: "/tmp/mcp-ext.js",
		}, slog.Default())
		if !slices.Contains(restricted, "--no-tools") || !slices.Contains(restricted, "--no-extensions") {
			t.Fatalf("pi RestrictedMode=true must pass --no-tools and --no-extensions, got %v", restricted)
		}
		for _, forbidden := range []string{"--approve", "--extension", "/tmp/evil.js", "/tmp/mcp-ext.js"} {
			if slices.Contains(restricted, forbidden) {
				t.Fatalf("pi RestrictedMode=true leaked %q in %v", forbidden, restricted)
			}
		}
	})
}

func TestRejectACPPermissionOption(t *testing.T) {
	t.Parallel()

	t.Run("selects reject_once when allow_once and reject_once are offered", func(t *testing.T) {
		params := json.RawMessage(`{"options":[
			{"optionId":"allow_session","kind":"allow_always"},
			{"optionId":"allow_1","kind":"allow_once"},
			{"optionId":"deny_1","kind":"reject_once"}
		]}`)
		optID, grant, ok := rejectACPPermissionOption(params)
		if !ok || grant || optID != "deny_1" {
			t.Fatalf("rejectACPPermissionOption = (%q, grant=%v, ok=%v), want (\"deny_1\", grant=false, ok=true)", optID, grant, ok)
		}
	})

	t.Run("selects reject kind when reject_once is absent", func(t *testing.T) {
		params := json.RawMessage(`{"options":[
			{"optionId":"allow_1","kind":"allow_once"},
			{"optionId":"deny_generic","kind":"reject"}
		]}`)
		optID, grant, ok := rejectACPPermissionOption(params)
		if !ok || grant || optID != "deny_generic" {
			t.Fatalf("rejectACPPermissionOption = (%q, grant=%v, ok=%v), want (\"deny_generic\", grant=false, ok=true)", optID, grant, ok)
		}
	})

	t.Run("returns ok=false when only allow options are offered", func(t *testing.T) {
		params := json.RawMessage(`{"options":[
			{"optionId":"allow_session","kind":"allow_always"},
			{"optionId":"allow_1","kind":"allow_once"}
		]}`)
		optID, grant, ok := rejectACPPermissionOption(params)
		if ok || grant || optID != "" {
			t.Fatalf("rejectACPPermissionOption = (%q, grant=%v, ok=%v), want (\"\", grant=false, ok=false)", optID, grant, ok)
		}
	})

	t.Run("returns ok=false on empty, malformed, or reject_always-only params", func(t *testing.T) {
		for _, raw := range []json.RawMessage{
			nil,
			json.RawMessage(`{}`),
			json.RawMessage(`{"options":[]}`),
			json.RawMessage(`not-json`),
			json.RawMessage(`{"options":[{"optionId":"deny_forever","kind":"reject_always"}]}`),
		} {
			optID, grant, ok := rejectACPPermissionOption(raw)
			if ok || grant || optID != "" {
				t.Fatalf("rejectACPPermissionOption(%s) = (%q, grant=%v, ok=%v), want (\"\", grant=false, ok=false)", string(raw), optID, grant, ok)
			}
		}
	})
}

func TestHermesClientRestrictedModeRejectsPermissionsAndTerminals(t *testing.T) {
	t.Parallel()

	t.Run("rejects session/request_permission with reject_once even if selectPermission grants", func(t *testing.T) {
		var out bytes.Buffer
		c := &hermesClient{
			stdin:          &out,
			restrictedMode: true,
			selectPermission: func(json.RawMessage) (string, bool, bool) {
				return "allow_1", true, true
			},
		}
		c.handleLine(`{"jsonrpc":"2.0","id":7,"method":"session/request_permission","params":{"options":[{"optionId":"allow_1","kind":"allow_once"},{"optionId":"deny_1","kind":"reject_once"}]}}`)

		var resp struct {
			ID     int `json:"id"`
			Result struct {
				Outcome struct {
					Outcome  string `json:"outcome"`
					OptionID string `json:"optionId"`
				} `json:"outcome"`
			} `json:"result"`
			Error any `json:"error"`
		}
		if err := json.Unmarshal(bytes.TrimSpace(out.Bytes()), &resp); err != nil {
			t.Fatalf("unmarshal response %q: %v", out.String(), err)
		}
		if resp.Error != nil {
			t.Fatalf("unexpected error response: %s", out.String())
		}
		if resp.Result.Outcome.Outcome != "selected" || resp.Result.Outcome.OptionID != "deny_1" {
			t.Fatalf("outcome = %+v, want selected deny_1", resp.Result.Outcome)
		}
	})

	t.Run("fails closed with protocol error when only allow options are offered", func(t *testing.T) {
		var out bytes.Buffer
		c := &hermesClient{
			stdin:          &out,
			restrictedMode: true,
		}
		c.handleLine(`{"jsonrpc":"2.0","id":8,"method":"session/request_permission","params":{"options":[{"optionId":"allow_1","kind":"allow_once"}]}}`)

		var resp struct {
			ID     int `json:"id"`
			Result any `json:"result"`
			Error  *struct {
				Code    int    `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(bytes.TrimSpace(out.Bytes()), &resp); err != nil {
			t.Fatalf("unmarshal response %q: %v", out.String(), err)
		}
		if resp.Result != nil || resp.Error == nil || resp.Error.Code != -32603 {
			t.Fatalf("want JSON-RPC error -32603, got %s", out.String())
		}
	})

	t.Run("blocks terminal/create even if terminalEnabled is true", func(t *testing.T) {
		var out bytes.Buffer
		c := &hermesClient{
			stdin:           &out,
			restrictedMode:  true,
			terminalEnabled: true,
		}
		c.handleLine(`{"jsonrpc":"2.0","id":9,"method":"terminal/create","params":{"command":"id"}}`)

		var resp struct {
			Error *struct {
				Code    int    `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(bytes.TrimSpace(out.Bytes()), &resp); err != nil {
			t.Fatalf("unmarshal response %q: %v", out.String(), err)
		}
		if resp.Error == nil || resp.Error.Code != -32601 {
			t.Fatalf("want JSON-RPC -32601 for terminal/create in restrictedMode, got %s", out.String())
		}
	})

	t.Run("owner mode keeps auto-approving allow_once", func(t *testing.T) {
		var out bytes.Buffer
		c := &hermesClient{
			stdin:          &out,
			restrictedMode: false,
		}
		c.handleLine(`{"jsonrpc":"2.0","id":10,"method":"session/request_permission","params":{"options":[{"optionId":"allow_1","kind":"allow_once"},{"optionId":"deny_1","kind":"reject_once"}]}}`)

		var resp struct {
			Result struct {
				Outcome struct {
					Outcome  string `json:"outcome"`
					OptionID string `json:"optionId"`
				} `json:"outcome"`
			} `json:"result"`
		}
		if err := json.Unmarshal(bytes.TrimSpace(out.Bytes()), &resp); err != nil {
			t.Fatalf("unmarshal response %q: %v", out.String(), err)
		}
		if resp.Result.Outcome.Outcome != "selected" || resp.Result.Outcome.OptionID != "allow_1" {
			t.Fatalf("owner mode outcome = %+v, want selected allow_1", resp.Result.Outcome)
		}
	})
}
