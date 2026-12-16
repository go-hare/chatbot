package daemon

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/pelletier/go-toml/v2"
)

func parsedCodexShellEnvPolicy(t *testing.T, content string) codexShellEnvironmentPolicy {
	t.Helper()
	var parsed struct {
		Policy codexShellEnvironmentPolicy `toml:"shell_environment_policy"`
	}
	if err := toml.Unmarshal([]byte(content), &parsed); err != nil {
		t.Fatalf("parse generated config.toml: %v\n---\n%s", err, content)
	}
	return parsed.Policy
}

func TestCodexShellEnvAllowlistAllowsSafeInheritedAndAuthorizedCustomSecrets(t *testing.T) {
	t.Parallel()

	inherited := []string{
		"PATH=/usr/bin",
		"SystemRoot=C:\\Windows",
		"COMSPEC=C:\\Windows\\System32\\cmd.exe",
		"LANG=en_US.UTF-8",
		"HTTPS_PROXY=http://proxy.example",
		"SSL_CERT_FILE=/etc/ssl/cert.pem",
		"OPENAI_API_KEY=host-secret",
		"GH_TOKEN=host-secret",
		"AWS_SECRET_ACCESS_KEY=host-secret",
		"CHATBOT_TOKEN=daemon-secret",
		"CHATBOT_DAEMON_TOKEN=daemon-secret",
		"CHATBOT_SIDEBAR_BROWSER_TOKEN=bridge-secret",
		"CHATBOT_SIDEBAR_BROWSER_URL=http://127.0.0.1:9999",
		"CHATBOT_CUA_DRIVER_BIN=/opt/cua-driver",
		"CHATBOT_CUA_DRIVER_SOCKET=/tmp/cua.sock",
		"CHATBOT_SERVER_URL=https://wrong.example",
	}
	explicit := map[string]string{
		"GITHUB_TOKEN":                  "ghp_owner_token",
		"AWS_SECRET_ACCESS_KEY":         "aws_owner_secret",
		"ANTHROPIC_API_KEY":             "sk_owner_key",
		"CUSTOM_FLAG":                   "enabled",
		"CUA_DRIVER_SOCKET":             "/tmp/owner-cua.sock",
		"UNAUTHORIZED_TOKEN":            "must-not-pass",
		"CHATBOT_TOKEN":                 "blocked-even-if-authorized",
		"CHATBOT_DAEMON_TOKEN":          "blocked-even-if-authorized",
		"CHATBOT_SIDEBAR_BROWSER_TOKEN": "blocked-even-if-authorized",
		"CHATBOT_CUA_DRIVER_SOCKET":     "blocked-even-if-authorized",
	}
	authorizedExplicit := []string{
		"github_token", // Case-insensitive authorization match.
		"AWS_SECRET_ACCESS_KEY",
		"ANTHROPIC_API_KEY",
		"OPENAI_API_KEY", // Authorization alone cannot expose an inherited-only host secret.
		"CHATBOT_TOKEN",
		"CHATBOT_DAEMON_TOKEN",
		"CHATBOT_SIDEBAR_BROWSER_TOKEN",
		"CHATBOT_CUA_DRIVER_SOCKET",
	}

	got := codexShellEnvAllowlist(inherited, explicit, authorizedExplicit)
	want := []string{
		"ANTHROPIC_API_KEY",
		"AWS_SECRET_ACCESS_KEY",
		"COMSPEC",
		"CUA_DRIVER_SOCKET",
		"CUSTOM_FLAG",
		"GITHUB_TOKEN",
		"HTTPS_PROXY",
		"LANG",
		"PATH",
		"SSL_CERT_FILE",
		"SystemRoot",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("codexShellEnvAllowlist() = %#v, want %#v", got, want)
	}
}

