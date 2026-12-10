package dao

import (
	"context"
	"net/http"
	"slices"
	"testing"
	"time"

	"chatbot/backend/pkg/errno"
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
