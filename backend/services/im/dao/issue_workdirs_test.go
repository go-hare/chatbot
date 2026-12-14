package dao_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/dao"
)

func runIssueWorkdirStoreSuite(t *testing.T, store dao.IssueWorkdirStore) {
	t.Helper()
	ctx := context.Background()

	t.Run("validation rejects invalid inputs and accepts boundary length", func(t *testing.T) {
		if err := store.SetIssueWorkdir(ctx, "  ", "grp-1", "ws-default", "/tmp/a", "user-self"); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("empty issueID err=%v, want 400", err)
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
			err := store.SetIssueWorkdir(ctx, "iss-bad", "grp-bad", "ws-default", bad, "user-self")
			if errno.Code(err) != http.StatusBadRequest {
				t.Fatalf("SetIssueWorkdir(%q) err=%v, want 400", bad, err)
			}
			if appErr := errno.FromError(err); appErr == nil || appErr.Reason != "INVALID_ARGUMENT" {
				t.Fatalf("SetIssueWorkdir(%q) reason=%+v, want INVALID_ARGUMENT", bad, appErr)
			}
		}

		exact1024 := "/" + strings.Repeat("目", 1023)
		if err := store.SetIssueWorkdir(ctx, "iss-boundary", "grp-boundary", "ws-default", exact1024, "user-self"); err != nil {
			t.Fatalf("1024-rune path failed: %v", err)
		}
		got, err := store.GetWorkdirByGroupID(ctx, "grp-boundary")
		if err != nil || got != exact1024 {
			t.Fatalf("GetWorkdirByGroupID(grp-boundary) = (%q, %v), want exact 1024-rune path", got, err)
		}
		if err := store.DeleteByIssueID(ctx, "iss-boundary"); err != nil {
			t.Fatalf("cleanup DeleteByIssueID failed: %v", err)
		}
	})

	t.Run("upsert, batch lookup, group lookup, clear, and delete lifecycle", func(t *testing.T) {
		// Empty inputs return empty results without error.
		emptyMap, err := store.GetWorkdirsByIssueIDs(ctx, nil)
		if err != nil || len(emptyMap) != 0 {
			t.Fatalf("GetWorkdirsByIssueIDs(nil) = (%v, %v), want empty map", emptyMap, err)
		}
		emptyDir, err := store.GetWorkdirByGroupID(ctx, "   ")
		if err != nil || emptyDir != "" {
			t.Fatalf("GetWorkdirByGroupID(blank) = (%q, %v), want empty", emptyDir, err)
		}
		missingDir, err := store.GetWorkdirByGroupID(ctx, "grp-missing")
		if err != nil || missingDir != "" {
			t.Fatalf("GetWorkdirByGroupID(missing) = (%q, %v), want empty", missingDir, err)
		}

		// Set with surrounding spaces -> trimmed.
		if err := store.SetIssueWorkdir(ctx, "iss-1", "grp-1", "ws-default", "  /tmp/project-one  ", "user-self"); err != nil {
			t.Fatalf("SetIssueWorkdir(iss-1) failed: %v", err)
		}
		if err := store.SetIssueWorkdir(ctx, "iss-2", "grp-2", "ws-default", "/tmp/project-two", "user-self"); err != nil {
			t.Fatalf("SetIssueWorkdir(iss-2) failed: %v", err)
		}

		// Batch lookup with duplicates and missing ID.
		batch, err := store.GetWorkdirsByIssueIDs(ctx, []string{"iss-1", "iss-2", "iss-1", "iss-missing", ""})
		if err != nil {
			t.Fatalf("GetWorkdirsByIssueIDs failed: %v", err)
		}
		if len(batch) != 2 || batch["iss-1"] != "/tmp/project-one" || batch["iss-2"] != "/tmp/project-two" {
			t.Fatalf("unexpected batch result: %+v", batch)
		}

		// Group lookup.
		dir1, err := store.GetWorkdirByGroupID(ctx, "grp-1")
		if err != nil || dir1 != "/tmp/project-one" {
			t.Fatalf("GetWorkdirByGroupID(grp-1) = (%q, %v), want /tmp/project-one", dir1, err)
		}

		// Upsert on conflict updates workdir and group_id.
		if err := store.SetIssueWorkdir(ctx, "iss-1", "grp-1b", "ws-default", "/tmp/project-one-v2", "user-zhou"); err != nil {
			t.Fatalf("upsert SetIssueWorkdir(iss-1) failed: %v", err)
		}
		oldGrpDir, err := store.GetWorkdirByGroupID(ctx, "grp-1")
		if err != nil || oldGrpDir != "" {
			t.Fatalf("old group lookup after upsert = (%q, %v), want empty", oldGrpDir, err)
		}
		newGrpDir, err := store.GetWorkdirByGroupID(ctx, "grp-1b")
		if err != nil || newGrpDir != "/tmp/project-one-v2" {
			t.Fatalf("new group lookup after upsert = (%q, %v), want /tmp/project-one-v2", newGrpDir, err)
		}

		// Clearing with whitespace-only workdir deletes the row.
		if err := store.SetIssueWorkdir(ctx, "iss-1", "grp-1b", "ws-default", "   ", "user-self"); err != nil {
			t.Fatalf("clear SetIssueWorkdir(iss-1) failed: %v", err)
		}
		afterClear, err := store.GetWorkdirsByIssueIDs(ctx, []string{"iss-1", "iss-2"})
		if err != nil || len(afterClear) != 1 || afterClear["iss-1"] != "" || afterClear["iss-2"] != "/tmp/project-two" {
			t.Fatalf("after clear batch = (%+v, %v), want only iss-2", afterClear, err)
		}
		clearedGrpDir, err := store.GetWorkdirByGroupID(ctx, "grp-1b")
		if err != nil || clearedGrpDir != "" {
			t.Fatalf("after clear GetWorkdirByGroupID = (%q, %v), want empty", clearedGrpDir, err)
		}

		// Explicit DeleteByIssueID removes iss-2 and is idempotent.
		if err := store.DeleteByIssueID(ctx, "iss-2"); err != nil {
			t.Fatalf("DeleteByIssueID(iss-2) failed: %v", err)
		}
		if err := store.DeleteByIssueID(ctx, "iss-2"); err != nil {
			t.Fatalf("idempotent DeleteByIssueID(iss-2) failed: %v", err)
		}
		if err := store.DeleteByIssueID(ctx, ""); err != nil {
			t.Fatalf("DeleteByIssueID(empty) failed: %v", err)
		}
		dir2, err := store.GetWorkdirByGroupID(ctx, "grp-2")
		if err != nil || dir2 != "" {
			t.Fatalf("after delete GetWorkdirByGroupID(grp-2) = (%q, %v), want empty", dir2, err)
		}

		// DeleteByGroupID removes rows bound to a dissolved group and is idempotent.
		if err := store.SetIssueWorkdir(ctx, "iss-3", "grp-3", "ws-default", "/tmp/project-three", "user-self"); err != nil {
			t.Fatalf("SetIssueWorkdir(iss-3) failed: %v", err)
		}
		if err := store.DeleteByGroupID(ctx, "grp-3"); err != nil {
			t.Fatalf("DeleteByGroupID(grp-3) failed: %v", err)
		}
		if dir3, err := store.GetWorkdirByGroupID(ctx, "grp-3"); err != nil || dir3 != "" {
			t.Fatalf("after DeleteByGroupID(grp-3) = (%q, %v), want empty", dir3, err)
		}
		if err := store.DeleteByGroupID(ctx, ""); err != nil {
			t.Fatalf("DeleteByGroupID(empty) failed: %v", err)
		}
	})
}

