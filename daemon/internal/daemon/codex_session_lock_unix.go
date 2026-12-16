//go:build !windows

package daemon

import (
	"os"

	"golang.org/x/sys/unix"
)

func openCodexLockFile(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
}

func lockCodexFileExclusiveNonBlocking(f *os.File) (bool, error) {
	err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB)
	if err == nil {
		return true, nil
	}
	if err == unix.EWOULDBLOCK {
		return false, nil
	}
	return false, err
}

func unlockCodexFile(f *os.File) error {
	return unix.Flock(int(f.Fd()), unix.LOCK_UN)
}
