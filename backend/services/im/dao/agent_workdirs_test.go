package dao_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/dao"
)

func runAgentWorkdirStoreSuite(t *testing.T, store dao.AgentWorkdirStore) {
	t.Helper()
	ctx := context.Background()

	t.Run("validation rejects invalid inputs and accepts boundary length", func(t *testing.T) {
		if err := store.SetAgentWorkdir(ctx, "  ", "/tmp/a", "user-self"); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("empty agentID err=%v, want 400", err)
		}

		badPaths := []string{
			"/tmp/demo\x00evil",
			"/tmp/demo\nevil",
			"/tmp/demo\revil",
			"/tmp/demo\r\nevil",
			"\n",
			"/tmp/demo\tevil",
			"/tmp/demo\x1b[31m",
			"/tmp/demo\x7f",
			strings.Repeat("a", 1025),
			"/" + strings.Repeat("目", 1024),
		}
		for _, bad := range badPaths {
			err := store.SetAgentWorkdir(ctx, "agent-bad", bad, "user-self")
			if errno.Code(err) != http.StatusBadRequest {
				t.Fatalf("SetAgentWorkdir(%q) err=%v, want 400", bad, err)
			}
			if appErr := errno.FromError(err); appErr == nil || appErr.Reason != "INVALID_ARGUMENT" {
				t.Fatalf("SetAgentWorkdir(%q) reason=%+v, want INVALID_ARGUMENT", bad, appErr)
			}
		}

		exact1024 := "/" + strings.Repeat("目", 1023)
		if err := store.SetAgentWorkdir(ctx, "agent-boundary", exact1024, "user-self"); err != nil {
			t.Fatalf("1024-rune path failed: %v", err)
		}
		got, err := store.GetWorkdirByAgentID(ctx, "agent-boundary")
		if err != nil || got != exact1024 {
			t.Fatalf("GetWorkdirByAgentID(agent-boundary) = (%q, %v), want exact 1024-rune path", got, err)
		}
		if err := store.SetAgentWorkdir(ctx, "agent-boundary", "", "user-self"); err != nil {
			t.Fatalf("cleanup clear SetAgentWorkdir failed: %v", err)
		}
	})

	t.Run("upsert, batch lookup, single lookup, and clear lifecycle", func(t *testing.T) {
		emptyMap, err := store.GetWorkdirsByAgentIDs(ctx, nil)
		if err != nil || len(emptyMap) != 0 {
			t.Fatalf("GetWorkdirsByAgentIDs(nil) = (%v, %v), want empty map", emptyMap, err)
		}
		emptyDir, err := store.GetWorkdirByAgentID(ctx, "   ")
		if err != nil || emptyDir != "" {
			t.Fatalf("GetWorkdirByAgentID(blank) = (%q, %v), want empty", emptyDir, err)
		}
		missingDir, err := store.GetWorkdirByAgentID(ctx, "agent-missing")
		if err != nil || missingDir != "" {
			t.Fatalf("GetWorkdirByAgentID(missing) = (%q, %v), want empty", missingDir, err)
		}

		// Set with surrounding spaces -> trimmed.
		if err := store.SetAgentWorkdir(ctx, "agent-1", "  /tmp/agent-one  ", "user-self"); err != nil {
			t.Fatalf("SetAgentWorkdir(agent-1) failed: %v", err)
		}
		if err := store.SetAgentWorkdir(ctx, "agent-2", "/tmp/agent-two", "user-self"); err != nil {
			t.Fatalf("SetAgentWorkdir(agent-2) failed: %v", err)
		}

		// Batch lookup with duplicates and missing ID.
		batch, err := store.GetWorkdirsByAgentIDs(ctx, []string{"agent-1", "agent-2", "agent-1", "agent-missing", ""})
		if err != nil {
			t.Fatalf("GetWorkdirsByAgentIDs failed: %v", err)
		}
		if len(batch) != 2 || batch["agent-1"] != "/tmp/agent-one" || batch["agent-2"] != "/tmp/agent-two" {
			t.Fatalf("unexpected batch result: %+v", batch)
		}

		// Single lookup.
		dir1, err := store.GetWorkdirByAgentID(ctx, "agent-1")
		if err != nil || dir1 != "/tmp/agent-one" {
			t.Fatalf("GetWorkdirByAgentID(agent-1) = (%q, %v), want /tmp/agent-one", dir1, err)
		}

		// Upsert on conflict updates workdir.
		if err := store.SetAgentWorkdir(ctx, "agent-1", "/tmp/agent-one-v2", "user-zhou"); err != nil {
			t.Fatalf("upsert SetAgentWorkdir(agent-1) failed: %v", err)
		}
		updatedDir, err := store.GetWorkdirByAgentID(ctx, "agent-1")
		if err != nil || updatedDir != "/tmp/agent-one-v2" {
			t.Fatalf("GetWorkdirByAgentID(agent-1) after upsert = (%q, %v), want /tmp/agent-one-v2", updatedDir, err)
		}

		// Clearing with whitespace-only workdir deletes the row.
		if err := store.SetAgentWorkdir(ctx, "agent-1", "   ", "user-self"); err != nil {
			t.Fatalf("clear SetAgentWorkdir(agent-1) failed: %v", err)
		}
		afterClear, err := store.GetWorkdirsByAgentIDs(ctx, []string{"agent-1", "agent-2"})
		if err != nil || len(afterClear) != 1 || afterClear["agent-1"] != "" || afterClear["agent-2"] != "/tmp/agent-two" {
			t.Fatalf("after clear batch = (%+v, %v), want only agent-2", afterClear, err)
		}
		clearedDir, err := store.GetWorkdirByAgentID(ctx, "agent-1")
		if err != nil || clearedDir != "" {
			t.Fatalf("after clear GetWorkdirByAgentID = (%q, %v), want empty", clearedDir, err)
		}

		// Idempotent clear on missing row and cleanup agent-2.
		if err := store.SetAgentWorkdir(ctx, "agent-1", "", "user-self"); err != nil {
			t.Fatalf("idempotent clear SetAgentWorkdir(agent-1) failed: %v", err)
		}
		if err := store.SetAgentWorkdir(ctx, "agent-2", "", "user-self"); err != nil {
			t.Fatalf("clear SetAgentWorkdir(agent-2) failed: %v", err)
		}
		dir2, err := store.GetWorkdirByAgentID(ctx, "agent-2")
		if err != nil || dir2 != "" {
			t.Fatalf("after clear GetWorkdirByAgentID(agent-2) = (%q, %v), want empty", dir2, err)
		}
	})
}

