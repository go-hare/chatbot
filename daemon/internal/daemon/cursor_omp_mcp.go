package daemon

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	cursorMcpAuthSourceEnv     = "CURSOR_MCP_AUTH_SOURCE"
	cursorWorkspaceTrustedFile = ".workspace-trusted"
	cursorMcpAuthFile          = "mcp-auth.json"
	cursorTempDataDirPrefix    = "chatbot-cursor-data-"
	cursorMcpAuthStoreDirName  = "cursor-mcp-auth"
)

type cursorMcpConfigFile struct {
	McpServers map[string]json.RawMessage `json:"mcpServers"`
}

type cursorStdioMcpApprovalServer struct {
	Type    json.RawMessage `json:"type,omitempty"`
	Command json.RawMessage `json:"command"`
	Args    json.RawMessage `json:"args,omitempty"`
	Env     json.RawMessage `json:"env,omitempty"`
	Cwd     json.RawMessage `json:"cwd,omitempty"`
}

type cursorRemoteMcpApprovalServer struct {
	Type    json.RawMessage `json:"type,omitempty"`
	URL     json.RawMessage `json:"url"`
	Headers json.RawMessage `json:"headers,omitempty"`
}

type cursorMcpAuthStamp struct {
	modTime time.Time
	size    int64
	valid   bool
}

type cursorWorkdirMcpState struct {
	refCount   int
	dirExisted bool
	hadPrior   bool
	priorData  []byte
	priorMode  fs.FileMode
}

type ompWorkdirMcpState struct {
	refCount    int
	dirExisted  bool
	hadPrior    bool
	priorData   []byte
	priorMode   fs.FileMode
	restricted  bool
	activeTasks map[uint64]map[string]json.RawMessage
}

var (
	cursorMcpFileMu     sync.Mutex
	cursorMcpFileStates = map[string]*cursorWorkdirMcpState{}
	cursorMcpAuthMu     sync.Mutex

	ompMcpFileMu     sync.Mutex
	ompMcpFileStates = map[string]*ompWorkdirMcpState{}
	ompMcpNextToken  uint64
)

// prepareCursorTaskMcp isolates and materializes Cursor MCP configuration for
// a task using the default persistent auth store scope.
func prepareCursorTaskMcp(taskCwd string, mcpConfig json.RawMessage, restricted bool, env map[string]string, logger *slog.Logger) (func(), error) {
	return prepareCursorTaskMcpForAgent(taskCwd, "", mcpConfig, restricted, env, logger)
}

