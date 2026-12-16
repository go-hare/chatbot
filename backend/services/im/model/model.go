package model

// Pure domain types for IMService. Decoupled from Thrift and HTTP transport.

type Workspace struct {
	ID          string
	Name        string
	Slug        string
	Description string
	IssuePrefix string
	AvatarURL   string
	CreatedAt   string
	Kind        string // personal | team
}

type WorkspaceMember struct {
	ID          string
	WorkspaceID string
	UserID      string
	Name        string
	Avatar      string
	Role        string // owner | admin | member
	CreatedAt   string
}

type WorkspaceInvite struct {
	Code        string
	WorkspaceID string
	ExpiresAt   string
}

type HumanSender struct {
	ID                   string
	Name                 string
	Avatar               string
	IsSelf               bool
	Intro                string
	AcceptFriendRequests bool
	CardCode             string
}

type AuthAccount struct {
	UserID         string
	Username       string
	Email          string
	User           HumanSender
	TokenExpiresAt string
}

type UserCredential struct {
	UserID       string
	Username     string
	Email        string
	PasswordHash string
	CreatedAt    string
	UpdatedAt    string
}

type PersonalAccessToken struct {
	ID          string
	UserID      string
	Name        string
	TokenPrefix string
	LastUsedAt  string
	ExpiresAt   string
	RevokedAt   string
	CreatedAt   string
}

type CreatePATResult struct {
	Token      PersonalAccessToken
	PlainToken string
}

type UserSettings struct {
	NotificationsEnabled      bool
	SoundEnabled              bool
	VoiceDictationEnabled     bool
	Density                   string
	Theme                     string
	AvatarTheme               string
	LocalAgentFallbackConsent bool
	Locale                    string
	ExpandLongMessages        bool
}

type SkillEntry struct {
	ID          string
	Key         string
	Name        string
	Description string
	Root        string // workspace | provider | universal | plugin
	Plugin      string
	Enabled     bool
	SourcePath  string
}

type ConversationStarter struct {
	Label  string
	Prompt string
}

type InvocationTarget struct {
	TargetType string // workspace | member
	TargetID   string
}

type AgentSender struct {
	ID                    string
	WorkspaceID           string
	OwnerID               string
	OwnerName             string
	Name                  string
	Avatar                string
	Platform              string
	Badge                 string
	WakeState             string
	WakeModeKind          string
	WakeIntervalMinutes   int32
	Intro                 string
	Instructions          string
	ConversationStarters  []ConversationStarter
	RuntimeID             string
	Model                 string
	ThinkingLevel         string
	MaxConcurrentTasks    int32
	CustomArgs            []string
	HasCustomEnv          bool
	CustomEnvKeyCount     int32
	MCPConfigJSON         string
	MCPConfigRedacted     bool
	PermissionMode        string // private | public_to
	InvocationTargets     []InvocationTarget
	ToolDetailsVisibility string // everyone | restricted
	ArchivedAt            string
	AcceptFriendRequests  bool
	CardCode              string
	Skills                []SkillEntry
	RuntimeSkills         []SkillEntry
	MountedWorkspaceIDs   []string
}

type Sender struct {
	Kind                 string // human | agent
	ID                   string
	Name                 string
	Avatar               string
	IsSelf               bool
	Intro                string
	AcceptFriendRequests bool
	CardCode             string
	Platform             string
	Badge                string
	WakeState            string
	WakeModeKind         string
	WakeIntervalMinutes  int32
	OwnerID              string
	OwnerName            string
}

func SenderFromHuman(h HumanSender, viewerID string) Sender {
	return Sender{
		Kind:                 "human",
		ID:                   h.ID,
		Name:                 h.Name,
		Avatar:               h.Avatar,
		IsSelf:               h.ID == viewerID,
		Intro:                h.Intro,
		AcceptFriendRequests: h.AcceptFriendRequests,
		CardCode:             h.CardCode,
	}
}

