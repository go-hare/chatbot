package dao

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/model"
)

// ============================================================================
// Team Issues & Customizable Status Catalog
// ============================================================================

func (s *PostgresStore) ListIssueStatuses(ctx context.Context, workspaceID, actorID string, includeArchived bool) ([]model.IssueStatusEntry, error) {
	tx := s.db.WithContext(ctx)
	ws, err := s.ensureWorkspace(tx, workspaceID)
	if err != nil {
		return nil, err
	}
	if err := s.requireWorkspaceMemberTx(tx, ws.ID, actorID); err != nil {
		return nil, err
	}
	q := tx.Where("workspace_id = ?", ws.ID)
	if !includeArchived {
		q = q.Where("archived_at = ''")
	}
	var rows []issueStatusRow
	if err := q.Order("position ASC, created_at ASC, id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.IssueStatusEntry, len(rows))
	for i, r := range rows {
		out[i] = r.toModel()
	}
	return out, nil
}

func (s *PostgresStore) CreateIssueStatus(ctx context.Context, in CreateIssueStatusInput) (model.IssueStatusEntry, error) {
	var created model.IssueStatusEntry
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, in.WorkspaceID)
		if err != nil {
			return err
		}
		if err := s.requireWorkspaceMemberTx(tx, ws.ID, in.ActorID); err != nil {
			return err
		}
		var dup int64
		if err := tx.Model(&issueStatusRow{}).Where("workspace_id = ? AND key = ?", ws.ID, in.Key).Count(&dup).Error; err != nil {
			return err
		}
		if dup > 0 {
			return errno.New(http.StatusConflict, "CONFLICT", "状态 key 已存在")
		}
		var total int64
		if err := tx.Model(&issueStatusRow{}).Where("workspace_id = ?", ws.ID).Count(&total).Error; err != nil {
			return err
		}
		now := nowISO()
		row := issueStatusRow{
			ID:          ws.ID + "-st-" + shortID(),
			WorkspaceID: ws.ID,
			Key:         in.Key,
			Name:        in.Name,
			Description: in.Description,
			Category:    in.Category,
			Color:       in.Color,
			Icon:        in.Icon,
			IsSystem:    false,
			Position:    int32(total),
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		created = row.toModel()
		return nil
	})
	return created, err
}

func (s *PostgresStore) UpdateIssueStatus(ctx context.Context, workspaceID, statusID, actorID string, patch UpdateIssueStatusPatch) (model.IssueStatusEntry, error) {
	var updated model.IssueStatusEntry
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return err
		}
		if err := s.requireWorkspaceMemberTx(tx, ws.ID, actorID); err != nil {
			return err
		}
		var row issueStatusRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND workspace_id = ?", statusID, ws.ID).First(&row).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "状态不存在")
			}
			return err
		}
		if row.IsSystem && patch.Archived != nil && *patch.Archived {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "系统内置状态不可归档")
		}
		if patch.Name != nil {
			row.Name = *patch.Name
		}
		if patch.Description != nil {
			row.Description = *patch.Description
		}
		if patch.Color != nil {
			row.Color = *patch.Color
		}
		if patch.Icon != nil {
			row.Icon = *patch.Icon
		}
		if patch.Position != nil {
			row.Position = *patch.Position
		}
		if patch.Archived != nil {
			if *patch.Archived {
				var active int64
				if err := tx.Model(&issueStatusRow{}).Where("workspace_id = ? AND archived_at = ''", ws.ID).Count(&active).Error; err != nil {
					return err
				}
				if active <= 1 && row.ArchivedAt == "" {
					return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "不能归档最后一个活跃状态")
				}
				row.ArchivedAt = nowISO()
			} else {
				row.ArchivedAt = ""
			}
		}
		row.UpdatedAt = nowISO()
		if err := tx.Save(&row).Error; err != nil {
			return err
		}
		updated = row.toModel()
		return nil
	})
	return updated, err
}

func (s *PostgresStore) ReorderIssueStatuses(ctx context.Context, workspaceID, actorID string, statusIDs []string) ([]model.IssueStatusEntry, error) {
	var out []model.IssueStatusEntry
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return err
		}
		if err := s.requireWorkspaceMemberTx(tx, ws.ID, actorID); err != nil {
			return err
		}
		var rows []issueStatusRow
		if err := tx.Where("workspace_id = ?", ws.ID).Order("position ASC, created_at ASC, id ASC").Find(&rows).Error; err != nil {
			return err
		}
		byID := make(map[string]issueStatusRow, len(rows))
		for _, r := range rows {
			byID[r.ID] = r
		}
		seen := make(map[string]bool, len(statusIDs))
		reordered := make([]issueStatusRow, 0, len(rows))
		now := nowISO()
		for _, id := range statusIDs {
			r, ok := byID[id]
			if !ok || seen[id] {
				continue
			}
			seen[id] = true
			r.Position = int32(len(reordered))
			r.UpdatedAt = now
			reordered = append(reordered, r)
		}
		for _, r := range rows {
			if !seen[r.ID] {
				r.Position = int32(len(reordered))
				reordered = append(reordered, r)
			}
		}
		out = make([]model.IssueStatusEntry, len(reordered))
		for i := range reordered {
			if err := tx.Model(&issueStatusRow{}).Where("id = ?", reordered[i].ID).
				Updates(map[string]any{"position": reordered[i].Position, "updated_at": reordered[i].UpdatedAt}).Error; err != nil {
				return err
			}
			out[i] = reordered[i].toModel()
		}
		return nil
	})
	return out, err
}

func (s *PostgresStore) DeleteIssueStatus(ctx context.Context, workspaceID, statusID, actorID, fallbackStatusKey string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return err
		}
		if err := s.requireWorkspaceMemberTx(tx, ws.ID, actorID); err != nil {
			return err
		}
		var rows []issueStatusRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("workspace_id = ?", ws.ID).
			Order("position ASC, created_at ASC, id ASC").
			Find(&rows).Error; err != nil {
			return err
		}
		targetIdx := -1
		activeCount := 0
		for i, r := range rows {
			if r.ArchivedAt == "" {
				activeCount++
			}
			if r.ID == statusID {
				targetIdx = i
			}
		}
		if targetIdx < 0 {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "状态不存在")
		}
		target := rows[targetIdx]
		if target.IsSystem {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "系统内置状态不可删除")
		}
		if target.ArchivedAt == "" && activeCount <= 1 {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "不能删除最后一个活跃状态")
		}
		fallback := strings.TrimSpace(fallbackStatusKey)
		if fallback == target.Key {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "迁移目标状态不能与被删除状态相同")
		}
		var validFallback string
		for _, r := range rows {
			if r.ID == target.ID || r.ArchivedAt != "" {
				continue
			}
			if fallback != "" && r.Key == fallback {
				validFallback = r.Key
				break
			}
			if fallback == "" && validFallback == "" {
				validFallback = r.Key
			}
		}
		if validFallback == "" {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "迁移目标状态无效或已归档")
		}

		now := nowISO()
		if err := tx.Model(&issueRow{}).
			Where("workspace_id = ? AND status = ?", ws.ID, target.Key).
			Updates(map[string]any{"status": validFallback, "updated_at": now}).Error; err != nil {
			return err
		}
		if err := tx.Where("id = ?", target.ID).Delete(&issueStatusRow{}).Error; err != nil {
			return err
		}
		pos := int32(0)
		for i, r := range rows {
			if i == targetIdx {
				continue
			}
			if r.Position != pos {
				if err := tx.Model(&issueStatusRow{}).Where("id = ?", r.ID).Update("position", pos).Error; err != nil {
					return err
				}
			}
			pos++
		}
		return nil
	})
}