// prepareCursorTaskMcpForAgent materializes Cursor MCP configuration where
// cursor-agent actually discovers it (<taskCwd>/.cursor/mcp.json) while
// isolating approvals, workspace trust, and OAuth state in a per-task
// CURSOR_DATA_DIR:
//
//   - On restricted turns (taskCwd is .chatbot-sandbox/<groupId>): writes
//     <taskCwd>/.cursor/mcp.json = {"mcpServers":{}} and isolates
//     CURSOR_DATA_DIR to an empty temp dir with zero user auth files so Cursor
//     loads no host MCP servers or OAuth tokens.
//   - On owner turns with non-empty mcpConfig: safely writes or merges
//     <taskCwd>/.cursor/mcp.json (restoring any pre-existing file byte-for-byte
//     on cleanup), pre-approves all effective servers in
//     $CURSOR_DATA_DIR/projects/<slug>/mcp-approvals.json + .workspace-trusted,
//     seeds mcp-auth.json from CURSOR_MCP_AUTH_SOURCE or the persistent
//     ~/.chatbot-daemon/cursor-mcp-auth/<agent>/mcp-auth.json store (falling
//     back to ~/.cursor/projects/<slug>/mcp-auth.json), and writes back any
//     OAuth token refreshes on cleanup.
//   - On owner turns with empty/null mcpConfig: leaves Cursor native config
//     untouched and returns a no-op cleanup.
func prepareCursorTaskMcpForAgent(taskCwd, agentID string, mcpConfig json.RawMessage, restricted bool, env map[string]string, logger *slog.Logger) (func(), error) {
	noop := func() {}
	if !restricted && !hasManagedMcpConfig(mcpConfig) {
		return noop, nil
	}
	if env == nil {
		return nil, errors.New("cursor task env map is required")
	}

	var managedServers map[string]json.RawMessage
	if restricted {
		managedServers = map[string]json.RawMessage{}
	} else {
		var err error
		managedServers, err = parseCursorManagedMcpServers(mcpConfig)
		if err != nil {
			return nil, err
		}
	}

	userDataDir := ""
	if !restricted {
		userDataDir = resolveCursorUserDataDir(env)
	}

	effectiveServers := make(map[string]json.RawMessage, len(managedServers))
	for k, v := range managedServers {
		effectiveServers[k] = v
	}

	trimmedCwd := strings.TrimSpace(taskCwd)
	var mcpFileRollback func()
	if trimmedCwd != "" {
		var mergedServers map[string]json.RawMessage
		var err error
		mergedServers, mcpFileRollback, err = materializeCursorWorkdirMcpFile(trimmedCwd, managedServers, restricted)
		if err != nil {
			return nil, err
		}
		effectiveServers = mergedServers
	}

	cursorDataDir, err := os.MkdirTemp("", cursorTempDataDirPrefix+"*")
	if err != nil {
		if mcpFileRollback != nil {
			mcpFileRollback()
		}
		return nil, fmt.Errorf("create cursor data dir: %w", err)
	}
	_ = os.Chmod(cursorDataDir, 0o700)

	var (
		dstProjectAuth string
		authTarget     string
		baseAuthBytes  []byte
		baseAuthStamp  cursorMcpAuthStamp
	)

	var cleanupOnce sync.Once
	cleanup := func() {
		cleanupOnce.Do(func() {
			if !restricted && dstProjectAuth != "" && authTarget != "" {
				syncCursorProjectMcpAuthBack(dstProjectAuth, authTarget, baseAuthBytes, baseAuthStamp, logger)
			}
			if mcpFileRollback != nil {
				mcpFileRollback()
			}
			_ = os.RemoveAll(cursorDataDir)
		})
	}

	configData, err := marshalCursorMcpConfig(effectiveServers)
	if err != nil {
		cleanup()
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(cursorDataDir, "mcp.json"), configData, 0o600); err != nil {
		cleanup()
		return nil, fmt.Errorf("write cursor mcp.json: %w", err)
	}

	if trimmedCwd != "" {
		projectRoot := cursorProjectRoot(trimmedCwd)
		if restricted {
			projectRoot = cursorCanonicalPath(trimmedCwd)
		}
		projectSlug := cursorSlugifyPath(projectRoot)
		projectDataDir := filepath.Join(cursorDataDir, "projects", projectSlug)
		if err := os.MkdirAll(projectDataDir, 0o700); err != nil {
			cleanup()
			return nil, fmt.Errorf("create cursor project data dir: %w", err)
		}

		approvals, err := cursorMcpApprovalKeys(projectRoot, effectiveServers)
		if err != nil {
			cleanup()
			return nil, err
		}
		approvalData, err := json.MarshalIndent(approvals, "", "  ")
		if err != nil {
			cleanup()
			return nil, fmt.Errorf("marshal cursor mcp approvals: %w", err)
		}
		if err := os.WriteFile(filepath.Join(projectDataDir, "mcp-approvals.json"), append(approvalData, '\n'), 0o600); err != nil {
			cleanup()
			return nil, fmt.Errorf("write cursor mcp approvals: %w", err)
		}

		trustData, err := json.MarshalIndent(map[string]string{
			"trustedAt":     "1970-01-01T00:00:00Z",
			"workspacePath": projectRoot,
			"trustMethod":   "chatbot-managed",
		}, "", "  ")
		if err != nil {
			cleanup()
			return nil, fmt.Errorf("marshal cursor workspace trust: %w", err)
		}
		if err := os.WriteFile(filepath.Join(projectDataDir, cursorWorkspaceTrustedFile), append(trustData, '\n'), 0o600); err != nil {
			cleanup()
			return nil, fmt.Errorf("write cursor workspace trust: %w", err)
		}

		if !restricted {
			dstProjectAuth, authTarget, baseAuthBytes, baseAuthStamp = seedCursorAuthFiles(
				userDataDir, cursorDataDir, projectSlug, projectDataDir, agentID, env, logger,
			)
		}
	} else if !restricted {
		copyCursorTopLevelAuthFiles(userDataDir, cursorDataDir, logger)
	}

	env["CURSOR_DATA_DIR"] = cursorDataDir
	return cleanup, nil
}

