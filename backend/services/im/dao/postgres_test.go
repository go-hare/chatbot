package dao_test

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"chatbot/backend/pkg/boot"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/model"
	"github.com/bytedance/gopkg/cloud/metainfo"
)

func openTestPostgres(t *testing.T) boot.Database {
	t.Helper()
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_DSN"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_DSN 未设置，跳过真实 PostgreSQL 集成测试")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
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
	return db
}

func resetAndApplySchema(t *testing.T, db boot.Database) {
	t.Helper()
	sqlBytes, err := os.ReadFile(filepath.Join("..", "model", "sql", "im.sql"))
	if err != nil {
		t.Fatalf("读取 im.sql 失败: %v", err)
	}
	if err := db.GORM().Exec(string(sqlBytes)).Error; err != nil {
		t.Fatalf("应用 im.sql 失败: %v", err)
	}
	truncate := `TRUNCATE TABLE
		workspaces, workspace_members, workspace_invites, users,
		user_credentials, personal_access_tokens,
		agents, workspace_agent_bindings, pairing_codes,
		groups, group_invites, group_member_reads, messages, issue_statuses, issues,
		user_contacts, entity_friendships, entity_friend_requests,
		knowledge_files, workspace_skills,
		scheduled_job_runs, scheduled_jobs;`
	if err := db.GORM().Exec(truncate).Error; err != nil {
		t.Fatalf("清空测试表失败: %v", err)
	}
}

