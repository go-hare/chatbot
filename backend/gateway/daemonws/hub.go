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
	writeWait               = 10 * time.Second
	pongWait                = 60 * time.Second
	pingPeriod              = 25 * time.Second
	maxReadBytes            = 64 * 1024
	sendBufferSize          = 32
	maxInFlightRPCPerClient = 8
)

type runtimeBinding struct {
	RuntimeID string
	OwnerID   string
	Platform  string
}

// ActiveTask tracks one live daemon task from enqueue through streaming completion.
type ActiveTask struct {
	Mu             sync.Mutex
	Task           DaemonTask
	OwnerUserID    string
	ActorID        string
	RequestID      string
	AgentName      string
	EventTopics    []string
	IsPrivateEvent bool
	ReasoningBuf   strings.Builder
	TextBuf        strings.Builder
	Parts          []*dto.ContentPart
	ToolCalls      map[string]*dto.ContentPart
	SessionID      string
	Started        bool
	Done           bool
	OnTerminal     func(status, messageID, errMsg string)
	termOnce       sync.Once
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

// Hub manages daemon WebSocket connections, agent->runtime bindings, and task queues.
type Hub struct {
	mu           sync.RWMutex
	conns        map[*Conn]struct{}
	byRuntime    map[string]map[*Conn]struct{}
	agentRuntime map[string]runtimeBinding // agentID -> runtimeBinding
	runtimeOwner map[string]string         // runtimeID -> ownerUserID

	pending map[string][]*ActiveTask // runtimeID -> FIFO queue
	running map[string]*ActiveTask   // taskID -> ActiveTask
	byGroup map[string]string        // groupID -> active taskID

	cbMu             sync.RWMutex
	onDisconnect     func(orphaned []*ActiveTask)
	onPendingCancel  func(cancelled *ActiveTask)
	onRuntimeOnline  func(ownerID, agentID, runtimeID string)
	onRuntimeOffline func(ownerID, agentID, runtimeID string)
}

func NewHub() *Hub {
	return &Hub{
		conns:        make(map[*Conn]struct{}),
		byRuntime:    make(map[string]map[*Conn]struct{}),
		agentRuntime: make(map[string]runtimeBinding),
		runtimeOwner: make(map[string]string),
		pending:      make(map[string][]*ActiveTask),
		running:      make(map[string]*ActiveTask),
		byGroup:      make(map[string]string),
	}
}

// SetOnDisconnect registers a callback invoked with orphaned tasks when a runtime loses its last WS connection.
func (h *Hub) SetOnDisconnect(fn func(orphaned []*ActiveTask)) {
	if h == nil {
		return
	}
	h.cbMu.Lock()
	h.onDisconnect = fn
	h.cbMu.Unlock()
}

// SetOnPendingCancel registers a callback invoked when CancelGroupTask removes an unclaimed pending task.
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
	defer h.mu.RUnlock()
	binding, ok := h.agentRuntime[strings.TrimSpace(agentID)]
	if !ok || binding.RuntimeID == "" {
		return "", false
	}
	if len(h.byRuntime[binding.RuntimeID]) == 0 {
		return "", false
	}
	return binding.RuntimeID, true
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

// HasActiveGroupTask reports whether groupID currently has a running or pending daemon task.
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

	id, ok := h.byGroup[groupID]
	if !ok || id == "" {
		return false
	}
	if _, running := h.running[id]; running {
		return true
	}
	for _, queue := range h.pending {
		for _, t := range queue {
			if t != nil && t.Task.TaskID == id {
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
	defer h.mu.RUnlock()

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

	for rt, conns := range h.byRuntime {
		if len(conns) == 0 {
			continue
		}
		if h.runtimeOwner[rt] != userID {
			continue
		}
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
			if q := h.pending[rt]; len(q) > 0 {
				for _, t := range q {
					if h.byGroup[t.Task.GroupID] == t.Task.TaskID {
						delete(h.byGroup, t.Task.GroupID)
					}
					orphaned = append(orphaned, t)
				}
				delete(h.pending, rt)
			}
		}
		for taskID, t := range h.running {
			if _, isOffline := offlineSet[t.Task.RuntimeID]; isOffline {
				delete(h.running, taskID)
				if h.byGroup[t.Task.GroupID] == taskID {
					delete(h.byGroup, t.Task.GroupID)
				}
				orphaned = append(orphaned, t)
			}
		}
	}
	h.mu.Unlock()

	slog.Info("daemon websocket disconnected", "daemon_id", c.daemonID, "user_id", c.userID, "orphaned_tasks", len(orphaned))

	if len(orphaned) > 0 {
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
	h.mu.RLock()
	conns := make([]*Conn, 0, len(h.conns))
	for c := range h.conns {
		conns = append(conns, c)
	}
	h.mu.RUnlock()

	for _, c := range conns {
		c.cancel()
		h.unregister(c)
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

	h.mu.Lock()
	h.pending[active.Task.RuntimeID] = append(h.pending[active.Task.RuntimeID], active)
	if active.Task.GroupID != "" {
		h.byGroup[active.Task.GroupID] = active.Task.TaskID
	}
	h.mu.Unlock()

	frame, err := marshalWSMessage(EventDaemonTaskAvailable, TaskAvailablePayload{
		RuntimeID: active.Task.RuntimeID,
		TaskID:    active.Task.TaskID,
	})
	if err != nil {
		return
	}
	h.sendToRuntime(active.Task.RuntimeID, frame)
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

	h.mu.Lock()
	defer h.mu.Unlock()
	if h.runtimeOwner[runtimeID] != userID {
		return nil, false
	}
	queue := h.pending[runtimeID]
	if len(queue) == 0 {
		return nil, false
	}
	active := queue[0]
	if len(queue) == 1 {
		delete(h.pending, runtimeID)
	} else {
		h.pending[runtimeID] = queue[1:]
	}
	h.running[active.Task.TaskID] = active
	taskCopy := cloneDaemonTask(active.Task)
	return &taskCopy, true
}

func (h *Hub) CancelGroupTask(groupID string) (string, bool) {
	if h == nil || strings.TrimSpace(groupID) == "" {
		return "", false
	}

	var (
		taskID           string
		runtimeID        string
		cancelledPending *ActiveTask
	)

	h.mu.Lock()
	id, exists := h.byGroup[groupID]
	if !exists {
		h.mu.Unlock()
		return "", false
	}
	taskID = id
	if active, isRunning := h.running[id]; isRunning {
		runtimeID = active.Task.RuntimeID
	} else {
		// Task is still pending and not yet claimed; remove it from queue.
		for rt, queue := range h.pending {
			idx := -1
			for i, t := range queue {
				if t.Task.TaskID == id {
					idx = i
					break
				}
			}
			if idx >= 0 {
				cancelledPending = queue[idx]
				runtimeID = rt
				if len(queue) == 1 {
					delete(h.pending, rt)
				} else {
					h.pending[rt] = append(queue[:idx], queue[idx+1:]...)
				}
				break
			}
		}
		delete(h.byGroup, groupID)
	}
	h.mu.Unlock()

	if runtimeID != "" {
		if frame, err := marshalWSMessage(EventDaemonTaskCancel, TaskCancelPayload{
			RuntimeID: runtimeID,
			TaskID:    taskID,
		}); err == nil {
			h.sendToRuntime(runtimeID, frame)
		}
	}

	if cancelledPending != nil {
		h.cbMu.RLock()
		cb := h.onPendingCancel
		h.cbMu.RUnlock()
		if cb != nil {
			cb(cancelledPending)
		}
		cancelledPending.NotifyTerminal("failed", cancelledPending.Task.MessageID, "任务已取消")
	}

	return taskID, true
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
	defer h.mu.Unlock()
	active, ok := h.running[taskID]
	if !ok {
		return nil, false
	}
	delete(h.running, taskID)
	if h.byGroup[active.Task.GroupID] == taskID {
		delete(h.byGroup, active.Task.GroupID)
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
	t.AgentConfig.CustomArgs = slices.Clone(t.AgentConfig.CustomArgs)
	t.AgentConfig.CustomEnv = maps.Clone(t.AgentConfig.CustomEnv)
	return t
}
