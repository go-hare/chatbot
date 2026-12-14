package cluster

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	AuthCacheTTL     = 10 * time.Minute
	revokedTombstone = "revoked"
)

// CachedDaemonToken is the compact JSON payload stored in Redis for a resolved `mdt_` token.
type CachedDaemonToken struct {
	TokenID     string `json:"t"`
	OwnerUserID string `json:"o"`
	DaemonID    string `json:"d"`
	WorkspaceID string `json:"w,omitempty"`
}

// TokenCache caches resolved PAT and Daemon Token records in Redis (or memory in tests)
// with revocation tombstones so concurrent pre-revocation reads can never resurrect a revoked token.
type TokenCache interface {
	GetPAT(ctx context.Context, tokenHash string) (userID string, hit bool)
	PATRevocationEpoch(ctx context.Context) int64
	SetPAT(ctx context.Context, tokenHash, userID string, expiresAt *time.Time)
	SetPATIfEpoch(ctx context.Context, tokenHash, userID string, expiresAt *time.Time, expectedEpoch int64)
	InvalidatePAT(ctx context.Context, tokenHash string)
	InvalidateUserPATs(ctx context.Context, userID string)

	GetDaemonToken(ctx context.Context, tokenHash string) (CachedDaemonToken, bool)
	SetDaemonToken(ctx context.Context, tokenHash string, rec CachedDaemonToken, expiresAt *time.Time)
	InvalidateDaemonToken(ctx context.Context, tokenHash string)

	Stats() (hits, misses, invalidations int64)
}

func ttlForExpiry(now time.Time, expiresAt *time.Time) time.Duration {
	if expiresAt == nil || expiresAt.IsZero() {
		return AuthCacheTTL
	}
	rem := expiresAt.UTC().Sub(now.UTC())
	if rem <= 0 {
		return 0
	}
	if rem > AuthCacheTTL {
		return AuthCacheTTL
	}
	return rem
}

var (
	_ TokenCache = (*RedisTokenCache)(nil)
	_ TokenCache = (*MemoryTokenCache)(nil)
)

// ============================================================================
// Redis TokenCache (UniversalClient: standalone / Cluster / Sentinel)
// ============================================================================

type RedisTokenCache struct {
	client    redis.UniversalClient
	keyPrefix string

	hits          atomic.Int64
	misses        atomic.Int64
	invalidations atomic.Int64
}

func NewRedisTokenCache(client redis.UniversalClient, keyPrefix string) *RedisTokenCache {
	if client == nil {
		return nil
	}
	prefix := strings.TrimSpace(keyPrefix)
	if prefix == "" {
		prefix = "chatbot"
	}
	return &RedisTokenCache{
		client:    client,
		keyPrefix: prefix,
	}
}

func (c *RedisTokenCache) patKey(tokenHash string) string {
	return c.keyPrefix + ":auth:pat:v1:" + strings.TrimSpace(tokenHash)
}

func (c *RedisTokenCache) patGenKey(userID string) string {
	return c.keyPrefix + ":auth:pat_gen:v1:" + strings.TrimSpace(userID)
}

func (c *RedisTokenCache) patRevEpochKey() string {
	return c.keyPrefix + ":auth:pat_rev_epoch:v1"
}

func (c *RedisTokenCache) daemonKey(tokenHash string) string {
	return c.keyPrefix + ":auth:daemon:v1:" + strings.TrimSpace(tokenHash)
}

func (c *RedisTokenCache) patRevEpoch(ctx context.Context) (int64, bool) {
	if c == nil || c.client == nil {
		return 0, false
	}
	v, err := c.client.Get(ctx, c.patRevEpochKey()).Int64()
	if errors.Is(err, redis.Nil) {
		return 0, true
	}
	if err != nil {
		return -1, false
	}
	return v, true
}

func (c *RedisTokenCache) PATRevocationEpoch(ctx context.Context) int64 {
	v, ok := c.patRevEpoch(ctx)
	if !ok {
		return -1
	}
	return v
}

func (c *RedisTokenCache) currentPATGen(ctx context.Context, userID string) (string, bool) {
	val, err := c.client.Get(ctx, c.patGenKey(userID)).Result()
	if errors.Is(err, redis.Nil) {
		return "0", true
	}
	if err != nil {
		return "", false
	}
	return strings.TrimSpace(val), true
}

