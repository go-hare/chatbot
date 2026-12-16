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

	// 1. Enqueue queued task -> atomic ClaimNextQueuedTask (queued -> dispatched) -> TransitionTaskStarted (dispatched -> running)
	if err := store.EnqueueTask(ctx, DaemonTaskRecord{
		TaskID:             "task-1",
		RuntimeID:          "win-pc:claude",
		DaemonID:           "win-pc",
		AgentID:            "agent-1",
		OwnerUserID:        "user-1",
		WorkspaceID:        "ws-1",
		GroupID:            "grp-1",
		MessageID:          "msg-1",
		MaxConcurrentTasks: 1,
		TaskPayloadJSON:    `{"taskId":"task-1"}`,
	}); err != nil {
		t.Fatalf("EnqueueTask failed: %v", err)
	}
	// Enqueue second task for same (group, agent) -> must be blocked while task-1 is active!
	if err := store.EnqueueTask(ctx, DaemonTaskRecord{
		TaskID:             "task-2",
		RuntimeID:          "win-pc:claude",
		DaemonID:           "win-pc",
		AgentID:            "agent-1",
		OwnerUserID:        "user-1",
		WorkspaceID:        "ws-1",
		GroupID:            "grp-1",
		MessageID:          "msg-2",
		MaxConcurrentTasks: 1,
		CreatedAt:          now.Add(time.Second),
	}); err != nil {
		t.Fatalf("EnqueueTask 2 failed: %v", err)
	}

	// Workspace scope mismatch returns false
	if _, ok, err := store.ClaimNextQueuedTask(ctx, "user-1", "win-pc:claude", "boot-aaa", "ws-other"); err != nil || ok {
		t.Fatalf("workspace-scoped claim should reject ws-other, got ok=%v err=%v", ok, err)
	}

	claimed, ok, err := store.ClaimNextQueuedTask(ctx, "user-1", "win-pc:claude", "boot-aaa", "ws-1")
	if err != nil || !ok || claimed.TaskID != "task-1" || claimed.Status != DaemonTaskStatusDispatched {
		t.Fatalf("ClaimNextQueuedTask = (%+v, %v, %v)", claimed, ok, err)
	}
	// Second claim must be blocked by (group, agent) serialization!
	if _, ok2, err := store.ClaimNextQueuedTask(ctx, "user-1", "win-pc:claude", "boot-aaa", "ws-1"); err != nil || ok2 {
		t.Fatalf("second claim while task-1 dispatched must be blocked, got ok=%v err=%v", ok2, err)
	}

	// While prepare_lease (45s) is active, task-1 MUST NOT be expired by ListExpiredDispatchedTasks
	if expActive, err := store.ListExpiredDispatchedTasks(ctx, now.Add(6*time.Minute), 10); err != nil || len(expActive) != 0 {
		t.Fatalf("active prepare_lease should shield dispatched task from expiry, got (%+v, %v)", expActive, err)
	}
	// Advancing clock past 45s lease and 5m dispatch window exposes task-1 as expired
	now = now.Add(6 * time.Minute)
	expDisp, err := store.ListExpiredDispatchedTasks(ctx, now.Add(-5*time.Minute), 10)
	if err != nil || len(expDisp) != 1 || expDisp[0].TaskID != "task-1" {
		t.Fatalf("ListExpiredDispatchedTasks = (%+v, %v)", expDisp, err)
	}

	// TransitionTaskStarted moves dispatched -> running
	if err := store.TransitionTaskStarted(ctx, "task-1", claimed.RuntimeID, claimed.BootID, "sess-1", claimed.ClaimGen); err != nil {
		t.Fatalf("TransitionTaskStarted failed: %v", err)
	}

	// Atomic progress mutation
	updated, ok, err := store.UpdateTaskProgressAtomic(ctx, "task-1", func(rec *DaemonTaskRecord) {
		rec.TextBuf += "partial text"
		rec.ReasoningBuf += "thinking"
		rec.PartsJSON = `[{"type":"text","text":"partial text"}]`
	})
	if err != nil || !ok || updated.TextBuf != "partial text" || updated.Status != DaemonTaskStatusRunning {
		t.Fatalf("UpdateTaskProgressAtomic = (%+v, %v, %v)", updated, ok, err)
	}

	// Mid-flight supplements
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

	// Cancellation drain grace: running -> cancelling; UpsertRunningTask MUST NOT clobber cancelling!
	changedCancel, stCancel, err := store.TransitionTaskCancelling(ctx, "task-1", "user-1", now)
	if err != nil || !changedCancel || stCancel != DaemonTaskStatusCancelling {
		t.Fatalf("TransitionTaskCancelling = (%v, %q, %v)", changedCancel, stCancel, err)
	}
	if err := store.UpsertRunningTask(ctx, DaemonTaskRecord{TaskID: "task-1", RuntimeID: "win-pc:claude"}); err != nil {
		t.Fatalf("UpsertRunningTask during cancelling failed: %v", err)
	}
	afterUpsert, _, _ := store.GetTask(ctx, "task-1")
	if afterUpsert.Status != DaemonTaskStatusCancelling {
		t.Fatalf("UpsertRunningTask clobbered cancelling status to %q", afterUpsert.Status)
	}

	// Terminal transition clears task_payload_json
	changed, status, err := store.TransitionTaskTerminal(ctx, "task-1", DaemonTaskStatusCancelled)
	if err != nil || !changed || status != DaemonTaskStatusCancelled {
		t.Fatalf("TransitionTaskTerminal = (%v, %q, %v)", changed, status, err)
	}
	termRec, _, _ := store.GetTask(ctx, "task-1")
	if termRec.TaskPayloadJSON != "" {
		t.Fatalf("expected task_payload_json cleared on terminal, got %q", termRec.TaskPayloadJSON)
	}
}

