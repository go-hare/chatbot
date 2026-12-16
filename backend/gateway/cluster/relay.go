package cluster

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

const (
	SignalTaskAvailable           = "task_available"
	SignalTaskCancel              = "task_cancel"
	SignalTaskSupplementAvailable = "task_supplement_available"
	SignalTaskFinished            = "task_finished"
	SignalRuntimeRegistered       = "runtime_registered"
	SignalRuntimeDeregistered     = "runtime_deregistered"
	SignalTokenRevoked            = "token_revoked"

	defaultStreamShards        = 4
	defaultStreamMaxLen        = 4096
	defaultPublishBufSize      = 2048
	defaultDedupRingSize       = 2048
	defaultRelayReplayGrace    = 5 * time.Minute
	defaultRelayTrimHorizon    = 10 * time.Minute
	defaultRelayStreamTTL      = 15 * time.Minute
	defaultRelayMaintainPeriod = 1 * time.Minute
)

// RedisConfig holds optional Redis cluster/sentinel/standalone settings loaded from environment.
type RedisConfig struct {
	Addr        string
	Addrs       []string
	URL         string
	Password    string
	DB          int
	KeyPrefix   string
	ClusterMode bool
	MasterName  string
}

// LoadRedisConfigFromEnv reads REDIS_URL / REDIS_ADDR, REDIS_PASSWORD, REDIS_DB,
// REDIS_KEY_PREFIX, REDIS_CLUSTER_MODE, and REDIS_MASTER_NAME.
// If both REDIS_URL and REDIS_ADDR are empty, cluster mode stays disabled (single-node mode).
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
	rawAddr := strings.TrimSpace(os.Getenv("REDIS_ADDR"))
	var addrs []string
	for _, part := range strings.Split(rawAddr, ",") {
		if p := strings.TrimSpace(part); p != "" {
			addrs = append(addrs, p)
		}
	}
	clusterMode := strings.EqualFold(strings.TrimSpace(os.Getenv("REDIS_CLUSTER_MODE")), "true") ||
		strings.TrimSpace(os.Getenv("REDIS_CLUSTER_MODE")) == "1"
	return RedisConfig{
		Addr:        rawAddr,
		Addrs:       addrs,
		URL:         strings.TrimSpace(os.Getenv("REDIS_URL")),
		Password:    os.Getenv("REDIS_PASSWORD"),
		DB:          db,
		KeyPrefix:   prefix,
		ClusterMode: clusterMode,
		MasterName:  strings.TrimSpace(os.Getenv("REDIS_MASTER_NAME")),
	}
}

func (c RedisConfig) Enabled() bool {
	return strings.TrimSpace(c.URL) != "" || len(c.Addrs) > 0 || strings.TrimSpace(c.Addr) != ""
}

// BuildUniversalOptions builds go-redis UniversalOptions supporting standalone, Sentinel, and Redis Cluster.
func BuildUniversalOptions(cfg RedisConfig) (*redis.UniversalOptions, error) {
	if rawURL := strings.TrimSpace(cfg.URL); rawURL != "" {
		parsed, err := redis.ParseURL(rawURL)
		if err != nil {
			return nil, fmt.Errorf("parse REDIS_URL: %w", err)
		}
		addrs := []string{parsed.Addr}
		if len(cfg.Addrs) > 1 {
			addrs = cfg.Addrs
		}
		db := parsed.DB
		if cfg.ClusterMode {
			db = 0
		}
		pass := parsed.Password
		if cfg.Password != "" {
			pass = cfg.Password
		}
		return &redis.UniversalOptions{
			Addrs:        addrs,
			Username:     parsed.Username,
			Password:     pass,
			DB:           db,
			TLSConfig:    parsed.TLSConfig,
			MasterName:   cfg.MasterName,
			DialTimeout:  3 * time.Second,
			ReadTimeout:  5 * time.Second,
			WriteTimeout: 3 * time.Second,
		}, nil
	}
	addrs := cfg.Addrs
	if len(addrs) == 0 && strings.TrimSpace(cfg.Addr) != "" {
		for _, part := range strings.Split(cfg.Addr, ",") {
			if p := strings.TrimSpace(part); p != "" {
				addrs = append(addrs, p)
			}
		}
	}
	if len(addrs) == 0 {
		return nil, fmt.Errorf("redis address is empty")
	}
	db := cfg.DB
	if cfg.ClusterMode {
		db = 0
	}
	return &redis.UniversalOptions{
		Addrs:        addrs,
		Password:     cfg.Password,
		DB:           db,
		MasterName:   cfg.MasterName,
		DialTimeout:  3 * time.Second,
		ReadTimeout:  5 * time.Second,
		WriteTimeout: 3 * time.Second,
	}, nil
}