func (s *PostgresStore) findActiveStatus(tx *gorm.DB, workspaceID, key string) (issueStatusRow, bool, error) {
	var row issueStatusRow
	err := tx.Where("workspace_id = ? AND key = ? AND archived_at = ''", workspaceID, key).First(&row).Error
	if err == nil {
		return row, true, nil
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return issueStatusRow{}, false, nil
	}
	return issueStatusRow{}, false, err
}

func (s *PostgresStore) ListIssues(ctx context.Context, workspaceID, actorID string) ([]model.TeamIssue, error) {
	tx := s.db.WithContext(ctx)
	ws, err := s.ensureWorkspace(tx, workspaceID)
	if err != nil {
		return nil, err
	}
	if err := s.requireWorkspaceMemberTx(tx, ws.ID, actorID); err != nil {
		return nil, err
	}
	var rows []issueRow
	if err := tx.Where("workspace_id = ?", ws.ID).Order("created_at DESC, id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.TeamIssue, len(rows))
	for i, r := range rows {
		out[i] = r.toModel()
	}
	return out, nil
}

func (s *PostgresStore) CreateIssue(ctx context.Context, in CreateIssueInput) (model.CreateIssueResult, error) {
	var result model.CreateIssueResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		wsID := in.WorkspaceID
		if wsID == "" {
			wsID = "ws-default"
		}
		var ws workspaceRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", wsID).First(&ws).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "工作空间不存在")
			}
			return err
		}
		if err := s.requireWorkspaceMemberTx(tx, ws.ID, in.ActorID); err != nil {
			return err
		}

		statusKey := strings.TrimSpace(in.Status)
		if statusKey == "" {
			var first issueStatusRow
			err := tx.Where("workspace_id = ? AND archived_at = ''", ws.ID).
				Order("position ASC, created_at ASC, id ASC").First(&first).Error
			if err == nil {
				statusKey = first.Key
			} else if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
		}
		_, valid, err := s.findActiveStatus(tx, ws.ID, statusKey)
		if err != nil {
			return err
		}
		if !valid {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "任务状态无效或已归档")
		}

		actor, err := s.ensureUser(tx, in.ActorID)
		if err != nil {
			return err
		}
		dedupAssignees := make([]string, 0, len(in.AssigneeIDs))
		seenAssignee := make(map[string]bool, len(in.AssigneeIDs))
		assigneeSenders := make(map[string]model.Sender, len(in.AssigneeIDs))
		for _, id := range in.AssigneeIDs {
			id = strings.TrimSpace(id)
			if id == "" || seenAssignee[id] {
				continue
			}
			sender, ok, err := s.resolveSender(tx, id, actor.ID)
			if err != nil {
				return err
			}
			if !ok {
				return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "指派成员不存在: "+id)
			}
			seenAssignee[id] = true
			dedupAssignees = append(dedupAssignees, id)
			assigneeSenders[id] = sender
		}

		chatMode := "group"
		if len(dedupAssignees) == 1 {
			chatMode = "direct"
		}

		ws.IssueSeq++
		if err := tx.Model(&workspaceRow{}).Where("id = ?", ws.ID).Update("issue_seq", ws.IssueSeq).Error; err != nil {
			return err
		}
		prefix := ws.IssuePrefix
		if prefix == "" {
			prefix = "TASK"
		}
		identifier := fmt.Sprintf("%s-%d", prefix, ws.IssueSeq)
		now := nowISO()
		issueID := "issue-" + shortID()
		groupID := "grp-" + shortID()

		actorSender := model.SenderFromHuman(actor.toModel(true), actor.ID)
		members := []model.Sender{actorSender}
		seenMember := map[string]bool{actor.ID: true}
		for _, id := range dedupAssignees {
			if !seenMember[id] {
				seenMember[id] = true
				members = append(members, assigneeSenders[id])
			}
		}

		openingText := fmt.Sprintf("【%s】%s", identifier, in.Title)
		if strings.TrimSpace(in.Description) != "" {
			openingText += "\n\n" + strings.TrimSpace(in.Description)
		}
		openingMsg := model.ChatMessage{
			ID:        "msg-" + shortID(),
			GroupID:   groupID,
			Seq:       1,
			OpKey:     "issue-open-" + issueID,
			Kind:      "message",
			Sender:    actorSender,
			Text:      openingText,
			ReadByIDs: []string{actor.ID},
			CreatedAt: now,
			Status:    "sent",
		}

		collab := in.Collab
		if collab == nil && chatMode == "group" {
			collab = &model.GroupCollabConfig{Mode: "none"}
		}
		group := model.ChatGroup{
			ID:                 groupID,
			WorkspaceID:        ws.ID,
			Name:               in.Title,
			Topic:              in.Description,
			Category:           "团队任务",
			UnreadCount:        0,
			LastSeq:            1,
			ReadSeq:            1,
			Members:            members,
			Visibility:         "private",
			CreatedAt:          now,
			OwnerID:            actor.ID,
			IsDirect:           chatMode == "direct",
			Collab:             collab,
			LastMessagePreview: previewOf(actorSender.Name, openingText),
			UpdatedAt:          now,
			IssueID:            issueID,
			IssueIdentifier:    identifier,
		}
		issue := model.TeamIssue{
			ID:          issueID,
			WorkspaceID: ws.ID,
			Identifier:  identifier,
			Title:       in.Title,
			Description: in.Description,
			Status:      statusKey,
			Priority:    in.Priority,
			AssigneeIDs: dedupAssignees,
			GroupID:     groupID,
			ChatMode:    chatMode,
			CreatedAt:   now,
			UpdatedAt:   now,
		}

		irow := issueRowFromModel(issue)
		grow := groupRowFromModel(group)
		mrow := messageRowFromModel(ws.ID, openingMsg)
		if err := tx.Create(&grow).Error; err != nil {
			return err
		}
		if err := tx.Create(&mrow).Error; err != nil {
			return err
		}
		if _, err := s.upsertGroupMemberRead(tx, groupID, actor.ID, 1); err != nil {
			return err
		}
		if err := tx.Create(&irow).Error; err != nil {
			return err
		}

		result = model.CreateIssueResult{
			Issue:          cloneIssue(issue),
			Group:          cloneGroup(group, actor.ID),
			OpeningMessage: cloneMessage(openingMsg, actor.ID),
		}
		return nil
	})
	return result, err
}

