package im

import (
	"context"
	"net/http"
	"strings"

	"chatbot/backend/gateway/dto"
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
	out := make([]dto.TeamIssue, len(resp.GetIssues()))
	for i, issue := range resp.GetIssues() {
		out[i] = dto.FromIssue(issue)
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
}

func (h *Handler) CreateIssue(ctx context.Context, c *app.RequestContext) {
	var body createIssueBody
	if err := bindJSON(c, &body); err != nil {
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
	h.responder.TriggerForIssue(wsID, actorID(c), applog.RequestID(ctx), out.Group, out.Issue, out.OpeningMessage)
	response.Success(c, out)
}

type updateIssueBody struct {
	Title       *string   `json:"title"`
	Description *string   `json:"description"`
	Status      *string   `json:"status"`
	Priority    *string   `json:"priority"`
	AssigneeIDs *[]string `json:"assigneeIds"`
}

func (h *Handler) UpdateIssue(ctx context.Context, c *app.RequestContext) {
	var body updateIssueBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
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
		req.AssigneeIds = *body.AssigneeIDs
	}
	resp, err := h.client.UpdateIssue(ctx, req)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	out := dto.UpdateIssueResponse{Issue: dto.FromIssue(resp.Issue)}
	if resp.SystemMessage != nil {
		m := dto.FromMessage(resp.SystemMessage)
		out.SystemMessage = &m
		broadcastMsg := sanitizeMessageForBroadcast(m)
		if groupResp, gErr := h.client.GetGroup(ctx, &im.GetGroupRequest{WorkspaceId: "all", GroupId: m.GroupID}); gErr == nil {
			g := dto.FromGroup(groupResp)
			h.publishGroupEvent(&g, wsID, "message.created", map[string]any{
				"type":        "message.created",
				"workspaceId": g.WorkspaceID,
				"groupId":     m.GroupID,
				"message":     broadcastMsg,
			})
		}
	}
	h.hub.Publish(wsID, "issue.updated", map[string]any{
		"type":  "issue.updated",
		"issue": out.Issue,
	})
	response.Success(c, out)
}

func (h *Handler) DeleteIssue(ctx context.Context, c *app.RequestContext) {
	if err := h.client.DeleteIssue(ctx, &im.DeleteIssueRequest{
		WorkspaceId: workspaceID(c),
		IssueId:     c.Param("id"),
	}); err != nil {
		response.Reply(c, nil, err)
		return
	}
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

func (h *Handler) ListAgents(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.ListAgents(ctx, &im.ListAgentsRequest{WorkspaceId: scopedWorkspaceID(c)})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	out := make([]dto.AgentSender, len(resp.GetAgents()))
	for i, a := range resp.GetAgents() {
		ag := dto.FromAgent(a)
		h.applyLivePresenceToAgent(&ag)
		out[i] = ag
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
	if effectiveRuntimeID != "" && h.daemonHub != nil {
		h.daemonHub.BindAgentRuntime(ag.ID, uid, effectiveRuntimeID, ag.Platform)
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
