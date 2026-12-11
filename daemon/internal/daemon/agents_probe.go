package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"chatbot/daemon/internal/daemon/processtree"
	"chatbot/daemon/pkg/agent"
	"golang.org/x/sync/errgroup"
)

// ProbedAgent describes a locally installed CLI runtime discovered on this host.
type ProbedAgent struct {
	Platform string `json:"platform"`
	Name     string `json:"name"`
	Command  string `json:"command"`
	Path     string `json:"path"`
	Version  string `json:"version,omitempty"`
}

type tier1AgentSpec struct {
	platform    string
	displayName string
	defaultCmd  string
	pathEnv     string
}

var tier1AgentSpecs = []tier1AgentSpec{
	{platform: "claude", displayName: "Claude Code", defaultCmd: "claude", pathEnv: "CHATBOT_CLAUDE_PATH"},
	{platform: "codex", displayName: "Codex", defaultCmd: "codex", pathEnv: "CHATBOT_CODEX_PATH"},
	{platform: "opencode", displayName: "OpenCode", defaultCmd: "opencode", pathEnv: "CHATBOT_OPENCODE_PATH"},
	{platform: "antigravity", displayName: "Antigravity", defaultCmd: "agy", pathEnv: "CHATBOT_ANTIGRAVITY_PATH"},
	{platform: "cursor", displayName: "Cursor Agent", defaultCmd: "cursor-agent", pathEnv: "CHATBOT_CURSOR_PATH"},
	{platform: "kimi", displayName: "Kimi", defaultCmd: "kimi", pathEnv: "CHATBOT_KIMI_PATH"},
	{platform: "copilot", displayName: "GitHub Copilot", defaultCmd: "copilot", pathEnv: "CHATBOT_COPILOT_PATH"},
	{platform: "pi", displayName: "Pi", defaultCmd: "pi", pathEnv: "CHATBOT_PI_PATH"},
	{platform: "qwen", displayName: "Qwen Code", defaultCmd: "qwen", pathEnv: "CHATBOT_QWEN_PATH"},
	{platform: "grok", displayName: "Grok", defaultCmd: "grok", pathEnv: "CHATBOT_GROK_PATH"},
}

// ProbeAgents detects installed Tier-1 agent CLIs (optionally filtered by platforms)
// and concurrently resolves their versions via pkg/agent.DetectVersion.
func ProbeAgents(ctx context.Context, filter []string) []ProbedAgent {
	allowed := make(map[string]bool, len(filter))
	for _, p := range normalizeAgentFilter(filter) {
		allowed[p] = true
	}

	specs := make([]tier1AgentSpec, 0, len(tier1AgentSpecs)+len(agent.BuiltinRuntimes))
	specs = append(specs, tier1AgentSpecs...)
	for _, rt := range agent.BuiltinRuntimes {
		specs = append(specs, tier1AgentSpec{
			platform:    rt.ID,
			displayName: rt.DisplayName,
			defaultCmd:  rt.DefaultCommand,
			pathEnv:     "CHATBOT_" + strings.ToUpper(rt.ID) + "_PATH",
		})
	}

	found := make([]ProbedAgent, 0, len(specs))
	for _, spec := range specs {
		if len(allowed) > 0 && !allowed[spec.platform] {
			continue
		}
		cmdName := spec.defaultCmd
		if override := strings.TrimSpace(os.Getenv(spec.pathEnv)); override != "" {
			cmdName = override
		}
		resolved, ok := resolveAgentBinary(cmdName, spec.defaultCmd)
		if !ok {
			continue
		}
		found = append(found, ProbedAgent{
			Platform: spec.platform,
			Name:     spec.displayName,
			Command:  cmdName,
			Path:     resolved,
		})
	}

	if len(found) == 0 {
		return found
	}

	probeCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()

	var eg errgroup.Group
	eg.SetLimit(6)
	for i := range found {
		idx := i
		eg.Go(func() error {
			cmd := agent.NewCommand(found[idx].Path, nil).ForVersionProbe(found[idx].Platform)
			if ver, err := agent.DetectVersion(probeCtx, cmd); err == nil {
				found[idx].Version = strings.TrimSpace(ver)
			}
			return nil
		})
	}
	_ = eg.Wait()

	sort.Slice(found, func(i, j int) bool {
		return found[i].Platform < found[j].Platform
	})
	return found
}

