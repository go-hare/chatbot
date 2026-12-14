package logic_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	"chatbot/backend/services/im/model"
)

func TestDeriveStatusKey(t *testing.T) {
	existing := []model.IssueStatusEntry{
		{Key: "todo", Category: "unstarted"},
		{Key: "in_progress", Category: "started"},
		{Key: "in_review", Category: "started"},
		{Key: "done", Category: "done"},
		{Key: "cancelled", Category: "closed"},
	}

	// Non-Latin Chinese name falls back to <category>_N
	key, err := logic.DeriveStatusKey("", "待验收", "started", existing)
	if err != nil || key != "started_2" {
		t.Fatalf("待验收 key = %q err = %v, want started_2", key, err)
	}
	existing = append(existing, model.IssueStatusEntry{Key: key, Category: "started"})
	key2, err := logic.DeriveStatusKey("", "灰度发布中", "started", existing)
	if err != nil || key2 != "started_3" {
		t.Fatalf("second Chinese key = %q err = %v, want started_3", key2, err)
	}

	// ASCII slugify and collision suffix
	asciiKey, err := logic.DeriveStatusKey("", "QA Review!", "started", existing)
	if err != nil || asciiKey != "qa_review" {
		t.Fatalf("ASCII key = %q err = %v, want qa_review", asciiKey, err)
	}
	existing = append(existing, model.IssueStatusEntry{Key: asciiKey, Category: "started"})
	asciiDup, err := logic.DeriveStatusKey("", "QA Review", "started", existing)
	if err != nil || asciiDup != "qa_review_2" {
		t.Fatalf("duplicate ASCII key = %q err = %v, want qa_review_2", asciiDup, err)
	}

	// Explicit key conflict rejected
	if _, err := logic.DeriveStatusKey("todo", "Duplicate", "unstarted", existing); errno.Code(err) != http.StatusConflict {
		t.Fatalf("expected 409 for duplicate explicit key, got %v", err)
	}
}

func TestIssueStatusDeletionMigratesIssuesAndProtectsSystem(t *testing.T) {
	ctx := context.Background()
	svc := logic.New(dao.NewMemoryStore())

	// Create custom Chinese status
	created, err := svc.CreateIssueStatus(ctx, dao.CreateIssueStatusInput{
		WorkspaceID: "ws-default",
		Name:        "待验收",
		Description: "等待产品经理最终验收",
		Category:    "started",
		Color:       "#f59e0b",
		Icon:        "three_quarters",
	})
	if err != nil {
		t.Fatalf("CreateIssueStatus failed: %v", err)
	}
	if created.Key != "started_2" || created.IsSystem {
		t.Fatalf("unexpected custom status: %+v", created)
	}

	// System status cannot be deleted
	if err := svc.DeleteIssueStatus(ctx, "ws-default", "ws-default-st-todo", "user-self", "in_progress"); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("expected 400 deleting system status, got %v", err)
	}

	// Create an issue using the custom status
	res, err := svc.CreateIssue(ctx, dao.CreateIssueInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Title:       "验收自定义状态流转",
		Status:      created.Key,
		Priority:    "high",
		AssigneeIDs: []string{"agent-codex"},
	})
	if err != nil {
		t.Fatalf("CreateIssue failed: %v", err)
	}
	if res.Issue.Status != "started_2" {
		t.Fatalf("issue status = %q, want started_2", res.Issue.Status)
	}

	// Delete custom status and migrate issues to in_review
	if err := svc.DeleteIssueStatus(ctx, "ws-default", created.ID, "user-self", "in_review"); err != nil {
		t.Fatalf("DeleteIssueStatus failed: %v", err)
	}
	issues, err := svc.ListIssues(ctx, "ws-default", "user-self")
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, issue := range issues {
		if issue.ID == res.Issue.ID {
			found = true
			if issue.Status != "in_review" {
				t.Fatalf("migrated issue status = %q, want in_review", issue.Status)
			}
		}
	}
	if !found {
		t.Fatal("created issue missing after status migration")
	}
}

