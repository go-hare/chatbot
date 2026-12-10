package dao_test

import (
	"context"
	"slices"
	"sync"
	"testing"

	"chatbot/backend/services/im/dao"
	"github.com/bytedance/gopkg/cloud/metainfo"
)

func countString(list []string, target string) int {
	n := 0
	for _, s := range list {
		if s == target {
			n++
		}
	}
	return n
}

func TestMemoryStoreReadReceipts(t *testing.T) {
	ctx := context.Background()
	store := dao.NewMemoryStore()

	grp, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "已读回执测试群",
		MemberIDs:   []string{"user-zhou"},
		AgentIDs:    []string{"agent-claude", "agent-codex"},
	})
	if err != nil {
		t.Fatalf("CreateGroup failed: %v", err)
	}

	msg1, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     grp.ID,
		ActorID:     "user-self",
		Text:        "第一条消息",
		OpKey:       "mem-read-1",
	})
	if err != nil || msg1.Seq != 1 {
		t.Fatalf("SendMessage 1 failed: %+v %v", msg1, err)
	}
	msg2, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     grp.ID,
		ActorID:     "user-self",
		Text:        "第二条消息",
		OpKey:       "mem-read-2",
	})
	if err != nil || msg2.Seq != 2 {
		t.Fatalf("SendMessage 2 failed: %+v %v", msg2, err)
	}

	// Online agent creates streaming reply: marks prior messages (seq < 3) read by agent-claude,
	// initializes streaming message ReadByIDs with [agent-claude], and leaves ReadSeq/UnreadCount untouched.
	beforeGrp, err := store.GetGroup(ctx, "ws-default", grp.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup before streaming failed: %v", err)
	}
	replyTo := msg2.Seq
	streamMsg, err := store.CreateStreamingMessage(ctx, "ws-default", grp.ID, "agent-claude", "user-self", &replyTo)
	if err != nil || streamMsg.Seq != 3 {
		t.Fatalf("CreateStreamingMessage failed: %+v %v", streamMsg, err)
	}
	if !slices.Equal(streamMsg.ReadByIDs, []string{"agent-claude"}) {
		t.Fatalf("streaming message ReadByIDs = %v, want [agent-claude]", streamMsg.ReadByIDs)
	}
	afterStreamGrp, err := store.GetGroup(ctx, "ws-default", grp.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup after streaming failed: %v", err)
	}
	if afterStreamGrp.ReadSeq != beforeGrp.ReadSeq || afterStreamGrp.UnreadCount != beforeGrp.UnreadCount {
		t.Fatalf("CreateStreamingMessage mutated group read state: before=(%d,%d) after=(%d,%d)",
			beforeGrp.ReadSeq, beforeGrp.UnreadCount, afterStreamGrp.ReadSeq, afterStreamGrp.UnreadCount)
	}

	msgs, err := store.ListMessages(ctx, "ws-default", grp.ID, "user-self")
	if err != nil || len(msgs) != 3 {
		t.Fatalf("ListMessages failed: len=%d err=%v", len(msgs), err)
	}
	for _, seq := range []int64{1, 2} {
		if !slices.Contains(msgs[seq-1].ReadByIDs, "agent-claude") {
			t.Fatalf("seq %d ReadByIDs = %v, expected agent-claude", seq, msgs[seq-1].ReadByIDs)
		}
	}

	// Offline notice shell with skip_sender_read=1 must NOT mark prior messages as read by agent-codex.
	skipCtx := metainfo.WithPersistentValue(ctx, "skip_sender_read", "1")
	offlineShell, err := store.CreateStreamingMessage(skipCtx, "ws-default", grp.ID, "agent-codex", "user-self", &replyTo)
	if err != nil || offlineShell.Seq != 4 {
		t.Fatalf("offline CreateStreamingMessage failed: %+v %v", offlineShell, err)
	}
	if !slices.Equal(offlineShell.ReadByIDs, []string{"agent-codex"}) {
		t.Fatalf("offline shell ReadByIDs = %v, want [agent-codex]", offlineShell.ReadByIDs)
	}
	msgs, err = store.ListMessages(ctx, "ws-default", grp.ID, "user-self")
	if err != nil || len(msgs) != 4 {
		t.Fatalf("ListMessages after offline shell failed: len=%d err=%v", len(msgs), err)
	}
	for _, idx := range []int{0, 1, 2} {
		if slices.Contains(msgs[idx].ReadByIDs, "agent-codex") {
			t.Fatalf("offline agent-codex must not be added to prior message seq %d: %v", msgs[idx].Seq, msgs[idx].ReadByIDs)
		}
	}

	// Human MarkGroupRead up to seq 3 persists user-zhou on seq <= 3 only, idempotently across retries.
	if _, err := store.MarkGroupRead(ctx, "ws-default", grp.ID, "user-zhou", 3); err != nil {
		t.Fatalf("MarkGroupRead(1st) failed: %v", err)
	}
	if _, err := store.MarkGroupRead(ctx, "ws-default", grp.ID, "user-zhou", 3); err != nil {
		t.Fatalf("MarkGroupRead(2nd) failed: %v", err)
	}
	msgs, err = store.ListMessages(ctx, "ws-default", grp.ID, "user-self")
	if err != nil {
		t.Fatalf("ListMessages after MarkGroupRead failed: %v", err)
	}
	for _, idx := range []int{0, 1, 2} {
		if got := countString(msgs[idx].ReadByIDs, "user-zhou"); got != 1 {
			t.Fatalf("seq %d user-zhou count = %d (%v), want 1", msgs[idx].Seq, got, msgs[idx].ReadByIDs)
		}
	}
	if slices.Contains(msgs[3].ReadByIDs, "user-zhou") {
		t.Fatalf("seq 4 should not be marked read by user-zhou when readSeq=3: %v", msgs[3].ReadByIDs)
	}

	// Repeated MarkGroupRead by user-self up to seq 10 clamps to LastSeq (4) and stays duplicate-free.
	grpAfter, err := store.MarkGroupRead(ctx, "ws-default", grp.ID, "user-self", 10)
	if err != nil || grpAfter.ReadSeq != 4 || grpAfter.UnreadCount != 0 {
		t.Fatalf("MarkGroupRead clamp failed: %+v %v", grpAfter, err)
	}
	msgs, err = store.ListMessages(ctx, "ws-default", grp.ID, "user-self")
	if err != nil {
		t.Fatalf("ListMessages final failed: %v", err)
	}
	for _, m := range msgs {
		if got := countString(m.ReadByIDs, "user-self"); got != 1 {
			t.Fatalf("seq %d user-self count = %d (%v), want 1", m.Seq, got, m.ReadByIDs)
		}
	}
}

