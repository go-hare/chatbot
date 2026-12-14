package logic

import (
	"context"
	"net/http"
	"slices"
	"strings"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/model"
)

type Service struct {
	store dao.Store
}

func New(store dao.Store) *Service {
	return &Service{store: store}
}

func normalizeWorkspace(workspaceID string) string {
	if strings.TrimSpace(workspaceID) == "" {
		return "ws-default"
	}
	return strings.TrimSpace(workspaceID)
}

func normalizeScope(workspaceID string) string {
	trimmed := strings.TrimSpace(workspaceID)
	if trimmed == "" || strings.EqualFold(trimmed, "all") || trimmed == "*" {
		return ""
	}
	return trimmed
}

func normalizeActor(actorID string) string {
	if strings.TrimSpace(actorID) == "" {
		return "user-self"
	}
	return strings.TrimSpace(actorID)
}

func requireNonEmpty(val, field string, maxRunes int) (string, error) {
	trimmed := strings.TrimSpace(val)
	if trimmed == "" {
		return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", field+"不能为空")
	}
	if maxRunes > 0 && len([]rune(trimmed)) > maxRunes {
		return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", field+"超出长度限制")
	}
	return trimmed, nil
}

// ============================================================================
// Workspaces
// ============================================================================

func (s *Service) ListWorkspaces(ctx context.Context, actorID string) ([]model.Workspace, error) {
	return s.store.ListWorkspaces(ctx, normalizeActor(actorID))
}

func (s *Service) CreateWorkspace(ctx context.Context, actorID, name, description, issuePrefix string) (model.Workspace, error) {
	cleanName, err := requireNonEmpty(name, "工作空间名称", 80)
	if err != nil {
		return model.Workspace{}, err
	}
	prefix := strings.ToUpper(strings.TrimSpace(issuePrefix))
	if prefix == "" {
		prefix = "TASK"
	}
	if len([]rune(prefix)) > 10 {
		return model.Workspace{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "任务前缀不能超过 10 个字符")
	}
	return s.store.CreateWorkspace(ctx, normalizeActor(actorID), cleanName, strings.TrimSpace(description), prefix)
}

func (s *Service) requireWorkspaceMember(ctx context.Context, workspaceID, actorID string) (string, error) {
	wsID := normalizeWorkspace(workspaceID)
	isMember, err := s.store.IsWorkspaceMember(ctx, wsID, normalizeActor(actorID))
	if err != nil {
		return "", err
	}
	if !isMember {
		return "", errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该工作空间成员")
	}
	return wsID, nil
}

func (s *Service) UpdateWorkspace(ctx context.Context, workspaceID, actorID string, patch dao.UpdateWorkspacePatch) (model.Workspace, error) {
	wsID, err := s.requireWorkspaceMember(ctx, workspaceID, actorID)
	if err != nil {
		return model.Workspace{}, err
	}
	if patch.Name != nil {
		clean, err := requireNonEmpty(*patch.Name, "工作空间名称", 80)
		if err != nil {
			return model.Workspace{}, err
		}
		patch.Name = &clean
	}
	if patch.IssuePrefix != nil {
		prefix := strings.ToUpper(strings.TrimSpace(*patch.IssuePrefix))
		if prefix == "" || len([]rune(prefix)) > 10 {
			return model.Workspace{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "任务前缀无效")
		}
		patch.IssuePrefix = &prefix
	}
	return s.store.UpdateWorkspace(ctx, wsID, patch)
}

func (s *Service) ListWorkspaceMembers(ctx context.Context, workspaceID, actorID string) ([]model.WorkspaceMember, error) {
	wsID, err := s.requireWorkspaceMember(ctx, workspaceID, actorID)
	if err != nil {
		return nil, err
	}
	return s.store.ListWorkspaceMembers(ctx, wsID)
}

func (s *Service) CreateWorkspaceInvite(ctx context.Context, workspaceID, actorID string) (model.WorkspaceInvite, error) {
	wsID, err := s.requireWorkspaceMember(ctx, workspaceID, actorID)
	if err != nil {
		return model.WorkspaceInvite{}, err
	}
	return s.store.CreateWorkspaceInvite(ctx, wsID)
}

