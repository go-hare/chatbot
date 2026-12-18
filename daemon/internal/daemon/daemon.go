package daemon

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	"chatbot/daemon/pkg/agent"
	"chatbot/daemon/pkg/awakeclock"
	"chatbot/daemon/pkg/protocol"
	"chatbot/daemon/pkg/redact"
	"chatbot/daemon/pkg/taskfailure"
)

// LocalAttachment represents a task attachment downloaded into a per-task
// temporary directory so local CLIs can read it directly.
type LocalAttachment struct {
	Name      string
	MimeType  string
	Size      int64
	LocalPath string
	Width     int32
	Height    int32
}

// StagedKnowledgeFile represents a group knowledge base file exposed in a task
// prompt. LocalPath is populated when the file was downloaded locally for direct
// reading by CLI agents.
type StagedKnowledgeFile struct {
	Name        string
	MimeType    string
	Size        int64
	AddedByName string
	LocalPath   string
}

const (
	maxStagedKnowledgeFiles     = 5
	maxStagedKnowledgeFileBytes = 2 * 1024 * 1024

	defaultRuntimeRefreshInterval = 5 * time.Minute
	defaultTempGCInterval         = 30 * time.Minute
	defaultTempGCInitialDelay     = 5 * time.Second
	idleWatchdogMaxTick           = 30 * time.Second
	codexRolloutCheckInterval     = 25 * time.Millisecond
	codexRolloutCheckTimeout      = 150 * time.Millisecond
)

var (
	terminalResultHandoffBudget = 30 * time.Second
	drainMessagesGraceTimeout   = 10 * time.Second
)

type runtimeBinding struct {
	runtimeID string
	agentID   string
	platform  string
	name      string
	path      string
	version   string
	skills    []protocol.SkillEntry
}

// Daemon coordinates CLI probing, registration, WebSocket wakeups/RPC,
// task claiming, execution via pkg/agent, event streaming, and graceful shutdown.
type Daemon struct {
	cfg            Config
	client         *Client
	sidebarBrowser *SidebarBrowserClient
	sidebarMcp     *SidebarBrowserMcpServer
	cuaDriver      *CuaDriverConfig
	logger         *slog.Logger
	bootID         string
	warmPool       *agent.WarmSessionPool
	wsRPC          *wsRPCClient

	slots                    chan int
	pollWakeup               chan struct{}
	sessions                 *SessionStore
	terminalReports          *pendingTerminalReportStore
	terminalReplayWake       chan struct{}
	terminalDeliveryMu       sync.Mutex
	terminalDelivering       map[string]struct{}
	heldMu                   sync.RWMutex
	heldTasks                map[string]struct{}
	claimRecoveryPending     atomic.Bool
	wsClaimHTTPFallbackAfter atomic.Int64
	prepareLeaseInterval     time.Duration
	runtimeRefreshInterval   time.Duration
	tempGCInterval           time.Duration
	tempGCInitialDelay       time.Duration

	mu                   sync.RWMutex
	runtimes             map[string]runtimeBinding // runtimeID -> binding
	activeTasks          map[string]*activeTaskHandle
	codexHomes           map[string]string   // scopeKey -> reusable owner CODEX_HOME dir
	inUseCodexScopes     map[string]int      // scopeKey -> active owner turn count using reusable CODEX_HOME
	activeCodexHomes     map[string]struct{} // active per-task CODEX_HOME dirs protected from pruning
	activeWorkDirs       map[string]int      // refcounted active work/temp dirs protected from GC
	cuaWrapperDirs       map[string]struct{} // deterministic CLI wrapper dirs cleaned up on Close
	codexHomeMu          sync.Mutex          // serializes CODEX_HOME provisioning/sync
	inFlightWG           sync.WaitGroup
	probeFn              func(ctx context.Context, filter []string) []ProbedAgent
	scanSkillsFn         func(platform string) ([]protocol.SkillEntry, error)
	backendFactory       func(provider string, cfg agent.Config) (agent.Backend, error)
	checkOpenCodeClockFn func(ctx context.Context, cfg agent.Config, opts agent.ExecOptions) error
}

type activeTaskHandle struct {
	cancel               context.CancelFunc
	userCancelled        atomic.Bool
	hasPendingSupplement atomic.Bool
	supplementNotify     chan struct{}
}

// New creates a Daemon configured with cfg and logger.
func New(cfg Config, logger *slog.Logger) (*Daemon, error) {
	if strings.TrimSpace(cfg.ServerURL) == "" {
		return nil, errors.New("server URL is required (run `chatbot-daemon login` or pass --server)")
	}
	if strings.TrimSpace(cfg.Token) == "" {
		return nil, errors.New("access token is required (run `chatbot-daemon login` or pass --token)")
	}
	if strings.TrimSpace(cfg.DaemonID) == "" {
		cfg.DaemonID = GenerateDaemonID()
	}
	if cfg.MaxConcurrency <= 0 {
		cfg.MaxConcurrency = DefaultMaxConcurrency
	}
	if cfg.PollInterval <= 0 {
		cfg.PollInterval = DefaultPollInterval
	}
	if cfg.HeartbeatInterval <= 0 {
		cfg.HeartbeatInterval = DefaultHeartbeatInterval
	}
	if cfg.EventFlushInterval <= 0 {
		cfg.EventFlushInterval = DefaultEventFlushInterval
	}
	if cfg.DaemonVersion == "" {
		cfg.DaemonVersion = DefaultDaemonVersion
	}
	if logger == nil {
		logger = slog.Default()
	}

	slots := make(chan int, cfg.MaxConcurrency)
	for i := 0; i < cfg.MaxConcurrency; i++ {
		slots <- i
	}

	sidebarBrowser, bridgeErr := CaptureSidebarBrowserClientFromEnv()
	if bridgeErr != nil {
		logger.Warn("sidebar browser bridge disabled due to invalid configuration", "error", bridgeErr)
	} else if sidebarBrowser != nil {
		logger.Info("sidebar browser bridge configured", "url", sidebarBrowser.BaseURL())
	}

	cuaDriver := CaptureCuaDriverConfigFromEnv()
	if cuaDriver != nil {
		if cuaDriver.StateFilePath != "" {
			logger.Info("cua-driver desktop automation configured (dynamic state)", "state_file", cuaDriver.StateFilePath)
		} else {
			logger.Info("cua-driver desktop automation configured", "bin", cuaDriver.BinaryPath, "socket", cuaDriver.SocketPath)
		}
	}

	client := NewClient(cfg.ServerURL, cfg.Token)

	var sidebarMcp *SidebarBrowserMcpServer
	mcpSrv, mcpErr := NewSidebarBrowserMcpServer(sidebarBrowser, logger)
	if mcpErr != nil {
		logger.Warn("local ChatBot MCP server failed to start; interactive and sidebar browser tools disabled", "error", mcpErr)
	} else {
		mcpSrv.SetGatewayClient(client)
		sidebarMcp = mcpSrv
		if sidebarBrowser != nil {
			logger.Info("local ChatBot MCP server listening", "url", mcpSrv.EndpointURL(), "sidebar_browser", true)
		} else {
			logger.Info("local ChatBot MCP server listening (interaction-only)", "url", mcpSrv.EndpointURL(), "sidebar_browser", false)
		}
	}

	sessions := NewSessionStore(cfg.SessionsPath, logger)
	sessions.Load()

	reportBaseDir := strings.TrimSpace(cfg.TerminalReportDir)
	if reportBaseDir == "" && strings.TrimSpace(cfg.SessionsPath) != "" {
		reportBaseDir = filepath.Dir(cfg.SessionsPath)
	}
	terminalReports, repErr := newPendingTerminalReportStore(reportBaseDir, cfg.ServerURL, cfg.DaemonID)
	if repErr != nil {
		logger.Warn("persistent terminal report queue disabled", "error", repErr)
	}

	bootBytes := make([]byte, 8)
	_, _ = rand.Read(bootBytes)
	bootID := "boot-" + hex.EncodeToString(bootBytes)

	return &Daemon{
		cfg:                    cfg,
		bootID:                 bootID,
		client:                 client,
		sidebarBrowser:         sidebarBrowser,
		sidebarMcp:             sidebarMcp,
		cuaDriver:              cuaDriver,
		logger:                 logger,
		warmPool:               agent.NewWarmSessionPoolFromEnv(logger),
		wsRPC:                  newWSRPCClient(wsRPCResponseGrace),
		slots:                  slots,
		pollWakeup:             make(chan struct{}, 1),
		sessions:               sessions,
		terminalReports:        terminalReports,
		terminalReplayWake:     make(chan struct{}, 1),
		terminalDelivering:     make(map[string]struct{}),
		heldTasks:              make(map[string]struct{}),
		prepareLeaseInterval:   15 * time.Second,
		runtimeRefreshInterval: defaultRuntimeRefreshInterval,
		tempGCInterval:         defaultTempGCInterval,
		tempGCInitialDelay:     defaultTempGCInitialDelay,
		runtimes:               make(map[string]runtimeBinding),
		activeTasks:            make(map[string]*activeTaskHandle),
		codexHomes:             make(map[string]string),
		inUseCodexScopes:       make(map[string]int),
		activeCodexHomes:       make(map[string]struct{}),
		activeWorkDirs:         make(map[string]int),
		cuaWrapperDirs:         make(map[string]struct{}),
		probeFn:                ProbeAgents,
		scanSkillsFn:           ScanLocalSkills,
		backendFactory:         agent.ResolveBackend,
		checkOpenCodeClockFn:   agent.CheckOpenCodeResumeClock,
	}, nil
}

// SidebarBrowser returns the configured Electron sidebar browser bridge client,
// or nil when running standalone without Electron's loopback bridge.
func (d *Daemon) SidebarBrowser() *SidebarBrowserClient {
	return d.sidebarBrowser
}

func (d *Daemon) resolveCuaDriverConfig() *CuaDriverConfig {
	if d == nil {
		return nil
	}
	return d.cuaDriver.Resolve()
}

func (d *Daemon) trackCuaWrapperDir(dir string) {
	dir = strings.TrimSpace(dir)
	if d == nil || dir == "" {
		return
	}
	d.mu.Lock()
	if d.cuaWrapperDirs == nil {
		d.cuaWrapperDirs = make(map[string]struct{})
	}
	d.cuaWrapperDirs[dir] = struct{}{}
	d.mu.Unlock()
}

// Close releases background resources owned by the daemon (closing the warm
// session pool before removing managed temporary Codex homes so persistent
// Codex sessions survive restarts cleanly). It is safe to call more than once.
func (d *Daemon) Close() error {
	if d == nil {
		return nil
	}
	if d.warmPool != nil {
		d.warmPool.Close()
	}
	var closeErr error
	if d.sidebarMcp != nil {
		closeErr = d.sidebarMcp.Close()
	}
	d.mu.Lock()
	homes := d.codexHomes
	d.codexHomes = make(map[string]string)
	wrapperDirs := d.cuaWrapperDirs
	d.cuaWrapperDirs = make(map[string]struct{})
	d.mu.Unlock()
	for _, dir := range homes {
		_ = cleanupManagedCodexHome(dir)
	}
	for dir := range wrapperDirs {
		_ = os.RemoveAll(dir)
	}
	return closeErr
}

// Run probes local CLIs, registers with the gateway, connects WebSocket, and
// runs the claim/execution loops until ctx is cancelled.
func (d *Daemon) Run(ctx context.Context) error {
	defer func() {
		d.waitInFlight(30 * time.Second)
		if d.client != nil {
			if rts := d.runtimeIDs(); len(rts) > 0 {
				deregCtx, deregCancel := context.WithTimeout(context.Background(), 3*time.Second)
				if err := d.client.Deregister(deregCtx, d.daemonID(), rts); err != nil {
					d.logger.Debug("daemon deregister failed on shutdown", "error", err)
				}
				deregCancel()
			}
		}
		_ = d.Close()
	}()

	// Replay persisted terminal reports BEFORE registering the new bootID so the gateway's
	// new-boot orphan recovery cannot prematurely fail completed tasks from the previous run.
	d.replayPendingTerminalReportsOnce(ctx)

	if err := d.registerAndSyncSkills(ctx); err != nil {
		return err
	}

	replayDone := make(chan struct{})
	go func() {
		defer close(replayDone)
		d.terminalReportReplayLoop(ctx)
	}()

	gcDone := make(chan struct{})
	go func() {
		defer close(gcDone)
		d.runTempGCLoop(ctx)
	}()

	refreshDone := make(chan struct{})
	go func() {
		defer close(refreshDone)
		d.runRuntimeRefreshLoop(ctx)
	}()

	wsDone := make(chan struct{})
	go func() {
		defer close(wsDone)
		d.runWSLoop(ctx)
	}()

	d.pollLoop(ctx)
	<-wsDone
	<-refreshDone
	<-gcDone
	<-replayDone
	return nil
}

func (d *Daemon) runTempGCLoop(ctx context.Context) {
	initialDelay := d.tempGCInitialDelay
	if initialDelay <= 0 {
		initialDelay = defaultTempGCInitialDelay
	}
	interval := d.tempGCInterval
	if interval <= 0 {
		interval = defaultTempGCInterval
	}

	initTimer := time.NewTimer(initialDelay)
	select {
	case <-ctx.Done():
		initTimer.Stop()
		return
	case <-initTimer.C:
	}

	runDaemonTempGC(d.cfg.Workdir, defaultDaemonTempGCMaxAge, d.snapshotActiveGCProtectedDirs(), d.logger)

	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			runDaemonTempGC(d.cfg.Workdir, defaultDaemonTempGCMaxAge, d.snapshotActiveGCProtectedDirs(), d.logger)
		}
	}
}

