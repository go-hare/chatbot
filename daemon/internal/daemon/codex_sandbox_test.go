package daemon

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pelletier/go-toml/v2"
)

func assertValidCodexTOML(t *testing.T, content string) map[string]any {
	t.Helper()
	var parsed map[string]any
	if err := toml.Unmarshal([]byte(content), &parsed); err != nil {
		t.Fatalf("invalid TOML: %v\n---\n%s", err, content)
	}
	return parsed
}

func TestCodexSandboxPolicyForPlatforms(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		goos     string
		version  string
		winState windowsSandboxConfig
		wantMode string
		wantNet  bool
	}{
		{
			name:     "darwin falls back to danger-full-access for seatbelt DNS bug",
			goos:     "darwin",
			version:  "0.146.0",
			wantMode: "danger-full-access",
			wantNet:  false,
		},
		{
			name:     "darwin unknown version falls back to danger-full-access",
			goos:     "darwin",
			version:  "",
			wantMode: "danger-full-access",
			wantNet:  false,
		},
		{
			name:     "linux uses danger-full-access",
			goos:     "linux",
			version:  "0.146.0",
			wantMode: "danger-full-access",
			wantNet:  false,
		},
		{
			name:     "windows absent native sandbox uses danger-full-access",
			goos:     "windows",
			version:  "0.146.0",
			winState: windowsSandboxAbsent,
			wantMode: "danger-full-access",
			wantNet:  false,
		},
		{
			name:     "windows native sandbox keeps workspace-write with network",
			goos:     "windows",
			version:  "0.146.0",
			winState: windowsSandboxNative,
			wantMode: "workspace-write",
			wantNet:  true,
		},
		{
			name:     "windows undecidable config fails closed to workspace-write",
			goos:     "windows",
			version:  "0.146.0",
			winState: windowsSandboxUndecidable,
			wantMode: "workspace-write",
			wantNet:  true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got := codexSandboxPolicyForConfig(tt.goos, tt.version, tt.winState)
			if got.Mode != tt.wantMode || got.NetworkAccess != tt.wantNet {
				t.Fatalf("codexSandboxPolicyForConfig(%q, %q, %v) = {Mode:%q, NetworkAccess:%t}, want {Mode:%q, NetworkAccess:%t}",
					tt.goos, tt.version, tt.winState, got.Mode, got.NetworkAccess, tt.wantMode, tt.wantNet)
			}
		})
	}
}

func TestWindowsSandboxDetectionFromConfigAndArgs(t *testing.T) {
	t.Parallel()

	if got := windowsSandboxFromConfig(`model = "gpt-5.4"`); got != windowsSandboxAbsent {
		t.Fatalf("absent config = %v, want absent", got)
	}
	if got := windowsSandboxFromConfig("[windows]\nsandbox = \"unelevated\"\n"); got != windowsSandboxNative {
		t.Fatalf("unelevated config = %v, want native", got)
	}
	if got := windowsSandboxFromConfig("windows.sandbox = \"elevated\"\n"); got != windowsSandboxNative {
		t.Fatalf("elevated dotted config = %v, want native", got)
	}
	if got := windowsSandboxFromConfig("[windows]\nsandbox = \"legacy\"\n"); got != windowsSandboxUndecidable {
		t.Fatalf("invalid value config = %v, want undecidable", got)
	}
	if got := windowsSandboxFromConfig("model = [\n"); got != windowsSandboxUndecidable {
		t.Fatalf("malformed toml = %v, want undecidable", got)
	}

	// CLI overrides: inline, two-token, last-wins, and invalid value fail-closed.
	if got := windowsSandboxFromCustomArgs([]string{"-c", "model=gpt-5.4"}); got != windowsSandboxAbsent {
		t.Fatalf("unrelated args = %v, want absent", got)
	}
	if got := windowsSandboxFromCustomArgs([]string{"-c", `windows.sandbox="unelevated"`}); got != windowsSandboxNative {
		t.Fatalf("two-token -c = %v, want native", got)
	}
	if got := windowsSandboxFromCustomArgs([]string{"--config=windows.sandbox=elevated"}); got != windowsSandboxNative {
		t.Fatalf("inline --config = %v, want native", got)
	}
	if got := windowsSandboxFromCustomArgs([]string{"-c", "windows.sandbox=bogus"}); got != windowsSandboxUndecidable {
		t.Fatalf("invalid -c value = %v, want undecidable", got)
	}
	if got := windowsSandboxFromCustomArgs([]string{"-c", "windows.sandbox=bogus", "-c", "windows.sandbox=unelevated"}); got != windowsSandboxNative {
		t.Fatalf("last-wins -c = %v, want native", got)
	}

	// Sync error or missing copy when shared config exists must fail closed.
	dir := t.TempDir()
	missingCopy := filepath.Join(dir, "config.toml")
	if got := resolveWindowsSandboxState(missingCopy, errors.New("io error"), sharedConfigAbsent, nil, nil); got != windowsSandboxUndecidable {
		t.Fatalf("sync error = %v, want undecidable", got)
	}
	if got := resolveWindowsSandboxState(missingCopy, nil, sharedConfigPresent, nil, nil); got != windowsSandboxUndecidable {
		t.Fatalf("missing copy with present shared config = %v, want undecidable", got)
	}
	if got := resolveWindowsSandboxState(missingCopy, nil, sharedConfigAbsent, nil, nil); got != windowsSandboxAbsent {
		t.Fatalf("missing copy with absent shared config = %v, want absent", got)
	}
}

