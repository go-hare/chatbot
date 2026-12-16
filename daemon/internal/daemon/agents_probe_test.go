package daemon

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestResolveAgentsViaLoginShellHonorsCallerContext(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("login shell resolution is Unix-only")
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	started := time.Now()
	got := resolveAgentsViaLoginShell(ctx, []string{"sh"})
	if got != nil {
		t.Fatalf("expected nil result on cancelled context, got %#v", got)
	}
	if elapsed := time.Since(started); elapsed > 500*time.Millisecond {
		t.Fatalf("cancelled resolveAgentsViaLoginShell took %s, want immediate return", elapsed)
	}

	// Ensure cachedShellResolvedAgents does not cache a cancelled lookup.
	shellResolveMu.Lock()
	shellResolveCache = nil
	shellResolveMu.Unlock()

	if cached := cachedShellResolvedAgents(ctx); len(cached) != 0 {
		t.Fatalf("expected empty map on cancelled context, got %#v", cached)
	}
	shellResolveMu.Lock()
	wasCached := shellResolveCache != nil
	shellResolveMu.Unlock()
	if wasCached {
		t.Fatal("cancelled lookup must not populate shellResolveCache")
	}
}

func TestIsExecutableFile(t *testing.T) {
	dir := t.TempDir()
	if isExecutableFile(dir) {
		t.Fatal("directory must not be reported as executable file")
	}
	if isExecutableFile(filepath.Join(dir, "does-not-exist")) {
		t.Fatal("missing file must not be reported as executable")
	}
	if runtime.GOOS != "windows" {
		nonExec := filepath.Join(dir, "readme.txt")
		if err := os.WriteFile(nonExec, []byte("hello"), 0o644); err != nil {
			t.Fatal(err)
		}
		if isExecutableFile(nonExec) {
			t.Fatal("non-executable file must return false")
		}
		execFile := filepath.Join(dir, "tool")
		if err := os.WriteFile(execFile, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		if !isExecutableFile(execFile) {
			t.Fatal("executable file must return true")
		}
	}
}

func TestFilterSupportedProbedAgentsMinVersion(t *testing.T) {
	in := []ProbedAgent{
		{Platform: "claude", Version: "2.1.50"},
		{Platform: "codex", Version: "0.99.0"},      // below 0.100.0 -> rejected
		{Platform: "opencode", Version: "1.1.0"},    // below 1.1.54 -> rejected
		{Platform: "cursor", Version: "2026.01.01"}, // no min version -> supported
		{Platform: "claude", Version: ""},           // missing version -> kept
		{Platform: "codex", Version: "unparseable"}, // unparseable -> kept
	}

	supported, rejected := FilterSupportedProbedAgents(in)
	if len(supported) != 4 {
		t.Fatalf("supported len = %d (%+v), want 4", len(supported), supported)
	}
	if len(rejected) != 2 {
		t.Fatalf("rejected len = %d (%+v), want 2", len(rejected), rejected)
	}
	if rejected[0].Agent.Platform != "codex" || rejected[0].Err == nil {
		t.Fatalf("unexpected rejected[0]: %+v", rejected[0])
	}
	if rejected[1].Agent.Platform != "opencode" || rejected[1].Err == nil {
		t.Fatalf("unexpected rejected[1]: %+v", rejected[1])
	}
}
