package daemon

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRunDaemonTempGCPrunesOnlyStaleInactiveTempAndSandboxDirs(t *testing.T) {
	tempRoot := t.TempDir()
	baseWorkdir := t.TempDir()
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	maxAge := 24 * time.Hour
	staleTime := now.Add(-25 * time.Hour)
	freshTime := now.Add(-2 * time.Hour)

	mkDirWithAge := func(path string, mod time.Time) string {
		t.Helper()
		if err := os.MkdirAll(path, 0o700); err != nil {
			t.Fatal(err)
		}
		f := filepath.Join(path, "file.txt")
		if err := os.WriteFile(f, []byte("data"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(f, mod, mod); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, mod, mod); err != nil {
			t.Fatal(err)
		}
		return path
	}

	// 1. Stale temp dirs with all 4 ChatBot prefixes -> MUST be pruned.
	staleTempDirs := []string{
		mkDirWithAge(filepath.Join(tempRoot, "chatbot-sandbox-tmp-old"), staleTime),
		mkDirWithAge(filepath.Join(tempRoot, "chatbot-task-attachments-old"), staleTime),
		mkDirWithAge(filepath.Join(tempRoot, "chatbot-task-kb-old"), staleTime),
		mkDirWithAge(filepath.Join(tempRoot, "chatbot-cursor-data-old"), staleTime),
	}

	// 2. Fresh temp dir -> MUST be preserved.
	freshTemp := mkDirWithAge(filepath.Join(tempRoot, "chatbot-cursor-data-fresh"), freshTime)

	// 3. Stale temp dir in activeDirs -> MUST be preserved.
	activeTemp := mkDirWithAge(filepath.Join(tempRoot, "chatbot-task-attachments-active"), staleTime)

	// 4. Stale unrelated temp dir -> MUST be preserved.
	unrelatedTemp := mkDirWithAge(filepath.Join(tempRoot, "other-app-tmp-old"), staleTime)

	// 5. Symlink matching prefix -> MUST NOT be followed or removed.
	symlinkTarget := mkDirWithAge(filepath.Join(t.TempDir(), "outside-target"), staleTime)
	symlinkTemp := filepath.Join(tempRoot, "chatbot-cursor-data-symlink")
	if err := os.Symlink(symlinkTarget, symlinkTemp); err != nil {
		t.Fatal(err)
	}

	// 6. Sandbox dirs under <baseWorkdir>/.chatbot-sandbox/:
	sandboxRoot := filepath.Join(baseWorkdir, sandboxRootDirName)
	staleSandbox := mkDirWithAge(filepath.Join(sandboxRoot, "grp-stale"), staleTime)
	activeSandbox := mkDirWithAge(filepath.Join(sandboxRoot, "grp-active"), staleTime)
	// Dir with old dir mtime but recently modified nested file -> MUST be preserved!
	recentFileSandbox := mkDirWithAge(filepath.Join(sandboxRoot, "grp-recent-file"), staleTime)
	if err := os.Chtimes(filepath.Join(recentFileSandbox, "file.txt"), freshTime, freshTime); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(recentFileSandbox, staleTime, staleTime); err != nil {
		t.Fatal(err)
	}

	activeDirs := map[string]struct{}{
		activeTemp:    {},
		activeSandbox: {},
	}

	removed := runDaemonTempGCIn(tempRoot, baseWorkdir, now, maxAge, activeDirs, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if removed != 5 {
		t.Fatalf("removed = %d, want 5 (4 stale temp dirs + 1 stale sandbox dir)", removed)
	}

	for _, p := range append(staleTempDirs, staleSandbox) {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Errorf("expected stale dir %s to be pruned, stat err=%v", p, err)
		}
	}

	preserved := []string{freshTemp, activeTemp, unrelatedTemp, symlinkTarget, activeSandbox, recentFileSandbox}
	for _, p := range preserved {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("expected dir %s to be preserved, stat err=%v", p, err)
		}
	}
	if _, err := os.Lstat(symlinkTemp); err != nil {
		t.Errorf("expected symlink %s to remain untouched, lstat err=%v", symlinkTemp, err)
	}
}