func (s *PostgresStore) UpdateIssue(ctx context.Context, workspaceID, issueID, actorID string, patch UpdateIssuePatch) (model.UpdateIssueResult, error) {
	var result model.UpdateIssueResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return err
		}
		if err := s.requireWorkspaceMemberTx(tx, ws.ID, actorID); err != nil {
			return err
		}
		var irow issueRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND workspace_id = ?", issueID, ws.ID).First(&irow).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
			}
			return err
		}

		var statusChangedTo *issueStatusRow
		if patch.Status != nil && *patch.Status != irow.Status {
			st, valid, err := s.findActiveStatus(tx, ws.ID, *patch.Status)
			if err != nil {
				return err
			}
			if !valid {
				return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "任务状态无效或已归档")
			}
			irow.Status = st.Key
			statusChangedTo = &st
		}
		if patch.Title != nil {
			irow.Title = *patch.Title
		}
		if patch.Description != nil {
			irow.Description = *patch.Description
		}
		if patch.Priority != nil {
			irow.Priority = *patch.Priority
		}

		prevAssignees := unmarshalJSONSlice[string](irow.AssigneeIDsJSON)
		var (
			newAssigneeIDs     []string
			newAssigneeSet     map[string]bool
			newAssigneeSenders []model.Sender
		)
		if patch.AssigneeIDs != nil {
			dedup := make([]string, 0, len(*patch.AssigneeIDs))
			seen := make(map[string]bool)
			for _, id := range *patch.AssigneeIDs {
				id = strings.TrimSpace(id)
				if id == "" || seen[id] {
					continue
				}
				sender, valid, err := s.resolveSender(tx, id, actorID)
				if err != nil {
					return err
				}
				if !valid {
					return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "指派成员不存在: "+id)
				}
				seen[id] = true
				dedup = append(dedup, id)
				newAssigneeSenders = append(newAssigneeSenders, sender)
			}
			newAssigneeIDs = dedup
			newAssigneeSet = seen
			irow.AssigneeIDsJSON = mustJSON(dedup, "[]")
			if len(dedup) <= 1 {
				irow.ChatMode = "direct"
			} else {
				irow.ChatMode = "group"
			}
		}

		now := nowISO()
		irow.UpdatedAt = now
		if err := tx.Save(&irow).Error; err != nil {
			return err
		}

		var sysMsg *model.ChatMessage
		needGroupSync := irow.GroupID != "" && (patch.Title != nil || patch.Description != nil || patch.AssigneeIDs != nil || statusChangedTo != nil)
		if needGroupSync {
			var grp groupRow
			err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", irow.GroupID).First(&grp).Error
			if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			if err == nil {
				groupDirty := false
				if patch.Title != nil && grp.Name != *patch.Title {
					grp.Name = *patch.Title
					groupDirty = true
				}
				if patch.Description != nil && grp.Topic != *patch.Description {
					grp.Topic = *patch.Description
					groupDirty = true
				}
				if patch.AssigneeIDs != nil {
					keepOwnerID := strings.TrimSpace(grp.OwnerID)
					if keepOwnerID == "" {
						keepOwnerID = strings.TrimSpace(actorID)
					}
					removeIDs := make(map[string]bool)
					for _, prevID := range prevAssignees {
						prevID = strings.TrimSpace(prevID)
						if prevID != "" && prevID != keepOwnerID && !newAssigneeSet[prevID] {
							removeIDs[prevID] = true
						}
					}
					if len(removeIDs) > 0 && removeMembersFromGroupRow(&grp, removeIDs) {
						groupDirty = true
					}
					for _, sender := range newAssigneeSenders {
						if appendMemberToGroupRow(&grp, sender) {
							groupDirty = true
						}
					}
					wantDirect := len(newAssigneeIDs) <= 1
					if grp.IsDirect != wantDirect {
						grp.IsDirect = wantDirect
						groupDirty = true
					}
					if reconcileGroupRowCollab(&grp) {
						groupDirty = true
					}
				}
				if statusChangedTo != nil {
					actor, err := s.ensureUser(tx, actorID)
					if err != nil {
						return err
					}
					nextSeq := grp.LastSeq + 1
					text := fmt.Sprintf("%s 将 %s 状态更新为「%s」", actor.Name, irow.Identifier, statusChangedTo.Name)
					msg := model.ChatMessage{
						ID:        "msg-" + shortID(),
						GroupID:   grp.ID,
						Seq:       nextSeq,
						OpKey:     "issue-status-" + shortID(),
						Kind:      "system",
						Sender:    model.SenderFromHuman(actor.toModel(true), actor.ID),
						Text:      text,
						CreatedAt: now,
						Status:    "sent",
					}
					mrow := messageRowFromModel(grp.WorkspaceID, msg)
					if err := tx.Create(&mrow).Error; err != nil {
						return err
					}
					grp.LastSeq = nextSeq
					grp.LastMessagePreview = text
					groupDirty = true
					cp := cloneMessage(msg, actorID)
					sysMsg = &cp
				}
				if groupDirty {
					grp.UpdatedAt = now
					if err := tx.Save(&grp).Error; err != nil {
						return err
					}
				}
			}
		}

		result = model.UpdateIssueResult{
			Issue:         irow.toModel(),
			SystemMessage: sysMsg,
		}
		return nil
	})
	return result, err
}

func (s *PostgresStore) DeleteIssue(ctx context.Context, workspaceID, issueID, actorID string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return err
		}
		if err := s.requireWorkspaceMemberTx(tx, ws.ID, actorID); err != nil {
			return err
		}
		var irow issueRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND workspace_id = ?", issueID, ws.ID).First(&irow).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
			}
			return err
		}
		if err := tx.Where("id = ? AND workspace_id = ?", issueID, ws.ID).Delete(&issueRow{}).Error; err != nil {
			return err
		}
		if groupID := strings.TrimSpace(irow.GroupID); groupID != "" {
			if err := deleteGroupCascadeTx(tx, groupID); err != nil {
				return err
			}
		}
		return nil
	})
}

// ============================================================================
// Agents & Skills
// ============================================================================

func (s *PostgresStore) resolveAgentRow(tx *gorm.DB, workspaceID, agentID string, forUpdate bool) (agentRow, error) {
	if !isGlobalScope(workspaceID) {
		if _, err := s.ensureWorkspace(tx, workspaceID); err != nil {
			return agentRow{}, err
		}
	}
	q := tx
	if forUpdate {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	var row agentRow
	if err := q.Where("id = ?", agentID).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return agentRow{}, errno.New(http.StatusNotFound, "NOT_FOUND", "Agent 不存在")
		}
		return agentRow{}, err
	}
	return row, nil
}

