package daemon

import (
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"

	"github.com/pelletier/go-toml/v2"
)

// CodexDarwinNetworkAccessFixedVersion is the earliest Codex CLI version in
// which `sandbox_workspace_write.network_access = true` is honored under
// Seatbelt on macOS (openai/codex#10390). Empty means no known fixed release
// yet, so macOS falls back to danger-full-access on owner turns.
const CodexDarwinNetworkAccessFixedVersion = ""

const (
	chatbotSandboxBeginMarker = "# BEGIN CHATBOT MANAGED SANDBOX MODE"
	chatbotSandboxEndMarker   = "# END CHATBOT MANAGED SANDBOX MODE"
)

var (
	sandboxManagedBlockRe = regexp.MustCompile(
		`(?ms)^` + regexp.QuoteMeta(chatbotSandboxBeginMarker) +
			`.*?^` + regexp.QuoteMeta(chatbotSandboxEndMarker) + `\n*`)
	codexWindowsSandboxOverrideRe = regexp.MustCompile(`^\s*windows\s*\.\s*sandbox\s*=`)
	rootSandboxModeLineRe         = regexp.MustCompile(`^\s*sandbox_mode\s*=`)
	rootSandboxWorkspaceWriteRe   = regexp.MustCompile(`^\s*sandbox_workspace_write\s*\.\s*network_access\s*=`)
	sandboxWorkspaceWriteHeaderRe = regexp.MustCompile(`^\s*\[\s*sandbox_workspace_write\s*\]\s*(?:#.*)?$`)
)

// codexSandboxPolicy describes how a per-task owner Codex config.toml should
// configure the sandbox.
type codexSandboxPolicy struct {
	Mode          string
	NetworkAccess bool
	Reason        string
	Hint          string
}

// windowsSandboxConfig is the tri-state of a native Codex Windows sandbox
// selection. An undecidable config fails closed rather than loosening to
// danger-full-access.
type windowsSandboxConfig int

const (
	windowsSandboxAbsent windowsSandboxConfig = iota
	windowsSandboxNative
	windowsSandboxUndecidable
)

// sharedConfigPresence is the tri-state existence of the shared
// ~/.codex/config.toml copy source so IO/permission errors fail closed.
type sharedConfigPresence int

const (
	sharedConfigAbsent sharedConfigPresence = iota
	sharedConfigPresent
	sharedConfigUndecidable
)

func resolveGOOS(goos string) string {
	if goos == "" {
		return runtime.GOOS
	}
	return goos
}

func statSharedCodexConfig(sharedHome string) sharedConfigPresence {
	if strings.TrimSpace(sharedHome) == "" {
		return sharedConfigAbsent
	}
	_, err := os.Stat(filepath.Join(sharedHome, "config.toml"))
	switch {
	case err == nil:
		return sharedConfigPresent
	case os.IsNotExist(err):
		return sharedConfigAbsent
	default:
		return sharedConfigUndecidable
	}
}

func codexSandboxPolicyFor(goos, detectedVersion string) codexSandboxPolicy {
	goos = resolveGOOS(goos)
	if goos == "windows" {
		return codexSandboxPolicy{
			Mode:   "danger-full-access",
			Reason: "codex on windows: compatibility fallback; no native windows.sandbox configured, so workspace-write cannot be enforced",
		}
	}
	if goos != "darwin" {
		return codexSandboxPolicy{
			Mode:   "danger-full-access",
			Reason: "codex on " + goos + ": owner tasks run with full filesystem access; isolation comes from the boundary the daemon runs inside",
			Hint:   codexLinuxIsolationHint(),
		}
	}
	if codexDarwinNetworkAccessFixed(detectedVersion) {
		return codexSandboxPolicy{
			Mode:          "workspace-write",
			NetworkAccess: true,
			Reason:        "codex version includes macOS network_access fix",
		}
	}
	reason := "codex on macOS: seatbelt ignores sandbox_workspace_write.network_access (openai/codex#10390)"
	if detectedVersion == "" {
		reason += " - version unknown, assuming broken"
	}
	return codexSandboxPolicy{
		Mode:          "danger-full-access",
		NetworkAccess: false,
		Reason:        reason,
		Hint:          codexUpgradeHint(),
	}
}

func codexSandboxPolicyForConfig(goos, detectedVersion string, winState windowsSandboxConfig) codexSandboxPolicy {
	goos = resolveGOOS(goos)
	if goos == "windows" {
		return codexSandboxPolicyForWindows(winState)
	}
	return codexSandboxPolicyFor(goos, detectedVersion)
}