func TestMemoryAgentWorkdirStore(t *testing.T) {
	store := dao.NewMemoryAgentWorkdirStore()
	runAgentWorkdirStoreSuite(t, store)
}

func TestPostgresAgentWorkdirStore(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	if err := db.GORM().Exec(`TRUNCATE TABLE agent_workdirs`).Error; err != nil {
		t.Fatalf("truncate agent_workdirs failed: %v", err)
	}
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_ = db.GORM().Exec(`TRUNCATE TABLE agent_workdirs`).Error
		_, _ = dao.NewPostgresStore(db)
	})

	store, err := dao.NewPostgresAgentWorkdirStore(db.GORM())
	if err != nil {
		t.Fatalf("NewPostgresAgentWorkdirStore failed: %v", err)
	}
	runAgentWorkdirStoreSuite(t, store)

	t.Run("auto-migration recreates agent_workdirs table in both store init and seedIfEmpty", func(t *testing.T) {
		if err := db.GORM().Exec(`DROP TABLE IF EXISTS agent_workdirs`).Error; err != nil {
			t.Fatalf("drop agent_workdirs failed: %v", err)
		}
		if _, err := dao.NewPostgresAgentWorkdirStore(db.GORM()); err != nil {
			t.Fatalf("NewPostgresAgentWorkdirStore auto-migration failed: %v", err)
		}
		if !db.GORM().Migrator().HasTable("agent_workdirs") {
			t.Fatal("agent_workdirs table not recreated by NewPostgresAgentWorkdirStore")
		}

		// Verify seedIfEmpty on empty DB recreates agent_workdirs.
		resetAndApplySchema(t, db)
		if err := db.GORM().Exec(`DROP TABLE IF EXISTS agent_workdirs`).Error; err != nil {
			t.Fatalf("drop agent_workdirs before empty seed failed: %v", err)
		}
		if _, err := dao.NewPostgresStore(db); err != nil {
			t.Fatalf("NewPostgresStore empty seedIfEmpty auto-migration failed: %v", err)
		}
		if !db.GORM().Migrator().HasTable("agent_workdirs") {
			t.Fatal("agent_workdirs table not recreated by PostgresStore.seedIfEmpty (empty branch)")
		}

		// Verify seedIfEmpty on non-empty DB also recreates agent_workdirs.
		if err := db.GORM().Exec(`DROP TABLE IF EXISTS agent_workdirs`).Error; err != nil {
			t.Fatalf("drop agent_workdirs before non-empty seed failed: %v", err)
		}
		if _, err := dao.NewPostgresStore(db); err != nil {
			t.Fatalf("NewPostgresStore non-empty seedIfEmpty auto-migration failed: %v", err)
		}
		if !db.GORM().Migrator().HasTable("agent_workdirs") {
			t.Fatal("agent_workdirs table not recreated by PostgresStore.seedIfEmpty (non-empty branch)")
		}
	})
}
