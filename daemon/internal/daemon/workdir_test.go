package daemon

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestValidateSafeWorkdir(t *testing.T) {
	fakeHome := t.TempDir()
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)

	// Safe paths
	tempSub := filepath.Join(t.TempDir(), "nested", "workspace")
	homeSub := filepath.Join(fakeHome, "ChatBotWorkspace")
	existingSafe := filepath.Join(fakeHome, "projects", "demo")
	if err := os.MkdirAll(existingSafe, 0o755); err != nil {
		t.Fatalf("mkdir existingSafe: %v", err)
	}

	safeLinkDir := t.TempDir()
	safeLink := filepath.Join(safeLinkDir, "safe-link")
	if err := os.Symlink(existingSafe, safeLink); err != nil {
		t.Fatalf("symlink safeLink: %v", err)
	}

	allowed := []struct {
		name string
		path string
	}{
		{name: "t.TempDir", path: t.TempDir()},
		{name: "nonexistent nested temp dir", path: tempSub},
		{name: "default ChatBotWorkspace before creation", path: homeSub},
		{name: "existing subdirectory under HOME", path: existingSafe},
		{name: "symlink to safe subdirectory", path: safeLink},
	}
	for _, tc := range allowed {
		t.Run("allow/"+tc.name, func(t *testing.T) {
			got, err := ValidateSafeWorkdir(tc.path)
			if err != nil {
				t.Fatalf("ValidateSafeWorkdir(%q) unexpected error: %v", tc.path, err)
			}
			want, _ := filepath.Abs(tc.path)
			if got != filepath.Clean(want) {
				t.Fatalf("ValidateSafeWorkdir(%q) = %q, want %q", tc.path, got, filepath.Clean(want))
			}
		})
	}

	// Symlink aliases to unsafe roots
	linkHolder := t.TempDir()
	homeSymlink := filepath.Join(linkHolder, "home-alias")
	if err := os.Symlink(fakeHome, homeSymlink); err != nil {
		t.Fatalf("symlink homeSymlink: %v", err)
	}
	danglingLink := filepath.Join(linkHolder, "dangling")
	if err := os.Symlink(filepath.Join(linkHolder, "does-not-exist"), danglingLink); err != nil {
		t.Fatalf("symlink danglingLink: %v", err)
	}

	rejected := []struct {
		name string
		path string
	}{
		{name: "empty", path: ""},
		{name: "whitespace", path: "   \t "},
		{name: "home itself", path: fakeHome},
		{name: "symlink to home", path: homeSymlink},
		{name: "dangling symlink", path: danglingLink},
	}
	if runtime.GOOS != "windows" {
		etcSymlink := filepath.Join(linkHolder, "etc-alias")
		if err := os.Symlink("/etc", etcSymlink); err != nil {
			t.Fatalf("symlink etcSymlink: %v", err)
		}
		rejected = append(rejected,
			struct{ name, path string }{"root", "/"},
			struct{ name, path string }{"etc", "/etc"},
			struct{ name, path string }{"etc subdir", "/etc/ssh"},
			struct{ name, path string }{"private etc", "/private/etc"},
			struct{ name, path string }{"symlink to etc", etcSymlink},
			struct{ name, path string }{"usr", "/usr"},
			struct{ name, path string }{"usr local", "/usr/local"},
			struct{ name, path string }{"bin", "/bin"},
			struct{ name, path string }{"sbin", "/sbin"},
			struct{ name, path string }{"var exact", "/var"},
			struct{ name, path string }{"private var exact", "/private/var"},
			struct{ name, path string }{"System", "/System"},
			struct{ name, path string }{"System Library", "/System/Library"},
			struct{ name, path string }{"Library", "/Library"},
			struct{ name, path string }{"root home", "/root"},
			struct{ name, path string }{"proc", "/proc"},
			struct{ name, path string }{"sys", "/sys"},
			struct{ name, path string }{"dev", "/dev"},
		)
	}
	for _, tc := range rejected {
		t.Run("reject/"+tc.name, func(t *testing.T) {
			if got, err := ValidateSafeWorkdir(tc.path); err == nil {
				t.Fatalf("ValidateSafeWorkdir(%q) = %q, want error", tc.path, got)
			}
		})
	}
}