func (s *Service) JoinWorkspace(ctx context.Context, actorID, code string) (model.Workspace, model.WorkspaceMember, error) {
	clean, err := requireNonEmpty(code, "邀请码", 32)
	if err != nil {
		return model.Workspace{}, model.WorkspaceMember{}, err
	}
	return s.store.JoinWorkspace(ctx, normalizeActor(actorID), clean)
}

// ============================================================================
// User & Settings
// ============================================================================

func (s *Service) GetCurrentUser(ctx context.Context, actorID string) (model.HumanSender, error) {
	return s.store.GetUser(ctx, normalizeActor(actorID))
}

func (s *Service) UpdateUserProfile(ctx context.Context, actorID string, patch dao.UpdateUserProfilePatch) (model.HumanSender, error) {
	if patch.Name != nil {
		clean, err := requireNonEmpty(*patch.Name, "昵称", 60)
		if err != nil {
			return model.HumanSender{}, err
		}
		patch.Name = &clean
	}
	return s.store.UpdateUserProfile(ctx, normalizeActor(actorID), patch)
}

func (s *Service) GetUserSettings(ctx context.Context, actorID string) (model.UserSettings, error) {
	return s.store.GetUserSettings(ctx, normalizeActor(actorID))
}

func (s *Service) UpdateUserSettings(ctx context.Context, actorID string, patch dao.UpdateUserSettingsPatch) (model.UserSettings, error) {
	return s.store.UpdateUserSettings(ctx, normalizeActor(actorID), patch)
}

// ============================================================================
// Groups
// ============================================================================

func (s *Service) ListGroups(ctx context.Context, workspaceID, actorID string) ([]model.ChatGroup, error) {
	return s.store.ListGroups(ctx, normalizeScope(workspaceID), normalizeActor(actorID))
}

func (s *Service) GetGroup(ctx context.Context, workspaceID, groupID, actorID string) (model.ChatGroup, error) {
	if _, err := requireNonEmpty(groupID, "群聊 ID", 80); err != nil {
		return model.ChatGroup{}, err
	}
	return s.store.GetGroup(ctx, normalizeScope(workspaceID), groupID, normalizeActor(actorID))
}

func (s *Service) CreateGroup(ctx context.Context, in dao.CreateGroupInput) (model.ChatGroup, error) {
	cleanName, err := requireNonEmpty(in.Name, "群聊名称", 100)
	if err != nil {
		return model.ChatGroup{}, err
	}
	in.WorkspaceID = normalizeWorkspace(in.WorkspaceID)
	in.ActorID = normalizeActor(in.ActorID)
	in.Name = cleanName
	in.Topic = strings.TrimSpace(in.Topic)
	in.Category = strings.TrimSpace(in.Category)
	if in.Category == "" {
		in.Category = "工作协作"
	}
	return s.store.CreateGroup(ctx, in)
}

func (s *Service) UpdateGroup(ctx context.Context, workspaceID, groupID, actorID string, patch dao.UpdateGroupPatch) (model.ChatGroup, error) {
	if patch.Name != nil {
		clean, err := requireNonEmpty(*patch.Name, "群聊名称", 100)
		if err != nil {
			return model.ChatGroup{}, err
		}
		patch.Name = &clean
	}
	return s.store.UpdateGroup(ctx, normalizeScope(workspaceID), groupID, normalizeActor(actorID), patch)
}

func (s *Service) AddGroupMember(ctx context.Context, workspaceID, groupID, memberID, actorID string) (model.ChatGroup, error) {
	if _, err := requireNonEmpty(memberID, "成员 ID", 80); err != nil {
		return model.ChatGroup{}, err
	}
	return s.store.AddGroupMember(ctx, normalizeScope(workspaceID), groupID, memberID, normalizeActor(actorID))
}

