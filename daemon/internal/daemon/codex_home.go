package daemon

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	codexBundledMarketplacesRelPath = ".tmp" + string(filepath.Separator) + "bundled-marketplaces"
	staleCodexHomeMaxAge            = 24 * time.Hour
)

// managedCodexHomesRoot returns a persistent directory outside os.TempDir()
// for isolated per-scope CODEX_HOME directories (default: ~/.chatbot-daemon/codex-homes).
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

// pruneStaleManagedCodexHomes removes orphaned managed home directories older
// than staleCodexHomeMaxAge left behind by prior crashed daemon runs.
func pruneStaleManagedCodexHomes(root string, now time.Time) {
	if strings.TrimSpace(root) == "" {
		return
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "home-") {
			continue
		}
		info, statErr := entry.Info()
		if statErr != nil {
			continue
		}
		if now.Sub(info.ModTime()) >= staleCodexHomeMaxAge {
			_ = cleanupManagedCodexHome(filepath.Join(root, entry.Name()))
		}
	}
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
)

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

	// 5. Link or copy remaining safe root entries (e.g. models_cache.json,
	//    custom catalogs, skills/, rules/, agents/, plugins/) while skipping
	//    transient desktop DB/lock/log files and isolated directories.
	entries, err := os.ReadDir(srcDir)
	if err != nil {
		return
	}
	handledFiles := map[string]struct{}{
		"auth.json":       {},
		"config.toml":     {},
		"config.json":     {},
		"instructions.md": {},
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

func hasCodexSessionRollout(sessionsDir, sessionID string) bool {
	found := false
	_ = filepath.WalkDir(sessionsDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if strings.HasSuffix(strings.ToLower(d.Name()), ".jsonl") && strings.Contains(d.Name(), sessionID) {
			found = true
			return filepath.SkipAll
		}
		return nil
	})
	return found
}

func exposeCodexSessionRollout(srcSessions, dstSessions, sessionID string) error {
	return filepath.WalkDir(srcSessions, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if !strings.HasSuffix(strings.ToLower(d.Name()), ".jsonl") || !strings.Contains(d.Name(), sessionID) {
			return nil
		}
		rel, relErr := filepath.Rel(srcSessions, path)
		if relErr != nil || !filepath.IsLocal(rel) {
			return nil
		}
		dst := filepath.Join(dstSessions, rel)
		if mkErr := os.MkdirAll(filepath.Dir(dst), 0o700); mkErr != nil {
			return mkErr
		}
		if _, statErr := os.Lstat(dst); statErr == nil {
			return filepath.SkipAll
		}
		if err := os.Link(path, dst); err == nil {
			return filepath.SkipAll
		}
		if err := createCodexFileLink(path, dst); err != nil {
			return err
		}
		return filepath.SkipAll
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
			if target, readErr := os.Readlink(dst); readErr == nil && target == src {
				return nil
			}
		}
		if err := os.Remove(dst); err != nil {
			return err
		}
	}
	return createCodexDirLink(src, dst)
}

func syncCodexCopiedFile(src, dst string) error {
	info, err := os.Stat(src)
	if err != nil {
		if os.IsNotExist(err) {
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
// traverses into shared ~/.codex subdirectories.
func cleanupManagedCodexHome(dir string) error {
	if strings.TrimSpace(dir) == "" {
		return nil
	}
	if entries, err := os.ReadDir(dir); err == nil {
		for _, entry := range entries {
			p := filepath.Join(dir, entry.Name())
			if fi, lerr := os.Lstat(p); lerr == nil && fi.Mode()&os.ModeSymlink != 0 {
				_ = os.Remove(p)
			}
		}
	}
	bundled := filepath.Join(dir, codexBundledMarketplacesRelPath)
	if fi, err := os.Lstat(bundled); err == nil && fi.Mode()&os.ModeSymlink != 0 {
		_ = os.Remove(bundled)
	}
	err := os.RemoveAll(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