func (c *RedisTokenCache) GetPAT(ctx context.Context, tokenHash string) (string, bool) {
	if c == nil || c.client == nil || strings.TrimSpace(tokenHash) == "" {
		return "", false
	}
	val, err := c.client.Get(ctx, c.patKey(tokenHash)).Result()
	if err != nil || val == "" || val == revokedTombstone {
		c.misses.Add(1)
		return "", false
	}
	userID, gen, hasSep := strings.Cut(val, "|")
	if !hasSep || strings.TrimSpace(userID) == "" {
		c.misses.Add(1)
		return "", false
	}
	curGen, ok := c.currentPATGen(ctx, userID)
	if !ok || curGen != gen {
		c.misses.Add(1)
		return "", false
	}
	c.hits.Add(1)
	return userID, true
}

var setPATPreserveRevokedScript = redis.NewScript(`
local cur = redis.call("GET", KEYS[1])
if cur == "revoked" then
	return 0
end
redis.call("SET", KEYS[1], ARGV[1], "PX", ARGV[2])
return 1
`)

var compareAndDeleteScript = redis.NewScript(`
if redis.call("GET", KEYS[1]) == ARGV[1] then
	return redis.call("DEL", KEYS[1])
end
return 0
`)

// SetPAT caches a resolved PAT while never overwriting a "revoked" tombstone.
func (c *RedisTokenCache) SetPAT(ctx context.Context, tokenHash, userID string, expiresAt *time.Time) {
	if c == nil || c.client == nil {
		return
	}
	epoch, ok := c.patRevEpoch(ctx)
	if !ok {
		return
	}
	c.SetPATIfEpoch(ctx, tokenHash, userID, expiresAt, epoch)
}

// SetPATIfEpoch caches a resolved PAT only when no PAT revocation occurred since expectedEpoch,
// closing the concurrent DB-lookup-vs-revocation race while allowing surviving PATs to refresh
// stale pre-revocation generation entries cleanly. Fails closed on any Redis error.
func (c *RedisTokenCache) SetPATIfEpoch(ctx context.Context, tokenHash, userID string, expiresAt *time.Time, expectedEpoch int64) {
	if c == nil || c.client == nil || expectedEpoch < 0 || strings.TrimSpace(tokenHash) == "" || strings.TrimSpace(userID) == "" {
		return
	}
	ttl := ttlForExpiry(time.Now().UTC(), expiresAt)
	if ttl <= 0 {
		return
	}
	curEpoch, ok := c.patRevEpoch(ctx)
	if !ok || curEpoch != expectedEpoch {
		return
	}
	uid := strings.TrimSpace(userID)
	gen, ok := c.currentPATGen(ctx, uid)
	if !ok {
		return
	}
	key := c.patKey(tokenHash)
	val := uid + "|" + gen
	wrote, err := setPATPreserveRevokedScript.Run(ctx, c.client, []string{key}, val, ttl.Milliseconds()).Int64()
	if err != nil || wrote != 1 {
		return
	}
	// Re-check epoch after write; if an interleaved revocation occurred (or Redis errored),
	// delete ONLY our own written value so a concurrent "revoked" tombstone is never erased.
	afterEpoch, afterOK := c.patRevEpoch(ctx)
	if !afterOK || afterEpoch != expectedEpoch {
		_ = compareAndDeleteScript.Run(ctx, c.client, []string{key}, val).Err()
	}
}

func (c *RedisTokenCache) InvalidatePAT(ctx context.Context, tokenHash string) {
	if c == nil || c.client == nil || strings.TrimSpace(tokenHash) == "" {
		return
	}
	c.invalidations.Add(1)
	_ = c.client.Incr(ctx, c.patRevEpochKey()).Err()
	if err := c.client.Set(ctx, c.patKey(tokenHash), revokedTombstone, AuthCacheTTL).Err(); err != nil {
		_ = c.client.Del(ctx, c.patKey(tokenHash)).Err()
	}
}

