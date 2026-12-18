package daemon

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const (
	EnvCuaDriverBin           = "CHATBOT_CUA_DRIVER_BIN"
	EnvCuaDriverSocket        = "CHATBOT_CUA_DRIVER_SOCKET"
	EnvCuaDriverStateFile     = "CHATBOT_CUA_DRIVER_STATE_FILE"
	CuaDriverMcpServer        = "chatbot_desktop"
	cuaDriverHostBundleID     = "com.chatbot.desktop"
	cuaDriverWrapperDirPrefix = "chatbot-cua-wrap-"
)

// CuaDriverConfig describes the bundled/local Cua Driver CLI & daemon socket
// provided by ChatBot Desktop for owner-only native desktop control.
// When StateFilePath is set, Resolve reads the live state file on each owner
// turn so desktop toggle and restart changes take effect without restarting
// the daemon.
type CuaDriverConfig struct {
	BinaryPath    string
	SocketPath    string
	StateFilePath string
}

type cuaDriverRuntimeState struct {
	Enabled    bool   `json:"enabled"`
	Running    bool   `json:"running"`
	BinaryPath string `json:"binaryPath"`
	SocketPath string `json:"socketPath"`
	Generation int64  `json:"generation"`
	PID        int    `json:"pid"`
	UpdatedAt  string `json:"updatedAt"`
}

// CaptureCuaDriverConfigFromEnv reads CHATBOT_CUA_DRIVER_STATE_FILE,
// CHATBOT_CUA_DRIVER_BIN, and CHATBOT_CUA_DRIVER_SOCKET from the process
// environment and unconditionally unsets them (plus any inherited
// CUA_DRIVER_SOCKET) so child agent processes never inherit them on
// restricted/non-owner turns.
func CaptureCuaDriverConfigFromEnv() *CuaDriverConfig {
	stateFilePath := strings.TrimSpace(os.Getenv(EnvCuaDriverStateFile))
	binPath := strings.TrimSpace(os.Getenv(EnvCuaDriverBin))
	socketPath := strings.TrimSpace(os.Getenv(EnvCuaDriverSocket))

	_ = os.Unsetenv(EnvCuaDriverStateFile)
	_ = os.Unsetenv(EnvCuaDriverBin)
	_ = os.Unsetenv(EnvCuaDriverSocket)
	_ = os.Unsetenv("CUA_DRIVER_SOCKET")

	if stateFilePath != "" {
		return &CuaDriverConfig{
			StateFilePath: stateFilePath,
		}
	}

	if binPath == "" {
		return nil
	}
	info, err := os.Stat(binPath)
	if err != nil || info.IsDir() {
		return nil
	}
	return &CuaDriverConfig{
		BinaryPath: binPath,
		SocketPath: socketPath,
	}
}

// Resolve returns the active CuaDriverConfig for a task turn, or nil when
// desktop control is disabled, stopped, or missing its binary/socket.
// When StateFilePath is configured, Resolve reads the live JSON state file and
// never falls back to --direct if running is false or socketPath is empty.
func (c *CuaDriverConfig) Resolve() *CuaDriverConfig {
	if c == nil {
		return nil
	}
	if statePath := strings.TrimSpace(c.StateFilePath); statePath != "" {
		return resolveCuaDriverFromStateFile(statePath)
	}
	binPath := strings.TrimSpace(c.BinaryPath)
	if binPath == "" {
		return nil
	}
	info, err := os.Stat(binPath)
	if err != nil || info.IsDir() {
		return nil
	}
	return &CuaDriverConfig{
		BinaryPath: binPath,
		SocketPath: strings.TrimSpace(c.SocketPath),
	}
}

