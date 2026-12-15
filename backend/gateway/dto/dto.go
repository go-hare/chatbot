package dto

import (
	"encoding/json"

	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/services/im/model"
)

type PingResponse struct {
	Message   string `json:"message"`
	RequestID string `json:"requestId"`
}

type Workspace struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Slug        string `json:"slug"`
	Description string `json:"description"`
	IssuePrefix string `json:"issuePrefix"`
	AvatarURL   string `json:"avatarUrl,omitempty"`
	CreatedAt   string `json:"createdAt"`
	Kind        string `json:"kind"`
}

type WorkspaceMember struct {
	ID          string `json:"id"`
	WorkspaceID string `json:"workspaceId"`
	UserID      string `json:"userId"`
	Name        string `json:"name"`
	Avatar      string `json:"avatar,omitempty"`
	Role        string `json:"role"`
	CreatedAt   string `json:"createdAt"`
}

type WorkspaceInvite struct {
	Code        string `json:"code"`
	WorkspaceID string `json:"workspaceId"`
	ExpiresAt   string `json:"expiresAt"`
}

type JoinWorkspaceResponse struct {
	Workspace Workspace       `json:"workspace"`
	Member    WorkspaceMember `json:"member"`
}

type WakeMode struct {
	Kind            string `json:"kind"`
	IntervalMinutes int32  `json:"intervalMinutes,omitempty"`
}

type HumanSender struct {
	Kind                 string `json:"kind"`
	ID                   string `json:"id"`
	Name                 string `json:"name"`
	Avatar               string `json:"avatar,omitempty"`
	IsSelf               bool   `json:"isSelf,omitempty"`
	Intro                string `json:"intro,omitempty"`
	AcceptFriendRequests bool   `json:"acceptFriendRequests"`
	CardCode             string `json:"cardCode,omitempty"`
}

type AuthAccount struct {
	UserID   string      `json:"userId"`
	Username string      `json:"username"`
	Email    string      `json:"email"`
	User     HumanSender `json:"user"`
}

type PersonalAccessToken struct {
	ID          string `json:"id"`
	UserID      string `json:"userId"`
	Name        string `json:"name"`
	TokenPrefix string `json:"tokenPrefix"`
	LastUsedAt  string `json:"lastUsedAt,omitempty"`
	ExpiresAt   string `json:"expiresAt,omitempty"`
	RevokedAt   string `json:"revokedAt,omitempty"`
	CreatedAt   string `json:"createdAt"`
}

type UserSettings struct {
	NotificationsEnabled      bool   `json:"notificationsEnabled"`
	SoundEnabled              bool   `json:"soundEnabled"`
	VoiceDictationEnabled     bool   `json:"voiceDictationEnabled"`
	Density                   string `json:"density"`
	Theme                     string `json:"theme"`
	AvatarTheme               string `json:"avatarTheme"`
	LocalAgentFallbackConsent bool   `json:"localAgentFallbackConsent"`
	Locale                    string `json:"locale,omitempty"`
	ExpandLongMessages        bool   `json:"expandLongMessages"`
}

