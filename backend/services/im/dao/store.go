package dao

import (
	"context"

	"chatbot/backend/services/im/model"
)

type RegisterUserInput struct {
	Username    string
	Email       string
	Password    string
	DisplayName string
}

type UpdateWorkspacePatch struct {
	Name        *string
	Description *string
	IssuePrefix *string
}

type UpdateUserProfilePatch struct {
	Name                 *string
	Avatar               *string
	Intro                *string
	AcceptFriendRequests *bool
}

type UpdateUserSettingsPatch struct {
	NotificationsEnabled      *bool
	SoundEnabled              *bool
	VoiceDictationEnabled     *bool
	Density                   *string
	Theme                     *string
	AvatarTheme               *string
	LocalAgentFallbackConsent *bool
	Locale                    *string
	ExpandLongMessages        *bool
}

type CreateGroupInput struct {
	WorkspaceID string
	ActorID     string
	Name        string
	Topic       string
	Category    string
	AgentIDs    []string
	MemberIDs   []string
	IsDirect    bool
	Collab      *model.GroupCollabConfig
}

type UpdateGroupPatch struct {
	Name       *string
	Topic      *string
	Rules      *string
	Category   *string
	Visibility *string
	Pinned     *bool
	Muted      *bool
	JoinEmails *bool
	Collab     *model.GroupCollabConfig
}

// ContextResetOpKeyPrefix marks server-issued system messages that start a new
// conversation context in a group without deleting chat history.
const ContextResetOpKeyPrefix = "sys:context_reset:"

const DefaultAgentMaxConcurrentTasks = 20

type SendMessageInput struct {
	WorkspaceID string
	GroupID     string
	ActorID     string
	Text        string
	Attachments []model.MessageAttachment
	ReplyToSeq  *int64
	OpKey       string
}

type FinalizeStreamingInput struct {
	WorkspaceID string
	GroupID     string
	MessageID   string
	Text        string
	Reasoning   string
	Summary     string
	Parts       []model.ContentPart
	Status      string
}

type CreateIssueStatusInput struct {
	WorkspaceID string
	ActorID     string
	Key         string
	Name        string
	Description string
	Category    string
	Color       string
	Icon        string
}

type UpdateIssueStatusPatch struct {
	Name        *string
	Description *string
	Color       *string
	Icon        *string
	Position    *int32
	Archived    *bool
}

type CreateIssueInput struct {
	WorkspaceID string
	ActorID     string
	Title       string
	Description string
	Status      string
	Priority    string
	AssigneeIDs []string
	Collab      *model.GroupCollabConfig
}

type UpdateIssuePatch struct {
	Title       *string
	Description *string
	Status      *string
	Priority    *string
	AssigneeIDs *[]string
}

type UpdateAgentPatch struct {
	Name                 *string
	Avatar               *string
	Intro                *string
	AcceptFriendRequests *bool
}

type UpdateAgentConfigPatch struct {
	Instructions          *string
	ConversationStarters  *[]model.ConversationStarter
	RuntimeID             *string
	Model                 *string
	ThinkingLevel         *string
	MaxConcurrentTasks    *int32
	CustomArgs            *[]string
	MCPConfigJSON         *string
	PermissionMode        *string
	InvocationTargets     *[]model.InvocationTarget
	ToolDetailsVisibility *string
	Archived              *bool
}

type CreateAgentInput struct {
	OwnerID      string
	Name         string
	Platform     string
	RuntimeID    string
	Intro        string
	Instructions string
	Model        string
	GroupID      string
}

type RegisterDaemonAgentInput struct {
	OwnerID       string
	Platform      string
	Name          string
	RuntimeID     string
	WakeState     string
	RuntimeSkills []model.SkillEntry
	HasSkills     bool
}