func (s *Service) RemoveGroupMember(ctx context.Context, workspaceID, groupID, memberID, actorID string) (model.ChatGroup, error) {
	if _, err := requireNonEmpty(memberID, "成员 ID", 80); err != nil {
		return model.ChatGroup{}, err
	}
	return s.store.RemoveGroupMember(ctx, normalizeScope(workspaceID), groupID, memberID, normalizeActor(actorID))
}

func (s *Service) DissolveGroup(ctx context.Context, workspaceID, groupID, actorID string) error {
	return s.store.DissolveGroup(ctx, normalizeScope(workspaceID), groupID, normalizeActor(actorID))
}

func (s *Service) MarkGroupRead(ctx context.Context, workspaceID, groupID, actorID string, readSeq int64) (model.ChatGroup, error) {
	if readSeq < 0 {
		return model.ChatGroup{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "readSeq 不能为负数")
	}
	return s.store.MarkGroupRead(ctx, normalizeScope(workspaceID), groupID, normalizeActor(actorID), readSeq)
}

// ============================================================================
// Messages
// ============================================================================

func (s *Service) ListMessages(ctx context.Context, workspaceID, groupID, actorID string) ([]model.ChatMessage, error) {
	return s.store.ListMessages(ctx, normalizeScope(workspaceID), groupID, normalizeActor(actorID))
}

func (s *Service) SendMessage(ctx context.Context, in dao.SendMessageInput) (model.ChatMessage, error) {
	in.WorkspaceID = normalizeScope(in.WorkspaceID)
	in.ActorID = normalizeActor(in.ActorID)
	in.Text = strings.TrimSpace(in.Text)
	if in.Text == "" && len(in.Attachments) == 0 {
		return model.ChatMessage{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "消息内容与附件不能同时为空")
	}
	if len(in.Attachments) > 8 {
		return model.ChatMessage{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "单条消息最多包含 8 个附件")
	}
	return s.store.SendMessage(ctx, in)
}

func (s *Service) CreateStreamingMessage(ctx context.Context, workspaceID, groupID, senderID, actorID string, replyToSeq *int64) (model.ChatMessage, error) {
	return s.store.CreateStreamingMessage(ctx, normalizeScope(workspaceID), groupID, senderID, normalizeActor(actorID), replyToSeq)
}

func (s *Service) FinalizeStreamingMessage(ctx context.Context, in dao.FinalizeStreamingInput, actorID string) (model.ChatMessage, error) {
	in.WorkspaceID = normalizeScope(in.WorkspaceID)
	switch in.Status {
	case "", "sent":
		in.Status = "sent"
	case "cancelled", "error":
	default:
		return model.ChatMessage{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "消息终止状态无效")
	}
	return s.store.FinalizeStreamingMessage(ctx, in, normalizeActor(actorID))
}

func (s *Service) RecallMessage(ctx context.Context, workspaceID, groupID, actorID string, seq int64) (model.ChatMessage, error) {
	if seq <= 0 {
		return model.ChatMessage{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "消息序号无效")
	}
	return s.store.RecallMessage(ctx, normalizeScope(workspaceID), groupID, normalizeActor(actorID), seq)
}

func (s *Service) ToggleReaction(ctx context.Context, workspaceID, groupID, actorID string, seq int64, emoji string) (model.ChatMessage, error) {
	cleanEmoji, err := requireNonEmpty(emoji, "表情", 16)
	if err != nil {
		return model.ChatMessage{}, err
	}
	return s.store.ToggleReaction(ctx, normalizeScope(workspaceID), groupID, normalizeActor(actorID), seq, cleanEmoji)
}

// ============================================================================
// Team Issues & Customizable Status Catalog
// ============================================================================

func (s *Service) ListIssueStatuses(ctx context.Context, workspaceID, actorID string, includeArchived bool) ([]model.IssueStatusEntry, error) {
	return s.store.ListIssueStatuses(ctx, normalizeWorkspace(workspaceID), normalizeActor(actorID), includeArchived)
}