func codexSandboxPolicyForWindows(state windowsSandboxConfig) codexSandboxPolicy {
	switch state {
	case windowsSandboxNative:
		return codexSandboxPolicy{
			Mode:          "workspace-write",
			NetworkAccess: true,
			Reason:        "codex on windows: native windows.sandbox configured; keeping workspace-write so Codex enforces task isolation",
		}
	case windowsSandboxUndecidable:
		return codexSandboxPolicy{
			Mode:          "workspace-write",
			NetworkAccess: true,
			Reason:        "codex on windows: windows.sandbox config undecidable; failing closed to workspace-write rather than loosening",
		}
	default:
		return codexSandboxPolicy{
			Mode:   "danger-full-access",
			Reason: "codex on windows: compatibility fallback; no native windows.sandbox configured",
		}
	}
}

func windowsSandboxFromConfig(config string) windowsSandboxConfig {
	var probe struct {
		Windows struct {
			Sandbox string `toml:"sandbox"`
		} `toml:"windows"`
	}
	if err := toml.Unmarshal([]byte(config), &probe); err != nil {
		return windowsSandboxUndecidable
	}
	return classifyWindowsSandboxValue(probe.Windows.Sandbox)
}

func windowsSandboxFromCustomArgs(args []string) windowsSandboxConfig {
	state := windowsSandboxAbsent
	for i := 0; i < len(args); i++ {
		arg := args[i]
		flag := arg
		value := ""
		hasInlineValue := false
		if idx := strings.Index(arg, "="); idx > 0 {
			flag = arg[:idx]
			value = arg[idx+1:]
			hasInlineValue = true
		}
		if flag != "-c" && flag != "--config" {
			continue
		}
		if !hasInlineValue {
			if i+1 >= len(args) {
				continue
			}
			i++
			value = args[i]
		}
		if !codexWindowsSandboxOverrideRe.MatchString(value) {
			continue
		}
		if eq := strings.Index(value, "="); eq >= 0 {
			state = classifyWindowsSandboxValue(value[eq+1:])
		}
	}
	return state
}

func classifyWindowsSandboxValue(raw string) windowsSandboxConfig {
	v := strings.TrimSpace(raw)
	v = strings.Trim(v, `"'`)
	v = strings.TrimSpace(v)
	switch v {
	case "":
		return windowsSandboxAbsent
	case "unelevated", "elevated":
		return windowsSandboxNative
	default:
		return windowsSandboxUndecidable
	}
}

func resolveWindowsSandbox(states ...windowsSandboxConfig) windowsSandboxConfig {
	result := windowsSandboxAbsent
	for _, s := range states {
		if s == windowsSandboxUndecidable {
			return windowsSandboxUndecidable
		}
		if s == windowsSandboxNative {
			result = windowsSandboxNative
		}
	}
	return result
}

func classifyPerTaskWindowsSandbox(configFile string, configSyncErr error, sharedPresence sharedConfigPresence) windowsSandboxConfig {
	if configSyncErr != nil {
		return windowsSandboxUndecidable
	}
	data, err := os.ReadFile(configFile)
	switch {
	case err == nil:
		return windowsSandboxFromConfig(string(data))
	case os.IsNotExist(err):
		if sharedPresence == sharedConfigAbsent {
			return windowsSandboxAbsent
		}
		return windowsSandboxUndecidable
	default:
		return windowsSandboxUndecidable
	}
}

func resolveWindowsSandboxState(configFile string, configSyncErr error, sharedPresence sharedConfigPresence, customArgs []string, logger *slog.Logger) windowsSandboxConfig {
	configState := classifyPerTaskWindowsSandbox(configFile, configSyncErr, sharedPresence)
	state := resolveWindowsSandbox(configState, windowsSandboxFromCustomArgs(customArgs))
	if state == windowsSandboxUndecidable && logger != nil {
		logger.Error("codex sandbox: cannot determine Windows native sandbox config; keeping workspace-write and refusing to loosen to danger-full-access",
			"config_file", configFile)
	}
	return state
}

func codexDarwinNetworkAccessFixed(detectedVersion string) bool {
	if CodexDarwinNetworkAccessFixedVersion == "" || detectedVersion == "" {
		return false
	}
	fixed, err := parseCodexSemver(CodexDarwinNetworkAccessFixedVersion)
	if err != nil {
		return false
	}
	got, err := parseCodexSemver(detectedVersion)
	if err != nil {
		return false
	}
	return !got.lessThan(fixed)
}

func codexUpgradeHint() string {
	return "upgrade Codex CLI (e.g. `brew upgrade codex` or `npm i -g @openai/codex`) once a release including openai/codex#10390 is available to restore workspace-write + network_access"
}

