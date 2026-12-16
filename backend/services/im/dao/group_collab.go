package dao

import (
	"encoding/json"
	"strings"

	"chatbot/backend/services/im/model"
)

func reconcileGroupCollabAfterMemberChange(collab *model.GroupCollabConfig, members []model.Sender) (*model.GroupCollabConfig, bool) {
	if collab == nil {
		return nil, false
	}

	remainingAgents := make([]string, 0, len(members))
	agentSet := make(map[string]bool, len(members))
	for _, m := range members {
		if m.Kind != "agent" {
			continue
		}
		id := strings.TrimSpace(m.ID)
		if id == "" || agentSet[id] {
			continue
		}
		agentSet[id] = true
		remainingAgents = append(remainingAgents, id)
	}

	firstOtherAgent := func(excludeID string) string {
		for _, id := range remainingAgents {
			if id != excludeID {
				return id
			}
		}
		return ""
	}

	next := *collab
	switch strings.ToLower(strings.TrimSpace(collab.Mode)) {
	case "pair":
		doerID := strings.TrimSpace(collab.DoerAgentID)
		checkerID := strings.TrimSpace(collab.CheckerAgentID)
		doerValid := doerID != "" && agentSet[doerID]
		checkerValid := checkerID != "" && agentSet[checkerID]
		if doerValid && checkerValid && doerID != checkerID {
			return collab, false
		}
		if len(remainingAgents) < 2 {
			next.Mode = "none"
			next.DoerAgentID = ""
			next.CheckerAgentID = ""
		} else {
			switch {
			case doerValid && !checkerValid:
				next.DoerAgentID = doerID
				next.CheckerAgentID = firstOtherAgent(doerID)
			case !doerValid && checkerValid:
				next.CheckerAgentID = checkerID
				next.DoerAgentID = firstOtherAgent(checkerID)
			case doerValid && checkerValid && doerID == checkerID:
				next.DoerAgentID = doerID
				next.CheckerAgentID = firstOtherAgent(doerID)
			default:
				next.DoerAgentID = remainingAgents[0]
				next.CheckerAgentID = remainingAgents[1]
			}
		}
	case "lead":
		leadID := strings.TrimSpace(collab.LeadAgentID)
		leadValid := leadID != "" && agentSet[leadID]
		if leadValid && len(remainingAgents) >= 2 {
			return collab, false
		}
		if len(remainingAgents) < 2 {
			next.Mode = "none"
			next.LeadAgentID = ""
		} else {
			next.LeadAgentID = remainingAgents[0]
		}
	default:
		return collab, false
	}

	if next == *collab {
		return collab, false
	}
	return &next, true
}

func reconcileGroupRowCollab(row *groupRow) bool {
	if row == nil || row.CollabJSON == nil || *row.CollabJSON == "" || *row.CollabJSON == "null" {
		return false
	}
	var current model.GroupCollabConfig
	if err := json.Unmarshal([]byte(*row.CollabJSON), &current); err != nil {
		return false
	}
	snaps := unmarshalJSONSlice[model.Sender](row.MemberSnapshotsJSON)
	next, changed := reconcileGroupCollabAfterMemberChange(&current, snaps)
	if !changed {
		return false
	}
	if next == nil {
		row.CollabJSON = nil
		return true
	}
	raw := mustJSON(next, "{}")
	row.CollabJSON = &raw
	return true
}