func (s *Service) CreateIssueStatus(ctx context.Context, in dao.CreateIssueStatusInput) (model.IssueStatusEntry, error) {
	wsID := normalizeWorkspace(in.WorkspaceID)
	actor := normalizeActor(in.ActorID)
	cleanName, err := requireNonEmpty(in.Name, "状态名称", 40)
	if err != nil {
		return model.IssueStatusEntry{}, err
	}
	category := strings.TrimSpace(in.Category)
	if err := validateStatusCategory(category); err != nil {
		return model.IssueStatusEntry{}, err
	}
	color, err := validateStatusColor(in.Color)
	if err != nil {
		return model.IssueStatusEntry{}, err
	}
	icon, err := validateStatusIcon(in.Icon, category)
	if err != nil {
		return model.IssueStatusEntry{}, err
	}
	existing, err := s.store.ListIssueStatuses(ctx, wsID, actor, true)
	if err != nil {
		return model.IssueStatusEntry{}, err
	}
	derivedKey, err := DeriveStatusKey(in.Key, cleanName, category, existing)
	if err != nil {
		return model.IssueStatusEntry{}, err
	}
	in.WorkspaceID = wsID
	in.ActorID = actor
	in.Key = derivedKey
	in.Name = cleanName
	in.Description = strings.TrimSpace(in.Description)
	in.Category = category
	in.Color = color
	in.Icon = icon
	return s.store.CreateIssueStatus(ctx, in)
}

func (s *Service) UpdateIssueStatus(ctx context.Context, workspaceID, statusID, actorID string, patch dao.UpdateIssueStatusPatch) (model.IssueStatusEntry, error) {
	if patch.Name != nil {
		clean, err := requireNonEmpty(*patch.Name, "状态名称", 40)
		if err != nil {
			return model.IssueStatusEntry{}, err
		}
		patch.Name = &clean
	}
	if patch.Color != nil {
		color, err := validateStatusColor(*patch.Color)
		if err != nil {
			return model.IssueStatusEntry{}, err
		}
		patch.Color = &color
	}
	if patch.Icon != nil {
		if !validStatusIcons[*patch.Icon] {
			return model.IssueStatusEntry{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "状态图标无效")
		}
	}
	return s.store.UpdateIssueStatus(ctx, normalizeWorkspace(workspaceID), statusID, normalizeActor(actorID), patch)
}

func (s *Service) ReorderIssueStatuses(ctx context.Context, workspaceID, actorID string, statusIDs []string) ([]model.IssueStatusEntry, error) {
	return s.store.ReorderIssueStatuses(ctx, normalizeWorkspace(workspaceID), normalizeActor(actorID), statusIDs)
}

func (s *Service) DeleteIssueStatus(ctx context.Context, workspaceID, statusID, actorID, fallbackStatusKey string) error {
	return s.store.DeleteIssueStatus(ctx, normalizeWorkspace(workspaceID), statusID, normalizeActor(actorID), fallbackStatusKey)
}

func (s *Service) ListIssues(ctx context.Context, workspaceID, actorID string) ([]model.TeamIssue, error) {
	return s.store.ListIssues(ctx, normalizeWorkspace(workspaceID), normalizeActor(actorID))
}

func (s *Service) CreateIssue(ctx context.Context, in dao.CreateIssueInput) (model.CreateIssueResult, error) {
	cleanTitle, err := requireNonEmpty(in.Title, "任务标题", 160)
	if err != nil {
		return model.CreateIssueResult{}, err
	}
	priority := strings.TrimSpace(in.Priority)
	if priority == "" {
		priority = "medium"
	}
	if !validPriorities[priority] {
		return model.CreateIssueResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "优先级必须为 urgent/high/medium/low")
	}
	in.WorkspaceID = normalizeWorkspace(in.WorkspaceID)
	in.ActorID = normalizeActor(in.ActorID)
	in.Title = cleanTitle
	in.Description = strings.TrimSpace(in.Description)
	in.Priority = priority
	return s.store.CreateIssue(ctx, in)
}