// NewRedisClient creates and pings a go-redis UniversalClient (standalone, Sentinel, or Cluster).
func NewRedisClient(ctx context.Context, cfg RedisConfig) (redis.UniversalClient, error) {
	opts, err := BuildUniversalOptions(cfg)
	if err != nil {
		return nil, err
	}
	var cli redis.UniversalClient
	if cfg.ClusterMode && opts.MasterName == "" {
		cli = redis.NewClusterClient(opts.Cluster())
	} else {
		cli = redis.NewUniversalClient(opts)
	}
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
	EventID       string          `json:"eventId,omitempty"`
	NodeID        string          `json:"nodeId"`
	Topics        []string        `json:"topics"`
	IncludeGlobal bool            `json:"includeGlobal"`
	EventType     string          `json:"eventType"`
	Data          json.RawMessage `json:"data"`
}

// DaemonSignal carries a daemon wakeup/cancel/supplement/finish/control hint across gateway nodes.
type DaemonSignal struct {
	EventID      string   `json:"eventId,omitempty"`
	NodeID       string   `json:"nodeId"`
	Kind         string   `json:"kind"`
	RuntimeID    string   `json:"runtimeId"`
	TaskID       string   `json:"taskId,omitempty"`
	SupplementID string   `json:"supplementId,omitempty"`
	Status       string   `json:"status,omitempty"`
	MessageID    string   `json:"messageId,omitempty"`
	Error        string   `json:"error,omitempty"`
	BootID       string   `json:"bootId,omitempty"`
	Capabilities []string `json:"capabilities,omitempty"`
	UserID       string   `json:"userId,omitempty"`
	TokenID      string   `json:"tokenId,omitempty"`
	DaemonID     string   `json:"daemonId,omitempty"`
	AuthKind     string   `json:"authKind,omitempty"`
}

// Relay abstracts cross-node streaming pub/sub for SSE events and daemon control signals.
type Relay interface {
	NodeID() string
	PublishSSE(topics []string, includeGlobal bool, eventType string, data []byte)
	PublishDaemonSignal(sig DaemonSignal)
	Start(ctx context.Context, onSSE func(SSERelayMessage), onDaemon func(DaemonSignal))
	Close() error
}

// dedupRing bounds per-node event ID deduplication to fixed memory.
type dedupRing struct {
	mu    sync.Mutex
	ring  []string
	seen  map[string]struct{}
	index int
}

func newDedupRing(size int) *dedupRing {
	if size <= 0 {
		size = defaultDedupRingSize
	}
	return &dedupRing{
		ring: make([]string, size),
		seen: make(map[string]struct{}, size),
	}
}

func (d *dedupRing) MarkSeen(id string) bool {
	if id == "" {
		return false
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if _, ok := d.seen[id]; ok {
		return true
	}
	if old := d.ring[d.index]; old != "" {
		delete(d.seen, old)
	}
	d.ring[d.index] = id
	d.seen[id] = struct{}{}
	d.index = (d.index + 1) % len(d.ring)
	return false
}

func shardIndex(key string, shards int) int {
	if shards <= 1 {
		return 0
	}
	h := fnv.New32a()
	_, _ = h.Write([]byte(key))
	return int(h.Sum32() % uint32(shards))
}

type streamPublishItem struct {
	stream  string
	payload []byte
}

// ============================================================================
// Sharded Redis Streams Relay (dedicated read/write clients + async publish)
// ============================================================================

type RedisRelay struct {
	writeClient   redis.UniversalClient
	readClient    redis.UniversalClient
	ownsReadCli   bool
	nodeID        string
	sseStreams    []string
	daemonStreams []string
	dedup         *dedupRing
	pubCh         chan streamPublishItem
	replayGrace   time.Duration
	trimHorizon   time.Duration
	streamTTL     time.Duration
	maintainEvery time.Duration

	PublishedTotal   atomic.Int64
	DroppedTotal     atomic.Int64
	DeliveredTotal   atomic.Int64
	StreamTrimsTotal atomic.Int64

	mu     sync.Mutex
	cancel context.CancelFunc
	closed bool
}

func relayReplayGraceFromEnv() time.Duration {
	if raw := strings.TrimSpace(os.Getenv("REALTIME_RELAY_REPLAY_GRACE")); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d >= 0 && d <= time.Hour {
			return d
		}
	}
	return defaultRelayReplayGrace
}

func StreamMinID(now time.Time, grace time.Duration) string {
	ms := now.UTC().Add(-grace).UnixMilli()
	if ms < 0 {
		ms = 0
	}
	return fmt.Sprintf("%d-0", ms)
}