func (d *Daemon) runRuntimeRefreshLoop(ctx context.Context) {
	interval := d.runtimeRefreshInterval
	if interval <= 0 {
		interval = defaultRuntimeRefreshInterval
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			d.refreshRuntimes(ctx)
		}
	}
}

func (d *Daemon) refreshRuntimes(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	rawProbed := d.probeFn(ctx, d.cfg.Agents)
	probed, rejected := FilterSupportedProbedAgents(rawProbed)
	for _, rej := range rejected {
		d.logger.Warn("skipping local agent CLI below minimum supported version",
			"platform", rej.Agent.Platform,
			"path", rej.Agent.Path,
			"version", rej.Agent.Version,
			"reason", rej.Reason,
		)
	}
	if len(probed) == 0 {
		d.logger.Debug("periodic runtime probe returned no supported CLIs; preserving existing runtime bindings")
		return
	}

	d.mu.RLock()
	existingByPlatform := make(map[string]runtimeBinding, len(d.runtimes))
	for _, b := range d.runtimes {
		existingByPlatform[b.platform] = b
	}
	d.mu.RUnlock()

	changed := false
	for _, p := range probed {
		prev, ok := existingByPlatform[p.Platform]
		if !ok || prev.path != p.Path || prev.version != p.Version {
			changed = true
			break
		}
	}
	if !changed {
		return
	}
	if err := d.registerProbedAgents(ctx, probed); err != nil && ctx.Err() == nil {
		d.logger.Warn("periodic runtime refresh registration failed; preserving existing runtime bindings", "error", err)
	}
}

func (d *Daemon) registerAndSyncSkills(ctx context.Context) error {
	rawProbed := d.probeFn(ctx, d.cfg.Agents)
	probed, rejected := FilterSupportedProbedAgents(rawProbed)
	for _, rej := range rejected {
		d.logger.Warn("skipping local agent CLI below minimum supported version",
			"platform", rej.Agent.Platform,
			"path", rej.Agent.Path,
			"version", rej.Agent.Version,
			"reason", rej.Reason,
		)
	}
	if len(probed) == 0 {
		// Preserve existing working bindings on reconnect/transient empty probe
		// rather than wiping d.runtimes.
		d.mu.RLock()
		existing := make([]ProbedAgent, 0, len(d.runtimes))
		for _, b := range d.runtimes {
			existing = append(existing, ProbedAgent{
				Platform: b.platform,
				Name:     b.name,
				Path:     b.path,
				Version:  b.version,
			})
		}
		d.mu.RUnlock()
		if len(existing) == 0 {
			if len(rejected) > 0 {
				return fmt.Errorf("no supported local agent CLIs detected (%d CLI(s) below minimum version, e.g. %s)", len(rejected), rejected[0].Reason)
			}
			return errors.New("no supported local agent CLIs detected (check PATH or --agents filter)")
		}
		d.logger.Warn("runtime probe returned no supported CLIs during re-registration; preserving existing runtime bindings", "count", len(existing))
		probed = existing
	}

	return d.registerProbedAgents(ctx, probed)
}

func (d *Daemon) registerProbedAgents(ctx context.Context, probed []ProbedAgent) error {
	skillsByPlatform := make(map[string][]protocol.SkillEntry, len(probed))
	scanOKByPlatform := make(map[string]bool, len(probed))
	entries := make([]protocol.RegisterAgentEntry, 0, len(probed))
	probedByPlatform := make(map[string]ProbedAgent, len(probed))

	for _, p := range probed {
		probedByPlatform[p.Platform] = p
		skills, err := d.scanSkillsFn(p.Platform)
		if err != nil {
			d.logger.Warn("failed scanning local skills", "platform", p.Platform, "error", err)
		} else {
			scanOKByPlatform[p.Platform] = true
		}
		skillsByPlatform[p.Platform] = skills
		entries = append(entries, protocol.RegisterAgentEntry{
			Platform:   p.Platform,
			Name:       p.Name,
			CLIPath:    p.Path,
			CLIVersion: p.Version,
			Workdir:    d.cfg.Workdir,
			Skills:     skills,
		})
	}

	var pendingTermIDs []string
	if d.terminalReports != nil {
		if reports, rErr := d.terminalReports.list(); rErr == nil && len(reports) > 0 {
			pendingTermIDs = make([]string, 0, len(reports))
			for _, rep := range reports {
				if tid := strings.TrimSpace(rep.TaskID); tid != "" {
					pendingTermIDs = append(pendingTermIDs, tid)
				}
			}
		}
	}

	hostname, _ := os.Hostname()
	daemonID := d.daemonID()
	resp, err := d.client.Register(ctx, protocol.RegisterRequest{
		DaemonID:               daemonID,
		BootID:                 d.bootID,
		Hostname:               hostname,
		Version:                d.cfg.DaemonVersion,
		Capabilities:           []string{"task_supplement", "task_token", "cancel_grace", "batch_claim", "prepare_lease", "session_pin"},
		PendingTerminalTaskIDs: pendingTermIDs,
		Agents:                 entries,
	})
	if err != nil {
		return fmt.Errorf("register daemon: %w", err)
	}

	prevHadSkillsByRuntimeID := make(map[string]bool)
	prevHadSkillsByPlatform := make(map[string]bool)

	d.mu.Lock()
	if resp.DaemonID != "" {
		d.cfg.DaemonID = resp.DaemonID
	}
	daemonID = d.cfg.DaemonID
	for id, b := range d.runtimes {
		if len(b.skills) > 0 {
			prevHadSkillsByRuntimeID[id] = true
			prevHadSkillsByPlatform[b.platform] = true
		}
	}
	if len(resp.Runtimes) > 0 {
		prevByRuntimeID := d.runtimes
		prevByPlatform := make(map[string]runtimeBinding, len(d.runtimes))
		for _, b := range d.runtimes {
			prevByPlatform[b.platform] = b
		}
		next := make(map[string]runtimeBinding, len(resp.Runtimes))
		for _, rt := range resp.Runtimes {
			p := probedByPlatform[rt.Platform]
			prev, ok := prevByRuntimeID[rt.RuntimeID]
			if !ok {
				prev = prevByPlatform[rt.Platform]
			}
			name := rt.Name
			if name == "" {
				name = p.Name
			}
			if name == "" {
				name = prev.name
			}
			path := p.Path
			if path == "" {
				path = prev.path
			}
			version := p.Version
			if version == "" {
				version = prev.version
			}
			skills := skillsByPlatform[rt.Platform]
			// Only retain prior cached skills when scanning failed; a successful
			// empty scan reflects deleted local skills and must clear prev.skills.
			if !scanOKByPlatform[rt.Platform] && len(prev.skills) > 0 {
				skills = prev.skills
			}
			next[rt.RuntimeID] = runtimeBinding{
				runtimeID: rt.RuntimeID,
				agentID:   rt.AgentID,
				platform:  rt.Platform,
				name:      name,
				path:      path,
				version:   version,
				skills:    skills,
			}
		}
		d.runtimes = next
	}
	d.mu.Unlock()

	d.logger.Info("daemon registered", "daemon_id", daemonID, "runtimes", len(resp.Runtimes))

	// Sync local 3-root skills for each registered agent. When scanning succeeds
	// with 0 skills after skills previously existed, explicitly sync an empty
	// slice so deleted skills are removed on the gateway.
	for _, rt := range resp.Runtimes {
		if rt.AgentID == "" {
			continue
		}
		if !scanOKByPlatform[rt.Platform] {
			continue
		}
		skills := skillsByPlatform[rt.Platform]
		if len(skills) == 0 {
			if !prevHadSkillsByRuntimeID[rt.RuntimeID] && !prevHadSkillsByPlatform[rt.Platform] {
				continue
			}
			skills = []protocol.SkillEntry{}
		}
		syncCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		if err := d.client.SyncAgentSkills(syncCtx, rt.AgentID, skills); err != nil {
			d.logger.Warn("failed syncing agent skills", "agent_id", rt.AgentID, "platform", rt.Platform, "error", err)
		} else {
			d.logger.Info("synced local skills", "agent_id", rt.AgentID, "platform", rt.Platform, "count", len(skills))
		}
		cancel()
	}

	return nil
}

var (
	claimErrBackoffInitial = 250 * time.Millisecond
	claimErrBackoffMax     = 5 * time.Second
)

func nextClaimErrorBackoff(current time.Duration) time.Duration {
	if current <= 0 {
		return claimErrBackoffInitial
	}
	next := current * 2
	if next > claimErrBackoffMax {
		return claimErrBackoffMax
	}
	return next
}

func (d *Daemon) daemonID() string {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.cfg.DaemonID
}

func (d *Daemon) runtimeIDs() []string {
	d.mu.RLock()
	defer d.mu.RUnlock()
	ids := make([]string, 0, len(d.runtimes))
	for id := range d.runtimes {
		ids = append(ids, id)
	}
	return ids
}

func (d *Daemon) pollLoop(ctx context.Context) {
	ticker := time.NewTicker(d.cfg.PollInterval)
	defer ticker.Stop()

	var errBackoff time.Duration
	runClaim := func() bool {
		if err := d.claimAndDispatch(ctx); err != nil {
			if ctx.Err() != nil {
				return false
			}
			errBackoff = nextClaimErrorBackoff(errBackoff)
			timer := time.NewTimer(errBackoff)
			select {
			case <-ctx.Done():
				timer.Stop()
				return false
			case <-timer.C:
			}
			return true
		}
		errBackoff = 0
		return true
	}

	if !runClaim() {
		return
	}

	for {
		select {
		case <-ctx.Done():
			return
		case <-d.pollWakeup:
			if !runClaim() {
				return
			}
		case <-ticker.C:
			if !runClaim() {
				return
			}
		}
	}
}

func (d *Daemon) acquireFreeSlots(max int) []*taskSlotLease {
	var leases []*taskSlotLease
	for len(leases) < max {
		select {
		case idx := <-d.slots:
			leases = append(leases, newTaskSlotLease(d.slots, idx, d.pollWakeup))
		default:
			return leases
		}
	}
	return leases
}

func (d *Daemon) claimAndDispatch(ctx context.Context) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	runtimeIDs := d.runtimeIDs()
	if len(runtimeIDs) == 0 {
		return nil
	}

	leases := d.acquireFreeSlots(d.cfg.MaxConcurrency)
	if len(leases) == 0 {
		return nil
	}

	tasks, err := d.claimTasksWSFirst(ctx, runtimeIDs, len(leases))
	if err != nil {
		for _, l := range leases {
			l.releaseUnused()
		}
		if ctx.Err() == nil {
			d.logger.Debug("task claim failed", "error", err)
		}
		return err
	}

	if len(tasks) == 0 {
		for _, l := range leases {
			l.releaseUnused()
		}
		return nil
	}

	used := 0
	for _, task := range tasks {
		if used >= len(leases) {
			break
		}
		t := task
		if !d.holdTask(t.TaskID) {
			d.logger.Debug("skipping duplicate delivery for already-held task", "task_id", t.TaskID)
			continue
		}
		lease := leases[used]
		used++
		// Register active task synchronously BEFORE dispatching the goroutine so
		// an immediate daemon:task_cancel or supplement hint arriving over WS is
		// never dropped while the goroutine is still starting.
		taskCtx, taskCancel := context.WithCancel(ctx)
		handle := d.registerActiveTask(t.TaskID, taskCancel)
		d.inFlightWG.Add(1)
		go func() {
			defer d.inFlightWG.Done()
			defer d.releaseHeldTask(t.TaskID)
			defer lease.release()
			d.executeTaskWithHandle(ctx, taskCtx, taskCancel, handle, t)
		}()
	}
	for i := used; i < len(leases); i++ {
		leases[i].releaseUnused()
	}
	return nil
}

