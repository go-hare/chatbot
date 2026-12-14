namespace go im

// ============================================================================
// Health / Probe
// ============================================================================

struct PingResponse {
    1: string message
    2: string request_id
}

struct EmptyResp {}

// ============================================================================
// Authentication & Personal Access Tokens
// ============================================================================

struct AuthAccount {
    1: required string user_id
    2: required string username
    3: required string email
    4: required HumanSender user
    5: optional string token_expires_at
}

struct PersonalAccessToken {
    1: required string id
    2: required string user_id
    3: required string name
    4: required string token_prefix
    5: required string last_used_at
    6: required string expires_at
    7: required string revoked_at
    8: required string created_at
}

struct RegisterUserReq {
    1: required string username
    2: required string email
    3: required string password
    4: optional string display_name
}

struct AuthenticateUserReq {
    1: required string identifier
    2: required string password
}

struct ChangePasswordReq {
    1: required string old_password
    2: required string new_password
}

struct CreatePATReq {
    1: required string name
    2: optional i32 expires_in_days
}

struct CreatePATResp {
    1: required PersonalAccessToken token
    2: required string plain_token
}

struct ListPATsResp {
    1: required list<PersonalAccessToken> tokens
}

// ============================================================================
// Workspace (Organization)
// ============================================================================

struct Workspace {
    1: string id
    2: string name
    3: string slug
    4: string description
    5: string issue_prefix
    6: string avatar_url
    7: string created_at
    8: string kind // personal | team
}

struct WorkspaceMember {
    1: string id
    2: string workspace_id
    3: string user_id
    4: string name
    5: string avatar
    6: string role // owner | admin | member
    7: string created_at
}

struct WorkspaceInvite {
    1: string code
    2: string workspace_id
    3: string expires_at
}

struct ListWorkspacesResponse {
    1: list<Workspace> workspaces
}

struct CreateWorkspaceRequest {
    1: string name
    2: string description
    3: string issue_prefix
}

struct UpdateWorkspaceRequest {
    1: string workspace_id
    2: optional string name
    3: optional string description
    4: optional string issue_prefix
}

struct ListWorkspaceMembersRequest {
    1: string workspace_id
}

struct ListWorkspaceMembersResponse {
    1: list<WorkspaceMember> members
}

struct CreateWorkspaceInviteRequest {
    1: string workspace_id
}

struct JoinWorkspaceRequest {
    1: string code
}

struct JoinWorkspaceResponse {
    1: Workspace workspace
    2: WorkspaceMember member
}

// ============================================================================
// User & Settings
// ============================================================================

struct HumanSender {
    1: string id
    2: string name
    3: string avatar
    4: bool is_self
    5: string intro
    6: bool accept_friend_requests
    7: string card_code
}

struct UserSettings {
    1: bool notifications_enabled
    2: bool sound_enabled
    3: bool voice_dictation_enabled
    4: string density
    5: string theme
    6: string avatar_theme
    7: bool local_agent_fallback_consent
    8: string locale
    9: bool expand_long_messages
}

struct UpdateUserProfileRequest {
    1: optional string name
    2: optional string avatar
    3: optional string intro
    4: optional bool accept_friend_requests
}

struct UpdateUserSettingsRequest {
    1: optional bool notifications_enabled
    2: optional bool sound_enabled
    3: optional bool voice_dictation_enabled
    4: optional string density
    5: optional string theme
    6: optional string avatar_theme
    7: optional bool local_agent_fallback_consent
    8: optional string locale
    9: optional bool expand_long_messages
}

// ============================================================================
// Agents, Config & Three-Root Skills / Plugins
// ============================================================================

struct SkillEntry {
    1: string id
    2: string key
    3: string name
    4: string description
    5: string root // workspace | provider | universal | plugin
    6: string plugin
    7: bool enabled
    8: string source_path
}

struct ConversationStarter {
    1: string label
    2: string prompt
}

struct InvocationTarget {
    1: string target_type // workspace | member
    2: string target_id
}