func TestPostgresStoreFullLifecycleAndRestartPersistence(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	ctx := context.Background()
	stores, err := dao.Init("postgres", db)
	if err != nil {
		t.Fatalf("dao.Init(postgres) 失败: %v", err)
	}
	store := stores.IM

	// 1. Seed verification + idempotency check
	workspaces, err := store.ListWorkspaces(ctx, "user-self")
	if err != nil || len(workspaces) != 3 {
		t.Fatalf("seed workspaces = %d, err = %v; want 3", len(workspaces), err)
	}
	if workspaces[0].ID != "ws-personal" || workspaces[1].ID != "ws-default" || workspaces[2].ID != "ws-lab" {
		t.Fatalf("unexpected workspace order: %+v", workspaces)
	}

	// Re-initializing PostgresStore on non-empty DB must be a no-op
	if _, err := dao.NewPostgresStore(db); err != nil {
		t.Fatalf("idempotent NewPostgresStore 失败: %v", err)
	}
	workspacesAgain, err := store.ListWorkspaces(ctx, "user-self")
	if err != nil || len(workspacesAgain) != 3 {
		t.Fatalf("re-init altered workspaces: %d, %v", len(workspacesAgain), err)
	}

	// 2. Workspaces: create, update, invite, join, members
	createdWS, err := store.CreateWorkspace(ctx, "user-self", "测试团队空间", "Postgres 持久化空间", "PG")
	if err != nil || createdWS.IssuePrefix != "PG" || createdWS.Kind != "team" {
		t.Fatalf("CreateWorkspace failed: %+v %v", createdWS, err)
	}
	newDesc := "更新后的描述"
	updatedWS, err := store.UpdateWorkspace(ctx, createdWS.ID, dao.UpdateWorkspacePatch{Description: &newDesc})
	if err != nil || updatedWS.Description != newDesc {
		t.Fatalf("UpdateWorkspace failed: %+v %v", updatedWS, err)
	}
	if ok, err := store.IsWorkspaceMember(ctx, createdWS.ID, "user-self"); err != nil || !ok {
		t.Fatalf("owner should be member: ok=%v err=%v", ok, err)
	}
	if ok, err := store.IsWorkspaceMember(ctx, createdWS.ID, "user-zhou"); err != nil || ok {
		t.Fatalf("user-zhou should not be member yet: ok=%v err=%v", ok, err)
	}
	inv, err := store.CreateWorkspaceInvite(ctx, createdWS.ID)
	if err != nil || inv.Code == "" {
		t.Fatalf("CreateWorkspaceInvite failed: %+v %v", inv, err)
	}
	joinedWS, member, err := store.JoinWorkspace(ctx, "user-zhou", inv.Code)
	if err != nil || joinedWS.ID != createdWS.ID || member.UserID != "user-zhou" {
		t.Fatalf("JoinWorkspace failed: ws=%+v member=%+v err=%v", joinedWS, member, err)
	}
	// Idempotent join
	_, member2, err := store.JoinWorkspace(ctx, "user-zhou", inv.Code)
	if err != nil || member2.ID != member.ID {
		t.Fatalf("idempotent JoinWorkspace failed: %+v %v", member2, err)
	}
	members, err := store.ListWorkspaceMembers(ctx, createdWS.ID)
	if err != nil || len(members) != 2 {
		t.Fatalf("ListWorkspaceMembers = %d, err=%v", len(members), err)
	}
	wsStatuses, err := store.ListIssueStatuses(ctx, createdWS.ID, "user-self", false)
	if err != nil || len(wsStatuses) != 5 {
		t.Fatalf("new workspace should have 5 default statuses, got %d (%v)", len(wsStatuses), err)
	}
	wsSkills, err := store.ListWorkspaceSkills(ctx, createdWS.ID, "user-self")
	if err != nil || len(wsSkills) != 3 {
		t.Fatalf("new workspace should have 3 default skills, got %d (%v)", len(wsSkills), err)
	}

	// 3. User profile & settings (including zero-value bools)
	u, err := store.GetUser(ctx, "user-self")
	if err != nil || u.Name != "林深" || !u.IsSelf {
		t.Fatalf("GetUser failed: %+v %v", u, err)
	}
	newIntro := "Postgres 测试简介"
	acceptFR := false
	u, err = store.UpdateUserProfile(ctx, "user-self", dao.UpdateUserProfilePatch{
		Intro:                &newIntro,
		AcceptFriendRequests: &acceptFR,
	})
	if err != nil || u.Intro != newIntro || u.AcceptFriendRequests {
		t.Fatalf("UpdateUserProfile failed: %+v %v", u, err)
	}
	themeDark := "dark"
	notifOff := false
	settings, err := store.UpdateUserSettings(ctx, "user-self", dao.UpdateUserSettingsPatch{
		Theme:                &themeDark,
		NotificationsEnabled: &notifOff,
	})
	if err != nil || settings.Theme != "dark" || settings.NotificationsEnabled {
		t.Fatalf("UpdateUserSettings failed: %+v %v", settings, err)
	}
	settingsRead, err := store.GetUserSettings(ctx, "user-self")
	if err != nil || settingsRead.Theme != "dark" || settingsRead.NotificationsEnabled {
		t.Fatalf("GetUserSettings after update failed: %+v %v", settingsRead, err)
	}

	// 4. Groups: global inbox, create, update (bool false), add/remove member, mark read, dissolve
	globalGroups, err := store.ListGroups(ctx, "all", "user-self")
	if err != nil || len(globalGroups) != 7 {
		t.Fatalf("global groups = %d, err=%v; want 7", len(globalGroups), err)
	}
	zhouGroups, err := store.ListGroups(ctx, "", "user-zhou")
	if err != nil || len(zhouGroups) != 3 {
		t.Fatalf("zhou global groups = %d, err=%v; want 3", len(zhouGroups), err)
	}
	grp, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "PG 联调群",
		Topic:       "持久化验证",
		Category:    "研发",
		AgentIDs:    []string{"agent-claude"},
	})
	if err != nil || len(grp.Members) != 2 {
		t.Fatalf("CreateGroup failed: %+v %v", grp, err)
	}
	pinnedTrue := true
	grp, err = store.UpdateGroup(ctx, "ws-default", grp.ID, "user-self", dao.UpdateGroupPatch{Pinned: &pinnedTrue})
	if err != nil || !grp.Pinned {
		t.Fatalf("UpdateGroup pinned=true failed: %+v %v", grp, err)
	}
	pinnedFalse := false
	grp, err = store.UpdateGroup(ctx, "ws-default", grp.ID, "user-self", dao.UpdateGroupPatch{Pinned: &pinnedFalse})
	if err != nil || grp.Pinned {
		t.Fatalf("UpdateGroup pinned=false failed: %+v %v", grp, err)
	}
	grp, err = store.AddGroupMember(ctx, "ws-default", grp.ID, "agent-codex", "user-self")
	if err != nil || len(grp.Members) != 3 {
		t.Fatalf("AddGroupMember failed: %+v %v", grp, err)
	}
	grp, err = store.RemoveGroupMember(ctx, "ws-default", grp.ID, "agent-codex", "user-self")
	if err != nil || len(grp.Members) != 2 {
		t.Fatalf("RemoveGroupMember failed: %+v %v", grp, err)
	}

	// 5. Messages: idempotent SendMessage, streaming create/finalize, reaction toggle, recall, mark read
	msg1, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     grp.ID,
		ActorID:     "user-self",
		Text:        "第一条持久化消息",
		OpKey:       "pg-op-1",
	})
	if err != nil || msg1.Seq != 1 {
		t.Fatalf("SendMessage 1 failed: %+v %v", msg1, err)
	}
	msg1Dup, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     grp.ID,
		ActorID:     "user-self",
		Text:        "第一条持久化消息",
		OpKey:       "pg-op-1",
	})
	if err != nil || msg1Dup.ID != msg1.ID || msg1Dup.Seq != msg1.Seq {
		t.Fatalf("SendMessage idempotency failed: first=%+v second=%+v err=%v", msg1, msg1Dup, err)
	}
	replySeq := msg1.Seq
	streamMsg, err := store.CreateStreamingMessage(ctx, "ws-default", grp.ID, "agent-claude", "user-self", &replySeq)
	if err != nil || streamMsg.Seq != 2 || streamMsg.Status != "streaming" {
		t.Fatalf("CreateStreamingMessage failed: %+v %v", streamMsg, err)
	}
	finalMsg, err := store.FinalizeStreamingMessage(ctx, dao.FinalizeStreamingInput{
		WorkspaceID: "ws-default",
		GroupID:     grp.ID,
		MessageID:   streamMsg.ID,
		Text:        "流式落库完成",
		Reasoning:   "思考链路",
		Summary:     "摘要",
		Parts:       []model.ContentPart{{Type: "text", Text: "流式落库完成"}},
		Status:      "sent",
	}, "user-self")
	if err != nil || finalMsg.Status != "sent" || finalMsg.Text != "流式落库完成" || len(finalMsg.Parts) != 1 {
		t.Fatalf("FinalizeStreamingMessage failed: %+v %v", finalMsg, err)
	}
	reacted, err := store.ToggleReaction(ctx, "ws-default", grp.ID, "user-self", finalMsg.Seq, "🚀")
	if err != nil || len(reacted.Reactions) != 1 || reacted.Reactions[0].Emoji != "🚀" {
		t.Fatalf("ToggleReaction add failed: %+v %v", reacted, err)
	}
	unreacted, err := store.ToggleReaction(ctx, "ws-default", grp.ID, "user-self", finalMsg.Seq, "🚀")
	if err != nil || len(unreacted.Reactions) != 0 {
		t.Fatalf("ToggleReaction remove failed: %+v %v", unreacted, err)
	}
	recalled, err := store.RecallMessage(ctx, "ws-default", grp.ID, "user-self", msg1.Seq)
	if err != nil || recalled.Status != "recalled" || recalled.Text != "" {
		t.Fatalf("RecallMessage failed: %+v %v", recalled, err)
	}
	grpRead, err := store.MarkGroupRead(ctx, "ws-default", grp.ID, "user-self", 2)
	if err != nil || grpRead.ReadSeq != 2 || grpRead.UnreadCount != 0 {
		t.Fatalf("MarkGroupRead failed: %+v %v", grpRead, err)
	}

	// Knowledge files on grp, then dissolve grp
	kf, err := store.AddKnowledgeFile(ctx, "ws-default", grp.ID, "user-self", "spec.md", 1024, "text/markdown", "data:text/markdown,ok")
	if err != nil || kf.Name != "spec.md" {
		t.Fatalf("AddKnowledgeFile failed: %+v %v", kf, err)
	}
	kfs, err := store.ListKnowledgeFiles(ctx, "ws-default", grp.ID, "user-self")
	if err != nil || len(kfs) != 1 {
		t.Fatalf("ListKnowledgeFiles = %d, err=%v", len(kfs), err)
	}
	if err := store.DeleteKnowledgeFile(ctx, "ws-default", grp.ID, kf.ID, "user-self"); err != nil {
		t.Fatalf("DeleteKnowledgeFile failed: %v", err)
	}
	if err := store.DissolveGroup(ctx, "ws-default", grp.ID, "user-self"); err != nil {
		t.Fatalf("DissolveGroup failed: %v", err)
	}
	if _, err := store.GetGroup(ctx, "ws-default", grp.ID, "user-self"); errno.Code(err) != http.StatusNotFound {
		t.Fatalf("dissolved group should return 404, got %v", err)
	}

	// 6. Issue Statuses & Issues: custom status, atomic issue creation, update status system message, delete status migration
	customSt, err := store.CreateIssueStatus(ctx, dao.CreateIssueStatusInput{
		WorkspaceID: "ws-default",
		Key:         "started_qa",
		Name:        "待验收",
		Description: "等待验收",
		Category:    "started",
		Color:       "#f59e0b",
		Icon:        "three_quarters",
	})
	if err != nil || customSt.Key != "started_qa" {
		t.Fatalf("CreateIssueStatus failed: %+v %v", customSt, err)
	}
	// Duplicate key -> 409
	if _, err := store.CreateIssueStatus(ctx, dao.CreateIssueStatusInput{
		WorkspaceID: "ws-default", Key: "started_qa", Name: "重复", Category: "started", Color: "#000000", Icon: "circle",
	}); errno.Code(err) != http.StatusConflict {
		t.Fatalf("duplicate status key should return 409, got %v", err)
	}
	// Reorder
	reordered, err := store.ReorderIssueStatuses(ctx, "ws-default", "user-self", []string{customSt.ID, "ws-default-st-todo"})
	if err != nil || reordered[0].ID != customSt.ID || reordered[0].Position != 0 {
		t.Fatalf("ReorderIssueStatuses failed: %+v %v", reordered, err)
	}
	// Create issue with custom status (1 assignee -> direct)
	issueRes, err := store.CreateIssue(ctx, dao.CreateIssueInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Title:       "PG 持久化任务",
		Description: "验证重启后保留",
		Status:      customSt.Key,
		Priority:    "high",
		AssigneeIDs: []string{"agent-codex"},
	})
	if err != nil || issueRes.Issue.ChatMode != "direct" || !issueRes.Group.IsDirect || issueRes.OpeningMessage.Seq != 1 {
		t.Fatalf("CreateIssue failed: %+v %v", issueRes, err)
	}
	// Update issue status -> appends system message
	nextSt := "in_review"
	nextAssignees := []string{"agent-codex", "agent-claude"}
	updRes, err := store.UpdateIssue(ctx, "ws-default", issueRes.Issue.ID, "user-self", dao.UpdateIssuePatch{
		Status:      &nextSt,
		AssigneeIDs: &nextAssignees,
	})
	if err != nil || updRes.SystemMessage == nil || updRes.SystemMessage.Kind != "system" {
		t.Fatalf("UpdateIssue failed: %+v %v", updRes, err)
	}
	// Create a second issue on customSt, then delete customSt -> migrates to in_progress
	issueToMigrate, err := store.CreateIssue(ctx, dao.CreateIssueInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Title:       "待迁移任务",
		Status:      customSt.Key,
		Priority:    "medium",
		AssigneeIDs: []string{"user-zhou", "agent-claude"},
	})
	if err != nil || issueToMigrate.Issue.ChatMode != "group" {
		t.Fatalf("CreateIssue(group) failed: %+v %v", issueToMigrate, err)
	}
	if err := store.DeleteIssueStatus(ctx, "ws-default", "ws-default-st-todo", "user-self", "in_progress"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("deleting system status should return 400, got %v", err)
	}
	if err := store.DeleteIssueStatus(ctx, "ws-default", customSt.ID, "user-self", "in_progress"); err != nil {
		t.Fatalf("DeleteIssueStatus failed: %v", err)
	}
	issues, err := store.ListIssues(ctx, "ws-default", "user-self")
	if err != nil {
		t.Fatalf("ListIssues failed: %v", err)
	}
	migratedOK := false
	for _, it := range issues {
		if it.ID == issueToMigrate.Issue.ID && it.Status == "in_progress" {
			migratedOK = true
		}
	}
	if !migratedOK {
		t.Fatalf("issue was not migrated to in_progress after DeleteIssueStatus")
	}
	if err := store.DeleteIssue(ctx, "ws-default", issueToMigrate.Issue.ID, "user-self"); err != nil {
		t.Fatalf("DeleteIssue failed: %v", err)
	}

	// 7. Agents, Env, WakeMode, Mount/Unmount, Pairing, Skills
	mountedCodex, err := store.MountAgentToWorkspace(ctx, "ws-lab", "agent-codex")
	if err != nil || !slices.Contains(mountedCodex.MountedWorkspaceIDs, "ws-lab") {
		t.Fatalf("MountAgentToWorkspace failed: %+v %v", mountedCodex, err)
	}
	unmountedCodex, err := store.UnmountAgentFromWorkspace(ctx, "ws-lab", "agent-codex")
	if err != nil || slices.Contains(unmountedCodex.MountedWorkspaceIDs, "ws-lab") {
		t.Fatalf("UnmountAgentFromWorkspace failed: %+v %v", unmountedCodex, err)
	}
	env, err := store.PutAgentEnv(ctx, "ws-default", "agent-codex", map[string]string{"KEY_A": "1", "KEY_B": "2"})
	if err != nil || len(env) != 2 {
		t.Fatalf("PutAgentEnv failed: %+v %v", env, err)
	}
	agCodex, err := store.GetAgent(ctx, "ws-default", "agent-codex")
	if err != nil || !agCodex.HasCustomEnv || agCodex.CustomEnvKeyCount != 2 {
		t.Fatalf("GetAgent env counts wrong: %+v %v", agCodex, err)
	}
	agCodex, err = store.UpdateAgentWakeMode(ctx, "ws-default", "agent-codex", "checkin", 15)
	if err != nil || agCodex.WakeState != "fallback" || agCodex.WakeIntervalMinutes != 15 {
		t.Fatalf("UpdateAgentWakeMode failed: %+v %v", agCodex, err)
	}
	pc, err := store.CreatePairingCode(ctx, "ws-default", "grp-arch")
	if err != nil || pc.Code == "" {
		t.Fatalf("CreatePairingCode failed: %+v %v", pc, err)
	}
	paired, err := store.PairAgent(ctx, "ws-default", "user-self", pc.Code, "本地配对助手", "claude", "")
	if err != nil || !slices.Contains(paired.MountedWorkspaceIDs, "ws-personal") || !slices.Contains(paired.MountedWorkspaceIDs, "ws-default") {
		t.Fatalf("PairAgent failed: %+v %v", paired, err)
	}
	if paired.Model != "" {
		t.Fatalf("PairAgent Model = %q, want empty string", paired.Model)
	}
	if paired.MaxConcurrentTasks != dao.DefaultAgentMaxConcurrentTasks {
		t.Fatalf("PairAgent MaxConcurrentTasks = %d, want %d", paired.MaxConcurrentTasks, dao.DefaultAgentMaxConcurrentTasks)
	}
	// Reusing consumed code must fail
	if _, err := store.PairAgent(ctx, "ws-default", "user-self", pc.Code, "重复", "claude", ""); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("consumed pairing code should fail 400, got %v", err)
	}
	// SyncAgentSkills returns real persisted runtime skills without injecting fake mock skills.
	_, rskillsEmpty, err := store.SyncAgentSkills(ctx, "ws-default", paired.ID, "user-self")
	if err != nil || len(rskillsEmpty) != 0 {
		t.Fatalf("SyncAgentSkills before daemon push = len=%d err=%v, want 0", len(rskillsEmpty), err)
	}
	if _, err := store.UpdateAgentRuntimeSkills(ctx, paired.ID, []model.SkillEntry{
		{ID: "rsk-real-1", Key: "real-daemon-skill", Name: "Real Daemon Skill", Root: "universal", Enabled: true},
	}); err != nil {
		t.Fatalf("UpdateAgentRuntimeSkills failed: %v", err)
	}
	_, rskills, err := store.SyncAgentSkills(ctx, "ws-default", paired.ID, "user-self")
	if err != nil || len(rskills) != 1 || rskills[0].Key != "real-daemon-skill" {
		t.Fatalf("SyncAgentSkills failed: %+v err=%v", rskills, err)
	}
	skills, _, err := store.ImportAgentSkill(ctx, "ws-default", paired.ID, "real-daemon-skill", "universal")
	if err != nil || len(skills) != 1 {
		t.Fatalf("ImportAgentSkill failed: len=%d err=%v", len(skills), err)
	}
	skills, _, err = store.ToggleAgentSkill(ctx, "ws-default", paired.ID, "real-daemon-skill", "universal", false)
	if err != nil || skills[0].Enabled {
		t.Fatalf("ToggleAgentSkill failed: %+v %v", skills, err)
	}

	// 8. Contacts: accept migrated friend request via ContactsGraphStore + accept group invitation (with external peer sender!)
	cgStore, err := dao.NewPostgresContactsGraphStore(db.GORM())
	if err != nil {
		t.Fatalf("NewPostgresContactsGraphStore failed: %v", err)
	}
	if _, err := cgStore.RespondFriendRequestGraph(ctx, "user-self", "fr-seed-1", true); err != nil {
		t.Fatalf("RespondFriendRequestGraph failed: %v", err)
	}
	contactsOv, err := cgStore.GetContactsOverview(ctx, "user-self")
	if err != nil || len(contactsOv.Friends) != 3 || len(contactsOv.FriendRequests) != 1 {
		t.Fatalf("GetContactsOverview after accept failed: %+v %v", contactsOv, err)
	}
	invGrp, err := store.RespondGroupInvitation(ctx, "all", "user-self", "gi-seed-1", true)
	if err != nil || invGrp == nil || len(invGrp.Members) != 4 {
		t.Fatalf("RespondGroupInvitation failed: %+v %v", invGrp, err)
	}
	// Verify external peer sender (agent-suhang-glm) is preserved when reading group back from Postgres!
	invGrpReload, err := store.GetGroup(ctx, "ws-default", invGrp.ID, "user-self")
	if err != nil || len(invGrpReload.Members) != 4 {
		t.Fatalf("GetGroup after RespondGroupInvitation lost peer sender: %+v %v", invGrpReload, err)
	}

	// 9. Restart persistence: open a brand-new boot.Database + PostgresStore and verify all writes survived!
	persistentMsg, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     issueRes.Group.ID,
		ActorID:     "user-self",
		Text:        "重启持久化验证消息",
		OpKey:       "pg-restart-msg",
	})
	if err != nil {
		t.Fatalf("SendMessage for restart check failed: %v", err)
	}

	db2 := openTestPostgres(t)
	stores2, err := dao.Init("postgres", db2)
	if err != nil {
		t.Fatalf("second dao.Init(postgres) failed: %v", err)
	}
	msgsAfterRestart, err := stores2.IM.ListMessages(ctx, "ws-default", issueRes.Group.ID, "user-self")
	if err != nil {
		t.Fatalf("ListMessages after restart failed: %v", err)
	}
	foundPersistent := false
	for _, m := range msgsAfterRestart {
		if m.ID == persistentMsg.ID && m.Text == "重启持久化验证消息" {
			foundPersistent = true
		}
	}
	if !foundPersistent {
		t.Fatalf("message did not survive PostgresStore re-initialization: %+v", msgsAfterRestart)
	}
	agentsAfterRestart, err := stores2.IM.ListAgents(ctx, "all", "user-self")
	if err != nil || len(agentsAfterRestart) != 6 {
		t.Fatalf("paired agent did not survive restart: len=%d err=%v", len(agentsAfterRestart), err)
	}
}

