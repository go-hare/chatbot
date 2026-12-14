package cluster

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

const DefaultLivenessTTL = 45 * time.Second

// RuntimeLiveness represents a runtime's live presence entry across gateway nodes.
type RuntimeLiveness struct {
	RuntimeID string    `json:"runtimeId"`
	OwnerID   string    `json:"ownerId"`
	DaemonID  string    `json:"daemonId"`
	BootID    string    `json:"bootId,omitempty"`
	NodeID    string    `json:"nodeId,omitempty"`
	ConnID    string    `json:"connId,omitempty"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// LivenessStore tracks which daemon runtimes are currently online across all gateway nodes.
type LivenessStore interface {
	MarkAlive(ctx context.Context, info RuntimeLiveness, ttl time.Duration) error
	MarkOffline(ctx context.Context, runtimeID, ownerID, nodeID, connID string) error
	IsAlive(ctx context.Context, runtimeID string) (RuntimeLiveness, bool, error)
	ListAliveForOwner(ctx context.Context, ownerID string) ([]RuntimeLiveness, error)
}

var (
	_ LivenessStore = (*RedisLivenessStore)(nil)
	_ LivenessStore = (*MemoryLivenessStore)(nil)
)

// casMarkAliveScript prevents a different user from clobbering another owner's live runtime key.
// Single-key script (rtKey only) for Redis Cluster CROSSSLOT safety.
var casMarkAliveScript = redis.NewScript(`
local cur = redis.call("GET", KEYS[1])
if cur then
  local ok, obj = pcall(cjson.decode, cur)
  if ok and obj and obj.ownerId and obj.ownerId ~= "" and ARGV[2] ~= "" and obj.ownerId ~= ARGV[2] then
    return 0
  end
end
redis.call("SET", KEYS[1], ARGV[1], "PX", tonumber(ARGV[3]))
return 1
`)

// casMarkOfflineScript only deletes the runtime key when ownerId, (if supplied) nodeId,
// and (if supplied) connId match, preventing both cross-node stale disconnects AND
// same-node rapid reconnect races from erasing a live connection's liveness key.
// Single-key script (rtKey only) for Redis Cluster CROSSSLOT safety.
var casMarkOfflineScript = redis.NewScript(`
local cur = redis.call("GET", KEYS[1])
if not cur then
  return 0
end
local ok, obj = pcall(cjson.decode, cur)
if ok and obj then
  if ARGV[1] ~= "" and obj.ownerId and obj.ownerId ~= "" and obj.ownerId ~= ARGV[1] then
    return 0
  end
  if ARGV[2] ~= "" and obj.nodeId and obj.nodeId ~= "" and obj.nodeId ~= ARGV[2] then
    return 0
  end
  if ARGV[3] ~= "" and obj.connId and obj.connId ~= "" and obj.connId ~= ARGV[3] then
    return 0
  end
end
redis.call("DEL", KEYS[1])
return 1
`)

// ============================================================================
// Redis LivenessStore
// ============================================================================

type RedisLivenessStore struct {
	client    redis.UniversalClient
	keyPrefix string
}

func NewRedisLivenessStore(client redis.UniversalClient, keyPrefix string) *RedisLivenessStore {
	prefix := strings.TrimSpace(keyPrefix)
	if prefix == "" {
		prefix = "chatbot"
	}
	return &RedisLivenessStore{
		client:    client,
		keyPrefix: prefix,
	}
}

func (s *RedisLivenessStore) rtKey(runtimeID string) string {
	return s.keyPrefix + ":liveness:rt:" + strings.TrimSpace(runtimeID)
}

func (s *RedisLivenessStore) ownerKey(ownerID string) string {
	return s.keyPrefix + ":liveness:owner:" + strings.TrimSpace(ownerID)
}

func (s *RedisLivenessStore) MarkAlive(ctx context.Context, info RuntimeLiveness, ttl time.Duration) error {
	if s == nil || s.client == nil {
		return nil
	}
	info.RuntimeID = strings.TrimSpace(info.RuntimeID)
	info.OwnerID = strings.TrimSpace(info.OwnerID)
	if info.RuntimeID == "" {
		return nil
	}
	if ttl <= 0 {
		ttl = DefaultLivenessTTL
	}
	if info.UpdatedAt.IsZero() {
		info.UpdatedAt = time.Now().UTC()
	}
	raw, err := json.Marshal(info)
	if err != nil {
		return err
	}
	wrote, err := casMarkAliveScript.Run(
		ctx,
		s.client,
		[]string{s.rtKey(info.RuntimeID)},
		string(raw),
		info.OwnerID,
		ttl.Milliseconds(),
	).Int64()
	if err != nil {
		return err
	}
	if wrote == 1 && info.OwnerID != "" {
		okKey := s.ownerKey(info.OwnerID)
		_ = s.client.SAdd(ctx, okKey, info.RuntimeID).Err()
		_ = s.client.PExpire(ctx, okKey, ttl*2).Err()
	}
	return nil
}

func (s *RedisLivenessStore) MarkOffline(ctx context.Context, runtimeID, ownerID, nodeID, connID string) error {
	if s == nil || s.client == nil {
		return nil
	}
	runtimeID = strings.TrimSpace(runtimeID)
	ownerID = strings.TrimSpace(ownerID)
	nodeID = strings.TrimSpace(nodeID)
	connID = strings.TrimSpace(connID)
	if runtimeID == "" {
		return nil
	}
	deleted, err := casMarkOfflineScript.Run(
		ctx,
		s.client,
		[]string{s.rtKey(runtimeID)},
		ownerID,
		nodeID,
		connID,
	).Int64()
	if err != nil {
		return err
	}
	if deleted == 1 && ownerID != "" {
		_ = s.client.SRem(ctx, s.ownerKey(ownerID), runtimeID).Err()
	}
	return nil
}

func (s *RedisLivenessStore) IsAlive(ctx context.Context, runtimeID string) (RuntimeLiveness, bool, error) {
	if s == nil || s.client == nil {
		return RuntimeLiveness{}, false, nil
	}
	runtimeID = strings.TrimSpace(runtimeID)
	if runtimeID == "" {
		return RuntimeLiveness{}, false, nil
	}
	raw, err := s.client.Get(ctx, s.rtKey(runtimeID)).Bytes()
	if errors.Is(err, redis.Nil) {
		return RuntimeLiveness{}, false, nil
	}
	if err != nil {
		return RuntimeLiveness{}, false, err
	}
	var info RuntimeLiveness
	if err := json.Unmarshal(raw, &info); err != nil {
		return RuntimeLiveness{}, false, err
	}
	return info, true, nil
}

func (s *RedisLivenessStore) ListAliveForOwner(ctx context.Context, ownerID string) ([]RuntimeLiveness, error) {
	if s == nil || s.client == nil {
		return nil, nil
	}
	ownerID = strings.TrimSpace(ownerID)
	if ownerID == "" {
		return nil, nil
	}
	ids, err := s.client.SMembers(ctx, s.ownerKey(ownerID)).Result()
	if err != nil || len(ids) == 0 {
		return nil, err
	}
	// Use pipelined individual GETs instead of MGET so Redis Cluster never hits CROSSSLOT.
	pipe := s.client.Pipeline()
	cmds := make([]*redis.StringCmd, len(ids))
	for i, id := range ids {
		cmds[i] = pipe.Get(ctx, s.rtKey(id))
	}
	if _, err := pipe.Exec(ctx); err != nil && !errors.Is(err, redis.Nil) {
		// Individual commands below inspect redis.Nil vs real error; abort only if all failed.
		allFailed := true
		for _, cmd := range cmds {
			if cmd.Err() == nil || errors.Is(cmd.Err(), redis.Nil) {
				allFailed = false
				break
			}
		}
		if allFailed {
			return nil, err
		}
	}
	var alive []RuntimeLiveness
	var stale []any
	for i, cmd := range cmds {
		str, getErr := cmd.Result()
		if errors.Is(getErr, redis.Nil) {
			stale = append(stale, ids[i])
			continue
		}
		if getErr != nil {
			continue
		}
		var info RuntimeLiveness
		if err := json.Unmarshal([]byte(str), &info); err != nil {
			continue
		}
		if info.OwnerID != "" && info.OwnerID != ownerID {
			stale = append(stale, ids[i])
			continue
		}
		alive = append(alive, info)
	}
	if len(stale) > 0 {
		_ = s.client.SRem(ctx, s.ownerKey(ownerID), stale...).Err()
	}
	return alive, nil
}

// ============================================================================
// In-Memory LivenessStore (for multi-node tests)
// ============================================================================

type memLivenessEntry struct {
	info      RuntimeLiveness
	expiresAt time.Time
}

type MemoryLivenessStore struct {
	mu      sync.RWMutex
	entries map[string]memLivenessEntry
	nowFunc func() time.Time
}

func NewMemoryLivenessStore() *MemoryLivenessStore {
	return &MemoryLivenessStore{
		entries: make(map[string]memLivenessEntry),
	}
}

func (s *MemoryLivenessStore) now() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *MemoryLivenessStore) MarkAlive(_ context.Context, info RuntimeLiveness, ttl time.Duration) error {
	info.RuntimeID = strings.TrimSpace(info.RuntimeID)
	info.OwnerID = strings.TrimSpace(info.OwnerID)
	if info.RuntimeID == "" {
		return nil
	}
	if ttl <= 0 {
		ttl = DefaultLivenessTTL
	}
	now := s.now()
	info.UpdatedAt = now
	s.mu.Lock()
	defer s.mu.Unlock()
	if cur, ok := s.entries[info.RuntimeID]; ok && cur.expiresAt.After(now) {
		if cur.info.OwnerID != "" && info.OwnerID != "" && cur.info.OwnerID != info.OwnerID {
			return nil
		}
	}
	s.entries[info.RuntimeID] = memLivenessEntry{
		info:      info,
		expiresAt: now.Add(ttl),
	}
	return nil
}

func (s *MemoryLivenessStore) MarkOffline(_ context.Context, runtimeID, ownerID, nodeID, connID string) error {
	runtimeID = strings.TrimSpace(runtimeID)
	ownerID = strings.TrimSpace(ownerID)
	nodeID = strings.TrimSpace(nodeID)
	connID = strings.TrimSpace(connID)
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, ok := s.entries[runtimeID]
	if !ok {
		return nil
	}
	if ownerID != "" && cur.info.OwnerID != "" && cur.info.OwnerID != ownerID {
		return nil
	}
	if nodeID != "" && cur.info.NodeID != "" && cur.info.NodeID != nodeID {
		return nil
	}
	if connID != "" && cur.info.ConnID != "" && cur.info.ConnID != connID {
		return nil
	}
	delete(s.entries, runtimeID)
	return nil
}

func (s *MemoryLivenessStore) IsAlive(_ context.Context, runtimeID string) (RuntimeLiveness, bool, error) {
	now := s.now()
	s.mu.RLock()
	entry, ok := s.entries[strings.TrimSpace(runtimeID)]
	s.mu.RUnlock()
	if !ok || !entry.expiresAt.After(now) {
		return RuntimeLiveness{}, false, nil
	}
	return entry.info, true, nil
}

func (s *MemoryLivenessStore) ListAliveForOwner(_ context.Context, ownerID string) ([]RuntimeLiveness, error) {
	ownerID = strings.TrimSpace(ownerID)
	now := s.now()
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []RuntimeLiveness
	for _, entry := range s.entries {
		if entry.info.OwnerID == ownerID && entry.expiresAt.After(now) {
			out = append(out, entry.info)
		}
	}
	return out, nil
}