func TestMemoryDaemonRuntimeAndTokenStores(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)

	rtStore := NewMemoryDaemonRuntimeStore()
	rtStore.nowFunc = func() time.Time { return now }
	if err := rtStore.UpsertRuntimeBinding(ctx, DaemonRuntimeRecord{
		RuntimeID:        "win-pc:claude",
		OwnerUserID:      "user-1",
		DaemonID:         "win-pc",
		AgentID:          "agent-1",
		Platform:         "claude",
		BootID:           "boot-1",
		CapabilitiesJSON: `["task_supplement","task_token"]`,
	}); err != nil {
		t.Fatalf("UpsertRuntimeBinding failed: %v", err)
	}
	gotRT, ok, err := rtStore.GetRuntimeByAgentID(ctx, "agent-1")
	if err != nil || !ok || !gotRT.HasCapability("task_supplement") {
		t.Fatalf("GetRuntimeByAgentID = (%+v, %v, %v)", gotRT, ok, err)
	}
	if err := rtStore.MarkRuntimesOffline(ctx, "user-1", []string{"win-pc:claude"}); err != nil {
		t.Fatalf("MarkRuntimesOffline failed: %v", err)
	}
	offRT, _, _ := rtStore.GetRuntimeByID(ctx, "win-pc:claude")
	if offRT.Status != "offline" {
		t.Fatalf("expected offline status, got %q", offRT.Status)
	}

	tokStore := NewMemoryDaemonTokenStore()
	tokStore.nowFunc = func() time.Time { return now }
	exp := now.Add(24 * time.Hour)
	rec, plain, err := tokStore.CreateDaemonToken(ctx, "user-1", "win-pc", "ws-1", "Windows Desktop", &exp)
	if err != nil || !strings.HasPrefix(plain, DaemonTokenPrefix) {
		t.Fatalf("CreateDaemonToken = (%+v, %q, %v)", rec, plain, err)
	}
	sum := sha256.Sum256([]byte(plain))
	resolved, ok, err := tokStore.ResolveDaemonToken(ctx, hex.EncodeToString(sum[:]))
	if err != nil || !ok || resolved.WorkspaceID != "ws-1" {
		t.Fatalf("ResolveDaemonToken = (%+v, %v, %v)", resolved, ok, err)
	}
	if err := tokStore.RevokeDaemonToken(ctx, "user-1", rec.ID); err != nil {
		t.Fatalf("RevokeDaemonToken failed: %v", err)
	}
	if _, ok, _ := tokStore.ResolveDaemonToken(ctx, hex.EncodeToString(sum[:])); ok {
		t.Fatal("revoked token must not resolve")
	}
}

func TestRuntimeOwnershipHijackAndHeartbeatBootIDPreservation(t *testing.T) {
	ctx := context.Background()
	rtStore := NewMemoryDaemonRuntimeStore()

	if err := rtStore.UpsertRuntimeBinding(ctx, DaemonRuntimeRecord{
		RuntimeID:   "pc-shared:claude",
		OwnerUserID: "user-a",
		DaemonID:    "pc-shared",
		AgentID:     "agent-a",
		Platform:    "claude",
		BootID:      "boot-2",
	}); err != nil {
		t.Fatalf("initial UpsertRuntimeBinding failed: %v", err)
	}

	// Foreign user MUST NOT hijack existing runtime_id.
	err := rtStore.UpsertRuntimeBinding(ctx, DaemonRuntimeRecord{
		RuntimeID:   "pc-shared:claude",
		OwnerUserID: "user-b",
		DaemonID:    "pc-shared",
		AgentID:     "agent-b",
		Platform:    "claude",
		BootID:      "boot-evil",
	})
	if err != ErrRuntimeOwnershipConflict {
		t.Fatalf("expected ErrRuntimeOwnershipConflict, got %v", err)
	}
	got, ok, _ := rtStore.GetRuntimeByID(ctx, "pc-shared:claude")
	if !ok || got.OwnerUserID != "user-a" || got.BootID != "boot-2" {
		t.Fatalf("runtime binding mutated after hijack attempt: %+v", got)
	}

	// Stale heartbeat MUST NOT overwrite newer boot_id.
	if err := rtStore.TouchRuntimeHeartbeat(ctx, []string{"pc-shared:claude"}, "boot-1-stale"); err != nil {
		t.Fatalf("TouchRuntimeHeartbeat failed: %v", err)
	}
	gotAfterHB, _, _ := rtStore.GetRuntimeByID(ctx, "pc-shared:claude")
	if gotAfterHB.BootID != "boot-2" {
		t.Fatalf("TouchRuntimeHeartbeat overwrote newer boot_id: got %q, want boot-2", gotAfterHB.BootID)
	}
}