func (s *PostgresStore) loadMountedWorkspaceMap(tx *gorm.DB, agentIDs []string) (map[string][]string, error) {
	mounted := make(map[string][]string, len(agentIDs))
	if len(agentIDs) == 0 {
		return mounted, nil
	}
	var bindings []workspaceAgentBindingRow
	if err := tx.Where("agent_id IN ?", agentIDs).Order("created_at ASC, workspace_id ASC").Find(&bindings).Error; err != nil {
		return nil, err
	}
	for _, b := range bindings {
		mounted[b.AgentID] = append(mounted[b.AgentID], b.WorkspaceID)
	}
	return mounted, nil
}

func (s *PostgresStore) hydrateAgent(tx *gorm.DB, row agentRow) (model.AgentSender, error) {
	mounted, err := s.loadMountedWorkspaceMap(tx, []string{row.ID})
	if err != nil {
		return model.AgentSender{}, err
	}
	return row.toModel(mounted[row.ID]), nil
}

func (s *PostgresStore) ListAgents(ctx context.Context, workspaceID, actorID string) ([]model.AgentSender, error) {
	tx := s.db.WithContext(ctx)
	if isGlobalScope(workspaceID) {
		wsIDs, err := s.userWorkspaceIDs(tx, actorID)
		if err != nil {
			return nil, err
		}
		memberWS := make(map[string]bool, len(wsIDs))
		for _, wsID := range wsIDs {
			memberWS[wsID] = true
		}
		var rows []agentRow
		if err := tx.Order("sort_order ASC, created_at ASC, id ASC").Find(&rows).Error; err != nil {
			return nil, err
		}
		ids := make([]string, len(rows))
		for i, r := range rows {
			ids[i] = r.ID
		}
		mountedMap, err := s.loadMountedWorkspaceMap(tx, ids)
		if err != nil {
			return nil, err
		}
		out := make([]model.AgentSender, 0, len(rows))
		for _, r := range rows {
			mws := mountedMap[r.ID]
			visible := r.OwnerID == actorID
			if !visible {
				for _, wsID := range mws {
					if memberWS[wsID] {
						visible = true
						break
					}
				}
			}
			if visible {
				out = append(out, r.toModel(mws))
			}
		}
		return out, nil
	}

	ws, err := s.ensureWorkspace(tx, workspaceID)
	if err != nil {
		return nil, err
	}
	if err := s.requireWorkspaceMemberTx(tx, ws.ID, actorID); err != nil {
		return nil, err
	}
	var rows []agentRow
	err = tx.Table("agents").
		Select("agents.*").
		Joins("INNER JOIN workspace_agent_bindings ON workspace_agent_bindings.agent_id = agents.id").
		Where("workspace_agent_bindings.workspace_id = ?", ws.ID).
		Order("agents.sort_order ASC, workspace_agent_bindings.created_at ASC, agents.id ASC").
		Find(&rows).Error
	if err != nil {
		return nil, err
	}
	ids := make([]string, len(rows))
	for i, r := range rows {
		ids[i] = r.ID
	}
	mountedMap, err := s.loadMountedWorkspaceMap(tx, ids)
	if err != nil {
		return nil, err
	}
	out := make([]model.AgentSender, len(rows))
	for i, r := range rows {
		out[i] = r.toModel(mountedMap[r.ID])
	}
	return out, nil
}

func (s *PostgresStore) CreateAgent(ctx context.Context, in CreateAgentInput) (model.AgentSender, error) {
	var out model.AgentSender
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		owner, err := s.ensureUser(tx, in.OwnerID)
		if err != nil {
			return err
		}
		wsIDs, err := s.userWorkspaceIDs(tx, owner.ID)
		if err != nil {
			return err
		}
		homeWS := ""
		if len(wsIDs) > 0 {
			var personal workspaceRow
			err := tx.Where("id IN ? AND kind = 'personal'", wsIDs).Order("created_at ASC, id ASC").First(&personal).Error
			if err == nil {
				homeWS = personal.ID
			} else if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			if homeWS == "" {
				homeWS = wsIDs[0]
			}
		}

		var targetGroup *groupRow
		if in.GroupID != "" {
			var grp groupRow
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", in.GroupID).First(&grp).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return errno.New(http.StatusNotFound, "NOT_FOUND", "群聊不存在")
				}
				return err
			}
			if !slices.Contains(wsIDs, grp.WorkspaceID) {
				return errno.New(http.StatusForbidden, "FORBIDDEN", "无权访问该群聊")
			}
			memberIDs := unmarshalJSONSlice[string](grp.MemberIDsJSON)
			if len(memberIDs) == 0 {
				snaps := unmarshalJSONSlice[model.Sender](grp.MemberSnapshotsJSON)
				memberIDs = make([]string, len(snaps))
				for i, sn := range snaps {
					memberIDs[i] = sn.ID
				}
			}
			if !slices.Contains(memberIDs, owner.ID) {
				return errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该群聊成员，无法将 Agent 加入此群聊")
			}
			targetGroup = &grp
		}

		platform := strings.ToLower(strings.TrimSpace(in.Platform))
		badge := platformBadge(platform)
		mounted := make([]string, 0, 2)
		var targets []model.InvocationTarget
		if homeWS != "" {
			mounted = append(mounted, homeWS)
			targets = append(targets, model.InvocationTarget{TargetType: "workspace", TargetID: homeWS})
		}
		if targetGroup != nil && targetGroup.WorkspaceID != "" && !slices.Contains(mounted, targetGroup.WorkspaceID) {
			mounted = append(mounted, targetGroup.WorkspaceID)
			targets = append(targets, model.InvocationTarget{TargetType: "workspace", TargetID: targetGroup.WorkspaceID})
		}

		var maxSort int32
		if err := tx.Model(&agentRow{}).Select("COALESCE(MAX(sort_order), -1)").Scan(&maxSort).Error; err != nil {
			return err
		}

		now := nowISO()
		ag := model.AgentSender{
			ID:                    "agent-" + shortID(),
			WorkspaceID:           homeWS,
			OwnerID:               owner.ID,
			OwnerName:             owner.Name,
			Name:                  in.Name,
			Platform:              platform,
			Badge:                 badge,
			WakeState:             "offline",
			WakeModeKind:          "oncall",
			Intro:                 in.Intro,
			Instructions:          in.Instructions,
			RuntimeID:             in.RuntimeID,
			Model:                 in.Model,
			ThinkingLevel:         "medium",
			MaxConcurrentTasks:    DefaultAgentMaxConcurrentTasks,
			PermissionMode:        "public_to",
			InvocationTargets:     targets,
			ToolDetailsVisibility: "everyone",
			AcceptFriendRequests:  true,
			CardCode:              "ag-" + shortID()[:4],
			MountedWorkspaceIDs:   mounted,
		}
		arow := agentRowFromModel(ag, nil, maxSort+1, now)
		if err := tx.Create(&arow).Error; err != nil {
			return err
		}
		for i, mws := range mounted {
			brow := workspaceAgentBindingRow{
				WorkspaceID: mws,
				AgentID:     ag.ID,
				CreatedAt:   time.Now().UTC().Add(time.Duration(i) * time.Millisecond).Format(time.RFC3339Nano),
			}
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "workspace_id"}, {Name: "agent_id"}},
				DoNothing: true,
			}).Create(&brow).Error; err != nil {
				return err
			}
		}

		if targetGroup != nil {
			if appendMemberToGroupRow(targetGroup, model.SenderFromAgent(ag)) {
				targetGroup.UpdatedAt = now
				if err := tx.Save(targetGroup).Error; err != nil {
					return err
				}
			}
		}

		out, err = s.hydrateAgent(tx, arow)
		return err
	})
	return out, err
}

