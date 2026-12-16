import type {
  AddKnowledgeFileInput,
  AgentConfigPatch,
  AgentProfilePatch,
  AgentSender,
  AgentSkillsBundle,
  AuthSessionPayload,
  CardPreview,
  ChatGroup,
  ChatMessage,
  ContactSearchResult,
  ContactsBundle,
  CreateAgentInput,
  CreatedPersonalAccessToken,
  CreateGroupInput,
  CreateIssueInput,
  CreateIssueResponse,
  CreateIssueStatusInput,
  CreateScheduledJobInput,
  CreateWorkspaceInput,
  DaemonRuntimeStatus,
  GroupInvite,
  GroupSettingsPatch,
  HumanSender,
  InvitePreview,
  IssueStatusEntry,
  JoinGroupByInviteResult,
  JoinWorkspaceResponse,
  KnowledgeFile,
  PersonalAccessToken,
  RealtimeEvent,
  RegisterUserInput,
  ScheduledJob,
  ScheduledJobRun,
  SendFriendRequestInput,
  SendFriendRequestResult,
  SendMessageInput,
  Sender,
  SkillEntry,
  SkillRoot,
  TeamIssue,
  UpdateIssueInput,
  UpdateIssueResponse,
  UpdateIssueStatusInput,
  UpdateScheduledJobInput,
  UpdateWorkspaceInput,
  UploadedFileResult,
  UserProfilePatch,
  UserSettings,
  UserSettingsPatch,
  WakeMode,
  Workspace,
  WorkspaceInvite,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';

export type RealtimeEventListener = (event: RealtimeEvent) => void;

export interface RemoveWorkspaceMemberResult {
  readonly workspaceId: string;
  readonly removedUserId: string;
  readonly unmountedAgentIds: readonly string[];
}

export interface ListMessagesPageOptions {
  readonly limit?: number;
  readonly beforeSeq?: number;
}

export interface ChatMessagesPage {
  readonly messages: readonly ChatMessage[];
  readonly limit: number;
  readonly hasMore: boolean;
  readonly nextBeforeSeq: number | null;
}

export interface ChatTransport {
  // Auth & Personal Access Tokens
  getAuthSession(): Promise<AuthSessionPayload | null>;
  login(identifier: string, password: string): Promise<AuthSessionPayload>;
  register(input: RegisterUserInput): Promise<AuthSessionPayload>;
  logout(): Promise<void>;
  changePassword(oldPassword: string, newPassword: string): Promise<void>;
  listPersonalAccessTokens(): Promise<PersonalAccessToken[]>;
  createPersonalAccessToken(
    name: string,
    expiresInDays?: number
  ): Promise<CreatedPersonalAccessToken>;
  revokePersonalAccessToken(tokenId: string): Promise<void>;

  // Workspace context
  getWorkspaceId(): string;
  setWorkspaceId(workspaceId: string): void;

  // Workspaces
  listWorkspaces(): Promise<Workspace[]>;
  createWorkspace(input: CreateWorkspaceInput): Promise<Workspace>;
  updateWorkspace(
    workspaceId: string,
    patch: UpdateWorkspaceInput
  ): Promise<Workspace>;
  listWorkspaceMembers(workspaceId?: string): Promise<WorkspaceMember[]>;
  removeWorkspaceMember(
    workspaceId: string,
    userId: string
  ): Promise<RemoveWorkspaceMemberResult>;
  createWorkspaceInvite(workspaceId?: string): Promise<WorkspaceInvite>;
  joinWorkspace(code: string): Promise<JoinWorkspaceResponse>;

  // Public invite & card previews
  previewInvite(code: string): Promise<InvitePreview>;
  previewCard(cardCode: string): Promise<CardPreview>;

  // User & Settings
  getCurrentUser(): Promise<HumanSender>;
  updateUserProfile(patch: UserProfilePatch): Promise<HumanSender>;
  getUserSettings(): Promise<UserSettings>;
  updateUserSettings(patch: UserSettingsPatch): Promise<UserSettings>;

  // Groups
  listGroups(scope?: string): Promise<ChatGroup[]>;
  getGroup(groupId: string): Promise<ChatGroup>;
  createGroup(input: CreateGroupInput): Promise<ChatGroup>;
  updateGroup(groupId: string, patch: GroupSettingsPatch): Promise<ChatGroup>;
  addMemberToGroup(groupId: string, member: Sender): Promise<ChatGroup>;
  removeGroupMember(groupId: string, memberId: string): Promise<ChatGroup>;
  dissolveGroup(groupId: string): Promise<void>;
  markGroupRead(groupId: string, readSeq: number): Promise<void>;
  createGroupInvite(groupId: string, reset?: boolean): Promise<GroupInvite>;
  joinGroupByInvite(code: string): Promise<JoinGroupByInviteResult>;

  // Messages
  listMessages(groupId: string): Promise<ChatMessage[]>;
  listMessagesPage?(
    groupId: string,
    options?: ListMessagesPageOptions
  ): Promise<ChatMessagesPage>;
  sendMessage(input: SendMessageInput): Promise<ChatMessage>;
  recallMessage(groupId: string, seq: number): Promise<void>;
  toggleReaction(
    groupId: string,
    seq: number,
    emoji: string
  ): Promise<ChatMessage>;
  cancelActiveResponse(groupId: string): Promise<void>;
  resetGroupContext?(groupId: string): Promise<ChatMessage>;

  // Team Issues & Customizable Status Catalog
  listIssueStatuses(includeArchived?: boolean): Promise<IssueStatusEntry[]>;
  createIssueStatus(input: CreateIssueStatusInput): Promise<IssueStatusEntry>;
  updateIssueStatus(
    statusId: string,
    patch: UpdateIssueStatusInput
  ): Promise<IssueStatusEntry>;
  reorderIssueStatuses(
    statusIds: readonly string[]
  ): Promise<IssueStatusEntry[]>;
  deleteIssueStatus(
    statusId: string,
    fallbackStatusKey?: string
  ): Promise<void>;
  listIssues(): Promise<TeamIssue[]>;
  createIssue(input: CreateIssueInput): Promise<CreateIssueResponse>;
  updateIssue(
    issueId: string,
    patch: UpdateIssueInput
  ): Promise<UpdateIssueResponse>;
  deleteIssue(issueId: string): Promise<void>;

  // Agents, Config, Env & Three-Root Skills
  listAvailableAgents(scope?: string): Promise<AgentSender[]>;
  mountAgentToWorkspace(
    workspaceId: string,
    agentId: string
  ): Promise<AgentSender>;
  unmountAgentFromWorkspace(
    workspaceId: string,
    agentId: string
  ): Promise<AgentSender>;
  updateAgent(agentId: string, patch: AgentProfilePatch): Promise<AgentSender>;
  updateAgentConfig(
    agentId: string,
    patch: AgentConfigPatch
  ): Promise<AgentSender>;
  getAgentEnv(agentId: string): Promise<Record<string, string>>;
  putAgentEnv(
    agentId: string,
    env: Record<string, string>
  ): Promise<Record<string, string>>;
  updateAgentWakeMode(agentId: string, mode: WakeMode): Promise<AgentSender>;
  createAgent(input: CreateAgentInput): Promise<AgentSender>;
  listWorkspaceSkills(): Promise<SkillEntry[]>;
  listAgentSkills(agentId: string): Promise<AgentSkillsBundle>;
  syncAgentSkills(agentId: string): Promise<AgentSkillsBundle>;
  toggleAgentSkill(
    agentId: string,
    skillKey: string,
    root: SkillRoot,
    enabled: boolean
  ): Promise<AgentSkillsBundle>;
  importAgentSkill(
    agentId: string,
    skillKey: string,
    root: SkillRoot
  ): Promise<AgentSkillsBundle>;

  // Contacts & Knowledge
  listContacts(): Promise<ContactsBundle>;
  searchContacts(
    query: string,
    forMemberId?: string
  ): Promise<readonly ContactSearchResult[]>;
  sendFriendRequest(
    input: SendFriendRequestInput
  ): Promise<SendFriendRequestResult>;
  respondFriendRequest(requestId: string, accept: boolean): Promise<void>;
  removeFriend(friendId: string, ownerId?: string): Promise<void>;
  respondGroupInvitation(
    invitationId: string,
    accept: boolean
  ): Promise<ChatGroup | null>;
  listKnowledgeFiles(groupId: string): Promise<KnowledgeFile[]>;
  addKnowledgeFile(
    groupId: string,
    input: AddKnowledgeFileInput
  ): Promise<KnowledgeFile>;
  deleteKnowledgeFile(groupId: string, fileId: string): Promise<void>;

  // Scheduled Jobs
  listGroupSchedules(groupId: string): Promise<readonly ScheduledJob[]>;
  createGroupSchedule(
    groupId: string,
    input: CreateScheduledJobInput
  ): Promise<ScheduledJob>;
  updateGroupSchedule(
    groupId: string,
    jobId: string,
    patch: UpdateScheduledJobInput
  ): Promise<ScheduledJob>;
  deleteGroupSchedule(groupId: string, jobId: string): Promise<void>;
  runGroupScheduleNow(groupId: string, jobId: string): Promise<ScheduledJobRun>;
  listScheduledJobRuns(
    groupId: string,
    jobId: string
  ): Promise<readonly ScheduledJobRun[]>;

  // Uploads & Local Daemon
  uploadFile(file: File): Promise<UploadedFileResult>;
  listDaemonStatus(): Promise<DaemonRuntimeStatus[]>;

  // Real-time stream
  subscribe(listener: RealtimeEventListener): () => void;
}
