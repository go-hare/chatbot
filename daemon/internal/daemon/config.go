package daemon

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	DefaultDaemonVersion      = "0.1.0"
	DefaultMaxConcurrency     = 20
	DefaultPollInterval       = 15 * time.Second
	DefaultHeartbeatInterval  = 20 * time.Second
	DefaultEventFlushInterval = 150 * time.Millisecond
	DefaultIdleWatchdog       = 15 * time.Minute
	DefaultToolWatchdog       = 30 * time.Minute
)

// SavedConfig is persisted to ~/.chatbot-daemon/config.json with mode 0600.
type SavedConfig struct {
	ServerURL string   `json:"serverUrl"`
	Token     string   `json:"token"`
	DaemonID  string   `json:"daemonId"`
	Workdir   string   `json:"workdir,omitempty"`
	Agents    []string `json:"agents,omitempty"`
}

// ConfigOverrides carries explicit CLI flag overrides over saved config and env vars.
type ConfigOverrides struct {
	ServerURL      string
	Token          string
	Workdir        string
	Agents         []string
	MaxConcurrency int
}

// Config is the resolved runtime configuration for a Daemon instance.
type Config struct {
	ServerURL          string
	Token              string
	DaemonID           string
	Workdir            string
	SessionsPath       string
	TerminalReportDir  string
	Agents             []string
	DaemonVersion      string
	MaxConcurrency     int
	PollInterval       time.Duration
	HeartbeatInterval  time.Duration
	EventFlushInterval time.Duration
	IdleWatchdog       time.Duration
	ToolWatchdog       time.Duration
}

// ConfigDir returns the directory holding daemon config and state (~/.chatbot-daemon).
// CHATBOT_DAEMON_HOME overrides the directory for tests and isolated runs.
func ConfigDir() (string, error) {
	if override := strings.TrimSpace(os.Getenv("CHATBOT_DAEMON_HOME")); override != "" {
		return override, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve home dir: %w", err)
	}
	return filepath.Join(home, ".chatbot-daemon"), nil
}

// ConfigPath returns the path to ~/.chatbot-daemon/config.json.
// CHATBOT_DAEMON_CONFIG overrides the exact config file path.
func ConfigPath() (string, error) {
	if override := strings.TrimSpace(os.Getenv("CHATBOT_DAEMON_CONFIG")); override != "" {
		return override, nil
	}
	dir, err := ConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "config.json"), nil
}

// DefaultSessionsPath returns the path to ~/.chatbot-daemon/sessions.json.
func DefaultSessionsPath() (string, error) {
	dir, err := ConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "sessions.json"), nil
}

// LoadSavedConfig reads ~/.chatbot-daemon/config.json. When no explicit config
// path or home override is set and the default file does not exist, it migrates
// an existing legacy ~/.pachat-daemon/config.json into place with mode 0600.
// Missing config returns zero value and nil error.
func LoadSavedConfig() (SavedConfig, error) {
	path, err := ConfigPath()
	if err != nil {
		return SavedConfig{}, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return loadOrMigrateLegacyConfig(path)
		}
		return SavedConfig{}, fmt.Errorf("read config %s: %w", path, err)
	}
	var cfg SavedConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return SavedConfig{}, fmt.Errorf("parse config %s: %w", path, err)
	}
	return cfg, nil
}

func loadOrMigrateLegacyConfig(destPath string) (SavedConfig, error) {
	if strings.TrimSpace(os.Getenv("CHATBOT_DAEMON_CONFIG")) != "" ||
		strings.TrimSpace(os.Getenv("CHATBOT_DAEMON_HOME")) != "" {
		return SavedConfig{}, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return SavedConfig{}, nil
	}
	legacyPath := filepath.Join(home, ".pachat-daemon", "config.json")
	raw, err := os.ReadFile(legacyPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return SavedConfig{}, nil
		}
		return SavedConfig{}, fmt.Errorf("read legacy config %s: %w", legacyPath, err)
	}
	var cfg SavedConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return SavedConfig{}, fmt.Errorf("parse legacy config %s: %w", legacyPath, err)
	}
	if err := writeConfigAtomic(destPath, raw); err != nil {
		return SavedConfig{}, fmt.Errorf("migrate legacy config to %s: %w", destPath, err)
	}
	return cfg, nil
}

// SaveConfig atomically writes ~/.chatbot-daemon/config.json with 0600 permissions.
func SaveConfig(cfg SavedConfig) error {
	path, err := ConfigPath()
	if err != nil {
		return err
	}
	if strings.TrimSpace(cfg.DaemonID) == "" {
		cfg.DaemonID = GenerateDaemonID()
	}
	cfg.ServerURL = strings.TrimRight(strings.TrimSpace(cfg.ServerURL), "/")
	cfg.Token = strings.TrimSpace(cfg.Token)
	cfg.Workdir = strings.TrimSpace(cfg.Workdir)

	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return fmt.Errorf("encode config: %w", err)
	}
	data = append(data, '\n')
	return writeConfigAtomic(path, data)
}

