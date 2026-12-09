package daemon

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestSaveAndResolveConfigPrecedence(t *testing.T) {
	home := t.TempDir()
	t.Setenv("PACHAT_DAEMON_HOME", home)
	t.Setenv("PACHAT_SERVER_URL", "")
	t.Setenv("PACHAT_TOKEN", "")
	t.Setenv("PACHAT_WORKDIR", "")

	err := SaveConfig(SavedConfig{
		ServerURL: "http://127.0.0.1:7900/",
		Token:     "pat_saved_123",
		DaemonID:  "daemon-test-1",
		Workdir:   home,
		Agents:    []string{"claude", "codex"},
	})
	if err != nil {
		t.Fatalf("SaveConfig: %v", err)
	}

	cfgPath := filepath.Join(home, "config.json")
	info, err := os.Stat(cfgPath)
	if err != nil {
		t.Fatalf("stat config.json: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("config.json perm = %o, want 0600", info.Mode().Perm())
	}

	// Saved config baseline
	resolved, err := ResolveConfig(ConfigOverrides{})
	if err != nil {
		t.Fatalf("ResolveConfig(baseline): %v", err)
	}
	if resolved.ServerURL != "http://127.0.0.1:7900" {
		t.Fatalf("ServerURL = %q, want trimmed URL", resolved.ServerURL)
	}
	if resolved.Token != "pat_saved_123" || resolved.DaemonID != "daemon-test-1" {
		t.Fatalf("unexpected resolved config: %+v", resolved)
	}

	// Env overrides saved config
	t.Setenv("PACHAT_SERVER_URL", "https://env.example.com/")
	t.Setenv("PACHAT_TOKEN", "pat_env_456")
	resolvedEnv, err := ResolveConfig(ConfigOverrides{})
	if err != nil {
		t.Fatalf("ResolveConfig(env): %v", err)
	}
	if resolvedEnv.ServerURL != "https://env.example.com" || resolvedEnv.Token != "pat_env_456" {
		t.Fatalf("env override failed: %+v", resolvedEnv)
	}

	// CLI flags override env
	resolvedCLI, err := ResolveConfig(ConfigOverrides{
		ServerURL: "http://cli.local:8080/",
		Token:     "pat_cli_789",
		Agents:    []string{"claude,opencode"},
	})
	if err != nil {
		t.Fatalf("ResolveConfig(cli): %v", err)
	}
	if resolvedCLI.ServerURL != "http://cli.local:8080" || resolvedCLI.Token != "pat_cli_789" {
		t.Fatalf("cli override failed: %+v", resolvedCLI)
	}
	if len(resolvedCLI.Agents) != 2 || resolvedCLI.Agents[0] != "claude" || resolvedCLI.Agents[1] != "opencode" {
		t.Fatalf("Agents = %v, want [claude opencode]", resolvedCLI.Agents)
	}
}