type SkillEntry struct {
	ID          string `json:"id"`
	Key         string `json:"key"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Root        string `json:"root"`
	Plugin      string `json:"plugin,omitempty"`
	Enabled     bool   `json:"enabled"`
	SourcePath  string `json:"sourcePath,omitempty"`
}

type ConversationStarter struct {
	Label  string `json:"label"`
	Prompt string `json:"prompt"`
}

type InvocationTarget struct {
	TargetType string `json:"targetType"`
	TargetID   string `json:"targetId"`
}

type AgentSender struct {
	Kind                  string                `json:"kind"`
	ID                    string                `json:"id"`
	WorkspaceID           string                `json:"workspaceId"`
	OwnerID               string                `json:"ownerId"`
	OwnerName             string                `json:"ownerName"`
	Name                  string                `json:"name"`
	Avatar                string                `json:"avatar,omitempty"`
	Platform              string                `json:"platform"`
	Badge                 string                `json:"badge"`
	WakeState             string                `json:"wakeState"`
	WakeMode              *WakeMode             `json:"wakeMode,omitempty"`
	Intro                 string                `json:"intro,omitempty"`
	Instructions          string                `json:"instructions,omitempty"`
	ConversationStarters  []ConversationStarter `json:"conversationStarters"`
	RuntimeID             string                `json:"runtimeId,omitempty"`
	Model                 string                `json:"model,omitempty"`
	ThinkingLevel         string                `json:"thinkingLevel,omitempty"`
	Workdir               string                `json:"workdir,omitempty"`
	MaxConcurrentTasks    int32                 `json:"maxConcurrentTasks"`
	CustomArgs            []string              `json:"customArgs"`
	HasCustomEnv          bool                  `json:"hasCustomEnv"`
	CustomEnvKeyCount     int32                 `json:"customEnvKeyCount"`
	MCPConfigJSON         string                `json:"mcpConfigJson,omitempty"`
	MCPConfigRedacted     bool                  `json:"mcpConfigRedacted"`
	PermissionMode        string                `json:"permissionMode"`
	InvocationTargets     []InvocationTarget    `json:"invocationTargets"`
	ToolDetailsVisibility string                `json:"toolDetailsVisibility"`
	ArchivedAt            string                `json:"archivedAt,omitempty"`
	AcceptFriendRequests  bool                  `json:"acceptFriendRequests"`
	CardCode              string                `json:"cardCode,omitempty"`
	Skills                []SkillEntry          `json:"skills"`
	RuntimeSkills         []SkillEntry          `json:"runtimeSkills"`
	MountedWorkspaceIDs   []string              `json:"mountedWorkspaceIds"`
}

type Sender struct {
	Kind                 string    `json:"kind"`
	ID                   string    `json:"id"`
	Name                 string    `json:"name"`
	Avatar               string    `json:"avatar,omitempty"`
	IsSelf               bool      `json:"isSelf,omitempty"`
	Intro                string    `json:"intro,omitempty"`
	AcceptFriendRequests bool      `json:"acceptFriendRequests,omitempty"`
	CardCode             string    `json:"cardCode,omitempty"`
	Platform             string    `json:"platform,omitempty"`
	Badge                string    `json:"badge,omitempty"`
	WakeState            string    `json:"wakeState,omitempty"`
	WakeMode             *WakeMode `json:"wakeMode,omitempty"`
	OwnerID              string    `json:"ownerId,omitempty"`
	OwnerName            string    `json:"ownerName,omitempty"`
}

type GroupCollabConfig struct {
	Mode           string `json:"mode"`
	LeadAgentID    string `json:"leadAgentId,omitempty"`
	DoerAgentID    string `json:"doerAgentId,omitempty"`
	CheckerAgentID string `json:"checkerAgentId,omitempty"`
	Rules          string `json:"rules,omitempty"`
}

type ChatGroup struct {
	ID                 string             `json:"id"`
	WorkspaceID        string             `json:"workspaceId"`
	Name               string             `json:"name"`
	Topic              string             `json:"topic"`
	Category           string             `json:"category,omitempty"`
	UnreadCount        int32              `json:"unreadCount"`
	LastSeq            int64              `json:"lastSeq"`
	ReadSeq            int64              `json:"readSeq"`
	Members            []Sender           `json:"members"`
	Pinned             bool               `json:"pinned,omitempty"`
	Muted              bool               `json:"muted,omitempty"`
	JoinEmails         bool               `json:"joinEmails,omitempty"`
	Visibility         string             `json:"visibility,omitempty"`
	Rules              string             `json:"rules,omitempty"`
	CreatedAt          string             `json:"createdAt,omitempty"`
	OwnerID            string             `json:"ownerId,omitempty"`
	IsDirect           bool               `json:"isDirect,omitempty"`
	Collab             *GroupCollabConfig `json:"collab,omitempty"`
	IsSample           bool               `json:"isSample,omitempty"`
	LastMessagePreview string             `json:"lastMessagePreview,omitempty"`
	UpdatedAt          string             `json:"updatedAt"`
	IssueID            string             `json:"issueId,omitempty"`
	IssueIdentifier    string             `json:"issueIdentifier,omitempty"`
}

const SubagentChildPartType = "subagent-child"

type ContentPart struct {
	Type         string `json:"type"`
	Text         string `json:"text,omitempty"`
	ToolCallID   string `json:"toolCallId,omitempty"`
	ToolName     string `json:"toolName,omitempty"`
	ArgsText     string `json:"argsText,omitempty"`
	Result       string `json:"result,omitempty"`
	IsError      bool   `json:"isError,omitempty"`
	ParentCallID string `json:"parentCallId,omitempty"`
}

func normalizeContentPart(p ContentPart) ContentPart {
	if p.Type == "tool-call" {
		if p.ToolName == "" {
			p.ToolName = "Tool"
		}
		if p.ArgsText == "" {
			p.ArgsText = "{}"
		}
	}
	return p
}

// MarshalJSON guarantees required string fields per part type are never omitted
// by omitempty (which would otherwise reach JS clients as undefined and break
// callers expecting string argsText/toolName/toolCallId/text).
func (p ContentPart) MarshalJSON() ([]byte, error) {
	switch p.Type {
	case "tool-call":
		argsText := p.ArgsText
		if argsText == "" {
			argsText = "{}"
		}
		toolName := p.ToolName
		if toolName == "" {
			toolName = "Tool"
		}
		return json.Marshal(struct {
			Type         string `json:"type"`
			ToolCallID   string `json:"toolCallId"`
			ToolName     string `json:"toolName"`
			ArgsText     string `json:"argsText"`
			Result       string `json:"result,omitempty"`
			IsError      bool   `json:"isError,omitempty"`
			ParentCallID string `json:"parentCallId,omitempty"`
		}{
			Type:         p.Type,
			ToolCallID:   p.ToolCallID,
			ToolName:     toolName,
			ArgsText:     argsText,
			Result:       p.Result,
			IsError:      p.IsError,
			ParentCallID: p.ParentCallID,
		})
	case "text", "reasoning":
		return json.Marshal(struct {
			Type         string `json:"type"`
			Text         string `json:"text"`
			ParentCallID string `json:"parentCallId,omitempty"`
		}{
			Type:         p.Type,
			Text:         p.Text,
			ParentCallID: p.ParentCallID,
		})
	default:
		type contentPartAlias ContentPart
		return json.Marshal(contentPartAlias(p))
	}
}

func EncodeSubagentChildPart(parentCallID string, child ContentPart) *im.ContentPart {
	child.ParentCallID = ""
	encoded, _ := json.Marshal(child)
	return &im.ContentPart{
		Type:       SubagentChildPartType,
		ToolCallId: parentCallID,
		Text:       string(encoded),
	}
}

func DecodeSubagentChildPart(p *im.ContentPart) (ContentPart, bool) {
	if p == nil || p.Type != SubagentChildPartType {
		return ContentPart{}, false
	}
	var child ContentPart
	if err := json.Unmarshal([]byte(p.Text), &child); err != nil {
		return ContentPart{}, false
	}
	child.ParentCallID = p.ToolCallId
	return child, true
}

func ToThriftContentPart(p ContentPart) *im.ContentPart {
	if p.ParentCallID != "" {
		return EncodeSubagentChildPart(p.ParentCallID, p)
	}
	return &im.ContentPart{
		Type:       p.Type,
		Text:       p.Text,
		ToolCallId: p.ToolCallID,
		ToolName:   p.ToolName,
		ArgsText:   p.ArgsText,
		Result_:    p.Result,
		IsError:    p.IsError,
	}
}

func ToThriftParts(list []*ContentPart) []*im.ContentPart {
	out := make([]*im.ContentPart, 0, len(list))
	for _, p := range list {
		if p == nil {
			continue
		}
		out = append(out, ToThriftContentPart(*p))
	}
	return out
}

type MessageAttachment struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	Size     int64  `json:"size"`
	URL      string `json:"url"`
	Width    int32  `json:"width,omitempty"`
	Height   int32  `json:"height,omitempty"`
}

type MessageReaction struct {
	Emoji     string   `json:"emoji"`
	MemberIDs []string `json:"memberIds"`
}

type ChatMessage struct {
	ID          string              `json:"id"`
	GroupID     string              `json:"groupId"`
	Seq         int64               `json:"seq"`
	OpKey       string              `json:"opKey"`
	Kind        string              `json:"kind,omitempty"`
	Sender      Sender              `json:"sender"`
	Text        string              `json:"text"`
	Parts       []ContentPart       `json:"parts,omitempty"`
	Summary     string              `json:"summary,omitempty"`
	Reasoning   string              `json:"reasoning,omitempty"`
	Attachments []MessageAttachment `json:"attachments"`
	ReplyToSeq  *int64              `json:"replyToSeq,omitempty"`
	ReadByIDs   []string            `json:"readByIds,omitempty"`
	Reactions   []MessageReaction   `json:"reactions,omitempty"`
	CreatedAt   string              `json:"createdAt"`
	Status      string              `json:"status"`
}

type ChatMessagesPage struct {
	Messages      []ChatMessage `json:"messages"`
	Limit         int           `json:"limit"`
	HasMore       bool          `json:"hasMore"`
	NextBeforeSeq *int64        `json:"nextBeforeSeq"`
}

type IssueStatusEntry struct {
	ID          string `json:"id"`
	WorkspaceID string `json:"workspaceId"`
	Key         string `json:"key"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Category    string `json:"category"`
	Color       string `json:"color"`
	Icon        string `json:"icon"`
	IsSystem    bool   `json:"isSystem"`
	Position    int32  `json:"position"`
	ArchivedAt  string `json:"archivedAt,omitempty"`
	CreatedAt   string `json:"createdAt"`
	UpdatedAt   string `json:"updatedAt"`
}

