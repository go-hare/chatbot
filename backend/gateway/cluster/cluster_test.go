package cluster

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestBuildUniversalOptionsModes(t *testing.T) {
	t.Run("standalone", func(t *testing.T) {
		opts, err := BuildUniversalOptions(RedisConfig{
			Addr: "127.0.0.1:6379",
			DB:   2,
		})
		if err != nil {
			t.Fatalf("BuildUniversalOptions: %v", err)
		}
		if len(opts.Addrs) != 1 || opts.Addrs[0] != "127.0.0.1:6379" || opts.DB != 2 {
			t.Fatalf("unexpected standalone opts: %+v", opts)
		}
	})

	t.Run("cluster multi-addr forces DB 0", func(t *testing.T) {
		opts, err := BuildUniversalOptions(RedisConfig{
			Addr:        "10.0.0.1:6379, 10.0.0.2:6379",
			DB:          3,
			ClusterMode: true,
		})
		if err != nil {
			t.Fatalf("BuildUniversalOptions: %v", err)
		}
		if len(opts.Addrs) != 2 || opts.Addrs[1] != "10.0.0.2:6379" || opts.DB != 0 {
			t.Fatalf("unexpected cluster opts: %+v", opts)
		}
	})

	t.Run("sentinel", func(t *testing.T) {
		opts, err := BuildUniversalOptions(RedisConfig{
			Addr:       "10.0.0.1:26379,10.0.0.2:26379",
			MasterName: "mymaster",
			DB:         1,
		})
		if err != nil {
			t.Fatalf("BuildUniversalOptions: %v", err)
		}
		if opts.MasterName != "mymaster" || len(opts.Addrs) != 2 || opts.DB != 1 {
			t.Fatalf("unexpected sentinel opts: %+v", opts)
		}
	})

	t.Run("redis url", func(t *testing.T) {
		opts, err := BuildUniversalOptions(RedisConfig{
			URL: "redis://:secret@redis.internal:6380/4",
		})
		if err != nil {
			t.Fatalf("BuildUniversalOptions: %v", err)
		}
		if len(opts.Addrs) != 1 || opts.Addrs[0] != "redis.internal:6380" || opts.Password != "secret" || opts.DB != 4 {
			t.Fatalf("unexpected url opts: %+v", opts)
		}
	})
}

func TestStreamMinID(t *testing.T) {
	now := time.UnixMilli(1_700_000_300_000)
	if got := StreamMinID(now, 0); got != "1700000300000-0" {
		t.Fatalf("zero grace want 1700000300000-0, got %q", got)
	}
	if got := StreamMinID(now, 5*time.Minute); got != "1700000000000-0" {
		t.Fatalf("5m grace want 1700000000000-0, got %q", got)
	}
}

func TestMemoryTokenCachePATAndDaemonRevocation(t *testing.T) {
	ctx := context.Background()
	cache := NewMemoryTokenCache()

	// Daemon token populate -> hit -> revoke tombstone blocks stale SetNX repopulation.
	dt := CachedDaemonToken{
		TokenID:     "dt-1",
		OwnerUserID: "user-1",
		DaemonID:    "pc-1",
		WorkspaceID: "ws-1",
	}
	cache.SetDaemonToken(ctx, "hash-dt-1", dt, nil)
	gotDT, hit := cache.GetDaemonToken(ctx, "hash-dt-1")
	if !hit || gotDT.TokenID != "dt-1" || gotDT.WorkspaceID != "ws-1" {
		t.Fatalf("expected daemon token cache hit, got (%+v, %v)", gotDT, hit)
	}

	cache.InvalidateDaemonToken(ctx, "hash-dt-1")
	if _, hit := cache.GetDaemonToken(ctx, "hash-dt-1"); hit {
		t.Fatalf("expected cache miss immediately after InvalidateDaemonToken")
	}
	// Stale concurrent SetNX MUST NOT overwrite the revocation tombstone!
	cache.SetDaemonToken(ctx, "hash-dt-1", dt, nil)
	if _, hit := cache.GetDaemonToken(ctx, "hash-dt-1"); hit {
		t.Fatalf("stale SetDaemonToken must not overwrite revocation tombstone")
	}

	// PAT cache populate -> hit -> InvalidateUserPATs bumps generation so cached PAT misses immediately.
	cache.SetPAT(ctx, "hash-pat-1", "user-1", nil)
	cache.SetPAT(ctx, "hash-pat-2", "user-1", nil)
	if uid, hit := cache.GetPAT(ctx, "hash-pat-1"); !hit || uid != "user-1" {
		t.Fatalf("expected PAT cache hit, got (%q, %v)", uid, hit)
	}

	cache.InvalidateUserPATs(ctx, "user-1")
	if _, hit := cache.GetPAT(ctx, "hash-pat-1"); hit {
		t.Fatalf("expected hash-pat-1 miss after InvalidateUserPATs")
	}
	if _, hit := cache.GetPAT(ctx, "hash-pat-2"); hit {
		t.Fatalf("expected hash-pat-2 miss after InvalidateUserPATs")
	}

	// Re-populating a valid surviving PAT under the new generation works cleanly.
	epochBefore := cache.PATRevocationEpoch(ctx)
	cache.SetPATIfEpoch(ctx, "hash-pat-2", "user-1", nil, epochBefore)
	if uid, hit := cache.GetPAT(ctx, "hash-pat-2"); !hit || uid != "user-1" {
		t.Fatalf("expected fresh PAT cache hit after gen bump, got (%q, %v)", uid, hit)
	}

	// Concurrent pre-revocation DB read (stale epoch) MUST NOT resurrect a revoked PAT!
	staleEpoch := cache.PATRevocationEpoch(ctx)
	cache.InvalidateUserPATs(ctx, "user-1")
	cache.SetPATIfEpoch(ctx, "hash-pat-1", "user-1", nil, staleEpoch)
	if _, hit := cache.GetPAT(ctx, "hash-pat-1"); hit {
		t.Fatalf("stale-epoch SetPATIfEpoch must not resurrect revoked PAT")
	}

	hits, misses, invs := cache.Stats()
	if hits < 3 || misses < 4 || invs < 2 {
		t.Fatalf("unexpected cache stats hits=%d misses=%d invalidations=%d", hits, misses, invs)
	}
	if !strings.HasPrefix(StreamMinID(time.Now(), time.Minute), "1") {
		t.Fatalf("expected epoch-ms prefix from StreamMinID")
	}
}