// materializeCursorWorkdirMcpFile writes <taskCwd>/.cursor/mcp.json for
// cursor-agent discovery while preserving any existing user repo entries and
// rolling back byte-for-byte on cleanup.
func materializeCursorWorkdirMcpFile(taskCwd string, managedServers map[string]json.RawMessage, restricted bool) (map[string]json.RawMessage, func(), error) {
	cursorDir := filepath.Join(taskCwd, ".cursor")
	mcpPath := filepath.Join(cursorDir, "mcp.json")
	stateKey := filepath.Clean(mcpPath)

	cursorMcpFileMu.Lock()
	defer cursorMcpFileMu.Unlock()

	dirExisted := false
	if info, err := os.Lstat(cursorDir); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, nil, fmt.Errorf("refusing symlink directory %s", cursorDir)
		}
		if !info.IsDir() {
			return nil, nil, fmt.Errorf("path %s exists and is not a directory", cursorDir)
		}
		dirExisted = true
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, nil, fmt.Errorf("stat %s: %w", cursorDir, err)
	}

	effective := make(map[string]json.RawMessage, len(managedServers))
	state := cursorMcpFileStates[stateKey]

	var (
		hadPrior  bool
		priorData []byte
		priorMode fs.FileMode
	)

	if state != nil {
		hadPrior = state.hadPrior
		priorData = state.priorData
		priorMode = state.priorMode
		dirExisted = state.dirExisted
		if !restricted && hadPrior {
			existingServers, err := parseCursorManagedMcpServers(priorData)
			if err != nil {
				return nil, nil, fmt.Errorf("parse existing %s: %w", mcpPath, err)
			}
			for k, v := range existingServers {
				effective[k] = v
			}
		}
	} else if info, err := os.Lstat(mcpPath); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || info.IsDir() {
			return nil, nil, fmt.Errorf("refusing to overwrite non-regular file %s", mcpPath)
		}
		raw, readErr := os.ReadFile(mcpPath)
		if readErr != nil {
			return nil, nil, fmt.Errorf("read existing %s: %w", mcpPath, readErr)
		}
		hadPrior = true
		priorData = raw
		priorMode = info.Mode().Perm()
		if priorMode == 0 {
			priorMode = 0o600
		}
		if !restricted {
			existingServers, parseErr := parseCursorManagedMcpServers(raw)
			if parseErr != nil {
				return nil, nil, fmt.Errorf("parse existing %s: %w", mcpPath, parseErr)
			}
			for k, v := range existingServers {
				effective[k] = v
			}
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, nil, fmt.Errorf("stat %s: %w", mcpPath, err)
	}

	for k, v := range managedServers {
		effective[k] = v
	}

	payload, err := marshalCursorMcpConfig(effective)
	if err != nil {
		return nil, nil, err
	}

	if !dirExisted {
		if err := os.MkdirAll(cursorDir, 0o700); err != nil {
			return nil, nil, fmt.Errorf("create %s: %w", cursorDir, err)
		}
	}

	if state == nil && !hadPrior {
		f, err := os.OpenFile(mcpPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			if !dirExisted {
				_ = os.Remove(cursorDir)
			}
			return nil, nil, fmt.Errorf("create %s: %w", mcpPath, err)
		}
		_, writeErr := f.Write(payload)
		closeErr := f.Close()
		if writeErr != nil || closeErr != nil {
			_ = os.Remove(mcpPath)
			if !dirExisted {
				_ = os.Remove(cursorDir)
			}
			if writeErr != nil {
				return nil, nil, fmt.Errorf("write %s: %w", mcpPath, writeErr)
			}
			return nil, nil, fmt.Errorf("close %s: %w", mcpPath, closeErr)
		}
	} else {
		perm := fs.FileMode(0o600)
		if hadPrior && priorMode != 0 {
			perm = priorMode
		}
		if err := writeFileAtomic(mcpPath, payload, perm); err != nil {
			if !dirExisted && state == nil {
				_ = os.Remove(cursorDir)
			}
			return nil, nil, fmt.Errorf("write %s: %w", mcpPath, err)
		}
	}

	if state == nil {
		state = &cursorWorkdirMcpState{
			refCount:   1,
			dirExisted: dirExisted,
			hadPrior:   hadPrior,
			priorData:  priorData,
			priorMode:  priorMode,
		}
		cursorMcpFileStates[stateKey] = state
	} else {
		state.refCount++
	}

	var rollbackOnce sync.Once
	rollback := func() {
		rollbackOnce.Do(func() {
			cursorMcpFileMu.Lock()
			defer cursorMcpFileMu.Unlock()
			cur := cursorMcpFileStates[stateKey]
			if cur == nil {
				return
			}
			cur.refCount--
			if cur.refCount > 0 {
				return
			}
			delete(cursorMcpFileStates, stateKey)
			if cur.hadPrior {
				perm := cur.priorMode
				if perm == 0 {
					perm = 0o600
				}
				_ = writeFileAtomic(mcpPath, cur.priorData, perm)
				return
			}
			_ = os.Remove(mcpPath)
			if !cur.dirExisted {
				_ = os.Remove(cursorDir)
			}
		})
	}
	return effective, rollback, nil
}