func (s *Service) UpdateIssue(ctx context.Context, workspaceID, issueID, actorID string, patch dao.UpdateIssuePatch) (model.UpdateIssueResult, error) {
	if patch.Title != nil {
		clean, err := requireNonEmpty(*patch.Title, "任务标题", 160)
		if err != nil {
			return model.UpdateIssueResult{}, err
		}
		patch.Title = &clean
	}
	if patch.Priority != nil && !validPriorities[*patch.Priority] {
		return model.UpdateIssueResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "优先级无效")
	}
	return s.store.UpdateIssue(ctx, normalizeWorkspace(workspaceID), issueID, normalizeActor(actorID), patch)
}

func (s *Service) DeleteIssue(ctx context.Context, workspaceID, issueID, actorID string) error {
	return s.store.DeleteIssue(ctx, normalizeWorkspace(workspaceID), issueID, normalizeActor(actorID))
}

// ============================================================================
// Agents, Config & Three-Root Skills (with Non-Owner Redaction!)
// ============================================================================

func redactAgentForViewer(ag model.AgentSender, viewerID string) model.AgentSender {
	if ag.OwnerID == viewerID {
		ag.MCPConfigRedacted = false
		return ag
	}
	// Non-owner view: redact MCP config secrets and hide disabled/private runtime skills.
	if ag.MCPConfigJSON != "" {
		ag.MCPConfigJSON = ""
		ag.MCPConfigRedacted = true
	} else {
		ag.MCPConfigRedacted = true
	}
	ag.CustomArgs = nil
	ag.Skills = filterEnabledSkills(ag.Skills)
	ag.RuntimeSkills = filterEnabledSkills(ag.RuntimeSkills)
	return ag
}

func filterEnabledSkills(skills []model.SkillEntry) []model.SkillEntry {
	out := make([]model.SkillEntry, 0, len(skills))
	for _, sk := range skills {
		if sk.Enabled {
			out = append(out, sk)
		}
	}
	return out
}

func (s *Service) requireAgentOwner(ctx context.Context, workspaceID, agentID, actorID string) (model.AgentSender, error) {
	ag, err := s.store.GetAgent(ctx, workspaceID, agentID)
	if err != nil {
		return model.AgentSender{}, err
	}
	if ag.OwnerID != actorID {
		return model.AgentSender{}, errno.New(http.StatusForbidden, "FORBIDDEN", "仅 Agent 所有者可执行此操作")
	}
	return ag, nil
}

func (s *Service) ListAgents(ctx context.Context, workspaceID, actorID string) ([]model.AgentSender, error) {
	viewer := normalizeActor(actorID)
	agents, err := s.store.ListAgents(ctx, normalizeScope(workspaceID), viewer)
	if err != nil {
		return nil, err
	}
	for i := range agents {
		agents[i] = redactAgentForViewer(agents[i], viewer)
	}
	return agents, nil
}

func (s *Service) CreateAgent(ctx context.Context, actorID string, in dao.CreateAgentInput) (model.AgentSender, error) {
	cleanName, err := requireNonEmpty(in.Name, "Agent 名称", 60)
	if err != nil {
		return model.AgentSender{}, err
	}
	cleanPlatform, err := requireNonEmpty(in.Platform, "Agent 平台", 32)
	if err != nil {
		return model.AgentSender{}, err
	}
	if len(cleanPlatform) > 32 {
		return model.AgentSender{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "Agent 平台超出长度限制")
	}
	in.OwnerID = normalizeActor(actorID)
	in.Name = cleanName
	in.Platform = strings.ToLower(cleanPlatform)
	in.RuntimeID = strings.TrimSpace(in.RuntimeID)
	in.Intro = strings.TrimSpace(in.Intro)
	in.Instructions = strings.TrimSpace(in.Instructions)
	in.Model = strings.TrimSpace(in.Model)
	in.GroupID = strings.TrimSpace(in.GroupID)
	return s.store.CreateAgent(ctx, in)
}