func TestPostgresStoreAuthAndPATPersistence(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	ctx := context.Background()
	stores, err := dao.Init("postgres", db)
	if err != nil {
		t.Fatalf("dao.Init(postgres) failed: %v", err)
	}
	store := stores.IM

	// 1. Seeded credentials exist on fresh DB
	selfAcct, err := store.AuthenticateUser(ctx, "lin@chatbot.local", "password123")
	if err != nil || selfAcct.UserID != "user-self" || selfAcct.Username != "linshen" {
		t.Fatalf("seeded user-self login failed: %+v err=%v", selfAcct, err)
	}
	zhouAcct, err := store.AuthenticateUser(ctx, "zhouyun", "password123")
	if err != nil || zhouAcct.UserID != "user-zhou" || zhouAcct.Email != "zhou@chatbot.local" {
		t.Fatalf("seeded user-zhou login failed: %+v err=%v", zhouAcct, err)
	}

	// 2. Idempotent credential backfill when workspaces is ALREADY populated (upgrade path)
	if err := db.GORM().Exec("DELETE FROM user_credentials").Error; err != nil {
		t.Fatalf("delete user_credentials failed: %v", err)
	}
	if _, err := dao.NewPostgresStore(db); err != nil {
		t.Fatalf("re-init PostgresStore on populated workspaces failed: %v", err)
	}
	if _, err := store.AuthenticateUser(ctx, "linshen", "password123"); err != nil {
		t.Fatalf("backfilled user-self credential login failed: %v", err)
	}
	if _, err := store.AuthenticateUser(ctx, "zhou@chatbot.local", "password123"); err != nil {
		t.Fatalf("backfilled user-zhou credential login failed: %v", err)
	}

	// 3. Register new user atomically (user + credentials + personal workspace + 6 statuses + 3 isolated onboarding conversations)
	reg, err := store.RegisterUser(ctx, dao.RegisterUserInput{
		Username:    "pg.tester",
		Email:       "pg@example.com",
		Password:    "pgsecret123",
		DisplayName: "PG 测试员",
	})
	if err != nil {
		t.Fatalf("RegisterUser failed: %v", err)
	}
	if reg.Username != "pg.tester" || reg.User.Name != "PG 测试员" {
		t.Fatalf("unexpected registered account: %+v", reg)
	}
	// Duplicate username / email rejected with 409 ALREADY_EXISTS
	if _, err := store.RegisterUser(ctx, dao.RegisterUserInput{Username: "pg.tester", Email: "other@example.com", Password: "password123"}); errno.Code(err) != http.StatusConflict || errno.Reason(err) != "ALREADY_EXISTS" {
		t.Fatalf("duplicate username should return 409 ALREADY_EXISTS, got %v", err)
	}
	if _, err := store.RegisterUser(ctx, dao.RegisterUserInput{Username: "otheruser", Email: "pg@example.com", Password: "password123"}); errno.Code(err) != http.StatusConflict || errno.Reason(err) != "ALREADY_EXISTS" {
		t.Fatalf("duplicate email should return 409 ALREADY_EXISTS, got %v", err)
	}
	regWS, err := store.ListWorkspaces(ctx, reg.UserID)
	if err != nil || len(regWS) != 1 || regWS[0].ID != "ws-personal-"+reg.UserID || regWS[0].Kind != "personal" {
		t.Fatalf("registered personal workspace invalid: %+v err=%v", regWS, err)
	}
	regStatuses, err := store.ListIssueStatuses(ctx, regWS[0].ID, reg.UserID, false)
	if err != nil || len(regStatuses) != 6 {
		t.Fatalf("registered personal workspace should have 6 statuses, got %d (%v)", len(regStatuses), err)
	}
	regGroups, err := store.ListGroups(ctx, regWS[0].ID, reg.UserID)
	if err != nil || len(regGroups) != 3 {
		t.Fatalf("registered onboarding groups = %d, err=%v; want 3 (%+v)", len(regGroups), err, regGroups)
	}
	byName := make(map[string]model.ChatGroup, len(regGroups))
	for _, g := range regGroups {
		if g.WorkspaceID != regWS[0].ID || g.OwnerID != reg.UserID || g.Visibility != "private" {
			t.Fatalf("onboarding group ownership/visibility invalid: %+v", g)
		}
		if len(g.Members) != 1 || g.Members[0].ID != reg.UserID {
			t.Fatalf("onboarding group should contain only owner member: %+v", g)
		}
		if g.UnreadCount != 0 || g.ReadSeq != g.LastSeq || g.LastMessagePreview == "" {
			t.Fatalf("onboarding group read state or preview invalid: %+v", g)
		}
		byName[g.Name] = g
	}
	guideGrp, ok := byName["ChatBot 新手指南"]
	if !ok || !guideGrp.Pinned || guideGrp.IsDirect || guideGrp.LastSeq != 2 || !strings.HasPrefix(guideGrp.ID, "grp-guide-") {
		t.Fatalf("guide starter group invalid: %+v", guideGrp)
	}
	memoGrp, ok := byName["个人备忘录"]
	if !ok || memoGrp.Pinned || !memoGrp.IsDirect || memoGrp.LastSeq != 1 || !strings.HasPrefix(memoGrp.ID, "grp-memo-") {
		t.Fatalf("memo starter group invalid: %+v", memoGrp)
	}
	sampleGrp, ok := byName["多 Agent 协作示例"]
	if !ok || sampleGrp.Pinned || sampleGrp.IsDirect || sampleGrp.LastSeq != 2 || !strings.HasPrefix(sampleGrp.ID, "grp-sample-") {
		t.Fatalf("sample starter group invalid: %+v", sampleGrp)
	}

	guideMsgs, err := store.ListMessages(ctx, regWS[0].ID, guideGrp.ID, reg.UserID)
	if err != nil || len(guideMsgs) != 2 || guideMsgs[0].Seq != 1 || guideMsgs[0].Kind != "system" || guideMsgs[1].Seq != 2 || guideMsgs[1].Kind != "message" || guideMsgs[1].Sender.ID != "chatbot-guide" || guideMsgs[1].Sender.IsSelf {
		t.Fatalf("guide onboarding messages invalid: %+v err=%v", guideMsgs, err)
	}
	memoMsgs, err := store.ListMessages(ctx, regWS[0].ID, memoGrp.ID, reg.UserID)
	if err != nil || len(memoMsgs) != 1 || memoMsgs[0].Seq != 1 || memoMsgs[0].Kind != "system" {
		t.Fatalf("memo onboarding messages invalid: %+v err=%v", memoMsgs, err)
	}
	sampleMsgs, err := store.ListMessages(ctx, regWS[0].ID, sampleGrp.ID, reg.UserID)
	if err != nil || len(sampleMsgs) != 2 || sampleMsgs[0].Seq != 1 || sampleMsgs[0].Kind != "system" || sampleMsgs[1].Seq != 2 || sampleMsgs[1].Kind != "message" || sampleMsgs[1].Sender.ID != "chatbot-guide" {
		t.Fatalf("sample onboarding messages invalid: %+v err=%v", sampleMsgs, err)
	}

	// Cross-user isolation: another newly registered user and seeded users have zero cross-user leakage
	reg2, err := store.RegisterUser(ctx, dao.RegisterUserInput{
		Username:    "pg.tester2",
		Email:       "pg2@example.com",
		Password:    "pgsecret123",
		DisplayName: "PG 测试员2",
	})
	if err != nil {
		t.Fatalf("second RegisterUser failed: %v", err)
	}
	regGlobalGroups, err := store.ListGroups(ctx, "all", reg.UserID)
	if err != nil || len(regGlobalGroups) != 3 {
		t.Fatalf("reg global inbox should only contain own 3 onboarding groups, got %d (%v)", len(regGlobalGroups), err)
	}
	reg2GlobalGroups, err := store.ListGroups(ctx, "all", reg2.UserID)
	if err != nil || len(reg2GlobalGroups) != 3 {
		t.Fatalf("reg2 global inbox should only contain own 3 onboarding groups, got %d (%v)", len(reg2GlobalGroups), err)
	}
	regGroupIDs := map[string]bool{guideGrp.ID: true, memoGrp.ID: true, sampleGrp.ID: true}
	for _, g := range reg2GlobalGroups {
		if regGroupIDs[g.ID] || g.WorkspaceID == regWS[0].ID {
			t.Fatalf("cross-user leakage into reg2 global groups: %+v", g)
		}
	}
	leakedInWS, err := store.ListGroups(ctx, regWS[0].ID, reg2.UserID)
	if err != nil || len(leakedInWS) != 0 {
		t.Fatalf("reg2 should see 0 groups inside reg personal workspace, got %+v err=%v", leakedInWS, err)
	}
	selfGlobalGroups, err := store.ListGroups(ctx, "all", "user-self")
	if err != nil {
		t.Fatalf("ListGroups(user-self) failed: %v", err)
	}
	for _, g := range selfGlobalGroups {
		if regGroupIDs[g.ID] {
			t.Fatalf("reg onboarding group leaked into seeded user-self global inbox: %+v", g)
		}
	}

	// 4. Change password on seeded user-self + verify reopen does NOT overwrite changed password
	if err := store.ChangePassword(ctx, "user-self", "wrong", "newpass456"); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("ChangePassword with wrong old password should fail 401, got %v", err)
	}
	if err := store.ChangePassword(ctx, "user-self", "password123", "newpass456"); err != nil {
		t.Fatalf("ChangePassword failed: %v", err)
	}

	// 5. PAT create, resolve, ownership check, revoke
	days := int32(7)
	patRes, err := store.CreatePersonalAccessToken(ctx, reg.UserID, "Daemon PAT", &days)
	if err != nil || !strings.HasPrefix(patRes.PlainToken, "pat_") {
		t.Fatalf("CreatePersonalAccessToken failed: %+v err=%v", patRes, err)
	}
	resolved, err := store.ResolvePersonalAccessToken(ctx, dao.HashPAT(patRes.PlainToken))
	if err != nil || resolved.UserID != reg.UserID {
		t.Fatalf("ResolvePersonalAccessToken failed: %+v err=%v", resolved, err)
	}
	if err := store.RevokePersonalAccessToken(ctx, "user-self", patRes.Token.ID); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-owner revoke should fail 403, got %v", err)
	}

	// 6. Reopen brand-new DB connection + PostgresStore and verify full persistence
	db2 := openTestPostgres(t)
	stores2, err := dao.Init("postgres", db2)
	if err != nil {
		t.Fatalf("reopen dao.Init(postgres) failed: %v", err)
	}
	store2 := stores2.IM

	if _, err := store2.AuthenticateUser(ctx, "lin@chatbot.local", "password123"); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("old password should remain invalid after reopen, got %v", err)
	}
	if _, err := store2.AuthenticateUser(ctx, "lin@chatbot.local", "newpass456"); err != nil {
		t.Fatalf("changed password did not survive reopen: %v", err)
	}
	if _, err := store2.AuthenticateUser(ctx, "pg.tester", "pgsecret123"); err != nil {
		t.Fatalf("registered user login did not survive reopen: %v", err)
	}
	reloadedRegGroups, err := store2.ListGroups(ctx, regWS[0].ID, reg.UserID)
	if err != nil || len(reloadedRegGroups) != 3 {
		t.Fatalf("registered onboarding groups did not survive reopen: len=%d err=%v", len(reloadedRegGroups), err)
	}
	for _, g := range reloadedRegGroups {
		if g.UnreadCount != 0 || g.ReadSeq != g.LastSeq {
			t.Fatalf("onboarding group read cursor did not survive reopen: %+v", g)
		}
	}
	reloadedGuideMsgs, err := store2.ListMessages(ctx, regWS[0].ID, guideGrp.ID, reg.UserID)
	if err != nil || len(reloadedGuideMsgs) != 2 || reloadedGuideMsgs[1].Sender.ID != "chatbot-guide" {
		t.Fatalf("onboarding guide messages did not survive reopen: %+v err=%v", reloadedGuideMsgs, err)
	}
	patsAfter, err := store2.ListPersonalAccessTokens(ctx, reg.UserID)
	if err != nil || len(patsAfter) != 1 || patsAfter[0].LastUsedAt == "" {
		t.Fatalf("PAT did not survive reopen: %+v err=%v", patsAfter, err)
	}
	if _, err := store2.ResolvePersonalAccessToken(ctx, dao.HashPAT(patRes.PlainToken)); err != nil {
		t.Fatalf("PAT resolve failed after reopen: %v", err)
	}
	if err := store2.RevokePersonalAccessToken(ctx, reg.UserID, patRes.Token.ID); err != nil {
		t.Fatalf("PAT revoke failed: %v", err)
	}
	if _, err := store2.ResolvePersonalAccessToken(ctx, dao.HashPAT(patRes.PlainToken)); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("revoked PAT should fail with 401, got %v", err)
	}
}

