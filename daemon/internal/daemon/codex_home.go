package daemon

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"chatbot/daemon/pkg/agent"
	"github.com/pelletier/go-toml/v2"
)

const (
	codexBundledMarketplacesRelPath = ".tmp" + string(filepath.Separator) + "bundled-marketplaces"
	staleCodexHomeMaxAge            = 24 * time.Hour
	codexModelsCacheFile            = "models_cache.json"
	codexModelsCacheBindingFile     = ".chatbot-models-cache-config.sha256"
)

var codexModelsCacheConfigFiles = []string{
	"config.toml",
	"config.json",
}

// codexHomePrepareOptions configures preparePerTaskCodexHome for a single task
// execution. Each task receives its own fresh CODEX_HOME directory so
// concurrent tasks never clobber each other's config.toml, while sharing a
// persistent per-scope sessions store across turns.
type codexHomePrepareOptions struct {
	ScopeKey         string
	ResumeSessionID  string
	CodexVersion     string
	Restricted       bool
	CustomArgs       []string
	CustomEnv        map[string]string
	AllowedEnvKeys   []string
	AllowTaskEnvFile bool
	Logger           *slog.Logger
	ActiveHomes      map[string]struct{}

	// Optional internal overrides for deterministic tests (empty uses host defaults).
	sharedHomeDir   string
	homesRootDir    string
	sessionsRootDir string
	goos            string
	inheritedEnv    []string
}

// managedCodexHomesRoot returns a persistent directory outside os.TempDir()
// for isolated per-task CODEX_HOME directories (default: ~/.chatbot-daemon/codex-homes).
// Codex CLI 0.177+ refuses to create helper binaries / PATH aliases when
// CODEX_HOME resolves under the system temporary directory (%TEMP% / /tmp).
func managedCodexHomesRoot() string {
	if cfgPath, err := ConfigPath(); err == nil && strings.TrimSpace(cfgPath) != "" {
		return filepath.Join(filepath.Dir(cfgPath), "codex-homes")
	}
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		return filepath.Join(home, ".chatbot-daemon", "codex-homes")
	}
	return ""
}

// managedCodexSessionsRoot returns the persistent directory holding per-scope
// Codex rollout histories across per-task CODEX_HOME lifecycles
// (default: ~/.chatbot-daemon/codex-sessions).
func managedCodexSessionsRoot() string {
	if cfgPath, err := ConfigPath(); err == nil && strings.TrimSpace(cfgPath) != "" {
		return filepath.Join(filepath.Dir(cfgPath), "codex-sessions")
	}
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		return filepath.Join(home, ".chatbot-daemon", "codex-sessions")
	}
	return ""
}

// persistentCodexSessionsDir returns a collision-free SHA-256 hex subdirectory
// under managedCodexSessionsRoot() for scopeKey, or "" when either is empty.
func persistentCodexSessionsDir(scopeKey string) string {
	return persistentCodexSessionsDirAt(managedCodexSessionsRoot(), scopeKey)
}

func persistentCodexSessionsDirAt(root, scopeKey string) string {
	root = strings.TrimSpace(root)
	scopeKey = strings.TrimSpace(scopeKey)
	if root == "" || scopeKey == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(scopeKey))
	return filepath.Join(root, hex.EncodeToString(sum[:]))
}

func codexSessionsStoreDirForScope(sessionsRoot, scopeKey string, restricted bool) string {
	scopeKey = strings.TrimSpace(scopeKey)
	if restricted && scopeKey != "" {
		scopeKey = "restricted-" + scopeKey
	}
	return persistentCodexSessionsDirAt(sessionsRoot, scopeKey)
}

func resolveSharedCodexHome() string {
	if v := strings.TrimSpace(os.Getenv("CODEX_HOME")); v != "" {
		if abs, err := filepath.Abs(v); err == nil {
			return abs
		}
		return v
	}
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		return filepath.Join(home, ".codex")
	}
	return ""
}

// pruneStaleManagedCodexHomes removes orphaned managed home directories older
// than staleCodexHomeMaxAge left behind by prior crashed daemon runs.
// Any directory present in activeDirs or containing a recently-modified file
// (checked recursively without following symlinks) is never deleted.
func pruneStaleManagedCodexHomes(root string, now time.Time, activeDirs ...map[string]struct{}) {
	if strings.TrimSpace(root) == "" {
		return
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}

	activeSet := make(map[string]struct{})
	for _, m := range activeDirs {
		for dir := range m {
			trimmed := strings.TrimSpace(dir)
			if trimmed == "" {
				continue
			}
			activeSet[filepath.Clean(trimmed)] = struct{}{}
			if resolved, rErr := filepath.EvalSymlinks(trimmed); rErr == nil && resolved != "" {
				activeSet[filepath.Clean(resolved)] = struct{}{}
			}
		}
	}

	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "home-") {
			continue
		}
		dirPath := filepath.Join(root, entry.Name())
		if isActiveCodexHome(dirPath, activeSet) {
			continue
		}
		lastActivity := codexHomeLastActivity(dirPath)
		if lastActivity.IsZero() {
			info, statErr := entry.Info()
			if statErr != nil {
				continue
			}
			lastActivity = info.ModTime()
		}
		if now.Sub(lastActivity) >= staleCodexHomeMaxAge {
			_ = cleanupManagedCodexHome(dirPath)
		}
	}
}