func (s *Service) MountAgentToWorkspace(ctx context.Context, workspaceID, agentID, actorID string) (model.AgentSender, error) {
	wsID, err := requireNonEmpty(workspaceID, "工作空间 ID", 80)
	if err != nil {
		return model.AgentSender{}, err
	}
	agID, err := requireNonEmpty(agentID, "Agent ID", 80)
	if err != nil {
		return model.AgentSender{}, err
	}
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, "", agID, actor); err != nil {
		return model.AgentSender{}, err
	}
	isMember, err := s.store.IsWorkspaceMember(ctx, wsID, actor)
	if err != nil {
		return model.AgentSender{}, err
	}
	if !isMember {
		return model.AgentSender{}, errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该工作空间成员，无法挂载 Agent")
	}
	return s.store.MountAgentToWorkspace(ctx, wsID, agID)
}

func (s *Service) UnmountAgentFromWorkspace(ctx context.Context, workspaceID, agentID, actorID string) (model.AgentSender, error) {
	wsID, err := requireNonEmpty(workspaceID, "工作空间 ID", 80)
	if err != nil {
		return model.AgentSender{}, err
	}
	agID, err := requireNonEmpty(agentID, "Agent ID", 80)
	if err != nil {
		return model.AgentSender{}, err
	}
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, "", agID, actor); err != nil {
		return model.AgentSender{}, err
	}
	isMember, err := s.store.IsWorkspaceMember(ctx, wsID, actor)
	if err != nil {
		return model.AgentSender{}, err
	}
	if !isMember {
		return model.AgentSender{}, errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该工作空间成员，无法卸载 Agent")
	}
	return s.store.UnmountAgentFromWorkspace(ctx, wsID, agID)
}

func (s *Service) RegisterDaemonAgent(ctx context.Context, actorID string, in dao.RegisterDaemonAgentInput) (model.AgentSender, error) {
	cleanPlatform, err := requireNonEmpty(in.Platform, "Agent 平台", 60)
	if err != nil {
		return model.AgentSender{}, err
	}
	cleanName, err := requireNonEmpty(in.Name, "Agent 名称", 60)
	if err != nil {
		return model.AgentSender{}, err
	}
	cleanRuntimeID, err := requireNonEmpty(in.RuntimeID, "Runtime ID", 120)
	if err != nil {
		return model.AgentSender{}, err
	}
	wakeState := strings.TrimSpace(in.WakeState)
	if wakeState == "" {
		wakeState = "online"
	}
	in.OwnerID = normalizeActor(actorID)
	in.Platform = strings.ToLower(cleanPlatform)
	in.Name = cleanName
	in.RuntimeID = cleanRuntimeID
	in.WakeState = wakeState
	return s.store.RegisterDaemonAgent(ctx, in)
}

func (s *Service) UpdateAgentRuntimeSkills(ctx context.Context, agentID, actorID string, runtimeSkills []model.SkillEntry) (model.AgentSender, error) {
	agID, err := requireNonEmpty(agentID, "Agent ID", 80)
	if err != nil {
		return model.AgentSender{}, err
	}
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, "", agID, actor); err != nil {
		return model.AgentSender{}, err
	}
	return s.store.UpdateAgentRuntimeSkills(ctx, agID, runtimeSkills)
}

func (s *Service) UpdateAgent(ctx context.Context, workspaceID, agentID, actorID string, patch dao.UpdateAgentPatch) (model.AgentSender, error) {
	wsID := normalizeScope(workspaceID)
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, wsID, agentID, actor); err != nil {
		return model.AgentSender{}, err
	}
	if patch.Name != nil {
		clean, err := requireNonEmpty(*patch.Name, "Agent 名称", 60)
		if err != nil {
			return model.AgentSender{}, err
		}
		patch.Name = &clean
	}
	return s.store.UpdateAgent(ctx, wsID, agentID, patch)
}