func TestPostgresStoreDaemonAgentsAndRuntimeSkills(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	ctx := context.Background()
	stores, err := dao.Init("postgres", db)
	if err != nil {
		t.Fatalf("dao.Init(postgres) failed: %v", err)
	}
	store := stores.IM

	// 1. Update existing seeded agent owned by user-self by case-insensitive platform match
	updated, err := store.RegisterDaemonAgent(ctx, dao.RegisterDaemonAgentInput{
		OwnerID:   "user-self",
		Platform:  "CLAUDE",
		Name:      "Claude Local",
		RuntimeID: "pg-daemon:claude",
		WakeState: "online",
		HasSkills: true,
		RuntimeSkills: []model.SkillEntry{
			{ID: "rsk-pg-1", Key: "pg-skill", Name: "PG Skill", Root: "provider", Enabled: true},
		},
	})
	if err != nil {
		t.Fatalf("RegisterDaemonAgent (update) failed: %v", err)
	}
	if updated.ID != "agent-claude" || updated.RuntimeID != "pg-daemon:claude" || len(updated.RuntimeSkills) != 1 {
		t.Fatalf("unexpected updated daemon agent: %+v", updated)
	}

	// 2. Create brand-new personal agent mounted in user-self's personal workspace
	created, err := store.RegisterDaemonAgent(ctx, dao.RegisterDaemonAgentInput{
		OwnerID:   "user-self",
		Platform:  "opencode",
		Name:      "OpenCode Local",
		RuntimeID: "pg-daemon:opencode",
	})
	if err != nil {
		t.Fatalf("RegisterDaemonAgent (create) failed: %v", err)
	}
	if created.OwnerID != "user-self" || created.WorkspaceID != "ws-personal" || !slices.Contains(created.MountedWorkspaceIDs, "ws-personal") {
		t.Fatalf("unexpected created daemon agent: %+v", created)
	}
	if created.Model != "" {
		t.Fatalf("RegisterDaemonAgent Model = %q, want empty string", created.Model)
	}
	if created.MaxConcurrentTasks != dao.DefaultAgentMaxConcurrentTasks {
		t.Fatalf("RegisterDaemonAgent MaxConcurrentTasks = %d, want %d", created.MaxConcurrentTasks, dao.DefaultAgentMaxConcurrentTasks)
	}

	// 3. Replace runtime skills and verify persistence across restart
	replaced, err := store.UpdateAgentRuntimeSkills(ctx, created.ID, []model.SkillEntry{
		{ID: "rsk-pg-2", Key: "pstack-verify", Name: "PStack Verify", Root: "plugin", Plugin: "pstack", Enabled: true},
	})
	if err != nil || len(replaced.RuntimeSkills) != 1 || replaced.RuntimeSkills[0].Key != "pstack-verify" {
		t.Fatalf("UpdateAgentRuntimeSkills failed: %+v err=%v", replaced, err)
	}

	db2 := openTestPostgres(t)
	stores2, err := dao.Init("postgres", db2)
	if err != nil {
		t.Fatalf("reopen dao.Init(postgres) failed: %v", err)
	}
	reloaded, err := stores2.IM.GetAgent(ctx, "", created.ID)
	if err != nil || reloaded.RuntimeID != "pg-daemon:opencode" || len(reloaded.RuntimeSkills) != 1 || reloaded.RuntimeSkills[0].Key != "pstack-verify" {
		t.Fatalf("daemon agent did not survive restart: %+v err=%v", reloaded, err)
	}
}