func isActiveCodexHome(dirPath string, activeSet map[string]struct{}) bool {
	if len(activeSet) == 0 {
		return false
	}
	if _, ok := activeSet[filepath.Clean(dirPath)]; ok {
		return true
	}
	if resolved, err := filepath.EvalSymlinks(dirPath); err == nil && resolved != "" {
		if _, ok := activeSet[filepath.Clean(resolved)]; ok {
			return true
		}
	}
	return false
}

// codexHomeLastActivity walks dir without following symlinks and returns the
// newest modification time among dir and all local files/directories inside it.
func codexHomeLastActivity(dir string) time.Time {
	var newest time.Time
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		info, ierr := d.Info()
		if ierr != nil {
			return nil
		}
		if info.ModTime().After(newest) {
			newest = info.ModTime()
		}
		return nil
	})
	return newest
}

var (
	codexCopiedConfigFiles = []string{
		"config.toml",
		"config.json",
		"instructions.md",
	}
	codexSharedLinkFiles = []string{
		"auth.json",
	}
	codexReferencedConfigKeys = map[string]struct{}{
		"model_catalog_json":             {},
		"model_instructions_file":        {},
		"experimental_instructions_file": {},
	}
	codexSkippedDirs = map[string]struct{}{
		"sessions":  {},
		"memories":  {},
		"log":       {},
		"logs":      {},
		"tmp":       {},
		".tmp":      {},
		"sqlite":    {},
		"worktrees": {},
	}
	// restrictedAllowedCodexConfigKeys is the strict allowlist of host
	// ~/.codex/config.toml keys permitted on non-owner restricted turns.
	// Everything else (mcp_servers, skills, instructions, model_instructions_file,
	// experimental_instructions_file, sandbox_mode, profiles, plugins, etc.) is
	// excluded by default.
	restrictedAllowedCodexConfigKeys = map[string]struct{}{
		"model":                   {},
		"model_provider":          {},
		"model_providers":         {},
		"model_reasoning_effort":  {},
		"model_reasoning_summary": {},
		"model_verbosity":         {},
		"openai_base_url":         {},
		"chatgpt_base_url":        {},
		"preferred_auth_method":   {},
	}
)

// preparePerTaskCodexHome creates a fresh per-task CODEX_HOME directory under
// managedCodexHomesRoot() so concurrent tasks never contend on config.toml,
// links sessions/ to the persistent per-scope sessions store, and configures
// sandbox_mode, multi-agent, and shell_environment_policy according to owner
// vs restricted privilege level.
func preparePerTaskCodexHome(opts codexHomePrepareOptions) (codexHomeDir string, cleanup func(), err error) {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}

	srcDir := strings.TrimSpace(opts.sharedHomeDir)
	if srcDir == "" {
		srcDir = resolveSharedCodexHome()
	}

	homesRoot := strings.TrimSpace(opts.homesRootDir)
	if homesRoot == "" {
		homesRoot = managedCodexHomesRoot()
	}
	if homesRoot != "" {
		if mkErr := os.MkdirAll(homesRoot, 0o700); mkErr != nil {
			homesRoot = ""
		} else {
			pruneStaleManagedCodexHomes(homesRoot, time.Now(), opts.ActiveHomes)
		}
	}

	dir, err := os.MkdirTemp(homesRoot, "home-*")
	if err != nil {
		return "", nil, fmt.Errorf("create per-task codex home: %w", err)
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		_ = cleanupManagedCodexHome(dir)
		return "", nil, fmt.Errorf("harden per-task codex home: %w", err)
	}

	var cleanupOnce sync.Once
	cleanup = func() {
		cleanupOnce.Do(func() {
			_ = cleanupManagedCodexHome(dir)
		})
	}

	sessionsRoot := strings.TrimSpace(opts.sessionsRootDir)
	if sessionsRoot == "" {
		sessionsRoot = managedCodexSessionsRoot()
	}
	if err := preparePerTaskCodexSessions(dir, srcDir, sessionsRoot, opts, logger); err != nil {
		logger.Warn("codex-home: prepare per-task sessions dir failed", "dir", dir, "error", err)
	}

	if opts.Restricted {
		if err := prepareRestrictedCodexHomeContents(dir, srcDir, opts, logger); err != nil {
			cleanup()
			return "", nil, err
		}
		return dir, cleanup, nil
	}

	if err := prepareOwnerCodexHomeContents(dir, srcDir, true, opts, logger); err != nil {
		cleanup()
		return "", nil, err
	}
	return dir, cleanup, nil
}