func (s *Service) UpdateAgentConfig(ctx context.Context, workspaceID, agentID, actorID string, patch dao.UpdateAgentConfigPatch) (model.AgentSender, error) {
	wsID := normalizeScope(workspaceID)
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, wsID, agentID, actor); err != nil {
		return model.AgentSender{}, err
	}
	if patch.PermissionMode != nil && *patch.PermissionMode != "private" && *patch.PermissionMode != "public_to" {
		return model.AgentSender{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "权限模式必须为 private 或 public_to")
	}
	if patch.ToolDetailsVisibility != nil && *patch.ToolDetailsVisibility != "everyone" && *patch.ToolDetailsVisibility != "restricted" {
		return model.AgentSender{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "工具详情可见性必须为 everyone 或 restricted")
	}
	if patch.MaxConcurrentTasks != nil && (*patch.MaxConcurrentTasks < 1 || *patch.MaxConcurrentTasks > 32) {
		return model.AgentSender{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "最大并发任务数必须在 1-32 之间")
	}
	return s.store.UpdateAgentConfig(ctx, wsID, agentID, patch)
}

func (s *Service) GetAgentEnv(ctx context.Context, workspaceID, agentID, actorID string) (map[string]string, error) {
	wsID := normalizeScope(workspaceID)
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, wsID, agentID, actor); err != nil {
		return nil, err
	}
	return s.store.GetAgentEnv(ctx, wsID, agentID)
}

func (s *Service) PutAgentEnv(ctx context.Context, workspaceID, agentID, actorID string, env map[string]string) (map[string]string, error) {
	wsID := normalizeScope(workspaceID)
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, wsID, agentID, actor); err != nil {
		return nil, err
	}
	return s.store.PutAgentEnv(ctx, wsID, agentID, env)
}

func (s *Service) UpdateAgentWakeMode(ctx context.Context, workspaceID, agentID, actorID, kind string, intervalMinutes int32) (model.AgentSender, error) {
	wsID := normalizeScope(workspaceID)
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, wsID, agentID, actor); err != nil {
		return model.AgentSender{}, err
	}
	switch kind {
	case "oncall", "paused":
		intervalMinutes = 0
	case "checkin":
		if !slices.Contains([]int32{5, 15, 30, 60}, intervalMinutes) {
			return model.AgentSender{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "巡检间隔必须为 5/15/30/60 分钟")
		}
	default:
		return model.AgentSender{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "唤醒模式必须为 oncall/checkin/paused")
	}
	return s.store.UpdateAgentWakeMode(ctx, wsID, agentID, kind, intervalMinutes)
}

func (s *Service) CreatePairingCode(ctx context.Context, workspaceID, groupID string) (model.PairingCode, error) {
	return s.store.CreatePairingCode(ctx, normalizeWorkspace(workspaceID), strings.TrimSpace(groupID))
}

func (s *Service) PairAgent(ctx context.Context, workspaceID, actorID, code, name, platform, groupID string) (model.AgentSender, error) {
	cleanCode, err := requireNonEmpty(code, "配对码", 32)
	if err != nil {
		return model.AgentSender{}, err
	}
	cleanName, err := requireNonEmpty(name, "Agent 名称", 60)
	if err != nil {
		return model.AgentSender{}, err
	}
	cleanPlatform := strings.ToLower(strings.TrimSpace(platform))
	if cleanPlatform == "" {
		cleanPlatform = "claude"
	}
	return s.store.PairAgent(ctx, normalizeWorkspace(workspaceID), normalizeActor(actorID), cleanCode, cleanName, cleanPlatform, strings.TrimSpace(groupID))
}

func (s *Service) ListWorkspaceSkills(ctx context.Context, workspaceID, actorID string) ([]model.SkillEntry, error) {
	return s.store.ListWorkspaceSkills(ctx, normalizeWorkspace(workspaceID), normalizeActor(actorID))
}

func (s *Service) ListAgentSkills(ctx context.Context, workspaceID, agentID, actorID string) ([]model.SkillEntry, []model.SkillEntry, error) {
	wsID := normalizeScope(workspaceID)
	viewer := normalizeActor(actorID)
	ag, err := s.store.GetAgent(ctx, wsID, agentID)
	if err != nil {
		return nil, nil, err
	}
	if ag.OwnerID == viewer {
		return ag.Skills, ag.RuntimeSkills, nil
	}
	return filterEnabledSkills(ag.Skills), filterEnabledSkills(ag.RuntimeSkills), nil
}