type TeamIssue struct {
	ID          string   `json:"id"`
	WorkspaceID string   `json:"workspaceId"`
	Identifier  string   `json:"identifier"`
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Status      string   `json:"status"`
	Priority    string   `json:"priority"`
	AssigneeIDs []string `json:"assigneeIds"`
	GroupID     string   `json:"groupId"`
	ChatMode    string   `json:"chatMode"`
	Workdir     string   `json:"workdir,omitempty"`
	CreatedAt   string   `json:"createdAt"`
	UpdatedAt   string   `json:"updatedAt"`
}

type CreateIssueResponse struct {
	Issue          TeamIssue   `json:"issue"`
	Group          ChatGroup   `json:"group"`
	OpeningMessage ChatMessage `json:"openingMessage"`
}

type UpdateIssueResponse struct {
	Issue         TeamIssue    `json:"issue"`
	SystemMessage *ChatMessage `json:"systemMessage,omitempty"`
}

type PairingCode struct {
	Code        string `json:"code"`
	ExpiresAt   string `json:"expiresAt"`
	CommandHint string `json:"commandHint"`
}

type SkillsResponse struct {
	Skills        []SkillEntry `json:"skills"`
	RuntimeSkills []SkillEntry `json:"runtimeSkills"`
}

type FriendRequest struct {
	ID        string `json:"id"`
	From      Sender `json:"from"`
	To        Sender `json:"to"`
	Note      string `json:"note,omitempty"`
	CreatedAt string `json:"createdAt"`
}

