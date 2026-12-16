package daemonws

import (
	"cmp"
	"context"
	"encoding/json"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"chatbot/backend/gateway/cluster"
	"chatbot/backend/gateway/dto"
	"github.com/google/uuid"
	"github.com/hertz-contrib/websocket"
)

// OnlineRuntimeInfo describes one runtime that currently has at least one live daemon WS connection.
type OnlineRuntimeInfo struct {
	RuntimeID string `json:"runtimeId"`
	AgentID   string `json:"agentId"`
	Platform  string `json:"platform"`
	DaemonID  string `json:"daemonId"`
	Online    bool   `json:"online"`
}

// OnlineAgentRef identifies one agent currently backed by a live daemon WS connection.
type OnlineAgentRef struct {
	AgentID   string
	OwnerID   string
	RuntimeID string
}

const (
	writeWait                 = 10 * time.Second
	pongWait                  = 60 * time.Second
	pingPeriod                = 25 * time.Second
	defaultRunningOrphanGrace = 3 * time.Hour
	maxReadBytes              = 512 * 1024
	sendBufferSize            = 32
	maxInFlightRPCPerClient   = 8
)

type runtimeBinding struct {
	RuntimeID string
	OwnerID   string
	Platform  string
}

// ActiveTask tracks one live daemon task from enqueue through streaming completion.
type ActiveTask struct {
	Mu                    sync.Mutex
	Task                  DaemonTask
	BootID                string
	OwnerUserID           string
	ActorID               string
	RequestID             string
	AgentName             string
	ToolDetailsVisibility string
	IsOwnerTurn           bool
	EventTopics           []string
	IsPrivateEvent        bool
	ReasoningBuf          strings.Builder
	TextBuf               strings.Builder
	Parts                 []*dto.ContentPart
	ToolCalls             map[string]*dto.ContentPart
	SessionID             string
	ClaimGen              int64
	LastEventSeq          int
	Started               bool
	CancelRequested       bool
	Done                  bool
	HandoffDepth          int // 0 for human-initiated turns; incremented on agent-to-agent handoffs
	OnTerminal            func(status, messageID, errMsg string)
	termOnce              sync.Once
}

// NotifyTerminal invokes OnTerminal at most once when the task reaches a terminal state.
func (a *ActiveTask) NotifyTerminal(status, messageID, errMsg string) {
	if a == nil {
		return
	}
	a.termOnce.Do(func() {
		if a.OnTerminal != nil {
			a.OnTerminal(status, messageID, errMsg)
		}
	})
}

// ConnAuth carries credential metadata bound to an authenticated daemon WebSocket connection
// so token revocation or expiry can terminate live sessions immediately.
type ConnAuth struct {
	Kind      string // "user", "pat", "daemon"
	TokenID   string // mdt_ token ID
	TokenHash string // sha256 hex of mdt_ or pat_
}

// Conn wraps one connected daemon WebSocket with serialized writes via writePump.
type Conn struct {
	hub            *Hub
	conn           *websocket.Conn
	connID         string
	userID         string
	daemonID       string
	workspaceScope string
	auth           ConnAuth
	runtimeIDs     []string
	runtimes       map[string]struct{}

	ctx    context.Context
	cancel context.CancelFunc

	sendMu     sync.Mutex
	send       chan []byte
	sendClosed bool

	rpcSem chan struct{}
}

func (c *Conn) trySend(frame []byte) bool {
	c.sendMu.Lock()
	defer c.sendMu.Unlock()
	if c.sendClosed {
		return false
	}
	select {
	case c.send <- frame:
		return true
	default:
		return false
	}
}

func (c *Conn) closeSend() {
	c.sendMu.Lock()
	if !c.sendClosed {
		c.sendClosed = true
		close(c.send)
	}
	c.sendMu.Unlock()
}

func (c *Conn) allowsRuntime(runtimeID string) bool {
	_, ok := c.runtimes[runtimeID]
	return ok
}

type groupAgentKey struct {
	groupID string
	agentID string
}

func taskGroupAgentKey(t DaemonTask) (groupAgentKey, bool) {
	gid := strings.TrimSpace(t.GroupID)
	aid := strings.TrimSpace(t.AgentID)
	if gid == "" || aid == "" {
		return groupAgentKey{}, false
	}
	return groupAgentKey{groupID: gid, agentID: aid}, true
}

// DBRuntimeInfo carries cluster-authoritative runtime metadata loaded from Postgres.
type DBRuntimeInfo struct {
	RuntimeID    string
	OwnerUserID  string
	DaemonID     string
	AgentID      string
	Platform     string
	BootID       string
	Capabilities []string
}

// CancelRelayTarget identifies a remote runtime/task that must receive task_cancel.
type CancelRelayTarget struct {
	TaskID    string
	RuntimeID string
}

// Hub manages daemon WebSocket connections, agent->runtime bindings, and task queues.
type Hub struct {
	mu           sync.RWMutex
	conns        map[*Conn]struct{}
	byRuntime    map[string]map[*Conn]struct{}
	agentRuntime map[string]runtimeBinding  // agentID -> runtimeBinding
	runtimeOwner map[string]string          // runtimeID -> ownerUserID
	runtimeBoot  map[string]string          // runtimeID -> latest daemon process bootID
	runtimeCaps  map[string]map[string]bool // runtimeID -> advertised capabilities

	pending            map[string][]*ActiveTask // runtimeID -> FIFO queue
	running            map[string]*ActiveTask   // taskID -> ActiveTask
	termWaiters        map[string]*ActiveTask   // taskID -> local ActiveTask carrying OnTerminal across nodes
	runningOrphanGrace time.Duration
	orphanTimers       map[string]*time.Timer // runtimeID -> pending grace timer
	orphanGen          map[string]uint64      // runtimeID -> monotonic timer generation

	cbMu                  sync.RWMutex
	relay                 cluster.Relay
	liveness              cluster.LivenessStore
	onTaskEnqueued        func(active *ActiveTask)
	onTaskClaimed         func(active *ActiveTask)
	onRunningCancel       func(active *ActiveTask)
	loadQueuedTasks       func(runtimeID string) []*ActiveTask
	claimPersistedTask    func(taskID, bootID string) bool
	dbTaskClaimer         func(ctx context.Context, ownerUserID, runtimeID, bootID, workspaceScope string) (*ActiveTask, bool)
	dbBatchTaskClaimer    func(ctx context.Context, ownerUserID string, runtimeIDs []string, bootID, workspaceScope string, maxTasks int, heldTaskIDs []string, includeRecovery bool) []*ActiveTask
	dbRuntimeResolver     func(agentID, runtimeID string) (DBRuntimeInfo, bool)
	dbRuntimeHeartbeat    func(runtimeIDs []string, bootID string)
	dbGroupCanceller      func(groupID, agentID, cancelledByID string) ([]string, []CancelRelayTarget)
	dbActiveTaskFinder    func(groupID, agentID string) (*ActiveTask, bool)
	dbActiveGroupChecker  func(groupID, agentID string) bool
	dbRuntimeAgentsLookup func(runtimeID string) []OnlineAgentRef
	dbAllAgentBindings    func() []OnlineAgentRef
	dbCancellingTasks     func(runtimeIDs []string) []CancelRelayTarget
	connAuthChecker       func(ctx context.Context, userID string, auth ConnAuth) bool
	mintTaskToken         func(active *ActiveTask) string
	onDisconnect          func(orphaned []*ActiveTask)
	onPendingCancel       func(cancelled *ActiveTask)
	onRuntimeOnline       func(ownerID, agentID, runtimeID string)
	onRuntimeOffline      func(ownerID, agentID, runtimeID string)
}

func NewHub() *Hub {
	return &Hub{
		conns:              make(map[*Conn]struct{}),
		byRuntime:          make(map[string]map[*Conn]struct{}),
		agentRuntime:       make(map[string]runtimeBinding),
		runtimeOwner:       make(map[string]string),
		runtimeBoot:        make(map[string]string),
		runtimeCaps:        make(map[string]map[string]bool),
		pending:            make(map[string][]*ActiveTask),
		running:            make(map[string]*ActiveTask),
		termWaiters:        make(map[string]*ActiveTask),
		runningOrphanGrace: defaultRunningOrphanGrace,
		orphanTimers:       make(map[string]*time.Timer),
		orphanGen:          make(map[string]uint64),
	}
}

// SetRuntimeBootID records the current process bootID reported by a daemon for runtimeID.
func (h *Hub) SetRuntimeBootID(runtimeID, bootID string) {
	if h == nil {
		return
	}
	runtimeID = strings.TrimSpace(runtimeID)
	bootID = strings.TrimSpace(bootID)
	if runtimeID == "" || bootID == "" {
		return
	}
	h.mu.Lock()
	h.runtimeBoot[runtimeID] = bootID
	h.mu.Unlock()
}

// RuntimeBootID returns the latest process bootID recorded for runtimeID,
// consulting the cluster DB runtime resolver first so cross-node re-registrations
// are reflected immediately without stale local cache poisoning.
func (h *Hub) RuntimeBootID(runtimeID string) string {
	if h == nil {
		return ""
	}
	rt := strings.TrimSpace(runtimeID)
	if rt == "" {
		return ""
	}
	h.cbMu.RLock()
	resolver := h.dbRuntimeResolver
	h.cbMu.RUnlock()
	if resolver != nil {
		if info, ok := resolver("", rt); ok && strings.TrimSpace(info.BootID) != "" {
			bootID := strings.TrimSpace(info.BootID)
			h.mu.Lock()
			if h.runtimeBoot[rt] != bootID {
				h.runtimeBoot[rt] = bootID
			}
			h.mu.Unlock()
			return bootID
		}
	}
	h.mu.RLock()
	local := strings.TrimSpace(h.runtimeBoot[rt])
	h.mu.RUnlock()
	return local
}

// SetRuntimeCapabilities records advertised daemon feature capabilities for runtimeID.
func (h *Hub) SetRuntimeCapabilities(runtimeID string, caps []string) {
	if h == nil {
		return
	}
	runtimeID = strings.TrimSpace(runtimeID)
	if runtimeID == "" {
		return
	}
	set := make(map[string]bool, len(caps))
	for _, c := range caps {
		if trimmed := strings.TrimSpace(c); trimmed != "" {
			set[trimmed] = true
		}
	}
	h.mu.Lock()
	h.runtimeCaps[runtimeID] = set
	h.mu.Unlock()
}

// NotifyRuntimeRegistered updates local boot_id & capabilities caches and broadcasts
// a cluster signal so peer gateway nodes immediately refresh their runtime metadata.
func (h *Hub) NotifyRuntimeRegistered(runtimeID, bootID string, caps []string) {
	if h == nil {
		return
	}
	rt := strings.TrimSpace(runtimeID)
	if rt == "" {
		return
	}
	bootID = strings.TrimSpace(bootID)
	if bootID != "" {
		h.SetRuntimeBootID(rt, bootID)
	}
	h.SetRuntimeCapabilities(rt, caps)

	h.cbMu.RLock()
	relay := h.relay
	h.cbMu.RUnlock()
	if relay != nil {
		relay.PublishDaemonSignal(cluster.DaemonSignal{
			Kind:         cluster.SignalRuntimeRegistered,
			RuntimeID:    rt,
			BootID:       bootID,
			Capabilities: slices.Clone(caps),
		})
	}
}

// RuntimeSupports reports whether runtimeID advertised the given capability,
// consulting cluster DB metadata first so cross-node re-registrations take effect immediately.
func (h *Hub) RuntimeSupports(runtimeID, capability string) bool {
	if h == nil {
		return false
	}
	rt := strings.TrimSpace(runtimeID)
	capName := strings.TrimSpace(capability)
	if rt == "" || capName == "" {
		return false
	}
	h.cbMu.RLock()
	resolver := h.dbRuntimeResolver
	h.cbMu.RUnlock()
	if resolver != nil {
		if info, ok := resolver("", rt); ok {
			set := make(map[string]bool, len(info.Capabilities))
			matched := false
			for _, c := range info.Capabilities {
				if trimmed := strings.TrimSpace(c); trimmed != "" {
					set[trimmed] = true
					if trimmed == capName {
						matched = true
					}
				}
			}
			h.mu.Lock()
			h.runtimeCaps[rt] = set
			if b := strings.TrimSpace(info.BootID); b != "" {
				h.runtimeBoot[rt] = b
			}
			h.mu.Unlock()
			return matched
		}
	}
	h.mu.RLock()
	localHit := h.runtimeCaps[rt][capName]
	h.mu.RUnlock()
	return localHit
}