struct AgentSender {
    1: string id
    2: string workspace_id
    3: string owner_id
    4: string owner_name
    5: string name
    6: string avatar
    7: string platform
    8: string badge
    9: string wake_state
    10: string wake_mode_kind
    11: i32 wake_interval_minutes
    12: string intro
    13: string instructions
    14: list<ConversationStarter> conversation_starters
    15: string runtime_id
    16: string model
    17: string thinking_level
    18: i32 max_concurrent_tasks
    19: list<string> custom_args
    20: bool has_custom_env
    21: i32 custom_env_key_count
    22: string mcp_config_json
    23: bool mcp_config_redacted
    24: string permission_mode // private | public_to
    25: list<InvocationTarget> invocation_targets
    26: string tool_details_visibility // everyone | restricted
    27: string archived_at
    28: bool accept_friend_requests
    29: string card_code
    30: list<SkillEntry> skills
    31: list<SkillEntry> runtime_skills
    32: list<string> mounted_workspace_ids
}

struct Sender {
    1: string kind // human | agent
    2: string id
    3: string name
    4: string avatar
    5: bool is_self
    6: string intro
    7: bool accept_friend_requests
    8: string card_code
    9: string platform
    10: string badge
    11: string wake_state
    12: string wake_mode_kind
    13: i32 wake_interval_minutes
    14: string owner_id
    15: string owner_name
}

struct ListAgentsRequest {
    1: string workspace_id
}

struct ListAgentsResponse {
    1: list<AgentSender> agents
}

struct CreateAgentRequest {
    1: required string name
    2: required string platform
    3: optional string runtime_id
    4: optional string intro
    5: optional string instructions
    6: optional string model
    7: optional string group_id
}

struct UpdateAgentRequest {
    1: string workspace_id
    2: string agent_id
    3: optional string name
    4: optional string avatar
    5: optional string intro
    6: optional bool accept_friend_requests
}

struct UpdateAgentConfigRequest {
    1: string workspace_id
    2: string agent_id
    3: optional string instructions
    4: optional list<ConversationStarter> conversation_starters
    5: optional string runtime_id
    6: optional string model
    7: optional string thinking_level
    8: optional i32 max_concurrent_tasks
    9: optional list<string> custom_args
    10: optional string mcp_config_json
    11: optional string permission_mode
    12: optional list<InvocationTarget> invocation_targets
    13: optional string tool_details_visibility
    14: optional bool archived
}

struct GetAgentEnvRequest {
    1: string workspace_id
    2: string agent_id
}

struct AgentEnvResponse {
    1: map<string, string> env
}

struct PutAgentEnvRequest {
    1: string workspace_id
    2: string agent_id
    3: map<string, string> env
}

struct UpdateAgentWakeModeRequest {
    1: string workspace_id
    2: string agent_id
    3: string kind // oncall | checkin | paused
    4: i32 interval_minutes
}

struct CreatePairingCodeRequest {
    1: string workspace_id
    2: string group_id
}

struct PairingCode {
    1: string code
    2: string expires_at
    3: string command_hint
}

struct PairAgentRequest {
    1: string workspace_id
    2: string code
    3: string name
    4: string platform
    5: string group_id
}

struct ListWorkspaceSkillsRequest {
    1: string workspace_id
}

struct ListSkillsResponse {
    1: list<SkillEntry> skills
    2: list<SkillEntry> runtime_skills
}

struct ListAgentSkillsRequest {
    1: string workspace_id
    2: string agent_id
}

struct SyncAgentSkillsRequest {
    1: string workspace_id
    2: string agent_id
}

struct ToggleAgentSkillRequest {
    1: string workspace_id
    2: string agent_id
    3: string skill_key
    4: string root
    5: bool enabled
}

struct ImportAgentSkillRequest {
    1: string workspace_id
    2: string agent_id
    3: string skill_key
    4: string root
}

struct MountAgentRequest {
    1: string workspace_id
    2: string agent_id
}

struct UnmountAgentRequest {
    1: string workspace_id
    2: string agent_id
}

struct RegisterDaemonAgentRequest {
    1: required string platform
    2: required string name
    3: required string runtime_id
    4: optional string wake_state
    5: optional list<SkillEntry> runtime_skills
}

struct UpdateAgentRuntimeSkillsRequest {
    1: required string agent_id
    2: required list<SkillEntry> runtime_skills
}

// ============================================================================
// Groups & Collaboration
// ============================================================================

struct GroupCollabConfig {
    1: string mode // none | lead | pair | only | own
    2: string lead_agent_id
    3: string doer_agent_id
    4: string checker_agent_id
    5: string rules
}

