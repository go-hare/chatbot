package router

import (
	"context"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/response"
	"github.com/cloudwego/hertz/pkg/app"
)

const (
	defaultInviteRateLimitPerMin = 60
	rateLimitCleanupInterval     = 5 * time.Minute
	rateLimitMaxEntries          = 10000
)

type rateLimitBucket struct {
	tokens     float64
	lastRefill time.Time
}

type ipRateLimiter struct {
	mu          sync.Mutex
	rate        float64
	burst       float64
	window      time.Duration
	nowFunc     func() time.Time
	entries     map[string]*rateLimitBucket
	lastCleanup time.Time
}

func newIPRateLimiter(limit int, window time.Duration) *ipRateLimiter {
	if limit <= 0 {
		limit = defaultInviteRateLimitPerMin
	}
	if window <= 0 {
		window = time.Minute
	}
	now := time.Now().UTC()
	return &ipRateLimiter{
		rate:        float64(limit) / window.Seconds(),
		burst:       float64(limit),
		window:      window,
		nowFunc:     func() time.Time { return time.Now().UTC() },
		entries:     make(map[string]*rateLimitBucket),
		lastCleanup: now,
	}
}

func inviteRateLimitPerMinFromEnv() int {
	raw := strings.TrimSpace(os.Getenv("INVITE_RATE_LIMIT_PER_MIN"))
	if raw == "" {
		return defaultInviteRateLimitPerMin
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return defaultInviteRateLimitPerMin
	}
	return n
}

func (l *ipRateLimiter) Allow(ip string) bool {
	if l == nil {
		return true
	}
	key := strings.TrimSpace(ip)
	if key == "" {
		key = "unknown"
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.nowFunc()
	if now.Sub(l.lastCleanup) >= rateLimitCleanupInterval || len(l.entries) >= rateLimitMaxEntries {
		l.cleanupLocked(now)
	}

	b, ok := l.entries[key]
	if !ok {
		if len(l.entries) >= rateLimitMaxEntries {
			// Drop all stale entries; if still at cap under extreme IP spray, reset map to bound memory.
			clear(l.entries)
		}
		b = &rateLimitBucket{
			tokens:     l.burst,
			lastRefill: now,
		}
		l.entries[key] = b
	} else {
		elapsed := now.Sub(b.lastRefill).Seconds()
		if elapsed > 0 {
			b.tokens += elapsed * l.rate
			if b.tokens > l.burst {
				b.tokens = l.burst
			}
			b.lastRefill = now
		}
	}

	if b.tokens < 1.0 {
		return false
	}
	b.tokens -= 1.0
	return true
}

func (l *ipRateLimiter) cleanupLocked(now time.Time) {
	staleAfter := 2 * l.window
	for k, b := range l.entries {
		if now.Sub(b.lastRefill) >= staleAfter {
			delete(l.entries, k)
		}
	}
	l.lastCleanup = now
}

func rateLimitMiddleware(limiter *ipRateLimiter) app.HandlerFunc {
	return func(ctx context.Context, c *app.RequestContext) {
		if !limiter.Allow(c.ClientIP()) {
			response.Abort(c, errno.New(http.StatusTooManyRequests, "TOO_MANY_REQUESTS", "请求过于频繁，请稍后再试"))
			return
		}
		c.Next(ctx)
	}
}
