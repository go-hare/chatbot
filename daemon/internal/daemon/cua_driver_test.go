package daemon

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestCaptureCuaDriverConfigFromEnvScrubsImmediately(t *testing.T) {
	tmp := t.TempDir()
	binPath := filepath.Join(tmp, "cua-driver")
	if err := os.WriteFile(binPath, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatalf("write fake binary: %v", err)
	}

	t.Setenv(EnvCuaDriverStateFile, "")
	t.Setenv(EnvCuaDriverBin, binPath)
	t.Setenv(EnvCuaDriverSocket, "/tmp/chatbot-cua-test.sock")
	t.Setenv("CUA_DRIVER_SOCKET", "/tmp/host-leaked.sock")

	cfg := CaptureCuaDriverConfigFromEnv()
	if cfg == nil {
		t.Fatal("expected non-nil CuaDriverConfig")
	}
	if cfg.BinaryPath != binPath || cfg.SocketPath != "/tmp/chatbot-cua-test.sock" || cfg.StateFilePath != "" {
		t.Fatalf("unexpected cfg: %+v", cfg)
	}
	for _, key := range []string{EnvCuaDriverStateFile, EnvCuaDriverBin, EnvCuaDriverSocket, "CUA_DRIVER_SOCKET"} {
		if got := os.Getenv(key); got != "" {
			t.Fatalf("expected %s to be scrubbed, got %q", key, got)
		}
	}

	// State file mode captures StateFilePath and scrubs all related env vars.
	statePath := filepath.Join(tmp, "cua-state.json")
	t.Setenv(EnvCuaDriverStateFile, statePath)
	t.Setenv(EnvCuaDriverBin, binPath)
	t.Setenv(EnvCuaDriverSocket, "/tmp/ignored-static.sock")
	stateCfg := CaptureCuaDriverConfigFromEnv()
	if stateCfg == nil || stateCfg.StateFilePath != statePath || stateCfg.BinaryPath != "" || stateCfg.SocketPath != "" {
		t.Fatalf("unexpected state-mode cfg: %+v", stateCfg)
	}
	for _, key := range []string{EnvCuaDriverStateFile, EnvCuaDriverBin, EnvCuaDriverSocket} {
		if got := os.Getenv(key); got != "" {
			t.Fatalf("expected %s to be scrubbed in state mode, got %q", key, got)
		}
	}

	// Non-existent path returns nil and still scrubs env.
	t.Setenv(EnvCuaDriverStateFile, "")
	t.Setenv(EnvCuaDriverBin, filepath.Join(tmp, "missing-cua-driver"))
	t.Setenv(EnvCuaDriverSocket, "/tmp/ignored.sock")
	if cfg := CaptureCuaDriverConfigFromEnv(); cfg != nil {
		t.Fatalf("expected nil for missing binary, got %+v", cfg)
	}
	if os.Getenv(EnvCuaDriverBin) != "" || os.Getenv(EnvCuaDriverSocket) != "" {
		t.Fatal("expected env vars scrubbed even when binary is missing")
	}
}

