package dao

import (
	"context"
	"net/http"
	"slices"
	"testing"
	"time"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/model"
)

func TestMemoryStoreExpiredInviteAndPairingCode(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()

	base := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	current := base
	store.nowFunc = func() time.Time { return current }

	// Invite expires after 24h.
	inv, err := store.CreateWorkspaceInvite(ctx, "ws-default")
	if err != nil {
		t.Fatalf("CreateWorkspaceInvite failed: %v", err)
	}
	current = base.Add(25 * time.Hour)
	if _, _, err := store.JoinWorkspace(ctx, "user-suhang", inv.Code); errno.Code(err) != http.StatusBadRequest || errno.Reason(err) != "INVALID_ARGUMENT" {
		t.Fatalf("expired JoinWorkspace err = %v (code=%d reason=%q), want 400 INVALID_ARGUMENT", err, errno.Code(err), errno.Reason(err))
	}

	// Fresh invite within TTL succeeds.
	freshInv, err := store.CreateWorkspaceInvite(ctx, "ws-default")
	if err != nil {
		t.Fatalf("CreateWorkspaceInvite(fresh) failed: %v", err)
	}
	if _, _, err := store.JoinWorkspace(ctx, "user-suhang", freshInv.Code); err != nil {
		t.Fatalf("non-expired JoinWorkspace failed: %v", err)
	}

	// Pairing code expires after 15m.
	pc, err := store.CreatePairingCode(ctx, "ws-default", "")
	if err != nil {
		t.Fatalf("CreatePairingCode failed: %v", err)
	}
	current = current.Add(16 * time.Minute)
	if _, err := store.PairAgent(ctx, "ws-default", "user-self", pc.Code, "Expired Bot", "claude", ""); errno.Code(err) != http.StatusBadRequest || errno.Reason(err) != "INVALID_ARGUMENT" {
		t.Fatalf("expired PairAgent err = %v (code=%d reason=%q), want 400 INVALID_ARGUMENT", err, errno.Code(err), errno.Reason(err))
	}

	// Fresh pairing code within TTL succeeds.
	freshPC, err := store.CreatePairingCode(ctx, "ws-default", "")
	if err != nil {
		t.Fatalf("CreatePairingCode(fresh) failed: %v", err)
	}
	if _, err := store.PairAgent(ctx, "ws-default", "user-self", freshPC.Code, "Valid Bot", "claude", ""); err != nil {
		t.Fatalf("non-expired PairAgent failed: %v", err)
	}
}

func TestMemoryStoreRecallMessageOwnership(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()

	sent, err := store.SendMessage(ctx, SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     "grp-arch",
		ActorID:     "user-self",
		Text:        "只有我自己能撤回",
		OpKey:       "op-recall-owner-test",
	})
	if err != nil {
		t.Fatalf("SendMessage failed: %v", err)
	}

	// Another user cannot recall user-self's message -> 403 FORBIDDEN.
	if _, err := store.RecallMessage(ctx, "ws-default", "grp-arch", "user-zhou", sent.Seq); errno.Code(err) != http.StatusForbidden || errno.Reason(err) != "FORBIDDEN" {
		t.Fatalf("non-sender RecallMessage err = %v (code=%d reason=%q), want 403 FORBIDDEN", err, errno.Code(err), errno.Reason(err))
	}

	// Verify message was not mutated by rejected recall.
	msgs, err := store.ListMessages(ctx, "ws-default", "grp-arch", "user-self")
	if err != nil {
		t.Fatalf("ListMessages failed: %v", err)
	}
	for _, m := range msgs {
		if m.Seq == sent.Seq && (m.Status != "sent" || m.Text != "只有我自己能撤回") {
			t.Fatalf("message mutated after forbidden recall: %+v", m)
		}
	}

	// Original sender CAN recall their own message.
	recalled, err := store.RecallMessage(ctx, "ws-default", "grp-arch", "user-self", sent.Seq)
	if err != nil || recalled.Status != "recalled" || recalled.Text != "" {
		t.Fatalf("sender RecallMessage failed: msg=%+v err=%v", recalled, err)
	}
}