func resolveCuaDriverFromStateFile(statePath string) *CuaDriverConfig {
	raw, err := os.ReadFile(statePath)
	if err != nil {
		return nil
	}
	var state cuaDriverRuntimeState
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil
	}
	if !state.Enabled || !state.Running {
		return nil
	}
	binPath := strings.TrimSpace(state.BinaryPath)
	sockPath := strings.TrimSpace(state.SocketPath)
	if binPath == "" || sockPath == "" {
		return nil
	}
	binInfo, err := os.Stat(binPath)
	if err != nil || binInfo.IsDir() {
		return nil
	}
	if !isWindowsNamedPipePath(sockPath) && runtime.GOOS != "windows" {
		sockInfo, err := os.Stat(sockPath)
		if err != nil || sockInfo.IsDir() {
			return nil
		}
	}
	return &CuaDriverConfig{
		BinaryPath: binPath,
		SocketPath: sockPath,
	}
}

func isWindowsNamedPipePath(p string) bool {
	return strings.HasPrefix(p, `\\.\pipe\`) || strings.HasPrefix(p, `//./pipe/`)
}

// MergeCuaDriverMcpConfig merges the local cua-driver stdio MCP server into
// existing MCP config JSON for owner turns. Existing servers (including an
// explicit user override of "chatbot_desktop") are preserved. Output is
// deterministic so WarmSessionPool config keys remain stable across turns.
func MergeCuaDriverMcpConfig(existing json.RawMessage, cfg *CuaDriverConfig) (json.RawMessage, error) {
	if cfg == nil || strings.TrimSpace(cfg.BinaryPath) == "" {
		return existing, nil
	}

	args := []string{"mcp", "--embedded", "--host-bundle-id", cuaDriverHostBundleID}
	if sock := strings.TrimSpace(cfg.SocketPath); sock != "" {
		args = append(args, "--socket", sock)
	} else {
		args = append(args, "--direct")
	}

	entryPayload, err := json.Marshal(map[string]any{
		"command": cfg.BinaryPath,
		"args":    args,
		"env": map[string]string{
			"CUA_TELEMETRY_ENABLED": "0",
			"DO_NOT_TRACK":          "1",
		},
	})
	if err != nil {
		return existing, fmt.Errorf("marshal cua-driver mcp entry: %w", err)
	}

	buildFallback := func() json.RawMessage {
		raw, _ := json.Marshal(map[string]any{
			"mcpServers": map[string]json.RawMessage{
				CuaDriverMcpServer: entryPayload,
			},
		})
		return raw
	}

	trimmed := strings.TrimSpace(string(existing))
	if trimmed == "" || trimmed == "null" {
		return buildFallback(), nil
	}

	var top map[string]json.RawMessage
	if err := json.Unmarshal([]byte(trimmed), &top); err != nil || top == nil {
		return buildFallback(), fmt.Errorf("parse existing mcp_config: %w", err)
	}

	servers := make(map[string]json.RawMessage)
	var warnErr error
	if rawServers, ok := top["mcpServers"]; ok && len(rawServers) > 0 && string(rawServers) != "null" {
		if err := json.Unmarshal(rawServers, &servers); err != nil {
			warnErr = fmt.Errorf("parse existing mcpServers: %w", err)
			servers = make(map[string]json.RawMessage)
		}
	}

	if _, alreadyDefined := servers[CuaDriverMcpServer]; !alreadyDefined {
		servers[CuaDriverMcpServer] = entryPayload
	}

	serversRaw, err := json.Marshal(servers)
	if err != nil {
		return buildFallback(), fmt.Errorf("marshal mcpServers: %w", err)
	}
	top["mcpServers"] = serversRaw

	merged, err := json.Marshal(top)
	if err != nil {
		return buildFallback(), fmt.Errorf("marshal merged mcp_config: %w", err)
	}
	return merged, warnErr
}

// EnsureCuaDriverCLIWrapper creates or idempotently reuses a 0700 wrapper
// directory containing an executable `cua-driver` (or `cua-driver.cmd` on
// Windows) shim that injects `--socket <socketPath>` for socket-taking
// subcommands when the caller did not already pass `--socket`, `--direct`,
// help, or version flags.
func EnsureCuaDriverCLIWrapper(cfg *CuaDriverConfig) (string, error) {
	if cfg == nil {
		return "", errors.New("cua-driver config is nil")
	}
	binPath := strings.TrimSpace(cfg.BinaryPath)
	sockPath := strings.TrimSpace(cfg.SocketPath)
	if binPath == "" {
		return "", errors.New("cua-driver binary path is empty")
	}
	if sockPath == "" {
		return "", errors.New("cua-driver socket path is empty")
	}

	sum := sha256.Sum256([]byte(binPath + "\x00" + sockPath))
	dirName := fmt.Sprintf("%s%d-%s", cuaDriverWrapperDirPrefix, os.Getpid(), hex.EncodeToString(sum[:8]))
	wrapperDir := filepath.Join(os.TempDir(), dirName)

	if info, err := os.Lstat(wrapperDir); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return "", fmt.Errorf("refusing symlink wrapper dir %s", wrapperDir)
		}
		if !info.IsDir() {
			return "", fmt.Errorf("wrapper path %s exists and is not a directory", wrapperDir)
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", fmt.Errorf("stat wrapper dir %s: %w", wrapperDir, err)
	} else {
		if err := os.MkdirAll(wrapperDir, 0o700); err != nil {
			return "", fmt.Errorf("create wrapper dir %s: %w", wrapperDir, err)
		}
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(wrapperDir, 0o700); err != nil {
			return "", fmt.Errorf("chmod wrapper dir %s: %w", wrapperDir, err)
		}
	}

	var (
		scriptName string
		content    []byte
		err        error
	)
	if runtime.GOOS == "windows" {
		scriptName = "cua-driver.cmd"
		content, err = renderWindowsCuaDriverWrapper(binPath, sockPath)
	} else {
		scriptName = "cua-driver"
		content = renderPOSIXCuaDriverWrapper(binPath, sockPath)
	}
	if err != nil {
		return "", err
	}

	scriptPath := filepath.Join(wrapperDir, scriptName)
	if existing, readErr := os.ReadFile(scriptPath); readErr == nil && bytes.Equal(existing, content) {
		if runtime.GOOS == "windows" {
			return wrapperDir, nil
		}
		if info, statErr := os.Lstat(scriptPath); statErr == nil && info.Mode().IsRegular() && info.Mode().Perm() == 0o700 {
			return wrapperDir, nil
		}
	}

	tmp, err := os.CreateTemp(wrapperDir, ".cua-driver-wrap-*")
	if err != nil {
		return "", fmt.Errorf("create temp wrapper script: %w", err)
	}
	tmpPath := tmp.Name()
	cleanupTmp := func() {
		_ = os.Remove(tmpPath)
	}
	if _, err := tmp.Write(content); err != nil {
		_ = tmp.Close()
		cleanupTmp()
		return "", fmt.Errorf("write temp wrapper script: %w", err)
	}
	if err := tmp.Close(); err != nil {
		cleanupTmp()
		return "", fmt.Errorf("close temp wrapper script: %w", err)
	}
	if err := os.Chmod(tmpPath, 0o700); err != nil {
		cleanupTmp()
		return "", fmt.Errorf("chmod temp wrapper script: %w", err)
	}
	if err := os.Rename(tmpPath, scriptPath); err != nil {
		cleanupTmp()
		return "", fmt.Errorf("install wrapper script %s: %w", scriptPath, err)
	}
	return wrapperDir, nil
}

