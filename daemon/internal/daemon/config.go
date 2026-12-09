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
	DefaultMaxConcurrency     = 4
	DefaultPollInterval       = 15 * time.Second
	DefaultHeartbeatInterval  = 20 * time.Second
	DefaultEventFlushInterval = 150 * time.Millisecond
	DefaultIdleWatchdog       = 15 * time.Minute
	DefaultToolWatchdog       = 30 * time.Minute
)

// SavedConfig is persisted to ~/.pachat-daemon/config.json with mode 0600.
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
	Agents             []string
	DaemonVersion      string
	MaxConcurrency     int
	PollInterval       time.Duration
	HeartbeatInterval  time.Duration
	EventFlushInterval time.Duration
	IdleWatchdog       time.Duration
	ToolWatchdog       time.Duration
}

// ConfigDir returns the directory holding daemon config and state (~/.pachat-daemon).
// PACHAT_DAEMON_HOME overrides the directory for tests and isolated runs.
func ConfigDir() (string, error) {
	if override := strings.TrimSpace(os.Getenv("PACHAT_DAEMON_HOME")); override != "" {
		return override, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve home dir: %w", err)
	}
	return filepath.Join(home, ".pachat-daemon"), nil
}

// ConfigPath returns the path to ~/.pachat-daemon/config.json.
func ConfigPath() (string, error) {
	dir, err := ConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "config.json"), nil
}

// LoadSavedConfig reads ~/.pachat-daemon/config.json. Missing file returns zero value and nil error.
func LoadSavedConfig() (SavedConfig, error) {
	path, err := ConfigPath()
	if err != nil {
		return SavedConfig{}, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return SavedConfig{}, nil
		}
		return SavedConfig{}, fmt.Errorf("read config %s: %w", path, err)
	}
	var cfg SavedConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return SavedConfig{}, fmt.Errorf("parse config %s: %w", path, err)
	}
	return cfg, nil
}

// SaveConfig atomically writes ~/.pachat-daemon/config.json with 0600 permissions.
func SaveConfig(cfg SavedConfig) error {
	dir, err := ConfigDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create config dir %s: %w", dir, err)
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

	path := filepath.Join(dir, "config.json")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return fmt.Errorf("write temp config: %w", err)
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("chmod temp config: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("commit config: %w", err)
	}
	return nil
}

// ResolveConfig merges saved config, environment overrides, and CLI flags.
// Precedence: CLI flags > env vars (PACHAT_SERVER_URL, PACHAT_TOKEN, PACHAT_WORKDIR) > config.json.
func ResolveConfig(overrides ConfigOverrides) (Config, error) {
	saved, err := LoadSavedConfig()
	if err != nil {
		return Config{}, err
	}

	serverURL := saved.ServerURL
	if v := strings.TrimSpace(os.Getenv("PACHAT_SERVER_URL")); v != "" {
		serverURL = v
	}
	if v := strings.TrimSpace(overrides.ServerURL); v != "" {
		serverURL = v
	}
	serverURL = strings.TrimRight(strings.TrimSpace(serverURL), "/")

	token := saved.Token
	if v := strings.TrimSpace(os.Getenv("PACHAT_TOKEN")); v != "" {
		token = v
	}
	if v := strings.TrimSpace(overrides.Token); v != "" {
		token = v
	}

	workdir := saved.Workdir
	if v := strings.TrimSpace(os.Getenv("PACHAT_WORKDIR")); v != "" {
		workdir = v
	}
	if v := strings.TrimSpace(overrides.Workdir); v != "" {
		workdir = v
	}
	if workdir == "" {
		if cwd, cwdErr := os.Getwd(); cwdErr == nil {
			workdir = cwd
		}
	}
	if abs, absErr := filepath.Abs(workdir); absErr == nil {
		workdir = abs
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

	return Config{
		ServerURL:          serverURL,
		Token:              token,
		DaemonID:           daemonID,
		Workdir:            workdir,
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
