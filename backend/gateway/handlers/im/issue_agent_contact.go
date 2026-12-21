package im

import (
	"context"
	"log/slog"
	"net/http"
	"strings"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/pkg/errno"
	applog "chatbot/backend/pkg/log"
	"chatbot/backend/pkg/response"
	imdao "chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/model"
	"github.com/cloudwego/hertz/pkg/app"
)

// ============================================================================
// Team Issues & Customizable Status Catalog
// ============================================================================

func (h *Handler) ListIssueStatuses(ctx context.Context, c *app.RequestContext) {
	includeArchived := strings.EqualFold(c.Query("includeArchived"), "true")
	resp, err := h.client.ListIssueStatuses(ctx, &im.ListIssueStatusesRequest{
		WorkspaceId:     workspaceID(c),
		IncludeArchived: includeArchived,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.FromIssueStatuses(resp.GetStatuses()))
}

type createIssueStatusBody struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Category    string `json:"category"`
	Color       string `json:"color"`
	Icon        string `json:"icon"`
}

func (h *Handler) CreateIssueStatus(ctx context.Context, c *app.RequestContext) {
	var body createIssueStatusBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := workspaceID(c)
	resp, err := h.client.CreateIssueStatus(ctx, &im.CreateIssueStatusRequest{
		WorkspaceId: wsID,
		Key:         body.Key,
		Name:        body.Name,
		Description: body.Description,
		Category:    body.Category,
		Color:       body.Color,
		Icon:        body.Icon,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	h.broadcastStatuses(ctx, wsID)
	response.Success(c, dto.FromIssueStatus(resp))
}

type updateIssueStatusBody struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	Color       *string `json:"color"`
	Icon        *string `json:"icon"`
	Position    *int32  `json:"position"`
	Archived    *bool   `json:"archived"`
}

func (h *Handler) UpdateIssueStatus(ctx context.Context, c *app.RequestContext) {
	var body updateIssueStatusBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := workspaceID(c)
	resp, err := h.client.UpdateIssueStatus(ctx, &im.UpdateIssueStatusRequest{
		WorkspaceId: wsID,
		StatusId:    c.Param("id"),
		Name:        body.Name,
		Description: body.Description,
		Color:       body.Color,
		Icon:        body.Icon,
		Position:    body.Position,
		Archived:    body.Archived,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	h.broadcastStatuses(ctx, wsID)
	response.Success(c, dto.FromIssueStatus(resp))
}

type reorderIssueStatusesBody struct {
	StatusIDs []string `json:"statusIds"`
}

func (h *Handler) ReorderIssueStatuses(ctx context.Context, c *app.RequestContext) {
	var body reorderIssueStatusesBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := workspaceID(c)
	resp, err := h.client.ReorderIssueStatuses(ctx, &im.ReorderIssueStatusesRequest{
		WorkspaceId: wsID,
		StatusIds:   body.StatusIDs,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	statuses := dto.FromIssueStatuses(resp.GetStatuses())
	h.hub.Publish(wsID, "issue.statuses.updated", map[string]any{
		"type":     "issue.statuses.updated",
		"statuses": statuses,
	})
	response.Success(c, statuses)
}

type deleteIssueStatusBody struct {
	FallbackStatusKey string `json:"fallbackStatusKey"`
}

func (h *Handler) DeleteIssueStatus(ctx context.Context, c *app.RequestContext) {
	var body deleteIssueStatusBody
	if err := bindOptionalJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	fallback := strings.TrimSpace(body.FallbackStatusKey)
	if fallback == "" {
		fallback = strings.TrimSpace(c.Query("fallbackStatusKey"))
	}
	wsID := workspaceID(c)
	if err := h.client.DeleteIssueStatus(ctx, &im.DeleteIssueStatusRequest{
		WorkspaceId:       wsID,
		StatusId:          c.Param("id"),
		FallbackStatusKey: fallback,
	}); err != nil {
		response.Reply(c, nil, err)
		return
	}
	h.broadcastStatuses(ctx, wsID)
	response.Success(c, map[string]any{"deleted": true})
}

func (h *Handler) broadcastStatuses(ctx context.Context, wsID string) {
	if resp, err := h.client.ListIssueStatuses(ctx, &im.ListIssueStatusesRequest{WorkspaceId: wsID}); err == nil {
		h.hub.Publish(wsID, "issue.statuses.updated", map[string]any{
			"type":     "issue.statuses.updated",
			"statuses": dto.FromIssueStatuses(resp.GetStatuses()),
		})
	}
}

func (h *Handler) ListIssues(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.ListIssues(ctx, &im.ListIssuesRequest{WorkspaceId: workspaceID(c)})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	issues := resp.GetIssues()
	out := make([]dto.TeamIssue, len(issues))
	issueIDs := make([]string, 0, len(issues))
	for i, issue := range issues {
		out[i] = dto.FromIssue(issue)
		if out[i].ID != "" {
			issueIDs = append(issueIDs, out[i].ID)
		}
	}
	if len(issueIDs) > 0 {
		workdirs, wErr := h.getIssueWorkdirStore().GetWorkdirsByIssueIDs(ctx, issueIDs)
		if wErr != nil {
			slog.Warn("批量加载任务执行目录失败", "count", len(issueIDs), "error", wErr)
		} else if len(workdirs) > 0 {
			for i := range out {
				out[i].Workdir = workdirs[out[i].ID]
			}
		}
	}
	response.Success(c, out)
}

type createIssueBody struct {
	Title       string                 `json:"title"`
	Description string                 `json:"description"`
	Status      string                 `json:"status"`
	Priority    string                 `json:"priority"`
	AssigneeIDs []string               `json:"assigneeIds"`
	Collab      *dto.GroupCollabConfig `json:"collab"`
	Workdir     string                 `json:"workdir"`
}

func (h *Handler) CreateIssue(ctx context.Context, c *app.RequestContext) {
	var body createIssueBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	workdir, err := imdao.ValidateIssueWorkdir(body.Workdir)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := workspaceID(c)
	resp, err := h.client.CreateIssue(ctx, &im.CreateIssueRequest{
		WorkspaceId: wsID,
		Title:       body.Title,
		Description: body.Description,
		Status:      body.Status,
		Priority:    body.Priority,
		AssigneeIds: body.AssigneeIDs,
		Collab:      dto.ToThriftCollab(body.Collab),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	out := dto.CreateIssueResponse{
		Issue:          dto.FromIssue(resp.Issue),
		Group:          dto.FromGroup(resp.Group),
		OpeningMessage: dto.FromMessage(resp.OpeningMessage),
	}
	uid := actorID(c)
	if workdir != "" {
		effectiveWS := out.Issue.WorkspaceID
		if effectiveWS == "" {
			effectiveWS = wsID
		}
		if err := h.getIssueWorkdirStore().SetIssueWorkdir(ctx, out.Issue.ID, out.Group.ID, effectiveWS, workdir, uid); err != nil {
			response.Reply(c, nil, err)
			return
		}
		out.Issue.Workdir = workdir
	}
	h.applyLivePresenceToGroup(&out.Group)
	broadcastGroup := sanitizeGroupForBroadcast(out.Group)
	h.hub.Publish(wsID, "issue.created", map[string]any{
		"type":  "issue.created",
		"issue": out.Issue,
		"group": broadcastGroup,
	})
	h.publishGroupEvent(&out.Group, wsID, "group.updated", map[string]any{
		"type":        "group.updated",
		"workspaceId": out.Group.WorkspaceID,
		"group":       broadcastGroup,
	})
	h.publishGroupEvent(&out.Group, wsID, "message.created", map[string]any{
		"type":        "message.created",
		"workspaceId": out.Group.WorkspaceID,
		"groupId":     out.Group.ID,
		"message":     sanitizeMessageForBroadcast(out.OpeningMessage),
	})
	h.responder.TriggerForIssue(wsID, uid, applog.RequestID(ctx), out.Group, out.Issue, out.OpeningMessage)
	response.Success(c, out)
}

type updateIssueBody struct {
	Title       *string   `json:"title"`
	Description *string   `json:"description"`
	Status      *string   `json:"status"`
	Priority    *string   `json:"priority"`
	AssigneeIDs *[]string `json:"assigneeIds"`
	Workdir     *string   `json:"workdir"`
}

func (h *Handler) UpdateIssue(ctx context.Context, c *app.RequestContext) {
	var body updateIssueBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	var cleanedWorkdir string
	if body.Workdir != nil {
		var err error
		cleanedWorkdir, err = imdao.ValidateIssueWorkdir(*body.Workdir)
		if err != nil {
			response.Reply(c, nil, err)
			return
		}
	}
	wsID := workspaceID(c)
	req := &im.UpdateIssueRequest{
		WorkspaceId: wsID,
		IssueId:     c.Param("id"),
		Title:       body.Title,
		Description: body.Description,
		Status:      body.Status,
		Priority:    body.Priority,
	}
	if body.AssigneeIDs != nil {
		if *body.AssigneeIDs == nil {
			req.AssigneeIds = []string{}
		} else {
			req.AssigneeIds = *body.AssigneeIDs
		}
	}
	resp, err := h.client.UpdateIssue(ctx, req)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	out := dto.UpdateIssueResponse{Issue: dto.FromIssue(resp.Issue)}
	if body.Workdir != nil {
		effectiveWS := out.Issue.WorkspaceID
		if effectiveWS == "" {
			effectiveWS = wsID
		}
		if err := h.getIssueWorkdirStore().SetIssueWorkdir(ctx, out.Issue.ID, out.Issue.GroupID, effectiveWS, cleanedWorkdir, actorID(c)); err != nil {
			response.Reply(c, nil, err)
			return
		}
		out.Issue.Workdir = cleanedWorkdir
	} else if out.Issue.ID != "" {
		workdirs, wErr := h.getIssueWorkdirStore().GetWorkdirsByIssueIDs(ctx, []string{out.Issue.ID})
		if wErr != nil {
			slog.Warn("查询任务执行目录失败", "issue_id", out.Issue.ID, "error", wErr)
		} else {
			out.Issue.Workdir = workdirs[out.Issue.ID]
		}
	}
	var updatedGroup *dto.ChatGroup
	if out.Issue.GroupID != "" {
		if groupResp, gErr := h.client.GetGroup(ctx, &im.GetGroupRequest{WorkspaceId: "all", GroupId: out.Issue.GroupID}); gErr == nil && groupResp != nil {
			g := dto.FromGroup(groupResp)
			h.applyLivePresenceToGroup(&g)
			updatedGroup = &g
		}
	}
	if resp.SystemMessage != nil {
		m := dto.FromMessage(resp.SystemMessage)
		out.SystemMessage = &m
		broadcastMsg := sanitizeMessageForBroadcast(m)
		g := updatedGroup
		if g == nil && m.GroupID != "" {
			if groupResp, gErr := h.client.GetGroup(ctx, &im.GetGroupRequest{WorkspaceId: "all", GroupId: m.GroupID}); gErr == nil && groupResp != nil {
				fetched := dto.FromGroup(groupResp)
				h.applyLivePresenceToGroup(&fetched)
				g = &fetched
				updatedGroup = g
			}
		}
		if g != nil {
			h.publishGroupEvent(g, wsID, "message.created", map[string]any{
				"type":        "message.created",
				"workspaceId": g.WorkspaceID,
				"groupId":     m.GroupID,
				"message":     broadcastMsg,
			})
		}
	}
	if updatedGroup != nil {
		h.publishGroupEvent(updatedGroup, wsID, "group.updated", map[string]any{
			"type":        "group.updated",
			"workspaceId": updatedGroup.WorkspaceID,
			"group":       sanitizeGroupForBroadcast(*updatedGroup),
		})
	}
	h.hub.Publish(wsID, "issue.updated", map[string]any{
		"type":  "issue.updated",
		"issue": out.Issue,
	})
	if out.SystemMessage != nil && updatedGroup != nil && h.responder != nil {
		uid := actorID(c)
		if sse.IsIssueAutoStartStatus(out.Issue.Status) {
			h.responder.TriggerForIssueStatusChange(wsID, uid, applog.RequestID(ctx), *updatedGroup, out.Issue, *out.SystemMessage)
		} else if h.isIssueCancelStatus(ctx, wsID, out.Issue.Status) {
			h.responder.CancelByActor(updatedGroup.ID, uid)
		}
	}
	response.Success(c, out)
}

func (h *Handler) isIssueCancelStatus(ctx context.Context, wsID, statusKey string) bool {
	key := strings.ToLower(strings.TrimSpace(statusKey))
	if key == "" {
		return false
	}
	if resp, err := h.client.ListIssueStatuses(ctx, &im.ListIssueStatusesRequest{WorkspaceId: wsID}); err == nil && resp != nil {
		for _, st := range resp.GetStatuses() {
			if st != nil && strings.EqualFold(strings.TrimSpace(st.Key), key) {
				cat := strings.ToLower(strings.TrimSpace(st.Category))
				return cat == "unstarted" || cat == "closed"
			}
		}
	}
	return key == "todo" || key == "backlog" || key == "cancelled"
}

func (h *Handler) DeleteIssue(ctx context.Context, c *app.RequestContext) {
	issueID := c.Param("id")
	wsID := workspaceID(c)
	groupID := ""
	if listResp, lErr := h.client.ListIssues(ctx, &im.ListIssuesRequest{WorkspaceId: wsID}); lErr == nil && listResp != nil {
		for _, item := range listResp.GetIssues() {
			if item != nil && item.Id == issueID {
				groupID = strings.TrimSpace(item.GroupId)
				break
			}
		}
	}
	if err := h.client.DeleteIssue(ctx, &im.DeleteIssueRequest{
		WorkspaceId: wsID,
		IssueId:     issueID,
	}); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.getIssueWorkdirStore().DeleteByIssueID(ctx, issueID); err != nil {
		slog.Warn("删除任务执行目录绑定失败", "issue_id", issueID, "error", err)
	}
	h.hub.Publish(wsID, "issue.deleted", map[string]any{
		"type":        "issue.deleted",
		"workspaceId": wsID,
		"issueId":     issueID,
		"groupId":     groupID,
	})
	response.Success(c, map[string]any{"deleted": true})
}

// ============================================================================
// Agents, Config & Three-Root Skills
// ============================================================================

func filterEnabledDTOSkills(skills []dto.SkillEntry) []dto.SkillEntry {
	out := make([]dto.SkillEntry, 0, len(skills))
	for _, sk := range skills {
		if sk.Enabled {
			out = append(out, sk)
		}
	}
	return out
}

func redactAgentForBroadcast(ag dto.AgentSender) dto.AgentSender {
	ag.MCPConfigJSON = ""
	ag.MCPConfigRedacted = true
	ag.CustomArgs = nil
	ag.Workdir = ""
	ag.RuntimeID = ""
	ag.Skills = filterEnabledDTOSkills(ag.Skills)
	ag.RuntimeSkills = filterEnabledDTOSkills(ag.RuntimeSkills)
	return ag
}

func (h *Handler) publishAgentUpdated(ag dto.AgentSender, extraWS ...string) {
	h.applyLivePresenceToAgent(&ag)
	redacted := redactAgentForBroadcast(ag)
	targets := make([]string, 0, len(redacted.MountedWorkspaceIDs)+len(extraWS)+1)
	targets = append(targets, redacted.MountedWorkspaceIDs...)
	for _, ws := range extraWS {
		if !isGlobalScopeParam(ws) {
			targets = append(targets, ws)
		}
	}
	if len(targets) == 0 && redacted.WorkspaceID != "" {
		targets = append(targets, redacted.WorkspaceID)
	}
	h.hub.PublishMany(targets, "agent.updated", map[string]any{"type": "agent.updated", "agent": redacted})
}

func (h *Handler) hydrateAgentWorkdir(ctx context.Context, ag *dto.AgentSender, viewerUserID string) {
	if h == nil || ag == nil || strings.TrimSpace(ag.ID) == "" {
		return
	}
	if strings.TrimSpace(ag.OwnerID) != "" && strings.TrimSpace(viewerUserID) != strings.TrimSpace(ag.OwnerID) {
		ag.Workdir = ""
		ag.RuntimeID = ""
		return
	}
	dir, err := h.getAgentWorkdirStore().GetWorkdirByAgentID(ctx, ag.ID)
	if err != nil {
		slog.Warn("查询 Agent 执行目录失败", "agent_id", ag.ID, "error", err)
		return
	}
	ag.Workdir = dir
}

func (h *Handler) ListAgents(ctx context.Context, c *app.RequestContext) {
	uid := strings.TrimSpace(actorID(c))
	resp, err := h.client.ListAgents(ctx, &im.ListAgentsRequest{WorkspaceId: scopedWorkspaceID(c)})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	agents := resp.GetAgents()
	out := make([]dto.AgentSender, len(agents))
	ownAgentIDs := make([]string, 0, len(agents))
	for i, a := range agents {
		ag := dto.FromAgent(a)
		h.applyLivePresenceToAgent(&ag)
		isOwner := uid != "" && strings.TrimSpace(ag.OwnerID) == uid
		if !isOwner {
			ag.Workdir = ""
			ag.RuntimeID = ""
		} else if ag.ID != "" {
			ownAgentIDs = append(ownAgentIDs, ag.ID)
		}
		out[i] = ag
	}
	if len(ownAgentIDs) > 0 {
		workdirs, wErr := h.getAgentWorkdirStore().GetWorkdirsByAgentIDs(ctx, ownAgentIDs)
		if wErr != nil {
			slog.Warn("批量加载 Agent 执行目录失败", "count", len(ownAgentIDs), "error", wErr)
		} else if len(workdirs) > 0 {
			for i := range out {
				if uid != "" && strings.TrimSpace(out[i].OwnerID) == uid {
					out[i].Workdir = workdirs[out[i].ID]
				}
			}
		}
	}
	response.Success(c, out)
}

func (h *Handler) MountAgentToWorkspace(ctx context.Context, c *app.RequestContext) {
	wsID := c.Param("id")
	agentID := c.Param("agentId")
	resp, err := h.client.MountAgentToWorkspace(ctx, &im.MountAgentRequest{
		WorkspaceId: wsID,
		AgentId:     agentID,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	ag := dto.FromAgent(resp)
	h.hydrateAgentWorkdir(ctx, &ag, actorID(c))
	h.applyLivePresenceToAgent(&ag)
	h.publishAgentUpdated(ag, wsID)
	response.Success(c, ag)
}

func (h *Handler) UnmountAgentFromWorkspace(ctx context.Context, c *app.RequestContext) {
	wsID := c.Param("id")
	agentID := c.Param("agentId")
	resp, err := h.client.UnmountAgentFromWorkspace(ctx, &im.UnmountAgentRequest{
		WorkspaceId: wsID,
		AgentId:     agentID,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	ag := dto.FromAgent(resp)
	h.hydrateAgentWorkdir(ctx, &ag, actorID(c))
	h.applyLivePresenceToAgent(&ag)
	h.publishAgentUpdated(ag, wsID)
	response.Success(c, ag)
}

type updateAgentBody struct {
	Name                 *string `json:"name"`
	Avatar               *string `json:"avatar"`
	Intro                *string `json:"intro"`
	AcceptFriendRequests *bool   `json:"acceptFriendRequests"`
}

func (h *Handler) UpdateAgent(ctx context.Context, c *app.RequestContext) {
	var body updateAgentBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := scopedWorkspaceID(c)
	resp, err := h.client.UpdateAgent(ctx, &im.UpdateAgentRequest{
		WorkspaceId:          wsID,
		AgentId:              c.Param("id"),
		Name:                 body.Name,
		Avatar:               body.Avatar,
		Intro:                body.Intro,
		AcceptFriendRequests: body.AcceptFriendRequests,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	ag := dto.FromAgent(resp)
	h.hydrateAgentWorkdir(ctx, &ag, actorID(c))
	h.applyLivePresenceToAgent(&ag)
	h.publishAgentUpdated(ag, wsID)
	response.Success(c, ag)
}

type updateAgentConfigBody struct {
	Instructions          *string                    `json:"instructions"`
	ConversationStarters  *[]dto.ConversationStarter `json:"conversationStarters"`
	RuntimeID             *string                    `json:"runtimeId"`
	Model                 *string                    `json:"model"`
	ThinkingLevel         *string                    `json:"thinkingLevel"`
	Workdir               *string                    `json:"workdir"`
	MaxConcurrentTasks    *int32                     `json:"maxConcurrentTasks"`
	CustomArgs            *[]string                  `json:"customArgs"`
	MCPConfigJSON         *string                    `json:"mcpConfigJson"`
	PermissionMode        *string                    `json:"permissionMode"`
	InvocationTargets     *[]dto.InvocationTarget    `json:"invocationTargets"`
	ToolDetailsVisibility *string                    `json:"toolDetailsVisibility"`
	Archived              *bool                      `json:"archived"`
}

func (h *Handler) UpdateAgentConfig(ctx context.Context, c *app.RequestContext) {
	var body updateAgentConfigBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	var cleanedWorkdir string
	if body.Workdir != nil {
		var err error
		cleanedWorkdir, err = imdao.ValidateIssueWorkdir(*body.Workdir)
		if err != nil {
			response.Reply(c, nil, err)
			return
		}
	}
	uid := actorID(c)
	rebindRuntimeID := ""
	if body.RuntimeID != nil {
		rt := strings.TrimSpace(*body.RuntimeID)
		body.RuntimeID = &rt
		if rt != "" {
			if h.daemonHub != nil {
				if owner, ok := h.daemonHub.RuntimeOwner(rt); ok && owner != uid {
					response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "无权绑定其他用户的本地 Runtime"))
					return
				}
			}
			rebindRuntimeID = rt
		}
	}
	wsID := scopedWorkspaceID(c)
	req := &im.UpdateAgentConfigRequest{
		WorkspaceId:           wsID,
		AgentId:               c.Param("id"),
		Instructions:          body.Instructions,
		RuntimeId:             body.RuntimeID,
		Model:                 body.Model,
		ThinkingLevel:         body.ThinkingLevel,
		MaxConcurrentTasks:    body.MaxConcurrentTasks,
		McpConfigJson:         body.MCPConfigJSON,
		PermissionMode:        body.PermissionMode,
		ToolDetailsVisibility: body.ToolDetailsVisibility,
		Archived:              body.Archived,
	}
	if body.ConversationStarters != nil {
		starters := make([]*im.ConversationStarter, len(*body.ConversationStarters))
		for i, s := range *body.ConversationStarters {
			starters[i] = &im.ConversationStarter{Label: s.Label, Prompt: s.Prompt}
		}
		req.ConversationStarters = starters
	}
	if body.CustomArgs != nil {
		req.CustomArgs_ = *body.CustomArgs
	}
	if body.InvocationTargets != nil {
		targets := make([]*im.InvocationTarget, len(*body.InvocationTargets))
		for i, t := range *body.InvocationTargets {
			targets[i] = &im.InvocationTarget{TargetType: t.TargetType, TargetId: t.TargetID}
		}
		req.InvocationTargets = targets
	}
	resp, err := h.client.UpdateAgentConfig(ctx, req)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	ag := dto.FromAgent(resp)
	if rebindRuntimeID != "" {
		owner := strings.TrimSpace(ag.OwnerID)
		if owner == "" {
			owner = uid
		}
		_ = h.getDaemonRuntimeStore().UpsertAgentBinding(ctx, imdao.AgentRuntimeBinding{
			AgentID:     ag.ID,
			OwnerUserID: owner,
			RuntimeID:   rebindRuntimeID,
			Platform:    ag.Platform,
			WorkspaceID: wsID,
		})
		if h.daemonHub != nil {
			h.daemonHub.BindAgentRuntime(ag.ID, owner, rebindRuntimeID, ag.Platform)
		}
	}
	if body.Workdir != nil {
		if err := h.getAgentWorkdirStore().SetAgentWorkdir(ctx, ag.ID, cleanedWorkdir, uid); err != nil {
			response.Reply(c, nil, err)
			return
		}
		ag.Workdir = cleanedWorkdir
	} else {
		h.hydrateAgentWorkdir(ctx, &ag, uid)
	}
	h.applyLivePresenceToAgent(&ag)
	h.publishAgentUpdated(ag, wsID)
	response.Success(c, ag)
}

func (h *Handler) GetAgentEnv(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.GetAgentEnv(ctx, &im.GetAgentEnvRequest{
		WorkspaceId: scopedWorkspaceID(c),
		AgentId:     c.Param("id"),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	env := resp.GetEnv()
	if env == nil {
		env = map[string]string{}
	}
	response.Success(c, map[string]any{"env": env})
}

type putAgentEnvBody struct {
	Env map[string]string `json:"env"`
}

func (h *Handler) PutAgentEnv(ctx context.Context, c *app.RequestContext) {
	var body putAgentEnvBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.PutAgentEnv(ctx, &im.PutAgentEnvRequest{
		WorkspaceId: scopedWorkspaceID(c),
		AgentId:     c.Param("id"),
		Env:         body.Env,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{"env": resp.GetEnv()})
}

type updateWakeModeBody struct {
	Kind            string `json:"kind"`
	IntervalMinutes int32  `json:"intervalMinutes"`
}

func (h *Handler) UpdateAgentWakeMode(ctx context.Context, c *app.RequestContext) {
	var body updateWakeModeBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := scopedWorkspaceID(c)
	resp, err := h.client.UpdateAgentWakeMode(ctx, &im.UpdateAgentWakeModeRequest{
		WorkspaceId:     wsID,
		AgentId:         c.Param("id"),
		Kind:            body.Kind,
		IntervalMinutes: body.IntervalMinutes,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	ag := dto.FromAgent(resp)
	if h.scheduler != nil {
		owner := strings.TrimSpace(ag.OwnerID)
		if owner == "" {
			owner = actorID(c)
		}
		wakeKind := body.Kind
		if ag.WakeMode != nil && strings.TrimSpace(ag.WakeMode.Kind) != "" {
			wakeKind = ag.WakeMode.Kind
		}
		h.scheduler.SyncAgentCheckinBaseline(ctx, owner, ag.ID, wakeKind)
	}
	h.hydrateAgentWorkdir(ctx, &ag, actorID(c))
	h.applyLivePresenceToAgent(&ag)
	h.publishAgentUpdated(ag, wsID)
	response.Success(c, ag)
}

type createAgentBody struct {
	Name         string `json:"name"`
	Platform     string `json:"platform"`
	RuntimeID    string `json:"runtimeId"`
	Intro        string `json:"intro"`
	Instructions string `json:"instructions"`
	Model        string `json:"model"`
	GroupID      string `json:"groupId"`
	Workdir      string `json:"workdir"`
}

func (h *Handler) CreateAgent(ctx context.Context, c *app.RequestContext) {
	var body createAgentBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || len([]rune(name)) > 60 {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "Agent 名称不能为空且不能超过 60 个字符"))
		return
	}
	platform := strings.ToLower(strings.TrimSpace(body.Platform))
	if platform == "" || len(platform) > 32 || len([]rune(platform)) > 32 {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "Agent 平台不能为空且不能超过 32 个字符"))
		return
	}
	workdir, err := imdao.ValidateIssueWorkdir(body.Workdir)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}

	uid := actorID(c)
	effectiveRuntimeID := strings.TrimSpace(body.RuntimeID)
	if effectiveRuntimeID == "" {
		if h.daemonHub != nil {
			if rt, ok := h.daemonHub.FindOnlineRuntimeForPlatform(uid, platform); ok {
				effectiveRuntimeID = rt
			}
		}
	} else if h.daemonHub != nil {
		if owner, ok := h.daemonHub.RuntimeOwner(effectiveRuntimeID); ok && owner != uid {
			response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "无权绑定其他用户的本地 Runtime"))
			return
		}
	}

	intro := strings.TrimSpace(body.Intro)
	instructions := strings.TrimSpace(body.Instructions)
	modelName := strings.TrimSpace(body.Model)
	groupID := strings.TrimSpace(body.GroupID)

	req := &im.CreateAgentRequest{
		Name:         name,
		Platform:     platform,
		RuntimeId:    &effectiveRuntimeID,
		Intro:        &intro,
		Instructions: &instructions,
		Model:        &modelName,
		GroupId:      &groupID,
	}
	resp, err := h.client.CreateAgent(ctx, req)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}

	ag := dto.FromAgent(resp)
	if workdir != "" {
		if err := h.getAgentWorkdirStore().SetAgentWorkdir(ctx, ag.ID, workdir, uid); err != nil {
			response.Reply(c, nil, err)
			return
		}
		ag.Workdir = workdir
	}
	if effectiveRuntimeID != "" {
		_ = h.getDaemonRuntimeStore().UpsertAgentBinding(ctx, imdao.AgentRuntimeBinding{
			AgentID:     ag.ID,
			OwnerUserID: uid,
			RuntimeID:   effectiveRuntimeID,
			Platform:    ag.Platform,
			WorkspaceID: scopedWorkspaceID(c),
		})
		if h.daemonHub != nil {
			h.daemonHub.BindAgentRuntime(ag.ID, uid, effectiveRuntimeID, ag.Platform)
		}
	}
	h.applyLivePresenceToAgent(&ag)
	h.publishAgentUpdated(ag)

	if groupID != "" && h.hub != nil {
		if groupResp, gErr := h.client.GetGroup(ctx, &im.GetGroupRequest{WorkspaceId: "all", GroupId: groupID}); gErr == nil {
			g := dto.FromGroup(groupResp)
			h.applyLivePresenceToGroup(&g)
			h.publishGroupEvent(&g, g.WorkspaceID, "group.updated", map[string]any{
				"type":        "group.updated",
				"workspaceId": g.WorkspaceID,
				"group":       sanitizeGroupForBroadcast(g),
			})
		}
	}

	response.Success(c, ag)
}

func (h *Handler) ListWorkspaceSkills(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.ListWorkspaceSkills(ctx, &im.ListWorkspaceSkillsRequest{
		WorkspaceId: workspaceID(c),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.FromSkills(resp.GetSkills()))
}

func (h *Handler) ListAgentSkills(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.ListAgentSkills(ctx, &im.ListAgentSkillsRequest{
		WorkspaceId: scopedWorkspaceID(c),
		AgentId:     c.Param("id"),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.SkillsResponse{
		Skills:        dto.FromSkills(resp.GetSkills()),
		RuntimeSkills: dto.FromSkills(resp.GetRuntimeSkills()),
	})
}

func (h *Handler) SyncAgentSkills(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.SyncAgentSkills(ctx, &im.SyncAgentSkillsRequest{
		WorkspaceId: scopedWorkspaceID(c),
		AgentId:     c.Param("id"),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.SkillsResponse{
		Skills:        dto.FromSkills(resp.GetSkills()),
		RuntimeSkills: dto.FromSkills(resp.GetRuntimeSkills()),
	})
}

type toggleSkillBody struct {
	SkillKey string `json:"skillKey"`
	Root     string `json:"root"`
	Enabled  bool   `json:"enabled"`
}

func (h *Handler) ToggleAgentSkill(ctx context.Context, c *app.RequestContext) {
	var body toggleSkillBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.ToggleAgentSkill(ctx, &im.ToggleAgentSkillRequest{
		WorkspaceId: scopedWorkspaceID(c),
		AgentId:     c.Param("id"),
		SkillKey:    body.SkillKey,
		Root:        body.Root,
		Enabled:     body.Enabled,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.SkillsResponse{
		Skills:        dto.FromSkills(resp.GetSkills()),
		RuntimeSkills: dto.FromSkills(resp.GetRuntimeSkills()),
	})
}

type importSkillBody struct {
	SkillKey string `json:"skillKey"`
	Root     string `json:"root"`
}

func (h *Handler) ImportAgentSkill(ctx context.Context, c *app.RequestContext) {
	var body importSkillBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.ImportAgentSkill(ctx, &im.ImportAgentSkillRequest{
		WorkspaceId: scopedWorkspaceID(c),
		AgentId:     c.Param("id"),
		SkillKey:    body.SkillKey,
		Root:        body.Root,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.SkillsResponse{
		Skills:        dto.FromSkills(resp.GetSkills()),
		RuntimeSkills: dto.FromSkills(resp.GetRuntimeSkills()),
	})
}

// ============================================================================
// Contacts & Knowledge
// ============================================================================

func (h *Handler) senderFromModel(s model.Sender) dto.Sender {
	var wm *dto.WakeMode
	if s.WakeModeKind != "" {
		wm = &dto.WakeMode{Kind: s.WakeModeKind, IntervalMinutes: s.WakeIntervalMinutes}
	}
	out := dto.Sender{
		Kind:                 s.Kind,
		ID:                   s.ID,
		Name:                 s.Name,
		Avatar:               s.Avatar,
		IsSelf:               s.IsSelf,
		Intro:                s.Intro,
		AcceptFriendRequests: s.AcceptFriendRequests,
		CardCode:             s.CardCode,
		Platform:             s.Platform,
		Badge:                s.Badge,
		WakeState:            s.WakeState,
		WakeMode:             wm,
		OwnerID:              s.OwnerID,
		OwnerName:            s.OwnerName,
	}
	h.applyLivePresenceToSender(&out)
	return out
}

func (h *Handler) sendersFromModel(list []model.Sender) []dto.Sender {
	out := make([]dto.Sender, len(list))
	for i, s := range list {
		out[i] = h.senderFromModel(s)
	}
	return out
}

func (h *Handler) friendRequestFromModel(r model.FriendRequest) dto.FriendRequest {
	return dto.FriendRequest{
		ID:        r.ID,
		From:      h.senderFromModel(r.From),
		To:        h.senderFromModel(r.To),
		Note:      r.Note,
		CreatedAt: r.CreatedAt,
	}
}

func (h *Handler) friendRequestsFromModel(list []model.FriendRequest) []dto.FriendRequest {
	out := make([]dto.FriendRequest, len(list))
	for i, r := range list {
		out[i] = h.friendRequestFromModel(r)
	}
	return out
}

func (h *Handler) convertGroupInvitations(list []*im.GroupInvitation) []dto.GroupInvitation {
	invs := make([]dto.GroupInvitation, len(list))
	for i, inv := range list {
		if inv == nil {
			continue
		}
		inviters := dto.FromSenders(inv.Inviters)
		for j := range inviters {
			h.applyLivePresenceToSender(&inviters[j])
		}
		members := dto.FromSenders(inv.GroupMembers)
		for j := range members {
			h.applyLivePresenceToSender(&members[j])
		}
		invs[i] = dto.GroupInvitation{
			ID:           inv.Id,
			Inviters:     inviters,
			GroupName:    inv.GroupName,
			GroupTopic:   inv.GroupTopic,
			GroupMembers: members,
			CreatedAt:    inv.CreatedAt,
		}
	}
	return invs
}

func sanitizeFriendRequestForBroadcast(r dto.FriendRequest) dto.FriendRequest {
	r.From.IsSelf = false
	r.To.IsSelf = false
	return r
}

func (h *Handler) publishContactsUpdated(affectedUserIDs []string, payload map[string]any) {
	if h == nil || h.hub == nil {
		return
	}
	topics := make([]string, 0, len(affectedUserIDs))
	for _, uid := range affectedUserIDs {
		if u := strings.TrimSpace(uid); u != "" {
			topics = append(topics, "user:"+u)
		}
	}
	if len(topics) == 0 {
		return
	}
	h.hub.PublishPrivate(topics, "contacts.updated", payload)
}

func (h *Handler) ListContacts(ctx context.Context, c *app.RequestContext) {
	if h.contactsStore != nil {
		overview, err := h.contactsStore.GetContactsOverview(ctx, actorID(c))
		if err != nil {
			response.Reply(c, nil, err)
			return
		}
		invs := []dto.GroupInvitation{}
		if h.client != nil {
			resp, err := h.client.ListContacts(ctx, &im.ListContactsRequest{WorkspaceId: scopedWorkspaceID(c)})
			if err != nil {
				response.Reply(c, nil, err)
				return
			}
			invs = h.convertGroupInvitations(resp.GetGroupInvitations())
		}
		friendsByMemberID := make(map[string][]dto.Sender, len(overview.FriendsByMemberID))
		for ownerID, list := range overview.FriendsByMemberID {
			friendsByMemberID[ownerID] = h.sendersFromModel(list)
		}
		response.Success(c, dto.ContactsBundle{
			Friends:                h.sendersFromModel(overview.Friends),
			FriendsByMemberID:      friendsByMemberID,
			FriendRequests:         h.friendRequestsFromModel(overview.FriendRequests),
			OutgoingFriendRequests: h.friendRequestsFromModel(overview.OutgoingFriendRequests),
			GroupInvitations:       invs,
		})
		return
	}

	resp, err := h.client.ListContacts(ctx, &im.ListContactsRequest{WorkspaceId: scopedWorkspaceID(c)})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	reqs := make([]dto.FriendRequest, len(resp.GetFriendRequests()))
	for i, r := range resp.GetFriendRequests() {
		from := dto.FromSender(r.FromSender)
		to := dto.FromSender(r.ToSender)
		h.applyLivePresenceToSender(&from)
		h.applyLivePresenceToSender(&to)
		reqs[i] = dto.FriendRequest{
			ID:        r.Id,
			From:      from,
			To:        to,
			Note:      r.Note,
			CreatedAt: r.CreatedAt,
		}
	}
	invs := h.convertGroupInvitations(resp.GetGroupInvitations())
	friends := dto.FromSenders(resp.GetFriends())
	for i := range friends {
		h.applyLivePresenceToSender(&friends[i])
	}
	response.Success(c, dto.ContactsBundle{
		Friends:          friends,
		FriendRequests:   reqs,
		GroupInvitations: invs,
	})
}

func (h *Handler) SearchContacts(ctx context.Context, c *app.RequestContext) {
	if h.contactsStore == nil {
		response.Reply(c, nil, errno.New(http.StatusNotImplemented, "NOT_IMPLEMENTED", "好友搜索功能未启用"))
		return
	}
	hits, err := h.contactsStore.SearchContacts(ctx, actorID(c), c.Query("forMemberId"), c.Query("q"))
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	out := make([]dto.ContactSearchResult, len(hits))
	for i, hit := range hits {
		out[i] = dto.ContactSearchResult{
			Sender:           h.senderFromModel(hit.Sender),
			Relation:         hit.Relation,
			PendingRequestID: hit.PendingRequestID,
		}
	}
	response.Success(c, out)
}

type sendFriendRequestBody struct {
	FromID string `json:"fromId"`
	ToID   string `json:"toId"`
	Query  string `json:"query"`
	Note   string `json:"note"`
}

func (h *Handler) SendFriendRequest(ctx context.Context, c *app.RequestContext) {
	if h.contactsStore == nil {
		response.Reply(c, nil, errno.New(http.StatusNotImplemented, "NOT_IMPLEMENTED", "好友申请功能未启用"))
		return
	}
	var body sendFriendRequestBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	res, err := h.contactsStore.SendFriendRequest(ctx, actorID(c), imdao.SendFriendRequestInput{
		FromID: body.FromID,
		ToID:   body.ToID,
		Query:  body.Query,
		Note:   body.Note,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	dtoReq := h.friendRequestFromModel(res.Request)
	reason := "friend_request_created"
	if res.AutoAccepted {
		reason = "friend_request_accepted"
	}
	h.publishContactsUpdated(res.AffectedUserIDs, map[string]any{
		"type":            "contacts.updated",
		"reason":          reason,
		"affectedUserIds": res.AffectedUserIDs,
		"request":         sanitizeFriendRequestForBroadcast(dtoReq),
	})
	response.Success(c, map[string]any{
		"request":      dtoReq,
		"autoAccepted": res.AutoAccepted,
	})
}

type respondInviteBody struct {
	Accept bool `json:"accept"`
}

func (h *Handler) RespondFriendRequest(ctx context.Context, c *app.RequestContext) {
	var body respondInviteBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if h.contactsStore != nil {
		res, err := h.contactsStore.RespondFriendRequestGraph(ctx, actorID(c), c.Param("id"), body.Accept)
		if err != nil {
			response.Reply(c, nil, err)
			return
		}
		dtoReq := h.friendRequestFromModel(res.Request)
		reason := "friend_request_ignored"
		if res.Accepted {
			reason = "friend_request_accepted"
		}
		h.publishContactsUpdated(res.AffectedUserIDs, map[string]any{
			"type":            "contacts.updated",
			"reason":          reason,
			"affectedUserIds": res.AffectedUserIDs,
			"request":         sanitizeFriendRequestForBroadcast(dtoReq),
		})
		response.Success(c, map[string]any{
			"handled":  true,
			"accepted": res.Accepted,
			"request":  dtoReq,
		})
		return
	}
	if err := h.client.RespondFriendRequest(ctx, &im.RespondFriendRequestRequest{
		WorkspaceId: scopedWorkspaceID(c),
		RequestId:   c.Param("id"),
		Accept:      body.Accept,
	}); err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{"handled": true})
}

func (h *Handler) RemoveFriend(ctx context.Context, c *app.RequestContext) {
	if h.contactsStore == nil {
		response.Reply(c, nil, errno.New(http.StatusNotImplemented, "NOT_IMPLEMENTED", "好友管理功能未启用"))
		return
	}
	res, err := h.contactsStore.RemoveFriend(ctx, actorID(c), c.Query("ownerId"), c.Param("friendId"))
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if res.Deleted {
		h.publishContactsUpdated(res.AffectedUserIDs, map[string]any{
			"type":            "contacts.updated",
			"reason":          "friend_removed",
			"affectedUserIds": res.AffectedUserIDs,
			"ownerId":         res.OwnerID,
			"friendId":        res.FriendID,
		})
	}
	response.Success(c, map[string]any{"deleted": true})
}

func (h *Handler) RespondGroupInvitation(ctx context.Context, c *app.RequestContext) {
	var body respondInviteBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := scopedWorkspaceID(c)
	resp, err := h.client.RespondGroupInvitation(ctx, &im.RespondGroupInvitationRequest{
		WorkspaceId:  wsID,
		InvitationId: c.Param("id"),
		Accept:       body.Accept,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	var group *dto.ChatGroup
	if resp.Group != nil {
		g := dto.FromGroup(resp.Group)
		h.applyLivePresenceToGroup(&g)
		group = &g
		h.publishGroupEvent(&g, g.WorkspaceID, "group.updated", map[string]any{
			"type":        "group.updated",
			"workspaceId": g.WorkspaceID,
			"group":       sanitizeGroupForBroadcast(g),
		})
	}
	response.Success(c, map[string]any{"group": group})
}

func (h *Handler) ListKnowledgeFiles(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.ListKnowledgeFiles(ctx, &im.ListKnowledgeFilesRequest{
		WorkspaceId: "all",
		GroupId:     c.Param("id"),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	out := make([]dto.KnowledgeFile, len(resp.GetFiles()))
	for i, f := range resp.GetFiles() {
		out[i] = dto.FromKnowledgeFile(f)
	}
	response.Success(c, out)
}

type addKnowledgeFileBody struct {
	Name     string `json:"name"`
	Bytes    int64  `json:"bytes"`
	MimeType string `json:"mimeType"`
	URL      string `json:"url"`
}

func (h *Handler) AddKnowledgeFile(ctx context.Context, c *app.RequestContext) {
	var body addKnowledgeFileBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.AddKnowledgeFile(ctx, &im.AddKnowledgeFileRequest{
		WorkspaceId: "all",
		GroupId:     c.Param("id"),
		Name:        body.Name,
		Bytes:       body.Bytes,
		MimeType:    body.MimeType,
		Url:         body.URL,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.FromKnowledgeFile(resp))
}

func (h *Handler) DeleteKnowledgeFile(ctx context.Context, c *app.RequestContext) {
	if err := h.client.DeleteKnowledgeFile(ctx, &im.DeleteKnowledgeFileRequest{
		WorkspaceId: "all",
		GroupId:     c.Param("id"),
		FileId:      c.Param("fileId"),
	}); err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{"deleted": true})
}
