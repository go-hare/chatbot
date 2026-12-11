package dao_test

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"chatbot/backend/pkg/boot"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/dao"
)

func TestMemoryStoreContactsGraph(t *testing.T) {
	ctx := context.Background()
	store := dao.NewMemoryStore()

	// 1. Seeded overview: bidirectional friendships + pending requests + empty slices for owned agents.
	selfOv, err := store.GetContactsOverview(ctx, "user-self")
	if err != nil {
		t.Fatalf("GetContactsOverview(user-self) failed: %v", err)
	}
	if len(selfOv.Friends) != 2 {
		t.Fatalf("user-self seeded friends = %d, want 2 (%+v)", len(selfOv.Friends), selfOv.Friends)
	}
	if len(selfOv.FriendRequests) != 2 {
		t.Fatalf("user-self seeded incoming requests = %d, want 2", len(selfOv.FriendRequests))
	}
	for _, ownedAgentID := range []string{"agent-claude", "agent-codex", "agent-deepseek", "agent-antigravity"} {
		friends, exists := selfOv.FriendsByMemberID[ownedAgentID]
		if !exists || friends == nil || len(friends) != 0 {
			t.Fatalf("expected initialized empty slice for %s, got exists=%v val=%#v", ownedAgentID, exists, friends)
		}
	}

	// Bidirectional check: user-chennian sees user-self as friend even though only user-self had user-chennian in seed.
	chenOv, err := store.GetContactsOverview(ctx, "user-chennian")
	if err != nil {
		t.Fatalf("GetContactsOverview(user-chennian) failed: %v", err)
	}
	foundSelf := false
	for _, f := range chenOv.Friends {
		if f.ID == "user-self" {
			foundSelf = true
		}
	}
	if !foundSelf {
		t.Fatalf("user-chennian should have bidirectional friendship with user-self: %+v", chenOv.Friends)
	}
	// user-chennian owns external peer agent-chennian-qwen and sees its outgoing seeded request fr-seed-2.
	if _, ok := chenOv.FriendsByMemberID["agent-chennian-qwen"]; !ok {
		t.Fatalf("user-chennian should have friendsByMemberId key for agent-chennian-qwen: %+v", chenOv.FriendsByMemberID)
	}
	foundSeed2 := false
	for _, r := range chenOv.OutgoingFriendRequests {
		if r.ID == "fr-seed-2" && r.From.ID == "agent-chennian-qwen" && r.To.ID == "user-self" {
			foundSeed2 = true
		}
	}
	if !foundSeed2 {
		t.Fatalf("user-chennian should see outgoing request fr-seed-2: %+v", chenOv.OutgoingFriendRequests)
	}

	// 2. External peer agents must NOT pollute user-self's ListAgents.
	selfAgents, err := store.ListAgents(ctx, "all", "user-self")
	if err != nil {
		t.Fatalf("ListAgents(user-self) failed: %v", err)
	}
	for _, ag := range selfAgents {
		if ag.ID == "agent-suhang-glm" || ag.ID == "agent-chennian-qwen" {
			t.Fatalf("external peer agent %s should not appear in user-self ListAgents", ag.ID)
		}
	}

	// 3. Live entity resolution: renaming user-zhou updates resolved friend name & agent ownerName.
	newZhouName := "周云·架构"
	if _, err := store.UpdateUserProfile(ctx, "user-zhou", dao.UpdateUserProfilePatch{Name: &newZhouName}); err != nil {
		t.Fatalf("UpdateUserProfile failed: %v", err)
	}
	selfOv2, err := store.GetContactsOverview(ctx, "user-self")
	if err != nil {
		t.Fatalf("GetContactsOverview after rename failed: %v", err)
	}
	renamedSeen := false
	for _, f := range selfOv2.Friends {
		if f.ID == "user-zhou" && f.Name == newZhouName {
			renamedSeen = true
		}
	}
	if !renamedSeen {
		t.Fatalf("live resolution did not reflect renamed user-zhou: %+v", selfOv2.Friends)
	}
	hits, err := store.SearchContacts(ctx, "user-self", "agent-claude", "kimi")
	if err != nil || len(hits) != 1 || hits[0].Sender.OwnerName != newZhouName {
		t.Fatalf("live resolution on agent ownerName failed: hits=%+v err=%v", hits, err)
	}

	// 4. Note truncation to 200 runes + cardCode exact fallback lookup.
	longNote := strings.Repeat("友", 250)
	res, err := store.SendFriendRequest(ctx, "user-self", dao.SendFriendRequestInput{
		FromID: "agent-claude",
		Query:  "AG-KM6V", // agent-kimi cardCode, case-insensitive
		Note:   longNote,
	})
	if err != nil {
		t.Fatalf("SendFriendRequest by cardCode failed: %v", err)
	}
	if res.AutoAccepted || res.Request.To.ID != "agent-kimi" || len([]rune(res.Request.Note)) != 200 {
		t.Fatalf("unexpected SendFriendRequest result: auto=%v to=%s noteRunes=%d", res.AutoAccepted, res.Request.To.ID, len([]rune(res.Request.Note)))
	}

	// 5. Archived agent cannot search, send, or appear in search results.
	archived := true
	if _, err := store.UpdateAgentConfig(ctx, "all", "agent-deepseek", dao.UpdateAgentConfigPatch{Archived: &archived}); err != nil {
		t.Fatalf("archive agent-deepseek failed: %v", err)
	}
	if _, err := store.SearchContacts(ctx, "user-self", "agent-deepseek", ""); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("archived agent search err = %v, want 400", err)
	}
	dsHits, err := store.SearchContacts(ctx, "user-zhou", "", "deepseek")
	if err != nil {
		t.Fatalf("search deepseek failed: %v", err)
	}
	if len(dsHits) != 0 {
		t.Fatalf("archived agent-deepseek should be excluded from search: %+v", dsHits)
	}
	selfOv3, err := store.GetContactsOverview(ctx, "user-self")
	if err != nil {
		t.Fatalf("GetContactsOverview after archive failed: %v", err)
	}
	if _, ok := selfOv3.FriendsByMemberID["agent-deepseek"]; ok {
		t.Fatalf("archived agent-deepseek should be excluded from friendsByMemberId")
	}

	// 6. SearchContacts email enumeration protection: partial email substring must NOT match, exact email DOES match.
	regUser, err := store.RegisterUser(ctx, dao.RegisterUserInput{
		Username:    "mira.ops",
		Email:       "unique.mailbox@corp.example",
		Password:    "password123",
		DisplayName: "Mira",
	})
	if err != nil {
		t.Fatalf("RegisterUser failed: %v", err)
	}
	for _, partial := range []string{"@corp.example", "unique.mailbox", "corp.ex"} {
		partialHits, err := store.SearchContacts(ctx, "user-self", "", partial)
		if err != nil {
			t.Fatalf("SearchContacts(%q) failed: %v", partial, err)
		}
		for _, h := range partialHits {
			if h.Sender.ID == regUser.UserID {
				t.Fatalf("partial email query %q unexpectedly matched user %s", partial, regUser.UserID)
			}
		}
	}
	exactHits, err := store.SearchContacts(ctx, "user-self", "", "UNIQUE.MAILBOX@CORP.EXAMPLE")
	if err != nil || len(exactHits) != 1 || exactHits[0].Sender.ID != regUser.UserID {
		t.Fatalf("exact case-insensitive email search = %+v err=%v, want [%s]", exactHits, err, regUser.UserID)
	}

	// 7. SearchContacts bucket quota: >10 matching humans must NOT starve agents!
	for i := 0; i < 15; i++ {
		_, err := store.RegisterUser(ctx, dao.RegisterUserInput{
			Username:    fmt.Sprintf("quota.user.%02d", i),
			Email:       fmt.Sprintf("quota.%02d@quota.example", i),
			Password:    "password123",
			DisplayName: fmt.Sprintf("Quota Human %02d", i),
		})
		if err != nil {
			t.Fatalf("RegisterUser quota %d failed: %v", i, err)
		}
	}
	quotaHits, err := store.SearchContacts(ctx, "user-self", "", "")
	if err != nil {
		t.Fatalf("SearchContacts discovery with >10 humans failed: %v", err)
	}
	humanCount, agentCount := 0, 0
	for _, h := range quotaHits {
		if h.Sender.Kind == "human" {
			humanCount++
		} else if h.Sender.Kind == "agent" {
			agentCount++
		}
	}
	if len(quotaHits) > 20 || agentCount == 0 || humanCount == 0 {
		t.Fatalf("SearchContacts quota failed: total=%d humans=%d agents=%d", len(quotaHits), humanCount, agentCount)
	}

	// 8. RemoveFriend returns Deleted=false when no friendship existed, and Deleted=true when removing an existing friend.
	noOpRem, err := store.RemoveFriend(ctx, "user-self", "user-self", regUser.UserID)
	if err != nil || noOpRem.Deleted {
		t.Fatalf("RemoveFriend on non-friend = %+v err=%v, want Deleted=false", noOpRem, err)
	}

	// 9. RespondFriendRequestGraph(accept=true) rejects archived agent with 400.
	reqToAgent, err := store.SendFriendRequest(ctx, "user-self", dao.SendFriendRequestInput{
		FromID: "user-self",
		ToID:   "agent-kimi",
	})
	if err != nil {
		t.Fatalf("SendFriendRequest to agent-kimi failed: %v", err)
	}
	if _, err := store.UpdateAgentConfig(ctx, "all", "agent-kimi", dao.UpdateAgentConfigPatch{Archived: &archived}); err != nil {
		t.Fatalf("archive agent-kimi failed: %v", err)
	}
	if _, err := store.RespondFriendRequestGraph(ctx, "user-zhou", reqToAgent.Request.ID, true); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("accepting request for archived agent err = %v, want 400", err)
	}
}

