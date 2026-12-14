package dao

import (
	"encoding/json"
	"slices"
	"time"

	"chatbot/backend/services/im/model"
)

type workspaceRow struct {
	ID          string `gorm:"column:id;primaryKey"`
	Name        string `gorm:"column:name"`
	Slug        string `gorm:"column:slug"`
	Description string `gorm:"column:description"`
	IssuePrefix string `gorm:"column:issue_prefix"`
	AvatarURL   string `gorm:"column:avatar_url"`
	Kind        string `gorm:"column:kind"`
	IssueSeq    int    `gorm:"column:issue_seq"`
	CreatedAt   string `gorm:"column:created_at"`
}

func (workspaceRow) TableName() string { return "workspaces" }

func (r workspaceRow) toModel() model.Workspace {
	return model.Workspace{
		ID:          r.ID,
		Name:        r.Name,
		Slug:        r.Slug,
		Description: r.Description,
		IssuePrefix: r.IssuePrefix,
		AvatarURL:   r.AvatarURL,
		CreatedAt:   r.CreatedAt,
		Kind:        r.Kind,
	}
}

type workspaceMemberRow struct {
	ID          string `gorm:"column:id;primaryKey"`
	WorkspaceID string `gorm:"column:workspace_id"`
	UserID      string `gorm:"column:user_id"`
	Name        string `gorm:"column:name"`
	Avatar      string `gorm:"column:avatar"`
	Role        string `gorm:"column:role"`
	CreatedAt   string `gorm:"column:created_at"`
}

func (workspaceMemberRow) TableName() string { return "workspace_members" }

func (r workspaceMemberRow) toModel() model.WorkspaceMember {
	return model.WorkspaceMember{
		ID:          r.ID,
		WorkspaceID: r.WorkspaceID,
		UserID:      r.UserID,
		Name:        r.Name,
		Avatar:      r.Avatar,
		Role:        r.Role,
		CreatedAt:   r.CreatedAt,
	}
}

type workspaceInviteRow struct {
	Code        string `gorm:"column:code;primaryKey"`
	WorkspaceID string `gorm:"column:workspace_id"`
	ExpiresAt   string `gorm:"column:expires_at"`
}

func (workspaceInviteRow) TableName() string { return "workspace_invites" }

func (r workspaceInviteRow) toModel() model.WorkspaceInvite {
	return model.WorkspaceInvite{
		Code:        r.Code,
		WorkspaceID: r.WorkspaceID,
		ExpiresAt:   r.ExpiresAt,
	}
}

type userRow struct {
	ID                   string `gorm:"column:id;primaryKey"`
	Name                 string `gorm:"column:name"`
	Avatar               string `gorm:"column:avatar"`
	Intro                string `gorm:"column:intro"`
	AcceptFriendRequests bool   `gorm:"column:accept_friend_requests"`
	CardCode             string `gorm:"column:card_code"`
	SettingsJSON         string `gorm:"column:settings_json;type:jsonb"`
}

func (userRow) TableName() string { return "users" }

func (r userRow) toModel(isSelf bool) model.HumanSender {
	return model.HumanSender{
		ID:                   r.ID,
		Name:                 r.Name,
		Avatar:               r.Avatar,
		IsSelf:               isSelf,
		Intro:                r.Intro,
		AcceptFriendRequests: r.AcceptFriendRequests,
		CardCode:             r.CardCode,
	}
}

func (r userRow) settings() model.UserSettings {
	st := defaultUserSettings()
	if r.SettingsJSON != "" && r.SettingsJSON != "{}" && r.SettingsJSON != "null" {
		_ = json.Unmarshal([]byte(r.SettingsJSON), &st)
	}
	return st
}

type userCredentialRow struct {
	UserID       string `gorm:"column:user_id;primaryKey"`
	Username     string `gorm:"column:username"`
	Email        string `gorm:"column:email"`
	PasswordHash string `gorm:"column:password_hash"`
	CreatedAt    string `gorm:"column:created_at"`
	UpdatedAt    string `gorm:"column:updated_at"`
}

func (userCredentialRow) TableName() string { return "user_credentials" }

func (r userCredentialRow) toModel() model.UserCredential {
	return model.UserCredential{
		UserID:       r.UserID,
		Username:     r.Username,
		Email:        r.Email,
		PasswordHash: r.PasswordHash,
		CreatedAt:    r.CreatedAt,
		UpdatedAt:    r.UpdatedAt,
	}
}