func TestDefaultSafeWorkdir(t *testing.T) {
	fakeHome := t.TempDir()
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)

	got := DefaultSafeWorkdir()
	want := filepath.Join(fakeHome, "ChatBotWorkspace")
	if got != want {
		t.Fatalf("DefaultSafeWorkdir() = %q, want %q", got, want)
	}
}

func TestResolveConfigSafeWorkdirDefaultsAndRejections(t *testing.T) {
	fakeHome := t.TempDir()
	cfgHome := t.TempDir()
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)
	t.Setenv("CHATBOT_DAEMON_HOME", cfgHome)
	t.Setenv("CHATBOT_DAEMON_CONFIG", "")
	t.Setenv("CHATBOT_SERVER_URL", "")
	t.Setenv("CHATBOT_TOKEN", "")
	t.Setenv("CHATBOT_WORKDIR", "")
	t.Setenv("CHATBOT_DAEMON_WORKDIR", "")

	// 1. When launched with cwd == $HOME and no explicit workdir, ResolveConfig
	//    must fall back to ~/ChatBotWorkspace and create it.
	origWd, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	if err := os.Chdir(fakeHome); err != nil {
		t.Fatalf("chdir fakeHome: %v", err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWd) })

	resolved, err := ResolveConfig(ConfigOverrides{})
	if err != nil {
		t.Fatalf("ResolveConfig from $HOME failed: %v", err)
	}
	wantDefault := filepath.Join(fakeHome, "ChatBotWorkspace")
	if resolved.Workdir != wantDefault {
		t.Fatalf("ResolveConfig workdir = %q, want %q", resolved.Workdir, wantDefault)
	}
	if info, statErr := os.Stat(wantDefault); statErr != nil || !info.IsDir() {
		t.Fatalf("expected default workdir %q to be created as directory, err=%v", wantDefault, statErr)
	}

	// 2. Explicit CLI --workdir pointing to $HOME or /etc must return error.
	if _, err := ResolveConfig(ConfigOverrides{Workdir: fakeHome}); err == nil {
		t.Fatal("expected ResolveConfig to reject explicit --workdir=$HOME")
	}
	if runtime.GOOS != "windows" {
		if _, err := ResolveConfig(ConfigOverrides{Workdir: "/"}); err == nil {
			t.Fatal("expected ResolveConfig to reject explicit --workdir=/")
		}
		if _, err := ResolveConfig(ConfigOverrides{Workdir: "/etc"}); err == nil {
			t.Fatal("expected ResolveConfig to reject explicit --workdir=/etc")
		}
	}

	// 3. Explicit CHATBOT_DAEMON_WORKDIR pointing to $HOME must return error.
	t.Setenv("CHATBOT_DAEMON_WORKDIR", fakeHome)
	if _, err := ResolveConfig(ConfigOverrides{}); err == nil {
		t.Fatal("expected ResolveConfig to reject unsafe CHATBOT_DAEMON_WORKDIR")
	}
	t.Setenv("CHATBOT_DAEMON_WORKDIR", "")

	// 4. Explicit saved.Workdir pointing to $HOME must return error.
	if err := SaveConfig(SavedConfig{
		ServerURL: "http://127.0.0.1:7900",
		Token:     "pat_123",
		DaemonID:  "daemon-1",
		Workdir:   fakeHome,
	}); err != nil {
		t.Fatalf("SaveConfig: %v", err)
	}
	if _, err := ResolveConfig(ConfigOverrides{}); err == nil {
		t.Fatal("expected ResolveConfig to reject unsafe saved.Workdir")
	}
}