func (s *Service) SyncAgentSkills(ctx context.Context, workspaceID, agentID, actorID string) ([]model.SkillEntry, []model.SkillEntry, error) {
	wsID := normalizeScope(workspaceID)
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, wsID, agentID, actor); err != nil {
		return nil, nil, err
	}
	return s.store.SyncAgentSkills(ctx, wsID, agentID, actor)
}

func (s *Service) ToggleAgentSkill(ctx context.Context, workspaceID, agentID, actorID, skillKey, root string, enabled bool) ([]model.SkillEntry, []model.SkillEntry, error) {
	wsID := normalizeScope(workspaceID)
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, wsID, agentID, actor); err != nil {
		return nil, nil, err
	}
	if _, err := requireNonEmpty(skillKey, "技能标识", 80); err != nil {
		return nil, nil, err
	}
	return s.store.ToggleAgentSkill(ctx, wsID, agentID, strings.TrimSpace(skillKey), strings.TrimSpace(root), enabled)
}

func (s *Service) ImportAgentSkill(ctx context.Context, workspaceID, agentID, actorID, skillKey, root string) ([]model.SkillEntry, []model.SkillEntry, error) {
	wsID := normalizeScope(workspaceID)
	actor := normalizeActor(actorID)
	if _, err := s.requireAgentOwner(ctx, wsID, agentID, actor); err != nil {
		return nil, nil, err
	}
	if _, err := requireNonEmpty(skillKey, "技能标识", 80); err != nil {
		return nil, nil, err
	}
	return s.store.ImportAgentSkill(ctx, wsID, agentID, strings.TrimSpace(skillKey), strings.TrimSpace(root))
}

// ============================================================================
// Contacts & Knowledge
// ============================================================================

func (s *Service) ListContacts(ctx context.Context, workspaceID, actorID string) (model.ContactsBundle, error) {
	return s.store.ListContacts(ctx, normalizeScope(workspaceID), normalizeActor(actorID))
}

func (s *Service) RespondFriendRequest(ctx context.Context, workspaceID, actorID, requestID string, accept bool) error {
	return s.store.RespondFriendRequest(ctx, normalizeScope(workspaceID), normalizeActor(actorID), requestID, accept)
}

func (s *Service) RespondGroupInvitation(ctx context.Context, workspaceID, actorID, invitationID string, accept bool) (*model.ChatGroup, error) {
	return s.store.RespondGroupInvitation(ctx, normalizeScope(workspaceID), normalizeActor(actorID), invitationID, accept)
}

func (s *Service) ListKnowledgeFiles(ctx context.Context, workspaceID, groupID, actorID string) ([]model.KnowledgeFile, error) {
	return s.store.ListKnowledgeFiles(ctx, normalizeScope(workspaceID), groupID, normalizeActor(actorID))
}

func (s *Service) AddKnowledgeFile(ctx context.Context, workspaceID, groupID, actorID, name string, bytes int64, mimeType, url string) (model.KnowledgeFile, error) {
	cleanName, err := requireNonEmpty(name, "文件名", 200)
	if err != nil {
		return model.KnowledgeFile{}, err
	}
	if bytes < 0 || bytes > 10*1024*1024 {
		return model.KnowledgeFile{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "文件大小超出 10MB 限制")
	}
	return s.store.AddKnowledgeFile(ctx, normalizeScope(workspaceID), groupID, normalizeActor(actorID), cleanName, bytes, strings.TrimSpace(mimeType), strings.TrimSpace(url))
}

func (s *Service) DeleteKnowledgeFile(ctx context.Context, workspaceID, groupID, fileID, actorID string) error {
	return s.store.DeleteKnowledgeFile(ctx, normalizeScope(workspaceID), groupID, fileID, normalizeActor(actorID))
}