type GroupInvitation struct {
	ID           string   `json:"id"`
	Inviters     []Sender `json:"inviters"`
	GroupName    string   `json:"groupName"`
	GroupTopic   string   `json:"groupTopic"`
	GroupMembers []Sender `json:"groupMembers"`
	CreatedAt    string   `json:"createdAt"`
}

type ContactsBundle struct {
	Friends                []Sender            `json:"friends"`
	FriendsByMemberID      map[string][]Sender `json:"friendsByMemberId,omitempty"`
	FriendRequests         []FriendRequest     `json:"friendRequests"`
	OutgoingFriendRequests []FriendRequest     `json:"outgoingFriendRequests,omitempty"`
	GroupInvitations       []GroupInvitation   `json:"groupInvitations"`
}

type ContactSearchResult struct {
	Sender           Sender `json:"sender"`
	Relation         string `json:"relation"` // none | friend | outgoing_pending | incoming_pending
	PendingRequestID string `json:"pendingRequestId,omitempty"`
}

type KnowledgeFile struct {
	ID         string `json:"id"`
	GroupID    string `json:"groupId"`
	Name       string `json:"name"`
	Bytes      int64  `json:"bytes"`
	MimeType   string `json:"mimeType"`
	UploadedBy Sender `json:"uploadedBy"`
	UploadedAt string `json:"uploadedAt"`
	URL        string `json:"url,omitempty"`
}