// prepareOmpTaskMcp materializes <taskCwd>/.omp/mcp.json for an OMP task while
// safely preserving any pre-existing user repository entries and coordinating
// concurrent tasks sharing taskCwd via refcounting.
//
//   - On owner (non-restricted) turns: merges managed servers with any existing
//     <taskCwd>/.omp/mcp.json (preserving user-defined entries) and restores
//     the exact original file byte-for-byte once the last active task releases.
//   - On restricted turns (inside the daemon's sandbox dir): writes only the
//     managed servers without merging host/prior entries and restores any prior
//     file on cleanup.
func prepareOmpTaskMcp(taskCwd string, mcpConfig json.RawMessage, restricted bool, _ map[string]string) (func(), error) {
	noop := func() {}
	if !hasManagedMcpConfig(mcpConfig) {
		return noop, nil
	}
	trimmedCwd := strings.TrimSpace(taskCwd)
	if trimmedCwd == "" {
		return nil, errors.New("managed omp mcp_config requires a working directory")
	}

	managedServers, err := parseCursorManagedMcpServers(mcpConfig)
	if err != nil {
		return nil, err
	}

	ompDir := filepath.Join(trimmedCwd, ".omp")
	mcpPath := filepath.Join(ompDir, "mcp.json")
	stateKey := filepath.Clean(mcpPath)

	ompMcpFileMu.Lock()
	defer ompMcpFileMu.Unlock()

	dirExisted := false
	if info, statErr := os.Lstat(ompDir); statErr == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, fmt.Errorf("refusing symlink directory %s", ompDir)
		}
		if !info.IsDir() {
			return nil, fmt.Errorf("path %s exists and is not a directory", ompDir)
		}
		dirExisted = true
	} else if !errors.Is(statErr, fs.ErrNotExist) {
		return nil, fmt.Errorf("stat %s: %w", ompDir, statErr)
	}

	state := ompMcpFileStates[stateKey]
	isNewState := state == nil
	if isNewState {
		var (
			hadPrior  bool
			priorData []byte
			priorMode fs.FileMode
		)
		if info, statErr := os.Lstat(mcpPath); statErr == nil {
			if info.Mode()&os.ModeSymlink != 0 || info.IsDir() {
				return nil, fmt.Errorf("refusing to overwrite non-regular file %s", mcpPath)
			}
			raw, readErr := os.ReadFile(mcpPath)
			if readErr != nil {
				return nil, fmt.Errorf("read existing %s: %w", mcpPath, readErr)
			}
			hadPrior = true
			priorData = raw
			priorMode = info.Mode().Perm()
			if priorMode == 0 {
				priorMode = 0o600
			}
			if !restricted {
				if _, parseErr := parseCursorManagedMcpServers(raw); parseErr != nil {
					return nil, fmt.Errorf("parse existing %s: %w", mcpPath, parseErr)
				}
			}
		} else if !errors.Is(statErr, fs.ErrNotExist) {
			return nil, fmt.Errorf("stat %s: %w", mcpPath, statErr)
		}
		state = &ompWorkdirMcpState{
			dirExisted:  dirExisted,
			hadPrior:    hadPrior,
			priorData:   priorData,
			priorMode:   priorMode,
			restricted:  restricted,
			activeTasks: make(map[uint64]map[string]json.RawMessage),
		}
	}

	ompMcpNextToken++
	token := ompMcpNextToken
	clonedManaged := cloneRawMessageMap(managedServers)

	payload, err := renderOmpMergedMcpConfig(state, token, clonedManaged)
	if err != nil {
		return nil, err
	}

	if isNewState && !state.dirExisted {
		if err := os.MkdirAll(ompDir, 0o700); err != nil {
			return nil, fmt.Errorf("create %s: %w", ompDir, err)
		}
	}

	if isNewState && !state.hadPrior {
		f, err := os.OpenFile(mcpPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			if !state.dirExisted {
				_ = os.Remove(ompDir)
			}
			return nil, fmt.Errorf("create %s: %w", mcpPath, err)
		}
		_, writeErr := f.Write(payload)
		closeErr := f.Close()
		if writeErr != nil || closeErr != nil {
			_ = os.Remove(mcpPath)
			if !state.dirExisted {
				_ = os.Remove(ompDir)
			}
			if writeErr != nil {
				return nil, fmt.Errorf("write %s: %w", mcpPath, writeErr)
			}
			return nil, fmt.Errorf("close %s: %w", mcpPath, closeErr)
		}
	} else {
		perm := fs.FileMode(0o600)
		if state.hadPrior && state.priorMode != 0 {
			perm = state.priorMode
		}
		if err := writeFileAtomic(mcpPath, payload, perm); err != nil {
			if isNewState && !state.dirExisted {
				_ = os.Remove(ompDir)
			}
			return nil, fmt.Errorf("write %s: %w", mcpPath, err)
		}
	}

	state.activeTasks[token] = clonedManaged
	state.refCount++
	if isNewState {
		ompMcpFileStates[stateKey] = state
	}

	var cleanupOnce sync.Once
	cleanup := func() {
		cleanupOnce.Do(func() {
			ompMcpFileMu.Lock()
			defer ompMcpFileMu.Unlock()
			cur := ompMcpFileStates[stateKey]
			if cur == nil {
				return
			}
			delete(cur.activeTasks, token)
			cur.refCount--
			if cur.refCount > 0 {
				if nextPayload, err := renderOmpMergedMcpConfig(cur, 0, nil); err == nil {
					perm := fs.FileMode(0o600)
					if cur.hadPrior && cur.priorMode != 0 {
						perm = cur.priorMode
					}
					_ = writeFileAtomic(mcpPath, nextPayload, perm)
				}
				return
			}
			delete(ompMcpFileStates, stateKey)
			if cur.hadPrior {
				perm := cur.priorMode
				if perm == 0 {
					perm = 0o600
				}
				_ = writeFileAtomic(mcpPath, cur.priorData, perm)
				return
			}
			_ = os.Remove(mcpPath)
			if !cur.dirExisted {
				_ = os.Remove(ompDir)
			}
		})
	}
	return cleanup, nil
}

