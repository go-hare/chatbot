package daemon

import (
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
)

func TestSessionStoreSaveLoadPermissionsAndDelete(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	path := filepath.Join(dir, "nested", "sessions.json")
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	store1 := NewSessionStore(path, logger)
	store1.Load() // missing file must be a safe no-op
	if store1.Len() != 0 {
		t.Fatalf("expected empty store on missing file, got %d", store1.Len())
	}

	if err := store1.Set("rt-claude:grp-1:ag-1", "sess-aaa"); err != nil {
		t.Fatalf("Set #1: %v", err)
	}
	if err := store1.Set("rt-codex:grp-2:ag-2", "sess-bbb"); err != nil {
		t.Fatalf("Set #2: %v", err)
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat sessions.json: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("sessions.json perm = %o, want 0600", info.Mode().Perm())
	}

	// Verify no leftover temp files remain after atomic rename.
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".sessions-") {
			t.Fatalf("unexpected leftover temp file %q", e.Name())
		}
	}

	// Reload into a brand-new store instance.
	store2 := NewSessionStore(path, logger)
	store2.Load()
	if got := store2.Get("rt-claude:grp-1:ag-1"); got != "sess-aaa" {
		t.Fatalf("reloaded key 1 = %q, want sess-aaa", got)
	}
	if got := store2.Get("rt-codex:grp-2:ag-2"); got != "sess-bbb" {
		t.Fatalf("reloaded key 2 = %q, want sess-bbb", got)
	}

	// Delete one key and verify deletion persists across reload.
	if err := store2.Delete("rt-claude:grp-1:ag-1"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if got := store2.Get("rt-claude:grp-1:ag-1"); got != "" {
		t.Fatalf("deleted key still present in memory: %q", got)
	}

	store3 := NewSessionStore(path, logger)
	store3.Load()
	if got := store3.Get("rt-claude:grp-1:ag-1"); got != "" {
		t.Fatalf("deleted key resurrected after reload: %q", got)
	}
	if got := store3.Get("rt-codex:grp-2:ag-2"); got != "sess-bbb" {
		t.Fatalf("surviving key = %q, want sess-bbb", got)
	}
}

func TestSessionStoreLRUEvictionOver500(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "sessions.json")
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	store := NewSessionStore(path, logger)
	var clock int64 = 1000
	store.nowFn = func() int64 {
		clock++
		return clock
	}

	// Insert 500 entries: key-000 .. key-499.
	for i := 0; i < 500; i++ {
		if err := store.Set(fmt.Sprintf("key-%03d", i), fmt.Sprintf("sess-%03d", i)); err != nil {
			t.Fatalf("Set %d: %v", i, err)
		}
	}

	// Refresh key-000 so it becomes the most recently updated entry.
	if err := store.Set("key-000", "sess-000-refreshed"); err != nil {
		t.Fatalf("refresh key-000: %v", err)
	}

	// Insert 5 more entries -> total 505 -> oldest 5 untouched (key-001..key-005) must be evicted.
	for i := 500; i < 505; i++ {
		if err := store.Set(fmt.Sprintf("key-%03d", i), fmt.Sprintf("sess-%03d", i)); err != nil {
			t.Fatalf("Set %d: %v", i, err)
		}
	}

	if store.Len() != 500 {
		t.Fatalf("store.Len() = %d, want 500", store.Len())
	}

	// Reload from disk to verify the persisted file also reflects the exact cap and eviction.
	reloaded := NewSessionStore(path, logger)
	reloaded.Load()
	if reloaded.Len() != 500 {
		t.Fatalf("reloaded.Len() = %d, want 500", reloaded.Len())
	}
	if got := reloaded.Get("key-000"); got != "sess-000-refreshed" {
		t.Fatalf("refreshed key-000 = %q, want sess-000-refreshed", got)
	}
	for i := 1; i <= 5; i++ {
		k := fmt.Sprintf("key-%03d", i)
		if got := reloaded.Get(k); got != "" {
			t.Errorf("expected oldest entry %s to be evicted, got %q", k, got)
		}
	}
	for _, kept := range []string{"key-006", "key-499", "key-504"} {
		if got := reloaded.Get(kept); got == "" {
			t.Errorf("expected newer entry %s to be retained", kept)
		}
	}
}

func TestSessionStoreCorruptFileRecovery(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "sessions.json")
	if err := os.WriteFile(path, []byte("{not valid json!!!"), 0o600); err != nil {
		t.Fatalf("write corrupt file: %v", err)
	}

	var logBuf lockedBuffer
	logger := slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelWarn}))

	store := NewSessionStore(path, logger)
	store.Load()
	if store.Len() != 0 {
		t.Fatalf("expected empty store after corrupt file load, got %d", store.Len())
	}
	if !strings.Contains(logBuf.String(), "corrupt persisted sessions file") {
		t.Fatalf("expected warning log on corrupt file, got:\n%s", logBuf.String())
	}

	// Subsequent Set must recover cleanly and overwrite the corrupt file.
	if err := store.Set("rt-1:sk-1", "sess-recovered"); err != nil {
		t.Fatalf("Set after corrupt recovery: %v", err)
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read recovered file: %v", err)
	}
	var decoded map[string]persistedSessionEntry
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("recovered file is not valid JSON: %v\n%s", err, string(raw))
	}
	if decoded["rt-1:sk-1"].SessionID != "sess-recovered" {
		t.Fatalf("recovered entry = %+v, want sess-recovered", decoded["rt-1:sk-1"])
	}
}

func TestSessionStoreMemoryOnlyWhenPathEmpty(t *testing.T) {
	t.Parallel()

	store := NewSessionStore("", slog.New(slog.NewTextHandler(io.Discard, nil)))
	store.Load()
	if err := store.Set("rt-1:k1", "sess-1"); err != nil {
		t.Fatalf("Set: %v", err)
	}
	if got := store.Get("rt-1:k1"); got != "sess-1" {
		t.Fatalf("Get = %q, want sess-1", got)
	}
	if err := store.Delete("rt-1:k1"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if got := store.Get("rt-1:k1"); got != "" {
		t.Fatalf("Get after Delete = %q, want empty", got)
	}
}

func TestSessionStoreConcurrentAccess(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "sessions.json")
	store := NewSessionStore(path, slog.New(slog.NewTextHandler(io.Discard, nil)))

	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 20; i++ {
				key := fmt.Sprintf("rt-%d:k-%d", id, i%5)
				if err := store.Set(key, fmt.Sprintf("sess-%d-%d", id, i)); err != nil {
					t.Errorf("Set(%s): %v", key, err)
				}
				_ = store.Get(key)
				if i%7 == 0 {
					if err := store.Delete(key); err != nil {
						t.Errorf("Delete(%s): %v", key, err)
					}
				}
			}
		}(g)
	}
	wg.Wait()

	reloaded := NewSessionStore(path, slog.New(slog.NewTextHandler(io.Discard, nil)))
	reloaded.Load()
	if reloaded.Len() != store.Len() {
		t.Fatalf("reloaded.Len() = %d, want %d", reloaded.Len(), store.Len())
	}
}
