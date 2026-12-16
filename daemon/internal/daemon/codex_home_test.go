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