func resolveAgentBinary(cmdName, defaultCmd string) (string, bool) {
	if cmdName == "" {
		return "", false
	}
	if p, err := exec.LookPath(cmdName); err == nil {
		if abs, absErr := filepath.Abs(p); absErr == nil {
			return abs, true
		}
		return p, true
	}
	// Explicit path override that does not exist should hard-miss.
	if strings.ContainsAny(cmdName, `/\`) {
		return "", false
	}
	for _, dir := range extraSearchDirs() {
		candidate := filepath.Join(dir, cmdName)
		if isExecutableFile(candidate) {
			return candidate, true
		}
	}
	if p, ok := cachedShellResolvedAgents()[cmdName]; ok && isExecutableFile(p) {
		return p, true
	}
	if defaultCmd == "codex" && cmdName == defaultCmd {
		for _, p := range codexDesktopAppBundlePaths() {
			if isExecutableFile(p) {
				return p, true
			}
		}
	}
	return "", false
}

func extraSearchDirs() []string {
	dirs := []string{"/opt/homebrew/bin", "/usr/local/bin"}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		dirs = append([]string{
			filepath.Join(home, ".local", "bin"),
			filepath.Join(home, ".npm-global", "bin"),
			filepath.Join(home, ".opencode", "bin"),
		}, dirs...)
	}
	return dirs
}

func codexDesktopAppBundlePaths() []string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	paths := []string{"/Applications/Codex.app/Contents/Resources/codex"}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		paths = append(paths, filepath.Join(home, "Applications", "Codex.app", "Contents", "Resources", "codex"))
	}
	return paths
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	if runtime.GOOS == "windows" {
		return true
	}
	return info.Mode()&0o111 != 0
}

var (
	shellResolveTTL   = 30 * time.Minute
	shellResolveMu    sync.Mutex
	shellResolveCache map[string]string
	shellResolveKey   string
	shellResolvedAt   time.Time
)

func shellResolveEnvKey() string {
	return strings.Join([]string{
		os.Getenv("PATH"),
		os.Getenv("SHELL"),
		os.Getenv("HOME"),
	}, "\x00")
}

func defaultAgentCommandNames() []string {
	names := make([]string, 0, len(tier1AgentSpecs)+len(agent.BuiltinRuntimes))
	for _, s := range tier1AgentSpecs {
		names = append(names, s.defaultCmd)
	}
	names = append(names, agent.BuiltinRuntimeCommands()...)
	return names
}

func cachedShellResolvedAgents() map[string]string {
	if runtime.GOOS == "windows" {
		return map[string]string{}
	}
	shellResolveMu.Lock()
	defer shellResolveMu.Unlock()
	key := shellResolveEnvKey()
	if shellResolveCache != nil && shellResolveKey == key && time.Since(shellResolvedAt) < shellResolveTTL {
		return shellResolveCache
	}
	resolved := resolveAgentsViaLoginShell(defaultAgentCommandNames())
	if resolved == nil {
		resolved = map[string]string{}
	}
	shellResolveCache = resolved
	shellResolveKey = key
	shellResolvedAt = time.Now()
	return shellResolveCache
}

func resolveAgentsViaLoginShell(names []string) map[string]string {
	if len(names) == 0 || runtime.GOOS == "windows" {
		return nil
	}
	shell := strings.TrimSpace(os.Getenv("SHELL"))
	if shell == "" {
		shell = "/bin/zsh"
		if _, err := os.Stat(shell); err != nil {
			shell = "/bin/sh"
		}
	}

	const marker = "__CHATBOT_PATH_JSON__"
	script := `printf '` + marker + `'; for n in "$@"; do p=$(command -v -- "$n" 2>/dev/null || true); if [ -n "$p" ] && [ -x "$p" ]; then printf '%s=%s\n' "$n" "$p"; fi; done`
	args := append([]string{"-lc", script, "--"}, names...)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, shell, args...)
	cmd.Env = agent.SanitizedEnviron()
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = nil
	if err := processtree.Run(ctx, cmd, 500*time.Millisecond); err != nil && out.Len() == 0 {
		return nil
	}

	raw := out.String()
	idx := strings.LastIndex(raw, marker)
	if idx < 0 {
		return nil
	}
	body := raw[idx+len(marker):]
	result := make(map[string]string)
	for _, line := range strings.Split(body, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok || k == "" || !filepath.IsAbs(v) {
			continue
		}
		result[k] = v
	}
	// Ensure valid JSON-safe entries only.
	if _, err := json.Marshal(result); err != nil {
		return nil
	}
	return result
}