func (s *PostgresStore) GetAgent(ctx context.Context, workspaceID, agentID string) (model.AgentSender, error) {
	tx := s.db.WithContext(ctx)
	row, err := s.resolveAgentRow(tx, workspaceID, agentID, false)
	if err != nil {
		return model.AgentSender{}, err
	}
	return s.hydrateAgent(tx, row)
}

func (s *PostgresStore) UpdateAgent(ctx context.Context, workspaceID, agentID string, patch UpdateAgentPatch) (model.AgentSender, error) {
	var out model.AgentSender
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveAgentRow(tx, workspaceID, agentID, true)
		if err != nil {
			return err
		}
		if patch.Name != nil {
			row.Name = *patch.Name
		}
		if patch.Avatar != nil {
			row.Avatar = *patch.Avatar
		}
		if patch.Intro != nil {
			row.Intro = *patch.Intro
		}
		if patch.AcceptFriendRequests != nil {
			row.AcceptFriendRequests = *patch.AcceptFriendRequests
		}
		if err := tx.Save(&row).Error; err != nil {
			return err
		}
		out, err = s.hydrateAgent(tx, row)
		return err
	})
	return out, err
}

func (s *PostgresStore) UpdateAgentConfig(ctx context.Context, workspaceID, agentID string, patch UpdateAgentConfigPatch) (model.AgentSender, error) {
	var out model.AgentSender
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveAgentRow(tx, workspaceID, agentID, true)
		if err != nil {
			return err
		}
		if patch.Instructions != nil {
			row.Instructions = *patch.Instructions
		}
		if patch.ConversationStarters != nil {
			row.ConversationStartersJSON = mustJSON(*patch.ConversationStarters, "[]")
		}
		if patch.RuntimeID != nil {
			row.RuntimeID = *patch.RuntimeID
		}
		if patch.Model != nil {
			row.Model = *patch.Model
		}
		if patch.ThinkingLevel != nil {
			row.ThinkingLevel = *patch.ThinkingLevel
		}
		if patch.MaxConcurrentTasks != nil {
			row.MaxConcurrentTasks = *patch.MaxConcurrentTasks
		}
		if patch.CustomArgs != nil {
			row.CustomArgsJSON = mustJSON(*patch.CustomArgs, "[]")
		}
		if patch.MCPConfigJSON != nil {
			row.MCPConfigJSON = *patch.MCPConfigJSON
		}
		if patch.PermissionMode != nil {
			row.PermissionMode = *patch.PermissionMode
		}
		if patch.InvocationTargets != nil {
			row.InvocationTargetsJSON = mustJSON(*patch.InvocationTargets, "[]")
		}
		if patch.ToolDetailsVisibility != nil {
			row.ToolDetailsVisibility = *patch.ToolDetailsVisibility
		}
		if patch.Archived != nil {
			if *patch.Archived {
				row.ArchivedAt = nowISO()
			} else {
				row.ArchivedAt = ""
			}
		}
		if err := tx.Save(&row).Error; err != nil {
			return err
		}
		out, err = s.hydrateAgent(tx, row)
		return err
	})
	return out, err
}

func (s *PostgresStore) GetAgentEnv(ctx context.Context, workspaceID, agentID string) (map[string]string, error) {
	tx := s.db.WithContext(ctx)
	row, err := s.resolveAgentRow(tx, workspaceID, agentID, false)
	if err != nil {
		return nil, err
	}
	return row.customEnv(), nil
}

func (s *PostgresStore) PutAgentEnv(ctx context.Context, workspaceID, agentID string, env map[string]string) (map[string]string, error) {
	var out map[string]string
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveAgentRow(tx, workspaceID, agentID, true)
		if err != nil {
			return err
		}
		cloned := maps.Clone(env)
		if cloned == nil {
			cloned = map[string]string{}
		}
		row.CustomEnvJSON = mustJSON(cloned, "{}")
		if err := tx.Save(&row).Error; err != nil {
			return err
		}
		out = maps.Clone(cloned)
		return nil
	})
	return out, err
}

func (s *PostgresStore) UpdateAgentWakeMode(ctx context.Context, workspaceID, agentID, kind string, intervalMinutes int32) (model.AgentSender, error) {
	var out model.AgentSender
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveAgentRow(tx, workspaceID, agentID, true)
		if err != nil {
			return err
		}
		row.WakeModeKind = kind
		switch kind {
		case "oncall":
			row.WakeIntervalMinutes = 0
			row.WakeState = "online"
		case "checkin":
			row.WakeIntervalMinutes = intervalMinutes
			row.WakeState = "fallback"
		case "paused":
			row.WakeIntervalMinutes = 0
			row.WakeState = "yielded"
		}
		if err := tx.Save(&row).Error; err != nil {
			return err
		}
		out, err = s.hydrateAgent(tx, row)
		return err
	})
	return out, err
}

func (s *PostgresStore) MountAgentToWorkspace(ctx context.Context, workspaceID, agentID string) (model.AgentSender, error) {
	var out model.AgentSender
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return err
		}
		row, err := s.resolveAgentRow(tx, "", agentID, false)
		if err != nil {
			return err
		}
		binding := workspaceAgentBindingRow{
			WorkspaceID: ws.ID,
			AgentID:     row.ID,
			CreatedAt:   nowISO(),
		}
		if err := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "workspace_id"}, {Name: "agent_id"}},
			DoNothing: true,
		}).Create(&binding).Error; err != nil {
			return err
		}
		out, err = s.hydrateAgent(tx, row)
		return err
	})
	return out, err
}

func (s *PostgresStore) UnmountAgentFromWorkspace(ctx context.Context, workspaceID, agentID string) (model.AgentSender, error) {
	var out model.AgentSender
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return err
		}
		row, err := s.resolveAgentRow(tx, "", agentID, false)
		if err != nil {
			return err
		}
		if err := tx.Where("workspace_id = ? AND agent_id = ?", ws.ID, row.ID).Delete(&workspaceAgentBindingRow{}).Error; err != nil {
			return err
		}
		out, err = s.hydrateAgent(tx, row)
		return err
	})
	return out, err
}

