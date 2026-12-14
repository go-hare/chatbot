package cluster

import (
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

const (
	SignalTaskAvailable           = "task_available"
	SignalTaskCancel              = "task_cancel"
	SignalTaskSupplementAvailable = "task_supplement_available"
)

// RedisConfig holds optional Redis cluster settings loaded from environment.
type RedisConfig struct {
	Addr      string
	Password  string
	DB        int
	KeyPrefix string
}

// LoadRedisConfigFromEnv reads REDIS_ADDR, REDIS_PASSWORD, REDIS_DB, REDIS_KEY_PREFIX.
// If REDIS_ADDR is empty, cluster mode stays disabled (single-node mode).
func LoadRedisConfigFromEnv() RedisConfig {
	db := 0
	if raw := strings.TrimSpace(os.Getenv("REDIS_DB")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed >= 0 {
			db = parsed
		}
	}
	prefix := strings.TrimSpace(os.Getenv("REDIS_KEY_PREFIX"))
	if prefix == "" {
		prefix = "chatbot"
	}
	return RedisConfig{
		Addr:      strings.TrimSpace(os.Getenv("REDIS_ADDR")),
		Password:  os.Getenv("REDIS_PASSWORD"),
		DB:        db,
		KeyPrefix: prefix,
	}
}

func (c RedisConfig) Enabled() bool {
	return strings.TrimSpace(c.Addr) != ""
}

// NewRedisClient creates and pings a go-redis client for cluster relay & liveness.
func NewRedisClient(ctx context.Context, cfg RedisConfig) (*redis.Client, error) {
	cli := redis.NewClient(&redis.Options{
		Addr:         cfg.Addr,
		Password:     cfg.Password,
		DB:           cfg.DB,
		DialTimeout:  3 * time.Second,
		ReadTimeout:  3 * time.Second,
		WriteTimeout: 3 * time.Second,
	})
	pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := cli.Ping(pingCtx).Err(); err != nil {
		_ = cli.Close()
		return nil, err
	}
	return cli, nil
}

// SSERelayMessage carries an SSE broadcast across gateway nodes.
type SSERelayMessage struct {
	NodeID        string          `json:"nodeId"`
	Topics        []string        `json:"topics"`
	IncludeGlobal bool            `json:"includeGlobal"`
	EventType     string          `json:"eventType"`
	Data          json.RawMessage `json:"data"`
}

// DaemonSignal carries a daemon wakeup/cancel/supplement hint across gateway nodes.
type DaemonSignal struct {
	NodeID       string `json:"nodeId"`
	Kind         string `json:"kind"`
	RuntimeID    string `json:"runtimeId"`
	TaskID       string `json:"taskId,omitempty"`
	SupplementID string `json:"supplementId,omitempty"`
}

// Relay abstracts cross-node pub/sub for SSE events and daemon control signals.
type Relay interface {
	NodeID() string
	PublishSSE(topics []string, includeGlobal bool, eventType string, data []byte)
	PublishDaemonSignal(sig DaemonSignal)
	Start(ctx context.Context, onSSE func(SSERelayMessage), onDaemon func(DaemonSignal))
	Close() error
}

// ============================================================================
// Redis Pub/Sub Relay
// ============================================================================

type RedisRelay struct {
	client        *redis.Client
	nodeID        string
	sseChannel    string
	daemonChannel string

	mu     sync.Mutex
	cancel context.CancelFunc
	closed bool
}

func NewRedisRelay(client *redis.Client, keyPrefix string) *RedisRelay {
	prefix := strings.TrimSpace(keyPrefix)
	if prefix == "" {
		prefix = "chatbot"
	}
	return &RedisRelay{
		client:        client,
		nodeID:        "node-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12],
		sseChannel:    prefix + ":relay:sse",
		daemonChannel: prefix + ":relay:daemon",
	}
}

func (r *RedisRelay) NodeID() string { return r.nodeID }

func (r *RedisRelay) PublishSSE(topics []string, includeGlobal bool, eventType string, data []byte) {
	if r == nil || r.client == nil || len(topics) == 0 {
		return
	}
	raw, err := json.Marshal(SSERelayMessage{
		NodeID:        r.nodeID,
		Topics:        topics,
		IncludeGlobal: includeGlobal,
		EventType:     eventType,
		Data:          json.RawMessage(data),
	})
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := r.client.Publish(ctx, r.sseChannel, raw).Err(); err != nil {
		slog.Warn("redis sse relay publish failed", "event_type", eventType, "error", err)
	}
}

func (r *RedisRelay) PublishDaemonSignal(sig DaemonSignal) {
	if r == nil || r.client == nil || strings.TrimSpace(sig.RuntimeID) == "" {
		return
	}
	sig.NodeID = r.nodeID
	raw, err := json.Marshal(sig)
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := r.client.Publish(ctx, r.daemonChannel, raw).Err(); err != nil {
		slog.Warn("redis daemon relay publish failed", "kind", sig.Kind, "runtime_id", sig.RuntimeID, "error", err)
	}
}

func (r *RedisRelay) Start(ctx context.Context, onSSE func(SSERelayMessage), onDaemon func(DaemonSignal)) {
	if r == nil || r.client == nil {
		return
	}
	runCtx, cancel := context.WithCancel(ctx)
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		cancel()
		return
	}
	r.cancel = cancel
	r.mu.Unlock()

	go func() {
		defer cancel()
		for {
			if runCtx.Err() != nil {
				return
			}
			pubsub := r.client.Subscribe(runCtx, r.sseChannel, r.daemonChannel)
			ch := pubsub.Channel()
			for {
				select {
				case <-runCtx.Done():
					_ = pubsub.Close()
					return
				case msg, ok := <-ch:
					if !ok {
						_ = pubsub.Close()
						goto reconnect
					}
					switch msg.Channel {
					case r.sseChannel:
						if onSSE == nil {
							continue
						}
						var ev SSERelayMessage
						if err := json.Unmarshal([]byte(msg.Payload), &ev); err != nil {
							continue
						}
						if ev.NodeID == r.nodeID {
							continue
						}
						onSSE(ev)
					case r.daemonChannel:
						if onDaemon == nil {
							continue
						}
						var sig DaemonSignal
						if err := json.Unmarshal([]byte(msg.Payload), &sig); err != nil {
							continue
						}
						if sig.NodeID == r.nodeID {
							continue
						}
						onDaemon(sig)
					}
				}
			}
		reconnect:
			timer := time.NewTimer(time.Second)
			select {
			case <-runCtx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
	}()
}

func (r *RedisRelay) Close() error {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	r.closed = true
	cancel := r.cancel
	r.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return nil
}

// ============================================================================
// In-Memory Multi-Node Relay Bus (for cluster integration tests without Redis)
// ============================================================================

type InMemoryRelayBus struct {
	mu    sync.RWMutex
	nodes map[string]*InMemoryRelayNode
}

func NewInMemoryRelayBus() *InMemoryRelayBus {
	return &InMemoryRelayBus{
		nodes: make(map[string]*InMemoryRelayNode),
	}
}

func (b *InMemoryRelayBus) NewNode(nodeID string) *InMemoryRelayNode {
	if strings.TrimSpace(nodeID) == "" {
		nodeID = "mem-node-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:8]
	}
	n := &InMemoryRelayNode{
		bus:    b,
		nodeID: nodeID,
	}
	b.mu.Lock()
	b.nodes[nodeID] = n
	b.mu.Unlock()
	return n
}

type InMemoryRelayNode struct {
	bus      *InMemoryRelayBus
	nodeID   string
	mu       sync.RWMutex
	onSSE    func(SSERelayMessage)
	onDaemon func(DaemonSignal)
}

func (n *InMemoryRelayNode) NodeID() string { return n.nodeID }

func (n *InMemoryRelayNode) Start(_ context.Context, onSSE func(SSERelayMessage), onDaemon func(DaemonSignal)) {
	n.mu.Lock()
	n.onSSE = onSSE
	n.onDaemon = onDaemon
	n.mu.Unlock()
}

func (n *InMemoryRelayNode) PublishSSE(topics []string, includeGlobal bool, eventType string, data []byte) {
	msg := SSERelayMessage{
		NodeID:        n.nodeID,
		Topics:        append([]string(nil), topics...),
		IncludeGlobal: includeGlobal,
		EventType:     eventType,
		Data:          append(json.RawMessage(nil), data...),
	}
	n.bus.mu.RLock()
	peers := make([]*InMemoryRelayNode, 0, len(n.bus.nodes))
	for id, peer := range n.bus.nodes {
		if id != n.nodeID {
			peers = append(peers, peer)
		}
	}
	n.bus.mu.RUnlock()
	for _, peer := range peers {
		peer.mu.RLock()
		fn := peer.onSSE
		peer.mu.RUnlock()
		if fn != nil {
			fn(msg)
		}
	}
}

func (n *InMemoryRelayNode) PublishDaemonSignal(sig DaemonSignal) {
	sig.NodeID = n.nodeID
	n.bus.mu.RLock()
	peers := make([]*InMemoryRelayNode, 0, len(n.bus.nodes))
	for id, peer := range n.bus.nodes {
		if id != n.nodeID {
			peers = append(peers, peer)
		}
	}
	n.bus.mu.RUnlock()
	for _, peer := range peers {
		peer.mu.RLock()
		fn := peer.onDaemon
		peer.mu.RUnlock()
		if fn != nil {
			fn(sig)
		}
	}
}

func (n *InMemoryRelayNode) Close() error {
	n.bus.mu.Lock()
	delete(n.bus.nodes, n.nodeID)
	n.bus.mu.Unlock()
	return nil
}