func TestAtomicCreateIssueAndStatusSystemMessage(t *testing.T) {
	ctx := context.Background()
	svc := logic.New(dao.NewMemoryStore())

	// Single human assignee -> direct chat mode
	directHuman, err := svc.CreateIssue(ctx, dao.CreateIssueInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Title:       "1对1前端评审",
		Description: "与周云对齐状态管理接口",
		Priority:    "high",
		AssigneeIDs: []string{"user-zhou"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if directHuman.Issue.ChatMode != "direct" || !directHuman.Group.IsDirect {
		t.Fatalf("single human assignee should be direct: issue=%+v group=%+v", directHuman.Issue, directHuman.Group)
	}
	if directHuman.Group.IssueID != directHuman.Issue.ID || directHuman.Group.IssueIdentifier != directHuman.Issue.Identifier {
		t.Fatalf("bound group missing issue link: %+v", directHuman.Group)
	}
	if directHuman.OpeningMessage.Seq != 1 || !strings.Contains(directHuman.OpeningMessage.Text, directHuman.Issue.Identifier) {
		t.Fatalf("opening message invalid: %+v", directHuman.OpeningMessage)
	}

	// Multiple assignees (human + agent) -> group chat mode
	multi, err := svc.CreateIssue(ctx, dao.CreateIssueInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Title:       "多成员联合排查",
		AssigneeIDs: []string{"user-zhou", "agent-claude"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if multi.Issue.ChatMode != "group" || multi.Group.IsDirect {
		t.Fatalf("multiple assignees should be group: issue=%+v group=%+v", multi.Issue, multi.Group)
	}

	// Updating status appends a system message in bound chat
	newStatus := "in_review"
	upd, err := svc.UpdateIssue(ctx, "ws-default", multi.Issue.ID, "user-self", dao.UpdateIssuePatch{Status: &newStatus})
	if err != nil {
		t.Fatal(err)
	}
	if upd.SystemMessage == nil || upd.SystemMessage.Kind != "system" || !strings.Contains(upd.SystemMessage.Text, "评审中") {
		t.Fatalf("expected status change system message, got %+v", upd.SystemMessage)
	}
	msgs, err := svc.ListMessages(ctx, "ws-default", multi.Group.ID, "user-self")
	if err != nil || len(msgs) != 2 || msgs[1].Seq != 2 {
		t.Fatalf("expected 2 messages with seq 1,2; got %d (%v)", len(msgs), err)
	}
}

func TestAgentOrgVisibilityAndNonOwnerRedaction(t *testing.T) {
	ctx := context.Background()
	svc := logic.New(dao.NewMemoryStore())

	// user-self sees ALL 5 agents in ws-default, including user-zhou's agent-kimi
	agentsForSelf, err := svc.ListAgents(ctx, "ws-default", "user-self")
	if err != nil {
		t.Fatal(err)
	}
	if len(agentsForSelf) != 5 {
		t.Fatalf("expected 5 agents in ws-default, got %d", len(agentsForSelf))
	}
	var kimiForSelf, claudeForSelf *model.AgentSender
	for i := range agentsForSelf {
		switch agentsForSelf[i].ID {
		case "agent-kimi":
			kimiForSelf = &agentsForSelf[i]
		case "agent-claude":
			claudeForSelf = &agentsForSelf[i]
		}
	}
	if kimiForSelf == nil || claudeForSelf == nil {
		t.Fatal("missing expected seeded agents")
	}
	if !kimiForSelf.MCPConfigRedacted || kimiForSelf.MCPConfigJSON != "" {
		t.Fatalf("non-owner should see redacted MCP config on agent-kimi: %+v", kimiForSelf)
	}
	if claudeForSelf.MCPConfigRedacted || claudeForSelf.MCPConfigJSON == "" {
		t.Fatalf("owner should see full MCP config on agent-claude: %+v", claudeForSelf)
	}
	// Disabled skill on agent-kimi should be hidden from non-owner
	for _, sk := range kimiForSelf.Skills {
		if !sk.Enabled {
			t.Fatalf("non-owner saw disabled skill: %+v", sk)
		}
	}

	// Non-owner cannot read env or update config of agent-kimi
	if _, err := svc.GetAgentEnv(ctx, "ws-default", "agent-kimi", "user-self"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("expected 403 for non-owner GetAgentEnv, got %v", err)
	}
	instr := "hijack"
	if _, err := svc.UpdateAgentConfig(ctx, "ws-default", "agent-kimi", "user-self", dao.UpdateAgentConfigPatch{Instructions: &instr}); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("expected 403 for non-owner UpdateAgentConfig, got %v", err)
	}

	// Owner user-zhou sees unredacted MCP config, full skills, and env
	agentsForZhou, err := svc.ListAgents(ctx, "ws-default", "user-zhou")
	if err != nil {
		t.Fatal(err)
	}
	for _, ag := range agentsForZhou {
		if ag.ID == "agent-kimi" {
			if ag.MCPConfigRedacted || ag.MCPConfigJSON == "" {
				t.Fatalf("owner user-zhou should see unredacted MCP config: %+v", ag)
			}
			if len(ag.Skills) != 3 {
				t.Fatalf("owner user-zhou should see all 3 skills including disabled, got %d", len(ag.Skills))
			}
		}
	}
	env, err := svc.GetAgentEnv(ctx, "ws-default", "agent-kimi", "user-zhou")
	if err != nil || env["KIMI_API_KEY"] == "" {
		t.Fatalf("owner user-zhou GetAgentEnv failed: %v %+v", err, env)
	}
}

func TestIdempotentSendMessageAndMonotonicSeq(t *testing.T) {
	ctx := context.Background()
	svc := logic.New(dao.NewMemoryStore())

	first, err := svc.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     "grp-arch",
		ActorID:     "user-self",
		Text:        "测试幂等消息",
		OpKey:       "op-idem-001",
	})
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     "grp-arch",
		ActorID:     "user-self",
		Text:        "测试幂等消息",
		OpKey:       "op-idem-001",
	})
	if err != nil {
		t.Fatal(err)
	}
	if first.ID != second.ID || first.Seq != second.Seq {
		t.Fatalf("idempotent send produced different message: first=%+v second=%+v", first, second)
	}

	third, err := svc.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: "ws-default",
		GroupID:     "grp-arch",
		ActorID:     "user-self",
		Text:        "下一条消息",
		OpKey:       "op-idem-002",
	})
	if err != nil {
		t.Fatal(err)
	}
	if third.Seq != first.Seq+1 {
		t.Fatalf("monotonic seq broken: first=%d third=%d", first.Seq, third.Seq)
	}
}