func TestPostgresStoreCreateAgent(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	ctx := context.Background()
	stores, err := dao.Init("postgres", db)
	if err != nil {
		t.Fatalf("dao.Init(postgres) failed: %v", err)
	}
	store := stores.IM

	// 1. Create personal agent WITHOUT groupId -> mounted only in ws-personal, badge derived nicely, model preserved as "".
	solo, err := store.CreateAgent(ctx, dao.CreateAgentInput{
		OwnerID:      "user-self",
		Name:         "OpenCode 个人助手",
		Platform:     "opencode",
		RuntimeID:    "pg-mbp:opencode",
		Intro:        "负责自动化脚本与单测",
		Instructions: "优先跑真实测试再汇报。",
		Model:        "",
	})
	if err != nil {
		t.Fatalf("CreateAgent (without groupId) failed: %v", err)
	}
	if !strings.HasPrefix(solo.ID, "agent-") ||
		solo.WorkspaceID != "ws-personal" ||
		solo.OwnerID != "user-self" ||
		solo.Platform != "opencode" ||
		solo.Badge != "OpenCode" ||
		solo.WakeState != "offline" ||
		solo.WakeModeKind != "oncall" ||
		solo.RuntimeID != "pg-mbp:opencode" ||
		solo.Model != "" ||
		solo.ThinkingLevel != "medium" ||
		solo.MaxConcurrentTasks != dao.DefaultAgentMaxConcurrentTasks ||
		solo.PermissionMode != "public_to" ||
		solo.ToolDetailsVisibility != "everyone" ||
		!slices.Equal(solo.MountedWorkspaceIDs, []string{"ws-personal"}) {
		t.Fatalf("unexpected solo agent: %+v", solo)
	}

	// 2. Create personal agent WITH groupId in a team workspace (grp-arch in ws-default) ->
	//    mounted in BOTH ws-personal and ws-default AND added to grp-arch.members!
	withGroup, err := store.CreateAgent(ctx, dao.CreateAgentInput{
		OwnerID:      "user-self",
		Name:         "Claude 前端评审",
		Platform:     "claude",
		RuntimeID:    "pg-mbp:claude",
		Intro:        "专注前端架构与性能审查",
		Instructions: "优先审查状态流与渲染性能。",
		Model:        "claude-sonnet-4-6",
		GroupID:      "grp-arch",
	})
	if err != nil {
		t.Fatalf("CreateAgent (with groupId) failed: %v", err)
	}
	if withGroup.WorkspaceID != "ws-personal" ||
		withGroup.Badge != "Claude" ||
		withGroup.Instructions != "优先审查状态流与渲染性能。" ||
		withGroup.Model != "claude-sonnet-4-6" ||
		!slices.Contains(withGroup.MountedWorkspaceIDs, "ws-personal") ||
		!slices.Contains(withGroup.MountedWorkspaceIDs, "ws-default") {
		t.Fatalf("unexpected group-bound agent: %+v", withGroup)
	}
	grp, err := store.GetGroup(ctx, "ws-default", "grp-arch", "user-self")
	if err != nil {
		t.Fatalf("GetGroup(grp-arch) failed: %v", err)
	}
	foundInGroup := false
	for _, m := range grp.Members {
		if m.ID == withGroup.ID && m.Name == "Claude 前端评审" {
			foundInGroup = true
		}
	}
	if !foundInGroup {
		t.Fatalf("created agent %s not found in grp-arch members: %+v", withGroup.ID, grp.Members)
	}

	// 3. Non-member / nonexistent groupId must fail and roll back cleanly (no orphan agent).
	beforeAgents, err := store.ListAgents(ctx, "all", "user-zhou")
	if err != nil {
		t.Fatalf("ListAgents(user-zhou) failed: %v", err)
	}
	if _, err := store.CreateAgent(ctx, dao.CreateAgentInput{
		OwnerID:  "user-zhou",
		Name:     "越权 Agent",
		Platform: "claude",
		GroupID:  "grp-dm-claude",
	}); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member groupId should fail 403, got %v", err)
	}
	if _, err := store.CreateAgent(ctx, dao.CreateAgentInput{
		OwnerID:  "user-zhou",
		Name:     "不存在群聊 Agent",
		Platform: "claude",
		GroupID:  "grp-does-not-exist",
	}); errno.Code(err) != http.StatusNotFound {
		t.Fatalf("nonexistent groupId should fail 404, got %v", err)
	}
	afterAgents, err := store.ListAgents(ctx, "all", "user-zhou")
	if err != nil || len(afterAgents) != len(beforeAgents) {
		t.Fatalf("failed CreateAgent left orphan agent: before=%d after=%d err=%v", len(beforeAgents), len(afterAgents), err)
	}

	// 4. Verify persistence across fresh PostgresStore initialization.
	db2 := openTestPostgres(t)
	stores2, err := dao.Init("postgres", db2)
	if err != nil {
		t.Fatalf("reopen dao.Init(postgres) failed: %v", err)
	}
	reloadedSolo, err := stores2.IM.GetAgent(ctx, "", solo.ID)
	if err != nil || reloadedSolo.Instructions != "优先跑真实测试再汇报。" || reloadedSolo.Badge != "OpenCode" {
		t.Fatalf("solo agent did not survive restart: %+v err=%v", reloadedSolo, err)
	}
	reloadedWithGroup, err := stores2.IM.GetAgent(ctx, "", withGroup.ID)
	if err != nil || !slices.Contains(reloadedWithGroup.MountedWorkspaceIDs, "ws-default") {
		t.Fatalf("group-bound agent did not survive restart: %+v err=%v", reloadedWithGroup, err)
	}
	reloadedGrp, err := stores2.IM.GetGroup(ctx, "ws-default", "grp-arch", "user-self")
	if err != nil {
		t.Fatalf("reloaded GetGroup(grp-arch) failed: %v", err)
	}
	foundAfterRestart := false
	for _, m := range reloadedGrp.Members {
		if m.ID == withGroup.ID {
			foundAfterRestart = true
		}
	}
	if !foundAfterRestart {
		t.Fatalf("group membership for %s did not survive restart", withGroup.ID)
	}
}