type Store interface {
	// Authentication & Personal Access Tokens
	RegisterUser(ctx context.Context, in RegisterUserInput) (model.AuthAccount, error)
	AuthenticateUser(ctx context.Context, identifier, password string) (model.AuthAccount, error)
	GetAuthAccount(ctx context.Context, userID string) (model.AuthAccount, error)
	ChangePassword(ctx context.Context, actorID, oldPassword, newPassword string) error
	CreatePersonalAccessToken(ctx context.Context, actorID, name string, expiresInDays *int32) (model.CreatePATResult, error)
	ListPersonalAccessTokens(ctx context.Context, actorID string) ([]model.PersonalAccessToken, error)
	RevokePersonalAccessToken(ctx context.Context, actorID, tokenID string) error
	ResolvePersonalAccessToken(ctx context.Context, tokenHash string) (model.AuthAccount, error)

	// Workspaces
	ListWorkspaces(ctx context.Context, actorID string) ([]model.Workspace, error)
	CreateWorkspace(ctx context.Context, actorID, name, description, issuePrefix string) (model.Workspace, error)
	UpdateWorkspace(ctx context.Context, workspaceID string, patch UpdateWorkspacePatch) (model.Workspace, error)
	ListWorkspaceMembers(ctx context.Context, workspaceID string) ([]model.WorkspaceMember, error)
	IsWorkspaceMember(ctx context.Context, workspaceID, userID string) (bool, error)
	CreateWorkspaceInvite(ctx context.Context, workspaceID string) (model.WorkspaceInvite, error)
	JoinWorkspace(ctx context.Context, actorID, code string) (model.Workspace, model.WorkspaceMember, error)
	RemoveWorkspaceMember(ctx context.Context, workspaceID, actorID, targetUserID string) ([]string, error)

	// User & Settings
	GetUser(ctx context.Context, userID string) (model.HumanSender, error)
	UpdateUserProfile(ctx context.Context, userID string, patch UpdateUserProfilePatch) (model.HumanSender, error)
	GetUserSettings(ctx context.Context, userID string) (model.UserSettings, error)
	UpdateUserSettings(ctx context.Context, userID string, patch UpdateUserSettingsPatch) (model.UserSettings, error)

	// Groups
	ListGroups(ctx context.Context, workspaceID, viewerID string) ([]model.ChatGroup, error)
	GetGroup(ctx context.Context, workspaceID, groupID, viewerID string) (model.ChatGroup, error)
	CreateGroup(ctx context.Context, in CreateGroupInput) (model.ChatGroup, error)
	UpdateGroup(ctx context.Context, workspaceID, groupID, viewerID string, patch UpdateGroupPatch) (model.ChatGroup, error)
	AddGroupMember(ctx context.Context, workspaceID, groupID, memberID, viewerID string) (model.ChatGroup, error)
	RemoveGroupMember(ctx context.Context, workspaceID, groupID, memberID, viewerID string) (model.ChatGroup, error)
	DissolveGroup(ctx context.Context, workspaceID, groupID, actorID string) error
	MarkGroupRead(ctx context.Context, workspaceID, groupID, viewerID string, readSeq int64) (model.ChatGroup, error)

	// Messages
	ListMessages(ctx context.Context, workspaceID, groupID, viewerID string) ([]model.ChatMessage, error)
	SendMessage(ctx context.Context, in SendMessageInput) (model.ChatMessage, error)
	CreateStreamingMessage(ctx context.Context, workspaceID, groupID, senderID, viewerID string, replyToSeq *int64) (model.ChatMessage, error)
	FinalizeStreamingMessage(ctx context.Context, in FinalizeStreamingInput, viewerID string) (model.ChatMessage, error)
	RecallMessage(ctx context.Context, workspaceID, groupID, viewerID string, seq int64) (model.ChatMessage, error)
	ToggleReaction(ctx context.Context, workspaceID, groupID, actorID string, seq int64, emoji string) (model.ChatMessage, error)

	// Team Issues & Statuses
	ListIssueStatuses(ctx context.Context, workspaceID, actorID string, includeArchived bool) ([]model.IssueStatusEntry, error)
	CreateIssueStatus(ctx context.Context, in CreateIssueStatusInput) (model.IssueStatusEntry, error)
	UpdateIssueStatus(ctx context.Context, workspaceID, statusID, actorID string, patch UpdateIssueStatusPatch) (model.IssueStatusEntry, error)
	ReorderIssueStatuses(ctx context.Context, workspaceID, actorID string, statusIDs []string) ([]model.IssueStatusEntry, error)
	DeleteIssueStatus(ctx context.Context, workspaceID, statusID, actorID, fallbackStatusKey string) error
	ListIssues(ctx context.Context, workspaceID, actorID string) ([]model.TeamIssue, error)
	CreateIssue(ctx context.Context, in CreateIssueInput) (model.CreateIssueResult, error)
	UpdateIssue(ctx context.Context, workspaceID, issueID, actorID string, patch UpdateIssuePatch) (model.UpdateIssueResult, error)
	DeleteIssue(ctx context.Context, workspaceID, issueID, actorID string) error

	// Agents & Skills
	ListAgents(ctx context.Context, workspaceID, actorID string) ([]model.AgentSender, error)
	CreateAgent(ctx context.Context, in CreateAgentInput) (model.AgentSender, error)
	GetAgent(ctx context.Context, workspaceID, agentID string) (model.AgentSender, error)
	UpdateAgent(ctx context.Context, workspaceID, agentID string, patch UpdateAgentPatch) (model.AgentSender, error)
	UpdateAgentConfig(ctx context.Context, workspaceID, agentID string, patch UpdateAgentConfigPatch) (model.AgentSender, error)
	GetAgentEnv(ctx context.Context, workspaceID, agentID string) (map[string]string, error)
	PutAgentEnv(ctx context.Context, workspaceID, agentID string, env map[string]string) (map[string]string, error)
	UpdateAgentWakeMode(ctx context.Context, workspaceID, agentID, kind string, intervalMinutes int32) (model.AgentSender, error)
	CreatePairingCode(ctx context.Context, workspaceID, groupID string) (model.PairingCode, error)
	PairAgent(ctx context.Context, workspaceID, actorID, code, name, platform, groupID string) (model.AgentSender, error)
	MountAgentToWorkspace(ctx context.Context, workspaceID, agentID string) (model.AgentSender, error)
	UnmountAgentFromWorkspace(ctx context.Context, workspaceID, agentID string) (model.AgentSender, error)
	RegisterDaemonAgent(ctx context.Context, in RegisterDaemonAgentInput) (model.AgentSender, error)
	UpdateAgentRuntimeSkills(ctx context.Context, agentID string, runtimeSkills []model.SkillEntry) (model.AgentSender, error)
	ListWorkspaceSkills(ctx context.Context, workspaceID, actorID string) ([]model.SkillEntry, error)
	SyncAgentSkills(ctx context.Context, workspaceID, agentID, actorID string) ([]model.SkillEntry, []model.SkillEntry, error)
	ToggleAgentSkill(ctx context.Context, workspaceID, agentID, skillKey, root string, enabled bool) ([]model.SkillEntry, []model.SkillEntry, error)
	ImportAgentSkill(ctx context.Context, workspaceID, agentID, skillKey, root string) ([]model.SkillEntry, []model.SkillEntry, error)

	// Contacts & Knowledge
	ListContacts(ctx context.Context, workspaceID, actorID string) (model.ContactsBundle, error)
	RespondFriendRequest(ctx context.Context, workspaceID, actorID, requestID string, accept bool) error
	RespondGroupInvitation(ctx context.Context, workspaceID, actorID, invitationID string, accept bool) (*model.ChatGroup, error)
	ListKnowledgeFiles(ctx context.Context, workspaceID, groupID, viewerID string) ([]model.KnowledgeFile, error)
	AddKnowledgeFile(ctx context.Context, workspaceID, groupID, actorID, name string, bytes int64, mimeType, url string) (model.KnowledgeFile, error)
	DeleteKnowledgeFile(ctx context.Context, workspaceID, groupID, fileID, actorID string) error
}
