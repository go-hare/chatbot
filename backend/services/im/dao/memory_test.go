package dao_test

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"

	"chatbot/backend/pkg/errno"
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
	// initializes streaming message ReadByIDs with [agent-claude], and leaves user-self's ReadSeq untouched
	// (so user-self now has 1 unread message: LastSeq=3, ReadSeq=2).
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
	if afterStreamGrp.ReadSeq != beforeGrp.ReadSeq || afterStreamGrp.UnreadCount != 1 {
		t.Fatalf("CreateStreamingMessage unexpected group read state: before=(%d,%d) after=(%d,%d), want readSeq=%d unread=1",
			beforeGrp.ReadSeq, beforeGrp.UnreadCount, afterStreamGrp.ReadSeq, afterStreamGrp.UnreadCount, beforeGrp.ReadSeq)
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
	if regOpenCode.MaxConcurrentTasks != dao.DefaultAgentMaxConcurrentTasks {
		t.Fatalf("RegisterDaemonAgent(opencode) MaxConcurrentTasks = %d, want %d", regOpenCode.MaxConcurrentTasks, dao.DefaultAgentMaxConcurrentTasks)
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
	if regAntigravity.MaxConcurrentTasks != dao.DefaultAgentMaxConcurrentTasks {
		t.Fatalf("RegisterDaemonAgent(antigravity) MaxConcurrentTasks = %d, want %d", regAntigravity.MaxConcurrentTasks, dao.DefaultAgentMaxConcurrentTasks)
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
	if paired.MaxConcurrentTasks != dao.DefaultAgentMaxConcurrentTasks {
		t.Fatalf("PairAgent MaxConcurrentTasks = %d, want %d", paired.MaxConcurrentTasks, dao.DefaultAgentMaxConcurrentTasks)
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
	if created.MaxConcurrentTasks != dao.DefaultAgentMaxConcurrentTasks {
		t.Fatalf("CreateAgent MaxConcurrentTasks = %d, want %d", created.MaxConcurrentTasks, dao.DefaultAgentMaxConcurrentTasks)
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

func TestMemoryStoreRemoveWorkspaceMember(t *testing.T) {
	ctx := context.Background()
	store := dao.NewMemoryStore()

	// 1. Missing workspace -> 404
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-nonexistent", "user-self", "user-zhou"); errno.Code(err) != http.StatusNotFound {
		t.Fatalf("missing workspace err = %v, want 404", err)
	}

	// 2. Personal workspace -> 400
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-personal", "user-self", "user-self"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("personal workspace err = %v, want 400", err)
	}

	// 3. Actor not a member -> 403
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-suhang", "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member actor err = %v, want 403", err)
	}

	// 4. Target not a member -> 404
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-self", "user-suhang"); errno.Code(err) != http.StatusNotFound {
		t.Fatalf("non-member target err = %v, want 404", err)
	}

	// 5. Cannot remove owner (self or by another member) -> 400
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-self", "user-self"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("owner self-remove err = %v, want 400", err)
	}
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-zhou", "user-self"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("member removing owner err = %v, want 400", err)
	}

	// Invite user-suhang into ws-default and ws-lab, and mount a suhang-owned agent into both.
	invDef, err := store.CreateWorkspaceInvite(ctx, "ws-default")
	if err != nil {
		t.Fatalf("CreateWorkspaceInvite(ws-default) failed: %v", err)
	}
	if _, _, err := store.JoinWorkspace(ctx, "user-suhang", invDef.Code); err != nil {
		t.Fatalf("JoinWorkspace(ws-default) failed: %v", err)
	}
	invLab, err := store.CreateWorkspaceInvite(ctx, "ws-lab")
	if err != nil {
		t.Fatalf("CreateWorkspaceInvite(ws-lab) failed: %v", err)
	}
	if _, _, err := store.JoinWorkspace(ctx, "user-suhang", invLab.Code); err != nil {
		t.Fatalf("JoinWorkspace(ws-lab) failed: %v", err)
	}
	suhangAgent, err := store.CreateAgent(ctx, dao.CreateAgentInput{
		OwnerID:  "user-suhang",
		Name:     "Suhang Bot",
		Platform: "claude",
	})
	if err != nil {
		t.Fatalf("CreateAgent failed: %v", err)
	}
	if _, err := store.MountAgentToWorkspace(ctx, "ws-default", suhangAgent.ID); err != nil {
		t.Fatalf("MountAgentToWorkspace(ws-default) failed: %v", err)
	}
	if _, err := store.MountAgentToWorkspace(ctx, "ws-lab", suhangAgent.ID); err != nil {
		t.Fatalf("MountAgentToWorkspace(ws-lab) failed: %v", err)
	}

	// 6. Regular member cannot remove another regular member -> 403
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-zhou", "user-suhang"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("member removing member err = %v, want 403", err)
	}

	// 7. Admin (user-zhou in ws-lab) CAN remove regular member (user-suhang) and unmounts only ws-lab binding.
	unmountedLab, err := store.RemoveWorkspaceMember(ctx, "ws-lab", "user-zhou", "user-suhang")
	if err != nil {
		t.Fatalf("admin removing member in ws-lab failed: %v", err)
	}
	if !slices.Equal(unmountedLab, []string{suhangAgent.ID}) {
		t.Fatalf("unmountedLab = %v, want [%s]", unmountedLab, suhangAgent.ID)
	}
	if ok, err := store.IsWorkspaceMember(ctx, "ws-lab", "user-suhang"); err != nil || ok {
		t.Fatalf("user-suhang should no longer be in ws-lab: ok=%v err=%v", ok, err)
	}
	labAgents, err := store.ListAgents(ctx, "ws-lab", "user-self")
	if err != nil {
		t.Fatalf("ListAgents(ws-lab) failed: %v", err)
	}
	for _, ag := range labAgents {
		if ag.ID == suhangAgent.ID {
			t.Fatalf("suhangAgent should be unmounted from ws-lab")
		}
	}
	// ws-default binding must remain intact.
	agAfterLab, err := store.GetAgent(ctx, "all", suhangAgent.ID)
	if err != nil {
		t.Fatalf("GetAgent failed: %v", err)
	}
	if !slices.Contains(agAfterLab.MountedWorkspaceIDs, "ws-default") || slices.Contains(agAfterLab.MountedWorkspaceIDs, "ws-lab") {
		t.Fatalf("unexpected MountedWorkspaceIDs after ws-lab removal: %v", agAfterLab.MountedWorkspaceIDs)
	}

	// 8. Owner (user-self) removes teammate (user-zhou) from ws-default -> unmounts agent-kimi.
	unmountedDef, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-self", "user-zhou")
	if err != nil {
		t.Fatalf("owner removing user-zhou from ws-default failed: %v", err)
	}
	if !slices.Equal(unmountedDef, []string{"agent-kimi"}) {
		t.Fatalf("unmountedDef = %v, want [agent-kimi]", unmountedDef)
	}
	membersDef, err := store.ListWorkspaceMembers(ctx, "ws-default")
	if err != nil {
		t.Fatalf("ListWorkspaceMembers(ws-default) failed: %v", err)
	}
	for _, m := range membersDef {
		if m.UserID == "user-zhou" {
			t.Fatalf("user-zhou still present in ws-default members: %+v", membersDef)
		}
	}
	defAgents, err := store.ListAgents(ctx, "ws-default", "user-self")
	if err != nil {
		t.Fatalf("ListAgents(ws-default) failed: %v", err)
	}
	for _, ag := range defAgents {
		if ag.ID == "agent-kimi" {
			t.Fatalf("agent-kimi should be unmounted from ws-default")
		}
	}

	// 9. Self-leave by member (user-suhang in ws-default) -> succeeds and unmounts suhangAgent.
	unmountedSelfLeave, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-suhang", "user-suhang")
	if err != nil {
		t.Fatalf("user-suhang self-leave from ws-default failed: %v", err)
	}
	if !slices.Equal(unmountedSelfLeave, []string{suhangAgent.ID}) {
		t.Fatalf("unmountedSelfLeave = %v, want [%s]", unmountedSelfLeave, suhangAgent.ID)
	}

	// 10. Self-leave by admin with no mounted agents in ws-lab -> returns non-nil empty slice.
	unmountedAdminLeave, err := store.RemoveWorkspaceMember(ctx, "ws-lab", "user-zhou", "user-zhou")
	if err != nil {
		t.Fatalf("admin self-leave from ws-lab failed: %v", err)
	}
	if unmountedAdminLeave == nil || len(unmountedAdminLeave) != 0 {
		t.Fatalf("unmountedAdminLeave = %#v, want non-nil empty slice", unmountedAdminLeave)
	}
}

