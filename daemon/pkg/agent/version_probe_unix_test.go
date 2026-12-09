//go:build !windows

package agent

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// fakeHermesForVersionProbe writes a fake hermes that appends each argv it is
// called with to a log, one line per invocation, and answers with body. It
// returns the script path and the log path.
func fakeHermesForVersionProbe(t *testing.T, body string) (string, string) {
	t.Helper()
	dir := t.TempDir()
	script := filepath.Join(dir, "hermes")
	record := filepath.Join(dir, "argv.log")
	content := fmt.Sprintf("#!/bin/sh\nprintf '%%s\\n' \"$*\" >> %q\n%s\n", record, body)
	writeTestExecutable(t, script, []byte(content))
	return script, record
}

func readProbeInvocations(t *testing.T, record string) []string {
	t.Helper()
	data, err := os.ReadFile(record)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		t.Fatalf("read argv log: %v", err)
	}
	return strings.Split(strings.TrimRight(string(data), "\n"), "\n")
}

// MUL-9132: `hermes --version` runs an update check against GitHub, so the
func TestDetectVersionNonzeroExitIsNotATimeout(t *testing.T) {
	script, _ := fakeHermesForVersionProbe(t, `exit 3`)
	_, err := DetectVersion(context.Background(), Command{Path: script})
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 3 || errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("version probe error = %v, want ordinary exit status 3", err)
	}
}

// Every other provider keeps the plain `--version` probe.
func TestDetectVersionOtherProvidersKeepRootVersion(t *testing.T) {
	script, record := fakeHermesForVersionProbe(t, `echo 1.2.3`)

	if _, err := DetectVersion(context.Background(), Command{Path: script}.ForVersionProbe("claude")); err != nil {
		t.Fatalf("DetectVersion: %v", err)
	}
	if got, want := readProbeInvocations(t, record), []string{"--version"}; strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("invocations = %q, want %q", got, want)
	}
}