func NewRedisRelay(writeClient redis.UniversalClient, keyPrefix string) *RedisRelay {
	prefix := strings.TrimSpace(keyPrefix)
	if prefix == "" {
		prefix = "chatbot"
	}
	sseStreams := make([]string, defaultStreamShards)
	daemonStreams := make([]string, defaultStreamShards)
	for i := 0; i < defaultStreamShards; i++ {
		sseStreams[i] = fmt.Sprintf("%s:stream:sse:%d", prefix, i)
		daemonStreams[i] = fmt.Sprintf("%s:stream:daemon:%d", prefix, i)
	}

	readCli := writeClient
	ownsRead := false
	if sc, ok := writeClient.(*redis.Client); ok && sc != nil {
		opt := sc.Options()
		readCli = redis.NewClient(&redis.Options{
			Addr:         opt.Addr,
			Username:     opt.Username,
			Password:     opt.Password,
			DB:           opt.DB,
			TLSConfig:    opt.TLSConfig,
			DialTimeout:  3 * time.Second,
			ReadTimeout:  10 * time.Second,
			WriteTimeout: 3 * time.Second,
		})
		ownsRead = true
	}

	replayGrace := relayReplayGraceFromEnv()
	trimHorizon := replayGrace * 2
	if trimHorizon < defaultRelayTrimHorizon {
		trimHorizon = defaultRelayTrimHorizon
	}
	streamTTL := trimHorizon + replayGrace
	if streamTTL < defaultRelayStreamTTL {
		streamTTL = defaultRelayStreamTTL
	}

	return &RedisRelay{
		writeClient:   writeClient,
		readClient:    readCli,
		ownsReadCli:   ownsRead,
		nodeID:        "node-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12],
		sseStreams:    sseStreams,
		daemonStreams: daemonStreams,
		dedup:         newDedupRing(defaultDedupRingSize),
		pubCh:         make(chan streamPublishItem, defaultPublishBufSize),
		replayGrace:   replayGrace,
		trimHorizon:   trimHorizon,
		streamTTL:     streamTTL,
		maintainEvery: defaultRelayMaintainPeriod,
	}
}

func (r *RedisRelay) NodeID() string { return r.nodeID }

func (r *RedisRelay) enqueuePublish(stream string, payload []byte) {
	if r == nil || r.writeClient == nil {
		return
	}
	select {
	case r.pubCh <- streamPublishItem{stream: stream, payload: payload}:
	default:
		r.DroppedTotal.Add(1)
		slog.Warn("redis stream relay publish queue full; dropping frame", "stream", stream)
	}
}

func (r *RedisRelay) PublishSSE(topics []string, includeGlobal bool, eventType string, data []byte) {
	if r == nil || r.writeClient == nil || len(topics) == 0 {
		return
	}
	evID := uuid.NewString()
	raw, err := json.Marshal(SSERelayMessage{
		EventID:       evID,
		NodeID:        r.nodeID,
		Topics:        topics,
		IncludeGlobal: includeGlobal,
		EventType:     eventType,
		Data:          json.RawMessage(data),
	})
	if err != nil {
		return
	}
	stream := r.sseStreams[shardIndex(topics[0], len(r.sseStreams))]
	r.enqueuePublish(stream, raw)
}

func (r *RedisRelay) PublishDaemonSignal(sig DaemonSignal) {
	if r == nil || r.writeClient == nil || (strings.TrimSpace(sig.RuntimeID) == "" && strings.TrimSpace(sig.TaskID) == "" && strings.TrimSpace(sig.TokenID) == "" && strings.TrimSpace(sig.UserID) == "") {
		return
	}
	sig.NodeID = r.nodeID
	if sig.EventID == "" {
		sig.EventID = uuid.NewString()
	}
	raw, err := json.Marshal(sig)
	if err != nil {
		return
	}
	shardKey := sig.RuntimeID
	if shardKey == "" {
		shardKey = sig.TaskID
	}
	if shardKey == "" {
		shardKey = sig.TokenID
	}
	if shardKey == "" {
		shardKey = sig.UserID
	}
	stream := r.daemonStreams[shardIndex(shardKey, len(r.daemonStreams))]
	r.enqueuePublish(stream, raw)
}