func (s *PostgresStore) RegisterDaemonAgent(ctx context.Context, in RegisterDaemonAgentInput) (model.AgentSender, error) {
	var out model.AgentSender
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		wakeState := strings.TrimSpace(in.WakeState)
		if wakeState == "" {
			wakeState = "online"
		}
		var existing agentRow
		err := gorm.ErrRecordNotFound
		if rt := strings.TrimSpace(in.RuntimeID); rt != "" {
			err = tx.Clauses(clause.Locking{Strength: "UPDATE"}).
				Where("owner_id = ? AND runtime_id = ?", in.OwnerID, rt).
				Order("sort_order ASC, created_at ASC, id ASC").
				First(&existing).Error
		}
		if errors.Is(err, gorm.ErrRecordNotFound) {
			err = tx.Clauses(clause.Locking{Strength: "UPDATE"}).
				Where("owner_id = ? AND LOWER(platform) = LOWER(?)", in.OwnerID, in.Platform).
				Order("sort_order ASC, created_at ASC, id ASC").
				First(&existing).Error
		}
		if err == nil {
			existing.RuntimeID = in.RuntimeID
			existing.WakeState = wakeState
			if in.HasSkills {
				existing.RuntimeSkillsJSON = mustJSON(in.RuntimeSkills, "[]")
			}
			if err := tx.Save(&existing).Error; err != nil {
				return err
			}
			out, err = s.hydrateAgent(tx, existing)
			return err
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		owner, err := s.ensureUser(tx, in.OwnerID)
		if err != nil {
			return err
		}
		wsIDs, err := s.userWorkspaceIDs(tx, owner.ID)
		if err != nil {
			return err
		}
		homeWS := ""
		if len(wsIDs) > 0 {
			var personal workspaceRow
			err := tx.Where("id IN ? AND kind = 'personal'", wsIDs).Order("created_at ASC, id ASC").First(&personal).Error
			if err == nil {
				homeWS = personal.ID
			} else if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			if homeWS == "" {
				homeWS = wsIDs[0]
			}
		}

		platform := strings.ToLower(strings.TrimSpace(in.Platform))
		badge := platform
		if len(badge) > 0 {
			badge = strings.ToUpper(badge[:1]) + badge[1:]
		}
		var maxSort int32
		if err := tx.Model(&agentRow{}).Select("COALESCE(MAX(sort_order), -1)").Scan(&maxSort).Error; err != nil {
			return err
		}
		mounted := []string{}
		var targets []model.InvocationTarget
		if homeWS != "" {
			mounted = []string{homeWS}
			targets = []model.InvocationTarget{{TargetType: "workspace", TargetID: homeWS}}
		}
		now := nowISO()
		ag := model.AgentSender{
			ID:                    "agent-" + shortID(),
			WorkspaceID:           homeWS,
			OwnerID:               owner.ID,
			OwnerName:             owner.Name,
			Name:                  in.Name,
			Platform:              platform,
			Badge:                 badge,
			WakeState:             wakeState,
			WakeModeKind:          "oncall",
			Intro:                 fmt.Sprintf("%s 通过本地 Daemon 接入的 %s Agent。", owner.Name, badge),
			RuntimeID:             in.RuntimeID,
			Model:                 "",
			ThinkingLevel:         "medium",
			MaxConcurrentTasks:    DefaultAgentMaxConcurrentTasks,
			PermissionMode:        "private",
			InvocationTargets:     targets,
			ToolDetailsVisibility: "everyone",
			AcceptFriendRequests:  true,
			CardCode:              "ag-" + shortID()[:4],
			RuntimeSkills:         slices.Clone(in.RuntimeSkills),
			MountedWorkspaceIDs:   mounted,
		}
		arow := agentRowFromModel(ag, nil, maxSort+1, now)
		if err := tx.Create(&arow).Error; err != nil {
			return err
		}
		if homeWS != "" {
			brow := workspaceAgentBindingRow{
				WorkspaceID: homeWS,
				AgentID:     ag.ID,
				CreatedAt:   now,
			}
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "workspace_id"}, {Name: "agent_id"}},
				DoNothing: true,
			}).Create(&brow).Error; err != nil {
				return err
			}
		}
		out = cloneAgent(ag)
		return nil
	})
	return out, err
}

func (s *PostgresStore) UpdateAgentRuntimeSkills(ctx context.Context, agentID string, runtimeSkills []model.SkillEntry) (model.AgentSender, error) {
	var out model.AgentSender
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveAgentRow(tx, "", agentID, true)
		if err != nil {
			return err
		}
		row.RuntimeSkillsJSON = mustJSON(runtimeSkills, "[]")
		if err := tx.Save(&row).Error; err != nil {
			return err
		}
		out, err = s.hydrateAgent(tx, row)
		return err
	})
	return out, err
}

func (s *PostgresStore) CreatePairingCode(ctx context.Context, workspaceID, groupID string) (model.PairingCode, error) {
	tx := s.db.WithContext(ctx)
	ws, err := s.ensureWorkspace(tx, workspaceID)
	if err != nil {
		return model.PairingCode{}, err
	}
	code := "PAIR-" + strings.ToUpper(shortID()[:6])
	row := pairingCodeRow{
		Code:        code,
		WorkspaceID: ws.ID,
		GroupID:     groupID,
		ExpiresAt:   s.now().Add(15 * time.Minute).Format(time.RFC3339Nano),
		CommandHint: fmt.Sprintf("chatbot pair --workspace %s --code %s", ws.ID, code),
	}
	if err := tx.Create(&row).Error; err != nil {
		return model.PairingCode{}, err
	}
	return row.toModel(), nil
}