func (d *Daemon) claimTasksWSFirst(ctx context.Context, runtimeIDs []string, maxTasks int) ([]protocol.DaemonTask, error) {
	if maxTasks <= 0 || len(runtimeIDs) == 0 {
		return nil, nil
	}

	bypassWSOnce := false
	if retryAfterNanos := d.wsClaimHTTPFallbackAfter.Load(); retryAfterNanos > 0 {
		retryAfter := time.Unix(0, retryAfterNanos)
		now := time.Now()
		if now.Before(retryAfter) {
			d.logger.Debug("ws claim outcome uncertain; waiting cooldown before HTTP fallback",
				"retry_after", retryAfter.Sub(now).Round(time.Millisecond))
			return nil, nil
		}
		if d.wsClaimHTTPFallbackAfter.CompareAndSwap(retryAfterNanos, 0) {
			bypassWSOnce = true
			d.logger.Debug("previous ws claim outcome uncertain; using one-shot HTTP fallback")
		}
	}

	req := protocol.ClaimTaskRequest{
		RuntimeID:  runtimeIDs[0],
		RuntimeIDs: runtimeIDs,
		MaxTasks:   maxTasks,
	}
	// Always report currently held task IDs (in-flight + on-disk terminal outbox) so server
	// Phase B stale-lease reclaim never duplicates an active or pending-outbox task.
	if held, ok := d.claimRecoveryHeldTaskIDs(); ok {
		if len(held) > 0 {
			req.HeldTaskIDs = held
		}
		if d.claimRecoveryPending.Load() {
			req.HeldTaskIDs = held
			req.RecoverUndelivered = true
		}
	}

	if !bypassWSOnce && d.wsRPC.connected() {
		var resp protocol.ClaimTaskResponse
		status, err := d.wsRPC.Call(ctx, "tasks.claim", 8*time.Second, req, &resp)
		if err == nil {
			var claimed []protocol.DaemonTask
			if len(resp.Tasks) > 0 {
				claimed = resp.Tasks
			} else if resp.Task != nil {
				claimed = []protocol.DaemonTask{*resp.Task}
			}
			// Only clear recovery flag when batch was not saturated (so remaining undelivered
			// tasks are recovered on the next immediate claim without waiting 45s).
			if req.RecoverUndelivered && len(claimed) < maxTasks {
				d.finishClaimRecovery()
			}
			return claimed, nil
		}
		// Never HTTP-fallback immediately after a sent frame lost its connection,
		// to avoid double-claiming. Schedule a bounded cooldown followed by a
		// one-shot HTTP fallback carrying held_task_ids + recoverUndelivered.
		if errors.Is(err, errWSRPCUncertain) {
			if ctx.Err() == nil {
				d.markClaimRecoveryPending()
				delay := wsClaimUncertainFallbackDelay
				if delay < 0 {
					delay = 0
				}
				d.wsClaimHTTPFallbackAfter.Store(time.Now().Add(delay).UnixNano())
				if delay > 0 {
					time.AfterFunc(delay, func() {
						signalPollerWakeup(d.pollWakeup)
					})
				} else {
					signalPollerWakeup(d.pollWakeup)
				}
				d.logger.Debug("ws tasks.claim outcome uncertain; delaying one-shot HTTP fallback", "retry_after", delay)
			}
			return nil, err
		}
		if status >= 400 && status < 500 && status != 404 {
			return nil, err
		}
		d.logger.Debug("ws tasks.claim unavailable; falling back to HTTP", "runtimes", len(runtimeIDs), "status", status, "error", err)
	}

	claimCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tasks, err := d.client.ClaimTasksBatch(claimCtx, req)
	if err != nil {
		var apiErr *APIError
		isClient4xx := errors.As(err, &apiErr) && apiErr.Status >= 400 && apiErr.Status < 500 && apiErr.Status != 408 && apiErr.Status != 429
		if ctx.Err() == nil && !isClient4xx {
			d.markClaimRecoveryPending()
		}
		return nil, err
	}
	if req.RecoverUndelivered && len(tasks) < maxTasks {
		d.finishClaimRecovery()
	}
	return tasks, nil
}

func (d *Daemon) registerActiveTask(taskID string, cancel context.CancelFunc) *activeTaskHandle {
	h := &activeTaskHandle{
		cancel:           cancel,
		supplementNotify: make(chan struct{}, 1),
	}
	d.mu.Lock()
	if d.activeTasks == nil {
		d.activeTasks = make(map[string]*activeTaskHandle)
	}
	d.activeTasks[taskID] = h
	d.mu.Unlock()
	return h
}

func (d *Daemon) unregisterActiveTask(taskID string) {
	d.mu.Lock()
	delete(d.activeTasks, taskID)
	d.mu.Unlock()
}

func (d *Daemon) cancelTask(taskID string) {
	d.mu.RLock()
	h, ok := d.activeTasks[taskID]
	d.mu.RUnlock()
	if !ok {
		d.logger.Debug("received task_cancel for non-active task", "task_id", taskID)
		return
	}
	d.logger.Info("cancelling active task", "task_id", taskID)
	h.userCancelled.Store(true)
	h.cancel()
}

func (d *Daemon) activeTaskIDs() []string {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if len(d.activeTasks) == 0 {
		return nil
	}
	ids := make([]string, 0, len(d.activeTasks))
	for id := range d.activeTasks {
		ids = append(ids, id)
	}
	return ids
}

// reconcileActiveTaskCancellations polls GET /api/v1/daemon/tasks/{id}/status
// for every currently active task after a WebSocket reconnect so cancellations
// issued while the socket was down are honored promptly. Older gateways that
// return 404 route-not-found are ignored cleanly.
func (d *Daemon) reconcileActiveTaskCancellations(ctx context.Context) {
	if d == nil || d.client == nil {
		return
	}
	taskIDs := d.activeTaskIDs()
	if len(taskIDs) == 0 {
		return
	}
	for _, taskID := range taskIDs {
		if ctx.Err() != nil {
			return
		}
		reqCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		status, err := d.client.GetTaskStatus(reqCtx, taskID)
		cancel()
		if err != nil {
			if isExplicitTaskNotFoundAPIError(err) {
				d.logger.Info("reconcile: active task missing on gateway; cancelling locally", "task_id", taskID)
				d.cancelTask(taskID)
			} else if ctx.Err() == nil {
				d.logger.Debug("reconcile: task status check failed", "task_id", taskID, "error", err)
			}
			continue
		}
		if status == nil {
			// Endpoint not supported on this gateway version; stop probing remaining tasks.
			return
		}
		switch strings.ToLower(strings.TrimSpace(status.Status)) {
		case "cancelling", "canceling", "cancelled", "canceled", "aborted":
			d.logger.Info("reconcile: active task was cancelled during disconnect; cancelling locally", "task_id", taskID, "status", status.Status)
			d.cancelTask(taskID)
		default:
			if status.Cancelled || status.Terminal {
				d.logger.Info("reconcile: active task is no longer active on gateway; cancelling locally", "task_id", taskID, "status", status.Status, "terminal", status.Terminal)
				d.cancelTask(taskID)
			}
		}
	}
}

func (d *Daemon) notifyTaskSupplement(taskID string) {
	d.mu.RLock()
	h, ok := d.activeTasks[taskID]
	d.mu.RUnlock()
	if !ok {
		d.logger.Debug("received task_supplement_available for non-active task", "task_id", taskID)
		return
	}
	d.logger.Debug("marking mid-flight supplement pending for active task", "task_id", taskID)
	h.hasPendingSupplement.Store(true)
	if h.supplementNotify != nil {
		select {
		case h.supplementNotify <- struct{}{}:
		default:
		}
	}
}

func (d *Daemon) trackActiveWorkDir(dir string) func() {
	clean := strings.TrimSpace(dir)
	if clean == "" {
		return func() {}
	}
	clean = filepath.Clean(clean)
	d.mu.Lock()
	if d.activeWorkDirs == nil {
		d.activeWorkDirs = make(map[string]int)
	}
	d.activeWorkDirs[clean]++
	d.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			d.mu.Lock()
			if n := d.activeWorkDirs[clean]; n <= 1 {
				delete(d.activeWorkDirs, clean)
			} else {
				d.activeWorkDirs[clean] = n - 1
			}
			d.mu.Unlock()
		})
	}
}

func (d *Daemon) snapshotActiveWorkDirs() map[string]struct{} {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if len(d.activeWorkDirs) == 0 {
		return nil
	}
	out := make(map[string]struct{}, len(d.activeWorkDirs))
	for dir, count := range d.activeWorkDirs {
		if count > 0 {
			out[dir] = struct{}{}
		}
	}
	return out
}

func (d *Daemon) snapshotActiveGCProtectedDirs() map[string]struct{} {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := make(map[string]struct{}, len(d.activeWorkDirs)+len(d.codexHomes)+len(d.inUseCodexScopes))
	for dir, count := range d.activeWorkDirs {
		if count > 0 {
			out[dir] = struct{}{}
		}
	}
	sessionsRoot := managedCodexSessionsRoot()
	if sessionsRoot != "" {
		addScopeStore := func(scopeKey string) {
			restricted := strings.HasPrefix(scopeKey, "restricted:")
			if store := codexSessionsStoreDirForScope(sessionsRoot, scopeKey, restricted); store != "" {
				out[store] = struct{}{}
			}
		}
		for scopeKey := range d.codexHomes {
			addScopeStore(scopeKey)
		}
		for scopeKey, count := range d.inUseCodexScopes {
			if count > 0 {
				addScopeStore(scopeKey)
			}
		}
	}
	return out
}

func (d *Daemon) snapshotActiveCodexHomes() map[string]struct{} {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := make(map[string]struct{}, len(d.codexHomes)+len(d.activeCodexHomes))
	for _, dir := range d.codexHomes {
		if trimmed := strings.TrimSpace(dir); trimmed != "" {
			out[trimmed] = struct{}{}
		}
	}
	for dir := range d.activeCodexHomes {
		if trimmed := strings.TrimSpace(dir); trimmed != "" {
			out[trimmed] = struct{}{}
		}
	}
	return out
}

func (d *Daemon) trackActiveCodexHome(dir string) func() {
	clean := strings.TrimSpace(dir)
	if clean == "" {
		return func() {}
	}
	d.mu.Lock()
	if d.activeCodexHomes == nil {
		d.activeCodexHomes = make(map[string]struct{})
	}
	d.activeCodexHomes[clean] = struct{}{}
	d.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			d.mu.Lock()
			delete(d.activeCodexHomes, clean)
			d.mu.Unlock()
		})
	}
}

func sessionMapKey(runtimeID, sessionKey string) string {
	if strings.TrimSpace(sessionKey) == "" {
		return ""
	}
	return runtimeID + ":" + sessionKey
}

func (d *Daemon) getSavedSessionID(runtimeID, sessionKey string) string {
	k := sessionMapKey(runtimeID, sessionKey)
	if k == "" || d.sessions == nil {
		return ""
	}
	return d.sessions.Get(k)
}

func (d *Daemon) saveSessionID(runtimeID, sessionKey, sessionID string) {
	k := sessionMapKey(runtimeID, sessionKey)
	if k == "" || strings.TrimSpace(sessionID) == "" || d.sessions == nil {
		return
	}
	if err := d.sessions.Set(k, sessionID); err != nil {
		d.logger.Warn("failed persisting session ID", "session_key", k, "error", err)
	}
}

func (d *Daemon) deleteSessionID(runtimeID, sessionKey string) {
	k := sessionMapKey(runtimeID, sessionKey)
	if k == "" || d.sessions == nil {
		return
	}
	if err := d.sessions.Delete(k); err != nil {
		d.logger.Warn("failed persisting session deletion", "session_key", k, "error", err)
	}
}

func (d *Daemon) startTaskPrepareLeaseExtender(parentCtx context.Context, taskClient *Client, taskID string) func() {
	interval := d.prepareLeaseInterval
	if interval <= 0 {
		interval = 15 * time.Second
	}
	leaseCtx, cancel := context.WithCancel(parentCtx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-leaseCtx.Done():
				return
			case <-ticker.C:
				reqCtx, reqCancel := context.WithTimeout(leaseCtx, 10*time.Second)
				err := taskClient.ExtendTaskPrepareLease(reqCtx, taskID)
				reqCancel()
				if isAPIStatusError(err, 401) && taskClient != d.client && d.client != nil {
					fbCtx, fbCancel := context.WithTimeout(leaseCtx, 10*time.Second)
					err = d.client.ExtendTaskPrepareLease(fbCtx, taskID)
					fbCancel()
				}
				if err != nil && leaseCtx.Err() == nil {
					d.logger.Debug("prepare lease extend failed", "task_id", taskID, "error", err)
				}
			}
		}
	}()
	var stopOnce sync.Once
	return func() {
		stopOnce.Do(func() {
			cancel()
			<-done
		})
	}
}

func (d *Daemon) executeTask(parentCtx context.Context, task protocol.DaemonTask) {
	taskCtx, taskCancel := context.WithCancel(parentCtx)
	handle := d.registerActiveTask(task.TaskID, taskCancel)
	d.executeTaskWithHandle(parentCtx, taskCtx, taskCancel, handle, task)
}

