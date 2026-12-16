package daemon

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCaptureCuaDriverConfigFromEnvScrubsImmediately(t *testing.T) {
	tmp := t.TempDir()
	binPath := filepath.Join(tmp, "cua-driver")
	if err := os.WriteFile(binPath, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatalf("write fake binary: %v", err)
	}

	t.Setenv(EnvCuaDriverBin, binPath)
	t.Setenv(EnvCuaDriverSocket, "/tmp/chatbot-cua-test.sock")

	cfg := CaptureCuaDriverConfigFromEnv()
	if cfg == nil {
		t.Fatal("expected non-nil CuaDriverConfig")
	}
	if cfg.BinaryPath != binPath || cfg.SocketPath != "/tmp/chatbot-cua-test.sock" {
		t.Fatalf("unexpected cfg: %+v", cfg)
	}
	if got := os.Getenv(EnvCuaDriverBin); got != "" {
		t.Fatalf("expected %s to be scrubbed, got %q", EnvCuaDriverBin, got)
	}
	if got := os.Getenv(EnvCuaDriverSocket); got != "" {
		t.Fatalf("expected %s to be scrubbed, got %q", EnvCuaDriverSocket, got)
	}

	// Non-existent path returns nil and still scrubs env.
	t.Setenv(EnvCuaDriverBin, filepath.Join(tmp, "missing-cua-driver"))
	t.Setenv(EnvCuaDriverSocket, "/tmp/ignored.sock")
	if cfg := CaptureCuaDriverConfigFromEnv(); cfg != nil {
		t.Fatalf("expected nil for missing binary, got %+v", cfg)
	}
	if os.Getenv(EnvCuaDriverBin) != "" || os.Getenv(EnvCuaDriverSocket) != "" {
		t.Fatal("expected env vars scrubbed even when binary is missing")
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
	ApplyCuaDriverCLIEnv(env, cfg)
	if !strings.HasPrefix(env["PATH"], "/opt/chatbot/bin"+string(os.PathListSeparator)) {
		t.Fatalf("expected bin dir prepended to PATH, got %q", env["PATH"])
	}
	if env["CUA_DRIVER_SOCKET"] != "/tmp/chatbot-cua.sock" {
		t.Fatalf("unexpected CUA_DRIVER_SOCKET: %q", env["CUA_DRIVER_SOCKET"])
	}
	if env["CUA_TELEMETRY_ENABLED"] != "0" {
		t.Fatalf("unexpected CUA_TELEMETRY_ENABLED: %q", env["CUA_TELEMETRY_ENABLED"])
	}
}
