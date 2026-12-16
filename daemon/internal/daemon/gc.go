package daemon

import (
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	defaultDaemonTempGCMaxAge    = 24 * time.Hour
	defaultCodexSessionsGCMaxAge = 30 * 24 * time.Hour
)

var daemonTempGCPrefixes = []string{
	"chatbot-sandbox-tmp-",
	"chatbot-task-attachments-",
	"chatbot-task-kb-",
	"chatbot-cursor-data-",
}

// runDaemonTempGC prunes stale (> maxAge) orphaned daemon temporary directories
// under os.TempDir() matching known ChatBot prefixes, stale non-owner sandbox
// directories under <baseWorkdir>/.chatbot-sandbox/, and stale (>30 days
// untouched) Codex persistent session stores under managedCodexSessionsRoot()
// that are not listed in activeDirs. Returns the number of directories removed.
func runDaemonTempGC(baseWorkdir string, maxAge time.Duration, activeDirs map[string]struct{}, logger *slog.Logger) int {
	return runDaemonTempGCWithSessionsIn(os.TempDir(), baseWorkdir, managedCodexSessionsRoot(), time.Now(), maxAge, defaultCodexSessionsGCMaxAge, activeDirs, logger)
}

func runDaemonTempGCIn(tempRoot, baseWorkdir string, now time.Time, maxAge time.Duration, activeDirs map[string]struct{}, logger *slog.Logger) int {
	return runDaemonTempGCWithSessionsIn(tempRoot, baseWorkdir, "", now, maxAge, defaultCodexSessionsGCMaxAge, activeDirs, logger)
}

func runDaemonTempGCWithSessionsIn(tempRoot, baseWorkdir, codexSessionsRoot string, now time.Time, maxAge, codexSessionsMaxAge time.Duration, activeDirs map[string]struct{}, logger *slog.Logger) int {
	if maxAge <= 0 {
		maxAge = defaultDaemonTempGCMaxAge
	}
	if codexSessionsMaxAge <= 0 {
		codexSessionsMaxAge = defaultCodexSessionsGCMaxAge
	}
	cutoff := now.Add(-maxAge)
	active := normalizeGCActiveDirs(activeDirs)

	removed := 0
	if strings.TrimSpace(tempRoot) != "" {
		removed += pruneMatchingStaleDirs(tempRoot, daemonTempGCPrefixes, cutoff, active, logger)
	}
	if strings.TrimSpace(baseWorkdir) != "" {
		sandboxRoot := filepath.Join(filepath.Clean(baseWorkdir), sandboxRootDirName)
		removed += pruneStaleSandboxDirs(sandboxRoot, cutoff, active, logger)
	}
	if strings.TrimSpace(codexSessionsRoot) != "" {
		removed += pruneStaleCodexSessionStores(codexSessionsRoot, now.Add(-codexSessionsMaxAge), active, logger)
	}
	return removed
}

func normalizeGCActiveDirs(activeDirs map[string]struct{}) map[string]struct{} {
	if len(activeDirs) == 0 {
		return nil
	}
	out := make(map[string]struct{}, len(activeDirs)*2)
	for raw := range activeDirs {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		clean := filepath.Clean(trimmed)
		out[clean] = struct{}{}
		if abs, err := filepath.Abs(clean); err == nil {
			abs = filepath.Clean(abs)
			out[abs] = struct{}{}
			if resolved, evalErr := filepath.EvalSymlinks(abs); evalErr == nil {
				out[filepath.Clean(resolved)] = struct{}{}
			}
		}
	}
	return out
}

func isGCPathActive(path string, active map[string]struct{}) bool {
	if len(active) == 0 {
		return false
	}
	clean := filepath.Clean(path)
	if _, ok := active[clean]; ok {
		return true
	}
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		if _, ok := active[filepath.Clean(resolved)]; ok {
			return true
		}
	}
	return false
}

