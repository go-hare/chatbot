package daemon

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const defaultMaxPersistedSessions = 500

type persistedSessionEntry struct {
	SessionID string `json:"sessionId"`
	UpdatedAt int64  `json:"updatedAt"`
}

// SessionStore persists CLI resume session IDs to a JSON file with atomic
// 0600 writes and bounded LRU eviction. When path is empty, it operates purely
// in memory without touching disk.
type SessionStore struct {
	path       string
	maxEntries int
	logger     *slog.Logger
	nowFn      func() int64

	mu      sync.RWMutex
	entries map[string]persistedSessionEntry
	lastTS  int64
}

// NewSessionStore constructs a SessionStore backed by path (or memory-only when path is empty).
func NewSessionStore(path string, logger *slog.Logger) *SessionStore {
	if logger == nil {
		logger = slog.Default()
	}
	return &SessionStore{
		path:       strings.TrimSpace(path),
		maxEntries: defaultMaxPersistedSessions,
		logger:     logger,
		nowFn:      func() int64 { return time.Now().UnixMilli() },
		entries:    make(map[string]persistedSessionEntry),
	}
}

// Load reads persisted sessions from disk when a backing path is configured.
// Missing or corrupt files are ignored safely (logging a warning on read/parse
// errors) so daemon startup never crashes.
func (s *SessionStore) Load() {
	if s.path == "" {
		return
	}

	raw, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return
		}
		s.logger.Warn("failed reading persisted sessions file; starting with empty session store",
			"path", s.path,
			"error", err,
		)
		return
	}

	if len(strings.TrimSpace(string(raw))) == 0 {
		return
	}

	var decoded map[string]persistedSessionEntry
	if err := json.Unmarshal(raw, &decoded); err != nil {
		s.logger.Warn("corrupt persisted sessions file; ignoring and starting with empty session store",
			"path", s.path,
			"error", err,
		)
		return
	}

	cleaned := make(map[string]persistedSessionEntry, len(decoded))
	var maxTS int64
	for k, v := range decoded {
		key := strings.TrimSpace(k)
		sid := strings.TrimSpace(v.SessionID)
		if key == "" || sid == "" {
			continue
		}
		cleaned[key] = persistedSessionEntry{
			SessionID: sid,
			UpdatedAt: v.UpdatedAt,
		}
		if v.UpdatedAt > maxTS {
			maxTS = v.UpdatedAt
		}
	}

	s.mu.Lock()
	s.entries = cleaned
	if maxTS > s.lastTS {
		s.lastTS = maxTS
	}
	s.evictLocked()
	s.mu.Unlock()
}

// Get returns the saved session ID for sessionKey, or "" when absent.
func (s *SessionStore) Get(sessionKey string) string {
	key := strings.TrimSpace(sessionKey)
	if key == "" {
		return ""
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.entries[key].SessionID
}

// Len returns the number of currently stored session entries.
func (s *SessionStore) Len() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.entries)
}

// Set saves sessionID for sessionKey, enforces the max-entry LRU cap, and
// atomically persists the store to disk when configured with a path.
func (s *SessionStore) Set(sessionKey, sessionID string) error {
	key := strings.TrimSpace(sessionKey)
	sid := strings.TrimSpace(sessionID)
	if key == "" || sid == "" {
		return nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	ts := s.nowFn()
	if ts <= s.lastTS {
		ts = s.lastTS + 1
	}
	s.lastTS = ts

	s.entries[key] = persistedSessionEntry{
		SessionID: sid,
		UpdatedAt: ts,
	}
	s.evictLocked()
	return s.persistLocked()
}

// Delete removes sessionKey from the store and atomically persists the update
// when configured with a path.
func (s *SessionStore) Delete(sessionKey string) error {
	key := strings.TrimSpace(sessionKey)
	if key == "" {
		return nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if _, exists := s.entries[key]; !exists {
		return nil
	}
	delete(s.entries, key)
	return s.persistLocked()
}

func (s *SessionStore) evictLocked() {
	if s.maxEntries <= 0 || len(s.entries) <= s.maxEntries {
		return
	}
	type item struct {
		key       string
		updatedAt int64
	}
	all := make([]item, 0, len(s.entries))
	for k, v := range s.entries {
		all = append(all, item{key: k, updatedAt: v.UpdatedAt})
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].updatedAt != all[j].updatedAt {
			return all[i].updatedAt < all[j].updatedAt
		}
		return all[i].key < all[j].key
	})
	excess := len(s.entries) - s.maxEntries
	for i := 0; i < excess; i++ {
		delete(s.entries, all[i].key)
	}
}

func (s *SessionStore) persistLocked() error {
	if s.path == "" {
		return nil
	}
	data, err := json.MarshalIndent(s.entries, "", "  ")
	if err != nil {
		return fmt.Errorf("encode sessions: %w", err)
	}
	data = append(data, '\n')
	return writeSessionsAtomic(s.path, data)
}

func writeSessionsAtomic(path string, data []byte) error {
	if fi, err := os.Lstat(path); err == nil && fi.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("refusing to overwrite symlink %s", path)
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create sessions dir %s: %w", dir, err)
	}
	tmpFile, err := os.CreateTemp(dir, ".sessions-*.tmp")
	if err != nil {
		return fmt.Errorf("create temp sessions file: %w", err)
	}
	tmp := tmpFile.Name()
	cleanup := func() {
		_ = os.Remove(tmp)
	}
	if err := tmpFile.Chmod(0o600); err != nil {
		_ = tmpFile.Close()
		cleanup()
		return fmt.Errorf("chmod temp sessions file: %w", err)
	}
	if _, err := tmpFile.Write(data); err != nil {
		_ = tmpFile.Close()
		cleanup()
		return fmt.Errorf("write temp sessions file: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		cleanup()
		return fmt.Errorf("sync temp sessions file: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		cleanup()
		return fmt.Errorf("close temp sessions file: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		cleanup()
		return fmt.Errorf("commit sessions file: %w", err)
	}
	_ = syncTerminalReportDir(dir)
	return nil
}
