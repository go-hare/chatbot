package agent

import (
	"os"
	"strings"
)

// IsDeniedChildEnvKey reports whether an environment variable carries internal
// daemon, Electron sidebar browser bridge, or dangerous CUA driver control
// settings that must never be inherited by or injected into spawned agent CLIs
// or their child processes.
//
// CUA_DRIVER_SOCKET is intentionally excluded from this unconditional deny list
// because owner turns inject it explicitly for CLI/Codex subshells; inherited
// host copies of CUA_DRIVER_SOCKET are still stripped by SanitizeChildEnv.
func IsDeniedChildEnvKey(key string) bool {
	upper := strings.ToUpper(strings.TrimSpace(key))
	if upper == "" {
		return false
	}
	if upper == "CUA_DRIVER_SOCKET" {
		return false
	}
	switch upper {
	case "CHATBOT_SIDEBAR_BROWSER_TOKEN",
		"CHATBOT_SIDEBAR_BROWSER_URL",
		"CHATBOT_CUA_DRIVER_BIN",
		"CHATBOT_CUA_DRIVER_SOCKET",
		"CHATBOT_CUA_DRIVER_STATE_FILE",
		"CHATBOT_DAEMON_TOKEN",
		"CHATBOT_TOKEN":
		return true
	}
	return strings.HasPrefix(upper, "CHATBOT_SIDEBAR_BROWSER_") ||
		strings.HasPrefix(upper, "CHATBOT_CUA_DRIVER_") ||
		strings.HasPrefix(upper, "CUA_DRIVER_")
}

// SanitizeChildEnv returns a copy of env with all denied daemon, sidebar
// browser bridge, and inherited CUA driver environment variables removed,
// preserving order and all other entries.
func SanitizeChildEnv(env []string) []string {
	if len(env) == 0 {
		return nil
	}
	out := make([]string, 0, len(env))
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		if IsDeniedChildEnvKey(key) || strings.EqualFold(strings.TrimSpace(key), "CUA_DRIVER_SOCKET") {
			continue
		}
		out = append(out, entry)
	}
	return out
}

// SanitizedEnviron returns os.Environ() with all denied daemon and sidebar
// browser bridge environment variables stripped.
func SanitizedEnviron() []string {
	return SanitizeChildEnv(os.Environ())
}