// RehydrateRunningTask restores a persisted running task into in-memory tracking
// (for example after a Gateway container restart while the local daemon is still running).
func (h *Hub) RehydrateRunningTask(active *ActiveTask) *ActiveTask {
	if h == nil || active == nil || strings.TrimSpace(active.Task.TaskID) == "" {
		return active
	}
	if active.ToolCalls == nil {
		active.ToolCalls = make(map[string]*dto.ContentPart)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if existing, ok := h.running[active.Task.TaskID]; ok {
		return existing
	}
	h.running[active.Task.TaskID] = active
	return active
}

// EvictRunningTasksForOldBoot removes and returns any in-memory running tasks
// belonging to runtimeIDs that were started by a different (dead) daemon bootID,
// preserving any taskIDs listed in skipTaskIDs (e.g. pending terminal replays).
func (h *Hub) EvictRunningTasksForOldBoot(runtimeIDs []string, newBootID string, skipTaskIDs ...string) []*ActiveTask {
	newBootID = strings.TrimSpace(newBootID)
	if h == nil || len(runtimeIDs) == 0 || newBootID == "" {
		return nil
	}
	rtSet := make(map[string]struct{}, len(runtimeIDs))
	for _, rt := range runtimeIDs {
		if trimmed := strings.TrimSpace(rt); trimmed != "" {
			rtSet[trimmed] = struct{}{}
		}
	}
	skipSet := make(map[string]struct{}, len(skipTaskIDs))
	for _, tid := range skipTaskIDs {
		if trimmed := strings.TrimSpace(tid); trimmed != "" {
			skipSet[trimmed] = struct{}{}
		}
	}
	var evicted []*ActiveTask
	h.mu.Lock()
	for taskID, t := range h.running {
		if _, match := rtSet[t.Task.RuntimeID]; !match {
			continue
		}
		if _, skip := skipSet[taskID]; skip {
			continue
		}
		if prevBoot := strings.TrimSpace(t.BootID); prevBoot != "" && prevBoot != newBootID {
			delete(h.running, taskID)
			evicted = append(evicted, t)
		}
	}
	for rt := range rtSet {
		h.cancelOrphanTimerLocked(rt)
	}
	h.mu.Unlock()
	return evicted
}

// SetRunningOrphanGrace configures how long in-flight running tasks survive a
// transient WebSocket disconnect before being marked orphaned. Values <= 0
// evict running tasks immediately upon disconnect.
func (h *Hub) SetRunningOrphanGrace(d time.Duration) {
	if h == nil {
		return
	}
	h.mu.Lock()
	h.runningOrphanGrace = d
	h.mu.Unlock()
}

// TouchRunningTask refreshes any pending disconnect grace timer for the
// runtime owning taskID, keeping actively streaming tasks alive while a
// WebSocket reconnects.
func (h *Hub) TouchRunningTask(taskID string) {
	if h == nil || strings.TrimSpace(taskID) == "" {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	t, ok := h.running[taskID]
	if !ok || t == nil || h.runningOrphanGrace <= 0 {
		return
	}
	rt := t.Task.RuntimeID
	if _, hasTimer := h.orphanTimers[rt]; hasTimer {
		h.scheduleRunningOrphanLocked(rt, h.runningOrphanGrace)
	}
}

func (h *Hub) cancelOrphanTimerLocked(rt string) {
	if timer, ok := h.orphanTimers[rt]; ok {
		timer.Stop()
		delete(h.orphanTimers, rt)
	}
	h.orphanGen[rt]++
}

func (h *Hub) scheduleRunningOrphanLocked(rt string, grace time.Duration) {
	if timer, ok := h.orphanTimers[rt]; ok {
		timer.Stop()
	}
	h.orphanGen[rt]++
	gen := h.orphanGen[rt]
	h.orphanTimers[rt] = time.AfterFunc(grace, func() {
		h.evictOrphanedRunningForRuntime(rt, gen)
	})
}

func (h *Hub) evictOrphanedRunningForRuntime(rt string, gen uint64) {
	// If the daemon reconnected on a peer gateway node, do NOT evict tasks from this node's timer.
	if h.isRuntimeAliveCluster(rt) {
		h.mu.Lock()
		if h.orphanGen[rt] == gen {
			delete(h.orphanTimers, rt)
		}
		h.mu.Unlock()
		return
	}
	var orphaned []*ActiveTask
	h.mu.Lock()
	if h.orphanGen[rt] != gen || len(h.byRuntime[rt]) > 0 {
		h.mu.Unlock()
		return
	}
	delete(h.orphanTimers, rt)
	for taskID, t := range h.running {
		if t.Task.RuntimeID == rt {
			delete(h.running, taskID)
			orphaned = append(orphaned, t)
		}
	}
	if q := h.pending[rt]; len(q) > 0 {
		orphaned = append(orphaned, q...)
		delete(h.pending, rt)
	}
	h.mu.Unlock()

	if len(orphaned) == 0 {
		return
	}
	slog.Info("daemon running tasks orphaned after disconnect grace", "runtime_id", rt, "orphaned_tasks", len(orphaned))
	h.fireOrphanedTasks(orphaned)
}

func (h *Hub) fireOrphanedTasks(orphaned []*ActiveTask) {
	if len(orphaned) == 0 {
		return
	}
	h.cbMu.RLock()
	cb := h.onDisconnect
	h.cbMu.RUnlock()
	if cb != nil {
		cb(orphaned)
	}
	for _, t := range orphaned {
		t.NotifyTerminal("failed", t.Task.MessageID, "本地 Daemon 连接已断开")
	}
}

// SetOnDisconnect registers a callback invoked with orphaned tasks when a runtime loses its last WS connection.
func (h *Hub) SetRelay(relay cluster.Relay) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.relay = relay
	h.cbMu.Unlock()
}

func (h *Hub) SetLivenessStore(store cluster.LivenessStore) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.liveness = store
	h.cbMu.Unlock()
}