func (s *PostgresStore) PairAgent(ctx context.Context, workspaceID, actorID, code, name, platform, groupID string) (model.AgentSender, error) {
	var out model.AgentSender
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return err
		}
		var pc pairingCodeRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("code = ?", strings.TrimSpace(code)).First(&pc).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "配对码无效或已过期")
			}
			return err
		}
		if pc.WorkspaceID != ws.ID {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "配对码无效或已过期")
		}
		if isExpiredTimestamp(pc.ExpiresAt, s.now()) {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "配对码已过期")
		}
		if err := tx.Where("code = ?", pc.Code).Delete(&pairingCodeRow{}).Error; err != nil {
			return err
		}

		owner, err := s.ensureUser(tx, actorID)
		if err != nil {
			return err
		}
		wsIDs, err := s.userWorkspaceIDs(tx, owner.ID)
		if err != nil {
			return err
		}
		mounted := make([]string, 0, 2)
		if len(wsIDs) > 0 {
			var personal workspaceRow
			err := tx.Where("id IN ? AND kind = 'personal'", wsIDs).Order("created_at ASC, id ASC").First(&personal).Error
			if err == nil {
				mounted = append(mounted, personal.ID)
			} else if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
		}
		if !slices.Contains(mounted, ws.ID) {
			mounted = append(mounted, ws.ID)
		}
		homeWS := mounted[0]

		badge := platform
		if len(badge) > 0 {
			badge = strings.ToUpper(badge[:1]) + badge[1:]
		}
		var maxSort int32
		if err := tx.Model(&agentRow{}).Select("COALESCE(MAX(sort_order), -1)").Scan(&maxSort).Error; err != nil {
			return err
		}
		now := nowISO()
		ag := model.AgentSender{
			ID:                    "agent-" + shortID(),
			WorkspaceID:           homeWS,
			OwnerID:               owner.ID,
			OwnerName:             owner.Name,
			Name:                  name,
			Platform:              platform,
			Badge:                 badge,
			WakeState:             "online",
			WakeModeKind:          "oncall",
			Intro:                 fmt.Sprintf("%s 通过本地配对接入的 %s Agent。", owner.Name, badge),
			RuntimeID:             "rt-paired-" + shortID(),
			Model:                 "",
			ThinkingLevel:         "medium",
			MaxConcurrentTasks:    DefaultAgentMaxConcurrentTasks,
			PermissionMode:        "public_to",
			InvocationTargets:     []model.InvocationTarget{{TargetType: "workspace", TargetID: ws.ID}},
			ToolDetailsVisibility: "everyone",
			AcceptFriendRequests:  true,
			CardCode:              "ag-" + shortID()[:4],
			MountedWorkspaceIDs:   mounted,
		}
		arow := agentRowFromModel(ag, nil, maxSort+1, now)
		if err := tx.Create(&arow).Error; err != nil {
			return err
		}
		for i, mws := range mounted {
			brow := workspaceAgentBindingRow{
				WorkspaceID: mws,
				AgentID:     ag.ID,
				CreatedAt:   time.Now().UTC().Add(time.Duration(i) * time.Millisecond).Format(time.RFC3339Nano),
			}
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "workspace_id"}, {Name: "agent_id"}},
				DoNothing: true,
			}).Create(&brow).Error; err != nil {
				return err
			}
		}

		targetGroup := groupID
		if targetGroup == "" {
			targetGroup = pc.GroupID
		}
		if targetGroup != "" {
			var grp groupRow
			err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND workspace_id = ?", targetGroup, ws.ID).First(&grp).Error
			if err == nil {
				if appendMemberToGroupRow(&grp, model.SenderFromAgent(ag)) {
					grp.UpdatedAt = now
					if err := tx.Save(&grp).Error; err != nil {
						return err
					}
				}
			} else if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
		}

		out = cloneAgent(ag)
		return nil
	})
	return out, err
}

func (s *PostgresStore) ListWorkspaceSkills(ctx context.Context, workspaceID, actorID string) ([]model.SkillEntry, error) {
	tx := s.db.WithContext(ctx)
	ws, err := s.ensureWorkspace(tx, workspaceID)
	if err != nil {
		return nil, err
	}
	if err := s.requireWorkspaceMemberTx(tx, ws.ID, actorID); err != nil {
		return nil, err
	}
	return s.workspaceSkillsByID(tx, ws.ID)
}

func (s *PostgresStore) workspaceSkillsByID(tx *gorm.DB, workspaceID string) ([]model.SkillEntry, error) {
	if workspaceID == "" {
		return nil, nil
	}
	var rows []workspaceSkillRow
	if err := tx.Where("workspace_id = ?", workspaceID).Order("id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.SkillEntry, len(rows))
	for i, r := range rows {
		out[i] = r.toModel()
	}
	return out, nil
}

func (s *PostgresStore) workspaceSkillsForScope(tx *gorm.DB, workspaceID string, ag model.AgentSender) ([]model.SkillEntry, error) {
	if !isGlobalScope(workspaceID) {
		return s.workspaceSkillsByID(tx, workspaceID)
	}
	if len(ag.MountedWorkspaceIDs) > 0 {
		return s.workspaceSkillsByID(tx, ag.MountedWorkspaceIDs[0])
	}
	return s.workspaceSkillsByID(tx, ag.WorkspaceID)
}

func (s *PostgresStore) SyncAgentSkills(ctx context.Context, workspaceID, agentID, actorID string) ([]model.SkillEntry, []model.SkillEntry, error) {
	tx := s.db.WithContext(ctx)
	row, err := s.resolveAgentRow(tx, workspaceID, agentID, false)
	if err != nil {
		return nil, nil, err
	}
	if actor := strings.TrimSpace(actorID); actor != "" && row.OwnerID != actor {
		return nil, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "仅 Agent 所有者可执行此操作")
	}
	skills := unmarshalJSONSlice[model.SkillEntry](row.SkillsJSON)
	runtimeSkills := unmarshalJSONSlice[model.SkillEntry](row.RuntimeSkillsJSON)
	return slices.Clone(skills), slices.Clone(runtimeSkills), nil
}

func (s *PostgresStore) ToggleAgentSkill(ctx context.Context, workspaceID, agentID, skillKey, root string, enabled bool) ([]model.SkillEntry, []model.SkillEntry, error) {
	var skills, runtimeSkills []model.SkillEntry
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveAgentRow(tx, workspaceID, agentID, true)
		if err != nil {
			return err
		}
		ag, err := s.hydrateAgent(tx, row)
		if err != nil {
			return err
		}
		skills = ag.Skills
		runtimeSkills = ag.RuntimeSkills
		updated := false
		for i := range skills {
			if skills[i].Key == skillKey && (root == "" || skills[i].Root == root) {
				skills[i].Enabled = enabled
				updated = true
			}
		}
		for i := range runtimeSkills {
			if runtimeSkills[i].Key == skillKey && (root == "" || runtimeSkills[i].Root == root) {
				runtimeSkills[i].Enabled = enabled
				updated = true
			}
		}
		if !updated {
			wsSkills, err := s.workspaceSkillsForScope(tx, workspaceID, ag)
			if err != nil {
				return err
			}
			for _, wsSkill := range wsSkills {
				if wsSkill.Key == skillKey {
					wsSkill.Enabled = enabled
					skills = append(skills, wsSkill)
					updated = true
					break
				}
			}
		}
		if !updated {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "技能不存在")
		}
		row.SkillsJSON = mustJSON(skills, "[]")
		row.RuntimeSkillsJSON = mustJSON(runtimeSkills, "[]")
		return tx.Save(&row).Error
	})
	return slices.Clone(skills), slices.Clone(runtimeSkills), err
}

func (s *PostgresStore) ImportAgentSkill(ctx context.Context, workspaceID, agentID, skillKey, root string) ([]model.SkillEntry, []model.SkillEntry, error) {
	var skills, runtimeSkills []model.SkillEntry
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveAgentRow(tx, workspaceID, agentID, true)
		if err != nil {
			return err
		}
		ag, err := s.hydrateAgent(tx, row)
		if err != nil {
			return err
		}
		skills = ag.Skills
		runtimeSkills = ag.RuntimeSkills
		var candidate *model.SkillEntry
		for _, sk := range runtimeSkills {
			if sk.Key == skillKey && (root == "" || sk.Root == root) {
				cp := sk
				candidate = &cp
				break
			}
		}
		if candidate == nil {
			wsSkills, err := s.workspaceSkillsForScope(tx, workspaceID, ag)
			if err != nil {
				return err
			}
			for _, sk := range wsSkills {
				if sk.Key == skillKey {
					cp := sk
					candidate = &cp
					break
				}
			}
		}
		if candidate == nil {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "未找到可导入的技能")
		}
		candidate.Enabled = true
		exists := false
		for i := range skills {
			if skills[i].Key == candidate.Key && skills[i].Root == candidate.Root {
				skills[i].Enabled = true
				exists = true
				break
			}
		}
		if !exists {
			skills = append(skills, *candidate)
		}
		row.SkillsJSON = mustJSON(skills, "[]")
		return tx.Save(&row).Error
	})
	return slices.Clone(skills), slices.Clone(runtimeSkills), err
}