func TestDaemonTaskClaimGenFencingAndSupplementAtomicity(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	store := NewMemoryDaemonTaskStore()
	store.nowFunc = func() time.Time { return now }

	if err := store.EnqueueTask(ctx, DaemonTaskRecord{
		TaskID:      "task-fence-1",
		RuntimeID:   "pc:claude",
		AgentID:     "ag-1",
		OwnerUserID: "user-1",
		GroupID:     "grp-1",
	}); err != nil {
		t.Fatalf("EnqueueTask failed: %v", err)
	}
	c1, ok, err := store.ClaimNextQueuedTask(ctx, "user-1", "pc:claude", "boot-1", "")
	if err != nil || !ok || c1.ClaimGen != 1 {
		t.Fatalf("claim 1 = (%+v, %v, %v)", c1, ok, err)
	}

	// Advance clock past prepare lease (45s) and reclaim -> claim_gen becomes 2.
	now = now.Add(60 * time.Second)
	reclaimed, err := store.ClaimTasksForRuntimes(ctx, "user-1", []string{"pc:claude"}, "boot-2", "", 4, nil, false)
	if err != nil || len(reclaimed) != 1 || reclaimed[0].ClaimGen != 2 {
		t.Fatalf("reclaim = (%+v, %v)", reclaimed, err)
	}

	// Stale worker (gen 1) MUST be fenced out on /start and /prepare-lease.
	if err := store.TransitionTaskStarted(ctx, "task-fence-1", "pc:claude", "boot-1", "sess-stale", c1.ClaimGen); err != ErrTaskStaleClaim {
		t.Fatalf("stale start expected ErrTaskStaleClaim, got %v", err)
	}
	if _, err := store.ExtendTaskPrepareLease(ctx, "task-fence-1", "pc:claude", c1.ClaimGen, DefaultTaskPrepareLease); err != ErrTaskStaleClaim {
		t.Fatalf("stale prepare-lease expected ErrTaskStaleClaim, got %v", err)
	}

	// Current worker (gen 2) starts cleanly.
	if err := store.TransitionTaskStarted(ctx, "task-fence-1", "pc:claude", "boot-2", "sess-live", reclaimed[0].ClaimGen); err != nil {
		t.Fatalf("current claim start failed: %v", err)
	}

	// Supplement dedup within window & by clientRequestID.
	sup1, err := store.CreateTaskSupplement(ctx, DaemonTaskSupplementRecord{
		TaskID:   "task-fence-1",
		SenderID: "user-1",
		Prompt:   "补充一下边界条件",
	})
	if err != nil {
		t.Fatalf("CreateTaskSupplement 1 failed: %v", err)
	}
	sup2, err := store.CreateTaskSupplement(ctx, DaemonTaskSupplementRecord{
		TaskID:   "task-fence-1",
		SenderID: "user-1",
		Prompt:   "补充一下边界条件",
	})
	if err != nil || sup2.ID != sup1.ID {
		t.Fatalf("expected deduplicated supplement ID %q, got (%+v, %v)", sup1.ID, sup2, err)
	}

	// TransitionTaskTerminal expires unclaimed pending supplements and rejects new ones.
	if _, _, err := store.TransitionTaskTerminal(ctx, "task-fence-1", DaemonTaskStatusSucceeded); err != nil {
		t.Fatalf("TransitionTaskTerminal failed: %v", err)
	}
	if claimed, err := store.ClaimPendingTaskSupplements(ctx, "task-fence-1"); err != nil || len(claimed) != 0 {
		t.Fatalf("expected pending supplements expired on terminal, got (%+v, %v)", claimed, err)
	}
	if _, err := store.CreateTaskSupplement(ctx, DaemonTaskSupplementRecord{
		TaskID:   "task-fence-1",
		SenderID: "user-1",
		Prompt:   "终态后再发",
	}); err != ErrTaskNotSupplementable {
		t.Fatalf("expected ErrTaskNotSupplementable on terminal task, got %v", err)
	}
}