// ============================================================================
// Converters: Thrift -> HTTP camelCase DTOs
// ============================================================================

func FromWorkspace(w *im.Workspace) Workspace {
	if w == nil {
		return Workspace{}
	}
	return Workspace{
		ID:          w.Id,
		Name:        w.Name,
		Slug:        w.Slug,
		Description: w.Description,
		IssuePrefix: w.IssuePrefix,
		AvatarURL:   w.AvatarUrl,
		CreatedAt:   w.CreatedAt,
		Kind:        w.Kind,
	}
}

func FromWorkspaces(list []*im.Workspace) []Workspace {
	out := make([]Workspace, len(list))
	for i, w := range list {
		out[i] = FromWorkspace(w)
	}
	return out
}

func FromWorkspaceMember(m *im.WorkspaceMember) WorkspaceMember {
	if m == nil {
		return WorkspaceMember{}
	}
	return WorkspaceMember{
		ID:          m.Id,
		WorkspaceID: m.WorkspaceId,
		UserID:      m.UserId,
		Name:        m.Name,
		Avatar:      m.Avatar,
		Role:        m.Role,
		CreatedAt:   m.CreatedAt,
	}
}

func FromHuman(u *im.HumanSender) HumanSender {
	if u == nil {
		return HumanSender{Kind: "human"}
	}
	return HumanSender{
		Kind:                 "human",
		ID:                   u.Id,
		Name:                 u.Name,
		Avatar:               u.Avatar,
		IsSelf:               u.IsSelf,
		Intro:                u.Intro,
		AcceptFriendRequests: u.AcceptFriendRequests,
		CardCode:             u.CardCode,
	}
}

func FromAuthAccount(a *im.AuthAccount) AuthAccount {
	if a == nil {
		return AuthAccount{User: HumanSender{Kind: "human"}}
	}
	return AuthAccount{
		UserID:   a.UserId,
		Username: a.Username,
		Email:    a.Email,
		User:     FromHuman(a.User),
	}
}

func FromPAT(t *im.PersonalAccessToken) PersonalAccessToken {
	if t == nil {
		return PersonalAccessToken{}
	}
	return PersonalAccessToken{
		ID:          t.Id,
		UserID:      t.UserId,
		Name:        t.Name,
		TokenPrefix: t.TokenPrefix,
		LastUsedAt:  t.LastUsedAt,
		ExpiresAt:   t.ExpiresAt,
		RevokedAt:   t.RevokedAt,
		CreatedAt:   t.CreatedAt,
	}
}

func FromPATs(list []*im.PersonalAccessToken) []PersonalAccessToken {
	out := make([]PersonalAccessToken, len(list))
	for i, t := range list {
		out[i] = FromPAT(t)
	}
	return out
}

func FromUserSettings(s *im.UserSettings) UserSettings {
	if s == nil {
		return UserSettings{}
	}
	return UserSettings{
		NotificationsEnabled:      s.NotificationsEnabled,
		SoundEnabled:              s.SoundEnabled,
		VoiceDictationEnabled:     s.VoiceDictationEnabled,
		Density:                   s.Density,
		Theme:                     s.Theme,
		AvatarTheme:               s.AvatarTheme,
		LocalAgentFallbackConsent: s.LocalAgentFallbackConsent,
		Locale:                    s.Locale,
		ExpandLongMessages:        s.ExpandLongMessages,
	}
}

