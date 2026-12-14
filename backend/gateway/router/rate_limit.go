package router

import (
	"context"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"chatbot/backend/gateway/cluster"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/response"
	"github.com/cloudwego/hertz/pkg/app"
)

const (
	defaultInviteRateLimitPerMin = 60
	defaultAuthRateLimitPerMin   = 60
	defaultDaemonRateLimitPerMin = 120
	rateLimitCleanupInterval     = 5 * time.Minute
	rateLimitMaxEntries          = 10000
)

type rateLimitBucket struct {
	tokens     float64
	lastRefill time.Time
}

type ipRateLimiter struct {
	mu          sync.Mutex
	scope       string
	limit       int
	rate        float64
	burst       float64
	window      time.Duration
	backend     cluster.RateLimitBackend
	nowFunc     func() time.Time
	entries     map[string]*rateLimitBucket
	lastCleanup time.Time
}

func newIPRateLimiter(limit int, window time.Duration) *ipRateLimiter {
	return newScopedIPRateLimiter("invite", limit, window, nil)
}

func newScopedIPRateLimiter(scope string, limit int, window time.Duration, backend cluster.RateLimitBackend) *ipRateLimiter {
	if limit <= 0 {
		limit = defaultInviteRateLimitPerMin
	}
	if window <= 0 {
		window = time.Minute
	}
	if strings.TrimSpace(scope) == "" {
		scope = "default"
	}
	now := time.Now().UTC()
	return &ipRateLimiter{
		scope:       scope,
		limit:       limit,
		rate:        float64(limit) / window.Seconds(),
		burst:       float64(limit),
		window:      window,
		backend:     backend,
		nowFunc:     func() time.Time { return time.Now().UTC() },
		entries:     make(map[string]*rateLimitBucket),
		lastCleanup: now,
	}
}

func rateLimitPerMinFromEnv(envKey string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(envKey))
	if raw == "" {
		return fallback
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return fallback
	}
	return n
}

func inviteRateLimitPerMinFromEnv() int {
	return rateLimitPerMinFromEnv("INVITE_RATE_LIMIT_PER_MIN", defaultInviteRateLimitPerMin)
}

func authRateLimitPerMinFromEnv() int {
	return rateLimitPerMinFromEnv("AUTH_RATE_LIMIT_PER_MIN", defaultAuthRateLimitPerMin)
}

func daemonRateLimitPerMinFromEnv() int {
	return rateLimitPerMinFromEnv("DAEMON_RATE_LIMIT_PER_MIN", defaultDaemonRateLimitPerMin)
}

func (l *ipRateLimiter) Allow(ip string) bool {
	return l.AllowContext(context.Background(), ip)
}

func (l *ipRateLimiter) AllowContext(ctx context.Context, ip string) bool {
	if l == nil {
		return true
	}
	key := strings.TrimSpace(ip)
	if key == "" {
		key = "unknown"
	}
	if l.backend != nil {
		rlCtx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		allowed, _, err := l.backend.Allow(rlCtx, l.scope+":"+key, l.limit, l.window)
		cancel()
		if err == nil {
			return allowed
		}
		// Fall through to in-memory limiter on transient Redis error.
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
		if !limiter.AllowContext(ctx, c.ClientIP()) {
			response.Abort(c, errno.New(http.StatusTooManyRequests, "TOO_MANY_REQUESTS", "请求过于频繁，请稍后再试"))
			return
		}
		c.Next(ctx)
	}
}