func (c *RedisTokenCache) InvalidateUserPATs(ctx context.Context, userID string) {
	if c == nil || c.client == nil || strings.TrimSpace(userID) == "" {
		return
	}
	c.invalidations.Add(1)
	// Increment global revocation epoch BEFORE per-user pat_gen so an in-flight SetPATIfEpoch
	// can never observe the new pat_gen while still seeing the old epoch.
	_ = c.client.Incr(ctx, c.patRevEpochKey()).Err()
	k := c.patGenKey(userID)
	_ = c.client.Incr(ctx, k).Err()
	_ = c.client.Expire(ctx, k, AuthCacheTTL*2).Err()
}

func (c *RedisTokenCache) GetDaemonToken(ctx context.Context, tokenHash string) (CachedDaemonToken, bool) {
	if c == nil || c.client == nil || strings.TrimSpace(tokenHash) == "" {
		return CachedDaemonToken{}, false
	}
	raw, err := c.client.Get(ctx, c.daemonKey(tokenHash)).Result()
	if err != nil || raw == "" || raw == revokedTombstone {
		c.misses.Add(1)
		return CachedDaemonToken{}, false
	}
	var rec CachedDaemonToken
	if err := json.Unmarshal([]byte(raw), &rec); err != nil || rec.OwnerUserID == "" {
		c.misses.Add(1)
		return CachedDaemonToken{}, false
	}
	c.hits.Add(1)
	return rec, true
}

// SetDaemonToken uses SETNX so concurrent pre-revocation reads cannot overwrite a revocation tombstone.
func (c *RedisTokenCache) SetDaemonToken(ctx context.Context, tokenHash string, rec CachedDaemonToken, expiresAt *time.Time) {
	if c == nil || c.client == nil || strings.TrimSpace(tokenHash) == "" || strings.TrimSpace(rec.OwnerUserID) == "" {
		return
	}
	ttl := ttlForExpiry(time.Now().UTC(), expiresAt)
	if ttl <= 0 {
		return
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		return
	}
	_ = c.client.SetNX(ctx, c.daemonKey(tokenHash), string(raw), ttl).Err()
}

func (c *RedisTokenCache) InvalidateDaemonToken(ctx context.Context, tokenHash string) {
	if c == nil || c.client == nil || strings.TrimSpace(tokenHash) == "" {
		return
	}
	c.invalidations.Add(1)
	if err := c.client.Set(ctx, c.daemonKey(tokenHash), revokedTombstone, AuthCacheTTL).Err(); err != nil {
		_ = c.client.Del(ctx, c.daemonKey(tokenHash)).Err()
	}
}

func (c *RedisTokenCache) Stats() (hits, misses, invalidations int64) {
	if c == nil {
		return 0, 0, 0
	}
	return c.hits.Load(), c.misses.Load(), c.invalidations.Load()
}

// ============================================================================
// In-Memory TokenCache (for deterministic unit tests)
// ============================================================================

type memCacheEntry struct {
	val       string
	expiresAt time.Time
}

type MemoryTokenCache struct {
	mu            sync.RWMutex
	pats          map[string]memCacheEntry
	patGen        map[string]int64
	patRevEpoch   int64
	daemons       map[string]memCacheEntry
	nowFunc       func() time.Time
	hits          atomic.Int64
	misses        atomic.Int64
	invalidations atomic.Int64
}

func NewMemoryTokenCache() *MemoryTokenCache {
	return &MemoryTokenCache{
		pats:    make(map[string]memCacheEntry),
		patGen:  make(map[string]int64),
		daemons: make(map[string]memCacheEntry),
	}
}

func (c *MemoryTokenCache) SetNowFunc(fn func() time.Time) {
	c.mu.Lock()
	c.nowFunc = fn
	c.mu.Unlock()
}