type personalAccessTokenRow struct {
	ID          string `gorm:"column:id;primaryKey"`
	UserID      string `gorm:"column:user_id"`
	Name        string `gorm:"column:name"`
	TokenPrefix string `gorm:"column:token_prefix"`
	TokenHash   string `gorm:"column:token_hash"`
	LastUsedAt  string `gorm:"column:last_used_at"`
	ExpiresAt   string `gorm:"column:expires_at"`
	RevokedAt   string `gorm:"column:revoked_at"`
	CreatedAt   string `gorm:"column:created_at"`
}

func (personalAccessTokenRow) TableName() string { return "personal_access_tokens" }

func (r personalAccessTokenRow) toModel() model.PersonalAccessToken {
	return model.PersonalAccessToken{
		ID:          r.ID,
		UserID:      r.UserID,
		Name:        r.Name,
		TokenPrefix: r.TokenPrefix,
		LastUsedAt:  r.LastUsedAt,
		ExpiresAt:   r.ExpiresAt,
		RevokedAt:   r.RevokedAt,
		CreatedAt:   r.CreatedAt,
	}
}

type agentRow struct {
	ID                       string `gorm:"column:id;primaryKey"`
	WorkspaceID              string `gorm:"column:workspace_id"`
	OwnerID                  string `gorm:"column:owner_id"`
	OwnerName                string `gorm:"column:owner_name"`
	Name                     string `gorm:"column:name"`
	Avatar                   string `gorm:"column:avatar"`
	Platform                 string `gorm:"column:platform"`
	Badge                    string `gorm:"column:badge"`
	WakeState                string `gorm:"column:wake_state"`
	WakeModeKind             string `gorm:"column:wake_mode_kind"`
	WakeIntervalMinutes      int32  `gorm:"column:wake_interval_minutes"`
	Intro                    string `gorm:"column:intro"`
	Instructions             string `gorm:"column:instructions"`
	ConversationStartersJSON string `gorm:"column:conversation_starters_json;type:jsonb"`
	RuntimeID                string `gorm:"column:runtime_id"`
	Model                    string `gorm:"column:model"`
	ThinkingLevel            string `gorm:"column:thinking_level"`
	MaxConcurrentTasks       int32  `gorm:"column:max_concurrent_tasks"`
	CustomArgsJSON           string `gorm:"column:custom_args_json;type:jsonb"`
	CustomEnvJSON            string `gorm:"column:custom_env_json;type:jsonb"`
	MCPConfigJSON            string `gorm:"column:mcp_config_json"`
	PermissionMode           string `gorm:"column:permission_mode"`
	InvocationTargetsJSON    string `gorm:"column:invocation_targets_json;type:jsonb"`
	ToolDetailsVisibility    string `gorm:"column:tool_details_visibility"`
	ArchivedAt               string `gorm:"column:archived_at"`
	AcceptFriendRequests     bool   `gorm:"column:accept_friend_requests"`
	CardCode                 string `gorm:"column:card_code"`
	SkillsJSON               string `gorm:"column:skills_json;type:jsonb"`
	RuntimeSkillsJSON        string `gorm:"column:runtime_skills_json;type:jsonb"`
	SortOrder                int32  `gorm:"column:sort_order"`
	CreatedAt                string `gorm:"column:created_at"`
}

func (agentRow) TableName() string { return "agents" }

func (r agentRow) customEnv() map[string]string {
	out := make(map[string]string)
	if r.CustomEnvJSON != "" && r.CustomEnvJSON != "{}" && r.CustomEnvJSON != "null" {
		_ = json.Unmarshal([]byte(r.CustomEnvJSON), &out)
	}
	return out
}