func preparePerTaskCodexSessions(dstDir, srcDir, sessionsRoot string, opts codexHomePrepareOptions, logger *slog.Logger) error {
	dstSessions := filepath.Join(dstDir, "sessions")
	sid := strings.TrimSpace(opts.ResumeSessionID)

	storeDir := codexSessionsStoreDirForScope(sessionsRoot, opts.ScopeKey, opts.Restricted)

	if storeDir != "" {
		if err := os.MkdirAll(storeDir, 0o700); err != nil {
			logger.Warn("codex-home: create persistent sessions store failed; falling back to task-local sessions",
				"store", storeDir, "error", err)
		} else {
			// On owner turns only, bootstrap a legacy rollout from ~/.codex/sessions
			// into the persistent store if not already present.
			if !opts.Restricted && sid != "" && !hasCodexSessionRollout(storeDir, sid) && srcDir != "" {
				srcSessions := filepath.Join(srcDir, "sessions")
				if info, statErr := os.Stat(srcSessions); statErr == nil && info.IsDir() {
					if expErr := exposeCodexSessionRollout(srcSessions, storeDir, sid); expErr != nil {
						logger.Warn("codex-home: bootstrap resume rollout into persistent store failed",
							"session_id", sid, "error", expErr)
					}
				}
			}
			if err := ensureCodexDirLink(storeDir, dstSessions); err == nil {
				now := time.Now()
				_ = os.Chtimes(storeDir, now, now)
				return nil
			} else {
				logger.Warn("codex-home: link persistent sessions dir failed; falling back to task-local sessions",
					"store", storeDir, "error", err)
			}
			// Fallback (e.g., Windows when both symlink and junction fail): create a
			// real local sessions directory and expose the resumed rollout into it.
			if err := os.MkdirAll(dstSessions, 0o700); err != nil {
				return err
			}
			if sid != "" {
				_ = exposeCodexSessionRollout(storeDir, dstSessions, sid)
				if !opts.Restricted && !hasCodexSessionRollout(dstSessions, sid) && srcDir != "" {
					srcSessions := filepath.Join(srcDir, "sessions")
					if info, statErr := os.Stat(srcSessions); statErr == nil && info.IsDir() {
						_ = exposeCodexSessionRollout(srcSessions, dstSessions, sid)
					}
				}
			}
			return nil
		}
	}

	// No persistent scope key (or store creation failed): keep sessions local.
	if opts.Restricted {
		return os.MkdirAll(dstSessions, 0o700)
	}
	return prepareManagedCodexSessionsDir(dstDir, srcDir, sid)
}

// prepareRestrictedCodexHomeContents populates a non-owner restricted
// CODEX_HOME with strictly auth.json and a minimal allowlisted config.toml.
// Host instructions.md, skills/, rules/, agents/, plugins/, bundled
// marketplaces, MCP servers, and danger-full-access are never exposed.
func prepareRestrictedCodexHomeContents(dstDir, srcDir string, opts codexHomePrepareOptions, logger *slog.Logger) error {
	if srcDir != "" {
		if info, err := os.Stat(srcDir); err == nil && info.IsDir() {
			for _, name := range codexSharedLinkFiles {
				src := filepath.Join(srcDir, name)
				dst := filepath.Join(dstDir, name)
				if err := ensureCodexFileLink(src, dst); err != nil {
					logger.Warn("codex-home: sync restricted auth file failed", "file", name, "error", err)
				}
			}
		}
	}

	configPath := filepath.Join(dstDir, "config.toml")
	if err := writeRestrictedCodexConfig(configPath, srcDir, logger); err != nil {
		return fmt.Errorf("write restricted config.toml: %w", err)
	}
	if err := ensureCodexMultiAgentConfig(configPath, opts.CodexVersion, logger); err != nil {
		logger.Warn("codex-home: ensure restricted multi-agent config failed", "error", err)
	}
	if err := ensureCodexMemoryDisabled(configPath, false, logger); err != nil {
		logger.Warn("codex-home: ensure restricted memory config failed", "error", err)
	}
	return nil
}

func writeRestrictedCodexConfig(dstConfigPath, srcDir string, logger *slog.Logger) error {
	filtered := make(map[string]any)
	if srcDir != "" {
		srcConfigPath := filepath.Join(srcDir, "config.toml")
		if data, err := os.ReadFile(srcConfigPath); err == nil && len(strings.TrimSpace(string(data))) > 0 {
			var parsed map[string]any
			if unmarshalErr := toml.Unmarshal(data, &parsed); unmarshalErr != nil {
				if logger != nil {
					logger.Warn("codex-home: ignoring unparseable host config.toml in restricted mode", "error", unmarshalErr)
				}
			} else {
				for key, val := range parsed {
					if _, allowed := restrictedAllowedCodexConfigKeys[key]; allowed {
						filtered[key] = val
					}
				}
			}
		}
	}

	var out []byte
	if len(filtered) > 0 {
		encoded, err := toml.Marshal(filtered)
		if err != nil {
			return fmt.Errorf("marshal restricted config.toml: %w", err)
		}
		out = encoded
	}
	return os.WriteFile(dstConfigPath, out, 0o600)
}