func renderOmpMergedMcpConfig(state *ompWorkdirMcpState, extraToken uint64, extraServers map[string]json.RawMessage) ([]byte, error) {
	effective := make(map[string]json.RawMessage)
	if !state.restricted && state.hadPrior {
		priorServers, err := parseCursorManagedMcpServers(state.priorData)
		if err != nil {
			return nil, fmt.Errorf("parse prior omp mcp.json: %w", err)
		}
		for k, v := range priorServers {
			effective[k] = v
		}
	}

	tokens := make([]uint64, 0, len(state.activeTasks)+1)
	for tok := range state.activeTasks {
		tokens = append(tokens, tok)
	}
	sort.Slice(tokens, func(i, j int) bool { return tokens[i] < tokens[j] })
	for _, tok := range tokens {
		for k, v := range state.activeTasks[tok] {
			effective[k] = v
		}
	}
	if extraToken != 0 {
		for k, v := range extraServers {
			effective[k] = v
		}
	}
	return marshalCursorMcpConfig(effective)
}

func cloneRawMessageMap(src map[string]json.RawMessage) map[string]json.RawMessage {
	dst := make(map[string]json.RawMessage, len(src))
	for k, v := range src {
		dst[k] = append(json.RawMessage(nil), v...)
	}
	return dst
}

func hasManagedMcpConfig(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null"))
}

func resolveCursorUserDataDir(env map[string]string) string {
	if env != nil {
		if dir := strings.TrimSpace(env["CURSOR_DATA_DIR"]); dir != "" && filepath.IsAbs(dir) {
			return filepath.Clean(dir)
		}
	}
	if dir := strings.TrimSpace(os.Getenv("CURSOR_DATA_DIR")); dir != "" && filepath.IsAbs(dir) {
		return filepath.Clean(dir)
	}
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return ""
	}
	return filepath.Join(home, ".cursor")
}

func managedCursorMcpAuthStorePath(agentID string) string {
	dir, err := ConfigDir()
	if err != nil || strings.TrimSpace(dir) == "" {
		return ""
	}
	key := sanitizeSandboxGroupID(agentID)
	return filepath.Join(dir, cursorMcpAuthStoreDirName, key, cursorMcpAuthFile)
}