func (c *MemoryTokenCache) now() time.Time {
	if c.nowFunc != nil {
		return c.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (c *MemoryTokenCache) GetPAT(_ context.Context, tokenHash string) (string, bool) {
	now := c.now()
	c.mu.RLock()
	e, ok := c.pats[strings.TrimSpace(tokenHash)]
	if !ok || !e.expiresAt.After(now) || e.val == "" || e.val == revokedTombstone {
		c.mu.RUnlock()
		c.misses.Add(1)
		return "", false
	}
	uid, genStr, hasSep := strings.Cut(e.val, "|")
	curGen := c.patGen[uid]
	c.mu.RUnlock()
	if !hasSep || uid == "" || genStr != formatInt64(curGen) {
		c.misses.Add(1)
		return "", false
	}
	c.hits.Add(1)
	return uid, true
}

func formatInt64(n int64) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

func (c *MemoryTokenCache) PATRevocationEpoch(_ context.Context) int64 {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.patRevEpoch
}

func (c *MemoryTokenCache) SetPAT(ctx context.Context, tokenHash, userID string, expiresAt *time.Time) {
	c.SetPATIfEpoch(ctx, tokenHash, userID, expiresAt, c.PATRevocationEpoch(ctx))
}

func (c *MemoryTokenCache) SetPATIfEpoch(_ context.Context, tokenHash, userID string, expiresAt *time.Time, expectedEpoch int64) {
	now := c.now()
	ttl := ttlForExpiry(now, expiresAt)
	if ttl <= 0 {
		return
	}
	k := strings.TrimSpace(tokenHash)
	uid := strings.TrimSpace(userID)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.patRevEpoch != expectedEpoch {
		return
	}
	if cur, ok := c.pats[k]; ok && cur.expiresAt.After(now) && cur.val == revokedTombstone {
		return // Never overwrite a revoked tombstone
	}
	c.pats[k] = memCacheEntry{val: uid + "|" + formatInt64(c.patGen[uid]), expiresAt: now.Add(ttl)}
}

func (c *MemoryTokenCache) InvalidatePAT(_ context.Context, tokenHash string) {
	now := c.now()
	c.invalidations.Add(1)
	c.mu.Lock()
	c.pats[strings.TrimSpace(tokenHash)] = memCacheEntry{val: revokedTombstone, expiresAt: now.Add(AuthCacheTTL)}
	c.patRevEpoch++
	c.mu.Unlock()
}

func (c *MemoryTokenCache) InvalidateUserPATs(_ context.Context, userID string) {
	uid := strings.TrimSpace(userID)
	if uid == "" {
		return
	}
	c.invalidations.Add(1)
	c.mu.Lock()
	c.patGen[uid]++
	c.patRevEpoch++
	c.mu.Unlock()
}

func (c *MemoryTokenCache) GetDaemonToken(_ context.Context, tokenHash string) (CachedDaemonToken, bool) {
	now := c.now()
	c.mu.RLock()
	e, ok := c.daemons[strings.TrimSpace(tokenHash)]
	c.mu.RUnlock()
	if !ok || !e.expiresAt.After(now) || e.val == "" || e.val == revokedTombstone {
		c.misses.Add(1)
		return CachedDaemonToken{}, false
	}
	var rec CachedDaemonToken
	if err := json.Unmarshal([]byte(e.val), &rec); err != nil || rec.OwnerUserID == "" {
		c.misses.Add(1)
		return CachedDaemonToken{}, false
	}
	c.hits.Add(1)
	return rec, true
}

func (c *MemoryTokenCache) SetDaemonToken(_ context.Context, tokenHash string, rec CachedDaemonToken, expiresAt *time.Time) {
	now := c.now()
	ttl := ttlForExpiry(now, expiresAt)
	if ttl <= 0 {
		return
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		return
	}
	k := strings.TrimSpace(tokenHash)
	c.mu.Lock()
	defer c.mu.Unlock()
	if cur, ok := c.daemons[k]; ok && cur.expiresAt.After(now) {
		return // SETNX semantics
	}
	c.daemons[k] = memCacheEntry{val: string(raw), expiresAt: now.Add(ttl)}
}

func (c *MemoryTokenCache) InvalidateDaemonToken(_ context.Context, tokenHash string) {
	now := c.now()
	c.invalidations.Add(1)
	c.mu.Lock()
	c.daemons[strings.TrimSpace(tokenHash)] = memCacheEntry{val: revokedTombstone, expiresAt: now.Add(AuthCacheTTL)}
	c.mu.Unlock()
}

func (c *MemoryTokenCache) Stats() (hits, misses, invalidations int64) {
	return c.hits.Load(), c.misses.Load(), c.invalidations.Load()
}