func TestMemoryStoreDirectChatPerUserReadCursorsAndDisplayName(t *testing.T) {
	ctx := context.Background()
	store := dao.NewMemoryStore()

	// Human A (user-self, "林深") creates a DM with Human B (user-zhou, "周云").
	dm, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-personal",
		ActorID:     "user-self",
		Name:        "周云",
		MemberIDs:   []string{"user-zhou"},
		IsDirect:    true,
	})
	if err != nil {
		t.Fatalf("CreateGroup(DM) failed: %v", err)
	}

	// 1. Human A sends seq 1 -> A sees unreadCount==0 & name=="周云"; B sees unreadCount==1 & name=="林深".
	msg1, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "all",
		GroupID:     dm.ID,
		ActorID:     "user-self",
		Text:        "你好周云",
		OpKey:       "dm-h2h-1",
	})
	if err != nil || msg1.Seq != 1 {
		t.Fatalf("SendMessage(seq 1) failed: %+v %v", msg1, err)
	}

	dmForA, err := store.GetGroup(ctx, "all", dm.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup for A failed: %v", err)
	}
	if dmForA.UnreadCount != 0 || dmForA.ReadSeq != 1 || dmForA.Name != "周云" {
		t.Fatalf("A view after seq 1 = (name=%q readSeq=%d unread=%d), want (\"周云\", 1, 0)", dmForA.Name, dmForA.ReadSeq, dmForA.UnreadCount)
	}

	dmForB, err := store.GetGroup(ctx, "all", dm.ID, "user-zhou")
	if err != nil {
		t.Fatalf("GetGroup for B failed: %v", err)
	}
	if dmForB.UnreadCount != 1 || dmForB.ReadSeq != 0 || dmForB.Name != "林深" {
		t.Fatalf("B view after seq 1 = (name=%q readSeq=%d unread=%d), want (\"林深\", 0, 1)", dmForB.Name, dmForB.ReadSeq, dmForB.UnreadCount)
	}

	// 2. Human B replies seq 2 -> seq 1 readByIds contains BOTH A & B; B sees unreadCount==0, A sees unreadCount==1.
	msg2, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "all",
		GroupID:     dm.ID,
		ActorID:     "user-zhou",
		Text:        "收到林深",
		OpKey:       "dm-h2h-2",
	})
	if err != nil || msg2.Seq != 2 {
		t.Fatalf("SendMessage(seq 2) failed: %+v %v", msg2, err)
	}

	msgs, err := store.ListMessages(ctx, "all", dm.ID, "user-self")
	if err != nil || len(msgs) != 2 {
		t.Fatalf("ListMessages after seq 2 failed: len=%d err=%v", len(msgs), err)
	}
	if countString(msgs[0].ReadByIDs, "user-self") != 1 || countString(msgs[0].ReadByIDs, "user-zhou") != 1 {
		t.Fatalf("seq 1 ReadByIDs = %v, want both user-self and user-zhou", msgs[0].ReadByIDs)
	}

	dmForB, err = store.GetGroup(ctx, "all", dm.ID, "user-zhou")
	if err != nil {
		t.Fatalf("GetGroup for B after seq 2 failed: %v", err)
	}
	if dmForB.UnreadCount != 0 || dmForB.ReadSeq != 2 {
		t.Fatalf("B view after seq 2 = (readSeq=%d unread=%d), want (2, 0)", dmForB.ReadSeq, dmForB.UnreadCount)
	}

	dmForA, err = store.GetGroup(ctx, "all", dm.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup for A after seq 2 failed: %v", err)
	}
	if dmForA.UnreadCount != 1 || dmForA.ReadSeq != 1 {
		t.Fatalf("A view after seq 2 = (readSeq=%d unread=%d), want (1, 1)", dmForA.ReadSeq, dmForA.UnreadCount)
	}

	// 3. Human A calls MarkGroupRead(seq 2) -> seq 2 readByIds contains BOTH B & A; A sees unreadCount==0.
	dmForARead, err := store.MarkGroupRead(ctx, "all", dm.ID, "user-self", 2)
	if err != nil {
		t.Fatalf("MarkGroupRead for A failed: %v", err)
	}
	if dmForARead.UnreadCount != 0 || dmForARead.ReadSeq != 2 {
		t.Fatalf("A view after MarkGroupRead(2) = (readSeq=%d unread=%d), want (2, 0)", dmForARead.ReadSeq, dmForARead.UnreadCount)
	}
	msgs, err = store.ListMessages(ctx, "all", dm.ID, "user-self")
	if err != nil || len(msgs) != 2 {
		t.Fatalf("ListMessages after MarkGroupRead failed: len=%d err=%v", len(msgs), err)
	}
	if countString(msgs[1].ReadByIDs, "user-zhou") != 1 || countString(msgs[1].ReadByIDs, "user-self") != 1 {
		t.Fatalf("seq 2 ReadByIDs = %v, want both user-zhou and user-self", msgs[1].ReadByIDs)
	}

	// 4. Cross-workspace DM created in ws-personal remains visible in ListGroups("all", "user-zhou")
	// while private/direct groups without user-zhou (grp-multi-demo, grp-issue-direct) stay hidden.
	zhouAll, err := store.ListGroups(ctx, "all", "user-zhou")
	if err != nil {
		t.Fatalf("ListGroups(all, user-zhou) failed: %v", err)
	}
	foundCrossWSDM := false
	for _, g := range zhouAll {
		if g.ID == dm.ID {
			foundCrossWSDM = true
		}
		if g.ID == "grp-multi-demo" || g.ID == "grp-issue-direct" || g.ID == "grp-dm-claude" {
			t.Fatalf("user-zhou should not see private/direct group %s without membership", g.ID)
		}
	}
	if !foundCrossWSDM {
		t.Fatalf("cross-workspace DM %s missing from user-zhou ListGroups(all)", dm.ID)
	}
	zhouDef, err := store.ListGroups(ctx, "ws-default", "user-zhou")
	if err != nil {
		t.Fatalf("ListGroups(ws-default, user-zhou) failed: %v", err)
	}
	for _, g := range zhouDef {
		if g.ID == "grp-multi-demo" || g.ID == "grp-issue-direct" {
			t.Fatalf("workspace-scoped ListGroups leaked private/direct group %s to non-member user-zhou", g.ID)
		}
	}
}