func hasAnyGCPrefix(name string, prefixes []string) bool {
	for _, prefix := range prefixes {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

func pruneMatchingStaleDirs(root string, prefixes []string, cutoff time.Time, active map[string]struct{}, logger *slog.Logger) int {
	entries, err := os.ReadDir(root)
	if err != nil {
		return 0
	}
	removed := 0
	for _, entry := range entries {
		name := entry.Name()
		if !hasAnyGCPrefix(name, prefixes) {
			continue
		}
		fullPath := filepath.Join(root, name)
		info, lstatErr := os.Lstat(fullPath)
		if lstatErr != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			continue
		}
		if isGCPathActive(fullPath, active) {
			continue
		}
		if !isDirTreeStale(fullPath, info.ModTime(), cutoff) {
			continue
		}
		if rmErr := os.RemoveAll(fullPath); rmErr != nil {
			if logger != nil {
				logger.Debug("daemon temp gc: remove stale temp dir failed", "dir", fullPath, "error", rmErr)
			}
			continue
		}
		removed++
		if logger != nil {
			logger.Debug("daemon temp gc: pruned stale temp dir", "dir", fullPath)
		}
	}
	return removed
}

func pruneStaleSandboxDirs(sandboxRoot string, cutoff time.Time, active map[string]struct{}, logger *slog.Logger) int {
	rootInfo, err := os.Lstat(sandboxRoot)
	if err != nil || rootInfo.Mode()&os.ModeSymlink != 0 || !rootInfo.IsDir() {
		return 0
	}
	resolvedRoot, err := filepath.EvalSymlinks(sandboxRoot)
	if err != nil {
		return 0
	}
	entries, err := os.ReadDir(sandboxRoot)
	if err != nil {
		return 0
	}
	removed := 0
	for _, entry := range entries {
		fullPath := filepath.Join(sandboxRoot, entry.Name())
		info, lstatErr := os.Lstat(fullPath)
		if lstatErr != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			continue
		}
		resolvedChild, evalErr := filepath.EvalSymlinks(fullPath)
		if evalErr != nil {
			continue
		}
		rel, relErr := filepath.Rel(resolvedRoot, resolvedChild)
		if relErr != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			continue
		}
		if isGCPathActive(fullPath, active) {
			continue
		}
		if !isDirTreeStale(fullPath, info.ModTime(), cutoff) {
			continue
		}
		if rmErr := os.RemoveAll(fullPath); rmErr != nil {
			if logger != nil {
				logger.Debug("daemon temp gc: remove stale sandbox dir failed", "dir", fullPath, "error", rmErr)
			}
			continue
		}
		removed++
		if logger != nil {
			logger.Debug("daemon temp gc: pruned stale sandbox dir", "dir", fullPath)
		}
	}
	return removed
}

func pruneStaleCodexSessionStores(sessionsRoot string, cutoff time.Time, active map[string]struct{}, logger *slog.Logger) int {
	rootInfo, err := os.Lstat(sessionsRoot)
	if err != nil || rootInfo.Mode()&os.ModeSymlink != 0 || !rootInfo.IsDir() {
		return 0
	}
	resolvedRoot, err := filepath.EvalSymlinks(sessionsRoot)
	if err != nil {
		return 0
	}
	entries, err := os.ReadDir(sessionsRoot)
	if err != nil {
		return 0
	}
	removed := 0
	for _, entry := range entries {
		fullPath := filepath.Join(sessionsRoot, entry.Name())
		info, lstatErr := os.Lstat(fullPath)
		if lstatErr != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			continue
		}
		resolvedChild, evalErr := filepath.EvalSymlinks(fullPath)
		if evalErr != nil {
			continue
		}
		rel, relErr := filepath.Rel(resolvedRoot, resolvedChild)
		if relErr != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			continue
		}
		if isGCPathActive(fullPath, active) {
			continue
		}
		if !isDirTreeStale(fullPath, info.ModTime(), cutoff) {
			continue
		}
		if rmErr := os.RemoveAll(fullPath); rmErr != nil {
			if logger != nil {
				logger.Debug("daemon temp gc: remove stale codex session store failed", "dir", fullPath, "error", rmErr)
			}
			continue
		}
		removed++
		if logger != nil {
			logger.Debug("daemon temp gc: pruned stale codex session store", "dir", fullPath)
		}
	}
	return removed
}

var errGCRecentEntry = fs.ErrExist

// isDirTreeStale reports whether dir and all entries beneath it have ModTime
// strictly older than cutoff. It short-circuits as soon as any entry is recent.
func isDirTreeStale(dir string, rootModTime, cutoff time.Time) bool {
	if !rootModTime.Before(cutoff) {
		return false
	}
	walkErr := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			// Be conservative: if an entry cannot be inspected, assume active.
			return errGCRecentEntry
		}
		if path == dir {
			return nil
		}
		info, infoErr := d.Info()
		if infoErr != nil {
			return errGCRecentEntry
		}
		if !info.ModTime().Before(cutoff) {
			return errGCRecentEntry
		}
		return nil
	})
	return walkErr == nil
}