func TestPostgresStoreReadReceipts(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	ctx := context.Background()
	stores, err := dao.Init("postgres", db)
	if err != nil {
		t.Fatalf("dao.Init(postgres) failed: %v", err)
	}
	store := stores.IM

	grp, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "PG 已读回执群",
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
		Text:        "PG 消息 1",
		OpKey:       "pg-rr-1",
	})
	if err != nil || msg1.Seq != 1 {
		t.Fatalf("SendMessage 1 failed: %+v %v", msg1, err)
	}
	msg2, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     grp.ID,
		ActorID:     "user-self",
		Text:        "PG 消息 2",
		OpKey:       "pg-rr-2",
	})
	if err != nil || msg2.Seq != 2 {
		t.Fatalf("SendMessage 2 failed: %+v %v", msg2, err)
	}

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

	// Offline shell with skip_sender_read=1 does not mark prior messages read.
	skipCtx := metainfo.WithPersistentValue(ctx, "skip_sender_read", "1")
	if _, err := store.CreateStreamingMessage(skipCtx, "ws-default", grp.ID, "agent-codex", "user-self", &replyTo); err != nil {
		t.Fatalf("offline CreateStreamingMessage failed: %v", err)
	}

	// MarkGroupRead twice for idempotency up to seq 3
	if _, err := store.MarkGroupRead(ctx, "ws-default", grp.ID, "user-zhou", 3); err != nil {
		t.Fatalf("MarkGroupRead(1st) failed: %v", err)
	}
	if _, err := store.MarkGroupRead(ctx, "ws-default", grp.ID, "user-zhou", 3); err != nil {
		t.Fatalf("MarkGroupRead(2nd) failed: %v", err)
	}

	msgs, err := store.ListMessages(ctx, "ws-default", grp.ID, "user-self")
	if err != nil || len(msgs) != 4 {
		t.Fatalf("ListMessages failed: len=%d err=%v", len(msgs), err)
	}
	for _, idx := range []int{0, 1} {
		if !slices.Contains(msgs[idx].ReadByIDs, "agent-claude") {
			t.Fatalf("seq %d ReadByIDs = %v, expected agent-claude", msgs[idx].Seq, msgs[idx].ReadByIDs)
		}
	}
	for _, idx := range []int{0, 1, 2} {
		if slices.Contains(msgs[idx].ReadByIDs, "agent-codex") {
			t.Fatalf("seq %d ReadByIDs = %v, must not contain offline agent-codex", msgs[idx].Seq, msgs[idx].ReadByIDs)
		}
		if got := countString(msgs[idx].ReadByIDs, "user-zhou"); got != 1 {
			t.Fatalf("seq %d user-zhou count = %d (%v), want 1", msgs[idx].Seq, got, msgs[idx].ReadByIDs)
		}
	}
	if slices.Contains(msgs[3].ReadByIDs, "user-zhou") {
		t.Fatalf("seq 4 should not be marked read by user-zhou when readSeq=3: %v", msgs[3].ReadByIDs)
	}
}