struct ChatGroup {
    1: string id
    2: string workspace_id
    3: string name
    4: string topic
    5: string category
    6: i32 unread_count
    7: i64 last_seq
    8: i64 read_seq
    9: list<Sender> members
    10: bool pinned
    11: bool muted
    12: bool join_emails
    13: string visibility // private | public
    14: string rules
    15: string created_at
    16: string owner_id
    17: bool is_direct
    18: optional GroupCollabConfig collab
    19: bool is_sample
    20: string last_message_preview
    21: string updated_at
    22: string issue_id
    23: string issue_identifier
}

struct ListGroupsRequest {
    1: string workspace_id
}

struct ListGroupsResponse {
    1: list<ChatGroup> groups
}

struct GetGroupRequest {
    1: string workspace_id
    2: string group_id
}

struct CreateGroupRequest {
    1: string workspace_id
    2: string name
    3: string topic
    4: string category
    5: list<string> agent_ids
    6: list<string> member_ids
    7: bool is_direct
    8: optional GroupCollabConfig collab
}

struct UpdateGroupRequest {
    1: string workspace_id
    2: string group_id
    3: optional string name
    4: optional string topic
    5: optional string rules
    6: optional string category
    7: optional string visibility
    8: optional bool pinned
    9: optional bool muted
    10: optional bool join_emails
    11: optional GroupCollabConfig collab
}

struct AddGroupMemberRequest {
    1: string workspace_id
    2: string group_id
    3: string member_id
}

struct RemoveGroupMemberRequest {
    1: string workspace_id
    2: string group_id
    3: string member_id
}

struct DissolveGroupRequest {
    1: string workspace_id
    2: string group_id
}

struct MarkGroupReadRequest {
    1: string workspace_id
    2: string group_id
    3: i64 read_seq
}

// ============================================================================
// Messages (@assistant-ui/react aligned)
// ============================================================================

struct ContentPart {
    1: string type // reasoning | tool-call | text
    2: string text
    3: string tool_call_id
    4: string tool_name
    5: string args_text
    6: string result
    7: bool is_error
}

struct MessageAttachment {
    1: string id
    2: string name
    3: string mime_type
    4: i64 size
    5: string url
    6: i32 width
    7: i32 height
}

struct MessageReaction {
    1: string emoji
    2: list<string> member_ids
}

struct ChatMessage {
    1: string id
    2: string group_id
    3: i64 seq
    4: string op_key
    5: string kind // message | system
    6: Sender sender
    7: string text
    8: list<ContentPart> parts
    9: string summary
    10: string reasoning
    11: list<MessageAttachment> attachments
    12: optional i64 reply_to_seq
    13: list<string> read_by_ids
    14: list<MessageReaction> reactions
    15: string created_at
    16: string status // sending | streaming | sent | error | cancelled | recalled
}

struct ListMessagesRequest {
    1: string workspace_id
    2: string group_id
}

struct ListMessagesResponse {
    1: list<ChatMessage> messages
}

struct SendMessageRequest {
    1: string workspace_id
    2: string group_id
    3: string text
    4: list<MessageAttachment> attachments
    5: optional i64 reply_to_seq
    6: string op_key
}

struct CreateStreamingMessageRequest {
    1: string workspace_id
    2: string group_id
    3: string sender_id
    4: optional i64 reply_to_seq
}

struct FinalizeStreamingMessageRequest {
    1: string workspace_id
    2: string group_id
    3: string message_id
    4: string text
    5: string reasoning
    6: string summary
    7: list<ContentPart> parts
    8: string status // sent | cancelled | error
}

struct RecallMessageRequest {
    1: string workspace_id
    2: string group_id
    3: i64 seq
}

struct ToggleReactionRequest {
    1: string workspace_id
    2: string group_id
    3: i64 seq
    4: string emoji
}

// ============================================================================
// Team Issues & Customizable Status Catalog
// ============================================================================

struct IssueStatusEntry {
    1: string id
    2: string workspace_id
    3: string key
    4: string name
    5: string description
    6: string category // unstarted | started | done | closed
    7: string color // #rrggbb
    8: string icon // dotted | circle | half | three_quarters | check | slash | cross
    9: bool is_system
    10: i32 position
    11: string archived_at
    12: string created_at
    13: string updated_at
}

struct TeamIssue {
    1: string id
    2: string workspace_id
    3: string identifier
    4: string title
    5: string description
    6: string status
    7: string priority // urgent | high | medium | low
    8: list<string> assignee_ids
    9: string group_id
    10: string chat_mode // direct | group
    11: string created_at
    12: string updated_at
}

struct ListIssueStatusesRequest {
    1: string workspace_id
    2: bool include_archived
}