func FromSkills(list []*im.SkillEntry) []SkillEntry {
	out := make([]SkillEntry, len(list))
	for i, sk := range list {
		if sk == nil {
			continue
		}
		out[i] = SkillEntry{
			ID:          sk.Id,
			Key:         sk.Key,
			Name:        sk.Name,
			Description: sk.Description,
			Root:        sk.Root,
			Plugin:      sk.Plugin,
			Enabled:     sk.Enabled,
			SourcePath:  sk.SourcePath,
		}
	}
	return out
}

func FromAgent(a *im.AgentSender) AgentSender {
	if a == nil {
		return AgentSender{Kind: "agent"}
	}
	var wm *WakeMode
	if a.WakeModeKind != "" {
		wm = &WakeMode{Kind: a.WakeModeKind, IntervalMinutes: a.WakeIntervalMinutes}
	}
	starters := make([]ConversationStarter, len(a.ConversationStarters))
	for i, s := range a.ConversationStarters {
		if s != nil {
			starters[i] = ConversationStarter{Label: s.Label, Prompt: s.Prompt}
		}
	}
	targets := make([]InvocationTarget, len(a.InvocationTargets))
	for i, t := range a.InvocationTargets {
		if t != nil {
			targets[i] = InvocationTarget{TargetType: t.TargetType, TargetID: t.TargetId}
		}
	}
	customArgs := a.CustomArgs_
	if customArgs == nil {
		customArgs = []string{}
	}
	mountedWS := a.MountedWorkspaceIds
	if mountedWS == nil {
		mountedWS = []string{}
	}
	return AgentSender{
		Kind:                  "agent",
		ID:                    a.Id,
		WorkspaceID:           a.WorkspaceId,
		OwnerID:               a.OwnerId,
		OwnerName:             a.OwnerName,
		Name:                  a.Name,
		Avatar:                a.Avatar,
		Platform:              a.Platform,
		Badge:                 a.Badge,
		WakeState:             a.WakeState,
		WakeMode:              wm,
		Intro:                 a.Intro,
		Instructions:          a.Instructions,
		ConversationStarters:  starters,
		RuntimeID:             a.RuntimeId,
		Model:                 a.Model,
		ThinkingLevel:         a.ThinkingLevel,
		MaxConcurrentTasks:    a.MaxConcurrentTasks,
		CustomArgs:            customArgs,
		HasCustomEnv:          a.HasCustomEnv,
		CustomEnvKeyCount:     a.CustomEnvKeyCount,
		MCPConfigJSON:         a.McpConfigJson,
		MCPConfigRedacted:     a.McpConfigRedacted,
		PermissionMode:        a.PermissionMode,
		InvocationTargets:     targets,
		ToolDetailsVisibility: a.ToolDetailsVisibility,
		ArchivedAt:            a.ArchivedAt,
		AcceptFriendRequests:  a.AcceptFriendRequests,
		CardCode:              a.CardCode,
		Skills:                FromSkills(a.Skills),
		RuntimeSkills:         FromSkills(a.RuntimeSkills),
		MountedWorkspaceIDs:   mountedWS,
	}
}

func FromSender(s *im.Sender) Sender {
	if s == nil {
		return Sender{}
	}
	var wm *WakeMode
	if s.WakeModeKind != "" {
		wm = &WakeMode{Kind: s.WakeModeKind, IntervalMinutes: s.WakeIntervalMinutes}
	}
	return Sender{
		Kind:                 s.Kind,
		ID:                   s.Id,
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
		OwnerID:              s.OwnerId,
		OwnerName:            s.OwnerName,
	}
}

func FromSenders(list []*im.Sender) []Sender {
	out := make([]Sender, len(list))
	for i, s := range list {
		out[i] = FromSender(s)
	}
	return out
}

func FromCollab(c *im.GroupCollabConfig) *GroupCollabConfig {
	if c == nil {
		return nil
	}
	return &GroupCollabConfig{
		Mode:           c.Mode,
		LeadAgentID:    c.LeadAgentId,
		DoerAgentID:    c.DoerAgentId,
		CheckerAgentID: c.CheckerAgentId,
		Rules:          c.Rules,
	}
}