func TestMemoryStoreLegacyMarkGroupReadDoesNotRegress(t *testing.T) {
	ctx := context.Background()
	store := dao.NewMemoryStore()

	// Seeded grp-arch has LastSeq=5 and user-zhou has legacy read progress up to seq 4
	// (no entry in readSeqByGroupUser yet).
	before, err := store.GetGroup(ctx, "ws-default", "grp-arch", "user-zhou")
	if err != nil {
		t.Fatalf("GetGroup(grp-arch, user-zhou) failed: %v", err)
	}
	if before.ReadSeq != 4 || before.UnreadCount != 1 {
		t.Fatalf("initial legacy read state for user-zhou = (readSeq=%d unread=%d), want (4, 1)", before.ReadSeq, before.UnreadCount)
	}

	// Stale tab calling MarkGroupRead with a lower seq (2) must NOT regress ReadSeq below 4!
	after, err := store.MarkGroupRead(ctx, "ws-default", "grp-arch", "user-zhou", 2)
	if err != nil {
		t.Fatalf("MarkGroupRead(2) failed: %v", err)
	}
	if after.ReadSeq != 4 || after.UnreadCount != 1 {
		t.Fatalf("MarkGroupRead(2) regressed legacy read cursor: got (readSeq=%d unread=%d), want (4, 1)", after.ReadSeq, after.UnreadCount)
	}
}

