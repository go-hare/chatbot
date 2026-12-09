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
	if err := svc.DeleteIssueStatus(ctx, "ws-default", "ws-default-st-todo", "in_progress"); errno.Code(err) != http.StatusBadRequest {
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
	if err := svc.DeleteIssueStatus(ctx, "ws-default", created.ID, "in_review"); err != nil {
		t.Fatalf("DeleteIssueStatus failed: %v", err)
	}
	issues, err := svc.ListIssues(ctx, "ws-default")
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