func TestEnsureCodexSandboxModeHoistsBlockPreservesProfilesAndIsIdempotent(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.toml")
	initial := strings.Join([]string{
		`sandbox_mode = "read-only"`,
		`model = "gpt-5.4"`,
		``,
		`[sandbox_workspace_write]`,
		`network_access = false`,
		``,
		`[profiles.custom]`,
		`sandbox_mode = "read-only"`,
		`model = "o3"`,
		``,
	}, "\n")
	if err := os.WriteFile(cfgPath, []byte(initial), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := ensureCodexSandboxMode(cfgPath, "darwin", "0.146.0", windowsSandboxAbsent, nil); err != nil {
		t.Fatalf("ensureCodexSandboxMode: %v", err)
	}

	firstBytes, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	first := string(firstBytes)
	parsed := assertValidCodexTOML(t, first)

	if !strings.HasPrefix(first, chatbotSandboxBeginMarker+"\n") {
		t.Fatalf("expected managed sandbox block hoisted to top of file:\n%s", first)
	}
	if !strings.Contains(first, chatbotSandboxEndMarker) {
		t.Fatalf("expected end marker in config.toml:\n%s", first)
	}
	if got := parsed["sandbox_mode"]; got != "danger-full-access" {
		t.Fatalf("root sandbox_mode = %v, want danger-full-access", got)
	}
	if got := parsed["model"]; got != "gpt-5.4" {
		t.Fatalf("root model = %v, want gpt-5.4", got)
	}
	profiles, ok := parsed["profiles"].(map[string]any)
	if !ok {
		t.Fatalf("profiles section lost:\n%s", first)
	}
	custom, ok := profiles["custom"].(map[string]any)
	if !ok || custom["sandbox_mode"] != "read-only" {
		t.Fatalf("expected [profiles.custom] sandbox_mode preserved, got %#v\n%s", profiles, first)
	}

	// Idempotent rerun produces byte-identical output.
	if err := ensureCodexSandboxMode(cfgPath, "darwin", "0.146.0", windowsSandboxAbsent, nil); err != nil {
		t.Fatalf("second ensureCodexSandboxMode: %v", err)
	}
	secondBytes, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(secondBytes) != first {
		t.Fatalf("expected idempotent config.toml, diff:\n%s\n---\n%s", first, string(secondBytes))
	}

	// Switching to Windows native sandbox rewrites the managed block cleanly.
	if err := ensureCodexSandboxMode(cfgPath, "windows", "0.146.0", windowsSandboxNative, nil); err != nil {
		t.Fatalf("windows native ensureCodexSandboxMode: %v", err)
	}
	winBytes, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	winParsed := assertValidCodexTOML(t, string(winBytes))
	if winParsed["sandbox_mode"] != "workspace-write" {
		t.Fatalf("windows native sandbox_mode = %v, want workspace-write", winParsed["sandbox_mode"])
	}
	sww, ok := winParsed["sandbox_workspace_write"].(map[string]any)
	if !ok || sww["network_access"] != true {
		t.Fatalf("expected sandbox_workspace_write.network_access = true, got %#v", winParsed["sandbox_workspace_write"])
	}
}
