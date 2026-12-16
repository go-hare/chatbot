package dao

import (
	"context"
	"encoding/json"
	"testing"

	"chatbot/backend/services/im/model"
)

func TestReconcileGroupCollabAfterMemberChange(t *testing.T) {
	human := model.Sender{Kind: "human", ID: "user-self", Name: "林深"}
	agentA := model.Sender{Kind: "agent", ID: "agent-a", Name: "AgentA"}
	agentB := model.Sender{Kind: "agent", ID: "agent-b", Name: "AgentB"}
	agentC := model.Sender{Kind: "agent", ID: "agent-c", Name: "AgentC"}
	agentD := model.Sender{Kind: "agent", ID: "agent-d", Name: "AgentD"}

	tests := []struct {
		name        string
		collab      *model.GroupCollabConfig
		members     []model.Sender
		wantChanged bool
		wantCollab  *model.GroupCollabConfig
	}{
		{
			name:        "nil collab stays nil",
			collab:      nil,
			members:     []model.Sender{human, agentA},
			wantChanged: false,
			wantCollab:  nil,
		},
		{
			name:        "pair valid members unchanged",
			collab:      &model.GroupCollabConfig{Mode: "pair", DoerAgentID: "agent-a", CheckerAgentID: "agent-b", Rules: "r1"},
			members:     []model.Sender{human, agentA, agentB, agentC},
			wantChanged: false,
			wantCollab:  &model.GroupCollabConfig{Mode: "pair", DoerAgentID: "agent-a", CheckerAgentID: "agent-b", Rules: "r1"},
		},
		{
			name:        "pair checker removed with >=2 agents preserves doer and fills checker",
			collab:      &model.GroupCollabConfig{Mode: "pair", DoerAgentID: "agent-a", CheckerAgentID: "agent-b", Rules: "r1"},
			members:     []model.Sender{human, agentA, agentC},
			wantChanged: true,
			wantCollab:  &model.GroupCollabConfig{Mode: "pair", DoerAgentID: "agent-a", CheckerAgentID: "agent-c", Rules: "r1"},
		},
		{
			name:        "pair doer removed with >=2 agents preserves checker and fills doer",
			collab:      &model.GroupCollabConfig{Mode: "pair", DoerAgentID: "agent-a", CheckerAgentID: "agent-b"},
			members:     []model.Sender{human, agentC, agentB},
			wantChanged: true,
			wantCollab:  &model.GroupCollabConfig{Mode: "pair", DoerAgentID: "agent-c", CheckerAgentID: "agent-b"},
		},
		{
			name:        "pair both removed with >=2 other agents assigns first two remaining",
			collab:      &model.GroupCollabConfig{Mode: "pair", DoerAgentID: "agent-a", CheckerAgentID: "agent-b"},
			members:     []model.Sender{human, agentC, agentD},
			wantChanged: true,
			wantCollab:  &model.GroupCollabConfig{Mode: "pair", DoerAgentID: "agent-c", CheckerAgentID: "agent-d"},
		},
		{
			name:        "pair checker removed with <2 agents downgrades to none",
			collab:      &model.GroupCollabConfig{Mode: "pair", DoerAgentID: "agent-a", CheckerAgentID: "agent-b", Rules: "keep-rules"},
			members:     []model.Sender{human, agentA},
			wantChanged: true,
			wantCollab:  &model.GroupCollabConfig{Mode: "none", DoerAgentID: "", CheckerAgentID: "", Rules: "keep-rules"},
		},
		{
			name:        "pair doer removed with 0 agents downgrades to none",
			collab:      &model.GroupCollabConfig{Mode: "pair", DoerAgentID: "agent-a", CheckerAgentID: "agent-b"},
			members:     []model.Sender{human},
			wantChanged: true,
			wantCollab:  &model.GroupCollabConfig{Mode: "none", DoerAgentID: "", CheckerAgentID: ""},
		},
		{
			name:        "lead valid with >=2 agents unchanged",
			collab:      &model.GroupCollabConfig{Mode: "lead", LeadAgentID: "agent-a"},
			members:     []model.Sender{human, agentA, agentB},
			wantChanged: false,
			wantCollab:  &model.GroupCollabConfig{Mode: "lead", LeadAgentID: "agent-a"},
		},
		{
			name:        "lead removed with >=2 agents reassigns lead to first remaining",
			collab:      &model.GroupCollabConfig{Mode: "lead", LeadAgentID: "agent-a", Rules: "r2"},
			members:     []model.Sender{human, agentB, agentC},
			wantChanged: true,
			wantCollab:  &model.GroupCollabConfig{Mode: "lead", LeadAgentID: "agent-b", Rules: "r2"},
		},
		{
			name:        "lead stays but worker removed leaving <2 agents downgrades to none",
			collab:      &model.GroupCollabConfig{Mode: "lead", LeadAgentID: "agent-a"},
			members:     []model.Sender{human, agentA},
			wantChanged: true,
			wantCollab:  &model.GroupCollabConfig{Mode: "none", LeadAgentID: ""},
		},
		{
			name:        "lead removed with <2 agents downgrades to none",
			collab:      &model.GroupCollabConfig{Mode: "lead", LeadAgentID: "agent-a"},
			members:     []model.Sender{human, agentB},
			wantChanged: true,
			wantCollab:  &model.GroupCollabConfig{Mode: "none", LeadAgentID: ""},
		},
		{
			name:        "only mode untouched",
			collab:      &model.GroupCollabConfig{Mode: "only", Rules: "mention-only"},
			members:     []model.Sender{human, agentA},
			wantChanged: false,
			wantCollab:  &model.GroupCollabConfig{Mode: "only", Rules: "mention-only"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, changed := reconcileGroupCollabAfterMemberChange(tc.collab, tc.members)
			if changed != tc.wantChanged {
				t.Fatalf("changed = %v, want %v (got=%+v)", changed, tc.wantChanged, got)
			}
			if tc.wantCollab == nil {
				if got != nil {
					t.Fatalf("got = %+v, want nil", got)
				}
				return
			}
			if got == nil || *got != *tc.wantCollab {
				t.Fatalf("got = %+v, want %+v", got, tc.wantCollab)
			}
		})
	}
}

