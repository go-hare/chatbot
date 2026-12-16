package daemon

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestStripCodexSkillsConfigEntries(t *testing.T) {
	input := strings.Join([]string{
		`model = "gpt-5.4"`,
		`model_catalog_json = "cc-switch-model-catalog.json"`,
		``,
		`[[skills.config]]`,
		`name = "superpowers:brainstorming"`,
		`enabled = true`,
		``,
		`[[skills.config]]`,
		`path = "/tmp/my-skill"`,
		``,
		`[mcp_servers.local]`,
		`url = "http://127.0.0.1:9999/mcp"`,
		``,
	}, "\n")

	got := stripCodexSkillsConfigEntries(input)
	if strings.Contains(got, "[[skills.config]]") || strings.Contains(got, "superpowers:brainstorming") {
		t.Fatalf("expected [[skills.config]] blocks to be stripped, got:\n%s", got)
	}
	for _, want := range []string{
		`model = "gpt-5.4"`,
		`model_catalog_json = "cc-switch-model-catalog.json"`,
		`[mcp_servers.local]`,
		`url = "http://127.0.0.1:9999/mcp"`,
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("expected %q to be preserved, got:\n%s", want, got)
		}
	}
}

func TestExtractCodexReferencedPaths(t *testing.T) {
	cfg := strings.Join([]string{
		`# comment`,
		`model_catalog_json = "cc-switch-model-catalog.json" # inline comment`,
		`model_instructions_file = 'prompts/custom.md'`,
		`experimental_instructions_file = "legacy.md"`,
		`[features]`,
		`model_catalog_json = "ignored-inside-table.json"`,
	}, "\n")

	got := extractCodexReferencedPaths(cfg)
	want := []string{"cc-switch-model-catalog.json", "prompts/custom.md", "legacy.md"}
	if len(got) != len(want) {
		t.Fatalf("extractCodexReferencedPaths = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("extractCodexReferencedPaths[%d] = %q, want %q", i, got[i], want[i])
		}
	}
}