func TestMemoryStoreUpdateAndDeleteIssueSyncsBoundGroup(t *testing.T) {
	ctx := context.Background()
	store := dao.NewMemoryStore()

	created, err := store.CreateIssue(ctx, dao.CreateIssueInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Title:       "初始任务标题",
		Description: "初始任务说明",
		Priority:    "high",
		AssigneeIDs: []string{"agent-claude", "user-zhou"},
	})
	if err != nil {
		t.Fatalf("CreateIssue failed: %v", err)
	}
	if created.Issue.ChatMode != "group" || created.Group.IsDirect {
		t.Fatalf("initial multi-assignee issue expected group chatMode/IsDirect=false, got mode=%q isDirect=%v", created.Issue.ChatMode, created.Group.IsDirect)
	}

	// Update title, description, and assignees (removing user-zhou, keeping agent-claude + owner user-self).
	newTitle := "更新后的任务标题"
	newDesc := "更新后的任务说明"
	nextAssignees := []string{"agent-claude"}
	updated, err := store.UpdateIssue(ctx, "ws-default", created.Issue.ID, "user-self", dao.UpdateIssuePatch{
		Title:       &newTitle,
		Description: &newDesc,
		AssigneeIDs: &nextAssignees,
	})
	if err != nil {
		t.Fatalf("UpdateIssue failed: %v", err)
	}
	if updated.Issue.ChatMode != "direct" {
		t.Fatalf("expected ChatMode=direct for 1 assignee, got %q", updated.Issue.ChatMode)
	}

	grp, err := store.GetGroup(ctx, "ws-default", created.Group.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup after UpdateIssue failed: %v", err)
	}
	if grp.Name != newTitle || grp.Topic != newDesc || !grp.IsDirect {
		t.Fatalf("bound group not synced: name=%q topic=%q isDirect=%v", grp.Name, grp.Topic, grp.IsDirect)
	}
	memberIDs := make(map[string]bool, len(grp.Members))
	for _, m := range grp.Members {
		memberIDs[m.ID] = true
	}
	if !memberIDs["user-self"] || !memberIDs["agent-claude"] || memberIDs["user-zhou"] {
		t.Fatalf("bound group members mismatch after assignee removal: %v", memberIDs)
	}

	// Attach a knowledge file to bound group, then delete issue -> bound group and knowledge must be removed.
	if _, err := store.AddKnowledgeFile(ctx, "ws-default", created.Group.ID, "user-self", "notes.md", 12, "text/markdown", "https://example.com/notes.md"); err != nil {
		t.Fatalf("AddKnowledgeFile failed: %v", err)
	}
	if err := store.DeleteIssue(ctx, "ws-default", created.Issue.ID, "user-self"); err != nil {
		t.Fatalf("DeleteIssue failed: %v", err)
	}
	if _, err := store.GetGroup(ctx, "ws-default", created.Group.ID, "user-self"); err == nil {
		t.Fatalf("expected bound group %s to be deleted with issue, but GetGroup still succeeded", created.Group.ID)
	}
}