func SenderFromAgent(a AgentSender) Sender {
	return Sender{
		Kind:                 "agent",
		ID:                   a.ID,
		Name:                 a.Name,
		Avatar:               a.Avatar,
		Intro:                a.Intro,
		AcceptFriendRequests: a.AcceptFriendRequests,
		CardCode:             a.CardCode,
		Platform:             a.Platform,
		Badge:                a.Badge,
		WakeState:            a.WakeState,
		WakeModeKind:         a.WakeModeKind,
		WakeIntervalMinutes:  a.WakeIntervalMinutes,
		OwnerID:              a.OwnerID,
		OwnerName:            a.OwnerName,
	}
}

type GroupCollabConfig struct {
	Mode           string // none | lead | pair | only | own
	LeadAgentID    string
	DoerAgentID    string
	CheckerAgentID string
	Rules          string
}

type ChatGroup struct {
	ID                 string
	WorkspaceID        string
	Name               string
	Topic              string
	Category           string
	UnreadCount        int32
	LastSeq            int64
	ReadSeq            int64
	Members            []Sender
	Pinned             bool
	Muted              bool
	JoinEmails         bool
	Visibility         string // private | public
	Rules              string
	CreatedAt          string
	OwnerID            string
	IsDirect           bool
	Collab             *GroupCollabConfig
	IsSample           bool
	LastMessagePreview string
	UpdatedAt          string
	IssueID            string
	IssueIdentifier    string
}

type ContentPart struct {
	Type       string // reasoning | tool-call | text
	Text       string
	ToolCallID string
	ToolName   string
	ArgsText   string
	Result     string
	IsError    bool
}

type MessageAttachment struct {
	ID       string
	Name     string
	MimeType string
	Size     int64
	URL      string
	Width    int32
	Height   int32
}

type MessageReaction struct {
	Emoji     string
	MemberIDs []string
}

type ChatMessage struct {
	ID          string
	GroupID     string
	Seq         int64
	OpKey       string
	Kind        string // message | system
	Sender      Sender
	Text        string
	Parts       []ContentPart
	Summary     string
	Reasoning   string
	Attachments []MessageAttachment
	ReplyToSeq  *int64
	ReadByIDs   []string
	Reactions   []MessageReaction
	CreatedAt    string
	Status       string // sending | streaming | sent | error | cancelled | recalled
	Deduplicated bool   // true when SendMessage returned an existing message via op_key idempotency
}

type IssueStatusEntry struct {
	ID          string
	WorkspaceID string
	Key         string
	Name        string
	Description string
	Category    string // unstarted | started | done | closed
	Color       string
	Icon        string // dotted | circle | half | three_quarters | check | slash | cross
	IsSystem    bool
	Position    int32
	ArchivedAt  string
	CreatedAt   string
	UpdatedAt   string
}

type TeamIssue struct {
	ID          string
	WorkspaceID string
	Identifier  string
	Title       string
	Description string
	Status      string
	Priority    string // urgent | high | medium | low
	AssigneeIDs []string
	GroupID     string
	ChatMode    string // direct | group
	CreatedAt   string
	UpdatedAt   string
}

type CreateIssueResult struct {
	Issue          TeamIssue
	Group          ChatGroup
	OpeningMessage ChatMessage
}

type UpdateIssueResult struct {
	Issue         TeamIssue
	SystemMessage *ChatMessage
}

type PairingCode struct {
	Code        string
	WorkspaceID string
	GroupID     string
	ExpiresAt   string
	CommandHint string
}

type FriendRequest struct {
	ID        string
	From      Sender
	To        Sender
	Note      string
	CreatedAt string
}

type GroupInvitation struct {
	ID           string
	Inviters     []Sender
	GroupName    string
	GroupTopic   string
	GroupMembers []Sender
	CreatedAt    string
}

type ContactsBundle struct {
	Friends          []Sender
	FriendRequests   []FriendRequest
	GroupInvitations []GroupInvitation
}

type KnowledgeFile struct {
	ID         string
	GroupID    string
	Name       string
	Bytes      int64
	MimeType   string
	UploadedBy Sender
	UploadedAt string
	URL        string
}