func prepareOwnerCodexHomeContents(dstDir, srcDir string, freshHome bool, opts codexHomePrepareOptions, logger *slog.Logger) error {
	var configSyncErr error
	sharedPresence := statSharedCodexConfig(srcDir)

	if srcDir != "" {
		if info, err := os.Stat(srcDir); err == nil && info.IsDir() {
			for _, name := range codexSharedLinkFiles {
				src := filepath.Join(srcDir, name)
				dst := filepath.Join(dstDir, name)
				if err := ensureCodexFileLink(src, dst); err != nil {
					logger.Warn("codex-home: sync shared file failed", "file", name, "error", err)
				}
			}

			for _, name := range codexCopiedConfigFiles {
				src := filepath.Join(srcDir, name)
				dst := filepath.Join(dstDir, name)
				if err := syncCodexCopiedFile(src, dst); err != nil {
					logger.Warn("codex-home: sync config file failed", "file", name, "error", err)
					if name == "config.toml" {
						configSyncErr = err
					}
				}
			}

			configPath := filepath.Join(dstDir, "config.toml")
			if err := sanitizeManagedCodexConfig(configPath, srcDir, dstDir); err != nil {
				logger.Warn("codex-home: sanitize config.toml failed", "error", err)
			}
			if err := exposeSharedCodexBundledMarketplaces(dstDir, srcDir); err != nil {
				logger.Warn("codex-home: expose bundled marketplaces failed", "error", err)
			}
			if err := syncCodexReferencedFiles(dstDir, srcDir); err != nil {
				logger.Warn("codex-home: sync config-referenced files failed", "error", err)
			}
			if err := syncCodexModelsCache(dstDir, srcDir, freshHome); err != nil {
				logger.Warn("codex-home: sync models_cache.json failed", "error", err)
			}
			syncCodexSafeRootEntries(dstDir, srcDir, logger)
		}
	}

	configPath := filepath.Join(dstDir, "config.toml")
	winState := windowsSandboxAbsent
	if resolveGOOS(opts.goos) == "windows" {
		winState = resolveWindowsSandboxState(configPath, configSyncErr, sharedPresence, opts.CustomArgs, logger)
	}
	if err := ensureCodexSandboxMode(configPath, opts.goos, opts.CodexVersion, winState, logger); err != nil {
		return fmt.Errorf("ensure codex sandbox config: %w", err)
	}
	if err := ensureCodexMultiAgentConfig(configPath, opts.CodexVersion, logger); err != nil {
		logger.Warn("codex-home: ensure multi-agent config failed", "error", err)
	}
	if err := ensureCodexMemoryDisabled(configPath, true, logger); err != nil {
		logger.Warn("codex-home: ensure memory config failed", "error", err)
	}

	inherited := opts.inheritedEnv
	if inherited == nil {
		inherited = os.Environ()
	}
	explicitEnv := opts.CustomEnv
	if opts.AllowTaskEnvFile {
		copied := make(map[string]string, len(opts.CustomEnv)+1)
		for k, v := range opts.CustomEnv {
			copied[k] = v
		}
		copied[agent.TaskEnvFileEnv] = "1"
		explicitEnv = copied
	}
	includeOnly := codexShellEnvAllowlist(inherited, explicitEnv, opts.AllowedEnvKeys)
	if err := ensureCodexShellEnvironmentPolicy(configPath, includeOnly, logger); err != nil {
		logger.Warn("codex-home: ensure shell_environment_policy failed", "error", err)
	}
	return nil
}

// syncManagedCodexHome populates or refreshes an isolated per-scope CODEX_HOME
// from the user's shared ~/.codex directory without contending with Codex
// Desktop's live SQLite databases or huge session history.
func syncManagedCodexHome(dstDir, srcDir, resumeSessionID, codexVersion string, logger *slog.Logger) {
	if strings.TrimSpace(dstDir) == "" {
		return
	}
	if logger == nil {
		logger = slog.Default()
	}

	if err := prepareManagedCodexSessionsDir(dstDir, srcDir, resumeSessionID); err != nil {
		logger.Warn("codex-home: prepare isolated sessions dir failed", "dir", dstDir, "error", err)
	}

	if strings.TrimSpace(srcDir) == "" {
		return
	}
	if info, err := os.Stat(srcDir); err != nil || !info.IsDir() {
		return
	}

	// 1. Always refresh shared auth files (re-copying on Windows when symlink
	//    falls back to a regular file so token refreshes propagate).
	for _, name := range codexSharedLinkFiles {
		src := filepath.Join(srcDir, name)
		dst := filepath.Join(dstDir, name)
		if err := ensureCodexFileLink(src, dst); err != nil {
			logger.Warn("codex-home: sync shared file failed", "file", name, "error", err)
		}
	}

	// 2. Copy isolated config files so daemon-managed MCP blocks and desktop
	//    sanitization never mutate the user's global ~/.codex/config.toml.
	for _, name := range codexCopiedConfigFiles {
		src := filepath.Join(srcDir, name)
		dst := filepath.Join(dstDir, name)
		if err := syncCodexCopiedFile(src, dst); err != nil {
			logger.Warn("codex-home: sync config file failed", "file", name, "error", err)
		}
	}

	// 3. Strip Codex Desktop [[skills.config]] blocks (plugin entries lacking
	//    `path` make Codex CLI thread/start fail) and expose bundled
	//    marketplaces if Codex Desktop materialized them.
	configPath := filepath.Join(dstDir, "config.toml")
	if err := sanitizeManagedCodexConfig(configPath, srcDir, dstDir); err != nil {
		logger.Warn("codex-home: sanitize config.toml failed", "error", err)
	}
	if err := exposeSharedCodexBundledMarketplaces(dstDir, srcDir); err != nil {
		logger.Warn("codex-home: expose bundled marketplaces failed", "error", err)
	}

	// 4. Materialize any relative files referenced by config.toml
	//    (model_catalog_json, model_instructions_file, experimental_instructions_file),
	//    and disable Codex native multi-agent by default so parent turns do not
	//    complete while spawned child threads are still running.
	if err := syncCodexReferencedFiles(dstDir, srcDir); err != nil {
		logger.Warn("codex-home: sync config-referenced files failed", "error", err)
	}
	if err := ensureCodexMultiAgentConfig(configPath, codexVersion, logger); err != nil {
		logger.Warn("codex-home: ensure multi-agent config failed", "error", err)
	}
	if err := ensureCodexMemoryDisabled(configPath, true, logger); err != nil {
		logger.Warn("codex-home: ensure memory config failed", "error", err)
	}

	// 5. Copy models_cache.json with a config fingerprint so switching providers
	//    invalidates stale caches without mutating the shared ~/.codex copy.
	_, bindingErr := os.Lstat(filepath.Join(dstDir, codexModelsCacheBindingFile))
	freshCacheHome := os.IsNotExist(bindingErr)
	if err := syncCodexModelsCache(dstDir, srcDir, freshCacheHome); err != nil {
		logger.Warn("codex-home: sync models_cache.json failed", "error", err)
	}

	// 6. Link or copy remaining safe root entries (e.g. custom catalogs,
	//    skills/, rules/, agents/, plugins/) while skipping transient desktop
	//    DB/lock/log files and isolated directories.
	syncCodexSafeRootEntries(dstDir, srcDir, logger)
}

