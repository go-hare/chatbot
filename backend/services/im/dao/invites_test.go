package dao_test

import (
	"context"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/dao"
)

var (
	workspaceInviteCodePattern = regexp.MustCompile(`^INV-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{16}$`)
	groupInviteCodePattern     = regexp.MustCompile(`^GRP-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{16}$`)
)

func TestMemoryInvitesAndCardsLifecycle(t *testing.T) {
	ctx := context.Background()
	store := dao.NewMemoryStore()
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	store.SetClock(func() time.Time { return now })
	invStore := dao.NewMemoryInviteStore(store)

	t.Run("case-insensitive JoinWorkspace and PreviewInvite for INV-*", func(t *testing.T) {
		inv, err := store.CreateWorkspaceInvite(ctx, "ws-default")
		if err != nil {
			t.Fatalf("CreateWorkspaceInvite failed: %v", err)
		}
		if !workspaceInviteCodePattern.MatchString(inv.Code) {
			t.Fatalf("workspace invite code %q does not match 16-char high-entropy format", inv.Code)
		}

		// Preview with lowercase code succeeds without auth.
		preview, err := invStore.PreviewInvite(ctx, "  "+strings.ToLower(inv.Code)+" ")
		if err != nil {
			t.Fatalf("PreviewInvite(INV) failed: %v", err)
		}
		if preview.Kind != "workspace" || !preview.Valid || preview.Expired || preview.WorkspaceID != "ws-default" || preview.Name == "" || preview.MemberCount < 2 {
			t.Fatalf("unexpected workspace invite preview: %+v", preview)
		}

		// Join with lowercase code succeeds.
		ws, member, err := store.JoinWorkspace(ctx, "user-suhang", strings.ToLower(inv.Code))
		if err != nil {
			t.Fatalf("JoinWorkspace lowercase failed: %v", err)
		}
		if ws.ID != "ws-default" || member.UserID != "user-suhang" {
			t.Fatalf("unexpected JoinWorkspace result: ws=%+v member=%+v", ws, member)
		}

		// Advance clock past 24h workspace invite TTL -> preview still returns 200 with valid=false, expired=true.
		now = now.Add(25 * time.Hour)
		expiredPreview, err := invStore.PreviewInvite(ctx, inv.Code)
		if err != nil {
			t.Fatalf("PreviewInvite(expired INV) should return preview, got err: %v", err)
		}
		if expiredPreview.Valid || !expiredPreview.Expired || expiredPreview.Name != ws.Name {
			t.Fatalf("expected expired preview with workspace name, got %+v", expiredPreview)
		}

		// Join expired workspace invite fails with 400.
		if _, _, err := store.JoinWorkspace(ctx, "user-chennian", inv.Code); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("expected 400 for expired workspace invite, got err=%v", err)
		}
	})

	t.Run("CreateGroupInvite idempotency, reset, guards, DM rejection, PreviewInvite and JoinGroupByInvite", func(t *testing.T) {
		now = time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)

		// Non-member cannot create or reset group invite.
		if _, err := invStore.CreateGroupInvite(ctx, "user-suhang", "grp-arch", false); errno.Code(err) != http.StatusForbidden {
			t.Fatalf("non-member CreateGroupInvite(reset=false) err=%v, want 403", err)
		}
		if _, err := invStore.CreateGroupInvite(ctx, "user-suhang", "grp-arch", true); errno.Code(err) != http.StatusForbidden {
			t.Fatalf("non-member CreateGroupInvite(reset=true) err=%v, want 403", err)
		}
		// Empty actorID is rejected with 401.
		if _, err := invStore.CreateGroupInvite(ctx, "   ", "grp-arch", false); errno.Code(err) != http.StatusUnauthorized {
			t.Fatalf("empty actor CreateGroupInvite err=%v, want 401", err)
		}
		if _, _, err := invStore.JoinGroupByInvite(ctx, "", "GRP-AAAAAAAAAAAAAAAA"); errno.Code(err) != http.StatusUnauthorized {
			t.Fatalf("empty actor JoinGroupByInvite err=%v, want 401", err)
		}
		// Oversized code (>64 runes) is rejected with 400.
		oversized := "GRP-" + strings.Repeat("A", 65)
		if _, err := invStore.PreviewInvite(ctx, oversized); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("oversized PreviewInvite err=%v, want 400", err)
		}
		if _, err := invStore.PreviewCard(ctx, strings.Repeat("x", 65)); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("oversized PreviewCard err=%v, want 400", err)
		}
		if _, _, err := invStore.JoinGroupByInvite(ctx, "user-suhang", oversized); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("oversized JoinGroupByInvite err=%v, want 400", err)
		}
		if _, _, err := store.JoinWorkspace(ctx, "user-suhang", "INV-"+strings.Repeat("A", 65)); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("oversized JoinWorkspace err=%v, want 400", err)
		}

		// Missing group returns 404.
		if _, err := invStore.CreateGroupInvite(ctx, "user-self", "grp-does-not-exist", false); errno.Code(err) != http.StatusNotFound {
			t.Fatalf("missing group CreateGroupInvite err=%v, want 404", err)
		}
		// DM group cannot create group invite.
		dmGroup, err := store.CreateGroup(ctx, dao.CreateGroupInput{
			WorkspaceID: "ws-default",
			ActorID:     "user-self",
			Name:        "私聊测试",
			MemberIDs:   []string{"user-zhou"},
			IsDirect:    true,
		})
		if err != nil {
			t.Fatalf("CreateGroup DM failed: %v", err)
		}
		if _, err := invStore.CreateGroupInvite(ctx, "user-self", dmGroup.ID, false); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("DM CreateGroupInvite err=%v, want 400", err)
		}

		// Personal workspace cannot create workspace invite or group invite.
		if _, err := store.CreateWorkspaceInvite(ctx, "ws-personal"); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("personal CreateWorkspaceInvite err=%v, want 400", err)
		}
		personalGrp, err := store.CreateGroup(ctx, dao.CreateGroupInput{
			WorkspaceID: "ws-personal",
			ActorID:     "user-self",
			Name:        "个人空间测试群",
			MemberIDs:   []string{"user-self"},
		})
		if err != nil {
			t.Fatalf("CreateGroup(ws-personal) failed: %v", err)
		}
		if _, err := invStore.CreateGroupInvite(ctx, "user-self", personalGrp.ID, false); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("personal group CreateGroupInvite err=%v, want 400", err)
		}

		// Member creates invite; second call without reset returns identical code.
		inv1, err := invStore.CreateGroupInvite(ctx, "user-self", "grp-arch", false)
		if err != nil {
			t.Fatalf("CreateGroupInvite failed: %v", err)
		}
		if !groupInviteCodePattern.MatchString(inv1.Code) || inv1.GroupID != "grp-arch" || inv1.CreatedBy != "user-self" {
			t.Fatalf("unexpected group invite: %+v", inv1)
		}
		inv1Again, err := invStore.CreateGroupInvite(ctx, "user-zhou", "grp-arch", false)
		if err != nil {
			t.Fatalf("idempotent CreateGroupInvite failed: %v", err)
		}
		if inv1Again.Code != inv1.Code {
			t.Fatalf("expected idempotent invite code %q, got %q", inv1.Code, inv1Again.Code)
		}

		// Reset rotates code and revokes the old one.
		now = now.Add(time.Minute)
		inv2, err := invStore.CreateGroupInvite(ctx, "user-self", "grp-arch", true)
		if err != nil {
			t.Fatalf("reset CreateGroupInvite failed: %v", err)
		}
		if inv2.Code == inv1.Code || !groupInviteCodePattern.MatchString(inv2.Code) {
			t.Fatalf("reset did not rotate code: old=%q new=%q", inv1.Code, inv2.Code)
		}
		if _, err := invStore.PreviewInvite(ctx, inv1.Code); errno.Code(err) != http.StatusNotFound {
			t.Fatalf("revoked invite PreviewInvite err=%v, want 404", err)
		}
		if _, _, err := invStore.JoinGroupByInvite(ctx, "user-suhang", inv1.Code); errno.Code(err) != http.StatusNotFound {
			t.Fatalf("revoked invite JoinGroupByInvite err=%v, want 404", err)
		}

		// Non-workspace member cannot redeem active GRP-* code -> 403 FORBIDDEN.
		if _, _, err := invStore.JoinGroupByInvite(ctx, "user-chennian", inv2.Code); errno.Code(err) != http.StatusForbidden {
			t.Fatalf("non-workspace-member JoinGroupByInvite err=%v, want 403", err)
		}

		// Preview active group invite (case-insensitive).
		preview, err := invStore.PreviewInvite(ctx, strings.ToLower(inv2.Code))
		if err != nil {
			t.Fatalf("PreviewInvite(GRP) failed: %v", err)
		}
		if preview.Kind != "group" || !preview.Valid || preview.Expired || preview.GroupID != "grp-arch" || preview.Name == "" || preview.MemberCount == 0 {
			t.Fatalf("unexpected group invite preview: %+v", preview)
		}

		// Join with lowercase code adds new member; repeat is idempotent.
		gid, already, err := invStore.JoinGroupByInvite(ctx, "user-suhang", strings.ToLower(inv2.Code))
		if err != nil || gid != "grp-arch" || already {
			t.Fatalf("first JoinGroupByInvite = (%q, %v, %v), want (grp-arch, false, nil)", gid, already, err)
		}
		gid2, already2, err := invStore.JoinGroupByInvite(ctx, "user-suhang", inv2.Code)
		if err != nil || gid2 != "grp-arch" || !already2 {
			t.Fatalf("second JoinGroupByInvite = (%q, %v, %v), want (grp-arch, true, nil)", gid2, already2, err)
		}
		g, err := store.GetGroup(ctx, "all", "grp-arch", "user-suhang")
		if err != nil {
			t.Fatalf("GetGroup failed: %v", err)
		}
		count := 0
		for _, m := range g.Members {
			if m.ID == "user-suhang" {
				count++
			}
		}
		if count != 1 {
			t.Fatalf("user-suhang member count = %d, want 1", count)
		}

		// Expire inv2 (> 7 days): PreviewInvite returns valid=false, expired=true; Join returns 400.
		now = now.Add(8 * 24 * time.Hour)
		expPrev, err := invStore.PreviewInvite(ctx, inv2.Code)
		if err != nil {
			t.Fatalf("PreviewInvite(expired GRP) failed: %v", err)
		}
		if expPrev.Valid || !expPrev.Expired || expPrev.GroupID != "grp-arch" {
			t.Fatalf("expected expired group preview, got %+v", expPrev)
		}
		if _, _, err := invStore.JoinGroupByInvite(ctx, "user-chennian", inv2.Code); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("expired JoinGroupByInvite err=%v, want 400", err)
		}

		// Creating invite without reset after expiry issues a fresh code.
		inv3, err := invStore.CreateGroupInvite(ctx, "user-self", "grp-arch", false)
		if err != nil || inv3.Code == inv2.Code {
			t.Fatalf("expected new invite after expiry, got %+v err=%v", inv3, err)
		}

		// Unrecognized prefix returns 404.
		if _, err := invStore.PreviewInvite(ctx, "UNKNOWN-123456"); errno.Code(err) != http.StatusNotFound {
			t.Fatalf("unknown prefix PreviewInvite err=%v, want 404", err)
		}
	})

	t.Run("DissolveGroup removes group invites and unified 404 message", func(t *testing.T) {
		now = time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
		tmpGrp, err := store.CreateGroup(ctx, dao.CreateGroupInput{
			WorkspaceID: "ws-default",
			ActorID:     "user-self",
			Name:        "即将解散群",
			MemberIDs:   []string{"user-self"},
		})
		if err != nil {
			t.Fatalf("CreateGroup failed: %v", err)
		}
		inv, err := invStore.CreateGroupInvite(ctx, "user-self", tmpGrp.ID, false)
		if err != nil {
			t.Fatalf("CreateGroupInvite failed: %v", err)
		}
		if err := store.DissolveGroup(ctx, "ws-default", tmpGrp.ID, "user-self"); err != nil {
			t.Fatalf("DissolveGroup failed: %v", err)
		}
		if _, err := invStore.PreviewInvite(ctx, inv.Code); errno.Code(err) != http.StatusNotFound || errno.FromError(err).Message != "邀请链接无效或已重置" {
			t.Fatalf("dissolved PreviewInvite err=%v (code=%d msg=%q), want 404 邀请链接无效或已重置", err, errno.Code(err), errno.FromError(err).Message)
		}
		if _, _, err := invStore.JoinGroupByInvite(ctx, "user-suhang", inv.Code); errno.Code(err) != http.StatusNotFound || errno.FromError(err).Message != "邀请链接无效或已重置" {
			t.Fatalf("dissolved JoinGroupByInvite err=%v (code=%d msg=%q), want 404 邀请链接无效或已重置", err, errno.Code(err), errno.FromError(err).Message)
		}
	})

	t.Run("RemoveWorkspaceMember revokes kicked user's group invites only in that workspace", func(t *testing.T) {
		now = time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
		// user-zhou creates an invite in ws-default (grp-arch) and an invite in ws-lab.
		// Reset grp-arch so user-zhou is the creator of its active invite.
		zhouDefInv, err := invStore.CreateGroupInvite(ctx, "user-zhou", "grp-arch", true)
		if err != nil {
			t.Fatalf("user-zhou CreateGroupInvite(ws-default) failed: %v", err)
		}
		labGrp, err := store.CreateGroup(ctx, dao.CreateGroupInput{
			WorkspaceID: "ws-lab",
			ActorID:     "user-self",
			Name:        "Lab 邀请保留测试群",
			MemberIDs:   []string{"user-self", "user-zhou"},
		})
		if err != nil {
			t.Fatalf("CreateGroup(ws-lab) failed: %v", err)
		}
		zhouLabInv, err := invStore.CreateGroupInvite(ctx, "user-zhou", labGrp.ID, true)
		if err != nil {
			t.Fatalf("user-zhou CreateGroupInvite(ws-lab) failed: %v", err)
		}
		// Another group in ws-default has invite created by user-self (must remain active).
		otherDefGrp, err := store.CreateGroup(ctx, dao.CreateGroupInput{
			WorkspaceID: "ws-default",
			ActorID:     "user-self",
			Name:        "保留邀请测试群",
			MemberIDs:   []string{"user-self", "user-zhou"},
		})
		if err != nil {
			t.Fatalf("CreateGroup failed: %v", err)
		}
		selfDefInv, err := invStore.CreateGroupInvite(ctx, "user-self", otherDefGrp.ID, false)
		if err != nil {
			t.Fatalf("user-self CreateGroupInvite failed: %v", err)
		}

		// Kick user-zhou from ws-default.
		if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-self", "user-zhou"); err != nil {
			t.Fatalf("RemoveWorkspaceMember failed: %v", err)
		}

		// user-zhou's invite in ws-default must be revoked (404).
		if _, err := invStore.PreviewInvite(ctx, zhouDefInv.Code); errno.Code(err) != http.StatusNotFound {
			t.Fatalf("kicked user's ws-default invite PreviewInvite err=%v, want 404", err)
		}
		if _, _, err := invStore.JoinGroupByInvite(ctx, "user-suhang", zhouDefInv.Code); errno.Code(err) != http.StatusNotFound {
			t.Fatalf("kicked user's ws-default invite JoinGroupByInvite err=%v, want 404", err)
		}
		// user-self's invite in ws-default must remain active.
		if prev, err := invStore.PreviewInvite(ctx, selfDefInv.Code); err != nil || !prev.Valid {
			t.Fatalf("other user's ws-default invite should remain valid: prev=%+v err=%v", prev, err)
		}
		// user-zhou's invite in ws-lab must remain active.
		if prev, err := invStore.PreviewInvite(ctx, zhouLabInv.Code); err != nil || !prev.Valid {
			t.Fatalf("kicked user's ws-lab invite should remain valid: prev=%+v err=%v", prev, err)
		}
	})

	t.Run("parallel JoinGroupByInvite on MemoryStore yields exactly one alreadyMember=false", func(t *testing.T) {
		now = time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
		// Add user-chennian to ws-default first so workspace membership check passes.
		wsInv, err := store.CreateWorkspaceInvite(ctx, "ws-default")
		if err != nil {
			t.Fatalf("CreateWorkspaceInvite failed: %v", err)
		}
		if _, _, err := store.JoinWorkspace(ctx, "user-chennian", wsInv.Code); err != nil {
			t.Fatalf("JoinWorkspace(user-chennian) failed: %v", err)
		}
		concGrp, err := store.CreateGroup(ctx, dao.CreateGroupInput{
			WorkspaceID: "ws-default",
			ActorID:     "user-self",
			Name:        "并发加群测试",
			MemberIDs:   []string{"user-self"},
		})
		if err != nil {
			t.Fatalf("CreateGroup failed: %v", err)
		}
		inv, err := invStore.CreateGroupInvite(ctx, "user-self", concGrp.ID, false)
		if err != nil {
			t.Fatalf("CreateGroupInvite failed: %v", err)
		}

		const workers = 12
		var firstJoins atomic.Int32
		var alreadyJoins atomic.Int32
		var wg sync.WaitGroup
		start := make(chan struct{})
		for range workers {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				gid, already, jErr := invStore.JoinGroupByInvite(ctx, "user-chennian", inv.Code)
				if jErr != nil {
					t.Errorf("parallel JoinGroupByInvite failed: %v", jErr)
					return
				}
				if gid != concGrp.ID {
					t.Errorf("parallel JoinGroupByInvite groupID=%q, want %q", gid, concGrp.ID)
					return
				}
				if already {
					alreadyJoins.Add(1)
				} else {
					firstJoins.Add(1)
				}
			}()
		}
		close(start)
		wg.Wait()

		if firstJoins.Load() != 1 || alreadyJoins.Load() != workers-1 {
			t.Fatalf("parallel joins: first=%d already=%d, want first=1 already=%d", firstJoins.Load(), alreadyJoins.Load(), workers-1)
		}
		g, err := store.GetGroup(ctx, "all", concGrp.ID, "user-chennian")
		if err != nil {
			t.Fatalf("GetGroup failed: %v", err)
		}
		cnt := 0
		for _, m := range g.Members {
			if m.ID == "user-chennian" {
				cnt++
			}
		}
		if cnt != 1 {
			t.Fatalf("user-chennian member count=%d, want 1", cnt)
		}
	})

	t.Run("PreviewCard for human, agent, case-insensitivity, unknown, and archived agent", func(t *testing.T) {
		humanCard, err := invStore.PreviewCard(ctx, "LS8X2K")
		if err != nil {
			t.Fatalf("PreviewCard(human) failed: %v", err)
		}
		if !humanCard.Valid || humanCard.Kind != "human" || humanCard.CardCode != "ls8x2k" || humanCard.Name != "林深" {
			t.Fatalf("unexpected human card preview: %+v", humanCard)
		}

		agentCard, err := invStore.PreviewCard(ctx, "AG-CL9X")
		if err != nil {
			t.Fatalf("PreviewCard(agent) failed: %v", err)
		}
		if !agentCard.Valid || agentCard.Kind != "agent" || agentCard.CardCode != "ag-cl9x" || agentCard.Platform != "claude" || agentCard.Badge == "" {
			t.Fatalf("unexpected agent card preview: %+v", agentCard)
		}

		if _, err := invStore.PreviewCard(ctx, "no-such-card"); errno.Code(err) != http.StatusNotFound {
			t.Fatalf("unknown card err=%v, want 404", err)
		}

		// Archived agent should not resolve as active card.
		archived := true
		if _, err := store.UpdateAgentConfig(ctx, "all", "agent-kimi", dao.UpdateAgentConfigPatch{Archived: &archived}); err != nil {
			t.Fatalf("archive agent failed: %v", err)
		}
		if _, err := invStore.PreviewCard(ctx, "ag-km6v"); errno.Code(err) != http.StatusNotFound {
			t.Fatalf("archived agent card err=%v, want 404", err)
		}
	})
}