func seedCursorAuthFiles(
	userDataDir, cursorDataDir, projectSlug, projectDataDir, agentID string,
	env map[string]string,
	logger *slog.Logger,
) (dstProjectAuth, authTarget string, baseAuthBytes []byte, baseStamp cursorMcpAuthStamp) {
	copyCursorTopLevelAuthFiles(userDataDir, cursorDataDir, logger)

	dstProjectAuth = filepath.Join(projectDataDir, cursorMcpAuthFile)

	// 1. Explicit CURSOR_MCP_AUTH_SOURCE (from host env or explicit override) wins.
	authSource := ""
	if env != nil {
		authSource = strings.TrimSpace(env[cursorMcpAuthSourceEnv])
	}
	if authSource == "" {
		authSource = strings.TrimSpace(os.Getenv(cursorMcpAuthSourceEnv))
	}
	if authSource != "" {
		if srcFile, ok := resolveCursorAuthSourceFile(authSource); ok {
			authTarget = srcFile
			if data, err := readRegularFileBytes(srcFile); err == nil {
				if writeErr := os.WriteFile(dstProjectAuth, data, 0o600); writeErr != nil {
					if logger != nil {
						logger.Warn("cursor mcp: copy auth from CURSOR_MCP_AUTH_SOURCE failed", "source", srcFile, "error", writeErr)
					}
				} else {
					baseAuthBytes = data
					baseStamp = statCursorAuthStamp(dstProjectAuth)
				}
			} else if logger != nil {
				logger.Warn("cursor mcp: read CURSOR_MCP_AUTH_SOURCE failed", "source", srcFile, "error", err)
			}
			return dstProjectAuth, authTarget, baseAuthBytes, baseStamp
		}
	}

	// 2. Persistent daemon-managed Cursor MCP auth store (~/.chatbot-daemon/cursor-mcp-auth/<agent>/mcp-auth.json),
	//    falling back to ~/.cursor/projects/<slug>/mcp-auth.json when the store is not yet seeded.
	storePath := managedCursorMcpAuthStorePath(agentID)
	authTarget = storePath
	if storePath != "" {
		if data, err := readRegularFileBytes(storePath); err == nil {
			if writeErr := os.WriteFile(dstProjectAuth, data, 0o600); writeErr != nil {
				if logger != nil {
					logger.Warn("cursor mcp: copy auth from persistent store failed", "store", storePath, "error", writeErr)
				}
			} else {
				baseAuthBytes = data
				baseStamp = statCursorAuthStamp(dstProjectAuth)
			}
			return dstProjectAuth, authTarget, baseAuthBytes, baseStamp
		}
	}

	if userDataDir != "" {
		srcProjectAuth := filepath.Join(userDataDir, "projects", projectSlug, cursorMcpAuthFile)
		if data, err := readRegularFileBytes(srcProjectAuth); err == nil {
			if writeErr := os.WriteFile(dstProjectAuth, data, 0o600); writeErr != nil {
				if logger != nil {
					logger.Warn("cursor mcp: copy project mcp-auth.json failed", "source", srcProjectAuth, "error", writeErr)
				}
			} else {
				baseAuthBytes = data
				baseStamp = statCursorAuthStamp(dstProjectAuth)
				// Seed the persistent store with the initial user copy so rotated
				// refresh tokens stay tracked across future turns without mutating ~/.cursor.
				if storePath != "" {
					cursorMcpAuthMu.Lock()
					if _, statErr := os.Stat(storePath); errors.Is(statErr, fs.ErrNotExist) {
						if mkErr := os.MkdirAll(filepath.Dir(storePath), 0o700); mkErr == nil {
							_ = writeFileAtomic(storePath, data, 0o600)
						}
					}
					cursorMcpAuthMu.Unlock()
				}
			}
		} else if !errors.Is(err, fs.ErrNotExist) && logger != nil {
			logger.Warn("cursor mcp: read project mcp-auth.json failed", "source", srcProjectAuth, "error", err)
		}
	}

	return dstProjectAuth, authTarget, baseAuthBytes, baseStamp
}

func statCursorAuthStamp(path string) cursorMcpAuthStamp {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return cursorMcpAuthStamp{}
	}
	return cursorMcpAuthStamp{
		modTime: info.ModTime(),
		size:    info.Size(),
		valid:   true,
	}
}

func syncCursorProjectMcpAuthBack(dstProjectAuth, authTarget string, baseAuthBytes []byte, baseStamp cursorMcpAuthStamp, logger *slog.Logger) {
	if strings.TrimSpace(dstProjectAuth) == "" || strings.TrimSpace(authTarget) == "" {
		return
	}
	localBytes, err := readRegularFileBytes(dstProjectAuth)
	if err != nil {
		return
	}
	curStamp := statCursorAuthStamp(dstProjectAuth)
	if curStamp.valid && baseStamp.valid && curStamp == baseStamp && sha256.Sum256(localBytes) == sha256.Sum256(baseAuthBytes) {
		return
	}
	if len(baseAuthBytes) > 0 && sha256.Sum256(localBytes) == sha256.Sum256(baseAuthBytes) {
		return
	}

	localEntries, err := parseCursorMcpAuthEntries(localBytes)
	if err != nil {
		return
	}
	baseEntries := map[string]json.RawMessage{}
	if len(bytes.TrimSpace(baseAuthBytes)) > 0 {
		if parsed, pErr := parseCursorMcpAuthEntries(baseAuthBytes); pErr == nil {
			baseEntries = parsed
		}
	}

	cursorMcpAuthMu.Lock()
	defer cursorMcpAuthMu.Unlock()

	if err := os.MkdirAll(filepath.Dir(authTarget), 0o700); err != nil {
		if logger != nil {
			logger.Warn("cursor mcp: create auth store dir failed during write-back", "target", authTarget, "error", err)
		}
		return
	}

	targetEntries := map[string]json.RawMessage{}
	if existingTarget, readErr := readRegularFileBytes(authTarget); readErr == nil && len(bytes.TrimSpace(existingTarget)) > 0 {
		if parsed, pErr := parseCursorMcpAuthEntries(existingTarget); pErr == nil {
			targetEntries = parsed
		} else {
			if logger != nil {
				logger.Warn("cursor mcp: skipping auth write-back due to unparseable target", "target", authTarget, "error", pErr)
			}
			return
		}
	} else if readErr != nil && !errors.Is(readErr, fs.ErrNotExist) {
		if logger != nil {
			logger.Warn("cursor mcp: read auth target failed during write-back", "target", authTarget, "error", readErr)
		}
		return
	}

	if !mergeCursorMcpAuthEntries(targetEntries, baseEntries, localEntries) {
		return
	}
	mergedData, err := json.MarshalIndent(targetEntries, "", "  ")
	if err != nil {
		return
	}
	mergedData = append(mergedData, '\n')

	dst := authTarget
	if resolved, evalErr := filepath.EvalSymlinks(dst); evalErr == nil {
		dst = resolved
	}
	if err := writeFileAtomic(dst, mergedData, 0o600); err != nil && logger != nil {
		logger.Warn("cursor mcp: write back refreshed mcp-auth.json failed", "target", dst, "error", err)
	}
}

