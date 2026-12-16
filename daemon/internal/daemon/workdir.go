package daemon

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"

	"chatbot/daemon/pkg/agent"
)

const (
	defaultWorkspaceDirName = "ChatBotWorkspace"
	sandboxRootDirName      = ".chatbot-sandbox"
	defaultSandboxGroupID   = "default"
)

var safeSandboxGroupIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// blockedExactWorkdirs are system roots rejected as exact working directories
// while still allowing subdirectories such as macOS temp roots under
// /var/folders or /private/var/folders and /private/tmp.
var blockedExactWorkdirs = []string{
	"/var",
	"/private",
	"/private/var",
}

// blockedWorkdirPrefixes are sensitive system trees rejected both as exact
// working directories and for any nested descendant path.
var blockedWorkdirPrefixes = []string{
	"/etc",
	"/usr",
	"/bin",
	"/sbin",
	"/System",
	"/Library",
	"/private/etc",
	"/root",
	"/proc",
	"/sys",
	"/dev",
}

// DefaultSafeWorkdir returns the default workspace directory (~/ChatBotWorkspace),
// falling back to <os.TempDir()>/chatbot-workspace only when the user's home
// directory cannot be resolved.
func DefaultSafeWorkdir() string {
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		return filepath.Join(filepath.Clean(home), defaultWorkspaceDirName)
	}
	return filepath.Join(os.TempDir(), "chatbot-workspace")
}

// ValidateSafeWorkdir cleans raw, converts it to an absolute path, resolves
// symlinks (walking up to the nearest existing ancestor when the leaf does not
// exist yet), and rejects filesystem roots, sensitive system directories, and
// the user's $HOME directory itself (including symlink aliases to $HOME).
func ValidateSafeWorkdir(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("working directory is empty")
	}

	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("resolve absolute path: %w", err)
	}
	abs = filepath.Clean(abs)

	resolved, err := evalPathWithMissingTail(abs)
	if err != nil {
		return "", fmt.Errorf("resolve symlinks for %q: %w", abs, err)
	}
	resolved = filepath.Clean(resolved)

	homes := homeDirCandidates()
	if err := checkWorkdirSafety(abs, homes); err != nil {
		return "", err
	}
	if resolved != abs {
		if err := checkWorkdirSafety(resolved, homes); err != nil {
			return "", fmt.Errorf("resolved path %q is unsafe: %w", resolved, err)
		}
	}

	return abs, nil
}

// EnsureNonOwnerSandboxDir prepares an isolated per-group working directory at
// <baseWorkdir>/.chatbot-sandbox/<safeGroupID> with mode 0700 and verifies that
// the resolved path stays strictly inside <baseWorkdir>/.chatbot-sandbox.
func EnsureNonOwnerSandboxDir(baseWorkdir, groupID string) (string, error) {
	safeBase, err := ValidateSafeWorkdir(baseWorkdir)
	if err != nil {
		return "", fmt.Errorf("invalid base workdir: %w", err)
	}

	safeGroup := sanitizeSandboxGroupID(groupID)
	sandboxRoot := filepath.Join(safeBase, sandboxRootDirName)
	if err := ensurePrivateRealDir(sandboxRoot); err != nil {
		return "", fmt.Errorf("prepare sandbox root: %w", err)
	}

	groupDir := filepath.Join(sandboxRoot, safeGroup)
	if err := ensurePrivateRealDir(groupDir); err != nil {
		return "", fmt.Errorf("prepare sandbox group dir: %w", err)
	}

	resolvedRoot, err := filepath.EvalSymlinks(sandboxRoot)
	if err != nil {
		return "", fmt.Errorf("resolve sandbox root: %w", err)
	}
	resolvedGroup, err := filepath.EvalSymlinks(groupDir)
	if err != nil {
		return "", fmt.Errorf("resolve sandbox group dir: %w", err)
	}

	rel, err := filepath.Rel(resolvedRoot, resolvedGroup)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", fmt.Errorf("sandbox dir %q escapes sandbox root %q", resolvedGroup, resolvedRoot)
	}

	return groupDir, nil
}

func sanitizeSandboxGroupID(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if safeSandboxGroupIDRe.MatchString(trimmed) {
		return trimmed
	}
	return defaultSandboxGroupID
}

func ensurePrivateRealDir(dir string) error {
	if info, err := os.Lstat(dir); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing symlink at %q", dir)
		}
		if !info.IsDir() {
			return fmt.Errorf("path %q exists and is not a directory", dir)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}

	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("path %q is not a real directory", dir)
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(dir, 0o700); err != nil {
			return err
		}
	}
	return nil
}