func writeConfigAtomic(path string, data []byte) error {
	if fi, err := os.Lstat(path); err == nil && fi.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("refusing to overwrite symlink %s", path)
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create config dir %s: %w", dir, err)
	}
	tmpFile, err := os.CreateTemp(dir, ".config-*.tmp")
	if err != nil {
		return fmt.Errorf("create temp config: %w", err)
	}
	tmp := tmpFile.Name()
	cleanup := func() {
		_ = os.Remove(tmp)
	}
	if err := tmpFile.Chmod(0o600); err != nil {
		_ = tmpFile.Close()
		cleanup()
		return fmt.Errorf("chmod temp config: %w", err)
	}
	if _, err := tmpFile.Write(data); err != nil {
		_ = tmpFile.Close()
		cleanup()
		return fmt.Errorf("write temp config: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		cleanup()
		return fmt.Errorf("sync temp config: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		cleanup()
		return fmt.Errorf("close temp config: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		cleanup()
		return fmt.Errorf("commit config: %w", err)
	}
	_ = syncTerminalReportDir(dir)
	return nil
}

// ResolveConfig merges saved config, environment overrides, and CLI flags.
// Precedence: CLI flags > env vars (CHATBOT_SERVER_URL, CHATBOT_TOKEN, CHATBOT_WORKDIR / CHATBOT_DAEMON_WORKDIR) > config.json.
func ResolveConfig(overrides ConfigOverrides) (Config, error) {
	saved, err := LoadSavedConfig()
	if err != nil {
		return Config{}, err
	}

	serverURL := saved.ServerURL
	if v := strings.TrimSpace(os.Getenv("CHATBOT_SERVER_URL")); v != "" {
		serverURL = v
	}
	if v := strings.TrimSpace(overrides.ServerURL); v != "" {
		serverURL = v
	}
	serverURL = strings.TrimRight(strings.TrimSpace(serverURL), "/")

	token := saved.Token
	if v := strings.TrimSpace(os.Getenv("CHATBOT_TOKEN")); v != "" {
		token = v
	}
	if v := strings.TrimSpace(overrides.Token); v != "" {
		token = v
	}

	explicitWorkdir := false
	workdir := strings.TrimSpace(saved.Workdir)
	if workdir != "" {
		explicitWorkdir = true
	}
	if v := strings.TrimSpace(os.Getenv("CHATBOT_DAEMON_WORKDIR")); v != "" {
		workdir = v
		explicitWorkdir = true
	}
	if v := strings.TrimSpace(os.Getenv("CHATBOT_WORKDIR")); v != "" {
		workdir = v
		explicitWorkdir = true
	}
	if v := strings.TrimSpace(overrides.Workdir); v != "" {
		workdir = v
		explicitWorkdir = true
	}

	if explicitWorkdir {
		safeDir, safeErr := ValidateSafeWorkdir(workdir)
		if safeErr != nil {
			return Config{}, fmt.Errorf("invalid workdir %q: %w", workdir, safeErr)
		}
		workdir = safeDir
	} else {
		var resolvedWorkdir string
		if cwd, cwdErr := os.Getwd(); cwdErr == nil {
			if safeDir, safeErr := ValidateSafeWorkdir(cwd); safeErr == nil {
				resolvedWorkdir = safeDir
			}
		}
		if resolvedWorkdir == "" {
			defaultDir := DefaultSafeWorkdir()
			if mkErr := os.MkdirAll(defaultDir, 0o755); mkErr != nil {
				return Config{}, fmt.Errorf("create default safe workdir %q: %w", defaultDir, mkErr)
			}
			safeDir, safeErr := ValidateSafeWorkdir(defaultDir)
			if safeErr != nil {
				return Config{}, fmt.Errorf("default workdir %q failed validation: %w", defaultDir, safeErr)
			}
			resolvedWorkdir = safeDir
		}
		workdir = resolvedWorkdir
	}

	agents := saved.Agents
	if len(overrides.Agents) > 0 {
		agents = normalizeAgentFilter(overrides.Agents)
	}

	daemonID := strings.TrimSpace(saved.DaemonID)
	if daemonID == "" {
		daemonID = GenerateDaemonID()
		saved.DaemonID = daemonID
		// Best-effort persist daemonId so subsequent restarts keep identity stable.
		_ = SaveConfig(saved)
	}

	maxConc := overrides.MaxConcurrency
	if maxConc <= 0 {
		maxConc = DefaultMaxConcurrency
	}

	sessionsPath, _ := DefaultSessionsPath()

	return Config{
		ServerURL:          serverURL,
		Token:              token,
		DaemonID:           daemonID,
		Workdir:            workdir,
		SessionsPath:       sessionsPath,
		Agents:             agents,
		DaemonVersion:      DefaultDaemonVersion,
		MaxConcurrency:     maxConc,
		PollInterval:       DefaultPollInterval,
		HeartbeatInterval:  DefaultHeartbeatInterval,
		EventFlushInterval: DefaultEventFlushInterval,
		IdleWatchdog:       DefaultIdleWatchdog,
		ToolWatchdog:       DefaultToolWatchdog,
	}, nil
}

func normalizeAgentFilter(raw []string) []string {
	out := make([]string, 0, len(raw))
	seen := make(map[string]bool)
	for _, entry := range raw {
		for _, part := range strings.Split(entry, ",") {
			name := strings.ToLower(strings.TrimSpace(part))
			if name == "" || seen[name] {
				continue
			}
			seen[name] = true
			out = append(out, name)
		}
	}
	return out
}