func ToThriftCollab(c *GroupCollabConfig) *im.GroupCollabConfig {
	if c == nil {
		return nil
	}
	return &im.GroupCollabConfig{
		Mode:           c.Mode,
		LeadAgentId:    c.LeadAgentID,
		DoerAgentId:    c.DoerAgentID,
		CheckerAgentId: c.CheckerAgentID,
		Rules:          c.Rules,
	}
}

func FromGroup(g *im.ChatGroup) ChatGroup {
	if g == nil {
		return ChatGroup{}
	}
	return ChatGroup{
		ID:                 g.Id,
		WorkspaceID:        g.WorkspaceId,
		Name:               g.Name,
		Topic:              g.Topic,
		Category:           g.Category,
		UnreadCount:        g.UnreadCount,
		LastSeq:            g.LastSeq,
		ReadSeq:            g.ReadSeq,
		Members:            FromSenders(g.Members),
		Pinned:             g.Pinned,
		Muted:              g.Muted,
		JoinEmails:         g.JoinEmails,
		Visibility:         g.Visibility,
		Rules:              g.Rules,
		CreatedAt:          g.CreatedAt,
		OwnerID:            g.OwnerId,
		IsDirect:           g.IsDirect,
		Collab:             FromCollab(g.Collab),
		IsSample:           g.IsSample,
		LastMessagePreview: g.LastMessagePreview,
		UpdatedAt:          g.UpdatedAt,
		IssueID:            g.IssueId,
		IssueIdentifier:    g.IssueIdentifier,
	}
}

func FromMessage(m *im.ChatMessage) ChatMessage {
	if m == nil {
		return ChatMessage{}
	}
	parts := make([]ContentPart, 0, len(m.Parts))
	for _, p := range m.Parts {
		if p == nil {
			continue
		}
		if p.Type == SubagentChildPartType {
			if decoded, ok := DecodeSubagentChildPart(p); ok {
				parts = append(parts, normalizeContentPart(decoded))
				continue
			}
		}
		parts = append(parts, normalizeContentPart(ContentPart{
			Type:       p.Type,
			Text:       p.Text,
			ToolCallID: p.ToolCallId,
			ToolName:   p.ToolName,
			ArgsText:   p.ArgsText,
			Result:     p.Result_,
			IsError:    p.IsError,
		}))
	}
	atts := make([]MessageAttachment, len(m.Attachments))
	for i, a := range m.Attachments {
		if a == nil {
			continue
		}
		atts[i] = MessageAttachment{
			ID:       a.Id,
			Name:     a.Name,
			MimeType: a.MimeType,
			Size:     a.Size,
			URL:      a.Url,
			Width:    a.Width,
			Height:   a.Height,
		}
	}
	reactions := make([]MessageReaction, len(m.Reactions))
	for i, r := range m.Reactions {
		if r == nil {
			continue
		}
		ids := r.MemberIds
		if ids == nil {
			ids = []string{}
		}
		reactions[i] = MessageReaction{Emoji: r.Emoji, MemberIDs: ids}
	}
	return ChatMessage{
		ID:          m.Id,
		GroupID:     m.GroupId,
		Seq:         m.Seq,
		OpKey:       m.OpKey,
		Kind:        m.Kind,
		Sender:      FromSender(m.Sender),
		Text:        m.Text,
		Parts:       parts,
		Summary:     m.Summary,
		Reasoning:   m.Reasoning,
		Attachments: atts,
		ReplyToSeq:  m.ReplyToSeq,
		ReadByIDs:   m.ReadByIds,
		Reactions:   reactions,
		CreatedAt:   m.CreatedAt,
		Status:      m.Status,
	}
}