func (r agentRow) toModel(mountedWorkspaceIDs []string) model.AgentSender {
	env := r.customEnv()
	return model.AgentSender{
		ID:                    r.ID,
		WorkspaceID:           r.WorkspaceID,
		OwnerID:               r.OwnerID,
		OwnerName:             r.OwnerName,
		Name:                  r.Name,
		Avatar:                r.Avatar,
		Platform:              r.Platform,
		Badge:                 r.Badge,
		WakeState:             r.WakeState,
		WakeModeKind:          r.WakeModeKind,
		WakeIntervalMinutes:   r.WakeIntervalMinutes,
		Intro:                 r.Intro,
		Instructions:          r.Instructions,
		ConversationStarters:  unmarshalJSONSlice[model.ConversationStarter](r.ConversationStartersJSON),
		RuntimeID:             r.RuntimeID,
		Model:                 r.Model,
		ThinkingLevel:         r.ThinkingLevel,
		MaxConcurrentTasks:    r.MaxConcurrentTasks,
		CustomArgs:            unmarshalJSONSlice[string](r.CustomArgsJSON),
		HasCustomEnv:          len(env) > 0,
		CustomEnvKeyCount:     int32(len(env)),
		MCPConfigJSON:         r.MCPConfigJSON,
		PermissionMode:        r.PermissionMode,
		InvocationTargets:     unmarshalJSONSlice[model.InvocationTarget](r.InvocationTargetsJSON),
		ToolDetailsVisibility: r.ToolDetailsVisibility,
		ArchivedAt:            r.ArchivedAt,
		AcceptFriendRequests:  r.AcceptFriendRequests,
		CardCode:              r.CardCode,
		Skills:                unmarshalJSONSlice[model.SkillEntry](r.SkillsJSON),
		RuntimeSkills:         unmarshalJSONSlice[model.SkillEntry](r.RuntimeSkillsJSON),
		MountedWorkspaceIDs:   slices.Clone(mountedWorkspaceIDs),
	}
}

func agentRowFromModel(ag model.AgentSender, env map[string]string, sortOrder int32, createdAt string) agentRow {
	if env == nil {
		env = map[string]string{}
	}
	return agentRow{
		ID:                       ag.ID,
		WorkspaceID:              ag.WorkspaceID,
		OwnerID:                  ag.OwnerID,
		OwnerName:                ag.OwnerName,
		Name:                     ag.Name,
		Avatar:                   ag.Avatar,
		Platform:                 ag.Platform,
		Badge:                    ag.Badge,
		WakeState:                ag.WakeState,
		WakeModeKind:             ag.WakeModeKind,
		WakeIntervalMinutes:      ag.WakeIntervalMinutes,
		Intro:                    ag.Intro,
		Instructions:             ag.Instructions,
		ConversationStartersJSON: mustJSON(ag.ConversationStarters, "[]"),
		RuntimeID:                ag.RuntimeID,
		Model:                    ag.Model,
		ThinkingLevel:            ag.ThinkingLevel,
		MaxConcurrentTasks:       ag.MaxConcurrentTasks,
		CustomArgsJSON:           mustJSON(ag.CustomArgs, "[]"),
		CustomEnvJSON:            mustJSON(env, "{}"),
		MCPConfigJSON:            ag.MCPConfigJSON,
		PermissionMode:           ag.PermissionMode,
		InvocationTargetsJSON:    mustJSON(ag.InvocationTargets, "[]"),
		ToolDetailsVisibility:    ag.ToolDetailsVisibility,
		ArchivedAt:               ag.ArchivedAt,
		AcceptFriendRequests:     ag.AcceptFriendRequests,
		CardCode:                 ag.CardCode,
		SkillsJSON:               mustJSON(ag.Skills, "[]"),
		RuntimeSkillsJSON:        mustJSON(ag.RuntimeSkills, "[]"),
		SortOrder:                sortOrder,
		CreatedAt:                createdAt,
	}
}

type workspaceAgentBindingRow struct {
	WorkspaceID string `gorm:"column:workspace_id;primaryKey"`
	AgentID     string `gorm:"column:agent_id;primaryKey"`
	CreatedAt   string `gorm:"column:created_at"`
}

func (workspaceAgentBindingRow) TableName() string { return "workspace_agent_bindings" }

type pairingCodeRow struct {
	Code        string `gorm:"column:code;primaryKey"`
	WorkspaceID string `gorm:"column:workspace_id"`
	GroupID     string `gorm:"column:group_id"`
	ExpiresAt   string `gorm:"column:expires_at"`
	CommandHint string `gorm:"column:command_hint"`
}

func (pairingCodeRow) TableName() string { return "pairing_codes" }

func (r pairingCodeRow) toModel() model.PairingCode {
	return model.PairingCode{
		Code:        r.Code,
		WorkspaceID: r.WorkspaceID,
		GroupID:     r.GroupID,
		ExpiresAt:   r.ExpiresAt,
		CommandHint: r.CommandHint,
	}
}