func TestMemoryStoreAgentRegistrationLeavesModelEmpty(t *testing.T) {
	ctx := context.Background()
	store := dao.NewMemoryStore()

	regOpenCode, err := store.RegisterDaemonAgent(ctx, dao.RegisterDaemonAgentInput{
		OwnerID:   "user-self",
		Platform:  "opencode",
		Name:      "OpenCode Local",
		RuntimeID: "daemon-1:opencode",
	})
	if err != nil {
		t.Fatalf("RegisterDaemonAgent(opencode) failed: %v", err)
	}
	if regOpenCode.Model != "" {
		t.Fatalf("RegisterDaemonAgent(opencode) Model = %q, want empty string", regOpenCode.Model)
	}

	regAntigravity, err := store.RegisterDaemonAgent(ctx, dao.RegisterDaemonAgentInput{
		OwnerID:   "user-new-owner",
		Platform:  "antigravity",
		Name:      "Antigravity Local",
		RuntimeID: "daemon-2:antigravity",
	})
	if err != nil {
		t.Fatalf("RegisterDaemonAgent(antigravity) failed: %v", err)
	}
	if regAntigravity.Model != "" {
		t.Fatalf("RegisterDaemonAgent(antigravity) Model = %q, want empty string", regAntigravity.Model)
	}

	pc, err := store.CreatePairingCode(ctx, "ws-default", "")
	if err != nil {
		t.Fatalf("CreatePairingCode failed: %v", err)
	}
	paired, err := store.PairAgent(ctx, "ws-default", "user-self", pc.Code, "OpenCode Paired", "opencode", "")
	if err != nil {
		t.Fatalf("PairAgent failed: %v", err)
	}
	if paired.Model != "" {
		t.Fatalf("PairAgent Model = %q, want empty string", paired.Model)
	}

	created, err := store.CreateAgent(ctx, dao.CreateAgentInput{
		OwnerID:  "user-self",
		Name:     "Created No Model",
		Platform: "antigravity",
	})
	if err != nil {
		t.Fatalf("CreateAgent failed: %v", err)
	}
	if created.Model != "" {
		t.Fatalf("CreateAgent with omitted model = %q, want empty string", created.Model)
	}
}