func TestPersonalWorkspaceAndAgentMountingPreservesAgent(t *testing.T) {
	ctx := context.Background()
	svc := logic.New(dao.NewMemoryStore())

	// user-self sees 3 workspaces: ws-personal (personal), ws-default (team), ws-lab (team)
	workspaces, err := svc.ListWorkspaces(ctx, "user-self")
	if err != nil {
		t.Fatal(err)
	}
	if len(workspaces) != 3 {
		t.Fatalf("expected 3 workspaces for user-self, got %d", len(workspaces))
	}
	wsKinds := make(map[string]string, len(workspaces))
	for _, w := range workspaces {
		wsKinds[w.ID] = w.Kind
	}
	if wsKinds["ws-personal"] != "personal" || wsKinds["ws-default"] != "team" || wsKinds["ws-lab"] != "team" {
		t.Fatalf("unexpected workspace kinds: %+v", wsKinds)
	}

	// agent-claude is already mounted across ws-personal, ws-default, ws-lab simultaneously
	labAgents, err := svc.ListAgents(ctx, "ws-lab", "user-self")
	if err != nil {
		t.Fatal(err)
	}
	if len(labAgents) != 1 || labAgents[0].ID != "agent-claude" {
		t.Fatalf("expected only agent-claude mounted in ws-lab initially, got %+v", labAgents)
	}

	// Mount user-self's agent-codex into ws-lab (now mounted in 3 workspaces: ws-personal, ws-default, ws-lab)
	mounted, err := svc.MountAgentToWorkspace(ctx, "ws-lab", "agent-codex", "user-self")
	if err != nil {
		t.Fatalf("MountAgentToWorkspace failed: %v", err)
	}
	if len(mounted.MountedWorkspaceIDs) != 3 {
		t.Fatalf("expected agent-codex mounted in 3 workspaces, got %+v", mounted.MountedWorkspaceIDs)
	}
	// Idempotent re-mount does not duplicate workspace ID
	mountedAgain, err := svc.MountAgentToWorkspace(ctx, "ws-lab", "agent-codex", "user-self")
	if err != nil || len(mountedAgain.MountedWorkspaceIDs) != 3 {
		t.Fatalf("idempotent mount failed: err=%v mounted=%+v", err, mountedAgain.MountedWorkspaceIDs)
	}

	// agent-codex now visible in both ws-default and ws-lab, and deduplicated in ListAgents("")
	labAgents, err = svc.ListAgents(ctx, "ws-lab", "user-self")
	if err != nil || len(labAgents) != 2 {
		t.Fatalf("expected 2 agents in ws-lab after mount, got %d (%v)", len(labAgents), err)
	}
	allAgents, err := svc.ListAgents(ctx, "", "user-self")
	if err != nil || len(allAgents) != 5 {
		t.Fatalf("expected 5 deduplicated agents in global ListAgents(\"\"), got %d (%v)", len(allAgents), err)
	}
	// Non-owner redaction preserved in global ListAgents("all")
	allAgentsExplicit, err := svc.ListAgents(ctx, "all", "user-self")
	if err != nil || len(allAgentsExplicit) != 5 {
		t.Fatalf("expected 5 deduplicated agents in global ListAgents(\"all\"), got %d (%v)", len(allAgentsExplicit), err)
	}
	for _, ag := range allAgentsExplicit {
		if ag.ID == "agent-kimi" && (!ag.MCPConfigRedacted || ag.MCPConfigJSON != "") {
			t.Fatalf("expected non-owner redaction on agent-kimi in global list: %+v", ag)
		}
	}

	// Unmount agent-codex from ws-lab preserves the agent in ws-personal, ws-default, and global list
	unmounted, err := svc.UnmountAgentFromWorkspace(ctx, "ws-lab", "agent-codex", "user-self")
	if err != nil {
		t.Fatalf("UnmountAgentFromWorkspace failed: %v", err)
	}
	if len(unmounted.MountedWorkspaceIDs) != 2 {
		t.Fatalf("expected 2 remaining mounted workspaces after unmount, got %+v", unmounted.MountedWorkspaceIDs)
	}
	labAgents, err = svc.ListAgents(ctx, "ws-lab", "user-self")
	if err != nil || len(labAgents) != 1 || labAgents[0].ID != "agent-claude" {
		t.Fatalf("expected only agent-claude in ws-lab after unmount, got %+v (%v)", labAgents, err)
	}
	defaultAgents, err := svc.ListAgents(ctx, "ws-default", "user-self")
	if err != nil || len(defaultAgents) != 5 {
		t.Fatalf("unmounting from ws-lab must not remove agent-codex from ws-default: got %d (%v)", len(defaultAgents), err)
	}
	allAgentsAfter, err := svc.ListAgents(ctx, "", "user-self")
	if err != nil || len(allAgentsAfter) != 5 {
		t.Fatalf("unmounting from ws-lab must not delete agent-codex globally: got %d (%v)", len(allAgentsAfter), err)
	}

	// Non-owner unmount returns 403 FORBIDDEN
	if _, err := svc.UnmountAgentFromWorkspace(ctx, "ws-default", "agent-kimi", "user-self"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("expected 403 for non-owner unmount, got %v", err)
	}
	// Owner mounting into a workspace they do NOT belong to returns 403 FORBIDDEN
	if _, err := svc.MountAgentToWorkspace(ctx, "ws-personal", "agent-kimi", "user-zhou"); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("expected 403 mounting into non-member workspace ws-personal, got %v", err)
	}
}