type groupRow struct {
	ID                  string  `gorm:"column:id;primaryKey"`
	WorkspaceID         string  `gorm:"column:workspace_id"`
	Name                string  `gorm:"column:name"`
	Topic               string  `gorm:"column:topic"`
	Category            string  `gorm:"column:category"`
	UnreadCount         int32   `gorm:"column:unread_count"`
	LastSeq             int64   `gorm:"column:last_seq"`
	ReadSeq             int64   `gorm:"column:read_seq"`
	MemberIDsJSON       string  `gorm:"column:member_ids_json;type:jsonb"`
	MemberSnapshotsJSON string  `gorm:"column:member_snapshots_json;type:jsonb"`
	Pinned              bool    `gorm:"column:pinned"`
	Muted               bool    `gorm:"column:muted"`
	JoinEmails          bool    `gorm:"column:join_emails"`
	Visibility          string  `gorm:"column:visibility"`
	Rules               string  `gorm:"column:rules"`
	CreatedAt           string  `gorm:"column:created_at"`
	OwnerID             string  `gorm:"column:owner_id"`
	IsDirect            bool    `gorm:"column:is_direct"`
	CollabJSON          *string `gorm:"column:collab_json;type:jsonb"`
	IsSample            bool    `gorm:"column:is_sample"`
	LastMessagePreview  string  `gorm:"column:last_message_preview"`
	UpdatedAt           string  `gorm:"column:updated_at"`
	IssueID             string  `gorm:"column:issue_id"`
	IssueIdentifier     string  `gorm:"column:issue_identifier"`
}

func (groupRow) TableName() string { return "groups" }

type groupMemberReadRow struct {
	GroupID   string    `gorm:"column:group_id;primaryKey"`
	UserID    string    `gorm:"column:user_id;primaryKey"`
	ReadSeq   int64     `gorm:"column:read_seq"`
	UpdatedAt time.Time `gorm:"column:updated_at"`
}

func (groupMemberReadRow) TableName() string { return "group_member_reads" }

type groupMemberPrefRow struct {
	GroupID   string `gorm:"column:group_id;primaryKey"`
	UserID    string `gorm:"column:user_id;primaryKey"`
	Pinned    bool   `gorm:"column:pinned"`
	Muted     bool   `gorm:"column:muted"`
	UpdatedAt string `gorm:"column:updated_at"`
}

func (groupMemberPrefRow) TableName() string { return "group_member_prefs" }

func groupRowFromModel(g model.ChatGroup) groupRow {
	memberIDs := make([]string, 0, len(g.Members))
	for _, m := range g.Members {
		memberIDs = append(memberIDs, m.ID)
	}
	var collabJSON *string
	if g.Collab != nil {
		raw := mustJSON(g.Collab, "{}")
		collabJSON = &raw
	}
	return groupRow{
		ID:                  g.ID,
		WorkspaceID:         g.WorkspaceID,
		Name:                g.Name,
		Topic:               g.Topic,
		Category:            g.Category,
		UnreadCount:         g.UnreadCount,
		LastSeq:             g.LastSeq,
		ReadSeq:             g.ReadSeq,
		MemberIDsJSON:       mustJSON(memberIDs, "[]"),
		MemberSnapshotsJSON: mustJSON(g.Members, "[]"),
		Pinned:              g.Pinned,
		Muted:               g.Muted,
		JoinEmails:          g.JoinEmails,
		Visibility:          g.Visibility,
		Rules:               g.Rules,
		CreatedAt:           g.CreatedAt,
		OwnerID:             g.OwnerID,
		IsDirect:            g.IsDirect,
		CollabJSON:          collabJSON,
		IsSample:            g.IsSample,
		LastMessagePreview:  g.LastMessagePreview,
		UpdatedAt:           g.UpdatedAt,
		IssueID:             g.IssueID,
		IssueIdentifier:     g.IssueIdentifier,
	}
}