func TestMemoryStoreRemoveWorkspaceMemberCleansGroupMemberships(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()

	// Create a group in ws-default containing user-zhou and agent-kimi, plus a group in ws-lab containing user-zhou.
	defGroup, err := store.CreateGroup(ctx, CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "测试清理成员群",
		MemberIDs:   []string{"user-zhou"},
		AgentIDs:    []string{"agent-claude", "agent-kimi"},
	})
	if err != nil {
		t.Fatalf("CreateGroup(ws-default) failed: %v", err)
	}
	labGroup, err := store.CreateGroup(ctx, CreateGroupInput{
		WorkspaceID: "ws-lab",
		ActorID:     "user-self",
		Name:        "Lab 保留成员群",
		MemberIDs:   []string{"user-zhou"},
		AgentIDs:    []string{"agent-claude"},
	})
	if err != nil {
		t.Fatalf("CreateGroup(ws-lab) failed: %v", err)
	}

	unmounted, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-self", "user-zhou")
	if err != nil {
		t.Fatalf("RemoveWorkspaceMember failed: %v", err)
	}
	if !slices.Contains(unmounted, "agent-kimi") {
		t.Fatalf("unmounted = %v, want agent-kimi", unmounted)
	}

	// Every group in ws-default must no longer include user-zhou or agent-kimi.
	defGroups, err := store.ListGroups(ctx, "ws-default", "user-self")
	if err != nil {
		t.Fatalf("ListGroups(ws-default) failed: %v", err)
	}
	foundDef := false
	for _, g := range defGroups {
		if g.ID == defGroup.ID {
			foundDef = true
		}
		for _, m := range g.Members {
			if m.ID == "user-zhou" || m.ID == "agent-kimi" {
				t.Fatalf("ws-default group %s still contains removed member/agent %s", g.ID, m.ID)
			}
		}
	}
	if !foundDef {
		t.Fatal("created ws-default group missing after RemoveWorkspaceMember")
	}

	// ws-lab group must still retain user-zhou.
	gotLab, err := store.GetGroup(ctx, "ws-lab", labGroup.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup(ws-lab) failed: %v", err)
	}
	hasZhouInLab := false
	for _, m := range gotLab.Members {
		if m.ID == "user-zhou" {
			hasZhouInLab = true
			break
		}
	}
	if !hasZhouInLab {
		t.Fatalf("ws-lab group should still contain user-zhou: %+v", gotLab.Members)
	}
}

