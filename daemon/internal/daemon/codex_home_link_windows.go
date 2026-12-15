//go:build windows

package daemon

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"
)

// createCodexDirLink tries os.Symlink first (requires Developer Mode or admin
// on Windows). If that fails, it falls back to a directory junction (mklink /J)
// which works without elevated privileges and crosses volumes.
func createCodexDirLink(src, dst string) error {
	if err := os.Symlink(src, dst); err == nil {
		return nil
	}
	cmd := exec.Command("cmd", "/c", "mklink", "/J", dst, src)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("mklink /J %s %s: %s: %w", dst, src, out, err)
	}
	return nil
}

// createCodexFileLink tries os.Symlink first. If that fails (e.g. Windows
// without Developer Mode), it falls back to copying the file so Codex still
// sees auth.json, model catalogs, and other referenced config files.
func createCodexFileLink(src, dst string) error {
	if err := os.Symlink(src, dst); err == nil {
		return nil
	}
	return copyCodexFile(src, dst)
}