func (h *Hub) SetOnTaskEnqueued(fn func(active *ActiveTask)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.onTaskEnqueued = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetOnTaskClaimed(fn func(active *ActiveTask)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.onTaskClaimed = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetOnRunningCancel(fn func(active *ActiveTask)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.onRunningCancel = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetQueuedTaskLoader(fn func(runtimeID string) []*ActiveTask) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.loadQueuedTasks = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetPersistedTaskClaimer(fn func(taskID, bootID string) bool) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.claimPersistedTask = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetDBTaskClaimer(fn func(ctx context.Context, ownerUserID, runtimeID, bootID, workspaceScope string) (*ActiveTask, bool)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.dbTaskClaimer = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetDBBatchTaskClaimer(fn func(ctx context.Context, ownerUserID string, runtimeIDs []string, bootID, workspaceScope string, maxTasks int, heldTaskIDs []string, includeRecovery bool) []*ActiveTask) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.dbBatchTaskClaimer = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetDBRuntimeResolver(fn func(agentID, runtimeID string) (DBRuntimeInfo, bool)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.dbRuntimeResolver = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetDBRuntimeHeartbeat(fn func(runtimeIDs []string, bootID string)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.dbRuntimeHeartbeat = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetDBGroupCanceller(fn func(groupID, agentID, cancelledByID string) ([]string, []CancelRelayTarget)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.dbGroupCanceller = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetDBActiveTaskFinder(fn func(groupID, agentID string) (*ActiveTask, bool)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.dbActiveTaskFinder = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetDBActiveGroupChecker(fn func(groupID, agentID string) bool) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.dbActiveGroupChecker = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetDBRuntimeAgentsResolver(fn func(runtimeID string) []OnlineAgentRef) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.dbRuntimeAgentsLookup = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetDBAllAgentBindingsLister(fn func() []OnlineAgentRef) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.dbAllAgentBindings = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetDBCancellingTasksLoader(fn func(runtimeIDs []string) []CancelRelayTarget) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.dbCancellingTasks = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetConnAuthChecker(fn func(ctx context.Context, userID string, auth ConnAuth) bool) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.connAuthChecker = fn
	h.cbMu.Unlock()
}

func (h *Hub) SetTaskTokenMinter(fn func(active *ActiveTask) string) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.mintTaskToken = fn
	h.cbMu.Unlock()
}

// HandleRemoteSignal delivers a daemon wakeup/cancel/supplement/finished signal relayed
// from a peer gateway node to any matching local WebSocket connections and local hub state.
func (h *Hub) HandleRemoteSignal(sig cluster.DaemonSignal) {
	if h == nil {
		return
	}
	DefaultMetrics.RemoteSignalsReceived.Add(1)
	switch sig.Kind {
	case cluster.SignalTaskAvailable:
		if strings.TrimSpace(sig.RuntimeID) == "" {
			return
		}
		if frame, err := marshalWSMessage(EventDaemonTaskAvailable, TaskAvailablePayload{
			RuntimeID: sig.RuntimeID,
			TaskID:    sig.TaskID,
		}); err == nil {
			h.sendToRuntime(sig.RuntimeID, frame)
		}
	case cluster.SignalTaskCancel:
		if tid := strings.TrimSpace(sig.TaskID); tid != "" {
			h.mu.RLock()
			if active, ok := h.running[tid]; ok && active != nil {
				active.Mu.Lock()
				active.CancelRequested = true
				active.Mu.Unlock()
			}
			h.mu.RUnlock()
		}
		if strings.TrimSpace(sig.RuntimeID) == "" {
			return
		}
		if frame, err := marshalWSMessage(EventDaemonTaskCancel, TaskCancelPayload{
			RuntimeID: sig.RuntimeID,
			TaskID:    sig.TaskID,
		}); err == nil {
			h.sendToRuntime(sig.RuntimeID, frame)
		}
	case cluster.SignalTaskSupplementAvailable:
		if strings.TrimSpace(sig.RuntimeID) == "" {
			return
		}
		if frame, err := marshalWSMessage(EventDaemonTaskSupplementAvailable, TaskSupplementAvailablePayload{
			RuntimeID:    sig.RuntimeID,
			TaskID:       sig.TaskID,
			SupplementID: sig.SupplementID,
		}); err == nil {
			h.sendToRuntime(sig.RuntimeID, frame)
		}
	case cluster.SignalTaskFinished:
		if tid := strings.TrimSpace(sig.TaskID); tid != "" {
			var notifyTarget *ActiveTask
			h.mu.Lock()
			if runningTask, ok := h.running[tid]; ok {
				delete(h.running, tid)
				notifyTarget = runningTask
			}
			if waiter, ok := h.termWaiters[tid]; ok {
				delete(h.termWaiters, tid)
				if notifyTarget == nil || notifyTarget.OnTerminal == nil {
					notifyTarget = waiter
				}
			}
			h.mu.Unlock()
			if pendingTask, ok := h.RemovePendingTask(tid); ok {
				if notifyTarget == nil || notifyTarget.OnTerminal == nil {
					notifyTarget = pendingTask
				}
			}
			if notifyTarget != nil && sig.Status != "" {
				notifyTarget.NotifyTerminal(sig.Status, sig.MessageID, sig.Error)
			}
		}
		if rt := strings.TrimSpace(sig.RuntimeID); rt != "" {
			if frame, err := marshalWSMessage(EventDaemonTaskAvailable, TaskAvailablePayload{
				RuntimeID: rt,
				TaskID:    "",
			}); err == nil {
				h.sendToRuntime(rt, frame)
			}
		}
	case cluster.SignalRuntimeRegistered:
		if rt := strings.TrimSpace(sig.RuntimeID); rt != "" {
			if b := strings.TrimSpace(sig.BootID); b != "" {
				h.SetRuntimeBootID(rt, b)
			}
			h.SetRuntimeCapabilities(rt, sig.Capabilities)
		}
	case cluster.SignalRuntimeDeregistered:
		if rt := strings.TrimSpace(sig.RuntimeID); rt != "" {
			h.disconnectLocalRuntimesForOwner(sig.UserID, []string{rt})
		}
	case cluster.SignalTokenRevoked:
		switch strings.TrimSpace(sig.AuthKind) {
		case "pat":
			h.revokeLocalPATConnections(sig.UserID)
		default:
			h.disconnectLocalByDaemonToken(sig.UserID, sig.TokenID, sig.DaemonID)
		}
	}
}

// NotifyTaskFinished broadcasts task completion/failure/cancellation to peer gateway nodes
// so they evict stale local h.running / h.pending entries and wake their connected daemon.
func (h *Hub) NotifyTaskFinished(runtimeID, taskID string) {
	h.NotifyTaskFinishedWithOutcome(runtimeID, taskID, "", "", "")
}

// NotifyTaskFinishedWithOutcome broadcasts terminal task outcome across gateway nodes so
// originating nodes evict stale local caches AND fire local OnTerminal waiters (e.g. scheduler runs).
func (h *Hub) NotifyTaskFinishedWithOutcome(runtimeID, taskID, status, messageID, errMsg string) {
	if h == nil {
		return
	}
	tid := strings.TrimSpace(taskID)
	if tid != "" {
		h.mu.Lock()
		delete(h.termWaiters, tid)
		h.mu.Unlock()
	}
	h.cbMu.RLock()
	relay := h.relay
	h.cbMu.RUnlock()
	if relay != nil {
		relay.PublishDaemonSignal(cluster.DaemonSignal{
			Kind:      cluster.SignalTaskFinished,
			RuntimeID: strings.TrimSpace(runtimeID),
			TaskID:    tid,
			Status:    strings.TrimSpace(status),
			MessageID: strings.TrimSpace(messageID),
			Error:     errMsg,
		})
	}
}

// RemovePendingTask deletes a specific taskID from local pending queues and returns it if found.
func (h *Hub) RemovePendingTask(taskID string) (*ActiveTask, bool) {
	if h == nil || strings.TrimSpace(taskID) == "" {
		return nil, false
	}
	tid := strings.TrimSpace(taskID)
	h.mu.Lock()
	defer h.mu.Unlock()
	for rt, q := range h.pending {
		for i, t := range q {
			if t != nil && t.Task.TaskID == tid {
				if len(q) == 1 {
					delete(h.pending, rt)
				} else {
					next := make([]*ActiveTask, 0, len(q)-1)
					next = append(next, q[:i]...)
					next = append(next, q[i+1:]...)
					h.pending[rt] = next
				}
				return t, true
			}
		}
	}
	return nil, false
}

// NotifyTaskSupplement wakes a running daemon (locally or via cluster relay)
// that a mid-flight supplement instruction was appended to taskID.
func (h *Hub) NotifyTaskSupplement(runtimeID, taskID, supplementID string) {
	if h == nil || strings.TrimSpace(runtimeID) == "" || strings.TrimSpace(taskID) == "" {
		return
	}
	if frame, err := marshalWSMessage(EventDaemonTaskSupplementAvailable, TaskSupplementAvailablePayload{
		RuntimeID:    runtimeID,
		TaskID:       taskID,
		SupplementID: supplementID,
	}); err == nil {
		h.sendToRuntime(runtimeID, frame)
		DefaultMetrics.SupplementsSentTotal.Add(1)
	}
	h.cbMu.RLock()
	relay := h.relay
	h.cbMu.RUnlock()
	if relay != nil {
		relay.PublishDaemonSignal(cluster.DaemonSignal{
			Kind:         cluster.SignalTaskSupplementAvailable,
			RuntimeID:    runtimeID,
			TaskID:       taskID,
			SupplementID: supplementID,
		})
	}
}

// FindRunningTaskByGroupAgent returns the active (non-cancelling, non-done) running
// task for (groupID, agentID), checking local memory first and then cluster Postgres.
func (h *Hub) FindRunningTaskByGroupAgent(groupID, agentID string) (*ActiveTask, bool) {
	if h == nil {
		return nil, false
	}
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	if groupID == "" || agentID == "" {
		return nil, false
	}
	h.mu.RLock()
	for _, t := range h.running {
		if t != nil && strings.TrimSpace(t.Task.GroupID) == groupID && strings.TrimSpace(t.Task.AgentID) == agentID {
			t.Mu.Lock()
			ok := !t.Done && !t.CancelRequested
			t.Mu.Unlock()
			if ok {
				h.mu.RUnlock()
				return t, true
			}
		}
	}
	h.mu.RUnlock()

	h.cbMu.RLock()
	finder := h.dbActiveTaskFinder
	h.cbMu.RUnlock()
	if finder != nil {
		if active, ok := finder(groupID, agentID); ok && active != nil {
			return active, true
		}
	}
	return nil, false
}

// IsRuntimeAliveCluster reports whether runtimeID has an active local WS connection
// OR a live cluster Redis LivenessStore entry.
func (h *Hub) IsRuntimeAliveCluster(runtimeID string) bool {
	return h.isRuntimeAliveCluster(runtimeID)
}

func (h *Hub) isRuntimeAliveCluster(runtimeID string) bool {
	if h == nil || strings.TrimSpace(runtimeID) == "" {
		return false
	}
	h.mu.RLock()
	localOnline := len(h.byRuntime[runtimeID]) > 0
	h.mu.RUnlock()
	if localOnline {
		return true
	}
	h.cbMu.RLock()
	liveness := h.liveness
	h.cbMu.RUnlock()
	if liveness == nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, alive, err := liveness.IsAlive(ctx, runtimeID)
	return err == nil && alive
}

func (h *Hub) markRuntimesAlive(userID, daemonID, connID string, runtimeIDs []string) {
	if h == nil || len(runtimeIDs) == 0 {
		return
	}
	h.cbMu.RLock()
	liveness := h.liveness
	relay := h.relay
	dbHB := h.dbRuntimeHeartbeat
	h.cbMu.RUnlock()
	if dbHB != nil {
		bootID := h.RuntimeBootID(runtimeIDs[0])
		go dbHB(append([]string(nil), runtimeIDs...), bootID)
	}
	if liveness == nil {
		return
	}
	nodeID := ""
	if relay != nil {
		nodeID = relay.NodeID()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	for _, rt := range runtimeIDs {
		bootID := h.RuntimeBootID(rt)
		_ = liveness.MarkAlive(ctx, cluster.RuntimeLiveness{
			RuntimeID: rt,
			OwnerID:   userID,
			DaemonID:  daemonID,
			BootID:    bootID,
			NodeID:    nodeID,
			ConnID:    connID,
		}, cluster.DefaultLivenessTTL)
	}
}

func (h *Hub) markRuntimesOffline(userID, connID string, runtimeIDs []string, force bool) {
	if h == nil || len(runtimeIDs) == 0 {
		return
	}
	h.cbMu.RLock()
	liveness := h.liveness
	relay := h.relay
	h.cbMu.RUnlock()
	if liveness == nil {
		return
	}
	nodeID := ""
	targetConnID := ""
	if !force {
		if relay != nil {
			nodeID = relay.NodeID()
		}
		targetConnID = connID
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	for _, rt := range runtimeIDs {
		_ = liveness.MarkOffline(ctx, rt, userID, nodeID, targetConnID)
	}
}

// MarkRuntimesOfflineForce removes liveness entries unconditionally for ownerID
// AND closes matching local (and peer-node) WebSocket connections so deregistered
// runtimes immediately report offline.
func (h *Hub) MarkRuntimesOfflineForce(userID string, runtimeIDs []string) {
	if h == nil || len(runtimeIDs) == 0 {
		return
	}
	userID = strings.TrimSpace(userID)
	h.disconnectLocalRuntimesForOwner(userID, runtimeIDs)
	h.markRuntimesOffline(userID, "", runtimeIDs, true)
	h.cbMu.RLock()
	relay := h.relay
	h.cbMu.RUnlock()
	if relay != nil {
		for _, raw := range runtimeIDs {
			if rt := strings.TrimSpace(raw); rt != "" {
				relay.PublishDaemonSignal(cluster.DaemonSignal{
					Kind:      cluster.SignalRuntimeDeregistered,
					RuntimeID: rt,
					UserID:    userID,
				})
			}
		}
	}
}

func (h *Hub) disconnectLocalRuntimesForOwner(userID string, runtimeIDs []string) {
	if h == nil || len(runtimeIDs) == 0 {
		return
	}
	userID = strings.TrimSpace(userID)
	toCloseSet := make(map[*Conn]struct{})
	h.mu.Lock()
	for _, raw := range runtimeIDs {
		rt := strings.TrimSpace(raw)
		if rt == "" {
			continue
		}
		if owner := strings.TrimSpace(h.runtimeOwner[rt]); owner != "" && userID != "" && owner != userID {
			continue
		}
		if set := h.byRuntime[rt]; len(set) > 0 {
			for c := range set {
				if userID == "" || c.userID == userID {
					toCloseSet[c] = struct{}{}
					delete(set, c)
				}
			}
			if len(set) == 0 {
				delete(h.byRuntime, rt)
			}
		}
	}
	h.mu.Unlock()
	for c := range toCloseSet {
		c.cancel()
		h.unregister(c)
		_ = c.conn.Close()
	}
}

// DisconnectByDaemonToken immediately closes active WS connections authenticated by
// the revoked mdt_ token (or daemonId) locally and across peer cluster nodes.
func (h *Hub) DisconnectByDaemonToken(userID, tokenID, daemonID string) {
	if h == nil {
		return
	}
	userID = strings.TrimSpace(userID)
	tokenID = strings.TrimSpace(tokenID)
	daemonID = strings.TrimSpace(daemonID)
	if tokenID == "" && daemonID == "" {
		return
	}
	h.disconnectLocalByDaemonToken(userID, tokenID, daemonID)
	h.cbMu.RLock()
	relay := h.relay
	h.cbMu.RUnlock()
	if relay != nil {
		relay.PublishDaemonSignal(cluster.DaemonSignal{
			Kind:     cluster.SignalTokenRevoked,
			UserID:   userID,
			TokenID:  tokenID,
			DaemonID: daemonID,
			AuthKind: "daemon",
		})
	}
}

func (h *Hub) disconnectLocalByDaemonToken(userID, tokenID, daemonID string) {
	if h == nil {
		return
	}
	userID = strings.TrimSpace(userID)
	tokenID = strings.TrimSpace(tokenID)
	daemonID = strings.TrimSpace(daemonID)
	if tokenID == "" && daemonID == "" {
		return
	}
	var toClose []*Conn
	h.mu.RLock()
	for c := range h.conns {
		if userID != "" && c.userID != userID {
			continue
		}
		if tokenID != "" && c.auth.TokenID == tokenID {
			toClose = append(toClose, c)
			continue
		}
		if tokenID == "" && daemonID != "" && c.auth.Kind == "daemon" && c.daemonID == daemonID {
			toClose = append(toClose, c)
		}
	}
	h.mu.RUnlock()
	for _, c := range toClose {
		c.cancel()
		h.unregister(c)
		_ = c.conn.Close()
	}
}

// RevokePATConnections closes active PAT-authenticated WS connections for userID
// whose credentials are no longer valid, locally and across peer cluster nodes.
func (h *Hub) RevokePATConnections(userID string) {
	if h == nil {
		return
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return
	}
	h.revokeLocalPATConnections(userID)
	h.cbMu.RLock()
	relay := h.relay
	h.cbMu.RUnlock()
	if relay != nil {
		relay.PublishDaemonSignal(cluster.DaemonSignal{
			Kind:     cluster.SignalTokenRevoked,
			UserID:   userID,
			AuthKind: "pat",
		})
	}
}

func (h *Hub) revokeLocalPATConnections(userID string) {
	if h == nil {
		return
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return
	}
	h.cbMu.RLock()
	checker := h.connAuthChecker
	h.cbMu.RUnlock()

	var candidates []*Conn
	h.mu.RLock()
	for c := range h.conns {
		if c.userID == userID && c.auth.Kind == "pat" {
			candidates = append(candidates, c)
		}
	}
	h.mu.RUnlock()

	for _, c := range candidates {
		stillValid := false
		if checker != nil && c.auth.TokenHash != "" {
			chkCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			stillValid = checker(chkCtx, c.userID, c.auth)
			cancel()
		}
		if !stillValid {
			c.cancel()
			h.unregister(c)
			_ = c.conn.Close()
		}
	}
}

func (h *Hub) SetOnDisconnect(fn func(orphaned []*ActiveTask)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.onDisconnect = fn
	h.cbMu.Unlock()
}

// SetOnPendingCancel registers a callback invoked when CancelGroupTask or CancelGroupAgentTask removes an unclaimed pending task.
func (h *Hub) SetOnPendingCancel(fn func(cancelled *ActiveTask)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.onPendingCancel = fn
	h.cbMu.Unlock()
}

// SetOnRuntimeOnline registers a callback invoked when a runtime gains its first live WS connection.
func (h *Hub) SetOnRuntimeOnline(fn func(ownerID, agentID, runtimeID string)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.onRuntimeOnline = fn
	h.cbMu.Unlock()
}

// SetOnRuntimeOffline registers a callback invoked when a runtime loses its last live WS connection.
func (h *Hub) SetOnRuntimeOffline(fn func(ownerID, agentID, runtimeID string)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.onRuntimeOffline = fn
	h.cbMu.Unlock()
}

func (h *Hub) BindAgentRuntime(agentID, ownerID, runtimeID, platform string) {
	if h == nil {
		return
	}
	agentID = strings.TrimSpace(agentID)
	ownerID = strings.TrimSpace(ownerID)
	runtimeID = strings.TrimSpace(runtimeID)
	platform = strings.ToLower(strings.TrimSpace(platform))
	if agentID == "" || runtimeID == "" {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if existingOwner := strings.TrimSpace(h.runtimeOwner[runtimeID]); existingOwner != "" {
		if ownerID != "" && existingOwner != ownerID {
			slog.Warn("refusing to bind foreign owner to existing runtime",
				"runtime_id", runtimeID,
				"agent_id", agentID,
				"existing_owner", existingOwner,
				"attempted_owner", ownerID,
			)
			return
		}
		if ownerID == "" {
			ownerID = existingOwner
		}
	}
	h.agentRuntime[agentID] = runtimeBinding{
		RuntimeID: runtimeID,
		OwnerID:   ownerID,
		Platform:  platform,
	}
	if ownerID != "" {
		h.runtimeOwner[runtimeID] = ownerID
	}
}

func (h *Hub) RuntimeOwner(runtimeID string) (string, bool) {
	if h == nil {
		return "", false
	}
	runtimeID = strings.TrimSpace(runtimeID)
	if runtimeID == "" {
		return "", false
	}
	h.mu.RLock()
	owner, ok := h.runtimeOwner[runtimeID]
	h.mu.RUnlock()
	if ok && owner != "" {
		return owner, true
	}
	h.cbMu.RLock()
	resolver := h.dbRuntimeResolver
	h.cbMu.RUnlock()
	if resolver != nil {
		if info, found := resolver("", runtimeID); found && strings.TrimSpace(info.OwnerUserID) != "" {
			return strings.TrimSpace(info.OwnerUserID), true
		}
	}
	return "", false
}

// FindOnlineRuntimeForPlatform returns the first currently online runtime owned by userID
// matching platform (case-insensitive), ordered deterministically by RuntimeID.
func (h *Hub) FindOnlineRuntimeForPlatform(userID, platform string) (string, bool) {
	platform = strings.ToLower(strings.TrimSpace(platform))
	if h == nil || platform == "" {
		return "", false
	}
	for _, rt := range h.ListOnlineRuntimesForUser(userID) {
		if strings.EqualFold(rt.Platform, platform) && rt.Online && rt.RuntimeID != "" {
			return rt.RuntimeID, true
		}
	}
	return "", false
}

func (h *Hub) OnlineRuntimeForAgent(agentID string) (string, bool) {
	if h == nil {
		return "", false
	}
	aid := strings.TrimSpace(agentID)
	if aid == "" {
		return "", false
	}
	h.mu.RLock()
	binding, ok := h.agentRuntime[aid]
	localOnline := ok && binding.RuntimeID != "" && len(h.byRuntime[binding.RuntimeID]) > 0
	h.mu.RUnlock()
	if ok && binding.RuntimeID != "" {
		if localOnline || h.isRuntimeAliveCluster(binding.RuntimeID) {
			return binding.RuntimeID, true
		}
	}
	// Always re-consult DB when local binding is missing or offline so cross-node rebinds take effect immediately.
	h.cbMu.RLock()
	resolver := h.dbRuntimeResolver
	h.cbMu.RUnlock()
	if resolver != nil {
		if info, found := resolver(aid, ""); found && strings.TrimSpace(info.RuntimeID) != "" {
			rt := strings.TrimSpace(info.RuntimeID)
			if h.isRuntimeAliveCluster(rt) {
				h.BindAgentRuntime(aid, info.OwnerUserID, rt, info.Platform)
				if len(info.Capabilities) > 0 {
					h.SetRuntimeCapabilities(rt, info.Capabilities)
				}
				if strings.TrimSpace(info.BootID) != "" {
					h.SetRuntimeBootID(rt, info.BootID)
				}
				return rt, true
			}
		}
	}
	return "", false
}

// ListOnlineAgents returns all agents currently backed by a live local or cluster daemon WS connection,
// sorted deterministically by AgentID.
func (h *Hub) ListOnlineAgents() []OnlineAgentRef {
	out := make([]OnlineAgentRef, 0)
	if h == nil {
		return out
	}
	seen := make(map[string]struct{})
	h.mu.RLock()
	for agentID, binding := range h.agentRuntime {
		if binding.RuntimeID == "" || len(h.byRuntime[binding.RuntimeID]) == 0 {
			continue
		}
		ownerID := binding.OwnerID
		if ownerID == "" {
			ownerID = h.runtimeOwner[binding.RuntimeID]
		}
		seen[agentID] = struct{}{}
		out = append(out, OnlineAgentRef{
			AgentID:   agentID,
			OwnerID:   ownerID,
			RuntimeID: binding.RuntimeID,
		})
	}
	h.mu.RUnlock()

	h.cbMu.RLock()
	allLister := h.dbAllAgentBindings
	h.cbMu.RUnlock()
	if allLister != nil {
		for _, ref := range allLister() {
			if ref.AgentID == "" || ref.RuntimeID == "" {
				continue
			}
			if _, dup := seen[ref.AgentID]; dup {
				continue
			}
			if h.isRuntimeAliveCluster(ref.RuntimeID) {
				seen[ref.AgentID] = struct{}{}
				out = append(out, ref)
			}
		}
	}

	slices.SortFunc(out, func(a, b OnlineAgentRef) int {
		return cmp.Compare(a.AgentID, b.AgentID)
	})
	return out
}

// HasActiveGroupTask reports whether groupID currently has any running or pending daemon task across the cluster.
func (h *Hub) HasActiveGroupTask(groupID string) bool {
	if h == nil {
		return false
	}
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return false
	}
	h.cbMu.RLock()
	checker := h.dbActiveGroupChecker
	h.cbMu.RUnlock()
	if checker != nil {
		return checker(groupID, "")
	}
	h.mu.RLock()
	defer h.mu.RUnlock()

	for _, t := range h.running {
		if t != nil && strings.TrimSpace(t.Task.GroupID) == groupID {
			return true
		}
	}
	for _, queue := range h.pending {
		for _, t := range queue {
			if t != nil && strings.TrimSpace(t.Task.GroupID) == groupID {
				return true
			}
		}
	}
	return false
}

// HasActiveGroupAgentTask reports whether (groupID, agentID) currently has a running or pending daemon task across the cluster.
func (h *Hub) HasActiveGroupAgentTask(groupID, agentID string) bool {
	if h == nil {
		return false
	}
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	if groupID == "" || agentID == "" {
		return false
	}
	h.cbMu.RLock()
	checker := h.dbActiveGroupChecker
	h.cbMu.RUnlock()
	if checker != nil {
		return checker(groupID, agentID)
	}
	h.mu.RLock()
	defer h.mu.RUnlock()

	for _, t := range h.running {
		if t != nil && strings.TrimSpace(t.Task.GroupID) == groupID && strings.TrimSpace(t.Task.AgentID) == agentID {
			return true
		}
	}
	for _, queue := range h.pending {
		for _, t := range queue {
			if t != nil && strings.TrimSpace(t.Task.GroupID) == groupID && strings.TrimSpace(t.Task.AgentID) == agentID {
				return true
			}
		}
	}
	return false
}

func (h *Hub) RuntimeConnectionCount(runtimeID string) int {
	if h == nil {
		return 0
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.byRuntime[runtimeID])
}

// ListOnlineRuntimesForUser returns all currently WS-connected runtimes owned by userID,
// sorted by Platform then RuntimeID.
func (h *Hub) ListOnlineRuntimesForUser(userID string) []OnlineRuntimeInfo {
	out := make([]OnlineRuntimeInfo, 0)
	if h == nil {
		return out
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return out
	}

	h.mu.RLock()

	type agentMeta struct {
		agentID  string
		platform string
	}
	byRuntimeMeta := make(map[string]agentMeta, len(h.agentRuntime))
	for agentID, b := range h.agentRuntime {
		if b.RuntimeID == "" {
			continue
		}
		if b.OwnerID != "" && b.OwnerID != userID {
			continue
		}
		prev, exists := byRuntimeMeta[b.RuntimeID]
		if !exists || agentID < prev.agentID {
			byRuntimeMeta[b.RuntimeID] = agentMeta{agentID: agentID, platform: b.Platform}
		}
	}

	seenRuntime := make(map[string]struct{}, len(h.byRuntime))
	for rt, conns := range h.byRuntime {
		if len(conns) == 0 {
			continue
		}
		if h.runtimeOwner[rt] != userID {
			continue
		}
		seenRuntime[rt] = struct{}{}
		daemonID := ""
		for c := range conns {
			if c.daemonID != "" && (daemonID == "" || c.daemonID < daemonID) {
				daemonID = c.daemonID
			}
		}
		meta := byRuntimeMeta[rt]
		platform := meta.platform
		if platform == "" && daemonID != "" && strings.HasPrefix(rt, daemonID+":") {
			platform = strings.TrimPrefix(rt, daemonID+":")
		}
		out = append(out, OnlineRuntimeInfo{
			RuntimeID: rt,
			AgentID:   meta.agentID,
			Platform:  platform,
			DaemonID:  daemonID,
			Online:    true,
		})
	}
	h.mu.RUnlock()

	h.cbMu.RLock()
	liveness := h.liveness
	resolver := h.dbRuntimeResolver
	h.cbMu.RUnlock()
	if liveness != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		clusterRuntimes, err := liveness.ListAliveForOwner(ctx, userID)
		cancel()
		if err == nil {
			for _, cr := range clusterRuntimes {
				if _, dup := seenRuntime[cr.RuntimeID]; dup {
					continue
				}
				seenRuntime[cr.RuntimeID] = struct{}{}
				meta := byRuntimeMeta[cr.RuntimeID]
				agentID := meta.agentID
				platform := meta.platform
				if (agentID == "" || platform == "") && resolver != nil {
					if info, ok := resolver("", cr.RuntimeID); ok {
						if agentID == "" {
							agentID = info.AgentID
						}
						if platform == "" {
							platform = info.Platform
						}
					}
				}
				if platform == "" && cr.DaemonID != "" && strings.HasPrefix(cr.RuntimeID, cr.DaemonID+":") {
					platform = strings.TrimPrefix(cr.RuntimeID, cr.DaemonID+":")
				}
				out = append(out, OnlineRuntimeInfo{
					RuntimeID: cr.RuntimeID,
					AgentID:   agentID,
					Platform:  platform,
					DaemonID:  cr.DaemonID,
					Online:    true,
				})
			}
		}
	}

	slices.SortFunc(out, func(a, b OnlineRuntimeInfo) int {
		if c := cmp.Compare(a.Platform, b.Platform); c != 0 {
			return c
		}
		return cmp.Compare(a.RuntimeID, b.RuntimeID)
	})
	return out
}

// RegisterConn attaches an upgraded Hertz WebSocket connection, runs writePump + readPump,
// and blocks until both pumps finish so Hertz does not recycle the hijacked conn early.
func (h *Hub) RegisterConn(userID, daemonID string, runtimeIDs []string, conn *websocket.Conn) {
	h.RegisterConnWithScope(userID, daemonID, "", runtimeIDs, conn)
}

// RegisterConnWithScope attaches a WebSocket connection while pinning an optional workspaceScope
// (enforced when `mdt_` daemon tokens are restricted to a single workspace).
func (h *Hub) RegisterConnWithScope(userID, daemonID, workspaceScope string, runtimeIDs []string, conn *websocket.Conn) {
	h.RegisterConnWithAuth(userID, daemonID, workspaceScope, ConnAuth{}, runtimeIDs, conn)
}

// RegisterConnWithAuth attaches a WebSocket connection with workspace scope and auth credential metadata.
func (h *Hub) RegisterConnWithAuth(userID, daemonID, workspaceScope string, auth ConnAuth, runtimeIDs []string, conn *websocket.Conn) {
	if h == nil || conn == nil {
		return
	}
	userID = strings.TrimSpace(userID)
	daemonID = strings.TrimSpace(daemonID)
	workspaceScope = strings.TrimSpace(workspaceScope)
	auth.Kind = strings.TrimSpace(auth.Kind)
	auth.TokenID = strings.TrimSpace(auth.TokenID)
	auth.TokenHash = strings.TrimSpace(auth.TokenHash)

	h.cbMu.RLock()
	resolver := h.dbRuntimeResolver
	h.cbMu.RUnlock()

	allowed := make([]string, 0, len(runtimeIDs))
	allowedSet := make(map[string]struct{}, len(runtimeIDs))
	refreshedInfo := make(map[string]DBRuntimeInfo, len(runtimeIDs))

	for _, raw := range runtimeIDs {
		rt := strings.TrimSpace(raw)
		if rt == "" {
			continue
		}
		if _, dup := allowedSet[rt]; dup {
			continue
		}
		h.mu.RLock()
		existingOwner := h.runtimeOwner[rt]
		h.mu.RUnlock()
		if resolver != nil {
			if info, found := resolver("", rt); found {
				refreshedInfo[rt] = info
				if existingOwner == "" && strings.TrimSpace(info.OwnerUserID) != "" {
					existingOwner = strings.TrimSpace(info.OwnerUserID)
				}
			}
		}
		if existingOwner != "" && existingOwner != userID {
			slog.Warn("daemon ws runtime owned by another user", "runtime_id", rt, "user_id", userID)
			continue
		}
		allowed = append(allowed, rt)
		allowedSet[rt] = struct{}{}
	}

	h.mu.Lock()
	for _, rt := range allowed {
		if userID != "" {
			h.runtimeOwner[rt] = userID
		}
		if info, ok := refreshedInfo[rt]; ok {
			if b := strings.TrimSpace(info.BootID); b != "" {
				h.runtimeBoot[rt] = b
			}
			capSet := make(map[string]bool, len(info.Capabilities))
			for _, capName := range info.Capabilities {
				if trimmed := strings.TrimSpace(capName); trimmed != "" {
					capSet[trimmed] = true
				}
			}
			h.runtimeCaps[rt] = capSet
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	connID := "conn-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	c := &Conn{
		hub:            h,
		conn:           conn,
		connID:         connID,
		userID:         userID,
		daemonID:       daemonID,
		workspaceScope: workspaceScope,
		auth:           auth,
		runtimeIDs:     allowed,
		runtimes:       allowedSet,
		ctx:            ctx,
		cancel:         cancel,
		send:           make(chan []byte, sendBufferSize),
		rpcSem:         make(chan struct{}, maxInFlightRPCPerClient),
	}
	type runtimeNotice struct {
		ownerID   string
		agentID   string
		runtimeID string
	}
	var onlineNotices []runtimeNotice
	var newlyOnlineRuntimes []string

	h.conns[c] = struct{}{}
	DefaultMetrics.WSConnectsTotal.Add(1)
	DefaultMetrics.WSConnectionsActive.Add(1)
	for _, rt := range allowed {
		h.cancelOrphanTimerLocked(rt)
		set := h.byRuntime[rt]
		wasOffline := len(set) == 0
		if set == nil {
			set = make(map[*Conn]struct{})
			h.byRuntime[rt] = set
		}
		set[c] = struct{}{}
		if wasOffline {
			newlyOnlineRuntimes = append(newlyOnlineRuntimes, rt)
			ownerID := h.runtimeOwner[rt]
			if ownerID == "" {
				ownerID = userID
			}
			matchedAgents := make([]string, 0, 1)
			for agID, b := range h.agentRuntime {
				if b.RuntimeID == rt {
					matchedAgents = append(matchedAgents, agID)
				}
			}
			slices.Sort(matchedAgents)
			for _, agID := range matchedAgents {
				onlineNotices = append(onlineNotices, runtimeNotice{
					ownerID:   ownerID,
					agentID:   agID,
					runtimeID: rt,
				})
			}
		}
	}
	h.mu.Unlock()

	// Enrich online presence notices from DB agent->runtime bindings when /register hit a peer node.
	if len(newlyOnlineRuntimes) > 0 {
		h.cbMu.RLock()
		agentsLookup := h.dbRuntimeAgentsLookup
		h.cbMu.RUnlock()
		if agentsLookup != nil {
			seenNotice := make(map[string]struct{}, len(onlineNotices))
			for _, n := range onlineNotices {
				seenNotice[n.runtimeID+":"+n.agentID] = struct{}{}
			}
			for _, rt := range newlyOnlineRuntimes {
				for _, ref := range agentsLookup(rt) {
					key := rt + ":" + ref.AgentID
					if _, dup := seenNotice[key]; dup || ref.AgentID == "" {
						continue
					}
					seenNotice[key] = struct{}{}
					ownerID := ref.OwnerID
					if ownerID == "" {
						ownerID = userID
					}
					onlineNotices = append(onlineNotices, runtimeNotice{
						ownerID:   ownerID,
						agentID:   ref.AgentID,
						runtimeID: rt,
					})
				}
			}
		}
	}

	h.markRuntimesAlive(userID, daemonID, connID, allowed)

	// Wake newly connected daemon for any persisted queued tasks waiting in DB,
	// and replay daemon:task_cancel for any active cancelling tasks owned by reconnecting runtimes.
	h.cbMu.RLock()
	loader := h.loadQueuedTasks
	cancelLoader := h.dbCancellingTasks
	h.cbMu.RUnlock()
	if len(allowed) > 0 {
		var localCancels []CancelRelayTarget
		h.mu.RLock()
		for taskID, active := range h.running {
			if active == nil {
				continue
			}
			if _, ok := allowedSet[active.Task.RuntimeID]; !ok {
				continue
			}
			active.Mu.Lock()
			isCancelling := active.CancelRequested && !active.Done
			active.Mu.Unlock()
			if isCancelling {
				localCancels = append(localCancels, CancelRelayTarget{
					TaskID:    taskID,
					RuntimeID: active.Task.RuntimeID,
				})
			}
		}
		h.mu.RUnlock()

		if loader != nil || cancelLoader != nil || len(localCancels) > 0 {
			go func(runtimes []string, initialCancels []CancelRelayTarget) {
				seenCancel := make(map[string]struct{}, len(initialCancels))
				sendCancel := func(target CancelRelayTarget) {
					tid := strings.TrimSpace(target.TaskID)
					rt := strings.TrimSpace(target.RuntimeID)
					if tid == "" || rt == "" {
						return
					}
					if _, dup := seenCancel[tid]; dup {
						return
					}
					seenCancel[tid] = struct{}{}
					if frame, err := marshalWSMessage(EventDaemonTaskCancel, TaskCancelPayload{
						RuntimeID: rt,
						TaskID:    tid,
					}); err == nil {
						h.sendToRuntime(rt, frame)
						DefaultMetrics.CancelsSentTotal.Add(1)
					}
				}
				for _, t := range initialCancels {
					sendCancel(t)
				}
				if cancelLoader != nil {
					for _, t := range cancelLoader(runtimes) {
						sendCancel(t)
					}
				}
				if loader != nil {
					for _, rt := range runtimes {
						queued := loader(rt)
						if len(queued) == 0 {
							continue
						}
						if frame, err := marshalWSMessage(EventDaemonTaskAvailable, TaskAvailablePayload{
							RuntimeID: rt,
							TaskID:    queued[0].Task.TaskID,
						}); err == nil {
							h.sendToRuntime(rt, frame)
						}
					}
				}
			}(append([]string(nil), allowed...), localCancels)
		}
	}

	if len(onlineNotices) > 0 {
		h.cbMu.RLock()
		cb := h.onRuntimeOnline
		h.cbMu.RUnlock()
		if cb != nil {
			go func() {
				for _, n := range onlineNotices {
					cb(n.ownerID, n.agentID, n.runtimeID)
				}
			}()
		}
	}

	slog.Info("daemon websocket connected", "daemon_id", daemonID, "user_id", userID, "runtimes", len(allowed))

	writeDone := make(chan struct{})
	go func() {
		defer close(writeDone)
		c.writePump()
	}()
	c.readPump()
	<-writeDone
}

func (h *Hub) unregister(c *Conn) {
	type offlineNotice struct {
		ownerID   string
		agentID   string
		runtimeID string
	}
	var (
		orphaned       []*ActiveTask
		offlineNotices []offlineNotice
	)

	h.mu.Lock()
	if _, exists := h.conns[c]; !exists {
		h.mu.Unlock()
		return
	}
	delete(h.conns, c)
	DefaultMetrics.WSConnectionsActive.Add(-1)
	DefaultMetrics.WSDisconnectsTotal.Add(1)
	offlineRuntimes := make([]string, 0, len(c.runtimeIDs))
	for _, rt := range c.runtimeIDs {
		if set := h.byRuntime[rt]; set != nil {
			delete(set, c)
			if len(set) == 0 {
				delete(h.byRuntime, rt)
				offlineRuntimes = append(offlineRuntimes, rt)
			}
		}
	}
	c.closeSend()

	if len(offlineRuntimes) > 0 {
		offlineSet := make(map[string]struct{}, len(offlineRuntimes))
		for _, rt := range offlineRuntimes {
			offlineSet[rt] = struct{}{}
			ownerID := h.runtimeOwner[rt]
			if ownerID == "" {
				ownerID = c.userID
			}
			matchedAgents := make([]string, 0, 1)
			for agID, b := range h.agentRuntime {
				if b.RuntimeID == rt {
					matchedAgents = append(matchedAgents, agID)
				}
			}
			slices.Sort(matchedAgents)
			if len(matchedAgents) == 0 {
				offlineNotices = append(offlineNotices, offlineNotice{
					ownerID:   ownerID,
					agentID:   "",
					runtimeID: rt,
				})
			} else {
				for _, agID := range matchedAgents {
					offlineNotices = append(offlineNotices, offlineNotice{
						ownerID:   ownerID,
						agentID:   agID,
						runtimeID: rt,
					})
				}
			}
			if h.runningOrphanGrace <= 0 {
				if q := h.pending[rt]; len(q) > 0 {
					orphaned = append(orphaned, q...)
					delete(h.pending, rt)
				}
			}
		}
		deferredRunning := 0
		if h.runningOrphanGrace <= 0 {
			for taskID, t := range h.running {
				if _, isOffline := offlineSet[t.Task.RuntimeID]; isOffline {
					delete(h.running, taskID)
					orphaned = append(orphaned, t)
				}
			}
		} else {
			runtimesWithWork := make(map[string]struct{})
			for _, t := range h.running {
				if _, isOffline := offlineSet[t.Task.RuntimeID]; isOffline {
					runtimesWithWork[t.Task.RuntimeID] = struct{}{}
					deferredRunning++
				}
			}
			for rt := range offlineSet {
				if len(h.pending[rt]) > 0 {
					runtimesWithWork[rt] = struct{}{}
					deferredRunning += len(h.pending[rt])
				}
			}
			for rt := range runtimesWithWork {
				h.scheduleRunningOrphanLocked(rt, h.runningOrphanGrace)
			}
		}
		if deferredRunning > 0 {
			slog.Info("daemon websocket disconnected with active tasks; waiting for reconnect grace",
				"daemon_id", c.daemonID,
				"user_id", c.userID,
				"deferred_running_tasks", deferredRunning,
				"grace_seconds", int(h.runningOrphanGrace.Seconds()),
			)
		}
	}
	h.mu.Unlock()

	if len(offlineRuntimes) > 0 {
		h.markRuntimesOffline(c.userID, c.connID, offlineRuntimes, false)
		h.cbMu.RLock()
		agentsLookup := h.dbRuntimeAgentsLookup
		h.cbMu.RUnlock()
		if agentsLookup != nil {
			seenOffline := make(map[string]struct{}, len(offlineNotices))
			for _, n := range offlineNotices {
				if n.agentID != "" {
					seenOffline[n.runtimeID+":"+n.agentID] = struct{}{}
				}
			}
			for _, rt := range offlineRuntimes {
				for _, ref := range agentsLookup(rt) {
					key := rt + ":" + ref.AgentID
					if _, dup := seenOffline[key]; dup || ref.AgentID == "" {
						continue
					}
					seenOffline[key] = struct{}{}
					ownerID := ref.OwnerID
					if ownerID == "" {
						ownerID = c.userID
					}
					offlineNotices = append(offlineNotices, offlineNotice{
						ownerID:   ownerID,
						agentID:   ref.AgentID,
						runtimeID: rt,
					})
				}
			}
		}
	}

	slog.Info("daemon websocket disconnected", "daemon_id", c.daemonID, "user_id", c.userID, "orphaned_tasks", len(orphaned))

	h.fireOrphanedTasks(orphaned)
	if len(offlineNotices) > 0 {
		h.cbMu.RLock()
		cb := h.onRuntimeOffline
		h.cbMu.RUnlock()
		if cb != nil {
			for _, n := range offlineNotices {
				cb(n.ownerID, n.agentID, n.runtimeID)
			}
		}
	}
}

func (h *Hub) Close() {
	if h == nil {
		return
	}
	h.mu.Lock()
	for rt, timer := range h.orphanTimers {
		timer.Stop()
		delete(h.orphanTimers, rt)
		h.orphanGen[rt]++
	}
	conns := make([]*Conn, 0, len(h.conns))
	for c := range h.conns {
		conns = append(conns, c)
		delete(h.conns, c)
	DefaultMetrics.WSConnectionsActive.Add(-1)
	DefaultMetrics.WSDisconnectsTotal.Add(1)
	}
	clear(h.byRuntime)
	h.mu.Unlock()

	for _, c := range conns {
		c.cancel()
		c.closeSend()
		_ = c.conn.Close()
	}
}

func (h *Hub) EnqueueTask(active *ActiveTask) {
	if h == nil || active == nil || active.Task.RuntimeID == "" || active.Task.TaskID == "" {
		if active != nil {
			active.NotifyTerminal("failed", active.Task.MessageID, "Daemon 任务入队参数无效")
		}
		return
	}
	if active.ToolCalls == nil {
		active.ToolCalls = make(map[string]*dto.ContentPart)
	}

	h.cbMu.RLock()
	onEnqueued := h.onTaskEnqueued
	dbClaimer := h.dbTaskClaimer
	relay := h.relay
	h.cbMu.RUnlock()
	if onEnqueued != nil {
		onEnqueued(active)
	}

	h.mu.Lock()
	localOnline := len(h.byRuntime[active.Task.RuntimeID]) > 0
	if dbClaimer == nil || localOnline {
		dup := false
		for _, existing := range h.pending[active.Task.RuntimeID] {
			if existing != nil && existing.Task.TaskID == active.Task.TaskID {
				dup = true
				break
			}
		}
		if !dup {
			h.pending[active.Task.RuntimeID] = append(h.pending[active.Task.RuntimeID], active)
		}
	} else if active.OnTerminal != nil {
		// Cross-node enqueue with DB task store: avoid leaking full task into local h.pending,
		// and track only the OnTerminal waiter until SignalTaskFinished arrives.
		h.termWaiters[active.Task.TaskID] = active
	}
	h.mu.Unlock()

	if frame, err := marshalWSMessage(EventDaemonTaskAvailable, TaskAvailablePayload{
		RuntimeID: active.Task.RuntimeID,
		TaskID:    active.Task.TaskID,
	}); err == nil {
		h.sendToRuntime(active.Task.RuntimeID, frame)
		DefaultMetrics.WakeupsSentTotal.Add(1)
	}
	if relay != nil {
		relay.PublishDaemonSignal(cluster.DaemonSignal{
			Kind:      cluster.SignalTaskAvailable,
			RuntimeID: active.Task.RuntimeID,
			TaskID:    active.Task.TaskID,
		})
	}
}

// EnqueueTaskIfOnline atomically checks runtime connectivity (local or cluster liveness)
// and enqueues active only when online.
func (h *Hub) EnqueueTaskIfOnline(active *ActiveTask) bool {
	if h == nil || active == nil || active.Task.RuntimeID == "" || active.Task.TaskID == "" {
		return false
	}
	if active.ToolCalls == nil {
		active.ToolCalls = make(map[string]*dto.ContentPart)
	}

	h.mu.RLock()
	localOnline := len(h.byRuntime[active.Task.RuntimeID]) > 0
	h.mu.RUnlock()
	if !localOnline && !h.isRuntimeAliveCluster(active.Task.RuntimeID) {
		return false
	}

	h.cbMu.RLock()
	onEnqueued := h.onTaskEnqueued
	dbClaimer := h.dbTaskClaimer
	relay := h.relay
	h.cbMu.RUnlock()
	if onEnqueued != nil {
		onEnqueued(active)
	}

	h.mu.Lock()
	if dbClaimer == nil || len(h.byRuntime[active.Task.RuntimeID]) > 0 {
		dup := false
		for _, existing := range h.pending[active.Task.RuntimeID] {
			if existing != nil && existing.Task.TaskID == active.Task.TaskID {
				dup = true
				break
			}
		}
		if !dup {
			h.pending[active.Task.RuntimeID] = append(h.pending[active.Task.RuntimeID], active)
		}
	} else if active.OnTerminal != nil {
		h.termWaiters[active.Task.TaskID] = active
	}
	h.mu.Unlock()

	if frame, err := marshalWSMessage(EventDaemonTaskAvailable, TaskAvailablePayload{
		RuntimeID: active.Task.RuntimeID,
		TaskID:    active.Task.TaskID,
	}); err == nil {
		h.sendToRuntime(active.Task.RuntimeID, frame)
		DefaultMetrics.WakeupsSentTotal.Add(1)
	}
	if relay != nil {
		relay.PublishDaemonSignal(cluster.DaemonSignal{
			Kind:      cluster.SignalTaskAvailable,
			RuntimeID: active.Task.RuntimeID,
			TaskID:    active.Task.TaskID,
		})
	}
	return true
}

func (h *Hub) isGroupAgentRunningLocked(key groupAgentKey) bool {
	for _, t := range h.running {
		if t == nil {
			continue
		}
		if rk, ok := taskGroupAgentKey(t.Task); ok && rk == key {
			return true
		}
	}
	return false
}

func (h *Hub) runningCountForAgentLocked(agentID string) int {
	aid := strings.TrimSpace(agentID)
	if aid == "" {
		return 0
	}
	count := 0
	for _, t := range h.running {
		if t != nil && strings.TrimSpace(t.Task.AgentID) == aid {
			count++
		}
	}
	return count
}

func (h *Hub) isTaskClaimableLocked(candidate *ActiveTask) bool {
	if candidate == nil {
		return false
	}
	if key, ok := taskGroupAgentKey(candidate.Task); ok && h.isGroupAgentRunningLocked(key) {
		return false
	}
	if limit := candidate.Task.AgentConfig.MaxConcurrentTasks; limit > 0 {
		if h.runningCountForAgentLocked(candidate.Task.AgentID) >= limit {
			return false
		}
	}
	return true
}

func (h *Hub) ClaimNextTask(userID, runtimeID string) (*DaemonTask, bool) {
	return h.ClaimNextTaskWithScopeContext(context.Background(), userID, runtimeID, "")
}

func (h *Hub) ClaimNextTaskWithScope(userID, runtimeID, workspaceScope string) (*DaemonTask, bool) {
	return h.ClaimNextTaskWithScopeContext(context.Background(), userID, runtimeID, workspaceScope)
}

func (h *Hub) ClaimNextTaskWithScopeContext(ctx context.Context, userID, runtimeID, workspaceScope string) (*DaemonTask, bool) {
	if h == nil {
		return nil, false
	}
	if ctx == nil {
		ctx = context.Background()
	}
	userID = strings.TrimSpace(userID)
	runtimeID = strings.TrimSpace(runtimeID)
	workspaceScope = strings.TrimSpace(workspaceScope)
	if userID == "" || runtimeID == "" {
		return nil, false
	}
	DefaultMetrics.ClaimsTotal.Add(1)

	h.cbMu.RLock()
	dbClaimer := h.dbTaskClaimer
	resolver := h.dbRuntimeResolver
	loader := h.loadQueuedTasks
	persistedClaimer := h.claimPersistedTask
	onClaimed := h.onTaskClaimed
	tokenMinter := h.mintTaskToken
	h.cbMu.RUnlock()

	h.mu.RLock()
	owner := h.runtimeOwner[runtimeID]
	h.mu.RUnlock()
	bootID := h.RuntimeBootID(runtimeID)

	if owner != userID && resolver != nil {
		if info, found := resolver("", runtimeID); found {
			if owner == "" && strings.TrimSpace(info.OwnerUserID) == userID {
				owner = userID
				h.mu.Lock()
				h.runtimeOwner[runtimeID] = userID
				h.mu.Unlock()
			}
			if b := strings.TrimSpace(info.BootID); b != "" {
				bootID = b
			}
		}
	}
	if owner != userID {
		return nil, false
	}

	var active *ActiveTask
	claimedFromDB := false

	// Primary cluster-authoritative path: Postgres FOR UPDATE SKIP LOCKED claim.
	if dbClaimer != nil {
		if claimed, ok := dbClaimer(ctx, userID, runtimeID, bootID, workspaceScope); ok && claimed != nil {
			active = claimed
			claimedFromDB = true
			// Pop matching local pending/waiter entry (if present on this node) and preserve its OnTerminal waiter.
			h.mu.Lock()
			if waiter, ok := h.termWaiters[claimed.Task.TaskID]; ok {
				if claimed.OnTerminal == nil && waiter != nil && waiter.OnTerminal != nil {
					claimed.OnTerminal = waiter.OnTerminal
				}
				delete(h.termWaiters, claimed.Task.TaskID)
			}
			if q := h.pending[runtimeID]; len(q) > 0 {
				for i, item := range q {
					if item != nil && item.Task.TaskID == claimed.Task.TaskID {
						if claimed.OnTerminal == nil && item.OnTerminal != nil {
							claimed.OnTerminal = item.OnTerminal
						}
						if len(q) == 1 {
							delete(h.pending, runtimeID)
						} else {
							next := make([]*ActiveTask, 0, len(q)-1)
							next = append(next, q[:i]...)
							next = append(next, q[i+1:]...)
							h.pending[runtimeID] = next
						}
						break
					}
				}
			}
			h.mu.Unlock()
		}
	}

	// Fallback for standalone unit-test hubs without DB task claimer wired.
	if active == nil && dbClaimer == nil {
		h.mu.Lock()
		queue := h.pending[runtimeID]
		for len(queue) > 0 {
			claimIdx := -1
			for i, candidate := range queue {
				if workspaceScope != "" && strings.TrimSpace(candidate.Task.WorkspaceID) != workspaceScope {
					continue
				}
				if h.isTaskClaimableLocked(candidate) {
					claimIdx = i
					break
				}
			}
			if claimIdx < 0 {
				break
			}
			candidate := queue[claimIdx]
			if len(queue) == 1 {
				delete(h.pending, runtimeID)
				queue = nil
			} else {
				next := make([]*ActiveTask, 0, len(queue)-1)
				next = append(next, queue[:claimIdx]...)
				next = append(next, queue[claimIdx+1:]...)
				h.pending[runtimeID] = next
				queue = next
			}
			if persistedClaimer != nil {
				h.mu.Unlock()
				claimed := persistedClaimer(candidate.Task.TaskID, bootID)
				h.mu.Lock()
				if !claimed {
					queue = h.pending[runtimeID]
					continue
				}
			}
			active = candidate
			break
		}
		h.mu.Unlock()

		if active == nil && loader != nil {
			persisted := loader(runtimeID)
			for _, candidate := range persisted {
				if candidate == nil {
					continue
				}
				if candidate.OwnerUserID != "" && candidate.OwnerUserID != userID {
					continue
				}
				if workspaceScope != "" && strings.TrimSpace(candidate.Task.WorkspaceID) != workspaceScope {
					continue
				}
				h.mu.RLock()
				claimable := h.isTaskClaimableLocked(candidate)
				h.mu.RUnlock()
				if !claimable {
					continue
				}
				if persistedClaimer != nil && !persistedClaimer(candidate.Task.TaskID, bootID) {
					continue
				}
				active = candidate
				break
			}
		}
	}

	if active == nil {
		return nil, false
	}

	DefaultMetrics.ClaimHitsTotal.Add(1)
	if bootID != "" {
		active.Mu.Lock()
		if strings.TrimSpace(active.BootID) == "" {
			active.BootID = bootID
		}
		active.Mu.Unlock()
	}
	h.mu.Lock()
	h.running[active.Task.TaskID] = active
	taskCopy := cloneDaemonTask(active.Task)
	h.mu.Unlock()

	if tokenMinter != nil {
		if tok := strings.TrimSpace(tokenMinter(active)); tok != "" {
			taskCopy.TaskToken = tok
		}
	}
	if !claimedFromDB && onClaimed != nil {
		onClaimed(active)
	}
	return &taskCopy, true
}

// ClaimTasksBatchContext atomically recovers undelivered/expired dispatched tasks and claims
// up to maxTasks queued tasks across runtimeIDs owned by userID.
func (h *Hub) ClaimTasksBatchContext(
	ctx context.Context,
	userID string,
	runtimeIDs []string,
	workspaceScope string,
	maxTasks int,
	heldTaskIDs []string,
	includeRecovery bool,
) []*DaemonTask {
	if h == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	userID = strings.TrimSpace(userID)
	workspaceScope = strings.TrimSpace(workspaceScope)
	if userID == "" || len(runtimeIDs) == 0 {
		return nil
	}
	if maxTasks <= 0 {
		maxTasks = 1
	}
	if maxTasks > 32 {
		maxTasks = 32
	}

	h.cbMu.RLock()
	batchClaimer := h.dbBatchTaskClaimer
	resolver := h.dbRuntimeResolver
	tokenMinter := h.mintTaskToken
	h.cbMu.RUnlock()

	ownedRuntimes := make([]string, 0, len(runtimeIDs))
	seenRT := make(map[string]struct{}, len(runtimeIDs))
	bootID := ""
	for _, rawRT := range runtimeIDs {
		rt := strings.TrimSpace(rawRT)
		if rt == "" {
			continue
		}
		if _, dup := seenRT[rt]; dup {
			continue
		}
		seenRT[rt] = struct{}{}

		h.mu.RLock()
		owner := h.runtimeOwner[rt]
		h.mu.RUnlock()
		rtBoot := h.RuntimeBootID(rt)
		if owner != userID && resolver != nil {
			if info, found := resolver("", rt); found {
				if owner == "" && strings.TrimSpace(info.OwnerUserID) == userID {
					owner = userID
					h.mu.Lock()
					h.runtimeOwner[rt] = userID
					h.mu.Unlock()
				}
				if b := strings.TrimSpace(info.BootID); b != "" {
					rtBoot = b
				}
			}
		}
		if owner != userID {
			continue
		}
		ownedRuntimes = append(ownedRuntimes, rt)
		if bootID == "" && rtBoot != "" {
			bootID = rtBoot
		}
	}
	if len(ownedRuntimes) == 0 {
		return nil
	}

	// Fallback for unit-test hubs without DB batch claimer wired.
	if batchClaimer == nil {
		var out []*DaemonTask
		for _, rt := range ownedRuntimes {
			for len(out) < maxTasks {
				task, ok := h.ClaimNextTaskWithScopeContext(ctx, userID, rt, workspaceScope)
				if !ok || task == nil {
					break
				}
				out = append(out, task)
			}
			if len(out) >= maxTasks {
				break
			}
		}
		return out
	}

	DefaultMetrics.ClaimsTotal.Add(1)
	actives := batchClaimer(ctx, userID, ownedRuntimes, bootID, workspaceScope, maxTasks, heldTaskIDs, includeRecovery)
	if len(actives) == 0 {
		return nil
	}

	out := make([]*DaemonTask, 0, len(actives))
	for _, active := range actives {
		if active == nil || strings.TrimSpace(active.Task.TaskID) == "" {
			continue
		}
		DefaultMetrics.ClaimHitsTotal.Add(1)
		// Preserve local OnTerminal waiter & clean up local pending entry if present.
		h.mu.Lock()
		if waiter, ok := h.termWaiters[active.Task.TaskID]; ok {
			if active.OnTerminal == nil && waiter != nil && waiter.OnTerminal != nil {
				active.OnTerminal = waiter.OnTerminal
			}
			delete(h.termWaiters, active.Task.TaskID)
		}
		if q := h.pending[active.Task.RuntimeID]; len(q) > 0 {
			for i, item := range q {
				if item != nil && item.Task.TaskID == active.Task.TaskID {
					if active.OnTerminal == nil && item.OnTerminal != nil {
						active.OnTerminal = item.OnTerminal
					}
					if len(q) == 1 {
						delete(h.pending, active.Task.RuntimeID)
					} else {
						next := make([]*ActiveTask, 0, len(q)-1)
						next = append(next, q[:i]...)
						next = append(next, q[i+1:]...)
						h.pending[active.Task.RuntimeID] = next
					}
					break
				}
			}
		}
		if bootID != "" {
			active.Mu.Lock()
			if strings.TrimSpace(active.BootID) == "" {
				active.BootID = bootID
			}
			active.Mu.Unlock()
		}
		h.running[active.Task.TaskID] = active
		taskCopy := cloneDaemonTask(active.Task)
		h.mu.Unlock()

		if tokenMinter != nil {
			if tok := strings.TrimSpace(tokenMinter(active)); tok != "" {
				taskCopy.TaskToken = tok
			}
		}
		out = append(out, &taskCopy)
	}
	return out
}

type cancelledTaskEntry struct {
	taskID           string
	runtimeID        string
	cancelledPending *ActiveTask
	cancelledRunning *ActiveTask
}

func (h *Hub) cancelMatchingLocked(match func(t *ActiveTask) bool) []cancelledTaskEntry {
	var entries []cancelledTaskEntry
	for taskID, active := range h.running {
		if active != nil && match(active) {
			active.Mu.Lock()
			active.CancelRequested = true
			active.Mu.Unlock()
			entries = append(entries, cancelledTaskEntry{
				taskID:           taskID,
				runtimeID:        active.Task.RuntimeID,
				cancelledRunning: active,
			})
		}
	}
	for rt, queue := range h.pending {
		var remaining []*ActiveTask
		removed := false
		for _, t := range queue {
			if t != nil && match(t) {
				entries = append(entries, cancelledTaskEntry{
					taskID:           t.Task.TaskID,
					runtimeID:        rt,
					cancelledPending: t,
				})
				removed = true
			} else {
				remaining = append(remaining, t)
			}
		}
		if removed {
			if len(remaining) == 0 {
				delete(h.pending, rt)
			} else {
				h.pending[rt] = remaining
			}
		}
	}
	slices.SortFunc(entries, func(a, b cancelledTaskEntry) int {
		return cmp.Compare(a.taskID, b.taskID)
	})
	return entries
}

func (h *Hub) dispatchCancelledEntries(entries []cancelledTaskEntry, dbHandled map[string]struct{}, dbRunning map[string]struct{}) {
	if len(entries) == 0 {
		return
	}
	h.cbMu.RLock()
	relay := h.relay
	onRunningCancel := h.onRunningCancel
	onPendingCancel := h.onPendingCancel
	h.cbMu.RUnlock()

	for _, e := range entries {
		_, alreadyHandledInDB := dbHandled[e.taskID]
		if e.cancelledRunning != nil && onRunningCancel != nil && !alreadyHandledInDB {
			onRunningCancel(e.cancelledRunning)
		}
		if e.runtimeID != "" {
			if frame, err := marshalWSMessage(EventDaemonTaskCancel, TaskCancelPayload{
				RuntimeID: e.runtimeID,
				TaskID:    e.taskID,
			}); err == nil {
				h.sendToRuntime(e.runtimeID, frame)
				DefaultMetrics.CancelsSentTotal.Add(1)
			}
			if relay != nil {
				relay.PublishDaemonSignal(cluster.DaemonSignal{
					Kind:      cluster.SignalTaskCancel,
					RuntimeID: e.runtimeID,
					TaskID:    e.taskID,
				})
			}
		}
	}
	for _, e := range entries {
		if e.cancelledPending == nil {
			continue
		}
		// If DB reports this task was already claimed/running on another node, do NOT
		// treat the stale local pending copy as an immediately cancelled pending task.
		if _, isRunningInCluster := dbRunning[e.taskID]; isRunningInCluster {
			continue
		}
		if _, alreadyHandledInDB := dbHandled[e.taskID]; !alreadyHandledInDB && onPendingCancel != nil {
			onPendingCancel(e.cancelledPending)
		}
		e.cancelledPending.NotifyTerminal("failed", e.cancelledPending.Task.MessageID, "任务已取消")
	}
}

func (h *Hub) dispatchDBCancelTargets(localHandled map[string]struct{}, relayTargets []CancelRelayTarget) {
	if len(relayTargets) == 0 {
		return
	}
	h.cbMu.RLock()
	relay := h.relay
	h.cbMu.RUnlock()
	for _, target := range relayTargets {
		tid := strings.TrimSpace(target.TaskID)
		rt := strings.TrimSpace(target.RuntimeID)
		if tid == "" || rt == "" {
			continue
		}
		if _, done := localHandled[tid]; done {
			continue
		}
		if frame, err := marshalWSMessage(EventDaemonTaskCancel, TaskCancelPayload{
			RuntimeID: rt,
			TaskID:    tid,
		}); err == nil {
			h.sendToRuntime(rt, frame)
			DefaultMetrics.CancelsSentTotal.Add(1)
		}
		if relay != nil {
			relay.PublishDaemonSignal(cluster.DaemonSignal{
				Kind:      cluster.SignalTaskCancel,
				RuntimeID: rt,
				TaskID:    tid,
			})
		}
	}
}

// CancelGroupAgentTask cancels all running and pending tasks for (groupID, agentID).
func (h *Hub) CancelGroupAgentTask(groupID, agentID string) (string, bool) {
	return h.CancelGroupAgentTaskByActor(groupID, agentID, "")
}

// CancelGroupAgentTaskByActor cancels all local and cluster tasks for (groupID, agentID),
// recording cancelledByID in the database audit trail.
func (h *Hub) CancelGroupAgentTaskByActor(groupID, agentID, cancelledByID string) (string, bool) {
	if h == nil {
		return "", false
	}
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	if groupID == "" || agentID == "" {
		return "", false
	}

	h.cbMu.RLock()
	dbCanceller := h.dbGroupCanceller
	h.cbMu.RUnlock()
	var (
		dbCancelledIDs []string
		relayTargets   []CancelRelayTarget
	)
	dbHandled := make(map[string]struct{})
	dbRunning := make(map[string]struct{})
	if dbCanceller != nil {
		dbCancelledIDs, relayTargets = dbCanceller(groupID, agentID, strings.TrimSpace(cancelledByID))
		for _, id := range dbCancelledIDs {
			dbHandled[id] = struct{}{}
		}
		for _, rt := range relayTargets {
			dbRunning[rt.TaskID] = struct{}{}
		}
	}

	h.mu.Lock()
	entries := h.cancelMatchingLocked(func(t *ActiveTask) bool {
		return strings.TrimSpace(t.Task.GroupID) == groupID && strings.TrimSpace(t.Task.AgentID) == agentID
	})
	h.mu.Unlock()

	localHandled := make(map[string]struct{}, len(entries))
	for _, e := range entries {
		localHandled[e.taskID] = struct{}{}
	}
	h.dispatchCancelledEntries(entries, dbHandled, dbRunning)
	h.dispatchDBCancelTargets(localHandled, relayTargets)

	if len(entries) > 0 {
		return entries[0].taskID, true
	}
	if len(dbCancelledIDs) > 0 {
		return dbCancelledIDs[0], true
	}
	return "", false
}

// CancelGroupTask cancels all active/pending tasks across all agents in groupID.
func (h *Hub) CancelGroupTask(groupID string) (string, bool) {
	return h.CancelGroupTaskByActor(groupID, "")
}

// CancelGroupTaskByActor cancels all local and cluster tasks in groupID,
// recording cancelledByID in the database audit trail.
func (h *Hub) CancelGroupTaskByActor(groupID, cancelledByID string) (string, bool) {
	if h == nil {
		return "", false
	}
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return "", false
	}

	h.cbMu.RLock()
	dbCanceller := h.dbGroupCanceller
	h.cbMu.RUnlock()
	var (
		dbCancelledIDs []string
		relayTargets   []CancelRelayTarget
	)
	dbHandled := make(map[string]struct{})
	dbRunning := make(map[string]struct{})
	if dbCanceller != nil {
		dbCancelledIDs, relayTargets = dbCanceller(groupID, "", strings.TrimSpace(cancelledByID))
		for _, id := range dbCancelledIDs {
			dbHandled[id] = struct{}{}
		}
		for _, rt := range relayTargets {
			dbRunning[rt.TaskID] = struct{}{}
		}
	}

	h.mu.Lock()
	entries := h.cancelMatchingLocked(func(t *ActiveTask) bool {
		return strings.TrimSpace(t.Task.GroupID) == groupID
	})
	h.mu.Unlock()

	localHandled := make(map[string]struct{}, len(entries))
	for _, e := range entries {
		localHandled[e.taskID] = struct{}{}
	}
	h.dispatchCancelledEntries(entries, dbHandled, dbRunning)
	h.dispatchDBCancelTargets(localHandled, relayTargets)

	if len(entries) > 0 {
		return entries[0].taskID, true
	}
	if len(dbCancelledIDs) > 0 {
		return dbCancelledIDs[0], true
	}
	return "", false
}

func (h *Hub) GetRunningTask(taskID string) (*ActiveTask, bool) {
	if h == nil || strings.TrimSpace(taskID) == "" {
		return nil, false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	active, ok := h.running[taskID]
	return active, ok
}

func (h *Hub) FinishTask(taskID string) (*ActiveTask, bool) {
	if h == nil || strings.TrimSpace(taskID) == "" {
		return nil, false
	}
	h.mu.Lock()
	active, ok := h.running[taskID]
	if !ok {
		h.mu.Unlock()
		return nil, false
	}
	delete(h.running, taskID)

	type wakeupEntry struct {
		runtimeID string
		taskID    string
	}
	var wakeups []wakeupEntry

	rt := active.Task.RuntimeID
	finishedAgentID := strings.TrimSpace(active.Task.AgentID)
	if rt != "" {
		for _, pendingTask := range h.pending[rt] {
			if h.isTaskClaimableLocked(pendingTask) {
				wakeups = append(wakeups, wakeupEntry{
					runtimeID: rt,
					taskID:    pendingTask.Task.TaskID,
				})
				break
			}
		}
	}
	if finishedAgentID != "" {
		otherRuntimes := make([]string, 0)
		for pendingRT := range h.pending {
			if pendingRT != rt {
				otherRuntimes = append(otherRuntimes, pendingRT)
			}
		}
		slices.Sort(otherRuntimes)
		for _, pendingRT := range otherRuntimes {
			for _, pendingTask := range h.pending[pendingRT] {
				if pendingTask == nil || strings.TrimSpace(pendingTask.Task.AgentID) != finishedAgentID {
					continue
				}
				if h.isTaskClaimableLocked(pendingTask) {
					wakeups = append(wakeups, wakeupEntry{
						runtimeID: pendingRT,
						taskID:    pendingTask.Task.TaskID,
					})
					break
				}
			}
		}
	}
	h.mu.Unlock()

	for _, w := range wakeups {
		if frame, err := marshalWSMessage(EventDaemonTaskAvailable, TaskAvailablePayload{
			RuntimeID: w.runtimeID,
			TaskID:    w.taskID,
		}); err == nil {
			h.sendToRuntime(w.runtimeID, frame)
		}
	}
	return active, true
}

func (h *Hub) sendToRuntime(runtimeID string, frame []byte) {
	h.mu.RLock()
	conns := make([]*Conn, 0, len(h.byRuntime[runtimeID]))
	for c := range h.byRuntime[runtimeID] {
		conns = append(conns, c)
	}
	h.mu.RUnlock()

	var slow []*Conn
	for _, c := range conns {
		if !c.trySend(frame) {
			slow = append(slow, c)
		}
	}
	for _, c := range slow {
		c.cancel()
		h.unregister(c)
		_ = c.conn.Close()
	}
}

func (c *Conn) readPump() {
	defer func() {
		c.cancel()
		c.hub.unregister(c)
		_ = c.conn.Close()
	}()

	c.conn.SetReadLimit(maxReadBytes)
	_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
	c.conn.SetPongHandler(func(string) error {
		return c.conn.SetReadDeadline(time.Now().Add(pongWait))
	})

	for {
		_, raw, err := c.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseNormalClosure) {
				slog.Debug("daemon websocket read error", "error", err, "daemon_id", c.daemonID)
			}
			return
		}
		_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
		c.handleFrame(raw)
	}
}

func (c *Conn) writePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		_ = c.conn.Close()
	}()

	for {
		select {
		case msg, ok := <-c.send:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				_ = c.conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}
			if err := c.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
				slog.Debug("daemon websocket write error", "error", err, "daemon_id", c.daemonID)
				return
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

func (c *Conn) handleFrame(raw []byte) {
	var msg WSMessage
	if err := json.Unmarshal(raw, &msg); err != nil {
		slog.Debug("daemon websocket invalid frame", "error", err, "daemon_id", c.daemonID)
		return
	}
	switch msg.Type {
	case EventDaemonHeartbeat:
		c.handleHeartbeat(msg.Payload)
	case EventDaemonRPCRequest:
		c.handleRPCRequest(msg.Payload)
	default:
		// Ignore unknown message types for forward compatibility.
	}
}

func (c *Conn) isAuthStillValid(ctx context.Context) bool {
	if c == nil || c.hub == nil {
		return false
	}
	if (c.auth.Kind != "daemon" && c.auth.Kind != "pat") || c.auth.TokenHash == "" {
		return true
	}
	c.hub.cbMu.RLock()
	checker := c.hub.connAuthChecker
	c.hub.cbMu.RUnlock()
	if checker == nil {
		return true
	}
	chkCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return checker(chkCtx, c.userID, c.auth)
}

func (c *Conn) closeAuthRevoked() {
	c.cancel()
	c.hub.unregister(c)
	_ = c.conn.Close()
}

func (c *Conn) handleHeartbeat(raw json.RawMessage) {
	if !c.isAuthStillValid(c.ctx) {
		slog.Warn("daemon websocket credential revoked or expired on heartbeat; closing connection", "daemon_id", c.daemonID, "user_id", c.userID)
		c.closeAuthRevoked()
		return
	}
	var req HeartbeatPayload
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &req); err != nil {
			slog.Debug("daemon websocket invalid heartbeat payload", "error", err, "daemon_id", c.daemonID)
			return
		}
	}
	daemonID := strings.TrimSpace(req.DaemonID)
	if daemonID == "" {
		daemonID = c.daemonID
	}
	ackRuntimes := make([]string, 0, len(c.runtimeIDs))
	if len(req.RuntimeIDs) == 0 {
		ackRuntimes = append(ackRuntimes, c.runtimeIDs...)
	} else {
		for _, rt := range req.RuntimeIDs {
			rt = strings.TrimSpace(rt)
			if c.allowsRuntime(rt) {
				ackRuntimes = append(ackRuntimes, rt)
			}
		}
	}
	if len(ackRuntimes) > 0 {
		c.hub.markRuntimesAlive(c.userID, daemonID, c.connID, ackRuntimes)
	}
	frame, err := marshalWSMessage(EventDaemonHeartbeatAck, HeartbeatAckPayload{
		DaemonID:   daemonID,
		Status:     "ok",
		RuntimeIDs: ackRuntimes,
	})
	if err != nil {
		return
	}
	c.trySend(frame)
}

type rpcClaimBody struct {
	RuntimeID          string   `json:"runtimeId"`
	RuntimeIDs         []string `json:"runtimeIds"`
	MaxTasks           int      `json:"maxTasks"`
	HeldTaskIDs        []string `json:"heldTaskIds"`
	RecoverUndelivered bool     `json:"recoverUndelivered"`
}

func (c *Conn) handleRPCRequest(raw json.RawMessage) {
	var req RPCRequestPayload
	if err := json.Unmarshal(raw, &req); err != nil || strings.TrimSpace(req.RequestID) == "" {
		slog.Debug("daemon websocket invalid rpc request", "error", err, "daemon_id", c.daemonID)
		return
	}
	select {
	case c.rpcSem <- struct{}{}:
	default:
		c.sendRPCResponse(req.RequestID, http.StatusTooManyRequests, nil, "too many in-flight rpc requests")
		return
	}
	timeout := 15 * time.Second
	if req.TimeoutMs > 0 {
		ms := req.TimeoutMs
		if ms < 1000 {
			ms = 1000
		} else if ms > 30000 {
			ms = 30000
		}
		timeout = time.Duration(ms) * time.Millisecond
	}
	go func() {
		defer func() { <-c.rpcSem }()
		rpcCtx, cancel := context.WithTimeout(c.ctx, timeout)
		defer cancel()
		select {
		case <-rpcCtx.Done():
			return
		default:
		}
		switch req.Method {
		case "tasks.claim":
			if !c.isAuthStillValid(rpcCtx) {
				slog.Warn("daemon websocket credential revoked or expired on tasks.claim; closing connection", "daemon_id", c.daemonID, "user_id", c.userID)
				c.sendRPCResponse(req.RequestID, http.StatusUnauthorized, nil, "token revoked or expired")
				c.closeAuthRevoked()
				return
			}
			var body rpcClaimBody
			if err := json.Unmarshal(req.Body, &body); err != nil {
				c.sendRPCResponse(req.RequestID, http.StatusBadRequest, nil, "invalid request body")
				return
			}
			if len(body.HeldTaskIDs) > 4096 {
				c.sendRPCResponse(req.RequestID, http.StatusBadRequest, nil, "heldTaskIds exceeds maximum of 4096")
				return
			}
			runtimeIDs := make([]string, 0, len(body.RuntimeIDs)+1)
			seen := make(map[string]struct{}, len(body.RuntimeIDs)+1)
			for _, rawRT := range body.RuntimeIDs {
				if rt := strings.TrimSpace(rawRT); rt != "" {
					if _, dup := seen[rt]; !dup {
						seen[rt] = struct{}{}
						runtimeIDs = append(runtimeIDs, rt)
					}
				}
			}
			if rt := strings.TrimSpace(body.RuntimeID); rt != "" {
				if _, dup := seen[rt]; !dup {
					seen[rt] = struct{}{}
					runtimeIDs = append(runtimeIDs, rt)
				}
			}
			if len(runtimeIDs) == 0 {
				c.sendRPCResponse(req.RequestID, http.StatusBadRequest, nil, "runtimeId or runtimeIds is required")
				return
			}
			for _, rt := range runtimeIDs {
				if !c.allowsRuntime(rt) {
					c.sendRPCResponse(req.RequestID, http.StatusForbidden, nil, "unauthorized runtime")
					return
				}
			}
			maxTasks := body.MaxTasks
			if maxTasks <= 0 {
				if len(body.RuntimeIDs) > 0 || body.RecoverUndelivered {
					maxTasks = len(runtimeIDs)
					if maxTasks < 1 {
						maxTasks = 1
					}
				} else {
					maxTasks = 1
				}
			}
			if maxTasks > 32 {
				maxTasks = 32
			}
			// Run claim synchronously under rpcCtx so semaphore stays bounded and timeout cancels DB claim.
			tasks := c.hub.ClaimTasksBatchContext(rpcCtx, c.userID, runtimeIDs, c.workspaceScope, maxTasks, body.HeldTaskIDs, body.RecoverUndelivered)
			if rpcCtx.Err() != nil {
				if c.ctx.Err() == nil {
					DefaultMetrics.RPCTimeoutsTotal.Add(1)
					c.sendRPCResponse(req.RequestID, http.StatusGatewayTimeout, nil, "rpc request timeout")
				}
				return
			}
			var first *DaemonTask
			if len(tasks) > 0 {
				first = tasks[0]
			}
			c.sendRPCResponse(req.RequestID, http.StatusOK, map[string]any{
				"task":  first,
				"tasks": tasks,
			}, "")
		default:
			c.sendRPCResponse(req.RequestID, http.StatusNotFound, nil, "unknown rpc method: "+req.Method)
		}
	}()
}

func (c *Conn) sendRPCResponse(requestID string, status int, body any, errMsg string) {
	frame, err := marshalWSMessage(EventDaemonRPCResponse, RPCResponsePayload{
		RequestID: requestID,
		Status:    status,
		Body:      body,
		Error:     errMsg,
	})
	if err != nil {
		return
	}
	c.trySend(frame)
}

func marshalWSMessage(msgType string, payload any) ([]byte, error) {
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	return json.Marshal(WSMessage{
		Type:    msgType,
		Payload: rawPayload,
	})
}

func cloneDaemonTask(t DaemonTask) DaemonTask {
	t.History = slices.Clone(t.History)
	t.Attachments = slices.Clone(t.Attachments)
	t.KnowledgeFiles = slices.Clone(t.KnowledgeFiles)
	t.AgentConfig.CustomArgs = slices.Clone(t.AgentConfig.CustomArgs)
	t.AgentConfig.CustomEnv = maps.Clone(t.AgentConfig.CustomEnv)
	return t
}
