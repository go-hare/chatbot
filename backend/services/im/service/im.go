package service

import (
	"context"

	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/model"
	"github.com/bytedance/gopkg/cloud/metainfo"
)

// ============================================================================
// Workspace
// ============================================================================

func (h *Handler) ListWorkspaces(ctx context.Context) (*im.ListWorkspacesResponse, error) {
	list, err := h.logic.ListWorkspaces(ctx, actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	out := make([]*im.Workspace, len(list))
	for i, w := range list {
		out[i] = toThriftWorkspace(w)
	}
	return &im.ListWorkspacesResponse{Workspaces: out}, nil
}

func (h *Handler) CreateWorkspace(ctx context.Context, req *im.CreateWorkspaceRequest) (*im.Workspace, error) {
	w, err := h.logic.CreateWorkspace(ctx, actorFromContext(ctx), req.GetName(), req.GetDescription(), req.GetIssuePrefix())
	if err != nil {
		return nil, err
	}
	return toThriftWorkspace(w), nil
}

func (h *Handler) UpdateWorkspace(ctx context.Context, req *im.UpdateWorkspaceRequest) (*im.Workspace, error) {
	w, err := h.logic.UpdateWorkspace(ctx, req.GetWorkspaceId(), actorFromContext(ctx), dao.UpdateWorkspacePatch{
		Name:        req.Name,
		Description: req.Description,
		IssuePrefix: req.IssuePrefix,
	})
	if err != nil {
		return nil, err
	}
	return toThriftWorkspace(w), nil
}

func (h *Handler) ListWorkspaceMembers(ctx context.Context, req *im.ListWorkspaceMembersRequest) (*im.ListWorkspaceMembersResponse, error) {
	list, err := h.logic.ListWorkspaceMembers(ctx, req.GetWorkspaceId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	out := make([]*im.WorkspaceMember, len(list))
	for i, m := range list {
		out[i] = toThriftWorkspaceMember(m)
	}
	return &im.ListWorkspaceMembersResponse{Members: out}, nil
}

func (h *Handler) CreateWorkspaceInvite(ctx context.Context, req *im.CreateWorkspaceInviteRequest) (*im.WorkspaceInvite, error) {
	inv, err := h.logic.CreateWorkspaceInvite(ctx, req.GetWorkspaceId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return &im.WorkspaceInvite{Code: inv.Code, WorkspaceId: inv.WorkspaceID, ExpiresAt: inv.ExpiresAt}, nil
}

func (h *Handler) JoinWorkspace(ctx context.Context, req *im.JoinWorkspaceRequest) (*im.JoinWorkspaceResponse, error) {
	ws, member, err := h.logic.JoinWorkspace(ctx, actorFromContext(ctx), req.GetCode())
	if err != nil {
		return nil, err
	}
	return &im.JoinWorkspaceResponse{
		Workspace: toThriftWorkspace(ws),
		Member:    toThriftWorkspaceMember(member),
	}, nil
}

// ============================================================================
// User & Settings
// ============================================================================

func (h *Handler) GetCurrentUser(ctx context.Context) (*im.HumanSender, error) {
	u, err := h.logic.GetCurrentUser(ctx, actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return toThriftHuman(u), nil
}

func (h *Handler) UpdateUserProfile(ctx context.Context, req *im.UpdateUserProfileRequest) (*im.HumanSender, error) {
	u, err := h.logic.UpdateUserProfile(ctx, actorFromContext(ctx), dao.UpdateUserProfilePatch{
		Name:                 req.Name,
		Avatar:               req.Avatar,
		Intro:                req.Intro,
		AcceptFriendRequests: req.AcceptFriendRequests,
	})
	if err != nil {
		return nil, err
	}
	return toThriftHuman(u), nil
}

func (h *Handler) GetUserSettings(ctx context.Context) (*im.UserSettings, error) {
	st, err := h.logic.GetUserSettings(ctx, actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return toThriftUserSettings(st), nil
}

func (h *Handler) UpdateUserSettings(ctx context.Context, req *im.UpdateUserSettingsRequest) (*im.UserSettings, error) {
	st, err := h.logic.UpdateUserSettings(ctx, actorFromContext(ctx), dao.UpdateUserSettingsPatch{
		NotificationsEnabled:      req.NotificationsEnabled,
		SoundEnabled:              req.SoundEnabled,
		VoiceDictationEnabled:     req.VoiceDictationEnabled,
		Density:                   req.Density,
		Theme:                     req.Theme,
		AvatarTheme:               req.AvatarTheme,
		LocalAgentFallbackConsent: req.LocalAgentFallbackConsent,
		Locale:                    req.Locale,
		ExpandLongMessages:        req.ExpandLongMessages,
	})
	if err != nil {
		return nil, err
	}
	return toThriftUserSettings(st), nil
}

// ============================================================================
// Groups & Collaboration
// ============================================================================

func (h *Handler) ListGroups(ctx context.Context, req *im.ListGroupsRequest) (*im.ListGroupsResponse, error) {
	list, err := h.logic.ListGroups(ctx, req.GetWorkspaceId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	out := make([]*im.ChatGroup, len(list))
	for i, g := range list {
		out[i] = toThriftGroup(g)
	}
	return &im.ListGroupsResponse{Groups: out}, nil
}

func (h *Handler) GetGroup(ctx context.Context, req *im.GetGroupRequest) (*im.ChatGroup, error) {
	g, err := h.logic.GetGroup(ctx, req.GetWorkspaceId(), req.GetGroupId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return toThriftGroup(g), nil
}

func (h *Handler) CreateGroup(ctx context.Context, req *im.CreateGroupRequest) (*im.ChatGroup, error) {
	g, err := h.logic.CreateGroup(ctx, dao.CreateGroupInput{
		WorkspaceID: req.GetWorkspaceId(),
		ActorID:     actorFromContext(ctx),
		Name:        req.GetName(),
		Topic:       req.GetTopic(),
		Category:    req.GetCategory(),
		AgentIDs:    req.GetAgentIds(),
		MemberIDs:   req.GetMemberIds(),
		IsDirect:    req.GetIsDirect(),
		Collab:      fromThriftCollab(req.GetCollab()),
	})
	if err != nil {
		return nil, err
	}
	return toThriftGroup(g), nil
}

func (h *Handler) UpdateGroup(ctx context.Context, req *im.UpdateGroupRequest) (*im.ChatGroup, error) {
	g, err := h.logic.UpdateGroup(ctx, req.GetWorkspaceId(), req.GetGroupId(), actorFromContext(ctx), dao.UpdateGroupPatch{
		Name:       req.Name,
		Topic:      req.Topic,
		Rules:      req.Rules,
		Category:   req.Category,
		Visibility: req.Visibility,
		Pinned:     req.Pinned,
		Muted:      req.Muted,
		JoinEmails: req.JoinEmails,
		Collab:     fromThriftCollab(req.Collab),
	})
	if err != nil {
		return nil, err
	}
	return toThriftGroup(g), nil
}

func (h *Handler) AddGroupMember(ctx context.Context, req *im.AddGroupMemberRequest) (*im.ChatGroup, error) {
	g, err := h.logic.AddGroupMember(ctx, req.GetWorkspaceId(), req.GetGroupId(), req.GetMemberId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return toThriftGroup(g), nil
}

func (h *Handler) RemoveGroupMember(ctx context.Context, req *im.RemoveGroupMemberRequest) (*im.ChatGroup, error) {
	g, err := h.logic.RemoveGroupMember(ctx, req.GetWorkspaceId(), req.GetGroupId(), req.GetMemberId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return toThriftGroup(g), nil
}

func (h *Handler) DissolveGroup(ctx context.Context, req *im.DissolveGroupRequest) error {
	return h.logic.DissolveGroup(ctx, req.GetWorkspaceId(), req.GetGroupId(), actorFromContext(ctx))
}

func (h *Handler) MarkGroupRead(ctx context.Context, req *im.MarkGroupReadRequest) (*im.ChatGroup, error) {
	g, err := h.logic.MarkGroupRead(ctx, req.GetWorkspaceId(), req.GetGroupId(), actorFromContext(ctx), req.GetReadSeq())
	if err != nil {
		return nil, err
	}
	return toThriftGroup(g), nil
}

// ============================================================================
// Messages
// ============================================================================

func (h *Handler) ListMessages(ctx context.Context, req *im.ListMessagesRequest) (*im.ListMessagesResponse, error) {
	list, err := h.logic.ListMessages(ctx, req.GetWorkspaceId(), req.GetGroupId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	out := make([]*im.ChatMessage, len(list))
	for i, m := range list {
		out[i] = toThriftMessage(m)
	}
	return &im.ListMessagesResponse{Messages: out}, nil
}

func (h *Handler) SendMessage(ctx context.Context, req *im.SendMessageRequest) (*im.ChatMessage, error) {
	msg, err := h.logic.SendMessage(ctx, dao.SendMessageInput{
		WorkspaceID: req.GetWorkspaceId(),
		GroupID:     req.GetGroupId(),
		ActorID:     actorFromContext(ctx),
		Text:        req.GetText(),
		Attachments: fromThriftAttachments(req.GetAttachments()),
		ReplyToSeq:  req.ReplyToSeq,
		OpKey:       req.GetOpKey(),
	})
	if err != nil {
		return nil, err
	}
	if msg.Deduplicated {
		_ = metainfo.SendBackwardValue(ctx, "im_opkey_dedup", "1")
		_ = metainfo.SetBackwardValue(ctx, "im_opkey_dedup", "1")
	}
	return toThriftMessage(msg), nil
}

func (h *Handler) CreateStreamingMessage(ctx context.Context, req *im.CreateStreamingMessageRequest) (*im.ChatMessage, error) {
	msg, err := h.logic.CreateStreamingMessage(ctx, req.GetWorkspaceId(), req.GetGroupId(), req.GetSenderId(), actorFromContext(ctx), req.ReplyToSeq)
	if err != nil {
		return nil, err
	}
	return toThriftMessage(msg), nil
}

func (h *Handler) FinalizeStreamingMessage(ctx context.Context, req *im.FinalizeStreamingMessageRequest) (*im.ChatMessage, error) {
	msg, err := h.logic.FinalizeStreamingMessage(ctx, dao.FinalizeStreamingInput{
		WorkspaceID: req.GetWorkspaceId(),
		GroupID:     req.GetGroupId(),
		MessageID:   req.GetMessageId(),
		Text:        req.GetText(),
		Reasoning:   req.GetReasoning(),
		Summary:     req.GetSummary(),
		Parts:       fromThriftParts(req.GetParts()),
		Status:      req.GetStatus(),
	}, actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return toThriftMessage(msg), nil
}

func (h *Handler) RecallMessage(ctx context.Context, req *im.RecallMessageRequest) (*im.ChatMessage, error) {
	msg, err := h.logic.RecallMessage(ctx, req.GetWorkspaceId(), req.GetGroupId(), actorFromContext(ctx), req.GetSeq())
	if err != nil {
		return nil, err
	}
	return toThriftMessage(msg), nil
}

func (h *Handler) ToggleReaction(ctx context.Context, req *im.ToggleReactionRequest) (*im.ChatMessage, error) {
	msg, err := h.logic.ToggleReaction(ctx, req.GetWorkspaceId(), req.GetGroupId(), actorFromContext(ctx), req.GetSeq(), req.GetEmoji())
	if err != nil {
		return nil, err
	}
	return toThriftMessage(msg), nil
}

// ============================================================================
// Team Issues & Status Catalog
// ============================================================================

func (h *Handler) ListIssueStatuses(ctx context.Context, req *im.ListIssueStatusesRequest) (*im.ListIssueStatusesResponse, error) {
	list, err := h.logic.ListIssueStatuses(ctx, req.GetWorkspaceId(), actorFromContext(ctx), req.GetIncludeArchived())
	if err != nil {
		return nil, err
	}
	out := make([]*im.IssueStatusEntry, len(list))
	for i, st := range list {
		out[i] = toThriftIssueStatus(st)
	}
	return &im.ListIssueStatusesResponse{Statuses: out}, nil
}

func (h *Handler) CreateIssueStatus(ctx context.Context, req *im.CreateIssueStatusRequest) (*im.IssueStatusEntry, error) {
	st, err := h.logic.CreateIssueStatus(ctx, dao.CreateIssueStatusInput{
		WorkspaceID: req.GetWorkspaceId(),
		ActorID:     actorFromContext(ctx),
		Key:         req.GetKey(),
		Name:        req.GetName(),
		Description: req.GetDescription(),
		Category:    req.GetCategory(),
		Color:       req.GetColor(),
		Icon:        req.GetIcon(),
	})
	if err != nil {
		return nil, err
	}
	return toThriftIssueStatus(st), nil
}

func (h *Handler) UpdateIssueStatus(ctx context.Context, req *im.UpdateIssueStatusRequest) (*im.IssueStatusEntry, error) {
	st, err := h.logic.UpdateIssueStatus(ctx, req.GetWorkspaceId(), req.GetStatusId(), actorFromContext(ctx), dao.UpdateIssueStatusPatch{
		Name:        req.Name,
		Description: req.Description,
		Color:       req.Color,
		Icon:        req.Icon,
		Position:    req.Position,
		Archived:    req.Archived,
	})
	if err != nil {
		return nil, err
	}
	return toThriftIssueStatus(st), nil
}

func (h *Handler) ReorderIssueStatuses(ctx context.Context, req *im.ReorderIssueStatusesRequest) (*im.ListIssueStatusesResponse, error) {
	list, err := h.logic.ReorderIssueStatuses(ctx, req.GetWorkspaceId(), actorFromContext(ctx), req.GetStatusIds())
	if err != nil {
		return nil, err
	}
	out := make([]*im.IssueStatusEntry, len(list))
	for i, st := range list {
		out[i] = toThriftIssueStatus(st)
	}
	return &im.ListIssueStatusesResponse{Statuses: out}, nil
}

func (h *Handler) DeleteIssueStatus(ctx context.Context, req *im.DeleteIssueStatusRequest) error {
	return h.logic.DeleteIssueStatus(ctx, req.GetWorkspaceId(), req.GetStatusId(), actorFromContext(ctx), req.GetFallbackStatusKey())
}

func (h *Handler) ListIssues(ctx context.Context, req *im.ListIssuesRequest) (*im.ListIssuesResponse, error) {
	list, err := h.logic.ListIssues(ctx, req.GetWorkspaceId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	out := make([]*im.TeamIssue, len(list))
	for i, issue := range list {
		out[i] = toThriftIssue(issue)
	}
	return &im.ListIssuesResponse{Issues: out}, nil
}

func (h *Handler) CreateIssue(ctx context.Context, req *im.CreateIssueRequest) (*im.CreateIssueResponse, error) {
	res, err := h.logic.CreateIssue(ctx, dao.CreateIssueInput{
		WorkspaceID: req.GetWorkspaceId(),
		ActorID:     actorFromContext(ctx),
		Title:       req.GetTitle(),
		Description: req.GetDescription(),
		Status:      req.GetStatus(),
		Priority:    req.GetPriority(),
		AssigneeIDs: req.GetAssigneeIds(),
		Collab:      fromThriftCollab(req.Collab),
	})
	if err != nil {
		return nil, err
	}
	return &im.CreateIssueResponse{
		Issue:          toThriftIssue(res.Issue),
		Group:          toThriftGroup(res.Group),
		OpeningMessage: toThriftMessage(res.OpeningMessage),
	}, nil
}

func (h *Handler) UpdateIssue(ctx context.Context, req *im.UpdateIssueRequest) (*im.UpdateIssueResponse, error) {
	patch := dao.UpdateIssuePatch{
		Title:       req.Title,
		Description: req.Description,
		Status:      req.Status,
		Priority:    req.Priority,
	}
	if req.IsSetAssigneeIds() {
		ids := req.GetAssigneeIds()
		patch.AssigneeIDs = &ids
	}
	res, err := h.logic.UpdateIssue(ctx, req.GetWorkspaceId(), req.GetIssueId(), actorFromContext(ctx), patch)
	if err != nil {
		return nil, err
	}
	resp := &im.UpdateIssueResponse{Issue: toThriftIssue(res.Issue)}
	if res.SystemMessage != nil {
		resp.SystemMessage = toThriftMessage(*res.SystemMessage)
	}
	return resp, nil
}

func (h *Handler) DeleteIssue(ctx context.Context, req *im.DeleteIssueRequest) error {
	return h.logic.DeleteIssue(ctx, req.GetWorkspaceId(), req.GetIssueId(), actorFromContext(ctx))
}

// ============================================================================
// Agents, Config & Three-Root Skills
// ============================================================================

func (h *Handler) ListAgents(ctx context.Context, req *im.ListAgentsRequest) (*im.ListAgentsResponse, error) {
	list, err := h.logic.ListAgents(ctx, req.GetWorkspaceId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	out := make([]*im.AgentSender, len(list))
	for i, a := range list {
		out[i] = toThriftAgent(a)
	}
	return &im.ListAgentsResponse{Agents: out}, nil
}

func (h *Handler) CreateAgent(ctx context.Context, req *im.CreateAgentRequest) (*im.AgentSender, error) {
	ag, err := h.logic.CreateAgent(ctx, actorFromContext(ctx), dao.CreateAgentInput{
		Name:         req.GetName(),
		Platform:     req.GetPlatform(),
		RuntimeID:    req.GetRuntimeId(),
		Intro:        req.GetIntro(),
		Instructions: req.GetInstructions(),
		Model:        req.GetModel(),
		GroupID:      req.GetGroupId(),
	})
	if err != nil {
		return nil, err
	}
	return toThriftAgent(ag), nil
}

func (h *Handler) UpdateAgent(ctx context.Context, req *im.UpdateAgentRequest) (*im.AgentSender, error) {
	ag, err := h.logic.UpdateAgent(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx), dao.UpdateAgentPatch{
		Name:                 req.Name,
		Avatar:               req.Avatar,
		Intro:                req.Intro,
		AcceptFriendRequests: req.AcceptFriendRequests,
	})
	if err != nil {
		return nil, err
	}
	return toThriftAgent(ag), nil
}

func (h *Handler) UpdateAgentConfig(ctx context.Context, req *im.UpdateAgentConfigRequest) (*im.AgentSender, error) {
	patch := dao.UpdateAgentConfigPatch{
		Instructions:          req.Instructions,
		RuntimeID:             req.RuntimeId,
		Model:                 req.Model,
		ThinkingLevel:         req.ThinkingLevel,
		MaxConcurrentTasks:    req.MaxConcurrentTasks,
		MCPConfigJSON:         req.McpConfigJson,
		PermissionMode:        req.PermissionMode,
		ToolDetailsVisibility: req.ToolDetailsVisibility,
		Archived:              req.Archived,
	}
	if req.IsSetConversationStarters() {
		starters := make([]model.ConversationStarter, len(req.ConversationStarters))
		for i, s := range req.ConversationStarters {
			if s != nil {
				starters[i] = model.ConversationStarter{Label: s.Label, Prompt: s.Prompt}
			}
		}
		patch.ConversationStarters = &starters
	}
	if req.IsSetCustomArgs_() {
		args := req.GetCustomArgs_()
		patch.CustomArgs = &args
	}
	if req.IsSetInvocationTargets() {
		targets := make([]model.InvocationTarget, len(req.InvocationTargets))
		for i, t := range req.InvocationTargets {
			if t != nil {
				targets[i] = model.InvocationTarget{TargetType: t.TargetType, TargetID: t.TargetId}
			}
		}
		patch.InvocationTargets = &targets
	}
	ag, err := h.logic.UpdateAgentConfig(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx), patch)
	if err != nil {
		return nil, err
	}
	return toThriftAgent(ag), nil
}

func (h *Handler) GetAgentEnv(ctx context.Context, req *im.GetAgentEnvRequest) (*im.AgentEnvResponse, error) {
	env, err := h.logic.GetAgentEnv(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return &im.AgentEnvResponse{Env: env}, nil
}

func (h *Handler) PutAgentEnv(ctx context.Context, req *im.PutAgentEnvRequest) (*im.AgentEnvResponse, error) {
	env, err := h.logic.PutAgentEnv(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx), req.GetEnv())
	if err != nil {
		return nil, err
	}
	return &im.AgentEnvResponse{Env: env}, nil
}

func (h *Handler) UpdateAgentWakeMode(ctx context.Context, req *im.UpdateAgentWakeModeRequest) (*im.AgentSender, error) {
	ag, err := h.logic.UpdateAgentWakeMode(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx), req.GetKind(), req.GetIntervalMinutes())
	if err != nil {
		return nil, err
	}
	return toThriftAgent(ag), nil
}

func (h *Handler) CreatePairingCode(ctx context.Context, req *im.CreatePairingCodeRequest) (*im.PairingCode, error) {
	pc, err := h.logic.CreatePairingCode(ctx, req.GetWorkspaceId(), req.GetGroupId())
	if err != nil {
		return nil, err
	}
	return &im.PairingCode{Code: pc.Code, ExpiresAt: pc.ExpiresAt, CommandHint: pc.CommandHint}, nil
}

func (h *Handler) PairAgent(ctx context.Context, req *im.PairAgentRequest) (*im.AgentSender, error) {
	ag, err := h.logic.PairAgent(ctx, req.GetWorkspaceId(), actorFromContext(ctx), req.GetCode(), req.GetName(), req.GetPlatform(), req.GetGroupId())
	if err != nil {
		return nil, err
	}
	return toThriftAgent(ag), nil
}

func (h *Handler) ListWorkspaceSkills(ctx context.Context, req *im.ListWorkspaceSkillsRequest) (*im.ListSkillsResponse, error) {
	skills, err := h.logic.ListWorkspaceSkills(ctx, req.GetWorkspaceId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return &im.ListSkillsResponse{Skills: toThriftSkills(skills)}, nil
}

func (h *Handler) ListAgentSkills(ctx context.Context, req *im.ListAgentSkillsRequest) (*im.ListSkillsResponse, error) {
	skills, runtimeSkills, err := h.logic.ListAgentSkills(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return &im.ListSkillsResponse{Skills: toThriftSkills(skills), RuntimeSkills: toThriftSkills(runtimeSkills)}, nil
}

func (h *Handler) SyncAgentSkills(ctx context.Context, req *im.SyncAgentSkillsRequest) (*im.ListSkillsResponse, error) {
	skills, runtimeSkills, err := h.logic.SyncAgentSkills(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return &im.ListSkillsResponse{Skills: toThriftSkills(skills), RuntimeSkills: toThriftSkills(runtimeSkills)}, nil
}

func (h *Handler) ToggleAgentSkill(ctx context.Context, req *im.ToggleAgentSkillRequest) (*im.ListSkillsResponse, error) {
	skills, runtimeSkills, err := h.logic.ToggleAgentSkill(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx), req.GetSkillKey(), req.GetRoot(), req.GetEnabled())
	if err != nil {
		return nil, err
	}
	return &im.ListSkillsResponse{Skills: toThriftSkills(skills), RuntimeSkills: toThriftSkills(runtimeSkills)}, nil
}

func (h *Handler) ImportAgentSkill(ctx context.Context, req *im.ImportAgentSkillRequest) (*im.ListSkillsResponse, error) {
	skills, runtimeSkills, err := h.logic.ImportAgentSkill(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx), req.GetSkillKey(), req.GetRoot())
	if err != nil {
		return nil, err
	}
	return &im.ListSkillsResponse{Skills: toThriftSkills(skills), RuntimeSkills: toThriftSkills(runtimeSkills)}, nil
}

func (h *Handler) MountAgentToWorkspace(ctx context.Context, req *im.MountAgentRequest) (*im.AgentSender, error) {
	ag, err := h.logic.MountAgentToWorkspace(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return toThriftAgent(ag), nil
}

func (h *Handler) UnmountAgentFromWorkspace(ctx context.Context, req *im.UnmountAgentRequest) (*im.AgentSender, error) {
	ag, err := h.logic.UnmountAgentFromWorkspace(ctx, req.GetWorkspaceId(), req.GetAgentId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return toThriftAgent(ag), nil
}

func (h *Handler) RegisterDaemonAgent(ctx context.Context, req *im.RegisterDaemonAgentRequest) (*im.AgentSender, error) {
	in := dao.RegisterDaemonAgentInput{
		Platform:  req.GetPlatform(),
		Name:      req.GetName(),
		RuntimeID: req.GetRuntimeId(),
		WakeState: req.GetWakeState(),
		HasSkills: req.IsSetRuntimeSkills(),
	}
	if req.IsSetRuntimeSkills() {
		in.RuntimeSkills = fromThriftSkills(req.GetRuntimeSkills())
	}
	ag, err := h.logic.RegisterDaemonAgent(ctx, actorFromContext(ctx), in)
	if err != nil {
		return nil, err
	}
	return toThriftAgent(ag), nil
}

func (h *Handler) UpdateAgentRuntimeSkills(ctx context.Context, req *im.UpdateAgentRuntimeSkillsRequest) (*im.AgentSender, error) {
	ag, err := h.logic.UpdateAgentRuntimeSkills(ctx, req.GetAgentId(), actorFromContext(ctx), fromThriftSkills(req.GetRuntimeSkills()))
	if err != nil {
		return nil, err
	}
	return toThriftAgent(ag), nil
}

// ============================================================================
// Contacts & Knowledge
// ============================================================================

func (h *Handler) ListContacts(ctx context.Context, req *im.ListContactsRequest) (*im.ContactsBundle, error) {
	bundle, err := h.logic.ListContacts(ctx, req.GetWorkspaceId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	reqs := make([]*im.FriendRequest, len(bundle.FriendRequests))
	for i, r := range bundle.FriendRequests {
		reqs[i] = &im.FriendRequest{
			Id:         r.ID,
			FromSender: toThriftSender(r.From),
			ToSender:   toThriftSender(r.To),
			Note:       r.Note,
			CreatedAt:  r.CreatedAt,
		}
	}
	invs := make([]*im.GroupInvitation, len(bundle.GroupInvitations))
	for i, inv := range bundle.GroupInvitations {
		invs[i] = &im.GroupInvitation{
			Id:           inv.ID,
			Inviters:     toThriftSenders(inv.Inviters),
			GroupName:    inv.GroupName,
			GroupTopic:   inv.GroupTopic,
			GroupMembers: toThriftSenders(inv.GroupMembers),
			CreatedAt:    inv.CreatedAt,
		}
	}
	return &im.ContactsBundle{
		Friends:          toThriftSenders(bundle.Friends),
		FriendRequests:   reqs,
		GroupInvitations: invs,
	}, nil
}

func (h *Handler) RespondFriendRequest(ctx context.Context, req *im.RespondFriendRequestRequest) error {
	return h.logic.RespondFriendRequest(ctx, req.GetWorkspaceId(), actorFromContext(ctx), req.GetRequestId(), req.GetAccept())
}

func (h *Handler) RespondGroupInvitation(ctx context.Context, req *im.RespondGroupInvitationRequest) (*im.RespondGroupInvitationResponse, error) {
	g, err := h.logic.RespondGroupInvitation(ctx, req.GetWorkspaceId(), actorFromContext(ctx), req.GetInvitationId(), req.GetAccept())
	if err != nil {
		return nil, err
	}
	resp := &im.RespondGroupInvitationResponse{}
	if g != nil {
		resp.Group = toThriftGroup(*g)
	}
	return resp, nil
}

func (h *Handler) ListKnowledgeFiles(ctx context.Context, req *im.ListKnowledgeFilesRequest) (*im.ListKnowledgeFilesResponse, error) {
	files, err := h.logic.ListKnowledgeFiles(ctx, req.GetWorkspaceId(), req.GetGroupId(), actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	out := make([]*im.KnowledgeFile, len(files))
	for i, f := range files {
		out[i] = toThriftKnowledgeFile(f)
	}
	return &im.ListKnowledgeFilesResponse{Files: out}, nil
}

func (h *Handler) AddKnowledgeFile(ctx context.Context, req *im.AddKnowledgeFileRequest) (*im.KnowledgeFile, error) {
	f, err := h.logic.AddKnowledgeFile(ctx, req.GetWorkspaceId(), req.GetGroupId(), actorFromContext(ctx), req.GetName(), req.GetBytes(), req.GetMimeType(), req.GetUrl())
	if err != nil {
		return nil, err
	}
	return toThriftKnowledgeFile(f), nil
}

func (h *Handler) DeleteKnowledgeFile(ctx context.Context, req *im.DeleteKnowledgeFileRequest) error {
	return h.logic.DeleteKnowledgeFile(ctx, req.GetWorkspaceId(), req.GetGroupId(), req.GetFileId(), actorFromContext(ctx))
}
