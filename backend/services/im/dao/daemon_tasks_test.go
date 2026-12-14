package dao

import (
	"context"
	"testing"
	"time"
)

func TestMemoryDaemonTaskStoreLifecycleAndIdempotency(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryDaemonTaskStore()
	now := time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)
	store.nowFunc = func() time.Time { return now }

	if err := store.UpsertRunningTask(ctx, DaemonTaskRecord{
		TaskID:      "task-1",
		RuntimeID:   "win-pc:claude",
		DaemonID:    "win-pc",
		BootID:      "boot-aaa",
		AgentID:     "agent-1",
		OwnerUserID: "user-1",
		WorkspaceID: "ws-1",
		GroupID:     "grp-1",
		MessageID:   "msg-1",
	}); err != nil {
		t.Fatalf("UpsertRunningTask failed: %v", err)
	}

	if err := store.UpdateTaskProgress(ctx, "task-1", "partial text", "thinking", `[{"type":"text","text":"partial text"}]`, "sess-1"); err != nil {
		t.Fatalf("UpdateTaskProgress failed: %v", err)
	}

	rec, ok, err := store.GetTask(ctx, "task-1")
	if err != nil || !ok {
		t.Fatalf("GetTask = (%+v, %v, %v)", rec, ok, err)
	}
	if rec.TextBuf != "partial text" || rec.BootID != "boot-aaa" || rec.SessionID != "sess-1" {
		t.Fatalf("unexpected record: %+v", rec)
	}

	// ListRunningTasksByRuntimes finds it.
	running, err := store.ListRunningTasksByRuntimes(ctx, []string{"win-pc:claude"})
	if err != nil || len(running) != 1 || running[0].TaskID != "task-1" {
		t.Fatalf("ListRunningTasksByRuntimes = (%+v, %v)", running, err)
	}

	// Atomic terminal transition: first call changes, second call is idempotent no-op returning existingStatus.
	changed, status, err := store.TransitionTaskTerminal(ctx, "task-1", DaemonTaskStatusSucceeded)
	if err != nil || !changed || status != DaemonTaskStatusSucceeded {
		t.Fatalf("first TransitionTaskTerminal = (%v, %q, %v), want (true, succeeded, nil)", changed, status, err)
	}
	changed2, status2, err := store.TransitionTaskTerminal(ctx, "task-1", DaemonTaskStatusFailed)
	if err != nil || changed2 || status2 != DaemonTaskStatusSucceeded {
		t.Fatalf("second TransitionTaskTerminal = (%v, %q, %v), want (false, succeeded, nil)", changed2, status2, err)
	}

	// Prune old terminal rows.
	if err := store.PruneOldTerminalTasks(ctx, now.Add(time.Minute)); err != nil {
		t.Fatalf("PruneOldTerminalTasks failed: %v", err)
	}
	if _, exists, _ := store.GetTask(ctx, "task-1"); exists {
		t.Fatal("expected pruned terminal task to be deleted")
	}
}