func TestMemoryIssueWorkdirStore(t *testing.T) {
	store := dao.NewMemoryIssueWorkdirStore()
	runIssueWorkdirStoreSuite(t, store)
}

func TestPostgresIssueWorkdirStore(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	if err := db.GORM().Exec(`TRUNCATE TABLE issue_workdirs`).Error; err != nil {
		t.Fatalf("truncate issue_workdirs failed: %v", err)
	}
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_ = db.GORM().Exec(`TRUNCATE TABLE issue_workdirs`).Error
		_, _ = dao.NewPostgresStore(db)
	})

	store, err := dao.NewPostgresIssueWorkdirStore(db.GORM())
	if err != nil {
		t.Fatalf("NewPostgresIssueWorkdirStore failed: %v", err)
	}
	runIssueWorkdirStoreSuite(t, store)

	t.Run("auto-migration recreates issue_workdirs table and group_id partial index", func(t *testing.T) {
		if err := db.GORM().Exec(`DROP TABLE IF EXISTS issue_workdirs`).Error; err != nil {
			t.Fatalf("drop issue_workdirs failed: %v", err)
		}
		if _, err := dao.NewPostgresIssueWorkdirStore(db.GORM()); err != nil {
			t.Fatalf("NewPostgresIssueWorkdirStore auto-migration failed: %v", err)
		}
		if !db.GORM().Migrator().HasTable("issue_workdirs") {
			t.Fatal("issue_workdirs table not recreated by NewPostgresIssueWorkdirStore")
		}
		var idxCount int64
		if err := db.GORM().Raw(
			`SELECT COUNT(*) FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ?`,
			"idx_issue_workdirs_group_id",
		).Scan(&idxCount).Error; err != nil || idxCount != 1 {
			t.Fatalf("expected idx_issue_workdirs_group_id to exist (count=%d err=%v)", idxCount, err)
		}

		// Also verify PostgresStore.seedIfEmpty recreates it when dropped.
		if err := db.GORM().Exec(`DROP TABLE IF EXISTS issue_workdirs`).Error; err != nil {
			t.Fatalf("drop issue_workdirs failed: %v", err)
		}
		if _, err := dao.NewPostgresStore(db); err != nil {
			t.Fatalf("NewPostgresStore seedIfEmpty auto-migration failed: %v", err)
		}
		if !db.GORM().Migrator().HasTable("issue_workdirs") {
			t.Fatal("issue_workdirs table not recreated by PostgresStore.seedIfEmpty")
		}
		idxCount = 0
		if err := db.GORM().Raw(
			`SELECT COUNT(*) FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ?`,
			"idx_issue_workdirs_group_id",
		).Scan(&idxCount).Error; err != nil || idxCount != 1 {
			t.Fatalf("expected idx_issue_workdirs_group_id recreated by seedIfEmpty (count=%d err=%v)", idxCount, err)
		}
	})
}
