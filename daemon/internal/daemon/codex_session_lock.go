package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	codexSessionWriterLockDirName = "codex-session-locks"
	codexSessionWriterLockPoll    = 25 * time.Millisecond
)

// codexSessionWriterLock serializes writers to one persistent Codex session
// store across both concurrent goroutines in one daemon and sibling daemon
// processes. Codex's own writer lock lives inside each per-task CODEX_HOME,
// so two tasks mounting the same persistent sessions directory need an
// external store-scoped advisory lock to prevent concurrent rollout appends.
type codexSessionWriterLock struct {
	file *os.File
	once sync.Once
}

func managedCodexSessionLocksRoot() string {
	if cfgPath, err := ConfigPath(); err == nil && strings.TrimSpace(cfgPath) != "" {
		return filepath.Join(filepath.Dir(cfgPath), codexSessionWriterLockDirName)
	}
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		return filepath.Join(home, ".chatbot-daemon", codexSessionWriterLockDirName)
	}
	return filepath.Join(os.TempDir(), "chatbot-daemon-"+codexSessionWriterLockDirName)
}

func codexSessionWriterLockPath(store string) string {
	sum := sha256.Sum256([]byte(filepath.Clean(store)))
	return filepath.Join(managedCodexSessionLocksRoot(), hex.EncodeToString(sum[:])+".lock")
}

// acquireCodexSessionWriterLock waits until no other task is writing to store.
// The lock lives outside the session store directory so store GC never unlinks
// an active coordination inode. The OS releases the lock automatically if the
// holding process crashes. onWait is invoked at most once when contention is
// first observed.
func acquireCodexSessionWriterLock(ctx context.Context, store string, onWait func()) (*codexSessionWriterLock, error) {
	store = strings.TrimSpace(store)
	if store == "" {
		return nil, nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	path := codexSessionWriterLockPath(store)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("create codex session writer lock dir: %w", err)
	}
	f, err := openCodexLockFile(path)
	if err != nil {
		return nil, fmt.Errorf("open codex session writer lock %s: %w", path, err)
	}

	announced := false
	ticker := time.NewTicker(codexSessionWriterLockPoll)
	defer ticker.Stop()
	for {
		locked, lockErr := lockCodexFileExclusiveNonBlocking(f)
		if lockErr != nil {
			_ = f.Close()
			return nil, fmt.Errorf("lock codex session store %s: %w", store, lockErr)
		}
		if locked {
			return &codexSessionWriterLock{file: f}, nil
		}
		if !announced {
			announced = true
			if onWait != nil {
				onWait()
			}
		}
		select {
		case <-ctx.Done():
			_ = f.Close()
			return nil, fmt.Errorf("wait for codex session writer lock: %w", ctx.Err())
		case <-ticker.C:
		}
	}
}

// Release drops the advisory lock. It is safe to call more than once.
func (l *codexSessionWriterLock) Release() {
	if l == nil {
		return
	}
	l.once.Do(func() {
		if l.file != nil {
			_ = unlockCodexFile(l.file)
			_ = l.file.Close()
			l.file = nil
		}
	})
}