func TestPostgresInvitesAndCardsLifecycle(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	ctx := context.Background()
	pgStore, err := dao.NewPostgresStore(db)
	if err != nil {
		t.Fatalf("NewPostgresStore failed: %v", err)
	}
	invStore, err := dao.NewPostgresInviteStore(db.GORM())
	if err != nil {
		t.Fatalf("NewPostgresInviteStore failed: %v", err)
	}

	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	invStore.SetClock(func() time.Time { return now })

	// 1. Workspace invite case-insensitive join + preview + high-entropy code
	wsInv, err := pgStore.CreateWorkspaceInvite(ctx, "ws-default")
	if err != nil {
		t.Fatalf("CreateWorkspaceInvite failed: %v", err)
	}
	if !workspaceInviteCodePattern.MatchString(wsInv.Code) {
		t.Fatalf("PG workspace invite code %q does not match 16-char high-entropy format", wsInv.Code)
	}
	wsPreview, err := invStore.PreviewInvite(ctx, strings.ToLower(wsInv.Code))
	if err != nil || wsPreview.Kind != "workspace" || !wsPreview.Valid || wsPreview.WorkspaceID != "ws-default" {
		t.Fatalf("PreviewInvite(INV) = %+v, err=%v", wsPreview, err)
	}
	ws, mem, err := pgStore.JoinWorkspace(ctx, "user-suhang", strings.ToLower(wsInv.Code))
	if err != nil || ws.ID != "ws-default" || mem.UserID != "user-suhang" {
		t.Fatalf("JoinWorkspace lowercase = (%+v, %+v, %v)", ws, mem, err)
	}

	// 2. Guards: empty actorID, oversized code, personal workspace, non-member reset=true, non-workspace member
	if _, err := invStore.CreateGroupInvite(ctx, "", "grp-arch", false); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("PG empty actor CreateGroupInvite err=%v, want 401", err)
	}
	if _, _, err := invStore.JoinGroupByInvite(ctx, "  ", "GRP-AAAAAAAAAAAAAAAA"); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("PG empty actor JoinGroupByInvite err=%v, want 401", err)
	}
	oversized := "GRP-" + strings.Repeat("A", 65)
	if _, err := invStore.PreviewInvite(ctx, oversized); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("PG oversized PreviewInvite err=%v, want 400", err)
	}
	if _, err := invStore.PreviewCard(ctx, strings.Repeat("a", 65)); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("PG oversized PreviewCard err=%v, want 400", err)
	}
	if _, _, err := invStore.JoinGroupByInvite(ctx, "user-suhang", oversized); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("PG oversized JoinGroupByInvite err=%v, want 400", err)
	}
	if _, err := pgStore.CreateWorkspaceInvite(ctx, "ws-personal"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("PG personal CreateWorkspaceInvite err=%v, want 400", err)
	}
	// Seed a legacy ws-personal workspace invite row directly to verify PreviewInvite=404 and JoinWorkspace=400.
	if err := db.GORM().Exec(
		`INSERT INTO workspace_invites (code, workspace_id, expires_at) VALUES (?, ?, ?)`,
		"INV-PERSONALLEGACY01", "ws-personal", now.Add(24*time.Hour).Format(time.RFC3339),
	).Error; err != nil {
		t.Fatalf("seed personal workspace_invites failed: %v", err)
	}
	if _, err := invStore.PreviewInvite(ctx, "INV-PERSONALLEGACY01"); errno.Code(err) != http.StatusNotFound || errno.FromError(err).Message != "邀请链接无效或已重置" {
		t.Fatalf("PG personal INV PreviewInvite err=%v, want 404 邀请链接无效或已重置", err)
	}
	if _, _, err := pgStore.JoinWorkspace(ctx, "user-suhang", "INV-PERSONALLEGACY01"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("PG personal INV JoinWorkspace err=%v, want 400", err)
	}

	personalGrp, err := pgStore.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-personal",
		ActorID:     "user-self",
		Name:        "PG个人空间测试群",
		MemberIDs:   []string{"user-self"},
	})
	if err != nil {
		t.Fatalf("PG CreateGroup(ws-personal) failed: %v", err)
	}
	if _, err := invStore.CreateGroupInvite(ctx, "user-self", personalGrp.ID, false); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("PG personal CreateGroupInvite err=%v, want 400", err)
	}
	if err := db.GORM().Exec(
		`INSERT INTO group_invites (code, group_id, created_by, expires_at, revoked_at) VALUES (?, ?, ?, ?, '')`,
		"GRP-PERSONALLEGACY01", personalGrp.ID, "user-self", now.Add(24*time.Hour).Format(time.RFC3339),
	).Error; err != nil {
		t.Fatalf("seed personal group_invites failed: %v", err)
	}
	if _, err := invStore.PreviewInvite(ctx, "GRP-PERSONALLEGACY01"); errno.Code(err) != http.StatusNotFound || errno.FromError(err).Message != "邀请链接无效或已重置" {
		t.Fatalf("PG personal GRP PreviewInvite err=%v, want 404 邀请链接无效或已重置", err)
	}
	if _, _, err := invStore.JoinGroupByInvite(ctx, "user-suhang", "GRP-PERSONALLEGACY01"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("PG personal GRP JoinGroupByInvite err=%v, want 400", err)
	}

	// 3. Group invite create, idempotent, reset, preview, join
	if _, err := invStore.CreateGroupInvite(ctx, "user-suhang", "grp-arch", false); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member CreateGroupInvite(reset=false) err=%v, want 403", err)
	}
	if _, err := invStore.CreateGroupInvite(ctx, "user-suhang", "grp-arch", true); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member CreateGroupInvite(reset=true) err=%v, want 403", err)
	}
	gInv1, err := invStore.CreateGroupInvite(ctx, "user-self", "grp-arch", false)
	if err != nil {
		t.Fatalf("CreateGroupInvite failed: %v", err)
	}
	if !groupInviteCodePattern.MatchString(gInv1.Code) {
		t.Fatalf("PG group invite code %q does not match 16-char high-entropy format", gInv1.Code)
	}
	gInv1Again, err := invStore.CreateGroupInvite(ctx, "user-self", "grp-arch", false)
	if err != nil || gInv1Again.Code != gInv1.Code {
		t.Fatalf("expected idempotent invite %q, got %+v err=%v", gInv1.Code, gInv1Again, err)
	}
	now = now.Add(time.Minute)
	gInv2, err := invStore.CreateGroupInvite(ctx, "user-self", "grp-arch", true)
	if err != nil || gInv2.Code == gInv1.Code {
		t.Fatalf("expected rotated code, old=%q new=%+v err=%v", gInv1.Code, gInv2, err)
	}
	if _, err := invStore.PreviewInvite(ctx, gInv1.Code); errno.Code(err) != http.StatusNotFound {
		t.Fatalf("revoked invite preview err=%v, want 404", err)
	}

	// Non-workspace member (user-chennian) cannot redeem active GRP-* code -> 403.
	if _, _, err := invStore.JoinGroupByInvite(ctx, "user-chennian", gInv2.Code); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("PG non-workspace-member JoinGroupByInvite err=%v, want 403", err)
	}

	gid, already, err := invStore.JoinGroupByInvite(ctx, "user-suhang", strings.ToLower(gInv2.Code))
	if err != nil || gid != "grp-arch" || already {
		t.Fatalf("JoinGroupByInvite = (%q, %v, %v)", gid, already, err)
	}
	gid2, already2, err := invStore.JoinGroupByInvite(ctx, "user-suhang", gInv2.Code)
	if err != nil || gid2 != "grp-arch" || !already2 {
		t.Fatalf("second JoinGroupByInvite = (%q, %v, %v)", gid2, already2, err)
	}
	grp, err := pgStore.GetGroup(ctx, "all", "grp-arch", "user-suhang")
	if err != nil {
		t.Fatalf("GetGroup failed: %v", err)
	}
	memberIDs := make([]string, len(grp.Members))
	for i, m := range grp.Members {
		memberIDs[i] = m.ID
	}
	if !slices.Contains(memberIDs, "user-suhang") {
		t.Fatalf("joined user missing from group members: %v", memberIDs)
	}

	// 4. Empty / corrupt expires_at must fail closed (treated as expired).
	for _, tc := range []struct {
		code      string
		expiresAt string
	}{
		{"GRP-EMPTYEXPIRES0001", ""},
		{"GRP-CORRUPTEXPIRES01", "not-a-valid-timestamp"},
	} {
		if err := db.GORM().Exec(
			`INSERT INTO group_invites (code, group_id, created_by, expires_at, revoked_at) VALUES (?, 'grp-arch', 'user-self', ?, '')`,
			tc.code, tc.expiresAt,
		).Error; err != nil {
			t.Fatalf("seed corrupt group_invite %s failed: %v", tc.code, err)
		}
		prev, err := invStore.PreviewInvite(ctx, tc.code)
		if err != nil || prev.Valid || !prev.Expired {
			t.Fatalf("fail-closed PreviewInvite(%s) = %+v err=%v, want valid=false expired=true", tc.code, prev, err)
		}
		if _, _, err := invStore.JoinGroupByInvite(ctx, "user-suhang", tc.code); errno.Code(err) != http.StatusBadRequest {
			t.Fatalf("fail-closed JoinGroupByInvite(%s) err=%v, want 400", tc.code, err)
		}
	}

	// 5. Expired group invite preview & join
	now = now.Add(8 * 24 * time.Hour)
	expPrev, err := invStore.PreviewInvite(ctx, gInv2.Code)
	if err != nil || expPrev.Valid || !expPrev.Expired {
		t.Fatalf("expected expired preview, got %+v err=%v", expPrev, err)
	}
	if _, _, err := invStore.JoinGroupByInvite(ctx, "user-chennian", gInv2.Code); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("expired join err=%v, want 400", err)
	}

	// 6. DissolveGroup cleans group_invites and returns unified 404 message.
	now = time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	dissolveGrp, err := pgStore.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "PG解散群测试",
		MemberIDs:   []string{"user-self"},
	})
	if err != nil {
		t.Fatalf("CreateGroup failed: %v", err)
	}
	dissolveInv, err := invStore.CreateGroupInvite(ctx, "user-self", dissolveGrp.ID, false)
	if err != nil {
		t.Fatalf("CreateGroupInvite failed: %v", err)
	}
	if err := pgStore.DissolveGroup(ctx, "ws-default", dissolveGrp.ID, "user-self"); err != nil {
		t.Fatalf("DissolveGroup failed: %v", err)
	}
	var remainingInvCount int64
	if err := db.GORM().Table("group_invites").Where("group_id = ?", dissolveGrp.ID).Count(&remainingInvCount).Error; err != nil || remainingInvCount != 0 {
		t.Fatalf("group_invites not deleted on DissolveGroup: count=%d err=%v", remainingInvCount, err)
	}
	if _, err := invStore.PreviewInvite(ctx, dissolveInv.Code); errno.Code(err) != http.StatusNotFound || errno.FromError(err).Message != "邀请链接无效或已重置" {
		t.Fatalf("dissolved PreviewInvite err=%v, want 404 邀请链接无效或已重置", err)
	}
	if _, _, err := invStore.JoinGroupByInvite(ctx, "user-suhang", dissolveInv.Code); errno.Code(err) != http.StatusNotFound || errno.FromError(err).Message != "邀请链接无效或已重置" {
		t.Fatalf("dissolved JoinGroupByInvite err=%v, want 404 邀请链接无效或已重置", err)
	}

	// 7. RemoveWorkspaceMember revokes kicked user's group_invites in that workspace only.
	zhouDefInv, err := invStore.CreateGroupInvite(ctx, "user-zhou", "grp-arch", true)
	if err != nil {
		t.Fatalf("user-zhou CreateGroupInvite(ws-default) failed: %v", err)
	}
	pgLabGrp, err := pgStore.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-lab",
		ActorID:     "user-self",
		Name:        "PG Lab 邀请保留测试群",
		MemberIDs:   []string{"user-self", "user-zhou"},
	})
	if err != nil {
		t.Fatalf("CreateGroup(ws-lab) failed: %v", err)
	}
	zhouLabInv, err := invStore.CreateGroupInvite(ctx, "user-zhou", pgLabGrp.ID, true)
	if err != nil {
		t.Fatalf("user-zhou CreateGroupInvite(ws-lab) failed: %v", err)
	}
	if _, err := pgStore.RemoveWorkspaceMember(ctx, "ws-default", "user-self", "user-zhou"); err != nil {
		t.Fatalf("RemoveWorkspaceMember failed: %v", err)
	}
	if _, err := invStore.PreviewInvite(ctx, zhouDefInv.Code); errno.Code(err) != http.StatusNotFound {
		t.Fatalf("PG kicked user's ws-default invite should be 404, got err=%v", err)
	}
	if prev, err := invStore.PreviewInvite(ctx, zhouLabInv.Code); err != nil || !prev.Valid {
		t.Fatalf("PG kicked user's ws-lab invite should remain valid: prev=%+v err=%v", prev, err)
	}

	// 8. Card previews
	hCard, err := invStore.PreviewCard(ctx, "LS8X2K")
	if err != nil || !hCard.Valid || hCard.Kind != "human" || hCard.CardCode != "ls8x2k" {
		t.Fatalf("PreviewCard(human) = %+v err=%v", hCard, err)
	}
	aCard, err := invStore.PreviewCard(ctx, "AG-CL9X")
	if err != nil || !aCard.Valid || aCard.Kind != "agent" || aCard.CardCode != "ag-cl9x" {
		t.Fatalf("PreviewCard(agent) = %+v err=%v", aCard, err)
	}
	if _, err := invStore.PreviewCard(ctx, "missing-code"); errno.Code(err) != http.StatusNotFound {
		t.Fatalf("PreviewCard(missing) err=%v, want 404", err)
	}
}