func (d *Daemon) executeTaskWithHandle(parentCtx, taskCtx context.Context, taskCancel context.CancelFunc, handle *activeTaskHandle, task protocol.DaemonTask) {
	startedAt := time.Now()
	taskLog := d.logger.With("task_id", task.TaskID, "runtime_id", task.RuntimeID, "platform", task.Platform)

	defer func() {
		taskCancel()
		d.unregisterActiveTask(task.TaskID)
	}()

	taskClient := d.client.WithToken(task.TaskToken)
	priorSessionID := d.getSavedSessionID(task.RuntimeID, task.SessionKey)
	stopPrepareLease := d.startTaskPrepareLeaseExtender(taskCtx, taskClient, task.TaskID)
	defer stopPrepareLease()

	d.mu.RLock()
	binding, hasBinding := d.runtimes[task.RuntimeID]
	d.mu.RUnlock()

	platform := task.Platform
	if platform == "" && hasBinding {
		platform = binding.platform
	}

	restricted := !task.IsOwnerTurn
	taskCwd := d.cfg.Workdir
	env := make(map[string]string)
	var mcpConfig json.RawMessage
	var customArgs []string
	var authorizedCustomEnvKeys []string
	var taskWarmPool *agent.WarmSessionPool

	sidebarBrowserEnabled := false
	askOptionsEnabled := false
	scheduleToolsEnabled := false
	cuaDriverEnabled := false
	cuaDriverMode := CuaDriverPromptModeNone

	if restricted {
		sandboxDir, sandboxErr := EnsureNonOwnerSandboxDir(d.cfg.Workdir, task.GroupID)
		if sandboxErr != nil {
			d.reportFailWithClient(taskClient, task.TaskID, fmt.Sprintf("prepare non-owner sandbox: %v", sandboxErr), string(taskfailure.ReasonAgentProcessFailure), false, "", time.Since(startedAt))
			return
		}
		taskCwd = sandboxDir

		privateTmpDir, tmpErr := os.MkdirTemp("", "chatbot-sandbox-tmp-*")
		if tmpErr != nil {
			d.reportFailWithClient(taskClient, task.TaskID, fmt.Sprintf("create private temp dir: %v", tmpErr), string(taskfailure.ReasonAgentProcessFailure), false, "", time.Since(startedAt))
			return
		}
		if chmodErr := os.Chmod(privateTmpDir, 0o700); chmodErr != nil {
			_ = os.RemoveAll(privateTmpDir)
			d.reportFailWithClient(taskClient, task.TaskID, fmt.Sprintf("harden private temp dir: %v", chmodErr), string(taskfailure.ReasonAgentProcessFailure), false, "", time.Since(startedAt))
			return
		}
		untrackPrivateTmp := d.trackActiveWorkDir(privateTmpDir)
		defer func() {
			untrackPrivateTmp()
			_ = os.RemoveAll(privateTmpDir)
		}()

		env["TMPDIR"] = privateTmpDir
		env["CLAUDE_CODE_TMPDIR"] = privateTmpDir
		// On Windows, keep system TMP/TEMP untouched so Git Bash /tmp stays intact.
		if runtime.GOOS != "windows" {
			env["TMP"] = privateTmpDir
			env["TEMP"] = privateTmpDir
		}
		// Force strict empty MCP config so non-owner turns cannot inherit host
		// ~/.claude.json or ~/.codex/config.toml MCP servers.
		mcpConfig = json.RawMessage("{}")
	} else {
		if rawWorkdir := strings.TrimSpace(task.Workdir); rawWorkdir != "" {
			validatedDir, failReason, failMsg := resolveOwnerTaskWorkdir(rawWorkdir)
			if failMsg != "" {
				taskLog.Warn("rejecting task workdir", "raw_workdir", rawWorkdir, "reason", failReason, "error", failMsg)
				d.reportFailWithClient(taskClient, task.TaskID, failMsg, failReason, false, "", time.Since(startedAt))
				return
			}
			taskCwd = validatedDir
		}

		taskWarmPool = d.warmPool
		customArgs = append([]string(nil), task.AgentConfig.CustomArgs...)

		// Security boundary: apply CustomEnv only on owner turns and drop
		// sensitive runtime/process environment keys.
		if len(task.AgentConfig.CustomEnv) > 0 {
			for k, v := range task.AgentConfig.CustomEnv {
				if isBlockedEnvKey(k) {
					taskLog.Warn("ignoring blocked CustomEnv key", "key", k)
					continue
				}
				env[k] = v
				authorizedCustomEnvKeys = append(authorizedCustomEnvKeys, k)
			}
		}

		if rawMCP := strings.TrimSpace(task.AgentConfig.MCPConfigJSON); rawMCP != "" {
			mcpConfig = json.RawMessage(rawMCP)
		}

		supportsManagedMcp := providerSupportsManagedMcp(platform, binding.version, customArgs, false)

		// Security boundary: only owner turns on providers supporting managed
		// MCP receive local daemon MCP tools (interactive option cards, group
		// scheduled jobs, and the owner's persistent sidebar browser session).
		if supportsManagedMcp && d.sidebarMcp != nil {
			scopeID := strings.TrimSpace(task.GroupID)
			if scopeID == "" {
				scopeID = "global"
			}
			agentID := strings.TrimSpace(task.AgentID)
			if agentID == "" {
				agentID = strings.TrimSpace(binding.agentID)
			}
			if agentID == "" {
				agentID = strings.TrimSpace(task.RuntimeID)
			}
			agentName := strings.TrimSpace(binding.name)
			if agentName == "" {
				agentName = strings.TrimSpace(platform)
			}

			allowBrowser := d.sidebarBrowser != nil
			endpointURL, scopeToken := d.sidebarMcp.IssueScope(SidebarMcpScope{
				ScopeID:      scopeID,
				AgentID:      agentID,
				AgentName:    agentName,
				AllowBrowser: allowBrowser,
			})
			if endpointURL != "" && scopeToken != "" {
				merged, mergeErr := MergeSidebarBrowserMcpConfig(mcpConfig, endpointURL, scopeToken)
				if mergeErr != nil {
					taskLog.Warn("existing mcp_config was invalid JSON; falling back to local ChatBot MCP config", "error", mergeErr)
				}
				if len(merged) > 0 {
					mcpConfig = merged
					askOptionsEnabled = true
					sidebarBrowserEnabled = allowBrowser
					scheduleToolsEnabled = d.client != nil && strings.TrimSpace(task.GroupID) != ""
				}
			}
		}

		// Security boundary: only owner turns receive bundled Cua Driver native
		// desktop control (stdio MCP when supported + CLI PATH/wrapper/socket).
		if activeCuaDriver := d.resolveCuaDriverConfig(); activeCuaDriver != nil {
			if wrapperDir := applyCuaDriverCLIEnv(env, activeCuaDriver); wrapperDir != "" {
				d.trackCuaWrapperDir(wrapperDir)
			}
			if supportsManagedMcp {
				merged, mergeErr := MergeCuaDriverMcpConfig(mcpConfig, activeCuaDriver)
				if mergeErr != nil {
					taskLog.Warn("failed merging cua-driver into existing mcp_config", "error", mergeErr)
				}
				if len(merged) > 0 {
					mcpConfig = merged
					cuaDriverEnabled = true
					cuaDriverMode = CuaDriverPromptModeMCP
				} else {
					cuaDriverMode = CuaDriverPromptModeCLI
				}
			} else {
				cuaDriverMode = CuaDriverPromptModeCLI
			}
		}

		// Security boundary: only owner turns inherit host-configured local MCP
		// servers (Claude ~/.claude.json + <taskCwd>/.mcp.json + local project
		// mcpServers + enabled plugins, Codex config.toml, Cursor, OpenClaw,
		// CodeArts) beneath managed ChatBot/Agent MCP servers.
		// Runs before Codex home provisioning mutates env["CODEX_HOME"].
		if len(bytes.TrimSpace(mcpConfig)) > 0 {
			if merged, mergeErr := mergeRuntimeAndAgentMcpConfigForWorkdir(strings.ToLower(strings.TrimSpace(platform)), binding.version, taskCwd, mcpConfig, env); mergeErr != nil {
				taskLog.Warn("mcp_config: runtime merge failed; using managed configuration only", "provider", platform, "error", mergeErr)
			} else {
				mcpConfig = merged
			}
		}
	}

	untrackTaskCwd := d.trackActiveWorkDir(taskCwd)
	defer untrackTaskCwd()

	taskLog = taskLog.With("task_cwd", taskCwd)
	taskLog.Info("resolved task execution directory", "restricted", restricted)

	if strings.EqualFold(platform, "cursor") {
		cursorAgentID := strings.TrimSpace(task.AgentID)
		if cursorAgentID == "" {
			cursorAgentID = strings.TrimSpace(binding.agentID)
		}
		if cursorAgentID == "" {
			cursorAgentID = strings.TrimSpace(task.RuntimeID)
		}
		cursorCleanup, cursorErr := prepareCursorTaskMcpForAgent(taskCwd, cursorAgentID, mcpConfig, restricted, env, taskLog)
		if cursorErr != nil {
			d.reportFailWithClient(taskClient, task.TaskID, fmt.Sprintf("prepare cursor MCP config: %v", cursorErr), string(taskfailure.ReasonEnvironmentPrepareFailed), false, "", time.Since(startedAt))
			return
		}
		untrackCursorDir := d.trackActiveWorkDir(env["CURSOR_DATA_DIR"])
		defer func() {
			untrackCursorDir()
			cursorCleanup()
		}()
	}

	if strings.EqualFold(platform, "omp") {
		ompCleanup, ompErr := prepareOmpTaskMcp(taskCwd, mcpConfig, restricted, env)
		if ompErr != nil {
			d.reportFailWithClient(taskClient, task.TaskID, fmt.Sprintf("prepare omp MCP config: %v", ompErr), string(taskfailure.ReasonEnvironmentPrepareFailed), false, "", time.Since(startedAt))
			return
		}
		defer ompCleanup()
	}

	if strings.EqualFold(platform, "codex") && strings.TrimSpace(env["CODEX_HOME"]) == "" {
		scopeMode := "owner"
		if restricted {
			scopeMode = "restricted"
		}
		codexScopeKey := scopeMode + ":" + strings.TrimSpace(task.GroupID) + ":" + strings.TrimSpace(task.AgentID) + ":" + strings.TrimSpace(task.RuntimeID)
		storeDir := codexSessionsStoreDirForScope(managedCodexSessionsRoot(), codexScopeKey, restricted)
		sessionLock, lockErr := acquireCodexSessionWriterLock(taskCtx, storeDir, func() {
			taskLog.Info("waiting for sibling Codex task on same session store", "scope", codexScopeKey)
		})
		if lockErr != nil {
			userCancelled := handle.userCancelled.Load()
			isDaemonShutdown := parentCtx.Err() != nil && !userCancelled
			reason := string(taskfailure.ReasonEnvironmentPrepareFailed)
			errMsg := fmt.Sprintf("acquire Codex session store lock: %v", lockErr)
			if isDaemonShutdown {
				reason = string(taskfailure.ReasonRuntimeRecovery)
				errMsg = "daemon shutting down; task interrupted"
			} else if userCancelled {
				reason = ""
				errMsg = "task cancelled"
			}
			d.reportFailWithClient(taskClient, task.TaskID, errMsg, reason, userCancelled, "", time.Since(startedAt))
			return
		}
		defer sessionLock.Release()

		managedHome, ephemeralCodexHome, codexCleanup, homeErr := d.prepareTaskCodexHome(codexScopeKey, priorSessionID, binding.version, restricted, customArgs, env, authorizedCustomEnvKeys, taskLog)
		if homeErr != nil {
			d.reportFailWithClient(taskClient, task.TaskID, fmt.Sprintf("prepare isolated CODEX_HOME: %v", homeErr), string(taskfailure.ReasonEnvironmentPrepareFailed), false, "", time.Since(startedAt))
			return
		}
		if ephemeralCodexHome {
			// Never park a live codex app-server in the warm pool against an
			// ephemeral CODEX_HOME that codexCleanup() will delete when this
			// turn exits.
			taskWarmPool = nil
		}
		env["CODEX_HOME"] = managedHome
		if codexCleanup != nil {
			defer codexCleanup()
		}
	}

	agentCfg := agent.Config{
		ExecutablePath: binding.path,
		CLIVersion:     binding.version,
		CodexVersion:   binding.version,
		Env:            env,
		Logger:         taskLog,
		TaskID:         task.TaskID,
		RuntimeID:      task.RuntimeID,
		DaemonVersion:  d.cfg.DaemonVersion,
		BuiltinRuntime: hasBinding,
		WarmPool:       taskWarmPool,
	}

	backend, err := d.backendFactory(platform, agentCfg)
	if err != nil {
		d.reportFailWithClient(taskClient, task.TaskID, fmt.Sprintf("resolve backend %q: %v", platform, err), string(taskfailure.ReasonAgentProcessFailure), false, "", time.Since(startedAt))
		return
	}

	opts := agent.ExecOptions{
		Cwd:                        taskCwd,
		Model:                      normalizeTaskModel(platform, task.AgentConfig.Model),
		ThinkingLevel:              strings.TrimSpace(task.AgentConfig.ThinkingLevel),
		CustomArgs:                 customArgs,
		RestrictedMode:             restricted,
		EnableTaskSupplement:       !restricted && providerSupportsLiveTaskSupplement(platform),
		McpConfig:                  mcpConfig,
		ResumeSessionID:            priorSessionID,
		ResumeExpected:             priorSessionID != "",
		SemanticInactivityTimeout:  d.resolveCodexSemanticInactivityTimeout(),
		FirstTurnNoProgressTimeout: parseCodexFirstTurnTimeout(),
	}

	evictSession := func(sid string) {
		sid = strings.TrimSpace(sid)
		if sid == "" {
			return
		}
		if d.warmPool != nil {
			d.warmPool.Evict(platform, sid)
		}
		if taskWarmPool != nil && taskWarmPool != d.warmPool {
			taskWarmPool.Evict(platform, sid)
		}
	}

	// Gate OpenCode session resumes on a sane transcript clock so future
	// timestamps never strand new prompts behind stale anchors.
	if strings.EqualFold(platform, "opencode") && priorSessionID != "" {
		checkClock := d.checkOpenCodeClockFn
		if checkClock == nil {
			checkClock = agent.CheckOpenCodeResumeClock
		}
		clockErr := checkClock(taskCtx, agentCfg, opts)
		if errors.Is(clockErr, agent.ErrOpenCodeClockSkew) {
			taskLog.Warn("OpenCode session has future timestamps; retiring session and starting fresh",
				"retired_session_id", priorSessionID)
			d.deleteSessionID(task.RuntimeID, task.SessionKey)
			evictSession(priorSessionID)
			priorSessionID = ""
			opts.ResumeSessionID = ""
			opts.ResumeExpected = false
		} else if clockErr != nil {
			taskLog.Warn("OpenCode resume clock check unavailable; continuing existing resume behavior", "error", clockErr)
		}
	}

	var (
		attDir           string
		localAttachments []LocalAttachment
	)
	if len(task.Attachments) > 0 {
		if dir, mkErr := os.MkdirTemp("", "chatbot-task-attachments-*"); mkErr != nil {
			taskLog.Warn("failed creating attachment temp dir", "error", mkErr)
		} else {
			attDir = dir
			untrackAttDir := d.trackActiveWorkDir(attDir)
			defer func() {
				untrackAttDir()
				_ = os.RemoveAll(attDir)
			}()
			localAttachments = d.stageTaskAttachments(taskCtx, attDir, task.Attachments, taskLog)
		}
	}

	var (
		kbDir                string
		stagedKnowledgeFiles []StagedKnowledgeFile
	)
	if len(task.KnowledgeFiles) > 0 {
		var (
			dir   string
			mkErr error
		)
		if restricted {
			// Security boundary: stage non-owner knowledge files inside the
			// group sandbox rather than arbitrary host /tmp.
			dir, mkErr = os.MkdirTemp(taskCwd, ".chatbot-kb-*")
		} else {
			dir, mkErr = os.MkdirTemp("", "chatbot-task-kb-*")
		}
		if mkErr != nil {
			taskLog.Warn("failed creating knowledge base temp dir", "error", mkErr)
		} else if chmodErr := os.Chmod(dir, 0o700); chmodErr != nil {
			taskLog.Warn("failed hardening knowledge base temp dir", "error", chmodErr)
			_ = os.RemoveAll(dir)
		} else {
			kbDir = dir
			untrackKBDir := d.trackActiveWorkDir(kbDir)
			defer func() {
				untrackKBDir()
				_ = os.RemoveAll(kbDir)
			}()
		}
		stagedKnowledgeFiles = d.stageKnowledgeFiles(taskCtx, kbDir, task.KnowledgeFiles, taskLog)
	}

	prompt := BuildChatPromptWithOptions(task, BuildChatPromptOptions{
		Platform:              platform,
		LocalAttachments:      localAttachments,
		StagedKnowledgeFiles:  stagedKnowledgeFiles,
		SidebarBrowserEnabled: sidebarBrowserEnabled,
		AskOptionsEnabled:     askOptionsEnabled,
		ScheduleToolsEnabled:  scheduleToolsEnabled,
		CuaDriverEnabled:      cuaDriverEnabled,
		CuaDriverMode:         cuaDriverMode,
	})

	startCtx, startCancel := context.WithTimeout(taskCtx, 10*time.Second)
	startErr := taskClient.StartTask(startCtx, task.TaskID, protocol.TaskStartRequest{
		SessionID: priorSessionID,
	})
	startCancel()
	if startErr != nil && isAPIStatusError(startErr, 401) && taskClient != d.client && d.client != nil {
		retryCtx, retryCancel := context.WithTimeout(taskCtx, 10*time.Second)
		startErr = d.client.StartTask(retryCtx, task.TaskID, protocol.TaskStartRequest{
			SessionID: priorSessionID,
		})
		retryCancel()
	}
	if startErr != nil {
		if isAPIStatusError(startErr, 404) {
			stopPrepareLease()
			taskLog.Info("task already cancelled or expired before start; skipping execution")
			return
		}
		// Keep prepare lease alive (stopped via defer on executeTask exit) while DB may still be dispatched.
		taskLog.Warn("failed reporting task start", "error", startErr)
	} else {
		stopPrepareLease()
	}

	var (
		pinnedSessionMu sync.Mutex
		pinnedSessionID string
	)
	pinSessionEarly := func(sid string) {
		sid = strings.TrimSpace(sid)
		if sid == "" {
			return
		}
		// Never pin an unresumable ghost Codex session whose rollout file does
		// not exist yet on disk.
		if strings.EqualFold(platform, "codex") {
			if codexHome := strings.TrimSpace(env["CODEX_HOME"]); codexHome != "" && !codexRolloutExists(codexHome, sid) {
				taskLog.Debug("deferring early Codex session pin until rollout file exists", "session_id", sid)
				return
			}
		}
		pinnedSessionMu.Lock()
		if pinnedSessionID == sid {
			pinnedSessionMu.Unlock()
			return
		}
		pinnedSessionID = sid
		pinnedSessionMu.Unlock()

		d.saveSessionID(task.RuntimeID, task.SessionKey, sid)
		go func(sessionToPin string) {
			pinCtx, pinCancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer pinCancel()
			if err := taskClient.PinTaskSession(pinCtx, task.TaskID, sessionToPin); err != nil {
				if isAPIStatusError(err, 401) && taskClient != d.client && d.client != nil {
					fbCtx, fbCancel := context.WithTimeout(context.Background(), 5*time.Second)
					_ = d.client.PinTaskSession(fbCtx, task.TaskID, sessionToPin)
					fbCancel()
				} else {
					taskLog.Debug("early PinTaskSession failed", "session_id", sessionToPin, "error", err)
				}
			}
		}(sid)
	}

	var (
		reasoningBuf    strings.Builder
		fallbackTextBuf strings.Builder
		textMu          sync.Mutex
		msgSeq          atomic.Int64
	)

	claimSupplements := func(reqParent context.Context) ([]protocol.TaskSupplement, error) {
		supCtx, supCancel := context.WithTimeout(reqParent, 5*time.Second)
		supplements, supErr := taskClient.ClaimTaskSupplements(supCtx, task.TaskID)
		supCancel()
		if isAPIStatusError(supErr, 401) && taskClient != d.client && d.client != nil {
			fbCtx, fbCancel := context.WithTimeout(reqParent, 5*time.Second)
			supplements, supErr = d.client.ClaimTaskSupplements(fbCtx, task.TaskID)
			fbCancel()
		}
		return supplements, supErr
	}

	var (
		deferredSupMu sync.Mutex
		deferredSups  []protocol.TaskSupplement
	)
	enqueueDeferredSupplements := func(sups []protocol.TaskSupplement) {
		if len(sups) == 0 {
			return
		}
		deferredSupMu.Lock()
		deferredSups = append(deferredSups, sups...)
		deferredSupMu.Unlock()
	}
	takeDeferredSupplements := func() []protocol.TaskSupplement {
		deferredSupMu.Lock()
		defer deferredSupMu.Unlock()
		if len(deferredSups) == 0 {
			return nil
		}
		out := deferredSups
		deferredSups = nil
		return out
	}

	runTurn := func(turnPrompt string, turnOpts agent.ExecOptions) (agent.Result, *taskOutputObserver, bool, int32, error) {
		obs := &taskOutputObserver{}
		obs.begin()

		// Separate agentCtx from taskCtx so watchdog cancellation of the agent
		// subprocess never aborts post-turn HTTP calls running on taskCtx.
		agentCtx, agentCancel := context.WithCancel(taskCtx)
		defer agentCancel()

		sess, execErr := backend.Execute(withTaskOutputObserver(agentCtx, obs), turnPrompt, turnOpts)
		if execErr != nil {
			return agent.Result{}, obs, false, 0, execErr
		}

		var lastActivityAt atomic.Int64
		lastActivityAt.Store(int64(awakeclock.Now()))
		var inFlightTools atomic.Int32
		var totalTools atomic.Int32
		var wdFired atomic.Bool
		var wdThreshold atomic.Int64

		idleWindow := d.cfg.IdleWatchdog
		if idleWindow > 0 && turnOpts.IdleWatchdogTimeout > 0 && turnOpts.IdleWatchdogTimeout < idleWindow {
			idleWindow = turnOpts.IdleWatchdogTimeout
		}
		wdThreshold.Store(int64(idleWindow))

		watchdogToolCount := inFlightTools.Load
		if sess.ToolActivity != nil {
			watchdogToolCount = func() int32 {
				count, at := sess.ToolActivity()
				advanceActivity(&lastActivityAt, at)
				return count
			}
		}

		handsOverTerminal := sess.TerminalObserved != nil
		terminalObserved := sess.TerminalObserved
		if terminalObserved == nil {
			terminalObserved = func() bool { return false }
		}

		wdCtx, wdCancel := context.WithCancel(agentCtx)
		defer wdCancel()
		if idleWindow > 0 {
			go d.runIdleWatchdog(
				wdCtx,
				idleWindow,
				d.cfg.ToolWatchdog,
				&lastActivityAt,
				sess.SleepActivity,
				watchdogToolCount,
				&wdFired,
				&wdThreshold,
				agentCancel,
				sess.Messages,
				sess.InterruptBackgroundTools,
				terminalObserved,
				taskLog,
			)
		}

		liveSupCtx, liveSupCancel := context.WithCancel(agentCtx)
		liveSupDone := make(chan struct{})
		if !restricted && sess.Supplement != nil && sess.SupplementReady != nil {
			go func() {
				defer close(liveSupDone)
				d.runLiveTaskSupplementLoop(
					liveSupCtx,
					sess,
					handle,
					&lastActivityAt,
					claimSupplements,
					enqueueDeferredSupplements,
					taskLog,
				)
			}()
		} else {
			close(liveSupDone)
		}
		stopLiveSupplements := func() {
			liveSupCancel()
			select {
			case <-liveSupDone:
			case <-time.After(2 * time.Second):
			}
		}
		defer liveSupCancel()

		drainCtx, drainCancel := context.WithCancel(context.Background())
		defer drainCancel()
		drainDone := make(chan struct{})
		go func() {
			defer close(drainDone)
			d.drainTaskMessages(
				drainCtx,
				taskClient,
				task.TaskID,
				sess.Messages,
				&msgSeq,
				obs,
				&lastActivityAt,
				&inFlightTools,
				&totalTools,
				&textMu,
				&reasoningBuf,
				&fallbackTextBuf,
				pinSessionEarly,
				taskLog,
			)
		}()

		waitForDrain := func() {
			grace := drainMessagesGraceTimeout
			if grace <= 0 {
				grace = 10 * time.Second
			}
			select {
			case <-drainDone:
			case <-time.After(grace):
				drainCancel()
				select {
				case <-drainDone:
				case <-time.After(12 * time.Second):
					taskLog.Warn("message drain did not stop after cancel; completing anyway")
				}
			}
		}

		cleanupUnconfirmedResult := func() agent.Result {
			return agent.Result{
				Status:     "cleanup_unconfirmed",
				Error:      "Runtime did not confirm process cleanup; background processes may still be running.",
				DurationMs: time.Since(startedAt).Milliseconds(),
			}
		}

		awaitResultAfterCancel := func() (agent.Result, bool, bool) {
			budget := 10 * time.Second
			if handsOverTerminal || sess.CleanupRequired {
				budget = terminalResultHandoffBudget
			}
			timer := time.NewTimer(budget)
			defer timer.Stop()
			select {
			case r, ok := <-sess.Result:
				if !ok {
					return agent.Result{}, false, false
				}
				return r, true, terminalObserved()
			case <-timer.C:
				return agent.Result{}, false, false
			}
		}

		var (
			turnRes         agent.Result
			effectiveWDFire bool
		)
		select {
		case r, ok := <-sess.Result:
			wdCancel()
			stopLiveSupplements()
			waitForDrain()
			if !ok {
				switch {
				case sess.CleanupRequired:
					turnRes = cleanupUnconfirmedResult()
				case wdFired.Load():
					effectiveWDFire = true
					turnRes = agent.Result{
						Status:     "idle_watchdog",
						Error:      idleWatchdogReason(time.Duration(wdThreshold.Load())),
						DurationMs: time.Since(startedAt).Milliseconds(),
					}
				case taskCtx.Err() != nil:
					turnRes = agent.Result{
						Status:     "cancelled",
						Error:      "task cancelled",
						DurationMs: time.Since(startedAt).Milliseconds(),
					}
				default:
					turnRes = agent.Result{
						Status:     "failed",
						Error:      "agent session closed without returning a result",
						DurationMs: time.Since(startedAt).Milliseconds(),
					}
				}
			} else if r.Status == "completed" || terminalObserved() {
				// Completed / authoritative terminal outcome outranks a racing watchdog.
				turnRes = r
				effectiveWDFire = false
			} else if wdFired.Load() && r.Status != "cleanup_unconfirmed" {
				turnRes = r
				turnRes.Status = "idle_watchdog"
				if turnRes.Error == "" {
					turnRes.Error = idleWatchdogReason(time.Duration(wdThreshold.Load()))
				}
				effectiveWDFire = true
			} else {
				turnRes = r
			}
		case <-agentCtx.Done():
			wdCancel()
			stopLiveSupplements()
			r, delivered, authoritative := awaitResultAfterCancel()
			waitForDrain()
			if delivered {
				switch {
				case r.Status == "completed" || authoritative:
					turnRes = r
					effectiveWDFire = false
				case r.Status == "cleanup_unconfirmed":
					turnRes = r
				case wdFired.Load():
					turnRes = r
					turnRes.Status = "idle_watchdog"
					if turnRes.Error == "" {
						turnRes.Error = idleWatchdogReason(time.Duration(wdThreshold.Load()))
					}
					effectiveWDFire = true
				default:
					turnRes = r
					if turnRes.Status == "" {
						turnRes.Status = "cancelled"
					}
				}
			} else {
				switch {
				case sess.CleanupRequired:
					turnRes = cleanupUnconfirmedResult()
				case wdFired.Load():
					effectiveWDFire = true
					turnRes = agent.Result{
						Status:     "idle_watchdog",
						Error:      idleWatchdogReason(time.Duration(wdThreshold.Load())),
						DurationMs: time.Since(startedAt).Milliseconds(),
					}
				default:
					turnRes = agent.Result{
						Status:     "cancelled",
						Error:      "task cancelled",
						DurationMs: time.Since(startedAt).Milliseconds(),
					}
				}
			}
		}

		return turnRes, obs, effectiveWDFire, totalTools.Load(), nil
	}

	res, observer, wdFired, toolCount, err := runTurn(prompt, opts)
	if err != nil {
		userCancelled := handle.userCancelled.Load()
		isDaemonShutdown := parentCtx.Err() != nil && !userCancelled
		cancelled := userCancelled
		reason := string(taskfailure.Classify(err.Error()))
		errMsg := err.Error()
		if isDaemonShutdown {
			cancelled = false
			reason = string(taskfailure.ReasonRuntimeRecovery)
			if errMsg == "" || errors.Is(err, context.Canceled) {
				errMsg = "daemon shutting down; task interrupted"
			}
		}
		d.reportFailWithClient(taskClient, task.TaskID, errMsg, reason, cancelled, priorSessionID, time.Since(startedAt))
		return
	}

	if !handle.userCancelled.Load() && parentCtx.Err() == nil && !wdFired && shouldRetryWithFreshSession(res, priorSessionID, toolCount, platform) {
		firstResult := res
		firstUsage := res.Usage
		firstTools := toolCount
		failedPriorSession := priorSessionID
		taskLog.Warn("session resume failed, retrying with fresh session",
			"prior_session_id", failedPriorSession,
			"error", res.Error,
		)
		evictSession(failedPriorSession)
		if !res.ResumeRejectedTransient {
			d.deleteSessionID(task.RuntimeID, task.SessionKey)
		}
		pinnedSessionMu.Lock()
		pinnedSessionID = ""
		pinnedSessionMu.Unlock()
		textMu.Lock()
		reasoningBuf.Reset()
		fallbackTextBuf.Reset()
		textMu.Unlock()

		retryOpts := opts
		retryOpts.ResumeSessionID = ""
		retryOpts.ResumeExpected = false
		priorSessionID = ""

		retryRes, retryObs, retryWD, retryTools, retryErr := runTurn(prompt, retryOpts)
		if retryErr != nil {
			taskLog.Error("fresh session retry failed to start; keeping original failure", "error", retryErr)
		} else if retryRes.Status != "completed" && retryRes.SessionID == "" {
			taskLog.Warn("fresh session retry also failed without establishing a new session",
				"retry_status", retryRes.Status,
				"retry_error", retryRes.Error,
			)
		} else {
			observer = retryObs
			wdFired = retryWD
		}
		res, toolCount = reconcileFreshRetryResult(firstResult, firstUsage, firstTools, retryRes, retryTools, retryErr)
		_ = toolCount
	}

	// Accumulate outputs and token usage across the primary turn and any mid-flight supplement turns.
	combinedOutputs := make([]string, 0, 4)
	if trimmed := strings.TrimSpace(res.Output); trimmed != "" {
		combinedOutputs = append(combinedOutputs, trimmed)
	}
	totalUsage := make(map[string]protocol.TokenUsageEntry)
	mergeUsage := func(src map[string]agent.TokenUsage) {
		for model, u := range src {
			cur := totalUsage[model]
			cur.InputTokens += u.InputTokens
			cur.OutputTokens += u.OutputTokens
			cur.CacheReadTokens += u.CacheReadTokens
			cur.CacheWriteTokens += u.CacheWriteTokens
			totalUsage[model] = cur
		}
	}
	mergeUsage(res.Usage)

	// Drain any mid-flight supplements appended while the primary or follow-up turns were running
	// (up to 3 bounded follow-up turns on the same CLI session).
	// Check ClaimTaskSupplements after every completed turn so supplements persisted during a brief
	// WS disconnect or arriving right as a live turn ended are never missed.
	for round := 0; round < 3 && !handle.userCancelled.Load() && parentCtx.Err() == nil && !wdFired && res.Status == "completed"; round++ {
		if _, poisoned := classifySessionPoisoning(platform, res); poisoned {
			break
		}
		_ = handle.hasPendingSupplement.Swap(false)
		supplements := takeDeferredSupplements()
		claimed, supErr := claimSupplements(taskCtx)
		if supErr == nil && len(claimed) > 0 {
			supplements = append(supplements, claimed...)
		}
		if len(supplements) == 0 {
			break
		}
		if res.SessionID != "" {
			if !strings.EqualFold(platform, "codex") || strings.TrimSpace(env["CODEX_HOME"]) == "" || waitForCodexRollout(env["CODEX_HOME"], res.SessionID) {
				d.saveSessionID(task.RuntimeID, task.SessionKey, res.SessionID)
			}
		}
		followPrompt := formatSupplementPrompt(supplements)
		followOpts := opts
		if res.SessionID != "" {
			followOpts.ResumeSessionID = res.SessionID
			followOpts.ResumeExpected = true
			priorSessionID = res.SessionID
		}
		nextRes, nextObs, nextWD, _, nextErr := runTurn(followPrompt, followOpts)
		if nextErr != nil {
			taskLog.Warn("supplement follow-up turn failed to start", "error", nextErr)
			warnNote := fmt.Sprintf("> ⚠️ 补充指令启动失败：%v", nextErr)
			combinedOutputs = append(combinedOutputs, warnNote)
			_ = taskClient.PostTaskEvents(taskCtx, task.TaskID, []protocol.TaskEvent{{
				Seq:     int(msgSeq.Add(1)),
				Type:    protocol.TaskEventText,
				Content: "\n\n" + warnNote,
			}})
			break
		}
		if trimmed := strings.TrimSpace(nextRes.Output); trimmed != "" {
			combinedOutputs = append(combinedOutputs, trimmed)
		}
		mergeUsage(nextRes.Usage)
		if nextRes.SessionID == "" {
			nextRes.SessionID = res.SessionID
		}
		nextRes.ResumeRejected = res.ResumeRejected || nextRes.ResumeRejected
		res = nextRes
		observer = nextObs
		wdFired = nextWD
	}

	if attDir != "" {
		_ = os.RemoveAll(attDir)
	}
	if kbDir != "" {
		_ = os.RemoveAll(kbDir)
	}

	elapsed := time.Since(startedAt)
	if res.DurationMs <= 0 {
		res.DurationMs = elapsed.Milliseconds()
	}

	textMu.Lock()
	reasoning := sanitizeText(redact.Text(reasoningBuf.String()))
	fallbackText := sanitizeText(redact.Text(fallbackTextBuf.String()))
	textMu.Unlock()

	finalOutput := sanitizeText(redact.Text(strings.Join(combinedOutputs, "\n\n")))
	if finalOutput == "" {
		finalOutput = fallbackText
	}

	// Retire stale, rejected, or poisoned sessions so future turns start fresh cleanly.
	silentFor, wasSilent := observer.silentFor()
	poisonCheckRes := res
	if poisonCheckRes.Status == "completed" && strings.TrimSpace(poisonCheckRes.Output) == "" {
		poisonCheckRes.Output = finalOutput
	}
	poisonReason, isPoisoned := classifySessionPoisoning(platform, poisonCheckRes)
	silentRetire := shouldRetireSilentResume(res.Status, priorSessionID, silentFor, wasSilent)
	retireSession := res.ResumeRejected || silentRetire || isPoisoned || ((wdFired || res.Status == "idle_watchdog") && priorSessionID != "")
	if retireSession {
		taskLog.Warn("retiring session for future turns",
			"prior_session_id", priorSessionID,
			"result_session_id", res.SessionID,
			"resume_rejected", res.ResumeRejected,
			"silent_retire", silentRetire,
			"poisoned", isPoisoned,
			"poison_reason", poisonReason,
			"watchdog_fired", wdFired,
		)
		d.deleteSessionID(task.RuntimeID, task.SessionKey)
		evictSession(priorSessionID)
		evictSession(res.SessionID)
	}

	// Poisoned "completed" turns (e.g., "Prompt is too long", iteration limit,
	// or fallback meta-message) must NOT report complete with poisoned output or
	// session ID: retire the session, evict from warm pool, and fail the task.
	if res.Status == "completed" && isPoisoned && !handle.userCancelled.Load() {
		trimmedOut := strings.TrimSpace(poisonCheckRes.Output)
		errMsg := trimmedOut
		switch {
		case poisonReason != "" && trimmedOut != "":
			errMsg = fmt.Sprintf("[%s] %s", poisonReason, trimmedOut)
		case poisonReason != "":
			errMsg = fmt.Sprintf("agent finished with poisoned output (%s)", poisonReason)
		case errMsg == "":
			errMsg = "agent finished with poisoned output"
		}
		d.reportFailWithClient(taskClient, task.TaskID, errMsg, poisonReason, false, "", time.Duration(res.DurationMs)*time.Millisecond)
		return
	}

	// Preserve completed turns BEFORE checking racing watchdog or daemon shutdown flags.
	if res.Status == "completed" && !handle.userCancelled.Load() {
		if !retireSession && res.SessionID != "" {
			shouldSave := true
			if strings.EqualFold(platform, "codex") {
				if codexHome := strings.TrimSpace(env["CODEX_HOME"]); codexHome != "" && !waitForCodexRollout(codexHome, res.SessionID) {
					taskLog.Warn("codex turn completed without rollout file on disk; skipping session persistence", "session_id", res.SessionID)
					shouldSave = false
				}
			}
			if shouldSave {
				d.saveSessionID(task.RuntimeID, task.SessionKey, res.SessionID)
			}
		}

		var usage map[string]protocol.TokenUsageEntry
		if len(totalUsage) > 0 {
			usage = totalUsage
		}

		compReq := protocol.TaskCompleteRequest{
			Output:    finalOutput,
			Reasoning: reasoning,
			SessionID: res.SessionID,
			Usage:     usage,
		}
		d.submitTerminalReport(taskClient, pendingTerminalReport{
			TaskID:   task.TaskID,
			Kind:     terminalReportKindComplete,
			Complete: &compReq,
		})
		return
	}

	// Distinguish explicit user cancellation (daemon:task_cancel) from daemon
	// shutdown (parentCtx cancelled while !userCancelled).
	if parentCtx.Err() != nil && !handle.userCancelled.Load() {
		errMsg := res.Error
		if errMsg == "" || errMsg == "task cancelled" {
			errMsg = "daemon shutting down; task interrupted"
		}
		d.reportFailWithClient(taskClient, task.TaskID, errMsg, string(taskfailure.ReasonRuntimeRecovery), false, res.SessionID, time.Duration(res.DurationMs)*time.Millisecond)
		return
	}

	if handle.userCancelled.Load() || res.Status == "cancelled" || res.Status == "aborted" {
		errMsg := res.Error
		if errMsg == "" {
			errMsg = "task cancelled"
		}
		d.reportFailWithClient(taskClient, task.TaskID, errMsg, "", true, res.SessionID, time.Duration(res.DurationMs)*time.Millisecond)
		return
	}

	if res.Status == "idle_watchdog" || wdFired {
		errMsg := res.Error
		if errMsg == "" {
			errMsg = "agent produced no output within idle watchdog window"
		}
		d.reportFailWithClient(taskClient, task.TaskID, errMsg, string(taskfailure.ReasonTimeout), false, res.SessionID, time.Duration(res.DurationMs)*time.Millisecond)
		return
	}

	if res.Status == "cleanup_unconfirmed" {
		errMsg := res.Error
		if errMsg == "" {
			errMsg = "Runtime did not confirm process cleanup; background processes may still be running."
		}
		d.reportFailWithClient(taskClient, task.TaskID, errMsg, string(taskfailure.ReasonProcessCleanupUnconfirmed), false, res.SessionID, time.Duration(res.DurationMs)*time.Millisecond)
		return
	}

	errMsg := res.Error
	if errMsg == "" {
		errMsg = fmt.Sprintf("agent finished with status %q", res.Status)
	}
	reason := poisonReason
	if reason == "" {
		reason = string(taskfailure.Classify(errMsg))
	}
	d.reportFailWithClient(taskClient, task.TaskID, errMsg, reason, false, res.SessionID, time.Duration(res.DurationMs)*time.Millisecond)
}

