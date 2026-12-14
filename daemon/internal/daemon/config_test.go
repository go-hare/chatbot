package daemon

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestSaveAndResolveConfigPrecedence(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CHATBOT_DAEMON_HOME", home)
	t.Setenv("CHATBOT_DAEMON_CONFIG", "")
	t.Setenv("CHATBOT_SERVER_URL", "")
	t.Setenv("CHATBOT_TOKEN", "")
	t.Setenv("CHATBOT_WORKDIR", "")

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
	wantSessionsPath := filepath.Join(home, "sessions.json")
	if resolved.SessionsPath != wantSessionsPath {
		t.Fatalf("SessionsPath = %q, want %q", resolved.SessionsPath, wantSessionsPath)
	}

	// Env overrides saved config
	t.Setenv("CHATBOT_SERVER_URL", "https://env.example.com/")
	t.Setenv("CHATBOT_TOKEN", "pat_env_456")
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

func TestLoadSavedConfigMigratesLegacyConfig(t *testing.T) {
	fakeHome := t.TempDir()
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)
	t.Setenv("CHATBOT_DAEMON_HOME", "")
	t.Setenv("CHATBOT_DAEMON_CONFIG", "")

	legacyDir := filepath.Join(fakeHome, ".pachat-daemon")
	if err := os.MkdirAll(legacyDir, 0o700); err != nil {
		t.Fatalf("mkdir legacy dir: %v", err)
	}
	legacyJSON := `{"serverUrl":"http://127.0.0.1:7900","token":"pat_legacy_keep","daemonId":"daemon-legacy-1"}` + "\n"
	if err := os.WriteFile(filepath.Join(legacyDir, "config.json"), []byte(legacyJSON), 0o600); err != nil {
		t.Fatalf("write legacy config: %v", err)
	}

	loaded, err := LoadSavedConfig()
	if err != nil {
		t.Fatalf("LoadSavedConfig migration: %v", err)
	}
	if loaded.ServerURL != "http://127.0.0.1:7900" || loaded.Token != "pat_legacy_keep" || loaded.DaemonID != "daemon-legacy-1" {
		t.Fatalf("unexpected migrated config: %+v", loaded)
	}

	newDir := filepath.Join(fakeHome, ".chatbot-daemon")
	newPath := filepath.Join(newDir, "config.json")
	dirInfo, err := os.Stat(newDir)
	if err != nil {
		t.Fatalf("stat migrated dir: %v", err)
	}
	fileInfo, err := os.Stat(newPath)
	if err != nil {
		t.Fatalf("stat migrated config: %v", err)
	}
	if runtime.GOOS != "windows" {
		if dirInfo.Mode().Perm() != 0o700 {
			t.Fatalf("migrated dir perm = %o, want 0700", dirInfo.Mode().Perm())
		}
		if fileInfo.Mode().Perm() != 0o600 {
			t.Fatalf("migrated config perm = %o, want 0600", fileInfo.Mode().Perm())
		}
	}

	// Updating the new config must take precedence and never be overwritten by legacy config.
	if err := SaveConfig(SavedConfig{
		ServerURL: "https://new.example.com",
		Token:     "pat_new_999",
		DaemonID:  "daemon-new-2",
	}); err != nil {
		t.Fatalf("SaveConfig(new): %v", err)
	}
	reloaded, err := LoadSavedConfig()
	if err != nil {
		t.Fatalf("LoadSavedConfig(reloaded): %v", err)
	}
	if reloaded.Token != "pat_new_999" || reloaded.DaemonID != "daemon-new-2" {
		t.Fatalf("expected new config to take precedence, got %+v", reloaded)
	}

	// Explicit CHATBOT_DAEMON_HOME or CHATBOT_DAEMON_CONFIG must NOT trigger legacy migration.
	isolatedHome := t.TempDir()
	t.Setenv("CHATBOT_DAEMON_HOME", isolatedHome)
	isolated, err := LoadSavedConfig()
	if err != nil {
		t.Fatalf("LoadSavedConfig(isolated home): %v", err)
	}
	if isolated.Token != "" {
		t.Fatalf("expected empty config for explicit CHATBOT_DAEMON_HOME, got %+v", isolated)
	}

	t.Setenv("CHATBOT_DAEMON_HOME", "")
	t.Setenv("CHATBOT_DAEMON_CONFIG", filepath.Join(t.TempDir(), "custom.json"))
	isolatedCfg, err := LoadSavedConfig()
	if err != nil {
		t.Fatalf("LoadSavedConfig(isolated config): %v", err)
	}
	if isolatedCfg.Token != "" {
		t.Fatalf("expected empty config for explicit CHATBOT_DAEMON_CONFIG, got %+v", isolatedCfg)
	}
}