func evalPathWithMissingTail(abs string) (string, error) {
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		return resolved, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}

	cur := abs
	var tail []string
	for {
		if info, lstatErr := os.Lstat(cur); lstatErr == nil {
			if info.Mode()&os.ModeSymlink != 0 {
				return "", fmt.Errorf("dangling symlink at %q", cur)
			}
			resolved, evalErr := filepath.EvalSymlinks(cur)
			if evalErr != nil {
				return "", evalErr
			}
			for i := len(tail) - 1; i >= 0; i-- {
				resolved = filepath.Join(resolved, tail[i])
			}
			return resolved, nil
		} else if !errors.Is(lstatErr, os.ErrNotExist) {
			return "", lstatErr
		}

		parent := filepath.Dir(cur)
		if parent == cur {
			return abs, nil
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
	}
}

func homeDirCandidates() []string {
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return nil
	}
	cleanHome := filepath.Clean(home)
	candidates := []string{cleanHome}
	if resolved, err := filepath.EvalSymlinks(cleanHome); err == nil {
		cleanResolved := filepath.Clean(resolved)
		if cleanResolved != cleanHome {
			candidates = append(candidates, cleanResolved)
		}
	}
	return candidates
}

func checkWorkdirSafety(cleanPath string, homeCandidates []string) error {
	if filepath.Dir(cleanPath) == cleanPath {
		return fmt.Errorf("filesystem root %q is not allowed as a working directory", cleanPath)
	}

	for _, home := range homeCandidates {
		if samePath(cleanPath, home) {
			return fmt.Errorf("home directory %q is not allowed as a working directory; use a dedicated subdirectory such as %q", cleanPath, DefaultSafeWorkdir())
		}
	}

	for _, blocked := range blockedExactWorkdirs {
		if samePath(cleanPath, blocked) {
			return fmt.Errorf("system directory %q is not allowed as a working directory", cleanPath)
		}
	}

	for _, prefix := range blockedWorkdirPrefixes {
		if samePath(cleanPath, prefix) || hasPathPrefix(cleanPath, prefix) {
			return fmt.Errorf("system directory %q is not allowed as a working directory", cleanPath)
		}
	}

	return nil
}

func samePath(a, b string) bool {
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		return strings.EqualFold(filepath.Clean(a), filepath.Clean(b))
	}
	return filepath.Clean(a) == filepath.Clean(b)
}

func hasPathPrefix(path, prefix string) bool {
	cleanPath := filepath.Clean(path)
	cleanPrefix := filepath.Clean(prefix)
	if !strings.HasSuffix(cleanPrefix, string(filepath.Separator)) {
		cleanPrefix += string(filepath.Separator)
	}
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		return len(cleanPath) >= len(cleanPrefix) && strings.EqualFold(cleanPath[:len(cleanPrefix)], cleanPrefix)
	}
	return strings.HasPrefix(cleanPath, cleanPrefix)
}

var blockedExactEnvKeys = map[string]struct{}{
	"HOME":                   {},
	"USERPROFILE":            {},
	"PATH":                   {},
	"USER":                   {},
	"LOGNAME":                {},
	"SHELL":                  {},
	"TERM":                   {},
	"TMPDIR":                 {},
	"TMP":                    {},
	"TEMP":                   {},
	"PWD":                    {},
	"OLDPWD":                 {},
	"IFS":                    {},
	"ENV":                    {},
	"BASH_ENV":               {},
	"LD_PRELOAD":             {},
	"LD_LIBRARY_PATH":        {},
	"CODEX_HOME":             {},
	"CURSOR_DATA_DIR":        {},
	"CURSOR_MCP_AUTH_SOURCE": {},
}

var blockedEnvKeyPrefixes = []string{
	"CHATBOT_",
	"LD_",
	"DYLD_",
}

// isBlockedEnvKey reports whether key must never be overridden by
// task-supplied CustomEnv. Comparison is case-insensitive.
func isBlockedEnvKey(key string) bool {
	upper := strings.ToUpper(strings.TrimSpace(key))
	if upper == "" {
		return true
	}
	if _, blocked := blockedExactEnvKeys[upper]; blocked {
		return true
	}
	for _, prefix := range blockedEnvKeyPrefixes {
		if strings.HasPrefix(upper, prefix) {
			return true
		}
	}
	return agent.IsDeniedChildEnvKey(upper)
}