func TestReconcileGroupRowCollab(t *testing.T) {
	initialCollab := mustJSON(&model.GroupCollabConfig{
		Mode:           "pair",
		DoerAgentID:    "agent-a",
		CheckerAgentID: "agent-b",
	}, "{}")
	row := groupRow{
		CollabJSON: &initialCollab,
		MemberSnapshotsJSON: mustJSON([]model.Sender{
			{Kind: "human", ID: "user-self"},
			{Kind: "agent", ID: "agent-a"},
			{Kind: "agent", ID: "agent-c"},
		}, "[]"),
	}
	if !reconcileGroupRowCollab(&row) {
		t.Fatal("expected reconcileGroupRowCollab to update stale pair checker")
	}
	var got model.GroupCollabConfig
	if err := json.Unmarshal([]byte(*row.CollabJSON), &got); err != nil {
		t.Fatalf("unmarshal updated CollabJSON failed: %v", err)
	}
	if got.Mode != "pair" || got.DoerAgentID != "agent-a" || got.CheckerAgentID != "agent-c" {
		t.Fatalf("unexpected reconciled row collab: %+v", got)
	}

	// Remove agent-c so only 1 agent remains -> downgrades to mode="none".
	row.MemberSnapshotsJSON = mustJSON([]model.Sender{
		{Kind: "human", ID: "user-self"},
		{Kind: "agent", ID: "agent-a"},
	}, "[]")
	if !reconcileGroupRowCollab(&row) {
		t.Fatal("expected reconcileGroupRowCollab to downgrade to none when <2 agents remain")
	}
	got = model.GroupCollabConfig{}
	if err := json.Unmarshal([]byte(*row.CollabJSON), &got); err != nil {
		t.Fatalf("unmarshal downgraded CollabJSON failed: %v", err)
	}
	if got.Mode != "none" || got.DoerAgentID != "" || got.CheckerAgentID != "" {
		t.Fatalf("unexpected downgraded row collab: %+v", got)
	}
}

