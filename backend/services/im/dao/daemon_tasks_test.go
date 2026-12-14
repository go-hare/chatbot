package dao

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"testing"
	"time"
)

func TestMemoryDaemonTaskStoreLifecycleAndIdempotency(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryDaemonTaskStore()
	now := time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)
	store.nowFunc = func() time.Time { return now }

	// 1. Enqueue queued task -> list queued -> atomic claim (queued -> running)
	if err := store.EnqueueTask(ctx, DaemonTaskRecord{
		TaskID:          "task-1",
		RuntimeID:       "win-pc:claude",
		DaemonID:        "win-pc",
		AgentID:         "agent-1",
		OwnerUserID:     "user-1",
		WorkspaceID:     "ws-1",
		GroupID:         "grp-1",
		MessageID:       "msg-1",
		TaskPayloadJSON: `{"taskId":"task-1"}`,
	}); err != nil {
		t.Fatalf("EnqueueTask failed: %v", err)
	}
	queued, err := store.ListQueuedTasksByRuntime(ctx, "win-pc:claude", 10)
	if err != nil || len(queued) != 1 || queued[0].Status != DaemonTaskStatusQueued {
		t.Fatalf("ListQueuedTasksByRuntime = (%+v, %v)", queued, err)
	}
	claimed1, err := store.TransitionTaskRunning(ctx, "task-1", "boot-aaa")
	if err != nil || !claimed1 {
		t.Fatalf("first TransitionTaskRunning = (%v, %v), want (true, nil)", claimed1, err)
	}
	claimed2, err := store.TransitionTaskRunning(ctx, "task-1", "boot-bbb")
	if err != nil || claimed2 {
		t.Fatalf("second TransitionTaskRunning must fail atomically, got (%v, %v)", claimed2, err)
	}

	// 2. Progress update + mid-flight supplements
	if err := store.UpdateTaskProgress(ctx, "task-1", "partial text", "thinking", `[{"type":"text","text":"partial text"}]`, "sess-1"); err != nil {
		t.Fatalf("UpdateTaskProgress failed: %v", err)
	}
	sup, err := store.CreateTaskSupplement(ctx, DaemonTaskSupplementRecord{
		TaskID:     "task-1",
		RuntimeID:  "win-pc:claude",
		GroupID:    "grp-1",
		SenderName: "测试 1",
		Prompt:     "顺便检查一下单元测试",
	})
	if err != nil || sup.ID == "" {
		t.Fatalf("CreateTaskSupplement = (%+v, %v)", sup, err)
	}
	claimedSups, err := store.ClaimPendingTaskSupplements(ctx, "task-1")
	if err != nil || len(claimedSups) != 1 || claimedSups[0].Prompt != "顺便检查一下单元测试" {
		t.Fatalf("ClaimPendingTaskSupplements = (%+v, %v)", claimedSups, err)
	}
	againSups, err := store.ClaimPendingTaskSupplements(ctx, "task-1")
	if err != nil || len(againSups) != 0 {
		t.Fatalf("second ClaimPendingTaskSupplements must be empty, got %+v", againSups)
	}

	// 3. Cancellation drain grace (running -> cancelling -> expired list -> terminal)
	changedCancel, stCancel, err := store.TransitionTaskCancelling(ctx, "task-1", now)
	if err != nil || !changedCancel || stCancel != DaemonTaskStatusCancelling {
		t.Fatalf("TransitionTaskCancelling = (%v, %q, %v)", changedCancel, stCancel, err)
	}
	// Progress updates still allowed while draining in cancelling state
	if err := store.UpdateTaskProgress(ctx, "task-1", "drained text", "thinking", `[{"type":"text","text":"drained text"}]`, "sess-1"); err != nil {
		t.Fatalf("UpdateTaskProgress during cancelling failed: %v", err)
	}
	expired, err := store.ListExpiredCancellingTasks(ctx, now.Add(61*time.Second), 10)
	if err != nil || len(expired) != 1 || expired[0].TaskID != "task-1" {
		t.Fatalf("ListExpiredCancellingTasks = (%+v, %v)", expired, err)
	}

	// 4. Atomic terminal transition from cancelling + idempotent second call
	changed, status, err := store.TransitionTaskTerminal(ctx, "task-1", DaemonTaskStatusCancelled)
	if err != nil || !changed || status != DaemonTaskStatusCancelled {
		t.Fatalf("first TransitionTaskTerminal = (%v, %q, %v), want (true, cancelled, nil)", changed, status, err)
	}
	changed2, status2, err := store.TransitionTaskTerminal(ctx, "task-1", DaemonTaskStatusFailed)
	if err != nil || changed2 || status2 != DaemonTaskStatusCancelled {
		t.Fatalf("second TransitionTaskTerminal = (%v, %q, %v), want (false, cancelled, nil)", changed2, status2, err)
	}

	// 5. Prune old terminal rows
	if err := store.PruneOldTerminalTasks(ctx, now.Add(time.Minute)); err != nil {
		t.Fatalf("PruneOldTerminalTasks failed: %v", err)
	}
	if _, exists, _ := store.GetTask(ctx, "task-1"); exists {
		t.Fatal("expected pruned terminal task to be deleted")
	}
}

func TestMemoryDaemonTokenStoreLifecycle(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryDaemonTokenStore()
	now := time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)
	store.nowFunc = func() time.Time { return now }

	exp := now.Add(24 * time.Hour)
	rec, plain, err := store.CreateDaemonToken(ctx, "user-1", "win-pc", "ws-1", "Windows Desktop", &exp)
	if err != nil {
		t.Fatalf("CreateDaemonToken failed: %v", err)
	}
	if !strings.HasPrefix(plain, DaemonTokenPrefix) {
		t.Fatalf("expected %s prefix, got %q", DaemonTokenPrefix, plain)
	}
	sum := sha256.Sum256([]byte(plain))
	hash := hex.EncodeToString(sum[:])

	resolved, ok, err := store.ResolveDaemonToken(ctx, hash)
	if err != nil || !ok || resolved.OwnerUserID != "user-1" || resolved.DaemonID != "win-pc" || resolved.WorkspaceID != "ws-1" {
		t.Fatalf("ResolveDaemonToken = (%+v, %v, %v)", resolved, ok, err)
	}

	list, err := store.ListDaemonTokens(ctx, "user-1")
	if err != nil || len(list) != 1 || list[0].ID != rec.ID {
		t.Fatalf("ListDaemonTokens = (%+v, %v)", list, err)
	}

	if err := store.RevokeDaemonToken(ctx, "user-1", rec.ID); err != nil {
		t.Fatalf("RevokeDaemonToken failed: %v", err)
	}
	if _, ok, err := store.ResolveDaemonToken(ctx, hash); err != nil || ok {
		t.Fatalf("revoked token must not resolve, got ok=%v err=%v", ok, err)
	}
}