func parseCursorMcpAuthEntries(data []byte) (map[string]json.RawMessage, error) {
	var entries map[string]json.RawMessage
	if err := json.Unmarshal(data, &entries); err != nil {
		return nil, err
	}
	if entries == nil {
		entries = map[string]json.RawMessage{}
	}
	return entries, nil
}

func cursorMcpAuthEntryHasLogin(entry json.RawMessage) bool {
	var parsed struct {
		Tokens *struct {
			AccessToken  string `json:"access_token"`
			RefreshToken string `json:"refresh_token"`
		} `json:"tokens"`
	}
	if err := json.Unmarshal(entry, &parsed); err != nil {
		return false
	}
	return parsed.Tokens != nil && (parsed.Tokens.AccessToken != "" || parsed.Tokens.RefreshToken != "")
}

func mergeCursorMcpAuthEntries(target, base, local map[string]json.RawMessage) bool {
	changed := false
	for name, entry := range local {
		if prior, ok := base[name]; ok && cursorJSONEqual(prior, entry) {
			continue
		}
		current, ok := target[name]
		if ok && (cursorJSONEqual(current, entry) || (cursorMcpAuthEntryHasLogin(current) && !cursorMcpAuthEntryHasLogin(entry))) {
			continue
		}
		target[name] = entry
		changed = true
	}
	for name, prior := range base {
		if _, ok := local[name]; ok {
			continue
		}
		if current, ok := target[name]; ok && cursorJSONEqual(current, prior) {
			delete(target, name)
			changed = true
		}
	}
	return changed
}

func cursorJSONEqual(a, b json.RawMessage) bool {
	var av, bv any
	if json.Unmarshal(a, &av) != nil || json.Unmarshal(b, &bv) != nil {
		return bytes.Equal(a, b)
	}
	return reflect.DeepEqual(av, bv)
}

func readRegularFileBytes(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("path %s is not a regular file", path)
	}
	return os.ReadFile(path)
}

func copyCursorTopLevelAuthFiles(userDataDir, cursorDataDir string, logger *slog.Logger) {
	if userDataDir == "" {
		return
	}
	for _, name := range []string{"auth.json", "cli-config.json", cursorMcpAuthFile} {
		src := filepath.Join(userDataDir, name)
		dst := filepath.Join(cursorDataDir, name)
		if err := copyRegularFileReadOnly(src, dst, 0o600); err != nil && !errors.Is(err, fs.ErrNotExist) && logger != nil {
			logger.Warn("cursor mcp: copy user auth file failed", "file", name, "error", err)
		}
	}
}

func resolveCursorAuthSourceFile(source string) (string, bool) {
	source = strings.TrimSpace(source)
	if source == "" {
		return "", false
	}
	if source == "~" || strings.HasPrefix(source, "~/") {
		home, err := os.UserHomeDir()
		if err != nil || strings.TrimSpace(home) == "" {
			return "", false
		}
		if source == "~" {
			source = home
		} else {
			source = filepath.Join(home, source[2:])
		}
	}
	if !filepath.IsAbs(source) {
		return "", false
	}
	source = filepath.Clean(source)
	info, err := os.Stat(source)
	if err != nil {
		return "", false
	}
	if info.IsDir() {
		source = filepath.Join(source, cursorMcpAuthFile)
		info, err = os.Stat(source)
		if err != nil || info.IsDir() {
			return "", false
		}
	}
	if filepath.Base(source) != cursorMcpAuthFile {
		return "", false
	}
	return source, true
}