func TestMemoryStoreUpdateIssueReconcilesGroupCollab(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()

	// 1. Pair mode issue with 3 agents: Doer=agent-claude, Checker=agent-codex, extra=agent-deepseek.
	pairIssue, err := store.CreateIssue(ctx, CreateIssueInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Title:       "做审协作任务",
		Description: "验证成员变更自动修正 collab",
		Priority:    "high",
		AssigneeIDs: []string{"agent-claude", "agent-codex", "agent-deepseek"},
		Collab: &model.GroupCollabConfig{
			Mode:           "pair",
			DoerAgentID:    "agent-claude",
			CheckerAgentID: "agent-codex",
		},
	})
	if err != nil {
		t.Fatalf("CreateIssue(pair) failed: %v", err)
	}

	// Remove Checker (agent-codex), leaving agent-claude + agent-deepseek -> Doer preserved, Checker filled with agent-deepseek.
	assigneesNoChecker := []string{"agent-claude", "agent-deepseek"}
	if _, err := store.UpdateIssue(ctx, "ws-default", pairIssue.Issue.ID, "user-self", UpdateIssuePatch{
		AssigneeIDs: &assigneesNoChecker,
	}); err != nil {
		t.Fatalf("UpdateIssue(remove checker) failed: %v", err)
	}
	grp, err := store.GetGroup(ctx, "ws-default", pairIssue.Group.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup failed: %v", err)
	}
	if grp.Collab == nil || grp.Collab.Mode != "pair" || grp.Collab.DoerAgentID != "agent-claude" || grp.Collab.CheckerAgentID != "agent-deepseek" {
		t.Fatalf("expected pair collab to preserve doer and fill checker with agent-deepseek, got %+v", grp.Collab)
	}

	// Remove Doer (agent-claude) and re-add agent-codex -> Checker (agent-deepseek) preserved, Doer filled with agent-codex.
	assigneesSwapDoer := []string{"agent-deepseek", "agent-codex"}
	if _, err := store.UpdateIssue(ctx, "ws-default", pairIssue.Issue.ID, "user-self", UpdateIssuePatch{
		AssigneeIDs: &assigneesSwapDoer,
	}); err != nil {
		t.Fatalf("UpdateIssue(remove doer) failed: %v", err)
	}
	grp, err = store.GetGroup(ctx, "ws-default", pairIssue.Group.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup failed: %v", err)
	}
	if grp.Collab == nil || grp.Collab.Mode != "pair" || grp.Collab.DoerAgentID != "agent-codex" || grp.Collab.CheckerAgentID != "agent-deepseek" {
		t.Fatalf("expected pair collab to preserve checker and fill doer with agent-codex, got %+v", grp.Collab)
	}

	// Remove agent-deepseek leaving only 1 agent -> downgrades to mode="none" with cleared doer/checker.
	assigneesOne := []string{"agent-codex"}
	if _, err := store.UpdateIssue(ctx, "ws-default", pairIssue.Issue.ID, "user-self", UpdateIssuePatch{
		AssigneeIDs: &assigneesOne,
	}); err != nil {
		t.Fatalf("UpdateIssue(leave 1 agent) failed: %v", err)
	}
	grp, err = store.GetGroup(ctx, "ws-default", pairIssue.Group.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup failed: %v", err)
	}
	if grp.Collab == nil || grp.Collab.Mode != "none" || grp.Collab.DoerAgentID != "" || grp.Collab.CheckerAgentID != "" {
		t.Fatalf("expected pair collab to downgrade to none when <2 agents remain, got %+v", grp.Collab)
	}

	// 2. Lead mode issue with 3 agents: Lead=agent-claude, workers=agent-codex, agent-deepseek.
	leadIssue, err := store.CreateIssue(ctx, CreateIssueInput{
		WorkspaceID: "ws-default",
		ActorID:     "user-self",
		Title:       "管家协作任务",
		Description: "验证移除 Lead 自动重选与降级",
		Priority:    "medium",
		AssigneeIDs: []string{"agent-claude", "agent-codex", "agent-deepseek"},
		Collab: &model.GroupCollabConfig{
			Mode:        "lead",
			LeadAgentID: "agent-claude",
		},
	})
	if err != nil {
		t.Fatalf("CreateIssue(lead) failed: %v", err)
	}

	// Remove Lead (agent-claude), leaving agent-codex + agent-deepseek -> Lead reassigned to agent-codex.
	assigneesNoLead := []string{"agent-codex", "agent-deepseek"}
	if _, err := store.UpdateIssue(ctx, "ws-default", leadIssue.Issue.ID, "user-self", UpdateIssuePatch{
		AssigneeIDs: &assigneesNoLead,
	}); err != nil {
		t.Fatalf("UpdateIssue(remove lead) failed: %v", err)
	}
	grp, err = store.GetGroup(ctx, "ws-default", leadIssue.Group.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup failed: %v", err)
	}
	if grp.Collab == nil || grp.Collab.Mode != "lead" || grp.Collab.LeadAgentID != "agent-codex" {
		t.Fatalf("expected lead collab to reassign lead to agent-codex, got %+v", grp.Collab)
	}

	// Remove agent-deepseek leaving only 1 agent (agent-codex) -> downgrades to mode="none" with cleared leadAgentId.
	if _, err := store.UpdateIssue(ctx, "ws-default", leadIssue.Issue.ID, "user-self", UpdateIssuePatch{
		AssigneeIDs: &assigneesOne,
	}); err != nil {
		t.Fatalf("UpdateIssue(leave 1 agent in lead mode) failed: %v", err)
	}
	grp, err = store.GetGroup(ctx, "ws-default", leadIssue.Group.ID, "user-self")
	if err != nil {
		t.Fatalf("GetGroup failed: %v", err)
	}
	if grp.Collab == nil || grp.Collab.Mode != "none" || grp.Collab.LeadAgentID != "" {
		t.Fatalf("expected lead collab to downgrade to none when <2 agents remain, got %+v", grp.Collab)
	}
}
