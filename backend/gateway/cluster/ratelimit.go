package cluster

import (
	"context"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

// RateLimitBackend provides distributed fixed-window counters across gateway nodes.
type RateLimitBackend interface {
	Allow(ctx context.Context, key string, limit int, window time.Duration) (allowed bool, retryAfter time.Duration, err error)
}

var fixedWindowRateLimitScript = redis.NewScript(`
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[1]))
end
local ttl = redis.call("PTTL", KEYS[1])
return {current, ttl}
`)

type RedisRateLimitBackend struct {
	client    redis.UniversalClient
	keyPrefix string
}

func NewRedisRateLimitBackend(client redis.UniversalClient, keyPrefix string) *RedisRateLimitBackend {
	prefix := strings.TrimSpace(keyPrefix)
	if prefix == "" {
		prefix = "chatbot"
	}
	return &RedisRateLimitBackend{
		client:    client,
		keyPrefix: prefix,
	}
}

func (b *RedisRateLimitBackend) Allow(ctx context.Context, key string, limit int, window time.Duration) (bool, time.Duration, error) {
	if b == nil || b.client == nil || limit <= 0 || window <= 0 {
		return true, 0, nil
	}
	fullKey := b.keyPrefix + ":rl:" + strings.TrimSpace(key)
	vals, err := fixedWindowRateLimitScript.Run(ctx, b.client, []string{fullKey}, window.Milliseconds()).Int64Slice()
	if err != nil {
		return false, 0, err
	}
	if len(vals) < 2 {
		return true, 0, nil
	}
	count := vals[0]
	ttlMs := vals[1]
	if count <= int64(limit) {
		return true, 0, nil
	}
	retry := time.Duration(ttlMs) * time.Millisecond
	if retry < time.Second {
		retry = time.Second
	}
	return false, retry, nil
}
