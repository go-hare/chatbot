package agent

import (
	"os"
	"strings"
)

// IsDeniedChildEnvKey reports whether an environment variable carries internal
// daemon or Electron sidebar browser bridge credentials that must never be
// inherited by or injected into spawned agent CLIs or their child processes.
func IsDeniedChildEnvKey(key string) bool {
	upper := strings.ToUpper(strings.TrimSpace(key))
	if upper == "" {
		return false
	}
	switch upper {
	case "CHATBOT_SIDEBAR_BROWSER_TOKEN",
		"CHATBOT_SIDEBAR_BROWSER_URL",
		"CHATBOT_CUA_DRIVER_BIN",
		"CHATBOT_CUA_DRIVER_SOCKET",
		"CHATBOT_DAEMON_TOKEN",
		"CHATBOT_TOKEN":
		return true
	}
	return strings.HasPrefix(upper, "CHATBOT_SIDEBAR_BROWSER_") ||
		strings.HasPrefix(upper, "CHATBOT_CUA_DRIVER_")
}

// SanitizeChildEnv returns a copy of env with all denied daemon and sidebar
// browser bridge environment variables removed, preserving order and all other
// entries.
func SanitizeChildEnv(env []string) []string {
	if len(env) == 0 {
		return nil
	}
	out := make([]string, 0, len(env))
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		if IsDeniedChildEnvKey(key) {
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