func FromModelMessage(m model.ChatMessage) ChatMessage {
	parts := make([]ContentPart, 0, len(m.Parts))
	for _, p := range m.Parts {
		if p.Type == SubagentChildPartType {
			if decoded, ok := DecodeSubagentChildPart(&im.ContentPart{
				Type:       p.Type,
				Text:       p.Text,
				ToolCallId: p.ToolCallID,
			}); ok {
				parts = append(parts, normalizeContentPart(decoded))
				continue
			}
		}
		parts = append(parts, normalizeContentPart(ContentPart{
			Type:       p.Type,
			Text:       p.Text,
			ToolCallID: p.ToolCallID,
			ToolName:   p.ToolName,
			ArgsText:   p.ArgsText,
			Result:     p.Result,
			IsError:    p.IsError,
		}))
	}
	atts := make([]MessageAttachment, len(m.Attachments))
	for i, a := range m.Attachments {
		atts[i] = MessageAttachment{
			ID:       a.ID,
			Name:     a.Name,
			MimeType: a.MimeType,
			Size:     a.Size,
			URL:      a.URL,
			Width:    a.Width,
			Height:   a.Height,
		}
	}
	reactions := make([]MessageReaction, len(m.Reactions))
	for i, r := range m.Reactions {
		ids := r.MemberIDs
		if ids == nil {
			ids = []string{}
		}
		reactions[i] = MessageReaction{Emoji: r.Emoji, MemberIDs: ids}
	}
	var wm *WakeMode
	if m.Sender.WakeModeKind != "" {
		wm = &WakeMode{Kind: m.Sender.WakeModeKind, IntervalMinutes: m.Sender.WakeIntervalMinutes}
	}
	sender := Sender{
		Kind:                 m.Sender.Kind,
		ID:                   m.Sender.ID,
		Name:                 m.Sender.Name,
		Avatar:               m.Sender.Avatar,
		IsSelf:               m.Sender.IsSelf,
		Intro:                m.Sender.Intro,
		AcceptFriendRequests: m.Sender.AcceptFriendRequests,
		CardCode:             m.Sender.CardCode,
		Platform:             m.Sender.Platform,
		Badge:                m.Sender.Badge,
		WakeState:            m.Sender.WakeState,
		WakeMode:             wm,
		OwnerID:              m.Sender.OwnerID,
		OwnerName:            m.Sender.OwnerName,
	}
	return ChatMessage{
		ID:          m.ID,
		GroupID:     m.GroupID,
		Seq:         m.Seq,
		OpKey:       m.OpKey,
		Kind:        m.Kind,
		Sender:      sender,
		Text:        m.Text,
		Parts:       parts,
		Summary:     m.Summary,
		Reasoning:   m.Reasoning,
		Attachments: atts,
		ReplyToSeq:  m.ReplyToSeq,
		ReadByIDs:   m.ReadByIDs,
		Reactions:   reactions,
		CreatedAt:   m.CreatedAt,
		Status:      m.Status,
	}
}

func FromIssueStatus(st *im.IssueStatusEntry) IssueStatusEntry {
	if st == nil {
		return IssueStatusEntry{}
	}
	return IssueStatusEntry{
		ID:          st.Id,
		WorkspaceID: st.WorkspaceId,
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

func FromIssueStatuses(list []*im.IssueStatusEntry) []IssueStatusEntry {
	out := make([]IssueStatusEntry, len(list))
	for i, st := range list {
		out[i] = FromIssueStatus(st)
	}
	return out
}

func FromIssue(issue *im.TeamIssue) TeamIssue {
	if issue == nil {
		return TeamIssue{}
	}
	assignees := issue.AssigneeIds
	if assignees == nil {
		assignees = []string{}
	}
	return TeamIssue{
		ID:          issue.Id,
		WorkspaceID: issue.WorkspaceId,
		Identifier:  issue.Identifier,
		Title:       issue.Title,
		Description: issue.Description,
		Status:      issue.Status,
		Priority:    issue.Priority,
		AssigneeIDs: assignees,
		GroupID:     issue.GroupId,
		ChatMode:    issue.ChatMode,
		CreatedAt:   issue.CreatedAt,
		UpdatedAt:   issue.UpdatedAt,
	}
}

func FromKnowledgeFile(f *im.KnowledgeFile) KnowledgeFile {
	if f == nil {
		return KnowledgeFile{}
	}
	return KnowledgeFile{
		ID:         f.Id,
		GroupID:    f.GroupId,
		Name:       f.Name,
		Bytes:      f.Bytes,
		MimeType:   f.MimeType,
		UploadedBy: FromSender(f.UploadedBy),
		UploadedAt: f.UploadedAt,
		URL:        f.Url,
	}
}