struct ListIssueStatusesResponse {
    1: list<IssueStatusEntry> statuses
}

struct CreateIssueStatusRequest {
    1: string workspace_id
    2: string key
    3: string name
    4: string description
    5: string category
    6: string color
    7: string icon
}

struct UpdateIssueStatusRequest {
    1: string workspace_id
    2: string status_id
    3: optional string name
    4: optional string description
    5: optional string color
    6: optional string icon
    7: optional i32 position
    8: optional bool archived
}

struct ReorderIssueStatusesRequest {
    1: string workspace_id
    2: list<string> status_ids
}

struct DeleteIssueStatusRequest {
    1: string workspace_id
    2: string status_id
    3: string fallback_status_key
}

struct ListIssuesRequest {
    1: string workspace_id
}

struct ListIssuesResponse {
    1: list<TeamIssue> issues
}

struct CreateIssueRequest {
    1: string workspace_id
    2: string title
    3: string description
    4: string status
    5: string priority
    6: list<string> assignee_ids
    7: optional GroupCollabConfig collab
}

struct CreateIssueResponse {
    1: TeamIssue issue
    2: ChatGroup group
    3: ChatMessage opening_message
}

struct UpdateIssueRequest {
    1: string workspace_id
    2: string issue_id
    3: optional string title
    4: optional string description
    5: optional string status
    6: optional string priority
    7: optional list<string> assignee_ids
}

struct UpdateIssueResponse {
    1: TeamIssue issue
    2: optional ChatMessage system_message
}

struct DeleteIssueRequest {
    1: string workspace_id
    2: string issue_id
}

// ============================================================================
// Contacts & Knowledge
// ============================================================================

struct FriendRequest {
    1: string id
    2: Sender from_sender
    3: Sender to_sender
    4: string note
    5: string created_at
}

struct GroupInvitation {
    1: string id
    2: list<Sender> inviters
    3: string group_name
    4: string group_topic
    5: list<Sender> group_members
    6: string created_at
}

struct ListContactsRequest {
    1: string workspace_id
}

struct ContactsBundle {
    1: list<Sender> friends
    2: list<FriendRequest> friend_requests
    3: list<GroupInvitation> group_invitations
}

struct RespondFriendRequestRequest {
    1: string workspace_id
    2: string request_id
    3: bool accept
}

struct RespondGroupInvitationRequest {
    1: string workspace_id
    2: string invitation_id
    3: bool accept
}

struct RespondGroupInvitationResponse {
    1: optional ChatGroup group
}

struct KnowledgeFile {
    1: string id
    2: string group_id
    3: string name
    4: i64 bytes
    5: string mime_type
    6: Sender uploaded_by
    7: string uploaded_at
    8: string url
}

struct ListKnowledgeFilesRequest {
    1: string workspace_id
    2: string group_id
}

struct ListKnowledgeFilesResponse {
    1: list<KnowledgeFile> files
}

struct AddKnowledgeFileRequest {
    1: string workspace_id
    2: string group_id
    3: string name
    4: i64 bytes
    5: string mime_type
    6: string url
}

struct DeleteKnowledgeFileRequest {
    1: string workspace_id
    2: string group_id
    3: string file_id
}

// ============================================================================
// Single Service: IMService
// ============================================================================