func TestEnsureNonOwnerSandboxDir(t *testing.T) {
	base := t.TempDir()

	// Valid group ID
	got, err := EnsureNonOwnerSandboxDir(base, "grp-alpha_42")
	if err != nil {
		t.Fatalf("EnsureNonOwnerSandboxDir(valid): %v", err)
	}
	want := filepath.Join(base, ".chatbot-sandbox", "grp-alpha_42")
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	info, err := os.Stat(got)
	if err != nil || !info.IsDir() {
		t.Fatalf("expected sandbox dir %q to exist, err=%v", got, err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o700 {
		t.Fatalf("sandbox dir mode = %o, want 0700", info.Mode().Perm())
	}

	// Empty and invalid / traversal group IDs must fall back to "default"
	wantDefault := filepath.Join(base, ".chatbot-sandbox", "default")
	invalidGroupIDs := []string{
		"",
		"   ",
		"..",
		"../escape",
		"grp/nested",
		`grp\nested`,
		"grp with space",
		"grp:colon",
		strings.Repeat("a", 65),
	}
	for _, gid := range invalidGroupIDs {
		dir, err := EnsureNonOwnerSandboxDir(base, gid)
		if err != nil {
			t.Fatalf("EnsureNonOwnerSandboxDir(%q) unexpected error: %v", gid, err)
		}
		if dir != wantDefault {
			t.Fatalf("EnsureNonOwnerSandboxDir(%q) = %q, want %q", gid, dir, wantDefault)
		}
	}

	// Pre-planted symlink inside .chatbot-sandbox pointing outside must fail closed
	outside := t.TempDir()
	symlinkTarget := filepath.Join(base, ".chatbot-sandbox", "grp-symlink")
	if err := os.Symlink(outside, symlinkTarget); err != nil {
		t.Fatalf("symlink: %v", err)
	}
	if _, err := EnsureNonOwnerSandboxDir(base, "grp-symlink"); err == nil {
		t.Fatal("expected EnsureNonOwnerSandboxDir to reject symlink escape")
	}

	// Unsafe base workdir must fail closed
	fakeHome := t.TempDir()
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)
	if _, err := EnsureNonOwnerSandboxDir(fakeHome, "grp-1"); err == nil {
		t.Fatal("expected EnsureNonOwnerSandboxDir to reject $HOME as baseWorkdir")
	}
}

func TestIsBlockedEnvKey(t *testing.T) {
	blocked := []string{
		"",
		"   ",
		"PATH",
		"path",
		"HOME",
		"home",
		"USERPROFILE",
		"USER",
		"LOGNAME",
		"SHELL",
		"TERM",
		"TMPDIR",
		"tmpdir",
		"TMP",
		"TEMP",
		"PWD",
		"OLDPWD",
		"IFS",
		"ENV",
		"BASH_ENV",
		"LD_PRELOAD",
		"LD_LIBRARY_PATH",
		"ld_audit",
		"DYLD_INSERT_LIBRARIES",
		"DYLD_LIBRARY_PATH",
		"dyld_framework_path",
		"CODEX_HOME",
		"codex_home",
		"CLAUDE_CONFIG_DIR",
		"OPENCODE_CONFIG",
		"OPENCODE_CONFIG_DIR",
		"CHATBOT_TOKEN",
		"CHATBOT_DAEMON_WORKDIR",
		"chatbot_sidebar_browser_token",
		"MULTICA_TOKEN",
		"multica_server_url",
	}
	for _, k := range blocked {
		if !isBlockedEnvKey(k) {
			t.Errorf("isBlockedEnvKey(%q) = false, want true", k)
		}
	}

	allowed := []string{
		"OPENAI_API_KEY",
		"ANTHROPIC_BASE_URL",
		"OWNER_SECRET",
		"HTTP_PROXY",
		"MY_CUSTOM_FLAG",
		"GOFLAGS",
	}
	for _, k := range allowed {
		if isBlockedEnvKey(k) {
			t.Errorf("isBlockedEnvKey(%q) = true, want false", k)
		}
	}
}
