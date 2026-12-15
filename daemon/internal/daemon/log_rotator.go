package daemon

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

const (
	DefaultDaemonLogMaxBytes   = 20 * 1024 * 1024 // 20 MiB
	DefaultDaemonLogMaxBackups = 3
)

// DefaultDaemonLogPath returns the path to ~/.chatbot-daemon/daemon.log.
func DefaultDaemonLogPath() (string, error) {
	dir, err := ConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "daemon.log"), nil
}

// RotatingLogWriter appends logs to a size-bounded file and rotates up to
// maxBackups numbered archives (<path>.1 .. <path>.N).
type RotatingLogWriter struct {
	path       string
	maxBytes   int64
	maxBackups int

	mu   sync.Mutex
	file *os.File
	size int64
}

// OpenDaemonLogWriter opens path for size-bounded rotating log writes.
func OpenDaemonLogWriter(path string, maxBytes int64, maxBackups int) (io.WriteCloser, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil, fmt.Errorf("daemon log path is empty")
	}
	if maxBytes <= 0 {
		maxBytes = DefaultDaemonLogMaxBytes
	}
	if maxBackups <= 0 {
		maxBackups = DefaultDaemonLogMaxBackups
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("create daemon log dir: %w", err)
	}
	w := &RotatingLogWriter{
		path:       path,
		maxBytes:   maxBytes,
		maxBackups: maxBackups,
	}
	if err := w.openLocked(); err != nil {
		return nil, err
	}
	return w, nil
}

func (w *RotatingLogWriter) openLocked() error {
	f, err := os.OpenFile(w.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return fmt.Errorf("open daemon log %s: %w", w.path, err)
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return fmt.Errorf("stat daemon log %s: %w", w.path, err)
	}
	w.file = f
	w.size = info.Size()
	return nil
}

func (w *RotatingLogWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	if w.file == nil {
		if err := w.openLocked(); err != nil {
			return 0, err
		}
	}
	if w.size > 0 && w.size+int64(len(p)) > w.maxBytes {
		_ = w.rotateLocked()
	}
	n, err := w.file.Write(p)
	w.size += int64(n)
	return n, err
}

func (w *RotatingLogWriter) rotateLocked() error {
	if w.file != nil {
		_ = w.file.Close()
		w.file = nil
	}
	for i := w.maxBackups - 1; i >= 1; i-- {
		src := w.path + "." + strconv.Itoa(i)
		dst := w.path + "." + strconv.Itoa(i+1)
		_ = os.Remove(dst)
		_ = os.Rename(src, dst)
	}
	firstBackup := w.path + ".1"
	_ = os.Remove(firstBackup)
	if err := os.Rename(w.path, firstBackup); err != nil {
		// Fall back to truncating in-place (e.g. if another process holds a handle on Windows).
		f, openErr := os.OpenFile(w.path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if openErr != nil {
			return openErr
		}
		w.file = f
		w.size = 0
		return nil
	}
	return w.openLocked()
}

func (w *RotatingLogWriter) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return nil
	}
	err := w.file.Close()
	w.file = nil
	return err
}
