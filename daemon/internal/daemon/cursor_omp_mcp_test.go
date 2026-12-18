package daemon

import (
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestPrepareCursorTaskMcpRestrictedIsolation(t *testing.T) {
	home := t.TempDir()
	redirectTestHome(t, home)
	t.Setenv("CHATBOT_DAEMON_HOME", filepath.Join(home, ".chatbot-daemon"))
	t.Setenv("CURSOR_DATA_DIR", "")
	t.Setenv("CURSOR_MCP_AUTH_SOURCE", "")

	// Seed owner ~/.cursor with secrets and MCP servers that restricted mode must NEVER see.
	userCursor := filepath.Join(home, ".cursor")
	taskCwd := t.TempDir()
	projectSlug := cursorSlugifyPath(cursorCanonicalPath(taskCwd))
	userProjectDir := filepath.Join(userCursor, "projects", projectSlug)
	if err := os.MkdirAll(userProjectDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(userCursor, "mcp.json"), []byte(`{"mcpServers":{"owner-secret":{"command":"secret-cmd"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(userCursor, "auth.json"), []byte(`{"token":"owner-auth"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(userProjectDir, "mcp-auth.json"), []byte(`{"owner-secret":{"tokens":{"access_token":"tok"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}

	env := map[string]string{}
	cleanup, err := prepareCursorTaskMcp(taskCwd, nil, true, env, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("prepareCursorTaskMcp(restricted): %v", err)
	}

	dataDir := env["CURSOR_DATA_DIR"]
	if dataDir == "" {
		t.Fatal("expected env[CURSOR_DATA_DIR] to be set in restricted mode")
	}
	if dataDir == userCursor {
		t.Fatal("restricted CURSOR_DATA_DIR must not point to user ~/.cursor")
	}

	// Verify <taskCwd>/.cursor/mcp.json (where cursor-agent discovers MCPs) is empty.
	workdirMcpPath := filepath.Join(taskCwd, ".cursor", "mcp.json")
	workdirMcpRaw, err := os.ReadFile(workdirMcpPath)
	if err != nil {
		t.Fatalf("read restricted <taskCwd>/.cursor/mcp.json: %v", err)
	}
	var doc struct {
		McpServers map[string]any `json:"mcpServers"`
	}
	if err := json.Unmarshal(workdirMcpRaw, &doc); err != nil {
		t.Fatalf("unmarshal restricted <taskCwd>/.cursor/mcp.json: %v", err)
	}
	if len(doc.McpServers) != 0 {
		t.Fatalf("expected empty mcpServers in restricted <taskCwd>/.cursor/mcp.json, got %#v", doc.McpServers)
	}

	// Owner auth files must NOT be copied into restricted CURSOR_DATA_DIR.
	if _, err := os.Stat(filepath.Join(dataDir, "auth.json")); !os.IsNotExist(err) {
		t.Fatalf("restricted CURSOR_DATA_DIR leaked auth.json, stat err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "projects", projectSlug, "mcp-auth.json")); !os.IsNotExist(err) {
		t.Fatalf("restricted CURSOR_DATA_DIR leaked project mcp-auth.json, stat err=%v", err)
	}

	cleanup()
	if _, err := os.Stat(dataDir); !os.IsNotExist(err) {
		t.Fatalf("cleanup must remove isolated CURSOR_DATA_DIR, stat err=%v", err)
	}
	if _, err := os.Stat(workdirMcpPath); !os.IsNotExist(err) {
		t.Fatalf("cleanup must remove generated restricted .cursor/mcp.json, stat err=%v", err)
	}
	// Owner ~/.cursor must remain untouched.
	if _, err := os.Stat(filepath.Join(userCursor, "mcp.json")); err != nil {
		t.Fatalf("owner ~/.cursor/mcp.json was unexpectedly modified: %v", err)
	}
}

func TestPrepareCursorTaskMcpOwnerNoConfigIsNoop(t *testing.T) {
	env := map[string]string{}
	cleanup, err := prepareCursorTaskMcp(t.TempDir(), nil, false, env, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	defer cleanup()
	if _, exists := env["CURSOR_DATA_DIR"]; exists {
		t.Fatalf("owner turn with empty mcpConfig must not set CURSOR_DATA_DIR, got %q", env["CURSOR_DATA_DIR"])
	}
}

func TestPrepareCursorTaskMcpOwnerFreshWorkdirAndExistingMergeRollback(t *testing.T) {
	home := t.TempDir()
	redirectTestHome(t, home)
	t.Setenv("CHATBOT_DAEMON_HOME", filepath.Join(home, ".chatbot-daemon"))
	t.Setenv("CURSOR_DATA_DIR", "")
	t.Setenv("CURSOR_MCP_AUTH_SOURCE", "")

	mcpConfig := json.RawMessage(`{
		"mcpServers": {
			"local-tool": {"command": "npx", "args": ["-y", "demo-mcp"]},
			"remote-srv": {"url": "https://mcp.example.com/sse", "headers": {"Authorization": "Bearer test"}}
		}
	}`)

	// Case 1: Fresh workdir without .cursor/mcp.json creates it for cursor-agent and removes on cleanup.
	freshCwd := t.TempDir()
	freshEnv := map[string]string{}
	freshCleanup, err := prepareCursorTaskMcpForAgent(freshCwd, "agent-fresh", mcpConfig, false, freshEnv, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("prepareCursorTaskMcpForAgent(fresh): %v", err)
	}
	freshMcpPath := filepath.Join(freshCwd, ".cursor", "mcp.json")
	freshRaw, err := os.ReadFile(freshMcpPath)
	if err != nil {
		t.Fatalf("expected <taskCwd>/.cursor/mcp.json to be written: %v", err)
	}
	if !strings.Contains(string(freshRaw), `"local-tool"`) || !strings.Contains(string(freshRaw), `"remote-srv"`) {
		t.Fatalf("unexpected fresh .cursor/mcp.json: %s", string(freshRaw))
	}
	freshCleanup()
	if _, err := os.Stat(freshMcpPath); !os.IsNotExist(err) {
		t.Fatalf("expected cleanup to remove created .cursor/mcp.json, stat err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(freshCwd, ".cursor")); !os.IsNotExist(err) {
		t.Fatalf("expected cleanup to remove newly created empty .cursor dir, stat err=%v", err)
	}

	// Case 2: Workdir with pre-existing .cursor/mcp.json merges safely, pre-approves all servers,
	// and restores exact original bytes on cleanup.
	taskCwd := t.TempDir()
	repoCursorDir := filepath.Join(taskCwd, ".cursor")
	if err := os.MkdirAll(repoCursorDir, 0o755); err != nil {
		t.Fatal(err)
	}
	repoMcpPath := filepath.Join(repoCursorDir, "mcp.json")
	repoOrig := `{"mcpServers":{"repo-native":{"command":"native"}}}`
	if err := os.WriteFile(repoMcpPath, []byte(repoOrig), 0o644); err != nil {
		t.Fatal(err)
	}

	userCursor := filepath.Join(home, ".cursor")
	projectSlug := cursorSlugifyPath(cursorProjectRoot(taskCwd))
	userProjectDir := filepath.Join(userCursor, "projects", projectSlug)
	if err := os.MkdirAll(userProjectDir, 0o700); err != nil {
		t.Fatal(err)
	}
	userAuthContent := `{"remote-srv":{"tokens":{"access_token":"abc","refresh_token":"ref-1"}}}`
	if err := os.WriteFile(filepath.Join(userProjectDir, "mcp-auth.json"), []byte(userAuthContent), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(userCursor, "auth.json"), []byte(`{"loggedIn":true}`), 0o600); err != nil {
		t.Fatal(err)
	}

	env := map[string]string{}
	cleanup, err := prepareCursorTaskMcpForAgent(taskCwd, "agent-merge", mcpConfig, false, env, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatalf("prepareCursorTaskMcpForAgent(existing): %v", err)
	}

	dataDir := env["CURSOR_DATA_DIR"]
	if dataDir == "" || dataDir == userCursor {
		t.Fatalf("expected isolated CURSOR_DATA_DIR, got %q", dataDir)
	}

	// Verify <taskCwd>/.cursor/mcp.json contains BOTH repo-native and managed servers during the turn.
	duringRaw, err := os.ReadFile(repoMcpPath)
	if err != nil {
		t.Fatalf("read merged .cursor/mcp.json: %v", err)
	}
	for _, want := range []string{`"repo-native"`, `"local-tool"`, `"remote-srv"`} {
		if !strings.Contains(string(duringRaw), want) {
			t.Fatalf("merged .cursor/mcp.json missing %s:\n%s", want, string(duringRaw))
		}
	}

	// Verify approvals cover all 3 merged servers, workspace trust, and seeded auth.
	projDir := filepath.Join(dataDir, "projects", projectSlug)
	approvalsRaw, err := os.ReadFile(filepath.Join(projDir, "mcp-approvals.json"))
	if err != nil {
		t.Fatalf("read mcp-approvals.json: %v", err)
	}
	var approvals []string
	if err := json.Unmarshal(approvalsRaw, &approvals); err != nil {
		t.Fatalf("unmarshal mcp-approvals.json: %v", err)
	}
	if len(approvals) != 3 || !strings.HasPrefix(approvals[0], "local-tool-") || !strings.HasPrefix(approvals[1], "remote-srv-") || !strings.HasPrefix(approvals[2], "repo-native-") {
		t.Fatalf("unexpected approval keys: %v", approvals)
	}

	trustRaw, err := os.ReadFile(filepath.Join(projDir, ".workspace-trusted"))
	if err != nil {
		t.Fatalf("read .workspace-trusted: %v", err)
	}
	if !strings.Contains(string(trustRaw), `"chatbot-managed"`) {
		t.Fatalf("unexpected .workspace-trusted: %s", string(trustRaw))
	}

	copiedAuth, err := os.ReadFile(filepath.Join(projDir, "mcp-auth.json"))
	if err != nil {
		t.Fatalf("expected copied project mcp-auth.json: %v", err)
	}
	if string(copiedAuth) != userAuthContent {
		t.Fatalf("copied mcp-auth.json = %q, want %q", string(copiedAuth), userAuthContent)
	}

	// Simulate Cursor rotating a single-use OAuth refresh token during the turn.
	rotatedAuth := `{"remote-srv":{"tokens":{"access_token":"xyz-new","refresh_token":"ref-2"}}}`
	if err := os.WriteFile(filepath.Join(projDir, "mcp-auth.json"), []byte(rotatedAuth), 0o600); err != nil {
		t.Fatal(err)
	}

	cleanup()
	if _, err := os.Stat(dataDir); !os.IsNotExist(err) {
		t.Fatalf("cleanup must remove temp CURSOR_DATA_DIR, stat err=%v", err)
	}

	// Verify repo .cursor/mcp.json was restored byte-for-byte on cleanup!
	gotRepo, err := os.ReadFile(repoMcpPath)
	if err != nil || string(gotRepo) != repoOrig {
		t.Fatalf("repo .cursor/mcp.json not restored byte-for-byte: got=%q want=%q err=%v", string(gotRepo), repoOrig, err)
	}

	// Verify rotated OAuth refresh token was written back to persistent store and
	// is seeded on the next turn without mutating ~/.cursor!
	storePath := managedCursorMcpAuthStorePath("agent-merge")
	storeBytes, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatalf("read persistent cursor auth store %s: %v", storePath, err)
	}
	if !strings.Contains(string(storeBytes), `"ref-2"`) || !strings.Contains(string(storeBytes), `"xyz-new"`) {
		t.Fatalf("persistent cursor auth store missing rotated token: %s", string(storeBytes))
	}
	// Verify a subsequent turn receives the rotated token AND a tokenless overwrite
	// does NOT clobber the valid login in the store.
	env2 := map[string]string{}
	cleanup2, err := prepareCursorTaskMcpForAgent(taskCwd, "agent-merge", mcpConfig, false, env2, nil)
	if err != nil {
		t.Fatalf("second turn prepareCursorTaskMcpForAgent: %v", err)
	}
	turn2AuthPath := filepath.Join(env2["CURSOR_DATA_DIR"], "projects", projectSlug, "mcp-auth.json")
	turn2Seeded, err := os.ReadFile(turn2AuthPath)
	if err != nil {
		t.Fatalf("read turn 2 mcp-auth.json: %v", err)
	}
	if !strings.Contains(string(turn2Seeded), `"ref-2"`) {
		t.Fatalf("turn 2 did not inherit rotated refresh token: %s", string(turn2Seeded))
	}
	// Simulate a failed refresh leaving a tokenless entry; merge must preserve valid tokens.
	if err := os.WriteFile(turn2AuthPath, []byte(`{"remote-srv":{"client_id":"cid"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cleanup2()
	storeAfter, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(storeAfter), `"ref-2"`) {
		t.Fatalf("tokenless write-back clobbered valid stored tokens: %s", string(storeAfter))
	}
}

func TestPrepareOmpTaskMcpOwnerAndRestricted(t *testing.T) {
	cfg := json.RawMessage(`{"mcpServers":{"demo":{"command":"demo-bin"}}}`)

	// 1. Empty config is a no-op.
	noop, err := prepareOmpTaskMcp(t.TempDir(), nil, false, nil)
	if err != nil {
		t.Fatalf("empty omp mcp_config: %v", err)
	}
	noop()

	// 2. Owner turn with no existing .omp/mcp.json creates and cleans up cleanly.
	ownerCwd := t.TempDir()
	cleanup, err := prepareOmpTaskMcp(ownerCwd, cfg, false, nil)
	if err != nil {
		t.Fatalf("prepareOmpTaskMcp(owner fresh): %v", err)
	}
	mcpPath := filepath.Join(ownerCwd, ".omp", "mcp.json")
	raw, err := os.ReadFile(mcpPath)
	if err != nil || !strings.Contains(string(raw), `"demo-bin"`) {
		t.Fatalf("expected written .omp/mcp.json, raw=%q err=%v", string(raw), err)
	}
	cleanup()
	if _, err := os.Stat(mcpPath); !os.IsNotExist(err) {
		t.Fatalf("expected cleanup to remove .omp/mcp.json, stat err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(ownerCwd, ".omp")); !os.IsNotExist(err) {
		t.Fatalf("expected cleanup to remove newly created empty .omp dir, stat err=%v", err)
	}

	// 3. Owner turn merges with an existing user repo .omp/mcp.json (preserving
	// user entries) and restores exact original bytes on cleanup.
	repoCwd := t.TempDir()
	if err := os.MkdirAll(filepath.Join(repoCwd, ".omp"), 0o755); err != nil {
		t.Fatal(err)
	}
	repoFile := filepath.Join(repoCwd, ".omp", "mcp.json")
	repoOrig := `{"mcpServers":{"user-owned":{"command":"keep-me"}}}`
	if err := os.WriteFile(repoFile, []byte(repoOrig), 0o644); err != nil {
		t.Fatal(err)
	}
	cleanupMerge, err := prepareOmpTaskMcp(repoCwd, cfg, false, nil)
	if err != nil {
		t.Fatalf("prepareOmpTaskMcp(owner existing merge): %v", err)
	}
	duringMerge, err := os.ReadFile(repoFile)
	if err != nil {
		t.Fatalf("read merged .omp/mcp.json: %v", err)
	}
	if !strings.Contains(string(duringMerge), `"user-owned"`) || !strings.Contains(string(duringMerge), `"demo-bin"`) {
		t.Fatalf("merged .omp/mcp.json must include both user and managed entries, got %s", string(duringMerge))
	}
	cleanupMerge()
	after, err := os.ReadFile(repoFile)
	if err != nil || string(after) != repoOrig {
		t.Fatalf("existing user .omp/mcp.json not restored byte-for-byte: got %q, want %q, err=%v", string(after), repoOrig, err)
	}

	// 4. Restricted turn in sandbox may overwrite without merging prior entries
	// and restores prior file on cleanup.
	sandboxCwd := t.TempDir()
	if err := os.MkdirAll(filepath.Join(sandboxCwd, ".omp"), 0o700); err != nil {
		t.Fatal(err)
	}
	sandboxFile := filepath.Join(sandboxCwd, ".omp", "mcp.json")
	prior := `{"mcpServers":{"prior":{"command":"old"}}}`
	if err := os.WriteFile(sandboxFile, []byte(prior), 0o600); err != nil {
		t.Fatal(err)
	}
	cleanupSandbox, err := prepareOmpTaskMcp(sandboxCwd, cfg, true, nil)
	if err != nil {
		t.Fatalf("prepareOmpTaskMcp(restricted): %v", err)
	}
	during, _ := os.ReadFile(sandboxFile)
	if !strings.Contains(string(during), `"demo-bin"`) || strings.Contains(string(during), `"prior"`) {
		t.Fatalf("expected restricted sandbox .omp/mcp.json to contain only task config, got %q", string(during))
	}
	cleanupSandbox()
	restored, _ := os.ReadFile(sandboxFile)
	if string(restored) != prior {
		t.Fatalf("expected restricted cleanup to restore prior file %q, got %q", prior, string(restored))
	}
}

func TestPrepareOmpTaskMcpConcurrentMergeAndRefcountRestore(t *testing.T) {
	cfgA := json.RawMessage(`{"mcpServers":{"task-a":{"command":"bin-a"}}}`)
	cfgB := json.RawMessage(`{"mcpServers":{"task-b":{"command":"bin-b"}}}`)

	// Case 1: Concurrent owner tasks sharing a repo with existing .omp/mcp.json.
	repoCwd := t.TempDir()
	if err := os.MkdirAll(filepath.Join(repoCwd, ".omp"), 0o755); err != nil {
		t.Fatal(err)
	}
	repoFile := filepath.Join(repoCwd, ".omp", "mcp.json")
	repoOrig := `{"mcpServers":{"user-owned":{"command":"keep-me"}}}`
	if err := os.WriteFile(repoFile, []byte(repoOrig), 0o644); err != nil {
		t.Fatal(err)
	}

	cleanupA, err := prepareOmpTaskMcp(repoCwd, cfgA, false, nil)
	if err != nil {
		t.Fatalf("prepareOmpTaskMcp(task A): %v", err)
	}
	cleanupB, err := prepareOmpTaskMcp(repoCwd, cfgB, false, nil)
	if err != nil {
		t.Fatalf("prepareOmpTaskMcp(task B concurrent): %v", err)
	}

	bothRaw, err := os.ReadFile(repoFile)
	if err != nil {
		t.Fatalf("read concurrent .omp/mcp.json: %v", err)
	}
	for _, want := range []string{`"user-owned"`, `"task-a"`, `"task-b"`} {
		if !strings.Contains(string(bothRaw), want) {
			t.Fatalf("concurrent .omp/mcp.json missing %s:\n%s", want, string(bothRaw))
		}
	}

	// Releasing task A while task B is still active keeps user-owned + task-b intact.
	cleanupA()
	afterA, err := os.ReadFile(repoFile)
	if err != nil {
		t.Fatalf("read .omp/mcp.json after task A cleanup: %v", err)
	}
	if !strings.Contains(string(afterA), `"user-owned"`) || !strings.Contains(string(afterA), `"task-b"`) {
		t.Fatalf("expected user-owned and task-b to remain after task A release, got %s", string(afterA))
	}
	if strings.Contains(string(afterA), `"task-a"`) {
		t.Fatalf("expected task-a to be removed after task A release, got %s", string(afterA))
	}

	// Releasing task B restores original file byte-for-byte.
	cleanupB()
	restored, err := os.ReadFile(repoFile)
	if err != nil || string(restored) != repoOrig {
		t.Fatalf("expected original .omp/mcp.json restored after last release, got %q want %q (err=%v)", string(restored), repoOrig, err)
	}

	// Case 2: Parallel goroutines sharing a fresh workdir under -race.
	freshCwd := t.TempDir()
	const workers = 6
	var wg sync.WaitGroup
	errs := make(chan error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			c := cfgA
			if idx%2 == 1 {
				c = cfgB
			}
			cleanup, err := prepareOmpTaskMcp(freshCwd, c, false, nil)
			if err != nil {
				errs <- err
				return
			}
			cleanup()
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent prepareOmpTaskMcp failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(freshCwd, ".omp", "mcp.json")); !os.IsNotExist(err) {
		t.Fatalf("expected fresh .omp/mcp.json removed after all workers finished, stat err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(freshCwd, ".omp")); !os.IsNotExist(err) {
		t.Fatalf("expected newly created .omp dir removed after all workers finished, stat err=%v", err)
	}
}