func TestGlobalInboxGroupsAndPersonalContacts(t *testing.T) {
	ctx := context.Background()
	svc := logic.New(dao.NewMemoryStore())

	// Global inbox ListGroups("") aggregates ws-personal + ws-default + ws-lab sorted by updated_at desc
	groups, err := svc.ListGroups(ctx, "", "user-self")
	if err != nil {
		t.Fatal(err)
	}
	if len(groups) != 7 {
		t.Fatalf("expected 7 global groups across personal+team workspaces for user-self, got %d", len(groups))
	}
	if groups[0].ID != "grp-arch" || groups[1].ID != "grp-dm-claude" {
		t.Fatalf("unexpected top global groups order: [0]=%s [1]=%s", groups[0].ID, groups[1].ID)
	}
	seenWS := make(map[string]bool)
	for i, g := range groups {
		seenWS[g.WorkspaceID] = true
		if i > 0 && g.UpdatedAt > groups[i-1].UpdatedAt {
			t.Fatalf("global groups not sorted by updated_at desc at %d: %s > %s", i, g.UpdatedAt, groups[i-1].UpdatedAt)
		}
	}
	if !seenWS["ws-personal"] || !seenWS["ws-default"] || !seenWS["ws-lab"] {
		t.Fatalf("global inbox missing one of the workspaces: %+v", seenWS)
	}

	// user-zhou does NOT belong to ws-personal, and must NOT see private/direct groups in ws-default
	// where user-zhou is not a member (grp-multi-demo, grp-issue-direct), leaving 3 groups:
	// grp-arch, grp-growth, grp-lab-sandbox.
	zhouGroups, err := svc.ListGroups(ctx, "all", "user-zhou")
	if err != nil {
		t.Fatal(err)
	}
	if len(zhouGroups) != 3 {
		t.Fatalf("expected 3 visible groups for user-zhou, got %d", len(zhouGroups))
	}
	for _, g := range zhouGroups {
		if g.WorkspaceID == "ws-personal" {
			t.Fatalf("user-zhou should not see user-self's ws-personal group: %+v", g)
		}
		if g.ID == "grp-multi-demo" || g.ID == "grp-issue-direct" {
			t.Fatalf("user-zhou should not see private/direct group without membership: %+v", g)
		}
	}

	// Contacts are globally personal and unchanged across workspace switches
	cPersonal, err := svc.ListContacts(ctx, "ws-personal", "user-self")
	if err != nil {
		t.Fatal(err)
	}
	cLab, err := svc.ListContacts(ctx, "ws-lab", "user-self")
	if err != nil {
		t.Fatal(err)
	}
	cAll, err := svc.ListContacts(ctx, "all", "user-self")
	if err != nil {
		t.Fatal(err)
	}
	if len(cPersonal.Friends) != 2 || len(cPersonal.FriendRequests) != 2 || len(cPersonal.GroupInvitations) != 1 {
		t.Fatalf("unexpected contacts in ws-personal: %+v", cPersonal)
	}
	if len(cLab.FriendRequests) != len(cPersonal.FriendRequests) || len(cAll.GroupInvitations) != len(cPersonal.GroupInvitations) {
		t.Fatalf("contacts should not be wiped on workspace switch: personal=%d lab=%d all=%d",
			len(cPersonal.FriendRequests), len(cLab.FriendRequests), len(cAll.GroupInvitations))
	}
}