func TestPostgresInviteConcurrencyAndMigration(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	ctx := context.Background()
	pgStore, err := dao.NewPostgresStore(db)
	if err != nil {
		t.Fatalf("NewPostgresStore failed: %v", err)
	}
	invStore, err := dao.NewPostgresInviteStore(db.GORM())
	if err != nil {
		t.Fatalf("NewPostgresInviteStore failed: %v", err)
	}

	t.Run("parallel JoinWorkspace is idempotent with single workspace_members row", func(t *testing.T) {
		wsInv, err := pgStore.CreateWorkspaceInvite(ctx, "ws-default")
		if err != nil {
			t.Fatalf("CreateWorkspaceInvite failed: %v", err)
		}

		const workers = 10
		var wg sync.WaitGroup
		start := make(chan struct{})
		for range workers {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				ws, mem, jErr := pgStore.JoinWorkspace(ctx, "user-chennian", wsInv.Code)
				if jErr != nil {
					t.Errorf("parallel JoinWorkspace failed: %v", jErr)
					return
				}
				if ws.ID != "ws-default" || mem.UserID != "user-chennian" {
					t.Errorf("unexpected JoinWorkspace result: ws=%+v mem=%+v", ws, mem)
				}
			}()
		}
		close(start)
		wg.Wait()

		var count int64
		if err := db.GORM().Table("workspace_members").
			Where("workspace_id = 'ws-default' AND user_id = 'user-chennian'").
			Count(&count).Error; err != nil || count != 1 {
			t.Fatalf("workspace_members count for user-chennian = %d (err=%v), want 1", count, err)
		}
	})

	t.Run("parallel JoinGroupByInvite same user yields exactly one alreadyMember=false", func(t *testing.T) {
		grp, err := pgStore.CreateGroup(ctx, dao.CreateGroupInput{
			WorkspaceID: "ws-default",
			ActorID:     "user-self",
			Name:        "PG并发加群测试",
			MemberIDs:   []string{"user-self"},
		})
		if err != nil {
			t.Fatalf("CreateGroup failed: %v", err)
		}
		inv, err := invStore.CreateGroupInvite(ctx, "user-self", grp.ID, false)
		if err != nil {
			t.Fatalf("CreateGroupInvite failed: %v", err)
		}

		const workers = 10
		var firstJoins atomic.Int32
		var alreadyJoins atomic.Int32
		var wg sync.WaitGroup
		start := make(chan struct{})
		for range workers {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				gid, already, jErr := invStore.JoinGroupByInvite(ctx, "user-chennian", inv.Code)
				if jErr != nil {
					t.Errorf("parallel PG JoinGroupByInvite failed: %v", jErr)
					return
				}
				if gid != grp.ID {
					t.Errorf("parallel PG JoinGroupByInvite gid=%q, want %q", gid, grp.ID)
					return
				}
				if already {
					alreadyJoins.Add(1)
				} else {
					firstJoins.Add(1)
				}
			}()
		}
		close(start)
		wg.Wait()

		if firstJoins.Load() != 1 || alreadyJoins.Load() != workers-1 {
			t.Fatalf("parallel PG joins: first=%d already=%d, want first=1 already=%d", firstJoins.Load(), alreadyJoins.Load(), workers-1)
		}
		got, err := pgStore.GetGroup(ctx, "all", grp.ID, "user-chennian")
		if err != nil {
			t.Fatalf("GetGroup failed: %v", err)
		}
		cnt := 0
		for _, m := range got.Members {
			if m.ID == "user-chennian" {
				cnt++
			}
		}
		if cnt != 1 {
			t.Fatalf("user-chennian member count=%d, want 1", cnt)
		}
	})

	t.Run("parallel JoinGroupByInvite vs CreateGroupInvite(reset=true) has no deadlock or TOCTOU anomaly", func(t *testing.T) {
		wsInv, err := pgStore.CreateWorkspaceInvite(ctx, "ws-default")
		if err != nil {
			t.Fatalf("CreateWorkspaceInvite failed: %v", err)
		}
		if _, _, err := pgStore.JoinWorkspace(ctx, "user-suhang", wsInv.Code); err != nil {
			t.Fatalf("JoinWorkspace(user-suhang) failed: %v", err)
		}

		for iter := range 15 {
			grp, err := pgStore.CreateGroup(ctx, dao.CreateGroupInput{
				WorkspaceID: "ws-default",
				ActorID:     "user-self",
				Name:        "PG并发重置竞争群",
				MemberIDs:   []string{"user-self"},
			})
			if err != nil {
				t.Fatalf("iter %d CreateGroup failed: %v", iter, err)
			}
			inv, err := invStore.CreateGroupInvite(ctx, "user-self", grp.ID, false)
			if err != nil {
				t.Fatalf("iter %d CreateGroupInvite failed: %v", iter, err)
			}

			var joinErr error
			var resetErr error
			var resetInv dao.GroupInvite
			start := make(chan struct{})
			var wg sync.WaitGroup
			wg.Add(2)
			go func() {
				defer wg.Done()
				<-start
				_, _, joinErr = invStore.JoinGroupByInvite(ctx, "user-suhang", inv.Code)
			}()
			go func() {
				defer wg.Done()
				<-start
				resetInv, resetErr = invStore.CreateGroupInvite(ctx, "user-self", grp.ID, true)
			}()
			close(start)
			wg.Wait()

			if resetErr != nil {
				t.Fatalf("iter %d reset failed: %v", iter, resetErr)
			}
			if resetInv.Code == inv.Code {
				t.Fatalf("iter %d reset did not rotate code", iter)
			}
			got, err := pgStore.GetGroup(ctx, "all", grp.ID, "user-self")
			if err != nil {
				t.Fatalf("iter %d GetGroup failed: %v", iter, err)
			}
			hasSuhang := false
			for _, m := range got.Members {
				if m.ID == "user-suhang" {
					hasSuhang = true
				}
			}
			if joinErr == nil {
				if !hasSuhang {
					t.Fatalf("iter %d JoinGroupByInvite succeeded but user-suhang missing from group", iter)
				}
			} else {
				if errno.Code(joinErr) != http.StatusNotFound {
					t.Fatalf("iter %d JoinGroupByInvite unexpected err=%v, want 404", iter, joinErr)
				}
				if hasSuhang {
					t.Fatalf("iter %d JoinGroupByInvite returned 404 but user-suhang was added to group", iter)
				}
			}
		}
	})

	t.Run("auto-migration recreates group_invites and card_code functional unique indexes", func(t *testing.T) {
		for _, stmt := range []string{
			`DROP TABLE IF EXISTS group_invites`,
			`DROP INDEX IF EXISTS idx_users_card_code_lower`,
			`DROP INDEX IF EXISTS idx_agents_card_code_lower`,
		} {
			if err := db.GORM().Exec(stmt).Error; err != nil {
				t.Fatalf("exec %q failed: %v", stmt, err)
			}
		}

		if _, err := dao.NewPostgresInviteStore(db.GORM()); err != nil {
			t.Fatalf("NewPostgresInviteStore auto-migration failed: %v", err)
		}

		if !db.GORM().Migrator().HasTable("group_invites") {
			t.Fatal("group_invites table not recreated by NewPostgresInviteStore")
		}
		for _, idxName := range []string{"idx_users_card_code_lower", "idx_agents_card_code_lower"} {
			var idxCount int64
			if err := db.GORM().Raw(
				`SELECT COUNT(*) FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ?`,
				idxName,
			).Scan(&idxCount).Error; err != nil || idxCount != 1 {
				t.Fatalf("expected index %q to exist (count=%d err=%v)", idxName, idxCount, err)
			}
		}

		// Also verify PostgresStore.seedIfEmpty recreates them when dropped.
		for _, stmt := range []string{
			`DROP TABLE IF EXISTS group_invites`,
			`DROP INDEX IF EXISTS idx_users_card_code_lower`,
			`DROP INDEX IF EXISTS idx_agents_card_code_lower`,
		} {
			if err := db.GORM().Exec(stmt).Error; err != nil {
				t.Fatalf("exec %q failed: %v", stmt, err)
			}
		}
		if _, err := dao.NewPostgresStore(db); err != nil {
			t.Fatalf("NewPostgresStore seedIfEmpty auto-migration failed: %v", err)
		}
		if !db.GORM().Migrator().HasTable("group_invites") {
			t.Fatal("group_invites table not recreated by NewPostgresStore")
		}
		for _, idxName := range []string{"idx_users_card_code_lower", "idx_agents_card_code_lower"} {
			var idxCount int64
			if err := db.GORM().Raw(
				`SELECT COUNT(*) FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ?`,
				idxName,
			).Scan(&idxCount).Error; err != nil || idxCount != 1 {
				t.Fatalf("expected index %q recreated by seedIfEmpty (count=%d err=%v)", idxName, idxCount, err)
			}
		}
	})
}
