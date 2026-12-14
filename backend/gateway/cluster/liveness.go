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
	UpdatedAt time.Time `json:"updatedAt"`
}

// LivenessStore tracks which daemon runtimes are currently online across all gateway nodes.
type LivenessStore interface {
	MarkAlive(ctx context.Context, info RuntimeLiveness, ttl time.Duration) error
	MarkOffline(ctx context.Context, runtimeID, ownerID string) error
	IsAlive(ctx context.Context, runtimeID string) (RuntimeLiveness, bool, error)
	ListAliveForOwner(ctx context.Context, ownerID string) ([]RuntimeLiveness, error)
}

var (
	_ LivenessStore = (*RedisLivenessStore)(nil)
	_ LivenessStore = (*MemoryLivenessStore)(nil)
)

// ============================================================================
// Redis LivenessStore
// ============================================================================

type RedisLivenessStore struct {
	client    *redis.Client
	keyPrefix string
}

func NewRedisLivenessStore(client *redis.Client, keyPrefix string) *RedisLivenessStore {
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
	pipe := s.client.Pipeline()
	pipe.Set(ctx, s.rtKey(info.RuntimeID), raw, ttl)
	if info.OwnerID != "" {
		pipe.SAdd(ctx, s.ownerKey(info.OwnerID), info.RuntimeID)
		pipe.Expire(ctx, s.ownerKey(info.OwnerID), ttl*2)
	}
	_, err = pipe.Exec(ctx)
	return err
}

func (s *RedisLivenessStore) MarkOffline(ctx context.Context, runtimeID, ownerID string) error {
	if s == nil || s.client == nil {
		return nil
	}
	runtimeID = strings.TrimSpace(runtimeID)
	ownerID = strings.TrimSpace(ownerID)
	if runtimeID == "" {
		return nil
	}
	pipe := s.client.Pipeline()
	pipe.Del(ctx, s.rtKey(runtimeID))
	if ownerID != "" {
		pipe.SRem(ctx, s.ownerKey(ownerID), runtimeID)
	}
	_, err := pipe.Exec(ctx)
	return err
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
	keys := make([]string, len(ids))
	for i, id := range ids {
		keys[i] = s.rtKey(id)
	}
	vals, err := s.client.MGet(ctx, keys...).Result()
	if err != nil {
		return nil, err
	}
	var alive []RuntimeLiveness
	var stale []any
	for i, val := range vals {
		if val == nil {
			stale = append(stale, ids[i])
			continue
		}
		str, ok := val.(string)
		if !ok {
			continue
		}
		var info RuntimeLiveness
		if err := json.Unmarshal([]byte(str), &info); err != nil {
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
	s.entries[info.RuntimeID] = memLivenessEntry{
		info:      info,
		expiresAt: now.Add(ttl),
	}
	s.mu.Unlock()
	return nil
}

func (s *MemoryLivenessStore) MarkOffline(_ context.Context, runtimeID, _ string) error {
	s.mu.Lock()
	delete(s.entries, strings.TrimSpace(runtimeID))
	s.mu.Unlock()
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
