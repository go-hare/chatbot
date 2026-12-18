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
		"CHATBOT_SIDEBAR_BROWSER_TOKEN=secret-bridge-token",
		"CHATBOT_SIDEBAR_BROWSER_URL=http://127.0.0.1:43210",
		"chatbot_sidebar_browser_token=lowercase-secret",
		"CHATBOT_SIDEBAR_BROWSER_EXTRA=future-secret",
		"CHATBOT_CUA_DRIVER_BIN=/Applications/ChatBot.app/Contents/Resources/bin/cua-driver",
		"CHATBOT_CUA_DRIVER_SOCKET=/tmp/chatbot-cua-driver-501.sock",
		"CHATBOT_CUA_DRIVER_STATE_FILE=/tmp/cua-driver-state.json",
		"chatbot_cua_driver_extra=secret",
		"CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS=1",
		"CUA_DRIVER_EMBEDDED=1",
		"cua_driver_custom=secret",
		"CUA_DRIVER_SOCKET=/tmp/host-leaked.sock",
		"CHATBOT_DAEMON_TOKEN=secret-daemon-token",
		"CHATBOT_TOKEN=pat_secret_token",
		"CHATBOT_CLAUDE_PATH=/opt/bin/claude",
		"LANG=en_US.UTF-8",
	}

	got := SanitizeChildEnv(input)

	want := []string{
		"PATH=/usr/local/bin:/usr/bin",
		"HOME=/Users/tester",
		"CHATBOT_CLAUDE_PATH=/opt/bin/claude",
		"LANG=en_US.UTF-8",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("SanitizeChildEnv() = %v, want %v", got, want)
	}
}

func TestSanitizedEnvironAndBuildEnvStripBridgeSecrets(t *testing.T) {
	t.Setenv("CHATBOT_SIDEBAR_BROWSER_TOKEN", "top-secret-token")
	t.Setenv("CHATBOT_SIDEBAR_BROWSER_URL", "http://127.0.0.1:51234")
	t.Setenv("CHATBOT_DAEMON_TOKEN", "daemon-secret-token")
	t.Setenv("CHATBOT_TOKEN", "pat_secret_env")
	t.Setenv("CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS", "1")
	t.Setenv("CUA_DRIVER_SOCKET", "/tmp/host-leaked.sock")
	t.Setenv("UNRELATED_ENV_SANITIZE_KEEP", "keep-value")

	for _, tc := range []struct {
		name              string
		env               []string
		wantExplicitSock  string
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
				"CHATBOT_SIDEBAR_BROWSER_TOKEN":           "injected-secret",
				"CHATBOT_SIDEBAR_BROWSER_URL":             "http://127.0.0.1:9999",
				"CHATBOT_DAEMON_TOKEN":                    "injected-daemon-secret",
				"CHATBOT_CUA_DRIVER_STATE_FILE":           "/tmp/state.json",
				"CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS": "1",
				"CUA_DRIVER_SOCKET":                       "/tmp/owner-explicit.sock",
				"CUSTOM_SAFE":                             "ok",
			}),
			wantExplicitSock: "/tmp/owner-explicit.sock",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var foundKeep bool
			var gotSock string
			for _, entry := range tc.env {
				key, val, _ := strings.Cut(entry, "=")
				if IsDeniedChildEnvKey(key) {
					t.Fatalf("denied env key %q leaked into %s", key, tc.name)
				}
				if strings.EqualFold(key, "CUA_DRIVER_SOCKET") {
					gotSock = val
				}
				if key == "UNRELATED_ENV_SANITIZE_KEEP" && val == "keep-value" {
					foundKeep = true
				}
			}
			if gotSock != tc.wantExplicitSock {
				t.Fatalf("CUA_DRIVER_SOCKET in %s = %q, want %q", tc.name, gotSock, tc.wantExplicitSock)
			}
			if !foundKeep {
				t.Fatalf("expected UNRELATED_ENV_SANITIZE_KEEP to be preserved in %s", tc.name)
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