service IMService {
    // Health / Probe
    PingResponse Ping()

    // Authentication & Personal Access Tokens
    AuthAccount RegisterUser(1: RegisterUserReq req)
    AuthAccount AuthenticateUser(1: AuthenticateUserReq req)
    AuthAccount GetAuthAccount(1: string user_id)
    EmptyResp ChangePassword(1: ChangePasswordReq req)
    CreatePATResp CreatePersonalAccessToken(1: CreatePATReq req)
    ListPATsResp ListPersonalAccessTokens()
    EmptyResp RevokePersonalAccessToken(1: string token_id)
    AuthAccount ResolvePersonalAccessToken(1: string token_hash)

    // Workspace
    ListWorkspacesResponse ListWorkspaces()
    Workspace CreateWorkspace(1: CreateWorkspaceRequest req)
    Workspace UpdateWorkspace(1: UpdateWorkspaceRequest req)
    ListWorkspaceMembersResponse ListWorkspaceMembers(1: ListWorkspaceMembersRequest req)
    WorkspaceInvite CreateWorkspaceInvite(1: CreateWorkspaceInviteRequest req)
    JoinWorkspaceResponse JoinWorkspace(1: JoinWorkspaceRequest req)

    // User & Settings
    HumanSender GetCurrentUser()
    HumanSender UpdateUserProfile(1: UpdateUserProfileRequest req)
    UserSettings GetUserSettings()
    UserSettings UpdateUserSettings(1: UpdateUserSettingsRequest req)

    // Groups & Collaboration
    ListGroupsResponse ListGroups(1: ListGroupsRequest req)
    ChatGroup GetGroup(1: GetGroupRequest req)
    ChatGroup CreateGroup(1: CreateGroupRequest req)
    ChatGroup UpdateGroup(1: UpdateGroupRequest req)
    ChatGroup AddGroupMember(1: AddGroupMemberRequest req)
    ChatGroup RemoveGroupMember(1: RemoveGroupMemberRequest req)
    void DissolveGroup(1: DissolveGroupRequest req)
    ChatGroup MarkGroupRead(1: MarkGroupReadRequest req)

    // Messages
    ListMessagesResponse ListMessages(1: ListMessagesRequest req)
    ChatMessage SendMessage(1: SendMessageRequest req)
    ChatMessage CreateStreamingMessage(1: CreateStreamingMessageRequest req)
    ChatMessage FinalizeStreamingMessage(1: FinalizeStreamingMessageRequest req)
    ChatMessage RecallMessage(1: RecallMessageRequest req)
    ChatMessage ToggleReaction(1: ToggleReactionRequest req)

    // Team Issues & Status Catalog
    ListIssueStatusesResponse ListIssueStatuses(1: ListIssueStatusesRequest req)
    IssueStatusEntry CreateIssueStatus(1: CreateIssueStatusRequest req)
    IssueStatusEntry UpdateIssueStatus(1: UpdateIssueStatusRequest req)
    ListIssueStatusesResponse ReorderIssueStatuses(1: ReorderIssueStatusesRequest req)
    void DeleteIssueStatus(1: DeleteIssueStatusRequest req)
    ListIssuesResponse ListIssues(1: ListIssuesRequest req)
    CreateIssueResponse CreateIssue(1: CreateIssueRequest req)
    UpdateIssueResponse UpdateIssue(1: UpdateIssueRequest req)
    void DeleteIssue(1: DeleteIssueRequest req)

    // Agents, Config & Skills
    ListAgentsResponse ListAgents(1: ListAgentsRequest req)
    AgentSender CreateAgent(1: CreateAgentRequest req)
    AgentSender UpdateAgent(1: UpdateAgentRequest req)
    AgentSender UpdateAgentConfig(1: UpdateAgentConfigRequest req)
    AgentEnvResponse GetAgentEnv(1: GetAgentEnvRequest req)
    AgentEnvResponse PutAgentEnv(1: PutAgentEnvRequest req)
    AgentSender UpdateAgentWakeMode(1: UpdateAgentWakeModeRequest req)
    PairingCode CreatePairingCode(1: CreatePairingCodeRequest req)
    AgentSender PairAgent(1: PairAgentRequest req)
    ListSkillsResponse ListWorkspaceSkills(1: ListWorkspaceSkillsRequest req)
    ListSkillsResponse ListAgentSkills(1: ListAgentSkillsRequest req)
    ListSkillsResponse SyncAgentSkills(1: SyncAgentSkillsRequest req)
    ListSkillsResponse ToggleAgentSkill(1: ToggleAgentSkillRequest req)
    ListSkillsResponse ImportAgentSkill(1: ImportAgentSkillRequest req)
    AgentSender MountAgentToWorkspace(1: MountAgentRequest req)
    AgentSender UnmountAgentFromWorkspace(1: UnmountAgentRequest req)
    AgentSender RegisterDaemonAgent(1: RegisterDaemonAgentRequest req)
    AgentSender UpdateAgentRuntimeSkills(1: UpdateAgentRuntimeSkillsRequest req)

    // Contacts & Knowledge
    ContactsBundle ListContacts(1: ListContactsRequest req)
    void RespondFriendRequest(1: RespondFriendRequestRequest req)
    RespondGroupInvitationResponse RespondGroupInvitation(1: RespondGroupInvitationRequest req)
    ListKnowledgeFilesResponse ListKnowledgeFiles(1: ListKnowledgeFilesRequest req)
    KnowledgeFile AddKnowledgeFile(1: AddKnowledgeFileRequest req)
    void DeleteKnowledgeFile(1: DeleteKnowledgeFileRequest req)
}
