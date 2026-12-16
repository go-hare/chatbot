package daemon

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	EnvCuaDriverBin       = "CHATBOT_CUA_DRIVER_BIN"
	EnvCuaDriverSocket    = "CHATBOT_CUA_DRIVER_SOCKET"
	CuaDriverMcpServer    = "chatbot_desktop"
	cuaDriverHostBundleID = "com.chatbot.desktop"
)

// CuaDriverConfig describes the bundled/local Cua Driver CLI & daemon socket
// provided by ChatBot Desktop for owner-only native desktop control.
type CuaDriverConfig struct {
	BinaryPath string
	SocketPath string
}

// CaptureCuaDriverConfigFromEnv reads CHATBOT_CUA_DRIVER_BIN and
// CHATBOT_CUA_DRIVER_SOCKET from the process environment and unconditionally
// unsets both variables so child agent processes never inherit them on
// restricted/non-owner turns.
func CaptureCuaDriverConfigFromEnv() *CuaDriverConfig {
	binPath := strings.TrimSpace(os.Getenv(EnvCuaDriverBin))
	socketPath := strings.TrimSpace(os.Getenv(EnvCuaDriverSocket))

	_ = os.Unsetenv(EnvCuaDriverBin)
	_ = os.Unsetenv(EnvCuaDriverSocket)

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

// MergeCuaDriverMcpConfig merges the local cua-driver stdio MCP server into
// existing MCP config JSON for owner turns. Existing servers (including an
// explicit user override of "cua-driver") are preserved. Output is deterministic
// so WarmSessionPool config keys remain stable across turns.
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

// ApplyCuaDriverCLIEnv exposes the bundled cua-driver binary on PATH and sets
// CUA_DRIVER_SOCKET on owner turns so shell-oriented agents can also invoke
// `cua-driver call ...` directly.
func ApplyCuaDriverCLIEnv(env map[string]string, cfg *CuaDriverConfig) {
	if env == nil || cfg == nil || strings.TrimSpace(cfg.BinaryPath) == "" {
		return
	}
	binDir := filepath.Dir(cfg.BinaryPath)
	if binDir != "" && binDir != "." {
		curPath := env["PATH"]
		if curPath == "" {
			curPath = os.Getenv("PATH")
		}
		sep := string(os.PathListSeparator)
		alreadyInPath := false
		for _, segment := range filepath.SplitList(curPath) {
			if segment == binDir {
				alreadyInPath = true
				break
			}
		}
		if !alreadyInPath {
			if curPath == "" {
				env["PATH"] = binDir
			} else {
				env["PATH"] = binDir + sep + curPath
			}
		}
	}
	if sock := strings.TrimSpace(cfg.SocketPath); sock != "" {
		if strings.TrimSpace(env["CUA_DRIVER_SOCKET"]) == "" {
			env["CUA_DRIVER_SOCKET"] = sock
		}
	}
	if strings.TrimSpace(env["CUA_TELEMETRY_ENABLED"]) == "" {
		env["CUA_TELEMETRY_ENABLED"] = "0"
	}
}