func TestInviteExpiryFailClosedAndMemoryGuards(t *testing.T) {
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)

	// Fail-closed expiry checks.
	for _, tc := range []struct {
		name      string
		expiresAt string
		want      bool
	}{
		{"empty string", "", true},
		{"whitespace only", "   ", true},
		{"corrupt timestamp", "not-a-timestamp", true},
		{"exact boundary now == expiresAt", now.Format(time.RFC3339), true},
		{"one second in past", now.Add(-time.Second).Format(time.RFC3339), true},
		{"one second in future", now.Add(time.Second).Format(time.RFC3339), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := isInviteExpired(tc.expiresAt, now); got != tc.want {
				t.Fatalf("isInviteExpired(%q) = %v, want %v", tc.expiresAt, got, tc.want)
			}
		})
	}

	ctx := context.Background()
	store := NewMemoryStore()
	store.SetClock(func() time.Time { return now })

	// Seed pre-existing personal workspace invite & corrupt expires_at invites directly in memory.
	store.mu.Lock()
	store.workspaceInvites["INV-PERSONALMEM00001"] = model.WorkspaceInvite{
		Code:        "INV-PERSONALMEM00001",
		WorkspaceID: "ws-personal",
		ExpiresAt:   now.Add(24 * time.Hour).Format(time.RFC3339),
	}
	store.workspaceInvites["INV-CORRUPTEXP000001"] = model.WorkspaceInvite{
		Code:        "INV-CORRUPTEXP000001",
		WorkspaceID: "ws-default",
		ExpiresAt:   "corrupt-ts",
	}
	store.groupInvites["GRP-EMPTYEXP00000001"] = memoryGroupInviteRecord{
		Code:      "GRP-EMPTYEXP00000001",
		GroupID:   "grp-arch",
		CreatedBy: "user-self",
		ExpiresAt: "",
	}
	store.groupInvites["GRP-CORRUPTEXP000001"] = memoryGroupInviteRecord{
		Code:      "GRP-CORRUPTEXP000001",
		GroupID:   "grp-arch",
		CreatedBy: "user-self",
		ExpiresAt: "invalid-date",
	}
	// Seed a personal workspace non-DM group and an invite for it to verify PreviewInvite=404 and JoinGroupByInvite=400.
	store.mu.Unlock()

	personalGrp, err := store.CreateGroup(ctx, CreateGroupInput{
		WorkspaceID: "ws-personal",
		ActorID:     "user-self",
		Name:        "个人群测试",
		MemberIDs:   []string{"user-self"},
	})
	if err != nil {
		t.Fatalf("CreateGroup(ws-personal) failed: %v", err)
	}
	store.mu.Lock()
	store.groupInvites["GRP-PERSONALMEM00001"] = memoryGroupInviteRecord{
		Code:      "GRP-PERSONALMEM00001",
		GroupID:   personalGrp.ID,
		CreatedBy: "user-self",
		ExpiresAt: now.Add(24 * time.Hour).Format(time.RFC3339),
	}
	// Also test RFC3339Nano vs RFC3339 timestamp ordering in CreateGroupInvite:
	// "2026-12-12T12:00:00.9Z" < "2026-12-12T12:00:00Z" lexically ('.' < 'Z'),
	// but 12:00:00.9Z is actually LATER than 12:00:00Z!
	store.groupInvites["GRP-EARLIER000000001"] = memoryGroupInviteRecord{
		Code:      "GRP-EARLIER000000001",
		GroupID:   "grp-arch",
		CreatedBy: "user-self",
		ExpiresAt: "2026-12-12T12:00:00Z",
	}
	store.groupInvites["GRP-LATER00000000002"] = memoryGroupInviteRecord{
		Code:      "GRP-LATER00000000002",
		GroupID:   "grp-arch",
		CreatedBy: "user-self",
		ExpiresAt: "2026-12-12T12:00:00.9Z",
	}
	store.mu.Unlock()

	if _, err := store.PreviewInvite(ctx, "INV-PERSONALMEM00001"); errno.Code(err) != http.StatusNotFound || errno.FromError(err).Message != "邀请链接无效或已重置" {
		t.Fatalf("PreviewInvite(personal INV) err=%v, want 404 邀请链接无效或已重置", err)
	}
	if _, _, err := store.JoinWorkspace(ctx, "user-suhang", "INV-PERSONALMEM00001"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("JoinWorkspace(personal INV) err=%v, want 400", err)
	}
	if _, err := store.PreviewInvite(ctx, "GRP-PERSONALMEM00001"); errno.Code(err) != http.StatusNotFound || errno.FromError(err).Message != "邀请链接无效或已重置" {
		t.Fatalf("PreviewInvite(personal GRP) err=%v, want 404 邀请链接无效或已重置", err)
	}
	if _, _, err := store.JoinGroupByInvite(ctx, "user-suhang", "GRP-PERSONALMEM00001"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("JoinGroupByInvite(personal GRP) err=%v, want 400", err)
	}

	// Corrupt/empty expires_at fail closed in PreviewInvite and Join*.
	if prev, err := store.PreviewInvite(ctx, "INV-CORRUPTEXP000001"); err != nil || prev.Valid || !prev.Expired {
		t.Fatalf("PreviewInvite(corrupt INV) = %+v err=%v, want valid=false expired=true", prev, err)
	}
	if _, _, err := store.JoinWorkspace(ctx, "user-suhang", "INV-CORRUPTEXP000001"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("JoinWorkspace(corrupt INV) err=%v, want 400", err)
	}
	for _, code := range []string{"GRP-EMPTYEXP00000001", "GRP-CORRUPTEXP000001"} {
		if prev, err := store.PreviewInvite(ctx, code); err != nil || prev.Valid || !prev.Expired {
			t.Fatalf("PreviewInvite(%s) = %+v err=%v, want valid=false expired=true", code, prev, err)
		}
		if _, _, err := store.JoinGroupByInvite(ctx, "user-zhou", code); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("JoinGroupByInvite(%s) err=%v, want 400", code, err)
		}
	}

	// CreateGroupInvite(reset=false) selects the truly later timestamp, not lexically larger string.
	chosen, err := store.CreateGroupInvite(ctx, "user-self", "grp-arch", false)
	if err != nil || chosen.Code != "GRP-LATER00000000002" {
		t.Fatalf("CreateGroupInvite timestamp ordering picked %+v (err=%v), want GRP-LATER00000000002", chosen, err)
	}
}