func syncCodexSafeRootEntries(dstDir, srcDir string, logger *slog.Logger) {
	entries, err := os.ReadDir(srcDir)
	if err != nil {
		return
	}
	handledFiles := map[string]struct{}{
		"auth.json":         {},
		"config.toml":       {},
		"config.json":       {},
		"instructions.md":   {},
		"models_cache.json": {},
	}
	for _, entry := range entries {
		name := entry.Name()
		lower := strings.ToLower(name)
		srcPath := filepath.Join(srcDir, name)
		dstPath := filepath.Join(dstDir, name)

		info, statErr := os.Stat(srcPath)
		if statErr != nil {
			continue
		}
		if info.IsDir() {
			if _, skip := codexSkippedDirs[lower]; skip {
				continue
			}
			if err := ensureCodexDirLink(srcPath, dstPath); err != nil {
				logger.Warn("codex-home: link shared dir failed", "dir", name, "error", err)
			}
			continue
		}
		if _, done := handledFiles[lower]; done {
			continue
		}
		if shouldSkipCodexRuntimeFile(lower) {
			continue
		}
		if err := ensureCodexFileLink(srcPath, dstPath); err != nil {
			logger.Warn("codex-home: sync root file failed", "file", name, "error", err)
		}
	}
}

func shouldSkipCodexRuntimeFile(lowerName string) bool {
	if lowerName == "history.jsonl" || lowerName == "version.json" {
		return true
	}
	for _, suffix := range []string{
		".sqlite", ".sqlite3", ".sqlite-wal", ".sqlite-shm",
		".db", ".db-wal", ".db-shm",
		".wal", ".shm", ".lock", ".log", ".pid", ".tmp",
	} {
		if strings.HasSuffix(lowerName, suffix) {
			return true
		}
	}
	return false
}

func prepareManagedCodexSessionsDir(dstDir, srcDir, resumeSessionID string) error {
	sessionsDir := filepath.Join(dstDir, "sessions")
	if fi, err := os.Lstat(sessionsDir); err == nil {
		if fi.Mode()&os.ModeSymlink != 0 || !fi.IsDir() {
			_ = os.Remove(sessionsDir)
		}
	}
	if err := os.MkdirAll(sessionsDir, 0o700); err != nil {
		return err
	}
	sid := strings.TrimSpace(resumeSessionID)
	if sid == "" || strings.TrimSpace(srcDir) == "" {
		return nil
	}
	if hasCodexSessionRollout(sessionsDir, sid) {
		return nil
	}
	srcSessions := filepath.Join(srcDir, "sessions")
	if info, err := os.Stat(srcSessions); err != nil || !info.IsDir() {
		return nil
	}
	return exposeCodexSessionRollout(srcSessions, sessionsDir, sid)
}

// isCodexRolloutFilename reports whether name is a Codex session rollout for
// sessionID, supporting both plain `.jsonl` and compressed `.jsonl.zst` (or
// other `.jsonl.*` compressed variants) while ignoring index/temp files.
func isCodexRolloutFilename(name, sessionID string) bool {
	if name == "" || sessionID == "" {
		return false
	}
	lower := strings.ToLower(name)
	if lower == "history.jsonl" || lower == "session_index.jsonl" {
		return false
	}
	idx := strings.LastIndex(lower, ".jsonl")
	if idx < 0 {
		return false
	}
	rest := lower[idx+len(".jsonl"):]
	if rest != "" {
		if !strings.HasPrefix(rest, ".") {
			return false
		}
		switch rest {
		case ".tmp", ".lock", ".bak", ".partial":
			return false
		}
	}
	return strings.Contains(name, sessionID)
}