func TestPostgresStoreCreateDirectGroupIdempotent(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	ctx := context.Background()
	stores, err := dao.Init("postgres", db)
	if err != nil {
		t.Fatalf("dao.Init(postgres) failed: %v", err)
	}
	store := stores.IM

	// Seeded non-issue direct chat with agent-claude must be reused.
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

	// Seeded grp-issue-direct has [user-self, agent-codex] with IssueID="issue-3"; must NOT be matched.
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

	// Reversed human pair reuses the same DM with viewer-specific IsSelf.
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

	// Concurrent CreateGroup calls with the same peer serialize on advisory lock and return one ID.
	const workers = 6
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

func TestPostgresStoreRemoveWorkspaceMember(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	ctx := context.Background()
	store, err := dao.NewPostgresStore(db)
	if err != nil {
		t.Fatalf("dao.NewPostgresStore 失败: %v", err)
	}

	// Error cases
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-missing", "user-self", "user-zhou"); errno.Code(err) != http.StatusNotFound {
		t.Fatalf("missing workspace err = %v, want 404", err)
	}
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-personal", "user-self", "user-self"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("personal workspace err = %v, want 400", err)
	}
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-suhang", "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-member actor err = %v, want 403", err)
	}
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-self", "user-suhang"); errno.Code(err) != http.StatusNotFound {
		t.Fatalf("non-member target err = %v, want 404", err)
	}
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-self", "user-self"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("owner self-remove err = %v, want 400", err)
	}
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-zhou", "user-self"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("member removing owner err = %v, want 400", err)
	}

	// Invite user-suhang into ws-default & ws-lab, mount suhang's agent in both.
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
		Name:     "PG Suhang Bot",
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

	// Regular member cannot remove another regular member -> 403
	if _, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-zhou", "user-suhang"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("member removing member err = %v, want 403", err)
	}

	// Admin removes member in ws-lab via RemoveWorkspaceMemberWithDB directly.
	unmountedLab, err := dao.RemoveWorkspaceMemberWithDB(ctx, db.GORM(), "ws-lab", "user-zhou", "user-suhang")
	if err != nil {
		t.Fatalf("RemoveWorkspaceMemberWithDB(ws-lab) failed: %v", err)
	}
	if !slices.Equal(unmountedLab, []string{suhangAgent.ID}) {
		t.Fatalf("unmountedLab = %v, want [%s]", unmountedLab, suhangAgent.ID)
	}
	if ok, err := store.IsWorkspaceMember(ctx, "ws-lab", "user-suhang"); err != nil || ok {
		t.Fatalf("user-suhang should be removed from ws-lab: ok=%v err=%v", ok, err)
	}

	// Owner removes user-zhou from ws-default -> atomically unmounts agent-kimi.
	unmountedDef, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-self", "user-zhou")
	if err != nil {
		t.Fatalf("RemoveWorkspaceMember(ws-default, user-zhou) failed: %v", err)
	}
	if !slices.Equal(unmountedDef, []string{"agent-kimi"}) {
		t.Fatalf("unmountedDef = %v, want [agent-kimi]", unmountedDef)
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

	// Self-leave by user-suhang from ws-default.
	unmountedSelf, err := store.RemoveWorkspaceMember(ctx, "ws-default", "user-suhang", "user-suhang")
	if err != nil {
		t.Fatalf("self-leave failed: %v", err)
	}
	if !slices.Equal(unmountedSelf, []string{suhangAgent.ID}) {
		t.Fatalf("unmountedSelf = %v, want [%s]", unmountedSelf, suhangAgent.ID)
	}
}