func formatSupplementPrompt(supplements []protocol.TaskSupplement) string {
	var sb strings.Builder
	sb.WriteString("用户刚刚在执行过程中补充了以下要求，请基于刚才的上下文继续处理并给出完整回复：\n")
	for _, s := range supplements {
		if s.SenderName != "" {
			sb.WriteString(fmt.Sprintf("- %s: %s\n", s.SenderName, s.Prompt))
		} else {
			sb.WriteString(fmt.Sprintf("- %s\n", s.Prompt))
		}
	}
	return sb.String()
}

func (d *Daemon) runLiveTaskSupplementLoop(
	ctx context.Context,
	sess *agent.Session,
	handle *activeTaskHandle,
	lastActivityAt *atomic.Int64,
	claimFn func(context.Context) ([]protocol.TaskSupplement, error),
	deferFn func([]protocol.TaskSupplement),
	taskLog *slog.Logger,
) {
	if sess == nil || sess.Supplement == nil || sess.SupplementReady == nil {
		return
	}

	readyTicker := time.NewTicker(50 * time.Millisecond)
	for !sess.SupplementReady() {
		select {
		case <-ctx.Done():
			readyTicker.Stop()
			return
		case <-readyTicker.C:
		}
	}
	readyTicker.Stop()

	pollTicker := time.NewTicker(5 * time.Second)
	defer pollTicker.Stop()

	deliver := func() bool {
		if !sess.SupplementReady() || ctx.Err() != nil {
			return false
		}
		supplements, err := claimFn(ctx)
		if err != nil || len(supplements) == 0 {
			return true
		}
		prompt := formatSupplementPrompt(supplements)
		if err := sess.Supplement(ctx, prompt); err != nil {
			if errors.Is(err, agent.ErrSupplementTurnEnded) || ctx.Err() != nil {
				// Turn ended before provider accepted; hand off to post-turn follow-up loop.
				deferFn(supplements)
				return false
			}
			taskLog.Warn("live mid-turn supplement delivery failed; deferring to follow-up turn", "error", err)
			deferFn(supplements)
			return false
		}
		advanceActivity(lastActivityAt, awakeclock.Now())
		taskLog.Info("delivered live mid-turn supplement", "count", len(supplements))
		return true
	}

	if handle != nil && handle.hasPendingSupplement.Swap(false) {
		if !deliver() {
			return
		}
	}

	var notifyCh <-chan struct{}
	if handle != nil {
		notifyCh = handle.supplementNotify
	}

	for {
		select {
		case <-ctx.Done():
			return
		case <-notifyCh:
			if handle != nil {
				_ = handle.hasPendingSupplement.Swap(false)
			}
			if !deliver() {
				return
			}
		case <-pollTicker.C:
			if handle != nil && handle.hasPendingSupplement.Swap(false) {
				if !deliver() {
					return
				}
			}
		}
	}
}