func codexLinuxIsolationHint() string {
	return "run the daemon inside a VM, container, or dedicated Unix user; owner tasks can read and write everything that user can"
}

func renderChatbotSandboxBlock(policy codexSandboxPolicy) string {
	var b strings.Builder
	b.WriteString(chatbotSandboxBeginMarker)
	b.WriteString("\n")
	b.WriteString(fmt.Sprintf("sandbox_mode = %q\n", policy.Mode))
	if policy.Mode == "workspace-write" {
		b.WriteString(fmt.Sprintf("sandbox_workspace_write.network_access = %t\n", policy.NetworkAccess))
	}
	b.WriteString(chatbotSandboxEndMarker)
	b.WriteString("\n")
	return b.String()
}

func upsertChatbotSandboxBlock(content string, policy codexSandboxPolicy) string {
	content = sandboxManagedBlockRe.ReplaceAllString(content, "")
	block := renderChatbotSandboxBlock(policy)
	content = strings.TrimLeft(content, "\n")
	if content == "" {
		return block
	}
	return block + "\n" + content
}

// stripLegacySandboxDirectives removes top-level sandbox_mode /
// sandbox_workspace_write.network_access declarations and any
// [sandbox_workspace_write] section so they cannot conflict with the
// root-level managed block. Directives inside unrelated sections (e.g.
// [profiles.foo]) are preserved untouched.
func stripLegacySandboxDirectives(content string) string {
	lines := strings.Split(content, "\n")
	out := make([]string, 0, len(lines))
	inRoot := true
	inLegacyWorkspaceWrite := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "[") {
			inRoot = false
			inLegacyWorkspaceWrite = sandboxWorkspaceWriteHeaderRe.MatchString(line)
			if inLegacyWorkspaceWrite {
				continue
			}
			out = append(out, line)
			continue
		}
		if inLegacyWorkspaceWrite {
			continue
		}
		if inRoot && (rootSandboxModeLineRe.MatchString(line) || rootSandboxWorkspaceWriteRe.MatchString(line)) {
			continue
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

// ensureCodexSandboxMode computes the platform-aware sandbox policy and writes
// the ChatBot-managed sandbox block into configPath. Callers must only invoke
// this on owner turns; restricted turns must never receive danger-full-access.
func ensureCodexSandboxMode(configPath, goos, detectedVersion string, winState windowsSandboxConfig, logger *slog.Logger) error {
	policy := codexSandboxPolicyForConfig(goos, detectedVersion, winState)
	return ensureCodexSandboxConfig(configPath, policy, detectedVersion, logger)
}

// ensureCodexSandboxConfig writes the ChatBot-managed sandbox block into
// configPath idempotently.
func ensureCodexSandboxConfig(configPath string, policy codexSandboxPolicy, detectedVersion string, logger *slog.Logger) error {
	data, err := os.ReadFile(configPath)
	if err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("read config.toml: %w", err)
	}
	existing := string(data)

	if existing != "" && !sandboxManagedBlockRe.MatchString(existing) {
		existing = stripLegacySandboxDirectives(existing)
	}

	updated := upsertChatbotSandboxBlock(existing, policy)
	if updated == string(data) {
		return nil
	}

	if policy.Mode == "danger-full-access" && logger != nil {
		version := detectedVersion
		if version == "" {
			version = "unknown"
		}
		attrs := []any{
			"reason", policy.Reason,
			"codex_version", version,
			"config_path", configPath,
		}
		if policy.Hint != "" {
			attrs = append(attrs, "hint", policy.Hint)
		}
		logger.Warn("codex sandbox: running unsandboxed with danger-full-access", attrs...)
	}

	if err := os.WriteFile(configPath, []byte(updated), 0o600); err != nil {
		return fmt.Errorf("write config.toml: %w", err)
	}
	return nil
}

type codexSemver struct {
	Major, Minor, Patch int
}

var codexSemverRe = regexp.MustCompile(`v?(\d+)\.(\d+)\.(\d+)`)

func parseCodexSemver(raw string) (codexSemver, error) {
	m := codexSemverRe.FindStringSubmatch(raw)
	if m == nil {
		return codexSemver{}, fmt.Errorf("cannot parse version %q", raw)
	}
	maj, _ := strconv.Atoi(m[1])
	min, _ := strconv.Atoi(m[2])
	pat, _ := strconv.Atoi(m[3])
	return codexSemver{Major: maj, Minor: min, Patch: pat}, nil
}

func (v codexSemver) lessThan(o codexSemver) bool {
	if v.Major != o.Major {
		return v.Major < o.Major
	}
	if v.Minor != o.Minor {
		return v.Minor < o.Minor
	}
	return v.Patch < o.Patch
}