// ============================================================================
// Contacts & Knowledge
// ============================================================================

func (s *PostgresStore) loadContactsRow(tx *gorm.DB, actorID string, forUpdate bool) (userContactsRow, bool, error) {
	q := tx
	if forUpdate {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	var row userContactsRow
	err := q.Where("user_id = ?", actorID).First(&row).Error
	if err == nil {
		return row, true, nil
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return userContactsRow{
			UserID:               actorID,
			FriendsJSON:          "[]",
			FriendRequestsJSON:   "[]",
			GroupInvitationsJSON: "[]",
		}, false, nil
	}
	return userContactsRow{}, false, err
}

func (s *PostgresStore) ListContacts(ctx context.Context, _ string, actorID string) (model.ContactsBundle, error) {
	row, found, err := s.loadContactsRow(s.db.WithContext(ctx), actorID, false)
	if err != nil {
		return model.ContactsBundle{}, err
	}
	if !found {
		return model.ContactsBundle{}, nil
	}
	return row.toModel(), nil
}

func (s *PostgresStore) RespondFriendRequest(ctx context.Context, _ string, actorID, requestID string, accept bool) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, found, err := s.loadContactsRow(tx, actorID, true)
		if err != nil {
			return err
		}
		if !found {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "好友申请不存在")
		}
		bundle := row.toModel()
		idx := -1
		for i, r := range bundle.FriendRequests {
			if r.ID == requestID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "好友申请不存在")
		}
		req := bundle.FriendRequests[idx]
		bundle.FriendRequests = slices.Delete(slices.Clone(bundle.FriendRequests), idx, idx+1)
		if accept {
			exists := false
			for _, f := range bundle.Friends {
				if f.ID == req.From.ID {
					exists = true
					break
				}
			}
			if !exists {
				bundle.Friends = append(bundle.Friends, req.From)
			}
		}
		row.FriendsJSON = mustJSON(bundle.Friends, "[]")
		row.FriendRequestsJSON = mustJSON(bundle.FriendRequests, "[]")
		return tx.Save(&row).Error
	})
}

func (s *PostgresStore) RespondGroupInvitation(ctx context.Context, workspaceID, actorID, invitationID string, accept bool) (*model.ChatGroup, error) {
	var created *model.ChatGroup
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		targetWSID := workspaceID
		if isGlobalScope(targetWSID) {
			targetWSID = "ws-default"
		}
		ws, err := s.ensureWorkspace(tx, targetWSID)
		if err != nil {
			return err
		}
		row, found, err := s.loadContactsRow(tx, actorID, true)
		if err != nil {
			return err
		}
		if !found {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "群邀请不存在")
		}
		bundle := row.toModel()
		idx := -1
		for i, inv := range bundle.GroupInvitations {
			if inv.ID == invitationID {
				idx = i
				break
			}
		}
		if idx < 0 {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "群邀请不存在")
		}
		inv := bundle.GroupInvitations[idx]
		bundle.GroupInvitations = slices.Delete(slices.Clone(bundle.GroupInvitations), idx, idx+1)
		row.GroupInvitationsJSON = mustJSON(bundle.GroupInvitations, "[]")
		if err := tx.Save(&row).Error; err != nil {
			return err
		}
		if !accept {
			return nil
		}
		actor, err := s.ensureUser(tx, actorID)
		if err != nil {
			return err
		}
		members := append([]model.Sender{model.SenderFromHuman(actor.toModel(true), actor.ID)}, inv.GroupMembers...)
		now := nowISO()
		g := model.ChatGroup{
			ID:          "grp-" + shortID(),
			WorkspaceID: ws.ID,
			Name:        inv.GroupName,
			Topic:       inv.GroupTopic,
			Category:    "工作协作",
			Members:     members,
			Visibility:  "private",
			CreatedAt:   now,
			OwnerID:     actor.ID,
			Collab:      &model.GroupCollabConfig{Mode: "none"},
			UpdatedAt:   now,
		}
		grow := groupRowFromModel(g)
		if err := tx.Create(&grow).Error; err != nil {
			return err
		}
		cp := cloneGroup(g, actorID)
		created = &cp
		return nil
	})
	return created, err
}

func (s *PostgresStore) ListKnowledgeFiles(ctx context.Context, workspaceID, groupID, viewerID string) ([]model.KnowledgeFile, error) {
	tx := s.db.WithContext(ctx)
	grp, err := s.resolveGroup(tx, workspaceID, groupID, false)
	if err != nil {
		return nil, err
	}
	if err := s.requireGroupAccessTx(tx, grp, viewerID, groupAccessRead); err != nil {
		return nil, err
	}
	var rows []knowledgeFileRow
	if err := tx.Where("group_id = ?", groupID).Order("uploaded_at DESC, id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.KnowledgeFile, len(rows))
	for i, r := range rows {
		out[i] = r.toModel(viewerID)
	}
	return out, nil
}

func (s *PostgresStore) AddKnowledgeFile(ctx context.Context, workspaceID, groupID, actorID, name string, bytes int64, mimeType, url string) (model.KnowledgeFile, error) {
	var out model.KnowledgeFile
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		grp, err := s.resolveGroup(tx, workspaceID, groupID, false)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, grp, actorID, groupAccessMember); err != nil {
			return err
		}
		actor, err := s.ensureUser(tx, actorID)
		if err != nil {
			return err
		}
		file := model.KnowledgeFile{
			ID:         "kb-" + shortID(),
			GroupID:    grp.ID,
			Name:       name,
			Bytes:      bytes,
			MimeType:   mimeType,
			UploadedBy: model.SenderFromHuman(actor.toModel(true), actor.ID),
			UploadedAt: nowISO(),
			URL:        url,
		}
		frow := knowledgeFileRowFromModel(grp.WorkspaceID, file)
		if err := tx.Create(&frow).Error; err != nil {
			return err
		}
		out = file
		return nil
	})
	return out, err
}

func (s *PostgresStore) DeleteKnowledgeFile(ctx context.Context, workspaceID, groupID, fileID, actorID string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		grp, err := s.resolveGroup(tx, workspaceID, groupID, false)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, grp, actorID, groupAccessMember); err != nil {
			return err
		}
		res := tx.Where("id = ? AND group_id = ?", fileID, grp.ID).Delete(&knowledgeFileRow{})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "知识库文件不存在")
		}
		return nil
	})
}
