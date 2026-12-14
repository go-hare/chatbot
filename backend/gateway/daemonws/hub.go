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
	maxReadBytes              = 64 * 1024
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

// Conn wraps one connected daemon WebSocket with serialized writes via writePump.
type Conn struct {
	hub        *Hub
	conn       *websocket.Conn
	userID     string
	daemonID   string
	runtimeIDs []string
	runtimes   map[string]struct{}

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

// Hub manages daemon WebSocket connections, agent->runtime bindings, and task queues.
type Hub struct {
	mu           sync.RWMutex
	conns        map[*Conn]struct{}
	byRuntime    map[string]map[*Conn]struct{}
	agentRuntime map[string]runtimeBinding // agentID -> runtimeBinding
	runtimeOwner map[string]string          // runtimeID -> ownerUserID
	runtimeBoot  map[string]string          // runtimeID -> latest daemon process bootID
	runtimeCaps  map[string]map[string]bool // runtimeID -> advertised capabilities

	pending            map[string][]*ActiveTask // runtimeID -> FIFO queue
	running            map[string]*ActiveTask   // taskID -> ActiveTask
	runningOrphanGrace time.Duration
	orphanTimers       map[string]*time.Timer // runtimeID -> pending grace timer
	orphanGen          map[string]uint64      // runtimeID -> monotonic timer generation

	cbMu               sync.RWMutex
	relay              cluster.Relay
	liveness           cluster.LivenessStore
	onTaskEnqueued     func(active *ActiveTask)
	onTaskClaimed      func(active *ActiveTask)
	onRunningCancel    func(active *ActiveTask)
	loadQueuedTasks    func(runtimeID string) []*ActiveTask
	claimPersistedTask func(taskID, bootID string) bool
	mintTaskToken      func(active *ActiveTask) string
	onDisconnect       func(orphaned []*ActiveTask)
	onPendingCancel    func(cancelled *ActiveTask)
	onRuntimeOnline    func(ownerID, agentID, runtimeID string)
	onRuntimeOffline   func(ownerID, agentID, runtimeID string)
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

// RuntimeBootID returns the latest process bootID recorded for runtimeID.
func (h *Hub) RuntimeBootID(runtimeID string) string {
	if h == nil {
		return ""
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.runtimeBoot[strings.TrimSpace(runtimeID)]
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

// RuntimeSupports reports whether runtimeID advertised the given capability.
func (h *Hub) RuntimeSupports(runtimeID, capability string) bool {
	if h == nil {
		return false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.runtimeCaps[strings.TrimSpace(runtimeID)][strings.TrimSpace(capability)]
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
// belonging to runtimeIDs that were started by a different (dead) daemon bootID.
func (h *Hub) EvictRunningTasksForOldBoot(runtimeIDs []string, newBootID string) []*ActiveTask {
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
	var evicted []*ActiveTask
	h.mu.Lock()
	for taskID, t := range h.running {
		if _, match := rtSet[t.Task.RuntimeID]; !match {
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

func (h *Hub) SetTaskTokenMinter(fn func(active *ActiveTask) string) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.mintTaskToken = fn
	h.cbMu.Unlock()
}

// HandleRemoteSignal delivers a daemon wakeup/cancel/supplement signal relayed
// from a peer gateway node to any matching local WebSocket connections.
func (h *Hub) HandleRemoteSignal(sig cluster.DaemonSignal) {
	if h == nil || strings.TrimSpace(sig.RuntimeID) == "" {
		return
	}
	switch sig.Kind {
	case cluster.SignalTaskAvailable:
		if frame, err := marshalWSMessage(EventDaemonTaskAvailable, TaskAvailablePayload{
			RuntimeID: sig.RuntimeID,
			TaskID:    sig.TaskID,
		}); err == nil {
			h.sendToRuntime(sig.RuntimeID, frame)
		}
	case cluster.SignalTaskCancel:
		if frame, err := marshalWSMessage(EventDaemonTaskCancel, TaskCancelPayload{
			RuntimeID: sig.RuntimeID,
			TaskID:    sig.TaskID,
		}); err == nil {
			h.sendToRuntime(sig.RuntimeID, frame)
		}
	case cluster.SignalTaskSupplementAvailable:
		if frame, err := marshalWSMessage(EventDaemonTaskSupplementAvailable, TaskSupplementAvailablePayload{
			RuntimeID:    sig.RuntimeID,
			TaskID:       sig.TaskID,
			SupplementID: sig.SupplementID,
		}); err == nil {
			h.sendToRuntime(sig.RuntimeID, frame)
		}
	}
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
// task for (groupID, agentID) if one exists locally.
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
	defer h.mu.RUnlock()
	for _, t := range h.running {
		if t != nil && strings.TrimSpace(t.Task.GroupID) == groupID && strings.TrimSpace(t.Task.AgentID) == agentID {
			t.Mu.Lock()
			ok := !t.Done && !t.CancelRequested
			t.Mu.Unlock()
			if ok {
				return t, true
			}
		}
	}
	return nil, false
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

func (h *Hub) markRuntimesAlive(userID, daemonID string, runtimeIDs []string) {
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
		}, cluster.DefaultLivenessTTL)
	}
}

func (h *Hub) markRuntimesOffline(userID string, runtimeIDs []string) {
	if h == nil || len(runtimeIDs) == 0 {
		return
	}
	h.cbMu.RLock()
	liveness := h.liveness
	h.cbMu.RUnlock()
	if liveness == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	for _, rt := range runtimeIDs {
		_ = liveness.MarkOffline(ctx, rt, userID)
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
	h.agentRuntime[agentID] = runtimeBinding{
		RuntimeID: runtimeID,
		OwnerID:   ownerID,
		Platform:  platform,
	}
	if ownerID != "" {
		h.runtimeOwner[runtimeID] = ownerID
	}
	h.mu.Unlock()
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
	defer h.mu.RUnlock()
	owner, ok := h.runtimeOwner[runtimeID]
	if !ok || owner == "" {
		return "", false
	}
	return owner, true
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
	h.mu.RLock()
	binding, ok := h.agentRuntime[strings.TrimSpace(agentID)]
	localOnline := ok && binding.RuntimeID != "" && len(h.byRuntime[binding.RuntimeID]) > 0
	h.mu.RUnlock()
	if !ok || binding.RuntimeID == "" {
		return "", false
	}
	if localOnline || h.isRuntimeAliveCluster(binding.RuntimeID) {
		return binding.RuntimeID, true
	}
	return "", false
}

// ListOnlineAgents returns all agents currently backed by at least one live daemon WS connection,
// sorted deterministically by AgentID.
func (h *Hub) ListOnlineAgents() []OnlineAgentRef {
	out := make([]OnlineAgentRef, 0)
	if h == nil {
		return out
	}
	h.mu.RLock()
	defer h.mu.RUnlock()

	for agentID, binding := range h.agentRuntime {
		if binding.RuntimeID == "" || len(h.byRuntime[binding.RuntimeID]) == 0 {
			continue
		}
		ownerID := binding.OwnerID
		if ownerID == "" {
			ownerID = h.runtimeOwner[binding.RuntimeID]
		}
		out = append(out, OnlineAgentRef{
			AgentID:   agentID,
			OwnerID:   ownerID,
			RuntimeID: binding.RuntimeID,
		})
	}
	slices.SortFunc(out, func(a, b OnlineAgentRef) int {
		return cmp.Compare(a.AgentID, b.AgentID)
	})
	return out
}

// HasActiveGroupTask reports whether groupID currently has any running or pending daemon task across any agent.
func (h *Hub) HasActiveGroupTask(groupID string) bool {
	if h == nil {
		return false
	}
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return false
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

// HasActiveGroupAgentTask reports whether (groupID, agentID) currently has a running or pending daemon task.
func (h *Hub) HasActiveGroupAgentTask(groupID, agentID string) bool {
	if h == nil {
		return false
	}
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	if groupID == "" || agentID == "" {
		return false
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
				platform := meta.platform
				if platform == "" && cr.DaemonID != "" && strings.HasPrefix(cr.RuntimeID, cr.DaemonID+":") {
					platform = strings.TrimPrefix(cr.RuntimeID, cr.DaemonID+":")
				}
				out = append(out, OnlineRuntimeInfo{
					RuntimeID: cr.RuntimeID,
					AgentID:   meta.agentID,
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
	if h == nil || conn == nil {
		return
	}
	userID = strings.TrimSpace(userID)
	daemonID = strings.TrimSpace(daemonID)

	allowed := make([]string, 0, len(runtimeIDs))
	allowedSet := make(map[string]struct{}, len(runtimeIDs))

	h.mu.Lock()
	for _, raw := range runtimeIDs {
		rt := strings.TrimSpace(raw)
		if rt == "" {
			continue
		}
		if _, dup := allowedSet[rt]; dup {
			continue
		}
		if existingOwner := h.runtimeOwner[rt]; existingOwner != "" && existingOwner != userID {
			slog.Warn("daemon ws runtime owned by another user", "runtime_id", rt, "user_id", userID)
			continue
		}
		if userID != "" {
			h.runtimeOwner[rt] = userID
		}
		allowed = append(allowed, rt)
		allowedSet[rt] = struct{}{}
	}
	ctx, cancel := context.WithCancel(context.Background())
	c := &Conn{
		hub:        h,
		conn:       conn,
		userID:     userID,
		daemonID:   daemonID,
		runtimeIDs: allowed,
		runtimes:   allowedSet,
		ctx:        ctx,
		cancel:     cancel,
		send:       make(chan []byte, sendBufferSize),
		rpcSem:     make(chan struct{}, maxInFlightRPCPerClient),
	}
	type runtimeNotice struct {
		ownerID   string
		agentID   string
		runtimeID string
	}
	var onlineNotices []runtimeNotice

	h.conns[c] = struct{}{}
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

	h.markRuntimesAlive(userID, daemonID, allowed)

	// Wake newly connected daemon for any persisted queued tasks waiting in DB.
	h.cbMu.RLock()
	loader := h.loadQueuedTasks
	h.cbMu.RUnlock()
	if loader != nil && len(allowed) > 0 {
		go func(runtimes []string) {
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
		}(append([]string(nil), allowed...))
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
		h.markRuntimesOffline(c.userID, offlineRuntimes)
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
	relay := h.relay
	h.cbMu.RUnlock()
	if onEnqueued != nil {
		onEnqueued(active)
	}

	h.mu.Lock()
	h.pending[active.Task.RuntimeID] = append(h.pending[active.Task.RuntimeID], active)
	h.mu.Unlock()

	if frame, err := marshalWSMessage(EventDaemonTaskAvailable, TaskAvailablePayload{
		RuntimeID: active.Task.RuntimeID,
		TaskID:    active.Task.TaskID,
	}); err == nil {
		h.sendToRuntime(active.Task.RuntimeID, frame)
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
	relay := h.relay
	h.cbMu.RUnlock()
	if onEnqueued != nil {
		onEnqueued(active)
	}

	h.mu.Lock()
	h.pending[active.Task.RuntimeID] = append(h.pending[active.Task.RuntimeID], active)
	h.mu.Unlock()

	if frame, err := marshalWSMessage(EventDaemonTaskAvailable, TaskAvailablePayload{
		RuntimeID: active.Task.RuntimeID,
		TaskID:    active.Task.TaskID,
	}); err == nil {
		h.sendToRuntime(active.Task.RuntimeID, frame)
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
	if h == nil {
		return nil, false
	}
	userID = strings.TrimSpace(userID)
	runtimeID = strings.TrimSpace(runtimeID)
	if userID == "" || runtimeID == "" {
		return nil, false
	}

	h.cbMu.RLock()
	loader := h.loadQueuedTasks
	persistedClaimer := h.claimPersistedTask
	onClaimed := h.onTaskClaimed
	tokenMinter := h.mintTaskToken
	h.cbMu.RUnlock()

	h.mu.Lock()
	if h.runtimeOwner[runtimeID] != userID {
		h.mu.Unlock()
		return nil, false
	}
	bootID := strings.TrimSpace(h.runtimeBoot[runtimeID])
	queue := h.pending[runtimeID]
	var active *ActiveTask
	for len(queue) > 0 {
		claimIdx := -1
		for i, candidate := range queue {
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

	// Fallback: load persisted queued tasks from DB (e.g. after Gateway restart or cross-node enqueue).
	if active == nil && loader != nil {
		persisted := loader(runtimeID)
		for _, candidate := range persisted {
			if candidate == nil {
				continue
			}
			if candidate.OwnerUserID != "" && candidate.OwnerUserID != userID {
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
	if active == nil {
		return nil, false
	}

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
	if onClaimed != nil {
		onClaimed(active)
	}
	return &taskCopy, true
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

func (h *Hub) dispatchCancelledEntries(entries []cancelledTaskEntry) {
	if len(entries) == 0 {
		return
	}
	h.cbMu.RLock()
	relay := h.relay
	onRunningCancel := h.onRunningCancel
	onPendingCancel := h.onPendingCancel
	h.cbMu.RUnlock()

	for _, e := range entries {
		if e.cancelledRunning != nil && onRunningCancel != nil {
			onRunningCancel(e.cancelledRunning)
		}
		if e.runtimeID != "" {
			if frame, err := marshalWSMessage(EventDaemonTaskCancel, TaskCancelPayload{
				RuntimeID: e.runtimeID,
				TaskID:    e.taskID,
			}); err == nil {
				h.sendToRuntime(e.runtimeID, frame)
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
		if onPendingCancel != nil {
			onPendingCancel(e.cancelledPending)
		}
		e.cancelledPending.NotifyTerminal("failed", e.cancelledPending.Task.MessageID, "任务已取消")
	}
}

// CancelGroupAgentTask cancels all running and pending tasks for (groupID, agentID).
func (h *Hub) CancelGroupAgentTask(groupID, agentID string) (string, bool) {
	if h == nil {
		return "", false
	}
	groupID = strings.TrimSpace(groupID)
	agentID = strings.TrimSpace(agentID)
	if groupID == "" || agentID == "" {
		return "", false
	}

	h.mu.Lock()
	entries := h.cancelMatchingLocked(func(t *ActiveTask) bool {
		return strings.TrimSpace(t.Task.GroupID) == groupID && strings.TrimSpace(t.Task.AgentID) == agentID
	})
	h.mu.Unlock()
	if len(entries) == 0 {
		return "", false
	}

	h.dispatchCancelledEntries(entries)
	return entries[0].taskID, true
}

// CancelGroupTask cancels all active/pending tasks across all agents in groupID.
func (h *Hub) CancelGroupTask(groupID string) (string, bool) {
	if h == nil {
		return "", false
	}
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return "", false
	}

	h.mu.Lock()
	entries := h.cancelMatchingLocked(func(t *ActiveTask) bool {
		return strings.TrimSpace(t.Task.GroupID) == groupID
	})
	h.mu.Unlock()

	if len(entries) == 0 {
		return "", false
	}

	h.dispatchCancelledEntries(entries)
	return entries[0].taskID, true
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

func (c *Conn) handleHeartbeat(raw json.RawMessage) {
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
		c.hub.markRuntimesAlive(c.userID, daemonID, ackRuntimes)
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
	RuntimeID string `json:"runtimeId"`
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
	go func() {
		defer func() { <-c.rpcSem }()
		select {
		case <-c.ctx.Done():
			return
		default:
		}
		switch req.Method {
		case "tasks.claim":
			var body rpcClaimBody
			if err := json.Unmarshal(req.Body, &body); err != nil {
				c.sendRPCResponse(req.RequestID, http.StatusBadRequest, nil, "invalid request body")
				return
			}
			rt := strings.TrimSpace(body.RuntimeID)
			if rt == "" {
				c.sendRPCResponse(req.RequestID, http.StatusBadRequest, nil, "runtimeId is required")
				return
			}
			if !c.allowsRuntime(rt) {
				c.sendRPCResponse(req.RequestID, http.StatusForbidden, nil, "unauthorized runtime")
				return
			}
			task, _ := c.hub.ClaimNextTask(c.userID, rt)
			c.sendRPCResponse(req.RequestID, http.StatusOK, map[string]any{"task": task}, "")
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