func renderPOSIXCuaDriverWrapper(binPath, sockPath string) []byte {
	var b strings.Builder
	b.WriteString("#!/bin/sh\n")
	b.WriteString("REAL_BIN=")
	b.WriteString(shellSingleQuote(binPath))
	b.WriteString("\nSOCK=")
	b.WriteString(shellSingleQuote(sockPath))
	b.WriteString("\n")
	b.WriteString(`if [ "$#" -eq 0 ]; then
  exec "$REAL_BIN"
fi
for arg in "$@"; do
  case "$arg" in
    --socket|--socket=*|--direct|--help|-h|--version|-V)
      exec "$REAL_BIN" "$@"
      ;;
  esac
done
case "$1" in
  call|list-tools|describe|mcp|status|test|doctor|cursor|permissions|revoke|sessions|connect)
    sub="$1"
    shift
    exec "$REAL_BIN" "$sub" --socket "$SOCK" "$@"
    ;;
  *)
    exec "$REAL_BIN" "$@"
    ;;
esac
`)
	return []byte(b.String())
}

func renderWindowsCuaDriverWrapper(binPath, sockPath string) ([]byte, error) {
	if strings.ContainsAny(binPath, "\r\n\"") || strings.ContainsAny(sockPath, "\r\n\"") {
		return nil, errors.New("cua-driver wrapper paths must not contain quotes or newlines")
	}
	esc := func(s string) string {
		return strings.ReplaceAll(s, "%", "%%")
	}
	var b strings.Builder
	b.WriteString("@echo off\r\n")
	b.WriteString("setlocal EnableExtensions\r\n")
	b.WriteString("set \"REAL_BIN=" + esc(binPath) + "\"\r\n")
	b.WriteString("set \"SOCK=" + esc(sockPath) + "\"\r\n")
	b.WriteString("if \"%~1\"==\"\" (\r\n")
	b.WriteString("  \"%REAL_BIN%\"\r\n")
	b.WriteString("  exit /b %ERRORLEVEL%\r\n")
	b.WriteString(")\r\n")
	b.WriteString("set \"SUB=%~1\"\r\n")
	b.WriteString("set \"MATCH=\"\r\n")
	b.WriteString("for %%S in (call list-tools describe mcp status test doctor cursor permissions revoke sessions connect) do (\r\n")
	b.WriteString("  if /I \"%SUB%\"==\"%%S\" set \"MATCH=1\"\r\n")
	b.WriteString(")\r\n")
	b.WriteString("if not defined MATCH (\r\n")
	b.WriteString("  \"%REAL_BIN%\" %*\r\n")
	b.WriteString("  exit /b %ERRORLEVEL%\r\n")
	b.WriteString(")\r\n")
	b.WriteString("set \"PASSTHROUGH=\"\r\n")
	b.WriteString("call :scan_args %*\r\n")
	b.WriteString("if defined PASSTHROUGH (\r\n")
	b.WriteString("  \"%REAL_BIN%\" %*\r\n")
	b.WriteString("  exit /b %ERRORLEVEL%\r\n")
	b.WriteString(")\r\n")
	b.WriteString("set \"REST=\"\r\n")
	b.WriteString("call :collect_rest %*\r\n")
	b.WriteString("\"%REAL_BIN%\" %SUB% --socket \"%SOCK%\" %REST%\r\n")
	b.WriteString("exit /b %ERRORLEVEL%\r\n")
	b.WriteString("\r\n")
	b.WriteString(":scan_args\r\n")
	b.WriteString("if \"%~1\"==\"\" exit /b 0\r\n")
	b.WriteString("set \"ARG=%~1\"\r\n")
	b.WriteString("if /I \"%ARG%\"==\"--socket\" set \"PASSTHROUGH=1\" & exit /b 0\r\n")
	b.WriteString("if /I \"%ARG:~0,9%\"==\"--socket=\" set \"PASSTHROUGH=1\" & exit /b 0\r\n")
	b.WriteString("if /I \"%ARG%\"==\"--direct\" set \"PASSTHROUGH=1\" & exit /b 0\r\n")
	b.WriteString("if /I \"%ARG%\"==\"--help\" set \"PASSTHROUGH=1\" & exit /b 0\r\n")
	b.WriteString("if /I \"%ARG%\"==\"-h\" set \"PASSTHROUGH=1\" & exit /b 0\r\n")
	b.WriteString("if /I \"%ARG%\"==\"--version\" set \"PASSTHROUGH=1\" & exit /b 0\r\n")
	b.WriteString("if /I \"%ARG%\"==\"-V\" set \"PASSTHROUGH=1\" & exit /b 0\r\n")
	b.WriteString("shift\r\n")
	b.WriteString("goto :scan_args\r\n")
	b.WriteString("\r\n")
	b.WriteString(":collect_rest\r\n")
	b.WriteString("shift\r\n")
	b.WriteString(":collect_rest_loop\r\n")
	b.WriteString("if \"%~1\"==\"\" exit /b 0\r\n")
	b.WriteString("if defined REST (\r\n")
	b.WriteString("  set \"REST=%REST% %1\"\r\n")
	b.WriteString(") else (\r\n")
	b.WriteString("  set \"REST=%1\"\r\n")
	b.WriteString(")\r\n")
	b.WriteString("shift\r\n")
	b.WriteString("goto :collect_rest_loop\r\n")
	return []byte(b.String()), nil
}

func shellSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// ApplyCuaDriverCLIEnv exposes the bundled cua-driver binary (and a transparent
// socket-injecting CLI wrapper ahead of it when SocketPath is set) on PATH and
// sets CUA_DRIVER_SOCKET, CUA_TELEMETRY_ENABLED=0, and DO_NOT_TRACK=1 on owner
// turns so shell-oriented agents can invoke `cua-driver call ...` directly.
func ApplyCuaDriverCLIEnv(env map[string]string, cfg *CuaDriverConfig) {
	_ = applyCuaDriverCLIEnv(env, cfg)
}

func applyCuaDriverCLIEnv(env map[string]string, cfg *CuaDriverConfig) string {
	if env == nil || cfg == nil || strings.TrimSpace(cfg.BinaryPath) == "" {
		return ""
	}

	curPath := env["PATH"]
	if curPath == "" {
		curPath = os.Getenv("PATH")
	}

	binDir := filepath.Dir(cfg.BinaryPath)
	if binDir != "" && binDir != "." {
		curPath = ensurePathContainsDir(curPath, binDir)
	}

	var wrapperDir string
	if sock := strings.TrimSpace(cfg.SocketPath); sock != "" {
		if dir, err := EnsureCuaDriverCLIWrapper(cfg); err == nil && dir != "" {
			wrapperDir = dir
			curPath = prependPathDirFront(curPath, wrapperDir)
		}
		if strings.TrimSpace(env["CUA_DRIVER_SOCKET"]) == "" {
			env["CUA_DRIVER_SOCKET"] = sock
		}
	}

	if curPath != "" {
		env["PATH"] = curPath
	}
	if strings.TrimSpace(env["CUA_TELEMETRY_ENABLED"]) == "" {
		env["CUA_TELEMETRY_ENABLED"] = "0"
	}
	if strings.TrimSpace(env["DO_NOT_TRACK"]) == "" {
		env["DO_NOT_TRACK"] = "1"
	}
	return wrapperDir
}

func ensurePathContainsDir(pathVal, dir string) string {
	for _, segment := range filepath.SplitList(pathVal) {
		if segment == dir {
			return pathVal
		}
	}
	if pathVal == "" {
		return dir
	}
	return dir + string(os.PathListSeparator) + pathVal
}

func prependPathDirFront(pathVal, dir string) string {
	segments := filepath.SplitList(pathVal)
	if len(segments) > 0 && segments[0] == dir {
		return pathVal
	}
	filtered := make([]string, 0, len(segments)+1)
	filtered = append(filtered, dir)
	for _, segment := range segments {
		if segment == "" || segment == dir {
			continue
		}
		filtered = append(filtered, segment)
	}
	return strings.Join(filtered, string(os.PathListSeparator))
}