func TestMemoryStoreCreateDirectGroupIdempotent(t *testing.T) {
	ctx := context.Background()
	store := dao.NewMemoryStore()

	// Seeded non-issue direct chat with agent-claude must be reused instead of duplicating.
	existingDM, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "Claude",
		AgentIDs:    []string{"agent-claude"},
		IsDirect:    true,
	})
	if err != nil {
		t.Fatalf("CreateGroup(direct, agent-claude) failed: %v", err)
	}
	if existingDM.ID != "grp-dm-claude" {
		t.Fatalf("CreateGroup(direct, agent-claude) ID = %q, want grp-dm-claude", existingDM.ID)
	}

	// Seeded grp-issue-direct has members [user-self, agent-codex] and IssueID="issue-3".
	// Creating a direct chat with agent-codex must NOT match the issue-bound group.
	first, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-personal",
		ActorID:     "user-self",
		Name:        "Codex 工程师",
		AgentIDs:    []string{"agent-codex"},
		IsDirect:    true,
	})
	if err != nil {
		t.Fatalf("CreateGroup(direct, agent-codex) 1st failed: %v", err)
	}
	if first.ID == "grp-issue-direct" || first.IssueID != "" {
		t.Fatalf("CreateGroup(direct, agent-codex) unexpectedly matched issue group: %+v", first)
	}

	afterFirst, err := store.ListGroups(ctx, "all", "user-self")
	if err != nil {
		t.Fatalf("ListGroups after first direct create failed: %v", err)
	}

	// Calling CreateGroup a second time with the same agent returns the exact same group ID.
	second, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "Codex 工程师 (retry)",
		AgentIDs:    []string{"agent-codex"},
		IsDirect:    true,
	})
	if err != nil {
		t.Fatalf("CreateGroup(direct, agent-codex) 2nd failed: %v", err)
	}
	if second.ID != first.ID {
		t.Fatalf("CreateGroup(direct, agent-codex) 2nd ID = %q, want %q", second.ID, first.ID)
	}
	afterSecond, err := store.ListGroups(ctx, "all", "user-self")
	if err != nil || len(afterSecond) != len(afterFirst) {
		t.Fatalf("duplicate direct group created: before=%d after=%d err=%v", len(afterFirst), len(afterSecond), err)
	}

	// Symmetry: reversed human pair reuses the same DM with IsSelf adjusted for viewer.
	dmSelf, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "周云",
		MemberIDs:   []string{"user-zhou"},
		IsDirect:    true,
	})
	if err != nil {
		t.Fatalf("CreateGroup(direct, user-zhou) failed: %v", err)
	}
	dmZhou, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-zhou",
		Name:        "林深",
		MemberIDs:   []string{"user-self"},
		IsDirect:    true,
	})
	if err != nil {
		t.Fatalf("CreateGroup(direct, user-self) by user-zhou failed: %v", err)
	}
	if dmZhou.ID != dmSelf.ID {
		t.Fatalf("reversed direct pair returned %q, want %q", dmZhou.ID, dmSelf.ID)
	}
	for _, m := range dmZhou.Members {
		if m.ID == "user-zhou" && !m.IsSelf {
			t.Fatalf("expected user-zhou IsSelf=true, got %+v", dmZhou.Members)
		}
		if m.ID == "user-self" && m.IsSelf {
			t.Fatalf("expected user-self IsSelf=false for user-zhou viewer, got %+v", dmZhou.Members)
		}
	}

	// Concurrent creation with the same peer converges to a single group ID.
	const workers = 8
	ids := make([]string, workers)
	errs := make([]error, workers)
	var wg sync.WaitGroup
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		go func(idx int) {
			defer wg.Done()
			g, err := store.CreateGroup(ctx, dao.CreateGroupInput{
				WorkspaceID: "ws-personal",
				ActorID:     "user-self",
				Name:        "DeepSeek 分析师",
				AgentIDs:    []string{"agent-deepseek"},
				IsDirect:    true,
			})
			if err != nil {
				errs[idx] = err
				return
			}
			ids[idx] = g.ID
		}(i)
	}
	wg.Wait()
	for i := 0; i < workers; i++ {
		if errs[i] != nil {
			t.Fatalf("concurrent CreateGroup[%d] failed: %v", i, errs[i])
		}
		if ids[i] == "" || ids[i] != ids[0] {
			t.Fatalf("concurrent CreateGroup produced mismatched IDs: %v", ids)
		}
	}
}