func TestEnsureCodexShellEnvironmentPolicyReplacesAllLegalPolicyForms(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	tests := []struct {
		name     string
		existing string
		kept     []string
		removed  []string
	}{
		{
			name: "root dotted multiline arrays",
			existing: `# keep root comment
model = "gpt-5.4"
shell_environment_policy.inherit = "none"
shell_environment_policy.include_only = [
  "PATH", # old item comment
  "HOME",
]
shell_environment_policy.exclude = [
  "AWS_*",
]

[features]
foo = true
`,
			kept:    []string{"# keep root comment", `model = "gpt-5.4"`, "[features]", "foo = true"},
			removed: []string{"old item comment", `"AWS_*"`},
		},
		{
			name: "quoted table and comments",
			existing: `model = "gpt-5.4"

["shell_environment_policy"] # legal quoted table
# policy-local comment remains harmless
inherit = "none"
include_only = [
  "PATH",
  "HOME",
]
set = { FOO = "bar", CHATBOT_TOKEN = "stale" }

[features]
# keep feature comment
foo = true
`,
			kept:    []string{`model = "gpt-5.4"`, "# policy-local comment remains harmless", "# keep feature comment", "[features]", "foo = true"},
			removed: []string{"legal quoted table", `FOO = "bar"`, `CHATBOT_TOKEN = "stale"`},
		},
		{
			name: "inline root and profile policies",
			existing: `shell_environment_policy = { inherit = "none", include_only = ["PATH"] }

[profiles.work]
model = "gpt-5.4"
shell_environment_policy = { inherit = "core", exclude = ["AWS_*"] }

[features]
foo = true

[tools]
shell_environment_policy = "unrelated key with the same name"
`,
			kept:    []string{"[profiles.work]", `model = "gpt-5.4"`, "[features]", "foo = true", "[tools]", `shell_environment_policy = "unrelated key with the same name"`},
			removed: []string{`inherit = "none"`, `inherit = "core"`, `"AWS_*"`},
		},
		{
			name: "nested profile policy tables",
			existing: `[profiles.work]
model = "gpt-5.4"

[profiles.work.shell_environment_policy]
include_only = [
  "PATH",
]

[profiles.work.shell_environment_policy.set]
FOO = "bar"

[features]
foo = true
`,
			kept:    []string{"[profiles.work]", `model = "gpt-5.4"`, "[features]", "foo = true"},
			removed: []string{"[profiles.work.shell_environment_policy]", "[profiles.work.shell_environment_policy.set]", `FOO = "bar"`},
		},
	}

	includeOnly := []string{"AWS_SECRET_ACCESS_KEY", "CUSTOM_FLAG", "GITHUB_TOKEN", "PATH", "SystemRoot"}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			configPath := filepath.Join(t.TempDir(), "config.toml")
			if err := os.WriteFile(configPath, []byte(tt.existing), 0o600); err != nil {
				t.Fatalf("write config.toml: %v", err)
			}

			if err := ensureCodexShellEnvironmentPolicy(configPath, includeOnly, logger); err != nil {
				t.Fatalf("ensureCodexShellEnvironmentPolicy: %v", err)
			}
			data, err := os.ReadFile(configPath)
			if err != nil {
				t.Fatalf("read config.toml: %v", err)
			}
			s := string(data)
			assertValidCodexTOML(t, s)
			for _, want := range tt.kept {
				if !strings.Contains(s, want) {
					t.Errorf("lost unrelated content %q:\n%s", want, s)
				}
			}
			for _, unwanted := range tt.removed {
				if strings.Contains(s, unwanted) {
					t.Errorf("stale policy content %q remains:\n%s", unwanted, s)
				}
			}
			if n := strings.Count(s, "[shell_environment_policy]"); n != 1 {
				t.Fatalf("expected exactly one managed policy table, got %d:\n%s", n, s)
			}
			policy := parsedCodexShellEnvPolicy(t, s)
			if policy.Inherit != "all" || !policy.IgnoreDefaultExcludes {
				t.Fatalf("unexpected managed policy: %#v", policy)
			}
			if !reflect.DeepEqual(policy.IncludeOnly, includeOnly) {
				t.Fatalf("include_only = %#v, want %#v", policy.IncludeOnly, includeOnly)
			}
		})
	}
}

func TestEnsureCodexShellEnvironmentPolicyRejectsInvalidInputWithoutWriting(t *testing.T) {
	t.Parallel()

	configPath := filepath.Join(t.TempDir(), "config.toml")
	existing := []byte("model = [\n")
	if err := os.WriteFile(configPath, existing, 0o600); err != nil {
		t.Fatalf("write config.toml: %v", err)
	}
	if err := ensureCodexShellEnvironmentPolicy(configPath, []string{"GITHUB_TOKEN", "PATH"}, nil); err == nil {
		t.Fatal("expected malformed input to fail")
	}
	got, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatalf("read config.toml: %v", err)
	}
	if !reflect.DeepEqual(got, existing) {
		t.Fatalf("invalid input was modified: got %q, want %q", got, existing)
	}
}

func TestEnsureCodexShellEnvironmentPolicyIsIdempotent(t *testing.T) {
	t.Parallel()

	configPath := filepath.Join(t.TempDir(), "config.toml")
	includeOnly := []string{"GITHUB_TOKEN", "PATH"}

	for i := 0; i < 3; i++ {
		if err := ensureCodexShellEnvironmentPolicy(configPath, includeOnly, nil); err != nil {
			t.Fatalf("pass %d: %v", i, err)
		}
	}

	data, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatalf("read config.toml: %v", err)
	}
	s := string(data)
	assertValidCodexTOML(t, s)
	if n := strings.Count(s, chatbotShellEnvBeginMarker); n != 1 {
		t.Fatalf("expected exactly one managed block, got %d:\n%s", n, s)
	}
}