func TestAuthRegisterLoginAndPassword(t *testing.T) {
	ctx := context.Background()
	svc := logic.New(dao.NewMemoryStore())

	// Seeded users can authenticate by email or username
	acctEmail, err := svc.AuthenticateUser(ctx, "LIN@CHATBOT.LOCAL", "password123")
	if err != nil || acctEmail.UserID != "user-self" || acctEmail.Username != "linshen" {
		t.Fatalf("seeded email login failed: acct=%+v err=%v", acctEmail, err)
	}
	acctUser, err := svc.AuthenticateUser(ctx, " zhouyun ", "password123")
	if err != nil || acctUser.UserID != "user-zhou" || acctUser.Email != "zhou@chatbot.local" {
		t.Fatalf("seeded username login failed: acct=%+v err=%v", acctUser, err)
	}
	// Wrong password & unknown user -> 401
	if _, err := svc.AuthenticateUser(ctx, "lin@chatbot.local", "wrongpass"); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("wrong password should return 401, got %v", err)
	}
	if _, err := svc.AuthenticateUser(ctx, "nobody@chatbot.local", "password123"); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("missing user should return 401, got %v", err)
	}

	// Input validation
	if _, err := svc.RegisterUser(ctx, dao.RegisterUserInput{Username: "ab", Email: "a@b.com", Password: "password123"}); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("short username should return 400, got %v", err)
	}
	if _, err := svc.RegisterUser(ctx, dao.RegisterUserInput{Username: "bad user!", Email: "a@b.com", Password: "password123"}); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("invalid username chars should return 400, got %v", err)
	}
	if _, err := svc.RegisterUser(ctx, dao.RegisterUserInput{Username: "alice", Email: "not-an-email", Password: "password123"}); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("invalid email should return 400, got %v", err)
	}
	if _, err := svc.RegisterUser(ctx, dao.RegisterUserInput{Username: "alice", Email: "alice@example.com", Password: "123"}); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("short password should return 400, got %v", err)
	}

	// Valid registration (displayName omitted -> falls back to username; >72 char password supported up to 128)
	longPassword := strings.Repeat("p", 90)
	reg, err := svc.RegisterUser(ctx, dao.RegisterUserInput{
		Username: "Alice.Dev",
		Email:    "Alice@Example.COM",
		Password: longPassword,
	})
	if err != nil {
		t.Fatalf("RegisterUser failed: %v", err)
	}
	if reg.Username != "alice.dev" || reg.Email != "alice@example.com" || reg.User.Name != "alice.dev" || !reg.User.IsSelf {
		t.Fatalf("unexpected registered account: %+v", reg)
	}

	// Personal workspace, 6 default statuses, and 3 isolated onboarding conversations created atomically
	workspaces, err := svc.ListWorkspaces(ctx, reg.UserID)
	if err != nil || len(workspaces) != 1 || workspaces[0].ID != "ws-personal-"+reg.UserID || workspaces[0].Kind != "personal" || workspaces[0].IssuePrefix != "MY" {
		t.Fatalf("registered user personal workspace invalid: %+v err=%v", workspaces, err)
	}
	statuses, err := svc.ListIssueStatuses(ctx, workspaces[0].ID, reg.UserID, false)
	if err != nil || len(statuses) != 6 {
		t.Fatalf("registered personal workspace should have 6 default statuses, got %d (%v)", len(statuses), err)
	}
	wantKeys := []string{"backlog", "todo", "in_progress", "in_review", "done", "cancelled"}
	for i, k := range wantKeys {
		if statuses[i].Key != k {
			t.Fatalf("status[%d].Key = %q, want %q", i, statuses[i].Key, k)
		}
	}
	groups, err := svc.ListGroups(ctx, workspaces[0].ID, reg.UserID)
	if err != nil || len(groups) != 3 {
		t.Fatalf("registered user onboarding groups = %d, err=%v; want 3 (%+v)", len(groups), err, groups)
	}
	byName := make(map[string]model.ChatGroup, len(groups))
	for _, g := range groups {
		if g.WorkspaceID != workspaces[0].ID || g.OwnerID != reg.UserID || g.Visibility != "private" {
			t.Fatalf("onboarding group ownership/visibility invalid: %+v", g)
		}
		if len(g.Members) != 1 || g.Members[0].ID != reg.UserID {
			t.Fatalf("onboarding group should contain only owner: %+v", g)
		}
		if g.UnreadCount != 0 || g.ReadSeq != g.LastSeq || g.LastMessagePreview == "" {
			t.Fatalf("onboarding group read state or preview invalid: %+v", g)
		}
		byName[g.Name] = g
	}
	guideGrp, ok := byName["ChatBot 新手指南"]
	if !ok || !guideGrp.Pinned || guideGrp.IsDirect || guideGrp.Category != "新手引导" || guideGrp.LastSeq != 2 || !strings.HasPrefix(guideGrp.ID, "grp-guide-") {
		t.Fatalf("guide starter group invalid: %+v", guideGrp)
	}
	memoGrp, ok := byName["个人备忘录"]
	if !ok || memoGrp.Pinned || !memoGrp.IsDirect || memoGrp.Category != "个人工作台" || memoGrp.LastSeq != 1 || !strings.HasPrefix(memoGrp.ID, "grp-memo-") {
		t.Fatalf("memo starter group invalid: %+v", memoGrp)
	}
	sampleGrp, ok := byName["多 Agent 协作示例"]
	if !ok || sampleGrp.Pinned || sampleGrp.IsDirect || sampleGrp.Category != "使用示例" || sampleGrp.LastSeq != 2 || !strings.HasPrefix(sampleGrp.ID, "grp-sample-") {
		t.Fatalf("sample starter group invalid: %+v", sampleGrp)
	}

	guideMsgs, err := svc.ListMessages(ctx, workspaces[0].ID, guideGrp.ID, reg.UserID)
	if err != nil || len(guideMsgs) != 2 || guideMsgs[0].Seq != 1 || guideMsgs[0].Kind != "system" || !strings.Contains(guideMsgs[0].Text, "欢迎加入 ChatBot") ||
		guideMsgs[1].Seq != 2 || guideMsgs[1].Kind != "message" || guideMsgs[1].Sender.ID != "chatbot-guide" || guideMsgs[1].Sender.Name != "ChatBot 助手" || guideMsgs[1].Sender.IsSelf || !strings.Contains(guideMsgs[1].Text, "+ 接入 agent") {
		t.Fatalf("guide onboarding messages invalid: %+v err=%v", guideMsgs, err)
	}
	memoMsgs, err := svc.ListMessages(ctx, workspaces[0].ID, memoGrp.ID, reg.UserID)
	if err != nil || len(memoMsgs) != 1 || memoMsgs[0].Seq != 1 || memoMsgs[0].Kind != "system" || !strings.Contains(memoMsgs[0].Text, "个人备忘录") {
		t.Fatalf("memo onboarding messages invalid: %+v err=%v", memoMsgs, err)
	}
	sampleMsgs, err := svc.ListMessages(ctx, workspaces[0].ID, sampleGrp.ID, reg.UserID)
	if err != nil || len(sampleMsgs) != 2 || sampleMsgs[0].Seq != 1 || sampleMsgs[0].Kind != "system" ||
		sampleMsgs[1].Seq != 2 || sampleMsgs[1].Kind != "message" || sampleMsgs[1].Sender.ID != "chatbot-guide" || !strings.Contains(sampleMsgs[1].Text, "@Claude") || !strings.Contains(sampleMsgs[1].Text, "@Codex") || !strings.Contains(sampleMsgs[1].Text, "@Antigravity") {
		t.Fatalf("sample onboarding messages invalid: %+v err=%v", sampleMsgs, err)
	}

	// Follow-up message appends after seeded Seq cleanly
	followUp, err := svc.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: workspaces[0].ID,
		GroupID:     guideGrp.ID,
		ActorID:     reg.UserID,
		Text:        "收到，准备接入本地 Agent",
		OpKey:       "op-onboarding-followup",
	})
	if err != nil || followUp.Seq != 3 {
		t.Fatalf("follow-up message seq = %d err=%v, want 3", followUp.Seq, err)
	}

	// Cross-user isolation: second newly registered user & seeded users have zero cross-user leakage
	reg2, err := svc.RegisterUser(ctx, dao.RegisterUserInput{
		Username: "bob.dev",
		Email:    "bob@example.com",
		Password: "password123",
	})
	if err != nil {
		t.Fatalf("second RegisterUser failed: %v", err)
	}
	aliceGlobal, err := svc.ListGroups(ctx, "all", reg.UserID)
	if err != nil || len(aliceGlobal) != 3 {
		t.Fatalf("alice global inbox should contain only her 3 onboarding groups, got %d (%v)", len(aliceGlobal), err)
	}
	bobGlobal, err := svc.ListGroups(ctx, "all", reg2.UserID)
	if err != nil || len(bobGlobal) != 3 {
		t.Fatalf("bob global inbox should contain only his 3 onboarding groups, got %d (%v)", len(bobGlobal), err)
	}
	aliceIDs := map[string]bool{guideGrp.ID: true, memoGrp.ID: true, sampleGrp.ID: true}
	for _, g := range bobGlobal {
		if aliceIDs[g.ID] || g.WorkspaceID == workspaces[0].ID {
			t.Fatalf("alice onboarding group leaked into bob global inbox: %+v", g)
		}
	}
	bobInAliceWS, err := svc.ListGroups(ctx, workspaces[0].ID, reg2.UserID)
	if err != nil || len(bobInAliceWS) != 0 {
		t.Fatalf("bob should see 0 groups inside alice personal workspace, got %+v err=%v", bobInAliceWS, err)
	}
	selfGlobal, err := svc.ListGroups(ctx, "all", "user-self")
	if err != nil {
		t.Fatalf("ListGroups(user-self) failed: %v", err)
	}
	for _, g := range selfGlobal {
		if aliceIDs[g.ID] {
			t.Fatalf("alice onboarding group leaked into user-self global inbox: %+v", g)
		}
	}

	// Duplicate username / email -> 409 ALREADY_EXISTS
	if _, err := svc.RegisterUser(ctx, dao.RegisterUserInput{Username: "alice.dev", Email: "other@example.com", Password: "password123"}); errno.Code(err) != http.StatusConflict || errno.Reason(err) != "ALREADY_EXISTS" {
		t.Fatalf("duplicate username should return 409 ALREADY_EXISTS, got %v", err)
	}
	if _, err := svc.RegisterUser(ctx, dao.RegisterUserInput{Username: "alice2", Email: "alice@example.com", Password: "password123"}); errno.Code(err) != http.StatusConflict || errno.Reason(err) != "ALREADY_EXISTS" {
		t.Fatalf("duplicate email should return 409 ALREADY_EXISTS, got %v", err)
	}

	// Login with registered user (long password) + change password
	if _, err := svc.AuthenticateUser(ctx, "alice.dev", longPassword); err != nil {
		t.Fatalf("login with newly registered long password failed: %v", err)
	}
	if err := svc.ChangePassword(ctx, reg.UserID, "wrong-old", "newpass123"); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("ChangePassword with wrong old password should return 401, got %v", err)
	}
	if err := svc.ChangePassword(ctx, reg.UserID, longPassword, "newpass123"); err != nil {
		t.Fatalf("ChangePassword failed: %v", err)
	}
	if _, err := svc.AuthenticateUser(ctx, "alice@example.com", longPassword); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("old password should fail after ChangePassword, got %v", err)
	}
	if _, err := svc.AuthenticateUser(ctx, "alice@example.com", "newpass123"); err != nil {
		t.Fatalf("new password login failed: %v", err)
	}
}