func TestMemoryStorePerUserGroupPrefsAndRecallPreview(t *testing.T) {
	ctx := context.Background()
	store := dao.NewMemoryStore()

	// Create a shared group containing user-self and user-zhou.
	grp, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "偏好与撤回验证群",
		MemberIDs:   []string{"user-zhou"},
	})
	if err != nil {
		t.Fatalf("CreateGroup failed: %v", err)
	}

	// 1. User A pins and mutes -> only User A sees Pinned=true, Muted=true; User B still sees false/false.
	pinnedTrue := true
	mutedTrue := true
	updatedA, err := store.UpdateGroup(ctx, "all", grp.ID, "user-self", dao.UpdateGroupPatch{
		Pinned: &pinnedTrue,
		Muted:  &mutedTrue,
	})
	if err != nil || !updatedA.Pinned || !updatedA.Muted {
		t.Fatalf("UpdateGroup(user-self pin+mute) = (%+v, %v), want pinned=true muted=true", updatedA, err)
	}
	viewB, err := store.GetGroup(ctx, "all", grp.ID, "user-zhou")
	if err != nil {
		t.Fatalf("GetGroup(user-zhou) failed: %v", err)
	}
	if viewB.Pinned || viewB.Muted {
		t.Fatalf("user-zhou leaked user-self prefs: pinned=%v muted=%v, want false/false", viewB.Pinned, viewB.Muted)
	}

	// ListGroups must also isolate per-user prefs.
	listA, err := store.ListGroups(ctx, "ws-default", "user-self")
	if err != nil {
		t.Fatalf("ListGroups(user-self) failed: %v", err)
	}
	listB, err := store.ListGroups(ctx, "ws-default", "user-zhou")
	if err != nil {
		t.Fatalf("ListGroups(user-zhou) failed: %v", err)
	}
	var foundA, foundB bool
	for _, g := range listA {
		if g.ID == grp.ID {
			foundA = true
			if !g.Pinned || !g.Muted {
				t.Fatalf("ListGroups(user-self) prefs = (%v,%v), want (true,true)", g.Pinned, g.Muted)
			}
		}
	}
	for _, g := range listB {
		if g.ID == grp.ID {
			foundB = true
			if g.Pinned || g.Muted {
				t.Fatalf("ListGroups(user-zhou) prefs = (%v,%v), want (false,false)", g.Pinned, g.Muted)
			}
		}
	}
	if !foundA || !foundB {
		t.Fatalf("shared group missing from ListGroups: foundA=%v foundB=%v", foundA, foundB)
	}

	// Partial pref update (only Muted=false) must preserve Pinned=true for User A.
	mutedFalse := false
	updatedA2, err := store.UpdateGroup(ctx, "all", grp.ID, "user-self", dao.UpdateGroupPatch{
		Muted: &mutedFalse,
	})
	if err != nil || !updatedA2.Pinned || updatedA2.Muted {
		t.Fatalf("partial UpdateGroup(muted=false) = (pinned=%v muted=%v err=%v), want (true, false, nil)", updatedA2.Pinned, updatedA2.Muted, err)
	}

	// 2. RecallMessage updates LastMessagePreview when recalling latest message and leaves preview intact for older message.
	msg1, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     grp.ID,
		ActorID:     "user-self",
		Text:        "第一条普通消息",
		OpKey:       "recall-prev-1",
	})
	if err != nil {
		t.Fatalf("SendMessage 1 failed: %v", err)
	}
	msg2, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     grp.ID,
		ActorID:     "user-self",
		Text:        "机密敏感文本",
		OpKey:       "recall-prev-2",
	})
	if err != nil {
		t.Fatalf("SendMessage 2 failed: %v", err)
	}

	// Recalling older msg1 must NOT overwrite latest msg2 preview.
	if _, err := store.RecallMessage(ctx, "all", grp.ID, "user-self", msg1.Seq); err != nil {
		t.Fatalf("RecallMessage(msg1) failed: %v", err)
	}
	afterOlderRecall, err := store.GetGroup(ctx, "all", grp.ID, "user-self")
	if err != nil || !strings.Contains(afterOlderRecall.LastMessagePreview, "机密敏感文本") {
		t.Fatalf("recalling older msg altered preview unexpectedly: %q (err=%v)", afterOlderRecall.LastMessagePreview, err)
	}

	// Recalling latest msg2 must replace LastMessagePreview with "<senderName> 撤回了一条消息".
	if _, err := store.RecallMessage(ctx, "all", grp.ID, "user-self", msg2.Seq); err != nil {
		t.Fatalf("RecallMessage(msg2) failed: %v", err)
	}
	afterLatestRecall, err := store.GetGroup(ctx, "all", grp.ID, "user-zhou")
	if err != nil {
		t.Fatalf("GetGroup after recall failed: %v", err)
	}
	wantPreview := msg2.Sender.Name + " 撤回了一条消息"
	if afterLatestRecall.LastMessagePreview != wantPreview {
		t.Fatalf("LastMessagePreview after recalling latest = %q, want %q", afterLatestRecall.LastMessagePreview, wantPreview)
	}
	if strings.Contains(afterLatestRecall.LastMessagePreview, "机密敏感文本") {
		t.Fatalf("recalled text leaked into LastMessagePreview: %q", afterLatestRecall.LastMessagePreview)
	}

	// DissolveGroup succeeds for owner and removes group cleanly.
	if err := store.DissolveGroup(ctx, "all", grp.ID, "user-self"); err != nil {
		t.Fatalf("DissolveGroup failed: %v", err)
	}
	if _, err := store.GetGroup(ctx, "all", grp.ID, "user-self"); err == nil {
		t.Fatalf("expected group to be dissolved")
	}
}