func waitForCodexRollout(codexHome, sessionID string) bool {
	if codexRolloutExists(codexHome, sessionID) {
		return true
	}
	deadline := time.Now().Add(codexRolloutCheckTimeout)
	for time.Now().Before(deadline) {
		time.Sleep(codexRolloutCheckInterval)
		if codexRolloutExists(codexHome, sessionID) {
			return true
		}
	}
	return codexRolloutExists(codexHome, sessionID)
}

func (d *Daemon) reportFail(taskID, errMsg, failureReason string, cancelled bool, sessionID string, elapsed time.Duration) {
	d.reportFailWithClient(d.client, taskID, errMsg, failureReason, cancelled, sessionID, elapsed)
}

func (d *Daemon) reportFailWithClient(cli *Client, taskID, errMsg, failureReason string, cancelled bool, _ string, _ time.Duration) {
	if cli == nil {
		cli = d.client
	}
	msg := sanitizeText(redact.Text(errMsg))
	if msg == "" && failureReason != "" {
		msg = failureReason
	}
	failReq := protocol.TaskFailRequest{
		Error:     msg,
		Cancelled: cancelled,
	}
	d.submitTerminalReport(cli, pendingTerminalReport{
		TaskID: taskID,
		Kind:   terminalReportKindFail,
		Fail:   &failReq,
	})
}