func TestPersonalAccessTokenLifecycle(t *testing.T) {
	ctx := context.Background()
	svc := logic.New(dao.NewMemoryStore())

	days := int32(30)
	created, err := svc.CreatePersonalAccessToken(ctx, "user-self", "本地 Agent Daemon", &days)
	if err != nil {
		t.Fatalf("CreatePersonalAccessToken failed: %v", err)
	}
	if !strings.HasPrefix(created.PlainToken, "pat_") || len(created.PlainToken) != 68 {
		t.Fatalf("unexpected plain token format: %q", created.PlainToken)
	}
	if created.Token.TokenPrefix != created.PlainToken[:12] || created.Token.ExpiresAt == "" {
		t.Fatalf("unexpected PAT metadata: %+v", created.Token)
	}

	// Resolve PAT updates last_used_at and returns AuthAccount
	acct, err := svc.ResolvePersonalAccessToken(ctx, dao.HashPAT(created.PlainToken))
	if err != nil || acct.UserID != "user-self" || acct.Username != "linshen" {
		t.Fatalf("ResolvePersonalAccessToken failed: acct=%+v err=%v", acct, err)
	}
	list, err := svc.ListPersonalAccessTokens(ctx, "user-self")
	if err != nil || len(list) != 1 || list[0].LastUsedAt == "" {
		t.Fatalf("ListPersonalAccessTokens missing lastUsedAt: %+v err=%v", list, err)
	}

	// Non-owner cannot revoke
	if err := svc.RevokePersonalAccessToken(ctx, "user-zhou", created.Token.ID); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-owner revoke should return 403, got %v", err)
	}
	// Owner revokes -> subsequent resolve fails with 401
	if err := svc.RevokePersonalAccessToken(ctx, "user-self", created.Token.ID); err != nil {
		t.Fatalf("owner revoke failed: %v", err)
	}
	if _, err := svc.ResolvePersonalAccessToken(ctx, dao.HashPAT(created.PlainToken)); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("revoked PAT should return 401, got %v", err)
	}
	if _, err := svc.ResolvePersonalAccessToken(ctx, dao.HashPAT("pat_nonexistent")); errno.Code(err) != http.StatusUnauthorized {
		t.Fatalf("unknown PAT should return 401, got %v", err)
	}
}