func (r *RedisRelay) Start(ctx context.Context, onSSE func(SSERelayMessage), onDaemon func(DaemonSignal)) {
	if r == nil || r.writeClient == nil || r.readClient == nil {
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

	// Async non-blocking writer goroutine (prevents Redis latency from blocking HTTP handlers).
	go func() {
		for {
			select {
			case <-runCtx.Done():
				return
			case item := <-r.pubCh:
				pubCtx, pubCancel := context.WithTimeout(runCtx, 2*time.Second)
				err := r.writeClient.XAdd(pubCtx, &redis.XAddArgs{
					Stream: item.stream,
					MaxLen: defaultStreamMaxLen,
					Approx: true,
					Values: map[string]any{"p": item.payload},
				}).Err()
				pubCancel()
				if err != nil {
					slog.Warn("redis stream xadd failed", "stream", item.stream, "error", err)
				} else {
					r.PublishedTotal.Add(1)
				}
			}
		}
	}()

	// Per-shard XREAD consumers (Redis Cluster-safe: 1 key per XREAD avoids CROSSSLOT)
	// starting at StreamMinID(now, ReplayGrace) so restarts never miss recent signals.
	allStreams := make([]string, 0, len(r.sseStreams)+len(r.daemonStreams))
	allStreams = append(allStreams, r.sseStreams...)
	allStreams = append(allStreams, r.daemonStreams...)

	isDaemonStream := make(map[string]bool, len(r.daemonStreams))
	for _, s := range r.daemonStreams {
		isDaemonStream[s] = true
	}

	startCursor := StreamMinID(time.Now().UTC(), r.replayGrace)
	for _, streamName := range allStreams {
		stName := streamName
		daemonShard := isDaemonStream[stName]
		go func() {
			cursor := startCursor
			for {
				if runCtx.Err() != nil {
					return
				}
				res, err := r.readClient.XRead(runCtx, &redis.XReadArgs{
					Streams: []string{stName, cursor},
					Count:   128,
					Block:   2 * time.Second,
				}).Result()
				if err != nil {
					if err == redis.Nil || runCtx.Err() != nil {
						continue
					}
					slog.Warn("redis stream xread error; retrying", "stream", stName, "error", err)
					timer := time.NewTimer(time.Second)
					select {
					case <-runCtx.Done():
						timer.Stop()
						return
					case <-timer.C:
					}
					continue
				}
				for _, st := range res {
					for _, msg := range st.Messages {
						cursor = msg.ID
						rawPayload, ok := msg.Values["p"].(string)
						if !ok || rawPayload == "" {
							continue
						}
						if daemonShard {
							if onDaemon == nil {
								continue
							}
							var sig DaemonSignal
							if err := json.Unmarshal([]byte(rawPayload), &sig); err != nil {
								continue
							}
							if sig.NodeID == r.nodeID || r.dedup.MarkSeen(sig.EventID) {
								continue
							}
							r.DeliveredTotal.Add(1)
							onDaemon(sig)
						} else {
							if onSSE == nil {
								continue
							}
							var ev SSERelayMessage
							if err := json.Unmarshal([]byte(rawPayload), &ev); err != nil {
								continue
							}
							if ev.NodeID == r.nodeID || r.dedup.MarkSeen(ev.EventID) {
								continue
							}
							r.DeliveredTotal.Add(1)
							onSSE(ev)
						}
					}
				}
			}
		}()
	}

	// Periodic stream retention loop: trims entries older than TrimHorizon and ensures bounded TTL.
	go func() {
		maintain := func() {
			minID := StreamMinID(time.Now().UTC(), r.trimHorizon)
			for _, stName := range allStreams {
				if runCtx.Err() != nil {
					return
				}
				mCtx, mCancel := context.WithTimeout(runCtx, 2*time.Second)
				exists, exErr := r.writeClient.Exists(mCtx, stName).Result()
				if exErr == nil && exists > 0 {
					if trimmed, tErr := r.writeClient.XTrimMinIDApprox(mCtx, stName, minID, 256).Result(); tErr == nil && trimmed > 0 {
						r.StreamTrimsTotal.Add(trimmed)
					}
					if pttl, pErr := r.writeClient.PTTL(mCtx, stName).Result(); pErr == nil && (pttl < 0 || pttl < r.streamTTL/2) {
						_ = r.writeClient.PExpire(mCtx, stName, r.streamTTL).Err()
					}
				}
				mCancel()
			}
		}
		maintain()
		ticker := time.NewTicker(r.maintainEvery)
		defer ticker.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				maintain()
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
	// Give the async publisher up to 500ms to flush pending signals before shutdown.
	drainDeadline := time.Now().Add(500 * time.Millisecond)
	for len(r.pubCh) > 0 && time.Now().Before(drainDeadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if cancel != nil {
		cancel()
	}
	if r.ownsReadCli && r.readClient != nil {
		return r.readClient.Close()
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
		dedup:  newDedupRing(defaultDedupRingSize),
	}
	b.mu.Lock()
	b.nodes[nodeID] = n
	b.mu.Unlock()
	return n
}

type InMemoryRelayNode struct {
	bus      *InMemoryRelayBus
	nodeID   string
	dedup    *dedupRing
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
		EventID:       uuid.NewString(),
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
		if peer.dedup.MarkSeen(msg.EventID) {
			continue
		}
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
	if sig.EventID == "" {
		sig.EventID = uuid.NewString()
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
		if peer.dedup.MarkSeen(sig.EventID) {
			continue
		}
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
