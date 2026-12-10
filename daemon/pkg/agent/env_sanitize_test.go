package agent

import (
	"slices"
	"strings"
	"testing"
)

func TestSanitizeChildEnvStripsBridgeAndDaemonSecrets(t *testing.T) {
	t.Parallel()

	input := []string{
		"PATH=/usr/local/bin:/usr/bin",
		"HOME=/Users/tester",
		"PACHAT_SIDEBAR_BROWSER_TOKEN=secret-bridge-token",
		"PACHAT_SIDEBAR_BROWSER_URL=http://127.0.0.1:43210",
		"pachat_sidebar_browser_token=lowercase-secret",
		"PACHAT_SIDEBAR_BROWSER_EXTRA=future-secret",
		"PACHAT_DAEMON_TOKEN=secret-daemon-token",
		"PACHAT_TOKEN=pat_secret_token",
		"PACHAT_CLAUDE_PATH=/opt/bin/claude",
		"LANG=en_US.UTF-8",
	}

	got := SanitizeChildEnv(input)

	want := []string{
		"PATH=/usr/local/bin:/usr/bin",
		"HOME=/Users/tester",
		"PACHAT_CLAUDE_PATH=/opt/bin/claude",
		"LANG=en_US.UTF-8",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("SanitizeChildEnv() = %v, want %v", got, want)
	}
}

func TestSanitizedEnvironAndBuildEnvStripBridgeSecrets(t *testing.T) {
	t.Setenv("PACHAT_SIDEBAR_BROWSER_TOKEN", "top-secret-token")
	t.Setenv("PACHAT_SIDEBAR_BROWSER_URL", "http://127.0.0.1:51234")
	t.Setenv("PACHAT_DAEMON_TOKEN", "daemon-secret-token")
	t.Setenv("PACHAT_TOKEN", "pat_secret_env")
	t.Setenv("PACHAT_ENV_SANITIZE_KEEP", "keep-value")

	for _, tc := range []struct {
		name string
		env  []string
	}{
		{
			name: "SanitizedEnviron",
			env:  SanitizedEnviron(),
		},
		{
			name: "buildEnv_nil",
			env:  buildEnv(nil),
		},
		{
			name: "buildEnv_attempts_override",
			env: buildEnv(map[string]string{
				"PACHAT_SIDEBAR_BROWSER_TOKEN": "injected-secret",
				"PACHAT_SIDEBAR_BROWSER_URL":   "http://127.0.0.1:9999",
				"PACHAT_DAEMON_TOKEN":          "injected-daemon-secret",
				"CUSTOM_SAFE":                  "ok",
			}),
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var foundKeep bool
			for _, entry := range tc.env {
				key, val, _ := strings.Cut(entry, "=")
				if IsDeniedChildEnvKey(key) {
					t.Fatalf("denied env key %q leaked into %s", key, tc.name)
				}
				if key == "PACHAT_ENV_SANITIZE_KEEP" && val == "keep-value" {
					foundKeep = true
				}
			}
			if !foundKeep {
				t.Fatalf("expected PACHAT_ENV_SANITIZE_KEEP to be preserved in %s", tc.name)
			}
		})
	}
}

func TestSanitizeChildEnvEmpty(t *testing.T) {
	t.Parallel()

	if got := SanitizeChildEnv(nil); got != nil {
		t.Fatalf("SanitizeChildEnv(nil) = %v, want nil", got)
	}
	if got := SanitizeChildEnv([]string{}); got != nil {
		t.Fatalf("SanitizeChildEnv([]) = %v, want nil", got)
	}
}