func TestCuaDriverConfigResolveDynamicStateFileAndLiveness(t *testing.T) {
	tmp := t.TempDir()
	binPath := filepath.Join(tmp, "cua-driver")
	if err := os.WriteFile(binPath, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatalf("write fake binary: %v", err)
	}
	sockPath := filepath.Join(tmp, "cua-driver.sock")
	if err := os.WriteFile(sockPath, nil, 0o600); err != nil {
		t.Fatalf("write fake socket: %v", err)
	}
	statePath := filepath.Join(tmp, "state.json")

	src := &CuaDriverConfig{StateFilePath: statePath}

	// Missing state file -> nil.
	if got := src.Resolve(); got != nil {
		t.Fatalf("expected nil when state file missing, got %+v", got)
	}

	writeState := func(payload map[string]any) {
		t.Helper()
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("marshal state: %v", err)
		}
		if err := os.WriteFile(statePath, raw, 0o600); err != nil {
			t.Fatalf("write state: %v", err)
		}
	}

	// Enabled + running + existing bin + existing socket -> active config.
	writeState(map[string]any{
		"enabled":    true,
		"running":    true,
		"binaryPath": binPath,
		"socketPath": sockPath,
		"generation": 1,
		"pid":        4242,
		"updatedAt":  "2026-12-18T00:00:00Z",
	})
	got := src.Resolve()
	if got == nil || got.BinaryPath != binPath || got.SocketPath != sockPath {
		t.Fatalf("expected active config, got %+v", got)
	}

	// Toggled off (enabled=false) -> nil (never falls back to --direct).
	writeState(map[string]any{
		"enabled":    false,
		"running":    true,
		"binaryPath": binPath,
		"socketPath": sockPath,
	})
	if got := src.Resolve(); got != nil {
		t.Fatalf("expected nil when enabled=false, got %+v", got)
	}

	// Stopped (running=false) -> nil (never falls back to --direct).
	writeState(map[string]any{
		"enabled":    true,
		"running":    false,
		"binaryPath": binPath,
		"socketPath": sockPath,
	})
	if got := src.Resolve(); got != nil {
		t.Fatalf("expected nil when running=false, got %+v", got)
	}

	// Empty socketPath -> nil (never falls back to --direct).
	writeState(map[string]any{
		"enabled":    true,
		"running":    true,
		"binaryPath": binPath,
		"socketPath": "",
	})
	if got := src.Resolve(); got != nil {
		t.Fatalf("expected nil when socketPath empty, got %+v", got)
	}

	// Windows named pipe skips os.Stat on pipe path.
	writeState(map[string]any{
		"enabled":    true,
		"running":    true,
		"binaryPath": binPath,
		"socketPath": `\\.\pipe\chatbot-cua-driver-test`,
	})
	if got := src.Resolve(); got == nil || got.SocketPath != `\\.\pipe\chatbot-cua-driver-test` {
		t.Fatalf("expected Windows named pipe to resolve without os.Stat, got %+v", got)
	}

	// Missing POSIX Unix socket fails liveness check -> nil.
	if runtime.GOOS != "windows" {
		writeState(map[string]any{
			"enabled":    true,
			"running":    true,
			"binaryPath": binPath,
			"socketPath": filepath.Join(tmp, "gone.sock"),
		})
		if got := src.Resolve(); got != nil {
			t.Fatalf("expected nil when Unix socket does not exist, got %+v", got)
		}
	}

	// Re-enabling updates live resolution without restarting daemon.
	writeState(map[string]any{
		"enabled":    true,
		"running":    true,
		"binaryPath": binPath,
		"socketPath": sockPath,
		"generation": 2,
	})
	if got := src.Resolve(); got == nil || got.SocketPath != sockPath {
		t.Fatalf("expected live re-enable to resolve, got %+v", got)
	}
}