func TestMemoryStoreGroupWorkspaceAuthAndHonestSyncSkills(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()

	// 1. CreateGroup enforces workspace membership.
	if _, err := store.CreateGroup(ctx, CreateGroupInput{
		WorkspaceID: "ws-personal",
		ActorID:     "user-zhou",
		Name:        "Forbidden Group",
	}); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member CreateGroup err=%v, want 403", err)
	}

	// 2. Private group blocks non-member reads/writes/dissolve; non-owner member cannot remove others or dissolve.
	privGrp, err := store.CreateGroup(ctx, CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "DAO 私有群",
		AgentIDs:    []string{"agent-claude"},
	})
	if err != nil {
		t.Fatalf("CreateGroup failed: %v", err)
	}
	kf, err := store.AddKnowledgeFile(ctx, "ws-default", privGrp.ID, "user-self", "secret.md", 64, "text/markdown", "/api/v1/uploads/upl-1/secret.md")
	if err != nil {
		t.Fatalf("AddKnowledgeFile failed: %v", err)
	}

	if _, err := store.GetGroup(ctx, "all", privGrp.ID, "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member GetGroup err=%v, want 403", err)
	}
	if _, err := store.ListMessages(ctx, "all", privGrp.ID, "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member ListMessages err=%v, want 403", err)
	}
	if _, err := store.SendMessage(ctx, SendMessageInput{WorkspaceID: "all", GroupID: privGrp.ID, ActorID: "user-zhou", Text: "hi"}); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member SendMessage err=%v, want 403", err)
	}
	if err := store.DeleteKnowledgeFile(ctx, "all", privGrp.ID, kf.ID, "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member DeleteKnowledgeFile err=%v, want 403", err)
	}
	if err := store.DissolveGroup(ctx, "all", privGrp.ID, "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member DissolveGroup err=%v, want 403", err)
	}

	// Add user-zhou: can read, cannot remove agent-claude or dissolve, CAN remove self.
	if _, err := store.AddGroupMember(ctx, "all", privGrp.ID, "user-zhou", "user-self"); err != nil {
		t.Fatalf("AddGroupMember(user-zhou) failed: %v", err)
	}
	if _, err := store.RemoveGroupMember(ctx, "all", privGrp.ID, "agent-claude", "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-owner RemoveGroupMember(other) err=%v, want 403", err)
	}
	if err := store.DissolveGroup(ctx, "all", privGrp.ID, "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-owner member DissolveGroup err=%v, want 403", err)
	}
	if _, err := store.RemoveGroupMember(ctx, "all", privGrp.ID, "user-zhou", "user-zhou"); err != nil {
		t.Fatalf("member self-leave RemoveGroupMember failed: %v", err)
	}

	// Public group allows workspace member read, still rejects workspace outsider read.
	pubVis := "public"
	if _, err := store.UpdateGroup(ctx, "all", privGrp.ID, "user-self", UpdateGroupPatch{Visibility: &pubVis}); err != nil {
		t.Fatalf("UpdateGroup(public) failed: %v", err)
	}
	if _, err := store.GetGroup(ctx, "all", privGrp.ID, "user-zhou"); err != nil {
		t.Fatalf("workspace member GetGroup(public) failed: %v", err)
	}
	if _, err := store.GetGroup(ctx, "all", privGrp.ID, "user-suhang"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("workspace outsider GetGroup(public) err=%v, want 403", err)
	}

	// 3. Workspace-scoped reads/writes reject non-member user-zhou on ws-personal.
	if _, err := store.ListIssues(ctx, "ws-personal", "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member ListIssues err=%v, want 403", err)
	}
	if _, err := store.ListIssueStatuses(ctx, "ws-personal", "user-zhou", false); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member ListIssueStatuses err=%v, want 403", err)
	}
	if _, err := store.ListWorkspaceSkills(ctx, "ws-personal", "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member ListWorkspaceSkills err=%v, want 403", err)
	}
	if _, err := store.ListAgents(ctx, "ws-personal", "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member ListAgents err=%v, want 403", err)
	}

	// 4. SyncAgentSkills does not inject fake mock skills and checks ownership.
	ag, err := store.CreateAgent(ctx, CreateAgentInput{
		OwnerID:  "user-self",
		Name:     "Honest Skills Bot",
		Platform: "claude",
	})
	if err != nil {
		t.Fatalf("CreateAgent failed: %v", err)
	}
	if _, _, err := store.SyncAgentSkills(ctx, "all", ag.ID, "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-owner SyncAgentSkills err=%v, want 403", err)
	}
	_, rtEmpty, err := store.SyncAgentSkills(ctx, "all", ag.ID, "user-self")
	if err != nil || len(rtEmpty) != 0 {
		t.Fatalf("SyncAgentSkills before daemon push = %+v err=%v, want empty", rtEmpty, err)
	}
	if _, err := store.UpdateAgentRuntimeSkills(ctx, ag.ID, []model.SkillEntry{
		{ID: "rsk-real", Key: "actual-skill", Name: "Actual Skill", Root: "provider", Enabled: true},
	}); err != nil {
		t.Fatalf("UpdateAgentRuntimeSkills failed: %v", err)
	}
	_, rtReal, err := store.SyncAgentSkills(ctx, "all", ag.ID, "user-self")
	if err != nil || len(rtReal) != 1 || rtReal[0].Key != "actual-skill" {
		t.Fatalf("SyncAgentSkills after daemon push = %+v err=%v, want only actual-skill", rtReal, err)
	}
}