func (d *Daemon) drainTaskMessages(
	drainCtx context.Context,
	taskClient *Client,
	taskID string,
	messages <-chan agent.Message,
	msgSeq *atomic.Int64,
	observer *taskOutputObserver,
	lastActivityAt *atomic.Int64,
	inFlightTools *atomic.Int32,
	totalTools *atomic.Int32,
	textMu *sync.Mutex,
	reasoningBuf *strings.Builder,
	fallbackTextBuf *strings.Builder,
	onSessionID func(sessionID string),
	taskLog *slog.Logger,
) {
	if msgSeq == nil {
		msgSeq = &atomic.Int64{}
	}
	var (
		mu                  sync.Mutex
		batch               []protocol.TaskEvent
		pendingType         string
		pendingParentCallID string
		pendingContent      strings.Builder
		callIDToTool        = make(map[string]string)
		callIDToParent      = make(map[string]string)
	)

	sealPendingLocked := func() {
		if pendingContent.Len() == 0 {
			return
		}
		seq := int(msgSeq.Add(1))
		batch = append(batch, protocol.TaskEvent{
			Seq:          seq,
			Type:         pendingType,
			Content:      sanitizeText(redact.Text(pendingContent.String())),
			ParentCallID: pendingParentCallID,
		})
		pendingContent.Reset()
		pendingType = ""
		pendingParentCallID = ""
	}

	appendPending := func(eventType, parentCallID, content string) {
		if content == "" {
			return
		}
		mu.Lock()
		defer mu.Unlock()
		if pendingContent.Len() > 0 && (pendingType != eventType || pendingParentCallID != parentCallID) {
			sealPendingLocked()
		}
		if pendingContent.Len() == 0 {
			pendingType = eventType
			pendingParentCallID = parentCallID
		}
		pendingContent.WriteString(content)
	}

	flush := func() {
		mu.Lock()
		sealPendingLocked()
		toSend := batch
		batch = nil
		mu.Unlock()

		if len(toSend) == 0 {
			return
		}
		sendCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := taskClient.PostTaskEvents(sendCtx, taskID, toSend); err != nil {
			taskLog.Debug("failed posting task events", "count", len(toSend), "error", err)
		}
		cancel()
	}

	flushInterval := d.cfg.EventFlushInterval
	if flushInterval <= 0 {
		flushInterval = DefaultEventFlushInterval
	}
	ticker := time.NewTicker(flushInterval)
	defer ticker.Stop()

	done := make(chan struct{})
	flusherDone := make(chan struct{})
	firstVisible := make(chan struct{}, 1)
	go func() {
		defer close(flusherDone)
		for {
			select {
			case <-ticker.C:
				flush()
			case <-firstVisible:
				flush()
			case <-done:
				return
			}
		}
	}()

	var firstVisibleOnce sync.Once
	triggerFirstVisible := func() {
		firstVisibleOnce.Do(func() {
			firstVisible <- struct{}{}
		})
	}

	for {
		select {
		case msg, ok := <-messages:
			if !ok {
				goto drainDone
			}
			advanceActivity(lastActivityAt, awakeclock.Now())
			if onSessionID != nil && strings.TrimSpace(msg.SessionID) != "" {
				onSessionID(msg.SessionID)
			}
			switch msg.Type {
			case agent.MessageThinking:
				if msg.Content != "" {
					observer.markOutput()
					if msg.ParentCallID == "" {
						textMu.Lock()
						reasoningBuf.WriteString(msg.Content)
						textMu.Unlock()
					}
					appendPending(protocol.TaskEventThinking, msg.ParentCallID, msg.Content)
					triggerFirstVisible()
				}
			case agent.MessageText:
				if msg.Content != "" {
					observer.markOutput()
					if msg.ParentCallID == "" {
						textMu.Lock()
						fallbackTextBuf.WriteString(msg.Content)
						textMu.Unlock()
					}
					appendPending(protocol.TaskEventText, msg.ParentCallID, msg.Content)
					triggerFirstVisible()
				}
			case agent.MessageToolUse:
				observer.markOutput()
				inFlightTools.Add(1)
				if totalTools != nil {
					totalTools.Add(1)
				}
				mu.Lock()
				sealPendingLocked()
				if msg.CallID != "" {
					callIDToTool[msg.CallID] = msg.Tool
					if msg.ParentCallID != "" {
						callIDToParent[msg.CallID] = msg.ParentCallID
					}
				}
				seq := int(msgSeq.Add(1))
				batch = append(batch, protocol.TaskEvent{
					Seq:          seq,
					Type:         protocol.TaskEventToolUse,
					CallID:       msg.CallID,
					ParentCallID: msg.ParentCallID,
					Tool:         msg.Tool,
					Input:        redact.InputMap(msg.Input),
				})
				mu.Unlock()
				triggerFirstVisible()
			case agent.MessageToolResult:
				observer.markOutput()
				for {
					cur := inFlightTools.Load()
					if cur <= 0 || inFlightTools.CompareAndSwap(cur, cur-1) {
						break
					}
				}
				preview, _ := toolOutputPreview(msg.Output)
				mu.Lock()
				sealPendingLocked()
				toolName := msg.Tool
				if toolName == "" && msg.CallID != "" {
					toolName = callIDToTool[msg.CallID]
				}
				parentCallID := msg.ParentCallID
				if parentCallID == "" && msg.CallID != "" {
					parentCallID = callIDToParent[msg.CallID]
				}
				seq := int(msgSeq.Add(1))
				batch = append(batch, protocol.TaskEvent{
					Seq:          seq,
					Type:         protocol.TaskEventToolResult,
					CallID:       msg.CallID,
					ParentCallID: parentCallID,
					Tool:         toolName,
					Output:       preview,
					IsError:      strings.EqualFold(msg.Status, "error") || strings.EqualFold(msg.Status, "failed"),
				})
				mu.Unlock()
				triggerFirstVisible()
			case agent.MessageError:
				observer.markOutput()
				mu.Lock()
				sealPendingLocked()
				seq := int(msgSeq.Add(1))
				batch = append(batch, protocol.TaskEvent{
					Seq:     seq,
					Type:    protocol.TaskEventError,
					Content: sanitizeText(redact.Text(msg.Content)),
					IsError: true,
				})
				mu.Unlock()
				triggerFirstVisible()
			}
		case <-drainCtx.Done():
			goto drainDone
		}
	}

drainDone:
	close(done)
	<-flusherDone
	flush()
}

func idleWatchdogReason(window time.Duration) string {
	return fmt.Sprintf("agent produced no new messages for %s and message queue was empty; force-stopped by idle watchdog", window)
}

func idleWatchdogTickInterval(window time.Duration) time.Duration {
	interval := window / 2
	if interval > idleWatchdogMaxTick {
		interval = idleWatchdogMaxTick
	}
	if interval <= 0 {
		interval = window
	}
	return interval
}

func advanceActivity(last *atomic.Int64, at time.Duration) {
	if last == nil {
		return
	}
	for {
		previous := last.Load()
		if int64(at) <= previous || last.CompareAndSwap(previous, int64(at)) {
			return
		}
	}
}

func (d *Daemon) runIdleWatchdog(
	agentCtx context.Context,
	window, toolWindow time.Duration,
	lastActivityAt *atomic.Int64,
	sleepActivity func() (time.Duration, time.Duration, bool),
	inFlightTools func() int32,
	fired *atomic.Bool,
	firedThreshold *atomic.Int64,
	cancelAgent context.CancelFunc,
	messages <-chan agent.Message,
	interruptTools func() bool,
	terminalObserved func() bool,
	taskLog *slog.Logger,
) {
	d.runIdleWatchdogWithClock(
		agentCtx,
		window,
		toolWindow,
		lastActivityAt,
		sleepActivity,
		inFlightTools,
		fired,
		firedThreshold,
		cancelAgent,
		messages,
		interruptTools,
		terminalObserved,
		taskLog,
		awakeclock.Now,
	)
}

func (d *Daemon) runIdleWatchdogWithClock(
	agentCtx context.Context,
	window, toolWindow time.Duration,
	lastActivityAt *atomic.Int64,
	sleepActivity func() (time.Duration, time.Duration, bool),
	inFlightTools func() int32,
	fired *atomic.Bool,
	firedThreshold *atomic.Int64,
	cancelAgent context.CancelFunc,
	messages <-chan agent.Message,
	interruptTools func() bool,
	terminalObserved func() bool,
	taskLog *slog.Logger,
	awakeNow func() time.Duration,
) {
	effectiveLast := func(now time.Duration) time.Duration {
		if sleepActivity != nil {
			changed, deadline, active := sleepActivity()
			advanceActivity(lastActivityAt, changed)
			if active {
				return max(time.Duration(lastActivityAt.Load()), min(now, deadline))
			}
		}
		return time.Duration(lastActivityAt.Load())
	}

	tickWindow := window
	if toolWindow > 0 && toolWindow < tickWindow {
		tickWindow = toolWindow
	}
	ticker := time.NewTicker(idleWatchdogTickInterval(tickWindow))
	defer ticker.Stop()

	for {
		select {
		case <-agentCtx.Done():
			return
		case <-ticker.C:
			threshold := window
			toolInFlight := inFlightTools != nil && inFlightTools() > 0
			if toolInFlight {
				// ToolWatchdog == 0 explicitly disables killing active tool calls;
				// do not fall back to IdleWatchdog while tools are in flight.
				if toolWindow <= 0 {
					continue
				}
				threshold = toolWindow
			}
			now := awakeNow()
			last := effectiveLast(now)
			idleFor := now - last
			if idleFor < threshold {
				continue
			}
			// A buffered-but-undrained message means the drain loop is behind,
			// not that the backend hung.
			if len(messages) > 0 {
				continue
			}
			if agentCtx.Err() != nil {
				return
			}
			if terminalObserved != nil && terminalObserved() {
				return
			}
			if toolInFlight && interruptTools != nil && interruptTools() {
				advanceActivity(lastActivityAt, awakeNow())
				taskLog.Warn("interrupted long-running background tools; extending watchdog window")
				continue
			}
			if agentCtx.Err() != nil {
				return
			}
			currentToolInFlight := inFlightTools != nil && inFlightTools() > 0
			currentActivity := effectiveLast(now)
			if currentActivity != last || currentToolInFlight != toolInFlight || len(messages) > 0 {
				continue
			}
			if agentCtx.Err() != nil {
				return
			}
			if terminalObserved != nil && terminalObserved() {
				return
			}
			taskLog.Warn("idle watchdog triggered; cancelling silent task",
				"silent_for", idleFor,
				"limit", threshold,
				"tool_in_flight", toolInFlight,
			)
			if firedThreshold != nil {
				firedThreshold.Store(int64(threshold))
			}
			fired.Store(true)
			cancelAgent()
			return
		}
	}
}

func (d *Daemon) stageTaskAttachments(ctx context.Context, attDir string, attachments []protocol.TaskAttachment, taskLog *slog.Logger) []LocalAttachment {
	staged := make([]LocalAttachment, 0, len(attachments))
	for i, att := range attachments {
		safeName := sanitizeAttachmentFilename(att.Name)
		dest := filepath.Join(attDir, fmt.Sprintf("%02d-%s", i+1, safeName))

		downloadCtx, downloadCancel := context.WithTimeout(ctx, 30*time.Second)
		err := d.client.DownloadAttachment(downloadCtx, att.URL, dest)
		downloadCancel()
		if err != nil {
			taskLog.Warn("failed downloading task attachment",
				"attachment_id", att.ID,
				"name", att.Name,
				"url", att.URL,
				"error", err,
			)
			continue
		}

		size := att.Size
		if size <= 0 {
			if info, statErr := os.Stat(dest); statErr == nil {
				size = info.Size()
			}
		}
		displayName := sanitizeAttachmentDisplayName(att.Name, safeName)
		staged = append(staged, LocalAttachment{
			Name:      displayName,
			MimeType:  strings.TrimSpace(att.MimeType),
			Size:      size,
			LocalPath: dest,
			Width:     att.Width,
			Height:    att.Height,
		})
	}
	return staged
}