func copyRegularFileReadOnly(src, dst string, perm fs.FileMode) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return nil
	}
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return os.WriteFile(dst, data, perm)
}

func parseCursorManagedMcpServers(raw json.RawMessage) (map[string]json.RawMessage, error) {
	var cfg struct {
		McpServers map[string]json.RawMessage `json:"mcpServers"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("parse mcp_config json: %w", err)
	}
	if cfg.McpServers == nil {
		return map[string]json.RawMessage{}, nil
	}
	for name, server := range cfg.McpServers {
		if strings.TrimSpace(name) == "" {
			return nil, fmt.Errorf("mcp server name must not be empty")
		}
		var obj map[string]any
		if err := json.Unmarshal(server, &obj); err != nil {
			return nil, fmt.Errorf("mcp_servers.%s: %w", name, err)
		}
		if obj == nil {
			return nil, fmt.Errorf("mcp_servers.%s must be a JSON object", name)
		}
	}
	return cfg.McpServers, nil
}

func marshalCursorMcpConfig(servers map[string]json.RawMessage) ([]byte, error) {
	if servers == nil {
		servers = map[string]json.RawMessage{}
	}
	data, err := json.MarshalIndent(cursorMcpConfigFile{McpServers: servers}, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("marshal cursor mcp config: %w", err)
	}
	return append(data, '\n'), nil
}

func cursorMcpApprovalKeys(projectRoot string, servers map[string]json.RawMessage) ([]string, error) {
	names := make([]string, 0, len(servers))
	for name := range servers {
		names = append(names, name)
	}
	sort.Strings(names)

	approvals := make([]string, 0, len(names))
	for _, name := range names {
		server, err := marshalCursorMcpApprovalServer(servers[name])
		if err != nil {
			return nil, fmt.Errorf("marshal mcp_servers.%s for cursor approval: %w", name, err)
		}
		pathJSON, err := json.Marshal(projectRoot)
		if err != nil {
			return nil, fmt.Errorf("marshal cursor project root: %w", err)
		}
		payload := []byte(`{"path":`)
		payload = append(payload, pathJSON...)
		payload = append(payload, []byte(`,"server":`)...)
		payload = append(payload, server...)
		payload = append(payload, '}')

		sum := sha256.Sum256(payload)
		approvals = append(approvals, name+"-"+hex.EncodeToString(sum[:])[:16])
	}
	return approvals, nil
}

func marshalCursorMcpApprovalServer(raw json.RawMessage) ([]byte, error) {
	compact := &bytes.Buffer{}
	if err := json.Compact(compact, raw); err != nil {
		return nil, err
	}

	var fields map[string]json.RawMessage
	if err := json.Unmarshal(compact.Bytes(), &fields); err != nil {
		return nil, err
	}
	if command, isStdio := fields["command"]; isStdio {
		return marshalJSONStringifyCompatible(cursorStdioMcpApprovalServer{
			Type:    fields["type"],
			Command: command,
			Args:    fields["args"],
			Env:     fields["env"],
			Cwd:     fields["cwd"],
		})
	}
	if url, isRemote := fields["url"]; isRemote {
		return marshalJSONStringifyCompatible(cursorRemoteMcpApprovalServer{
			Type:    fields["type"],
			URL:     url,
			Headers: fields["headers"],
		})
	}
	return compact.Bytes(), nil
}

func marshalJSONStringifyCompatible(value any) ([]byte, error) {
	buf := &bytes.Buffer{}
	enc := json.NewEncoder(buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}

func cursorCanonicalPath(workDir string) string {
	if workDir == "" {
		return workDir
	}
	dir, err := filepath.EvalSymlinks(workDir)
	if err != nil {
		dir = workDir
	}
	dir, err = filepath.Abs(dir)
	if err != nil {
		dir = workDir
	}
	return filepath.Clean(dir)
}

func cursorProjectRoot(workDir string) string {
	if workDir == "" {
		return workDir
	}
	dir := cursorCanonicalPath(workDir)
	fallback := dir
	for {
		if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return fallback
		}
		dir = parent
	}
}

func cursorSlugifyPath(path string) string {
	var b strings.Builder
	lastDash := false
	for _, r := range path {
		isAlphaNum := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
		if isAlphaNum {
			b.WriteRune(r)
			lastDash = false
			continue
		}
		if !lastDash {
			b.WriteByte('-')
			lastDash = true
		}
	}
	return strings.Trim(b.String(), "-")
}