func (r groupRow) toModel(members []model.Sender) model.ChatGroup {
	var collab *model.GroupCollabConfig
	if r.CollabJSON != nil && *r.CollabJSON != "" && *r.CollabJSON != "null" {
		var c model.GroupCollabConfig
		if err := json.Unmarshal([]byte(*r.CollabJSON), &c); err == nil {
			collab = &c
		}
	}
	return model.ChatGroup{
		ID:                 r.ID,
		WorkspaceID:        r.WorkspaceID,
		Name:               r.Name,
		Topic:              r.Topic,
		Category:           r.Category,
		UnreadCount:        r.UnreadCount,
		LastSeq:            r.LastSeq,
		ReadSeq:            r.ReadSeq,
		Members:            members,
		Pinned:             r.Pinned,
		Muted:              r.Muted,
		JoinEmails:         r.JoinEmails,
		Visibility:         r.Visibility,
		Rules:              r.Rules,
		CreatedAt:          r.CreatedAt,
		OwnerID:            r.OwnerID,
		IsDirect:           r.IsDirect,
		Collab:             collab,
		IsSample:           r.IsSample,
		LastMessagePreview: r.LastMessagePreview,
		UpdatedAt:          r.UpdatedAt,
		IssueID:            r.IssueID,
		IssueIdentifier:    r.IssueIdentifier,
	}
}

type messageRow struct {
	ID              string `gorm:"column:id;primaryKey"`
	GroupID         string `gorm:"column:group_id"`
	WorkspaceID     string `gorm:"column:workspace_id"`
	Seq             int64  `gorm:"column:seq"`
	OpKey           string `gorm:"column:op_key"`
	Kind            string `gorm:"column:kind"`
	SenderJSON      string `gorm:"column:sender_json;type:jsonb"`
	Text            string `gorm:"column:text"`
	PartsJSON       string `gorm:"column:parts_json;type:jsonb"`
	Summary         string `gorm:"column:summary"`
	Reasoning       string `gorm:"column:reasoning"`
	AttachmentsJSON string `gorm:"column:attachments_json;type:jsonb"`
	ReplyToSeq      *int64 `gorm:"column:reply_to_seq"`
	ReadByIDsJSON   string `gorm:"column:read_by_ids_json;type:jsonb"`
	ReactionsJSON   string `gorm:"column:reactions_json;type:jsonb"`
	CreatedAt       string `gorm:"column:created_at"`
	Status          string `gorm:"column:status"`
}

func (messageRow) TableName() string { return "messages" }

func messageRowFromModel(workspaceID string, m model.ChatMessage) messageRow {
	var replyTo *int64
	if m.ReplyToSeq != nil {
		v := *m.ReplyToSeq
		replyTo = &v
	}
	return messageRow{
		ID:              m.ID,
		GroupID:         m.GroupID,
		WorkspaceID:     workspaceID,
		Seq:             m.Seq,
		OpKey:           m.OpKey,
		Kind:            m.Kind,
		SenderJSON:      mustJSON(m.Sender, "{}"),
		Text:            m.Text,
		PartsJSON:       mustJSON(m.Parts, "[]"),
		Summary:         m.Summary,
		Reasoning:       m.Reasoning,
		AttachmentsJSON: mustJSON(m.Attachments, "[]"),
		ReplyToSeq:      replyTo,
		ReadByIDsJSON:   mustJSON(m.ReadByIDs, "[]"),
		ReactionsJSON:   mustJSON(m.Reactions, "[]"),
		CreatedAt:       m.CreatedAt,
		Status:          m.Status,
	}
}

func (r messageRow) toModel(viewerID string) model.ChatMessage {
	var sender model.Sender
	if r.SenderJSON != "" && r.SenderJSON != "null" {
		_ = json.Unmarshal([]byte(r.SenderJSON), &sender)
	}
	if sender.Kind == "human" {
		sender.IsSelf = sender.ID == viewerID
	}
	var replyTo *int64
	if r.ReplyToSeq != nil {
		v := *r.ReplyToSeq
		replyTo = &v
	}
	return model.ChatMessage{
		ID:          r.ID,
		GroupID:     r.GroupID,
		Seq:         r.Seq,
		OpKey:       r.OpKey,
		Kind:        r.Kind,
		Sender:      sender,
		Text:        r.Text,
		Parts:       unmarshalJSONSlice[model.ContentPart](r.PartsJSON),
		Summary:     r.Summary,
		Reasoning:   r.Reasoning,
		Attachments: unmarshalJSONSlice[model.MessageAttachment](r.AttachmentsJSON),
		ReplyToSeq:  replyTo,
		ReadByIDs:   unmarshalJSONSlice[string](r.ReadByIDsJSON),
		Reactions:   unmarshalJSONSlice[model.MessageReaction](r.ReactionsJSON),
		CreatedAt:   r.CreatedAt,
		Status:      r.Status,
	}
}