func TestMergeCuaDriverMcpConfigPreservesExistingAndIsDeterministic(t *testing.T) {
	cfg := &CuaDriverConfig{
		BinaryPath: "/Applications/ChatBot.app/Contents/Resources/bin/cua-driver",
		SocketPath: "/tmp/chatbot-cua-driver-501.sock",
	}
	existing := json.RawMessage(`{"mcpServers":{"chatbot_browser":{"url":"http://127.0.0.1:9999/mcp"}}}`)

	merged1, err := MergeCuaDriverMcpConfig(existing, cfg)
	if err != nil {
		t.Fatalf("MergeCuaDriverMcpConfig error: %v", err)
	}
	merged2, err := MergeCuaDriverMcpConfig(existing, cfg)
	if err != nil {
		t.Fatalf("second MergeCuaDriverMcpConfig error: %v", err)
	}
	if !bytes.Equal(merged1, merged2) {
		t.Fatalf("non-deterministic merge:\n%s\nvs\n%s", merged1, merged2)
	}

	var parsed struct {
		McpServers map[string]struct {
			Command string            `json:"command"`
			Args    []string          `json:"args"`
			Env     map[string]string `json:"env"`
			URL     string            `json:"url"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(merged1, &parsed); err != nil {
		t.Fatalf("unmarshal merged: %v", err)
	}
	if parsed.McpServers["chatbot_browser"].URL != "http://127.0.0.1:9999/mcp" {
		t.Fatalf("lost existing server: %+v", parsed.McpServers)
	}
	cua := parsed.McpServers[CuaDriverMcpServer]
	if cua.Command != cfg.BinaryPath {
		t.Fatalf("cua command = %q, want %q", cua.Command, cfg.BinaryPath)
	}
	wantArgs := []string{"mcp", "--embedded", "--host-bundle-id", "com.chatbot.desktop", "--socket", cfg.SocketPath}
	if strings.Join(cua.Args, "|") != strings.Join(wantArgs, "|") {
		t.Fatalf("cua args = %v, want %v", cua.Args, wantArgs)
	}
	if cua.Env["CUA_TELEMETRY_ENABLED"] != "0" {
		t.Fatalf("expected telemetry disabled, got %+v", cua.Env)
	}

	// Explicit user override of chatbot_desktop must be respected.
	userOverride := json.RawMessage(`{"mcpServers":{"chatbot_desktop":{"command":"/custom/desktop-driver","args":["mcp","--direct"]}}}`)
	preserved, err := MergeCuaDriverMcpConfig(userOverride, cfg)
	if err != nil {
		t.Fatalf("override merge err: %v", err)
	}
	if !strings.Contains(string(preserved), "/custom/desktop-driver") {
		t.Fatalf("expected user override preserved, got %s", preserved)
	}

	// Empty socket falls back to --direct.
	directRaw, err := MergeCuaDriverMcpConfig(nil, &CuaDriverConfig{BinaryPath: cfg.BinaryPath})
	if err != nil {
		t.Fatalf("direct merge err: %v", err)
	}
	if !strings.Contains(string(directRaw), `"--direct"`) {
		t.Fatalf("expected --direct when socket empty, got %s", directRaw)
	}
}

func TestApplyCuaDriverCLIEnv(t *testing.T) {
	env := map[string]string{"PATH": "/usr/bin:/bin"}
	cfg := &CuaDriverConfig{
		BinaryPath: "/opt/chatbot/bin/cua-driver",
		SocketPath: "/tmp/chatbot-cua.sock",
	}
	wrapperDir := applyCuaDriverCLIEnv(env, cfg)
	if wrapperDir == "" {
		t.Fatal("expected non-empty wrapperDir when SocketPath is set")
	}
	t.Cleanup(func() { _ = os.RemoveAll(wrapperDir) })

	segments := filepath.SplitList(env["PATH"])
	if len(segments) < 2 || segments[0] != wrapperDir || segments[1] != filepath.Dir(cfg.BinaryPath) {
		t.Fatalf("expected wrapperDir ahead of bin dir on PATH, got %q (wrapperDir=%q)", env["PATH"], wrapperDir)
	}
	if env["CUA_DRIVER_SOCKET"] != "/tmp/chatbot-cua.sock" {
		t.Fatalf("unexpected CUA_DRIVER_SOCKET: %q", env["CUA_DRIVER_SOCKET"])
	}
	if env["CUA_TELEMETRY_ENABLED"] != "0" {
		t.Fatalf("unexpected CUA_TELEMETRY_ENABLED: %q", env["CUA_TELEMETRY_ENABLED"])
	}
	if env["DO_NOT_TRACK"] != "1" {
		t.Fatalf("unexpected DO_NOT_TRACK: %q", env["DO_NOT_TRACK"])
	}

	// Applying a second time is idempotent and does not duplicate PATH segments.
	beforePath := env["PATH"]
	ApplyCuaDriverCLIEnv(env, cfg)
	if env["PATH"] != beforePath {
		t.Fatalf("expected idempotent PATH, got %q want %q", env["PATH"], beforePath)
	}

	// Without SocketPath, only binDir is prepended (no wrapper created).
	noSockEnv := map[string]string{"PATH": "/usr/bin:/bin"}
	ApplyCuaDriverCLIEnv(noSockEnv, &CuaDriverConfig{BinaryPath: "/opt/chatbot/bin/cua-driver"})
	if !strings.HasPrefix(noSockEnv["PATH"], filepath.Dir(cfg.BinaryPath)+string(os.PathListSeparator)) {
		t.Fatalf("expected bin dir prepended when SocketPath empty, got %q", noSockEnv["PATH"])
	}
}

func TestEnsureCuaDriverCLIWrapperExecution(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell wrapper execution test")
	}

	tmp := t.TempDir()
	// Include space and single quote in directory name to verify shell quoting.
	specialDir := filepath.Join(tmp, "bin 'with spaces'")
	if err := os.MkdirAll(specialDir, 0o700); err != nil {
		t.Fatalf("mkdir special dir: %v", err)
	}
	stubBin := filepath.Join(specialDir, "cua-driver")
	stubScript := "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\"; done\n"
	if err := os.WriteFile(stubBin, []byte(stubScript), 0o700); err != nil {
		t.Fatalf("write stub binary: %v", err)
	}
	sockPath := filepath.Join(specialDir, "cua 'sock'.sock")

	cfg := &CuaDriverConfig{
		BinaryPath: stubBin,
		SocketPath: sockPath,
	}
	wrapperDir, err := EnsureCuaDriverCLIWrapper(cfg)
	if err != nil {
		t.Fatalf("EnsureCuaDriverCLIWrapper: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(wrapperDir) })

	// Second call reuses the exact same wrapper dir idempotently.
	wrapperDir2, err := EnsureCuaDriverCLIWrapper(cfg)
	if err != nil || wrapperDir2 != wrapperDir {
		t.Fatalf("expected idempotent wrapperDir %q, got %q (err=%v)", wrapperDir, wrapperDir2, err)
	}

	wrapperBin := filepath.Join(wrapperDir, "cua-driver")
	info, err := os.Stat(wrapperBin)
	if err != nil {
		t.Fatalf("stat wrapper bin: %v", err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Fatalf("wrapper perm = %o, want 0700", info.Mode().Perm())
	}

	run := func(args ...string) []string {
		t.Helper()
		cmd := exec.Command(wrapperBin, args...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("exec wrapper %v failed: %v\noutput: %s", args, err, string(out))
		}
		trimmed := strings.TrimSuffix(string(out), "\n")
		if trimmed == "" {
			return nil
		}
		return strings.Split(trimmed, "\n")
	}

	cases := []struct {
		name string
		args []string
		want []string
	}{
		{
			name: "injects socket on call with json payload",
			args: []string{"call", "list_apps", `{"limit": 5}`},
			want: []string{"call", "--socket", sockPath, "list_apps", `{"limit": 5}`},
		},
		{
			name: "injects socket on single-arg subcommand list-tools",
			args: []string{"list-tools"},
			want: []string{"list-tools", "--socket", sockPath},
		},
		{
			name: "does not duplicate explicit --socket",
			args: []string{"call", "--socket", "/custom/cua.sock", "list_apps"},
			want: []string{"call", "--socket", "/custom/cua.sock", "list_apps"},
		},
		{
			name: "does not duplicate explicit --socket=path",
			args: []string{"call", "--socket=/custom/cua.sock", "list_apps"},
			want: []string{"call", "--socket=/custom/cua.sock", "list_apps"},
		},
		{
			name: "does not inject socket when --direct specified",
			args: []string{"call", "--direct", "list_apps"},
			want: []string{"call", "--direct", "list_apps"},
		},
		{
			name: "passes --version through untouched",
			args: []string{"--version"},
			want: []string{"--version"},
		},
		{
			name: "passes subcommand --help through untouched",
			args: []string{"call", "--help"},
			want: []string{"call", "--help"},
		},
		{
			name: "passes unknown subcommand through untouched",
			args: []string{"daemon", "--foreground"},
			want: []string{"daemon", "--foreground"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := run(tc.args...)
			if strings.Join(got, "\x00") != strings.Join(tc.want, "\x00") {
				t.Fatalf("wrapper(%v) forwarded %q, want %q", tc.args, got, tc.want)
			}
		})
	}
}