func TestPostgresContactsGraphTablesAndLegacyMigration(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_DSN"))
	if dsn == "" {
		dsn = strings.TrimSpace(os.Getenv("DATABASE_DSN"))
	}
	if dsn == "" {
		t.Skip("TEST_DATABASE_DSN / DATABASE_DSN 未设置，跳过 PostgreSQL 好友关系集成测试")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	db, err := boot.InitDB(ctx, boot.DatabaseConf{
		DSN:                    dsn,
		MaxOpenConns:           5,
		MaxIdleConns:           2,
		ConnMaxLifetimeSeconds: 300,
		SQLLogLevel:            "warn",
	})
	if err != nil {
		t.Fatalf("boot.InitDB 失败: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	pgIM, err := dao.NewPostgresStore(db)
	if err != nil {
		t.Fatalf("NewPostgresStore failed: %v", err)
	}

	// Simulate an older database where external peer agents did not exist in agents table yet.
	if err := db.GORM().Exec("DELETE FROM agents WHERE id IN ('agent-suhang-glm', 'agent-chennian-qwen')").Error; err != nil {
		t.Fatalf("delete external peer agents failed: %v", err)
	}

	// 1. Run NewPostgresContactsGraphStore (calls EnsureContactsGraphTables) TWICE to verify strict idempotency.
	cg, err := dao.NewPostgresContactsGraphStore(db.GORM())
	if err != nil {
		t.Fatalf("first NewPostgresContactsGraphStore failed: %v", err)
	}
	if err := dao.EnsureContactsGraphTables(db.GORM()); err != nil {
		t.Fatalf("second EnsureContactsGraphTables failed: %v", err)
	}

	// External peer agents must be upserted without changing user-self's ListAgents.
	selfAgents, err := pgIM.ListAgents(ctx, "all", "user-self")
	if err != nil || len(selfAgents) != 5 {
		t.Fatalf("ListAgents(user-self) = %d err=%v, want 5", len(selfAgents), err)
	}

	// Legacy user_contacts.group_invitations_json must remain untouched while requests were migrated with zero double-counting.
	legacyBundle, err := pgIM.ListContacts(ctx, "all", "user-self")
	if err != nil {
		t.Fatalf("legacy ListContacts failed: %v", err)
	}
	if len(legacyBundle.GroupInvitations) != 1 || legacyBundle.GroupInvitations[0].ID != "gi-seed-1" {
		t.Fatalf("group_invitations_json should remain untouched: %+v", legacyBundle.GroupInvitations)
	}
	if len(legacyBundle.FriendRequests) != 0 {
		t.Fatalf("legacy friend_requests_json should be cleared after migration: %+v", legacyBundle.FriendRequests)
	}

	// 2. Verify migrated bidirectional friendships & pending requests.
	selfOv, err := cg.GetContactsOverview(ctx, "user-self")
	if err != nil {
		t.Fatalf("pg GetContactsOverview(user-self) failed: %v", err)
	}
	if len(selfOv.Friends) != 2 || len(selfOv.FriendRequests) != 2 {
		t.Fatalf("migrated overview mismatch: friends=%d reqs=%d", len(selfOv.Friends), len(selfOv.FriendRequests))
	}
	chenOv, err := cg.GetContactsOverview(ctx, "user-chennian")
	if err != nil {
		t.Fatalf("pg GetContactsOverview(user-chennian) failed: %v", err)
	}
	if len(chenOv.Friends) != 1 || chenOv.Friends[0].ID != "user-self" {
		t.Fatalf("user-chennian bidirectional migration failed: %+v", chenOv.Friends)
	}

	// 3. Remove a previously migrated friend, re-run EnsureContactsGraphTables, confirm it is NOT resurrected!
	remRes, err := cg.RemoveFriend(ctx, "user-self", "user-self", "user-chennian")
	if err != nil || !remRes.Deleted {
		t.Fatalf("pg RemoveFriend failed: %+v %v", remRes, err)
	}
	if err := dao.EnsureContactsGraphTables(db.GORM()); err != nil {
		t.Fatalf("re-run EnsureContactsGraphTables after delete failed: %v", err)
	}
	chenOvAfter, err := cg.GetContactsOverview(ctx, "user-chennian")
	if err != nil {
		t.Fatalf("pg GetContactsOverview(user-chennian) after delete failed: %v", err)
	}
	if len(chenOvAfter.Friends) != 0 {
		t.Fatalf("deleted legacy friend should not be resurrected after re-running migration: %+v", chenOvAfter.Friends)
	}

	// 4. Full Postgres agent-to-agent send -> auto-accept -> search -> remove cycle.
	s1, err := cg.SendFriendRequest(ctx, "user-self", dao.SendFriendRequestInput{
		FromID: "agent-claude",
		ToID:   "agent-kimi",
		Note:   "PG 测试",
	})
	if err != nil || s1.AutoAccepted {
		t.Fatalf("pg SendFriendRequest failed: %+v %v", s1, err)
	}
	// Duplicate -> 409
	if _, err := cg.SendFriendRequest(ctx, "user-self", dao.SendFriendRequestInput{FromID: "agent-claude", ToID: "agent-kimi"}); errno.Code(err) != http.StatusConflict {
		t.Fatalf("pg duplicate send err = %v, want 409", err)
	}
	// Mutual reverse -> auto-accept!
	s2, err := cg.SendFriendRequest(ctx, "user-zhou", dao.SendFriendRequestInput{
		FromID: "agent-kimi",
		ToID:   "agent-claude",
	})
	if err != nil || !s2.AutoAccepted || !slices.Contains(s2.AffectedUserIDs, "user-self") || !slices.Contains(s2.AffectedUserIDs, "user-zhou") {
		t.Fatalf("pg reverse auto-accept failed: %+v %v", s2, err)
	}
	hits, err := cg.SearchContacts(ctx, "user-self", "agent-claude", "kimi")
	if err != nil || len(hits) != 1 || hits[0].Relation != "friend" {
		t.Fatalf("pg SearchContacts after auto-accept = %+v err=%v, want relation=friend", hits, err)
	}
}