type issueStatusRow struct {
	ID          string `gorm:"column:id;primaryKey"`
	WorkspaceID string `gorm:"column:workspace_id"`
	Key         string `gorm:"column:key"`
	Name        string `gorm:"column:name"`
	Description string `gorm:"column:description"`
	Category    string `gorm:"column:category"`
	Color       string `gorm:"column:color"`
	Icon        string `gorm:"column:icon"`
	IsSystem    bool   `gorm:"column:is_system"`
	Position    int32  `gorm:"column:position"`
	ArchivedAt  string `gorm:"column:archived_at"`
	CreatedAt   string `gorm:"column:created_at"`
	UpdatedAt   string `gorm:"column:updated_at"`
}

func (issueStatusRow) TableName() string { return "issue_statuses" }

func issueStatusRowFromModel(st model.IssueStatusEntry) issueStatusRow {
	return issueStatusRow{
		ID:          st.ID,
		WorkspaceID: st.WorkspaceID,
		Key:         st.Key,
		Name:        st.Name,
		Description: st.Description,
		Category:    st.Category,
		Color:       st.Color,
		Icon:        st.Icon,
		IsSystem:    st.IsSystem,
		Position:    st.Position,
		ArchivedAt:  st.ArchivedAt,
		CreatedAt:   st.CreatedAt,
		UpdatedAt:   st.UpdatedAt,
	}
}

func (r issueStatusRow) toModel() model.IssueStatusEntry {
	return model.IssueStatusEntry{
		ID:          r.ID,
		WorkspaceID: r.WorkspaceID,
		Key:         r.Key,
		Name:        r.Name,
		Description: r.Description,
		Category:    r.Category,
		Color:       r.Color,
		Icon:        r.Icon,
		IsSystem:    r.IsSystem,
		Position:    r.Position,
		ArchivedAt:  r.ArchivedAt,
		CreatedAt:   r.CreatedAt,
		UpdatedAt:   r.UpdatedAt,
	}
}

type issueRow struct {
	ID              string `gorm:"column:id;primaryKey"`
	WorkspaceID     string `gorm:"column:workspace_id"`
	Identifier      string `gorm:"column:identifier"`
	Title           string `gorm:"column:title"`
	Description     string `gorm:"column:description"`
	Status          string `gorm:"column:status"`
	Priority        string `gorm:"column:priority"`
	AssigneeIDsJSON string `gorm:"column:assignee_ids_json;type:jsonb"`
	GroupID         string `gorm:"column:group_id"`
	ChatMode        string `gorm:"column:chat_mode"`
	CreatedAt       string `gorm:"column:created_at"`
	UpdatedAt       string `gorm:"column:updated_at"`
}

func (issueRow) TableName() string { return "issues" }

func issueRowFromModel(it model.TeamIssue) issueRow {
	return issueRow{
		ID:              it.ID,
		WorkspaceID:     it.WorkspaceID,
		Identifier:      it.Identifier,
		Title:           it.Title,
		Description:     it.Description,
		Status:          it.Status,
		Priority:        it.Priority,
		AssigneeIDsJSON: mustJSON(it.AssigneeIDs, "[]"),
		GroupID:         it.GroupID,
		ChatMode:        it.ChatMode,
		CreatedAt:       it.CreatedAt,
		UpdatedAt:       it.UpdatedAt,
	}
}

func (r issueRow) toModel() model.TeamIssue {
	return model.TeamIssue{
		ID:          r.ID,
		WorkspaceID: r.WorkspaceID,
		Identifier:  r.Identifier,
		Title:       r.Title,
		Description: r.Description,
		Status:      r.Status,
		Priority:    r.Priority,
		AssigneeIDs: unmarshalJSONSlice[string](r.AssigneeIDsJSON),
		GroupID:     r.GroupID,
		ChatMode:    r.ChatMode,
		CreatedAt:   r.CreatedAt,
		UpdatedAt:   r.UpdatedAt,
	}
}