// codexRolloutExists reports whether a rollout file (.jsonl or .jsonl.zst) for
// sessionID exists inside codexHome/sessions, following a symlinked/junctioned
// sessions directory cleanly.
func codexRolloutExists(codexHome, sessionID string) bool {
	codexHome = strings.TrimSpace(codexHome)
	sessionID = strings.TrimSpace(sessionID)
	if codexHome == "" || sessionID == "" {
		return false
	}
	return hasCodexSessionRollout(filepath.Join(codexHome, "sessions"), sessionID)
}

func hasCodexSessionRollout(sessionsDir, sessionID string) bool {
	sessionsDir = strings.TrimSpace(sessionsDir)
	sessionID = strings.TrimSpace(sessionID)
	if sessionsDir == "" || sessionID == "" {
		return false
	}
	walkRoot := sessionsDir
	if resolved, err := filepath.EvalSymlinks(sessionsDir); err == nil && resolved != "" {
		walkRoot = resolved
	}
	found := false
	_ = filepath.WalkDir(walkRoot, func(_ string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if isCodexRolloutFilename(d.Name(), sessionID) {
			found = true
			return filepath.SkipAll
		}
		return nil
	})
	return found
}

func exposeCodexSessionRollout(srcSessions, dstSessions, sessionID string) error {
	srcSessions = strings.TrimSpace(srcSessions)
	dstSessions = strings.TrimSpace(dstSessions)
	sessionID = strings.TrimSpace(sessionID)
	if srcSessions == "" || dstSessions == "" || sessionID == "" {
		return nil
	}
	walkRoot := srcSessions
	if resolved, err := filepath.EvalSymlinks(srcSessions); err == nil && resolved != "" {
		walkRoot = resolved
	}
	return filepath.WalkDir(walkRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if !isCodexRolloutFilename(d.Name(), sessionID) {
			return nil
		}
		rel, relErr := filepath.Rel(walkRoot, path)
		if relErr != nil || !filepath.IsLocal(rel) {
			return nil
		}
		dst := filepath.Join(dstSessions, rel)
		if mkErr := os.MkdirAll(filepath.Dir(dst), 0o700); mkErr != nil {
			return mkErr
		}
		if _, statErr := os.Lstat(dst); statErr == nil {
			return nil
		}
		if err := os.Link(path, dst); err == nil {
			return nil
		}
		if err := createCodexFileLink(path, dst); err != nil {
			return err
		}
		return nil
	})
}

func exposeSharedCodexBundledMarketplaces(dstDir, srcDir string) error {
	src := filepath.Join(srcDir, codexBundledMarketplacesRelPath)
	info, err := os.Stat(src)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if !info.IsDir() {
		return nil
	}
	dst := filepath.Join(dstDir, codexBundledMarketplacesRelPath)
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	return ensureCodexDirLink(src, dst)
}

func ensureCodexFileLink(src, dst string) error {
	if _, err := os.Stat(src); os.IsNotExist(err) {
		return nil
	}
	if fi, err := os.Lstat(dst); err == nil {
		if fi.Mode()&os.ModeSymlink != 0 {
			if target, readErr := os.Readlink(dst); readErr == nil && target == src {
				return nil
			}
		}
		if err := os.Remove(dst); err != nil {
			return err
		}
	}
	return createCodexFileLink(src, dst)
}

func ensureCodexDirLink(src, dst string) error {
	if fi, err := os.Lstat(dst); err == nil {
		if fi.Mode()&os.ModeSymlink != 0 {
			if target, readErr := os.Readlink(dst); readErr == nil && filepath.Clean(target) == filepath.Clean(src) {
				return nil
			}
		}
		if err := os.Remove(dst); err != nil {
			return err
		}
	}
	return createCodexDirLink(src, dst)
}

// syncCodexCopiedFile mirrors dst to src. When src does not exist, any stale
// dst copy is removed so deleted host config files never linger.
func syncCodexCopiedFile(src, dst string) error {
	info, err := os.Stat(src)
	if err != nil {
		if os.IsNotExist(err) {
			if rmErr := os.Remove(dst); rmErr != nil && !os.IsNotExist(rmErr) {
				return rmErr
			}
			return nil
		}
		return err
	}
	if !info.Mode().IsRegular() {
		return nil
	}
	return copyCodexFile(src, dst)
}

func copyCodexFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".codex-copy-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := func() { _ = os.Remove(tmpPath) }

	if _, err := io.Copy(tmp, in); err != nil {
		_ = tmp.Close()
		cleanup()
		return err
	}
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		cleanup()
		return err
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return err
	}
	if err := os.Rename(tmpPath, dst); err != nil {
		// Windows os.Rename may fail if dst exists; replace explicitly.
		_ = os.Remove(dst)
		if retryErr := os.Rename(tmpPath, dst); retryErr != nil {
			cleanup()
			return retryErr
		}
	}
	return nil
}

// stripCodexSkillsConfigEntries removes every [[skills.config]] table block
// inherited from Codex Desktop, whose plugin-backed entries omit `path` and
// cause Codex CLI thread/start to reject config.toml.
func stripCodexSkillsConfigEntries(content string) string {
	if !strings.Contains(content, "[[skills.config]]") {
		return content
	}
	lines := strings.Split(content, "\n")
	out := make([]string, 0, len(lines))
	inSkillsConfig := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "[") {
			if trimmed == "[[skills.config]]" {
				inSkillsConfig = true
				continue
			}
			inSkillsConfig = false
			out = append(out, line)
			continue
		}
		if inSkillsConfig {
			continue
		}
		out = append(out, line)
	}
	stripped := strings.TrimRight(strings.Join(out, "\n"), "\n")
	if strings.TrimSpace(stripped) == "" {
		return ""
	}
	return stripped + "\n"
}