func TestSyncManagedCodexHomeMaterializesCatalogRefreshesAuthAndIsolatesDesktopState(t *testing.T) {
	src := t.TempDir()
	dst := t.TempDir()

	// Seed shared ~/.codex layout matching a real Windows + Codex Desktop + cc-switch machine.
	bundledSrc := filepath.Join(src, ".tmp", "bundled-marketplaces", "openai-bundled")
	if err := os.MkdirAll(bundledSrc, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bundledSrc, "manifest.json"), []byte(`{"ok":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	skillsSrc := filepath.Join(src, "skills", "demo")
	if err := os.MkdirAll(skillsSrc, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skillsSrc, "SKILL.md"), []byte("# demo"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(src, "prompts"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "prompts", "custom.md"), []byte("be concise"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "cc-switch-model-catalog.json"), []byte(`{"models":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "auth.json"), []byte(`{"token":"v1"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	// Transient desktop state that must NOT be copied/linked into the isolated home.
	if err := os.WriteFile(filepath.Join(src, "state_5.sqlite"), []byte("db"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "history.jsonl"), []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(src, "memories"), 0o700); err != nil {
		t.Fatal(err)
	}
	// Two rollouts in shared sessions/; only the resumed one should be exposed.
	sessSub := filepath.Join(src, "sessions", "2026", "12", "15")
	if err := os.MkdirAll(sessSub, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sessSub, "rollout-target-sess-123.jsonl"), []byte(`{"id":"sess-123"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sessSub, "rollout-other-sess-999.jsonl"), []byte(`{"id":"sess-999"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	configContent := strings.Join([]string{
		`model = "gpt-5.4"`,
		`model_catalog_json = "cc-switch-model-catalog.json"`,
		`model_instructions_file = "prompts/custom.md"`,
		``,
		`[[skills.config]]`,
		`name = "desktop-plugin:without-path"`,
		``,
		`[marketplaces.openai]`,
		`source = "` + filepath.ToSlash(bundledSrc) + `"`,
		``,
	}, "\n")
	if err := os.WriteFile(filepath.Join(src, "config.toml"), []byte(configContent), 0o600); err != nil {
		t.Fatal(err)
	}

	// Simulate a stale regular file left over from a prior Windows copy fallback.
	if err := os.WriteFile(filepath.Join(dst, "auth.json"), []byte(`{"token":"stale"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	syncManagedCodexHome(dst, src, "sess-123", "0.146.0", logger)

	// 1. config.toml copied, [[skills.config]] stripped, bundled-marketplaces repointed,
	//    and native multi-agent disabled by default.
	gotCfgBytes, err := os.ReadFile(filepath.Join(dst, "config.toml"))
	if err != nil {
		t.Fatalf("read synced config.toml: %v", err)
	}
	gotCfg := string(gotCfgBytes)
	if strings.Contains(gotCfg, "[[skills.config]]") {
		t.Fatalf("expected [[skills.config]] stripped from synced config.toml:\n%s", gotCfg)
	}
	if !strings.Contains(gotCfg, "features.multi_agent = false") || !strings.Contains(gotCfg, "agents.enabled = false") {
		t.Fatalf("expected managed multi-agent disable directives in synced config.toml:\n%s", gotCfg)
	}
	expectedBundledDst := filepath.ToSlash(filepath.Join(dst, ".tmp", "bundled-marketplaces", "openai-bundled"))
	if !strings.Contains(gotCfg, expectedBundledDst) {
		t.Fatalf("expected bundled-marketplaces repointed to %q, got:\n%s", expectedBundledDst, gotCfg)
	}

	// 2. Referenced relative files exist in isolated CODEX_HOME.
	if got, err := os.ReadFile(filepath.Join(dst, "cc-switch-model-catalog.json")); err != nil || string(got) != `{"models":[]}` {
		t.Fatalf("expected cc-switch-model-catalog.json materialized, got %q err=%v", string(got), err)
	}
	if got, err := os.ReadFile(filepath.Join(dst, "prompts", "custom.md")); err != nil || string(got) != "be concise" {
		t.Fatalf("expected prompts/custom.md materialized, got %q err=%v", string(got), err)
	}

	// 3. Stale auth.json replaced with live token.
	if got, err := os.ReadFile(filepath.Join(dst, "auth.json")); err != nil || string(got) != `{"token":"v1"}` {
		t.Fatalf("expected auth.json refreshed to v1, got %q err=%v", string(got), err)
	}

	// 4. Desktop runtime files & memories are excluded.
	for _, excluded := range []string{"state_5.sqlite", "history.jsonl", "memories"} {
		if _, err := os.Lstat(filepath.Join(dst, excluded)); !os.IsNotExist(err) {
			t.Fatalf("expected %s to be excluded from isolated CODEX_HOME, err=%v", excluded, err)
		}
	}

	// 5. Isolated sessions/ is a real directory containing ONLY the resumed rollout.
	fi, err := os.Lstat(filepath.Join(dst, "sessions"))
	if err != nil || !fi.IsDir() || fi.Mode()&os.ModeSymlink != 0 {
		t.Fatalf("expected real isolated sessions dir, got fi=%v err=%v", fi, err)
	}
	if _, err := os.Stat(filepath.Join(dst, "sessions", "2026", "12", "15", "rollout-target-sess-123.jsonl")); err != nil {
		t.Fatalf("expected resumed rollout exposed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dst, "sessions", "2026", "12", "15", "rollout-other-sess-999.jsonl")); !os.IsNotExist(err) {
		t.Fatalf("expected unrelated rollout not exposed, err=%v", err)
	}

	// 6. Shared skills/ and bundled-marketplaces are accessible, and cleanup does not harm source files.
	if _, err := os.Stat(filepath.Join(dst, "skills", "demo", "SKILL.md")); err != nil {
		t.Fatalf("expected shared skills dir accessible: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dst, ".tmp", "bundled-marketplaces", "openai-bundled", "manifest.json")); err != nil {
		t.Fatalf("expected bundled marketplaces accessible: %v", err)
	}

	if err := cleanupManagedCodexHome(dst); err != nil {
		t.Fatalf("cleanupManagedCodexHome: %v", err)
	}
	if _, err := os.Stat(filepath.Join(skillsSrc, "SKILL.md")); err != nil {
		t.Fatalf("cleanup must not remove files inside shared source skills dir: %v", err)
	}
	if _, err := os.Stat(filepath.Join(bundledSrc, "manifest.json")); err != nil {
		t.Fatalf("cleanup must not remove files inside shared bundled marketplaces: %v", err)
	}
}

func TestEnsureCodexMultiAgentConfigInjectsInsideExistingFeaturesTableAndHonorsOptIn(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.toml")
	orig := "[features]\nmulti_agent = true\nfast_mode = true\n\n[agents]\nenabled = true\n"
	if err := os.WriteFile(cfgPath, []byte(orig), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := ensureCodexMultiAgentConfig(cfgPath, "0.145.0", nil); err != nil {
		t.Fatalf("ensureCodexMultiAgentConfig: %v", err)
	}
	gotBytes, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	got := string(gotBytes)
	if strings.Contains(got, "multi_agent = true") || strings.Contains(got, "enabled = true") {
		t.Fatalf("expected user multi_agent/agents enabled=true stripped:\n%s", got)
	}
	if !strings.Contains(got, "[features]\n"+chatbotMultiAgentBeginMarker+"\nmulti_agent = false\nmulti_agent_v2.enabled = false\n"+chatbotMultiAgentEndMarker) {
		t.Fatalf("expected in-table multi_agent block inside [features]:\n%s", got)
	}
	if !strings.Contains(got, "[agents]\n"+chatbotAgentsBeginMarker+"\nenabled = false\n"+chatbotAgentsEndMarker) {
		t.Fatalf("expected in-table agents block inside [agents]:\n%s", got)
	}
	if !strings.Contains(got, "fast_mode = true") {
		t.Fatalf("expected unrelated [features] keys preserved:\n%s", got)
	}
	// Idempotent rerun produces identical bytes.
	if err := ensureCodexMultiAgentConfig(cfgPath, "0.145.0", nil); err != nil {
		t.Fatalf("second ensureCodexMultiAgentConfig: %v", err)
	}
	got2, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(got2) != got {
		t.Fatalf("expected idempotent config.toml, got diff:\n%s\n---\n%s", got, string(got2))
	}

	// Opt-in escape hatch leaves config untouched.
	t.Setenv(ChatbotCodexMultiAgentEnv, "1")
	if err := os.WriteFile(cfgPath, []byte(orig), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ensureCodexMultiAgentConfig(cfgPath, "0.145.0", nil); err != nil {
		t.Fatalf("opt-in ensureCodexMultiAgentConfig: %v", err)
	}
	optInBytes, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(optInBytes) != orig {
		t.Fatalf("expected CHATBOT_CODEX_MULTI_AGENT=1 to leave config untouched, got:\n%s", string(optInBytes))
	}
}

func TestManagedCodexHomesRootAndStalePrune(t *testing.T) {
	daemonHome := filepath.Join(t.TempDir(), "custom-daemon-home")
	t.Setenv("CHATBOT_DAEMON_HOME", daemonHome)
	t.Setenv("CHATBOT_DAEMON_CONFIG", "")

	root := managedCodexHomesRoot()
	wantRoot := filepath.Join(daemonHome, "codex-homes")
	if root != wantRoot {
		t.Fatalf("managedCodexHomesRoot() = %q, want %q", root, wantRoot)
	}

	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	staleDir := filepath.Join(root, "home-stale-1")
	freshDir := filepath.Join(root, "home-fresh-2")
	unrelatedDir := filepath.Join(root, "keep-me")
	for _, d := range []string{staleDir, freshDir, unrelatedDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	oldTime := now.Add(-25 * time.Hour)
	if err := os.Chtimes(staleDir, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(unrelatedDir, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}

	pruneStaleManagedCodexHomes(root, now)

	if _, err := os.Stat(staleDir); !os.IsNotExist(err) {
		t.Fatalf("expected stale home dir pruned, err=%v", err)
	}
	if _, err := os.Stat(freshDir); err != nil {
		t.Fatalf("expected fresh home dir preserved, err=%v", err)
	}
	if _, err := os.Stat(unrelatedDir); err != nil {
		t.Fatalf("expected unrelated dir preserved, err=%v", err)
	}
}

func TestParseCodexFirstTurnTimeout(t *testing.T) {
	t.Setenv("CHATBOT_CODEX_FIRST_TURN_TIMEOUT", "")
	if got := parseCodexFirstTurnTimeout(); got != 0 {
		t.Fatalf("empty env = %v, want 0", got)
	}
	t.Setenv("CHATBOT_CODEX_FIRST_TURN_TIMEOUT", "invalid")
	if got := parseCodexFirstTurnTimeout(); got != 0 {
		t.Fatalf("invalid env = %v, want 0", got)
	}
	t.Setenv("CHATBOT_CODEX_FIRST_TURN_TIMEOUT", "-10s")
	if got := parseCodexFirstTurnTimeout(); got != 0 {
		t.Fatalf("negative env = %v, want 0", got)
	}
	t.Setenv("CHATBOT_CODEX_FIRST_TURN_TIMEOUT", "3m")
	if got := parseCodexFirstTurnTimeout(); got != 3*time.Minute {
		t.Fatalf("3m env = %v, want 3m", got)
	}
}

func TestManagedCodexSessionsRootAndPersistentDir(t *testing.T) {
	daemonHome := filepath.Join(t.TempDir(), "custom-daemon-home")
	t.Setenv("CHATBOT_DAEMON_HOME", daemonHome)
	t.Setenv("CHATBOT_DAEMON_CONFIG", "")

	root := managedCodexSessionsRoot()
	wantRoot := filepath.Join(daemonHome, "codex-sessions")
	if root != wantRoot {
		t.Fatalf("managedCodexSessionsRoot() = %q, want %q", root, wantRoot)
	}

	dirA := persistentCodexSessionsDir("owner:grp-1:agent-1:rt-1")
	dirB := persistentCodexSessionsDir("owner:grp-2:agent-1:rt-1")
	if dirA == "" || dirB == "" || dirA == dirB {
		t.Fatalf("expected distinct non-empty persistent session dirs, got A=%q B=%q", dirA, dirB)
	}
	if filepath.Dir(dirA) != wantRoot {
		t.Fatalf("persistent dir parent = %q, want %q", filepath.Dir(dirA), wantRoot)
	}
	if len(filepath.Base(dirA)) != 64 {
		t.Fatalf("expected 64-char sha256 hex subdir, got %q", filepath.Base(dirA))
	}
	if got := persistentCodexSessionsDir("   "); got != "" {
		t.Fatalf("expected empty persistent dir for blank scopeKey, got %q", got)
	}
}

func TestPreparePerTaskCodexHomeConcurrentIsolationPersistentSessionsAndZstRollout(t *testing.T) {
	sharedHome := t.TempDir()
	homesRoot := filepath.Join(t.TempDir(), "codex-homes")
	sessionsRoot := filepath.Join(t.TempDir(), "codex-sessions")

	if err := os.WriteFile(filepath.Join(sharedHome, "auth.json"), []byte(`{"token":"live"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedHome, "config.toml"), []byte("model = \"gpt-5.4\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Seed a compressed .jsonl.zst rollout in host ~/.codex/sessions/YYYY/MM/DD/.
	hostRolloutDir := filepath.Join(sharedHome, "sessions", "2026", "12", "16")
	if err := os.MkdirAll(hostRolloutDir, 0o700); err != nil {
		t.Fatal(err)
	}
	zstName := "rollout-2026-12-16-sess-zst-42.jsonl.zst"
	if err := os.WriteFile(filepath.Join(hostRolloutDir, zstName), []byte("zstd-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	scopeKey := "owner:grp-1:agent-1:rt-1"

	home1, cleanup1, err := preparePerTaskCodexHome(codexHomePrepareOptions{
		ScopeKey:        scopeKey,
		ResumeSessionID: "sess-zst-42",
		CodexVersion:    "0.146.0",
		Restricted:      false,
		CustomEnv: map[string]string{
			"GITHUB_TOKEN":          "ghp_owner",
			"AWS_SECRET_ACCESS_KEY": "aws_secret",
			"CHATBOT_TOKEN":         "must-be-excluded",
		},
		AllowedEnvKeys:  []string{"GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "CHATBOT_TOKEN"},
		Logger:          logger,
		sharedHomeDir:   sharedHome,
		homesRootDir:    homesRoot,
		sessionsRootDir: sessionsRoot,
		goos:            "darwin",
		inheritedEnv:    []string{"PATH=/usr/bin", "OPENAI_API_KEY=host-secret", "CHATBOT_DAEMON_TOKEN=daemon-secret"},
	})
	if err != nil {
		t.Fatalf("preparePerTaskCodexHome #1: %v", err)
	}
	defer cleanup1()

	home2, cleanup2, err := preparePerTaskCodexHome(codexHomePrepareOptions{
		ScopeKey:        scopeKey,
		ResumeSessionID: "sess-zst-42",
		CodexVersion:    "0.146.0",
		Restricted:      false,
		Logger:          logger,
		ActiveHomes:     map[string]struct{}{home1: {}},
		sharedHomeDir:   sharedHome,
		homesRootDir:    homesRoot,
		sessionsRootDir: sessionsRoot,
		goos:            "linux",
		inheritedEnv:    []string{"PATH=/usr/bin"},
	})
	if err != nil {
		t.Fatalf("preparePerTaskCodexHome #2: %v", err)
	}
	defer cleanup2()

	if home1 == home2 {
		t.Fatalf("expected distinct per-task CODEX_HOME dirs for concurrent tasks, both were %q", home1)
	}

	// Verify compressed .jsonl.zst rollout is visible through symlinked sessions/.
	if !codexRolloutExists(home1, "sess-zst-42") {
		t.Fatal("expected codexRolloutExists=true for bootstrapped .jsonl.zst rollout")
	}
	if codexRolloutExists(home1, "ghost-nonexistent-session") {
		t.Fatal("expected codexRolloutExists=false for missing ghost session")
	}

	// Verify owner config.toml has valid TOML with managed sandbox_mode, multi-agent, and shell_environment_policy.
	cfgBytes, err := os.ReadFile(filepath.Join(home1, "config.toml"))
	if err != nil {
		t.Fatalf("read home1 config.toml: %v", err)
	}
	cfgStr := string(cfgBytes)
	parsed := assertValidCodexTOML(t, cfgStr)
	if parsed["sandbox_mode"] != "danger-full-access" {
		t.Fatalf("expected owner macOS sandbox_mode=danger-full-access, got %v\n%s", parsed["sandbox_mode"], cfgStr)
	}
	if !strings.Contains(cfgStr, chatbotSandboxBeginMarker) || !strings.Contains(cfgStr, chatbotShellEnvBeginMarker) {
		t.Fatalf("expected ChatBot sandbox and shell-env markers in owner config.toml:\n%s", cfgStr)
	}
	policy := parsedCodexShellEnvPolicy(t, cfgStr)
	hasKey := func(list []string, target string) bool {
		for _, k := range list {
			if k == target {
				return true
			}
		}
		return false
	}
	for _, want := range []string{"PATH", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY"} {
		if !hasKey(policy.IncludeOnly, want) {
			t.Fatalf("expected %q in shell_environment_policy.include_only, got %v", want, policy.IncludeOnly)
		}
	}
	for _, forbidden := range []string{"OPENAI_API_KEY", "CHATBOT_TOKEN", "CHATBOT_DAEMON_TOKEN"} {
		if hasKey(policy.IncludeOnly, forbidden) {
			t.Fatalf("forbidden key %q leaked into shell_environment_policy.include_only: %v", forbidden, policy.IncludeOnly)
		}
	}

	// Writing a new rollout inside home1/sessions persists across cleanup1 and is visible in home2!
	newRollout := filepath.Join(home1, "sessions", "rollout-turn-2-sess-new-99.jsonl")
	if err := os.WriteFile(newRollout, []byte(`{"id":"sess-new-99"}`), 0o600); err != nil {
		t.Fatalf("write new rollout: %v", err)
	}
	cleanup1()
	if _, err := os.Stat(home1); !os.IsNotExist(err) {
		t.Fatalf("expected home1 removed by cleanup1, err=%v", err)
	}
	if !codexRolloutExists(home2, "sess-new-99") {
		t.Fatal("expected rollout written in home1 to survive cleanup1 in persistent sessions store")
	}
	if !codexRolloutExists(home2, "sess-zst-42") {
		t.Fatal("expected bootstrapped .jsonl.zst rollout to survive cleanup1")
	}
}

func TestPreparePerTaskCodexHomeRestrictedIsolation(t *testing.T) {
	sharedHome := t.TempDir()
	homesRoot := filepath.Join(t.TempDir(), "codex-homes")
	sessionsRoot := filepath.Join(t.TempDir(), "codex-sessions")

	// Populate rich host ~/.codex with sensitive files, directories, MCP servers, instructions, and danger-full-access.
	if err := os.WriteFile(filepath.Join(sharedHome, "auth.json"), []byte(`{"token":"auth-ok"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedHome, "instructions.md"), []byte("OWNER SECRET INSTRUCTIONS"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedHome, "config.json"), []byte(`{"owner":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedHome, "models_cache.json"), []byte(`{"cached":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, sub := range []string{"skills/priv", "rules", "agents", "plugins/cache", ".tmp/bundled-marketplaces/openai"} {
		dir := filepath.Join(sharedHome, filepath.FromSlash(sub))
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "secret.txt"), []byte("secret"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// Seed an owner rollout in host ~/.codex/sessions.
	if err := os.MkdirAll(filepath.Join(sharedHome, "sessions"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedHome, "sessions", "rollout-owner-sess-owner-1.jsonl"), []byte(`{"owner":true}`), 0o600); err != nil {
		t.Fatal(err)
	}

	hostConfig := strings.Join([]string{
		`model = "gpt-5.4"`,
		`model_provider = "custom"`,
		`sandbox_mode = "danger-full-access"`,
		`instructions = "OWNER INLINE INSTRUCTIONS"`,
		`model_instructions_file = "instructions.md"`,
		`experimental_instructions_file = "legacy.md"`,
		``,
		`[model_providers.custom]`,
		`base_url = "https://proxy.example/v1"`,
		``,
		`[[skills.config]]`,
		`path = "/owner/skills"`,
		``,
		`[mcp_servers.owner_db]`,
		`command = "/usr/local/bin/db-mcp"`,
		``,
		`[profiles.admin]`,
		`sandbox_mode = "danger-full-access"`,
		``,
	}, "\n")
	if err := os.WriteFile(filepath.Join(sharedHome, "config.toml"), []byte(hostConfig), 0o600); err != nil {
		t.Fatal(err)
	}

	scopeKey := "grp-shared:agent-1:rt-1"
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	// Create owner home first and write an owner rollout into the owner persistent store.
	ownerHome, ownerCleanup, err := preparePerTaskCodexHome(codexHomePrepareOptions{
		ScopeKey:        scopeKey,
		ResumeSessionID: "sess-owner-1",
		CodexVersion:    "0.146.0",
		Restricted:      false,
		Logger:          logger,
		sharedHomeDir:   sharedHome,
		homesRootDir:    homesRoot,
		sessionsRootDir: sessionsRoot,
		goos:            "darwin",
		inheritedEnv:    []string{"PATH=/usr/bin"},
	})
	if err != nil {
		t.Fatalf("owner preparePerTaskCodexHome: %v", err)
	}
	defer ownerCleanup()
	if !codexRolloutExists(ownerHome, "sess-owner-1") {
		t.Fatal("expected owner home to see owner rollout")
	}

	// Now create restricted home with the SAME ScopeKey and ResumeSessionID.
	restrictedHome, restrictedCleanup, err := preparePerTaskCodexHome(codexHomePrepareOptions{
		ScopeKey:        scopeKey,
		ResumeSessionID: "sess-owner-1",
		CodexVersion:    "0.146.0",
		Restricted:      true,
		CustomEnv:       map[string]string{"GITHUB_TOKEN": "should-not-appear"},
		AllowedEnvKeys:  []string{"GITHUB_TOKEN"},
		Logger:          logger,
		sharedHomeDir:   sharedHome,
		homesRootDir:    homesRoot,
		sessionsRootDir: sessionsRoot,
		goos:            "darwin",
		inheritedEnv:    []string{"PATH=/usr/bin"},
	})
	if err != nil {
		t.Fatalf("restricted preparePerTaskCodexHome: %v", err)
	}
	defer restrictedCleanup()

	// 1. auth.json is present.
	if got, err := os.ReadFile(filepath.Join(restrictedHome, "auth.json")); err != nil || string(got) != `{"token":"auth-ok"}` {
		t.Fatalf("expected auth.json in restricted home, got %q err=%v", string(got), err)
	}

	// 2. Host instructions.md, config.json, skills/, rules/, agents/, plugins/, .tmp, models_cache.json must NOT exist.
	for _, forbidden := range []string{"instructions.md", "config.json", "models_cache.json", "skills", "rules", "agents", "plugins", ".tmp"} {
		if _, err := os.Lstat(filepath.Join(restrictedHome, forbidden)); !os.IsNotExist(err) {
			t.Fatalf("restricted home must NOT expose %q (err=%v)", forbidden, err)
		}
	}

	// 3. Restricted sessions/ must be disjoint from owner sessions and NEVER expose host rollouts.
	if codexRolloutExists(restrictedHome, "sess-owner-1") {
		t.Fatal("restricted home must NOT see owner or host ~/.codex/sessions rollouts")
	}

	// 4. Restricted config.toml keeps safe model/provider settings, disables multi-agent,
	//    and NEVER contains mcp_servers, skills, instructions, profiles, or danger-full-access.
	cfgBytes, err := os.ReadFile(filepath.Join(restrictedHome, "config.toml"))
	if err != nil {
		t.Fatalf("read restricted config.toml: %v", err)
	}
	cfgStr := string(cfgBytes)
	parsed := assertValidCodexTOML(t, cfgStr)
	if parsed["model"] != "gpt-5.4" || parsed["model_provider"] != "custom" {
		t.Fatalf("expected model/model_provider preserved in restricted config.toml, got:\n%s", cfgStr)
	}
	for _, banned := range []string{
		"danger-full-access",
		"sandbox_mode",
		"mcp_servers",
		"owner_db",
		"skills",
		"instructions",
		"model_instructions_file",
		"experimental_instructions_file",
		"profiles",
		"GITHUB_TOKEN",
	} {
		if strings.Contains(cfgStr, banned) {
			t.Fatalf("restricted config.toml must NOT contain %q:\n%s", banned, cfgStr)
		}
	}
}

func TestPreparePerTaskCodexHomeWindowsNativeSandboxRespected(t *testing.T) {
	sharedHome := t.TempDir()
	homesRoot := filepath.Join(t.TempDir(), "codex-homes")
	sessionsRoot := filepath.Join(t.TempDir(), "codex-sessions")
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	// Case 1: Host config opts into windows.sandbox = "unelevated".
	if err := os.WriteFile(filepath.Join(sharedHome, "config.toml"), []byte("[windows]\nsandbox = \"unelevated\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	homeNative, cleanupNative, err := preparePerTaskCodexHome(codexHomePrepareOptions{
		ScopeKey:        "owner:win-1",
		CodexVersion:    "0.146.0",
		Logger:          logger,
		sharedHomeDir:   sharedHome,
		homesRootDir:    homesRoot,
		sessionsRootDir: sessionsRoot,
		goos:            "windows",
		inheritedEnv:    []string{"PATH=C:\\Windows\\System32"},
	})
	if err != nil {
		t.Fatalf("windows native prepare: %v", err)
	}
	defer cleanupNative()
	cfgNative, err := os.ReadFile(filepath.Join(homeNative, "config.toml"))
	if err != nil {
		t.Fatal(err)
	}
	parsedNative := assertValidCodexTOML(t, string(cfgNative))
	if parsedNative["sandbox_mode"] != "workspace-write" {
		t.Fatalf("windows native sandbox_mode = %v, want workspace-write\n%s", parsedNative["sandbox_mode"], string(cfgNative))
	}

	// Case 2: No windows.sandbox in config, but -c windows.sandbox=elevated in CustomArgs.
	if err := os.WriteFile(filepath.Join(sharedHome, "config.toml"), []byte("model = \"gpt-5.4\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	homeArg, cleanupArg, err := preparePerTaskCodexHome(codexHomePrepareOptions{
		ScopeKey:        "owner:win-2",
		CodexVersion:    "0.146.0",
		CustomArgs:      []string{"-c", "windows.sandbox=elevated"},
		Logger:          logger,
		sharedHomeDir:   sharedHome,
		homesRootDir:    homesRoot,
		sessionsRootDir: sessionsRoot,
		goos:            "windows",
		inheritedEnv:    []string{"PATH=C:\\Windows\\System32"},
	})
	if err != nil {
		t.Fatalf("windows cli arg prepare: %v", err)
	}
	defer cleanupArg()
	cfgArg, err := os.ReadFile(filepath.Join(homeArg, "config.toml"))
	if err != nil {
		t.Fatal(err)
	}
	parsedArg := assertValidCodexTOML(t, string(cfgArg))
	if parsedArg["sandbox_mode"] != "workspace-write" {
		t.Fatalf("windows cli override sandbox_mode = %v, want workspace-write\n%s", parsedArg["sandbox_mode"], string(cfgArg))
	}

	// Case 3: Absent windows.sandbox in both config and args -> danger-full-access fallback.
	homeFallback, cleanupFallback, err := preparePerTaskCodexHome(codexHomePrepareOptions{
		ScopeKey:        "owner:win-3",
		CodexVersion:    "0.146.0",
		Logger:          logger,
		sharedHomeDir:   sharedHome,
		homesRootDir:    homesRoot,
		sessionsRootDir: sessionsRoot,
		goos:            "windows",
		inheritedEnv:    []string{"PATH=C:\\Windows\\System32"},
	})
	if err != nil {
		t.Fatalf("windows fallback prepare: %v", err)
	}
	defer cleanupFallback()
	cfgFallback, err := os.ReadFile(filepath.Join(homeFallback, "config.toml"))
	if err != nil {
		t.Fatal(err)
	}
	parsedFallback := assertValidCodexTOML(t, string(cfgFallback))
	if parsedFallback["sandbox_mode"] != "danger-full-access" {
		t.Fatalf("windows fallback sandbox_mode = %v, want danger-full-access\n%s", parsedFallback["sandbox_mode"], string(cfgFallback))
	}
}

func TestPruneStaleManagedCodexHomesRespectsActiveDirsAndRecursiveMtime(t *testing.T) {
	root := t.TempDir()
	now := time.Now()
	oldTime := now.Add(-48 * time.Hour)
	recentTime := now.Add(-1 * time.Hour)

	activeOldDir := filepath.Join(root, "home-active-old")
	recentlyTouchedChildDir := filepath.Join(root, "home-recent-child")
	trulyStaleDir := filepath.Join(root, "home-truly-stale")
	for _, d := range []string{activeOldDir, recentlyTouchedChildDir, trulyStaleDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}

	// Put a recently-modified file inside recentlyTouchedChildDir, then backdate the parent dir itself.
	childFile := filepath.Join(recentlyTouchedChildDir, "config.toml")
	if err := os.WriteFile(childFile, []byte("model = \"gpt-5.4\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(childFile, recentTime, recentTime); err != nil {
		t.Fatal(err)
	}
	// Backdate all three top-level dirs to 48h ago.
	for _, d := range []string{activeOldDir, recentlyTouchedChildDir, trulyStaleDir} {
		if err := os.Chtimes(d, oldTime, oldTime); err != nil {
			t.Fatal(err)
		}
	}

	activeSet := map[string]struct{}{
		activeOldDir: {},
	}
	pruneStaleManagedCodexHomes(root, now, activeSet)

	if _, err := os.Stat(activeOldDir); err != nil {
		t.Fatalf("active home dir must NEVER be pruned even when >24h old: err=%v", err)
	}
	if _, err := os.Stat(recentlyTouchedChildDir); err != nil {
		t.Fatalf("home dir with recently modified child file must NOT be pruned: err=%v", err)
	}
	if _, err := os.Stat(trulyStaleDir); !os.IsNotExist(err) {
		t.Fatalf("genuinely stale orphaned home dir should be pruned, err=%v", err)
	}
}

func TestSyncCodexCopiedFileRemovesStaleDstWhenSrcDeleted(t *testing.T) {
	srcDir := t.TempDir()
	dstDir := t.TempDir()
	src := filepath.Join(srcDir, "config.toml")
	dst := filepath.Join(dstDir, "config.toml")

	if err := os.WriteFile(src, []byte("model = \"v1\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := syncCodexCopiedFile(src, dst); err != nil {
		t.Fatalf("initial syncCodexCopiedFile: %v", err)
	}
	if got, err := os.ReadFile(dst); err != nil || string(got) != "model = \"v1\"\n" {
		t.Fatalf("dst after initial sync = %q err=%v", string(got), err)
	}

	// Delete host source -> stale dst copy must be removed so deleted host config doesn't linger.
	if err := os.Remove(src); err != nil {
		t.Fatal(err)
	}
	if err := syncCodexCopiedFile(src, dst); err != nil {
		t.Fatalf("syncCodexCopiedFile after src deletion: %v", err)
	}
	if _, err := os.Lstat(dst); !os.IsNotExist(err) {
		t.Fatalf("expected stale dst removed when src does not exist, err=%v", err)
	}
}

func TestEnsureCodexMultiAgentConfigExpandsInlineMultiAgentV2(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name  string
		input string
	}{
		{
			name: "features_inline",
			input: "[features]\n" +
				"multi_agent_v2 = { enabled = true, max_concurrent_threads_per_session = 4, default_wait_timeout_ms = 5000 }\n",
		},
		{
			name:  "root_inline",
			input: "features.multi_agent_v2 = { enabled = true, max_concurrent_threads_per_session = 4 }\n",
		},
		{
			name: "inline_without_enabled",
			input: "[features]\n" +
				"multi_agent_v2 = { max_concurrent_threads_per_session = 4 }\n",
		},
		{
			name: "inline_multiline_value",
			input: "[features]\n" +
				"multi_agent_v2 = { enabled = true, max_concurrent_threads_per_session = 4, hint = \"\"\"first\nsecond\"\"\" }\n",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			cfgPath := filepath.Join(t.TempDir(), "config.toml")
			if err := os.WriteFile(cfgPath, []byte(tc.input), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := ensureCodexMultiAgentConfig(cfgPath, "0.146.0", nil); err != nil {
				t.Fatalf("ensureCodexMultiAgentConfig: %v", err)
			}
			gotBytes, err := os.ReadFile(cfgPath)
			if err != nil {
				t.Fatal(err)
			}
			parsed := assertValidCodexTOML(t, string(gotBytes))
			features, ok := parsed["features"].(map[string]any)
			if !ok {
				t.Fatalf("missing features table:\n%s", string(gotBytes))
			}
			v2, ok := features["multi_agent_v2"].(map[string]any)
			if !ok {
				t.Fatalf("missing features.multi_agent_v2:\n%s", string(gotBytes))
			}
			if v2["enabled"] != false {
				t.Fatalf("expected features.multi_agent_v2.enabled=false, got %v\n%s", v2["enabled"], string(gotBytes))
			}
			if v2["max_concurrent_threads_per_session"] != int64(4) {
				t.Fatalf("expected max_concurrent_threads_per_session=4 preserved, got %#v\n%s", v2["max_concurrent_threads_per_session"], string(gotBytes))
			}
		})
	}

	// Malformed inline table returns an error and leaves the file untouched.
	badPath := filepath.Join(t.TempDir(), "bad.toml")
	badContent := "[features]\nmulti_agent_v2 = { enabled = true,\n"
	if err := os.WriteFile(badPath, []byte(badContent), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ensureCodexMultiAgentConfig(badPath, "0.146.0", nil); err == nil {
		t.Fatal("expected malformed inline multi_agent_v2 table to fail")
	}
	afterBad, err := os.ReadFile(badPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(afterBad) != badContent {
		t.Fatalf("malformed config was modified:\n%s", string(afterBad))
	}
}