type userContactsRow struct {
	UserID               string `gorm:"column:user_id;primaryKey"`
	FriendsJSON          string `gorm:"column:friends_json;type:jsonb"`
	FriendRequestsJSON   string `gorm:"column:friend_requests_json;type:jsonb"`
	GroupInvitationsJSON string `gorm:"column:group_invitations_json;type:jsonb"`
}

func (userContactsRow) TableName() string { return "user_contacts" }

func (r userContactsRow) toModel() model.ContactsBundle {
	return model.ContactsBundle{
		Friends:          unmarshalJSONSlice[model.Sender](r.FriendsJSON),
		FriendRequests:   unmarshalJSONSlice[model.FriendRequest](r.FriendRequestsJSON),
		GroupInvitations: unmarshalJSONSlice[model.GroupInvitation](r.GroupInvitationsJSON),
	}
}

type knowledgeFileRow struct {
	ID             string `gorm:"column:id;primaryKey"`
	WorkspaceID    string `gorm:"column:workspace_id"`
	GroupID        string `gorm:"column:group_id"`
	Name           string `gorm:"column:name"`
	Bytes          int64  `gorm:"column:bytes"`
	MimeType       string `gorm:"column:mime_type"`
	UploadedByJSON string `gorm:"column:uploaded_by_json;type:jsonb"`
	UploadedAt     string `gorm:"column:uploaded_at"`
	URL            string `gorm:"column:url"`
}

func (knowledgeFileRow) TableName() string { return "knowledge_files" }

func knowledgeFileRowFromModel(workspaceID string, f model.KnowledgeFile) knowledgeFileRow {
	return knowledgeFileRow{
		ID:             f.ID,
		WorkspaceID:    workspaceID,
		GroupID:        f.GroupID,
		Name:           f.Name,
		Bytes:          f.Bytes,
		MimeType:       f.MimeType,
		UploadedByJSON: mustJSON(f.UploadedBy, "{}"),
		UploadedAt:     f.UploadedAt,
		URL:            f.URL,
	}
}

func (r knowledgeFileRow) toModel(viewerID string) model.KnowledgeFile {
	var sender model.Sender
	if r.UploadedByJSON != "" && r.UploadedByJSON != "null" {
		_ = json.Unmarshal([]byte(r.UploadedByJSON), &sender)
	}
	if sender.Kind == "human" {
		sender.IsSelf = sender.ID == viewerID
	}
	return model.KnowledgeFile{
		ID:         r.ID,
		GroupID:    r.GroupID,
		Name:       r.Name,
		Bytes:      r.Bytes,
		MimeType:   r.MimeType,
		UploadedBy: sender,
		UploadedAt: r.UploadedAt,
		URL:        r.URL,
	}
}

type workspaceSkillRow struct {
	ID          string `gorm:"column:id;primaryKey"`
	WorkspaceID string `gorm:"column:workspace_id"`
	Key         string `gorm:"column:key"`
	Name        string `gorm:"column:name"`
	Description string `gorm:"column:description"`
	Root        string `gorm:"column:root"`
	Plugin      string `gorm:"column:plugin"`
	Enabled     bool   `gorm:"column:enabled"`
	SourcePath  string `gorm:"column:source_path"`
}

func (workspaceSkillRow) TableName() string { return "workspace_skills" }

func workspaceSkillRowFromModel(workspaceID string, sk model.SkillEntry) workspaceSkillRow {
	return workspaceSkillRow{
		ID:          sk.ID,
		WorkspaceID: workspaceID,
		Key:         sk.Key,
		Name:        sk.Name,
		Description: sk.Description,
		Root:        sk.Root,
		Plugin:      sk.Plugin,
		Enabled:     sk.Enabled,
		SourcePath:  sk.SourcePath,
	}
}

func (r workspaceSkillRow) toModel() model.SkillEntry {
	return model.SkillEntry{
		ID:          r.ID,
		Key:         r.Key,
		Name:        r.Name,
		Description: r.Description,
		Root:        r.Root,
		Plugin:      r.Plugin,
		Enabled:     r.Enabled,
		SourcePath:  r.SourcePath,
	}
}

func mustJSON(v any, fallback string) string {
	b, err := json.Marshal(v)
	if err != nil || len(b) == 0 || string(b) == "null" {
		return fallback
	}
	return string(b)
}

func unmarshalJSONSlice[T any](raw string) []T {
	if raw == "" || raw == "null" || raw == "[]" {
		return nil
	}
	var out []T
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil
	}
	return out
}