func TestRegisterDaemonAgentAndRuntimeSkills(t *testing.T) {
	ctx := context.Background()
	svc := logic.New(dao.NewMemoryStore())

	// 1. Existing agent matched case-insensitively by platform for owner
	updated, err := svc.RegisterDaemonAgent(ctx, "user-self", dao.RegisterDaemonAgentInput{
		Platform:  "CLAUDE",
		Name:      "Claude Local",
		RuntimeID: "mbp-1:claude",
		HasSkills: true,
		RuntimeSkills: []model.SkillEntry{
			{ID: "rsk-1", Key: "local-test", Name: "Local Test", Root: "provider", Enabled: true},
		},
	})
	if err != nil {
		t.Fatalf("RegisterDaemonAgent (existing) failed: %v", err)
	}
	if updated.ID != "agent-claude" || updated.RuntimeID != "mbp-1:claude" || updated.WakeState != "online" || len(updated.RuntimeSkills) != 1 {
		t.Fatalf("unexpected updated daemon agent: %+v", updated)
	}

	// 2. New platform creates personal agent mounted into personal workspace
	created, err := svc.RegisterDaemonAgent(ctx, "user-self", dao.RegisterDaemonAgentInput{
		Platform:  "opencode",
		Name:      "OpenCode CLI",
		RuntimeID: "mbp-1:opencode",
	})
	if err != nil {
		t.Fatalf("RegisterDaemonAgent (new) failed: %v", err)
	}
	if created.OwnerID != "user-self" || created.Platform != "opencode" || created.WorkspaceID != "ws-personal" || len(created.MountedWorkspaceIDs) != 1 || created.MountedWorkspaceIDs[0] != "ws-personal" {
		t.Fatalf("unexpected created daemon agent: %+v", created)
	}

	// 3. UpdateAgentRuntimeSkills enforces ownership
	if _, err := svc.UpdateAgentRuntimeSkills(ctx, created.ID, "user-zhou", []model.SkillEntry{{Key: "hijack"}}); errno.Code(err) != http.StatusForbidden {
		t.Fatalf("non-owner UpdateAgentRuntimeSkills should return 403, got %v", err)
	}
	withSkills, err := svc.UpdateAgentRuntimeSkills(ctx, created.ID, "user-self", []model.SkillEntry{
		{ID: "rsk-2", Key: "pstack", Name: "PStack", Root: "plugin", Plugin: "pstack", Enabled: true},
	})
	if err != nil || len(withSkills.RuntimeSkills) != 1 || withSkills.RuntimeSkills[0].Key != "pstack" {
		t.Fatalf("owner UpdateAgentRuntimeSkills failed: %+v err=%v", withSkills, err)
	}
}