func (d *Daemon) stageKnowledgeFiles(ctx context.Context, kbDir string, files []protocol.TaskKnowledgeFile, taskLog *slog.Logger) []StagedKnowledgeFile {
	staged := make([]StagedKnowledgeFile, 0, len(files))
	downloaded := 0
	for i, kf := range files {
		safeName := sanitizeAttachmentFilename(kf.Name)
		displayName := sanitizeAttachmentDisplayName(kf.Name, safeName)
		entry := StagedKnowledgeFile{
			Name:        displayName,
			MimeType:    strings.TrimSpace(kf.MimeType),
			Size:        kf.Size,
			AddedByName: strings.TrimSpace(kf.AddedByName),
		}

		rawURL := strings.TrimSpace(kf.URL)
		eligible := kbDir != "" &&
			downloaded < maxStagedKnowledgeFiles &&
			rawURL != "" &&
			kf.Size >= 0 &&
			kf.Size <= maxStagedKnowledgeFileBytes

		if eligible {
			dest := filepath.Join(kbDir, fmt.Sprintf("%02d-%s", i+1, safeName))
			downloadCtx, downloadCancel := context.WithTimeout(ctx, 30*time.Second)
			err := d.client.DownloadAttachment(downloadCtx, rawURL, dest)
			downloadCancel()
			if err != nil {
				taskLog.Warn("failed downloading knowledge file",
					"knowledge_id", kf.ID,
					"name", kf.Name,
					"url", rawURL,
					"error", err,
				)
			} else if info, statErr := os.Stat(dest); statErr != nil {
				_ = os.Remove(dest)
				taskLog.Warn("failed stating downloaded knowledge file",
					"knowledge_id", kf.ID,
					"name", kf.Name,
					"error", statErr,
				)
			} else if info.Size() > maxStagedKnowledgeFileBytes {
				_ = os.Remove(dest)
				taskLog.Warn("downloaded knowledge file exceeds size cap; leaving index-only",
					"knowledge_id", kf.ID,
					"name", kf.Name,
					"size", info.Size(),
					"max_bytes", maxStagedKnowledgeFileBytes,
				)
			} else {
				if entry.Size <= 0 {
					entry.Size = info.Size()
				}
				entry.LocalPath = dest
				downloaded++
			}
		}

		staged = append(staged, entry)
	}
	return staged
}

func sanitizeAttachmentDisplayName(rawName, fallback string) string {
	trimmed := strings.TrimSpace(rawName)
	if trimmed == "" {
		return fallback
	}
	base := filepath.Base(strings.ReplaceAll(trimmed, "\\", "/"))
	if base == "" || base == "." || base == ".." || base == "/" {
		return fallback
	}
	cleaned := strings.NewReplacer("\r", " ", "\n", " ", "`", "'").Replace(base)
	cleaned = strings.TrimSpace(cleaned)
	if cleaned == "" {
		return fallback
	}
	return cleaned
}

func sanitizeAttachmentFilename(name string) string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "attachment.bin"
	}
	normalized := strings.ReplaceAll(trimmed, "\\", "/")
	base := filepath.Base(normalized)
	if base == "" || base == "." || base == ".." || base == "/" {
		return "attachment.bin"
	}

	var b strings.Builder
	b.Grow(len(base))
	for _, r := range base {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '.' || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}

	cleaned := b.String()
	for strings.Contains(cleaned, "..") {
		cleaned = strings.ReplaceAll(cleaned, "..", ".")
	}
	cleaned = strings.Trim(cleaned, "._")
	if cleaned == "" {
		return "attachment.bin"
	}

	const maxBytes = 120
	if len(cleaned) > maxBytes {
		ext := filepath.Ext(cleaned)
		if len(ext) > 0 && len(ext) <= 20 && len(ext) < maxBytes {
			stem := truncateUTF8Bytes(strings.TrimSuffix(cleaned, ext), maxBytes-len(ext))
			cleaned = strings.TrimRight(stem, "._") + ext
		} else {
			cleaned = truncateUTF8Bytes(cleaned, maxBytes)
		}
		cleaned = strings.Trim(cleaned, "._")
		if cleaned == "" {
			return "attachment.bin"
		}
	}
	return cleaned
}

func truncateUTF8Bytes(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	var end int
	for i := range s {
		if i > maxBytes {
			break
		}
		end = i
	}
	return s[:end]
}

func hasNonNullJSON(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null"))
}

func (d *Daemon) prepareTaskCodexHome(
	scopeKey, resumeSessionID, codexVersion string,
	restricted bool,
	customArgs []string,
	env map[string]string,
	authorizedEnvKeys []string,
	logger *slog.Logger,
) (codexHome string, ephemeral bool, cleanup func(), err error) {
	if logger == nil {
		logger = d.logger
	}
	if restricted {
		dir, cleanupFn, err := preparePerTaskCodexHome(codexHomePrepareOptions{
			ScopeKey:        scopeKey,
			ResumeSessionID: resumeSessionID,
			CodexVersion:    codexVersion,
			Restricted:      true,
			Logger:          logger,
			ActiveHomes:     d.snapshotActiveCodexHomes(),
		})
		if err != nil {
			return "", true, nil, err
		}
		untrack := d.trackActiveCodexHome(dir)
		return dir, true, func() {
			untrack()
			if cleanupFn != nil {
				cleanupFn()
			}
		}, nil
	}

	d.mu.Lock()
	if d.inUseCodexScopes == nil {
		d.inUseCodexScopes = make(map[string]int)
	}
	concurrent := d.inUseCodexScopes[scopeKey] > 0
	if !concurrent {
		d.inUseCodexScopes[scopeKey] = 1
	}
	d.mu.Unlock()

	if concurrent {
		dir, cleanupFn, err := preparePerTaskCodexHome(codexHomePrepareOptions{
			ScopeKey:        scopeKey,
			ResumeSessionID: resumeSessionID,
			CodexVersion:    codexVersion,
			Restricted:      false,
			CustomArgs:      customArgs,
			CustomEnv:       env,
			AllowedEnvKeys:  authorizedEnvKeys,
			Logger:          logger,
			ActiveHomes:     d.snapshotActiveCodexHomes(),
		})
		if err != nil {
			return "", true, nil, err
		}
		untrack := d.trackActiveCodexHome(dir)
		return dir, true, func() {
			untrack()
			if cleanupFn != nil {
				cleanupFn()
			}
		}, nil
	}

	releaseScope := func() {
		d.mu.Lock()
		if n := d.inUseCodexScopes[scopeKey]; n <= 1 {
			delete(d.inUseCodexScopes, scopeKey)
		} else {
			d.inUseCodexScopes[scopeKey] = n - 1
		}
		d.mu.Unlock()
	}

	dir, err := d.ensureReusableOwnerCodexHome(scopeKey, resumeSessionID, codexVersion, customArgs, env, authorizedEnvKeys, logger)
	if err != nil {
		releaseScope()
		return "", false, nil, err
	}
	return dir, false, releaseScope, nil
}

func (d *Daemon) ensureReusableOwnerCodexHome(
	scopeKey, resumeSessionID, codexVersion string,
	customArgs []string,
	env map[string]string,
	authorizedEnvKeys []string,
	logger *slog.Logger,
) (string, error) {
	d.codexHomeMu.Lock()
	defer d.codexHomeMu.Unlock()

	if logger == nil {
		logger = d.logger
	}
	srcDir := resolveSharedCodexHome()
	opts := codexHomePrepareOptions{
		ScopeKey:         scopeKey,
		ResumeSessionID:  resumeSessionID,
		CodexVersion:     codexVersion,
		Restricted:       false,
		CustomArgs:       customArgs,
		CustomEnv:        env,
		AllowedEnvKeys:   authorizedEnvKeys,
		AllowTaskEnvFile: d.warmPool != nil,
		Logger:           logger,
	}

	d.mu.RLock()
	existing := d.codexHomes[scopeKey]
	d.mu.RUnlock()
	if existing != "" {
		if info, err := os.Stat(existing); err == nil && info.IsDir() {
			if err := preparePerTaskCodexSessions(existing, srcDir, managedCodexSessionsRoot(), opts, logger); err != nil {
				logger.Warn("codex-home: refresh persistent sessions dir failed", "dir", existing, "error", err)
			}
			if err := prepareOwnerCodexHomeContents(existing, srcDir, false, opts, logger); err != nil {
				return "", err
			}
			return existing, nil
		}
	}

	root := managedCodexHomesRoot()
	if root != "" {
		if err := os.MkdirAll(root, 0o700); err != nil {
			root = ""
		} else {
			pruneStaleManagedCodexHomes(root, time.Now(), d.snapshotActiveCodexHomes())
		}
	}
	dir, err := os.MkdirTemp(root, "home-*")
	if err != nil {
		return "", err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		_ = cleanupManagedCodexHome(dir)
		return "", err
	}

	if err := preparePerTaskCodexSessions(dir, srcDir, managedCodexSessionsRoot(), opts, logger); err != nil {
		logger.Warn("codex-home: prepare persistent sessions dir failed", "dir", dir, "error", err)
	}
	if err := prepareOwnerCodexHomeContents(dir, srcDir, true, opts, logger); err != nil {
		_ = cleanupManagedCodexHome(dir)
		return "", err
	}

	d.mu.Lock()
	if d.codexHomes == nil {
		d.codexHomes = make(map[string]string)
	}
	d.codexHomes[scopeKey] = dir
	d.mu.Unlock()
	return dir, nil
}

func providerSupportsLiveTaskSupplement(platform string) bool {
	switch strings.ToLower(strings.TrimSpace(platform)) {
	case "claude", "codex", "pi", "omp", "grok":
		return true
	default:
		return false
	}
}

const defaultCodexSemanticInactivityCeiling = 10 * time.Minute

func (d *Daemon) resolveCodexSemanticInactivityTimeout() time.Duration {
	if raw := strings.TrimSpace(os.Getenv("CHATBOT_CODEX_SEMANTIC_INACTIVITY_TIMEOUT")); raw != "" {
		if parsed, err := time.ParseDuration(raw); err == nil && parsed > 0 {
			return parsed
		}
	}
	timeout := defaultCodexSemanticInactivityCeiling
	if d == nil {
		return timeout
	}
	if d.cfg.IdleWatchdog > timeout {
		timeout = d.cfg.IdleWatchdog
	}
	if d.cfg.ToolWatchdog > timeout {
		timeout = d.cfg.ToolWatchdog
	}
	return timeout
}

func (d *Daemon) waitInFlight(timeout time.Duration) {
	done := make(chan struct{})
	go func() {
		d.inFlightWG.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(timeout):
		d.logger.Warn("shutdown timeout waiting for in-flight tasks")
	}
}

func parseCodexFirstTurnTimeout() time.Duration {
	raw := strings.TrimSpace(os.Getenv("CHATBOT_CODEX_FIRST_TURN_TIMEOUT"))
	if raw == "" {
		return 0
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d <= 0 {
		return 0
	}
	return d
}

func isWindowsDrivePath(p string) bool {
	if len(p) < 2 {
		return false
	}
	drive := p[0]
	isLetter := (drive >= 'A' && drive <= 'Z') || (drive >= 'a' && drive <= 'z')
	if !isLetter || p[1] != ':' {
		return false
	}
	return len(p) == 2 || p[2] == '\\' || p[2] == '/'
}

func resolveOwnerTaskWorkdir(rawWorkdir string) (string, string, string) {
	if runtime.GOOS != "windows" && isWindowsDrivePath(rawWorkdir) {
		return "", string(taskfailure.ReasonLocalDirectoryMissing), fmt.Sprintf("任务执行目录 %q 为 Windows 路径，但当前在线运行时运行在 %s 上，请确认该 Agent 绑定的设备或在 Agent 设置中修改执行目录", rawWorkdir, runtime.GOOS)
	}
	if runtime.GOOS == "windows" && strings.HasPrefix(rawWorkdir, "/") && !strings.HasPrefix(rawWorkdir, "//") {
		return "", string(taskfailure.ReasonLocalDirectoryMissing), fmt.Sprintf("任务执行目录 %q 为 POSIX 路径，无法在 Windows 运行时上访问，请确认该 Agent 绑定的设备或在 Agent 设置中修改执行目录", rawWorkdir)
	}

	expanded := rawWorkdir
	if rawWorkdir == "~" || strings.HasPrefix(rawWorkdir, "~/") || strings.HasPrefix(rawWorkdir, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil || strings.TrimSpace(home) == "" {
			return "", string(taskfailure.ReasonEnvironmentPrepareFailed), fmt.Sprintf("任务执行目录不安全或无效: resolve home dir: %v", err)
		}
		if rawWorkdir == "~" {
			expanded = home
		} else {
			expanded = filepath.Join(home, rawWorkdir[2:])
		}
	}

	validatedDir, err := ValidateSafeWorkdir(expanded)
	if err != nil {
		return "", string(taskfailure.ReasonEnvironmentPrepareFailed), fmt.Sprintf("任务执行目录不安全或无效: %v", err)
	}

	info, err := os.Stat(validatedDir)
	if err != nil {
		return "", string(taskfailure.ReasonLocalDirectoryMissing), fmt.Sprintf("任务执行目录不存在或不是目录: %s (%v)", validatedDir, err)
	}
	if !info.IsDir() {
		return "", string(taskfailure.ReasonLocalDirectoryMissing), fmt.Sprintf("任务执行目录不存在或不是目录: %s", validatedDir)
	}

	return validatedDir, "", ""
}

func normalizeTaskModel(platform, model string) string {
	trimmed := strings.TrimSpace(model)
	if trimmed == "" {
		return ""
	}
	if strings.EqualFold(trimmed, "default") {
		return ""
	}
	if p := strings.TrimSpace(platform); p != "" && strings.EqualFold(trimmed, p+"-default") {
		return ""
	}
	return trimmed
}
