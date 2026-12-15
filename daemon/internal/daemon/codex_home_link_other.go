//go:build !windows

package daemon

import "os"

func createCodexDirLink(src, dst string) error {
	return os.Symlink(src, dst)
}

func createCodexFileLink(src, dst string) error {
	return os.Symlink(src, dst)
}