func TestPostgresStoreDirectChatPerUserReadCursorsAndDisplayName(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	ctx := context.Background()
	stores, err := dao.Init("postgres", db)
	if err != nil {
		t.Fatalf("dao.Init(postgres) failed: %v", err)
	}
	store := stores.IM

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
		OpKey:       "pg-dm-h2h-1",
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
		OpKey:       "pg-dm-h2h-2",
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
	// while private/direct groups without user-zhou stay hidden.
	zhouAll, err := store.ListGroups(ctx, "all", "user-zhou")
	if err != nil {
		t.Fatalf("ListGroups(all, user-zhou) failed: %v", err)
	}
	foundDM := false
	for _, g := range zhouAll {
		if g.ID == dm.ID {
			foundDM = true
		}
		if g.ID == "grp-multi-demo" || g.ID == "grp-issue-direct" || g.ID == "grp-dm-claude" {
			t.Fatalf("user-zhou should not see private/direct group %s", g.ID)
		}
	}
	if !foundDM {
		t.Fatalf("cross-workspace DM %s missing from user-zhou ListGroups(all)", dm.ID)
	}

	// 5. Legacy MarkGroupRead with a lower seq must not regress user-zhou's legacy read progress (seq 4).
	afterLower, err := store.MarkGroupRead(ctx, "ws-default", "grp-arch", "user-zhou", 2)
	if err != nil {
		t.Fatalf("MarkGroupRead(2) on grp-arch failed: %v", err)
	}
	if afterLower.ReadSeq != 4 || afterLower.UnreadCount != 1 {
		t.Fatalf("Postgres legacy MarkGroupRead(2) regressed: got (readSeq=%d unread=%d), want (4, 1)", afterLower.ReadSeq, afterLower.UnreadCount)
	}
}

func TestPostgresColdBootGatewayBeforeIMSeedRace(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)
	t.Cleanup(func() {
		resetAndApplySchema(t, db)
		_, _ = dao.NewPostgresStore(db)
	})

	// Simulate Gateway booting BEFORE IM on a fresh empty database.
	cg, err := dao.NewPostgresContactsGraphStore(db.GORM())
	if err != nil {
		t.Fatalf("Gateway NewPostgresContactsGraphStore before IM seed failed: %v", err)
	}
	// Now IM boots and runs seedIfEmpty: must NOT fail with agents_pkey conflict AND must migrate seeded user_contacts.
	if _, err := dao.NewPostgresStore(db); err != nil {
		t.Fatalf("IM NewPostgresStore after Gateway boot failed: %v", err)
	}
	ov, err := cg.GetContactsOverview(context.Background(), "user-self")
	if err != nil {
		t.Fatalf("GetContactsOverview after cold-boot race failed: %v", err)
	}
	if len(ov.Friends) != 2 || len(ov.FriendRequests) != 2 {
		t.Fatalf("legacy contacts migration missed on cold boot: friends=%d reqs=%d", len(ov.Friends), len(ov.FriendRequests))
	}
}

func TestPostgresPerUserGroupPrefsRecallPreviewAndDissolveCascade(t *testing.T) {
	db := openTestPostgres(t)
	resetAndApplySchema(t, db)

	store, err := dao.NewPostgresStore(db)
	if err != nil {
		t.Fatalf("NewPostgresStore failed: %v", err)
	}
	ctx := context.Background()

	grp, err := store.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Name:        "PG 偏好与撤回验证群",
		MemberIDs:   []string{"user-zhou"},
	})
	if err != nil {
		t.Fatalf("CreateGroup failed: %v", err)
	}

	// 1. Per-user Pinned/Muted isolation.
	pinnedTrue := true
	mutedTrue := true
	updatedA, err := store.UpdateGroup(ctx, "all", grp.ID, "user-self", dao.UpdateGroupPatch{
		Pinned: &pinnedTrue,
		Muted:  &mutedTrue,
	})
	if err != nil || !updatedA.Pinned || !updatedA.Muted {
		t.Fatalf("UpdateGroup(user-self pin+mute) = (%+v, %v), want pinned=true muted=true", updatedA, err)
	}

	// Shared groups row must remain pinned=false, muted=false.
	var rawPinned, rawMuted bool
	if err := db.GORM().Raw("SELECT pinned, muted FROM groups WHERE id = ?", grp.ID).Row().Scan(&rawPinned, &rawMuted); err != nil {
		t.Fatalf("query groups row failed: %v", err)
	}
	if rawPinned || rawMuted {
		t.Fatalf("groups table global columns mutated: pinned=%v muted=%v, want false/false", rawPinned, rawMuted)
	}

	viewB, err := store.GetGroup(ctx, "all", grp.ID, "user-zhou")
	if err != nil || viewB.Pinned || viewB.Muted {
		t.Fatalf("user-zhou GetGroup leaked prefs: pinned=%v muted=%v err=%v", viewB.Pinned, viewB.Muted, err)
	}
	listA, err := store.ListGroups(ctx, "ws-default", "user-self")
	if err != nil {
		t.Fatalf("ListGroups(user-self) failed: %v", err)
	}
	listB, err := store.ListGroups(ctx, "ws-default", "user-zhou")
	if err != nil {
		t.Fatalf("ListGroups(user-zhou) failed: %v", err)
	}
	for _, g := range listA {
		if g.ID == grp.ID && (!g.Pinned || !g.Muted) {
			t.Fatalf("ListGroups(user-self) prefs = (%v,%v), want (true,true)", g.Pinned, g.Muted)
		}
	}
	for _, g := range listB {
		if g.ID == grp.ID && (g.Pinned || g.Muted) {
			t.Fatalf("ListGroups(user-zhou) prefs = (%v,%v), want (false,false)", g.Pinned, g.Muted)
		}
	}

	// Partial pref update (only Muted=false) must preserve Pinned=true for User A.
	mutedFalse := false
	updatedA2, err := store.UpdateGroup(ctx, "all", grp.ID, "user-self", dao.UpdateGroupPatch{Muted: &mutedFalse})
	if err != nil || !updatedA2.Pinned || updatedA2.Muted {
		t.Fatalf("partial pref update = (pinned=%v muted=%v err=%v), want (true,false,nil)", updatedA2.Pinned, updatedA2.Muted, err)
	}

	// 2. RecallMessage updates LastMessagePreview when recalling latest message.
	msg, err := store.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     grp.ID,
		ActorID:     "user-self",
		Text:        "PG 机密消息",
		OpKey:       "pg-recall-latest",
	})
	if err != nil {
		t.Fatalf("SendMessage failed: %v", err)
	}
	if _, err := store.RecallMessage(ctx, "all", grp.ID, "user-self", msg.Seq); err != nil {
		t.Fatalf("RecallMessage failed: %v", err)
	}
	afterRecall, err := store.GetGroup(ctx, "all", grp.ID, "user-zhou")
	if err != nil {
		t.Fatalf("GetGroup after RecallMessage failed: %v", err)
	}
	wantPreview := msg.Sender.Name + " 撤回了一条消息"
	if afterRecall.LastMessagePreview != wantPreview {
		t.Fatalf("LastMessagePreview = %q, want %q", afterRecall.LastMessagePreview, wantPreview)
	}

	// 3. DissolveGroup cascades group_member_prefs and issue_workdirs.
	wdStore, err := dao.NewPostgresIssueWorkdirStore(db.GORM())
	if err != nil {
		t.Fatalf("NewPostgresIssueWorkdirStore failed: %v", err)
	}
	if err := wdStore.SetIssueWorkdir(ctx, "iss-dissolve", grp.ID, "ws-default", "/tmp/dissolve-wd", "user-self"); err != nil {
		t.Fatalf("SetIssueWorkdir failed: %v", err)
	}
	if err := store.DissolveGroup(ctx, "all", grp.ID, "user-self"); err != nil {
		t.Fatalf("DissolveGroup failed: %v", err)
	}
	var prefCount int64
	if err := db.GORM().Table("group_member_prefs").Where("group_id = ?", grp.ID).Count(&prefCount).Error; err != nil || prefCount != 0 {
		t.Fatalf("group_member_prefs not cleaned up on DissolveGroup: count=%d err=%v", prefCount, err)
	}
	if wd, err := wdStore.GetWorkdirByGroupID(ctx, grp.ID); err != nil || wd != "" {
		t.Fatalf("issue_workdirs not cleaned up on DissolveGroup: wd=%q err=%v", wd, err)
	}
}