func sanitizeManagedCodexConfig(configPath, srcDir, dstDir string) error {
	data, err := os.ReadFile(configPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	orig := string(data)
	updated := stripCodexSkillsConfigEntries(orig)
	// Repoint bundled-marketplaces sources inside srcDir to dstDir so Codex
	// accepts them under the active isolated CODEX_HOME.
	srcBundled := filepath.Join(srcDir, codexBundledMarketplacesRelPath)
	dstBundled := filepath.Join(dstDir, codexBundledMarketplacesRelPath)
	if srcBundled != "" && dstBundled != "" && srcBundled != dstBundled {
		updated = strings.ReplaceAll(updated, srcBundled, dstBundled)
		srcSlash := filepath.ToSlash(srcBundled)
		dstSlash := filepath.ToSlash(dstBundled)
		if srcSlash != srcBundled {
			updated = strings.ReplaceAll(updated, srcSlash, dstSlash)
		}
		srcEscaped := strings.ReplaceAll(srcBundled, `\`, `\\`)
		dstEscaped := strings.ReplaceAll(dstBundled, `\`, `\\`)
		if srcEscaped != srcBundled {
			updated = strings.ReplaceAll(updated, srcEscaped, dstEscaped)
		}
	}
	if updated == orig {
		return nil
	}
	return os.WriteFile(configPath, []byte(updated), 0o600)
}

func syncCodexReferencedFiles(dstDir, srcDir string) error {
	data, err := os.ReadFile(filepath.Join(dstDir, "config.toml"))
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	var firstErr error
	for _, ref := range extractCodexReferencedPaths(string(data)) {
		if ref == "" || filepath.IsAbs(ref) || strings.HasPrefix(ref, "~") || isWindowsDrivePath(ref) {
			continue
		}
		clean := filepath.Clean(filepath.FromSlash(ref))
		if !filepath.IsLocal(clean) {
			continue
		}
		src := filepath.Join(srcDir, clean)
		info, statErr := os.Stat(src)
		if statErr != nil || !info.Mode().IsRegular() {
			continue
		}
		dst := filepath.Join(dstDir, clean)
		if copyErr := copyCodexFile(src, dst); copyErr != nil && firstErr == nil {
			firstErr = fmt.Errorf("copy referenced file %q: %w", ref, copyErr)
		}
	}
	return firstErr
}

// extractCodexReferencedPaths parses root-level TOML string assignments for
// model_catalog_json, model_instructions_file, and experimental_instructions_file.
func extractCodexReferencedPaths(tomlContent string) []string {
	var paths []string
	for _, rawLine := range strings.Split(tomlContent, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			// Stop at the first TOML table header; these keys are root-level.
			break
		}
		eq := strings.IndexByte(line, '=')
		if eq <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:eq])
		if _, wanted := codexReferencedConfigKeys[key]; !wanted {
			continue
		}
		val, ok := parseTOMLStringValue(strings.TrimSpace(line[eq+1:]))
		if ok && strings.TrimSpace(val) != "" {
			paths = append(paths, strings.TrimSpace(val))
		}
	}
	return paths
}

func parseTOMLStringValue(raw string) (string, bool) {
	if len(raw) < 2 {
		return "", false
	}
	switch raw[0] {
	case '\'':
		end := strings.IndexByte(raw[1:], '\'')
		if end < 0 {
			return "", false
		}
		return raw[1 : 1+end], true
	case '"':
		// Find the unescaped closing quote so trailing `# comments` are ignored.
		escaped := false
		for i := 1; i < len(raw); i++ {
			if escaped {
				escaped = false
				continue
			}
			if raw[i] == '\\' {
				escaped = true
				continue
			}
			if raw[i] == '"' {
				unquoted, err := strconv.Unquote(raw[:i+1])
				if err != nil {
					return "", false
				}
				return unquoted, true
			}
		}
	}
	return "", false
}

// cleanupManagedCodexHome unlinks any top-level symlinks or Windows directory
// junctions before removing the isolated CODEX_HOME temp tree so cleanup never
// traverses into shared ~/.codex subdirectories or persistent session stores.
func cleanupManagedCodexHome(dir string) error {
	if strings.TrimSpace(dir) == "" {
		return nil
	}
	if entries, err := os.ReadDir(dir); err == nil {
		for _, entry := range entries {
			p := filepath.Join(dir, entry.Name())
			if fi, lerr := os.Lstat(p); lerr == nil && fi.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
				_ = os.Remove(p)
			}
		}
	}
	bundled := filepath.Join(dir, codexBundledMarketplacesRelPath)
	if fi, err := os.Lstat(bundled); err == nil && fi.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		_ = os.Remove(bundled)
	}
	err := os.RemoveAll(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// syncCodexModelsCache seeds models_cache.json as a regular copy for a fresh
// isolated CODEX_HOME and binds it to a SHA-256 fingerprint of shared
// config.toml + config.json + model_catalog_json. When the effective provider
// configuration changes, any stale task-local models_cache.json is dropped so
// Codex fetches a fresh catalog for the new provider instead of pairing a stale
// cache with a different provider.
func syncCodexModelsCache(codexHome, sharedHome string, freshHome bool) error {
	cachePath := filepath.Join(codexHome, codexModelsCacheFile)
	bindingPath := filepath.Join(codexHome, codexModelsCacheBindingFile)

	fingerprint, err := codexModelsCacheConfigFingerprint(sharedHome)
	if err != nil {
		// Fail safe: drop any unbound or potentially stale cache if config cannot be fingerprinted.
		_ = os.RemoveAll(cachePath)
		_ = os.RemoveAll(bindingPath)
		return err
	}

	previous, bound, err := readCodexModelsCacheBinding(bindingPath)
	if err != nil {
		return err
	}

	cacheInfo, cacheErr := os.Lstat(cachePath)
	cacheExists := cacheErr == nil
	if cacheErr != nil && !os.IsNotExist(cacheErr) {
		return fmt.Errorf("stat codex models cache %s: %w", cachePath, cacheErr)
	}

	if bound && previous == fingerprint {
		if cacheExists && !cacheInfo.Mode().IsRegular() {
			if err := os.RemoveAll(cachePath); err != nil {
				return fmt.Errorf("remove non-regular codex models cache %s: %w", cachePath, err)
			}
		}
		return nil
	}

	if cacheExists {
		if err := os.RemoveAll(cachePath); err != nil {
			return fmt.Errorf("remove stale codex models cache %s: %w", cachePath, err)
		}
	}

	if freshHome && !bound && !cacheExists {
		srcCache := filepath.Join(sharedHome, codexModelsCacheFile)
		if info, statErr := os.Stat(srcCache); statErr == nil && info.Mode().IsRegular() {
			if err := copyCodexFile(srcCache, cachePath); err != nil {
				return fmt.Errorf("seed codex models cache: %w", err)
			}
		}
	}

	return writeCodexModelsCacheBinding(bindingPath, fingerprint)
}

func codexModelsCacheConfigFingerprint(sharedHome string) (string, error) {
	h := sha256.New()
	var configTOML []byte

	for _, name := range codexModelsCacheConfigFiles {
		path := filepath.Join(sharedHome, name)
		data, err := os.ReadFile(path)
		if os.IsNotExist(err) {
			fmt.Fprintf(h, "%s\x00missing\x00", name)
			continue
		}
		if err != nil {
			return "", fmt.Errorf("read codex model cache config %s: %w", path, err)
		}
		fmt.Fprintf(h, "%s\x00%d\x00", name, len(data))
		_, _ = h.Write(data)
		if name == "config.toml" {
			configTOML = data
		}
	}

	if len(configTOML) > 0 {
		var cfg struct {
			ModelCatalogJSON string `toml:"model_catalog_json"`
		}
		if err := toml.Unmarshal(configTOML, &cfg); err != nil {
			return "", fmt.Errorf("parse codex model cache config %s: %w", filepath.Join(sharedHome, "config.toml"), err)
		}
		if catalogPath := strings.TrimSpace(cfg.ModelCatalogJSON); catalogPath != "" {
			resolved, err := resolveCodexConfigPath(catalogPath, sharedHome)
			if err != nil {
				return "", fmt.Errorf("resolve model_catalog_json %q: %w", catalogPath, err)
			}
			data, err := os.ReadFile(resolved)
			if err != nil {
				return "", fmt.Errorf("read model_catalog_json %s: %w", resolved, err)
			}
			fmt.Fprintf(h, "model_catalog_json\x00%d\x00", len(data))
			_, _ = h.Write(data)
		}
	}

	return hex.EncodeToString(h.Sum(nil)), nil
}

func resolveCodexConfigPath(configPath, sharedHome string) (string, error) {
	if filepath.IsAbs(configPath) {
		return filepath.Clean(configPath), nil
	}
	if strings.HasPrefix(configPath, "~/") || strings.HasPrefix(configPath, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, configPath[2:]), nil
	}
	if strings.HasPrefix(configPath, "~") {
		return "", fmt.Errorf("unsupported home shorthand %q", configPath)
	}
	return filepath.Join(sharedHome, filepath.FromSlash(configPath)), nil
}

func readCodexModelsCacheBinding(path string) (string, bool, error) {
	fi, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("stat codex models cache binding %s: %w", path, err)
	}
	if !fi.Mode().IsRegular() {
		if err := os.RemoveAll(path); err != nil {
			return "", false, fmt.Errorf("remove non-regular codex models cache binding %s: %w", path, err)
		}
		return "", false, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", false, fmt.Errorf("read codex models cache binding %s: %w", path, err)
	}
	return strings.TrimSpace(string(data)), true, nil
}

func writeCodexModelsCacheBinding(path, fingerprint string) error {
	if err := os.RemoveAll(path); err != nil {
		return fmt.Errorf("remove prior codex models cache binding %s: %w", path, err)
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return fmt.Errorf("create codex models cache binding %s: %w", path, err)
	}
	if _, err := io.WriteString(f, fingerprint+"\n"); err != nil {
		_ = f.Close()
		return fmt.Errorf("write codex models cache binding %s: %w", path, err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close codex models cache binding %s: %w", path, err)
	}
	return nil
}
