export type WorkspaceKind = 'personal' | 'team';

export interface Workspace {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string;
  readonly issuePrefix: string;
  readonly avatarUrl?: string;
  readonly createdAt: string;
  readonly kind?: WorkspaceKind;
}

export interface WorkspaceMember {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly name: string;
  readonly avatar?: string;
  readonly role: string;
  readonly createdAt: string;
}

export interface WorkspaceInvite {
  readonly code: string;
  readonly workspaceId: string;
  readonly expiresAt: string;
}

export interface JoinWorkspaceResponse {
  readonly workspace: Workspace;
  readonly member: WorkspaceMember;
}

export interface CreateWorkspaceInput {
  readonly name: string;
  readonly description?: string;
  readonly issuePrefix?: string;
}

export interface UpdateWorkspaceInput {
  readonly name?: string;
  readonly description?: string;
  readonly issuePrefix?: string;
}

export type IssueStatusCategory = 'unstarted' | 'started' | 'done' | 'closed';

export type IssueStatusIcon =
  | 'dotted'
  | 'circle'
  | 'half'
  | 'three_quarters'
  | 'check'
  | 'slash'
  | 'cross';

export interface IssueStatusEntry {
  readonly id: string;
  readonly workspaceId: string;
  readonly key: string;
  readonly name: string;
  readonly description?: string;
  readonly category: IssueStatusCategory;
  readonly color: string;
  readonly icon: IssueStatusIcon;
  readonly isSystem: boolean;
  readonly position: number;
  readonly archivedAt?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type IssuePriority = 'urgent' | 'high' | 'medium' | 'low';

export type IssueChatMode = 'direct' | 'group';

export interface TeamIssue {
  readonly id: string;
  readonly workspaceId: string;
  readonly identifier: string;
  readonly title: string;
  readonly description: string;
  readonly status: string;
  readonly priority: IssuePriority;
  readonly assigneeIds: readonly string[];
  readonly groupId: string;
  readonly chatMode: IssueChatMode;
  readonly workdir?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateIssueInput {
  readonly title: string;
  readonly description?: string;
  readonly status?: string;
  readonly priority?: IssuePriority;
  readonly assigneeIds: readonly string[];
  readonly collab?: GroupCollabConfig;
  readonly workdir?: string;
}

export interface CreateIssueResponse {
  readonly issue: TeamIssue;
  readonly group: ChatGroup;
  readonly openingMessage: ChatMessage;
}

export interface UpdateIssueInput {
  readonly title?: string;
  readonly description?: string;
  readonly status?: string;
  readonly priority?: IssuePriority;
  readonly assigneeIds?: readonly string[];
  readonly workdir?: string;
}

export interface UpdateIssueResponse {
  readonly issue: TeamIssue;
  readonly systemMessage?: ChatMessage;
}

export interface CreateIssueStatusInput {
  readonly key?: string;
  readonly name: string;
  readonly description?: string;
  readonly category: IssueStatusCategory;
  readonly color: string;
  readonly icon: IssueStatusIcon;
}

export interface UpdateIssueStatusInput {
  readonly name?: string;
  readonly description?: string;
  readonly color?: string;
  readonly icon?: IssueStatusIcon;
  readonly position?: number;
  readonly archived?: boolean;
}

export type SkillRoot = 'workspace' | 'provider' | 'universal' | 'plugin';

export interface SkillEntry {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly root: SkillRoot;
  readonly plugin?: string;
  readonly enabled: boolean;
  readonly sourcePath?: string;
}

export interface AgentSkillsBundle {
  readonly skills: readonly SkillEntry[];
  readonly runtimeSkills: readonly SkillEntry[];
}

export interface ConversationStarter {
  readonly label: string;
  readonly prompt: string;
}

export interface InvocationTarget {
  readonly targetType: string;
  readonly targetId: string;
}

export type AgentPermissionMode = 'private' | 'public_to';

export type AgentToolDetailsVisibility = 'everyone' | 'restricted';

export interface AgentConfigPatch {
  readonly instructions?: string;
  readonly conversationStarters?: readonly ConversationStarter[];
  readonly runtimeId?: string;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly workdir?: string;
  readonly maxConcurrentTasks?: number;
  readonly customArgs?: readonly string[];
  readonly mcpConfigJson?: string;
  readonly permissionMode?: AgentPermissionMode;
  readonly invocationTargets?: readonly InvocationTarget[];
  readonly toolDetailsVisibility?: AgentToolDetailsVisibility;
  readonly archived?: boolean;
}

export type AgentWakeState =
  | 'online'
  | 'thinking'
  | 'fallback'
  | 'yielded'
  | 'offline';

export type CheckInIntervalMinutes = 5 | 15 | 30 | 60;

export type WakeMode =
  | { readonly kind: 'oncall' }
  | {
      readonly kind: 'checkin';
      readonly intervalMinutes: CheckInIntervalMinutes;
    }
  | { readonly kind: 'paused' };

export interface HumanSender {
  readonly kind: 'human';
  readonly id: string;
  readonly name: string;
  readonly avatar?: string;
  readonly isSelf?: boolean;
  readonly intro?: string;
  readonly acceptFriendRequests?: boolean;
  readonly cardCode?: string;
}

export interface AuthAccount {
  readonly userId: string;
  readonly username: string;
  readonly email: string;
  readonly user: HumanSender;
}

export interface PersonalAccessToken {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly tokenPrefix: string;
  readonly lastUsedAt?: string;
  readonly expiresAt?: string;
  readonly revokedAt?: string;
  readonly createdAt: string;
}

export interface CreatedPersonalAccessToken {
  readonly token: PersonalAccessToken;
  readonly plainToken: string;
}

export interface AuthSessionPayload {
  readonly token?: string;
  readonly account: AuthAccount;
  readonly workspaces: readonly Workspace[];
}

export interface RegisterUserInput {
  readonly username: string;
  readonly email: string;
  readonly password: string;
  readonly displayName?: string;
}

export type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated';

export interface UserProfilePatch {
  readonly name?: string;
  readonly avatar?: string | undefined;
  readonly intro?: string;
  readonly acceptFriendRequests?: boolean;
}

export interface AgentProfilePatch {
  readonly name?: string;
  readonly avatar?: string | undefined;
  readonly intro?: string;
  readonly acceptFriendRequests?: boolean;
}

export interface AgentSender {
  readonly kind: 'agent';
  readonly id: string;
  readonly workspaceId?: string;
  readonly ownerId?: string;
  readonly name: string;
  readonly avatar?: string;
  readonly platform: string;
  readonly badge: string;
  readonly wakeState: AgentWakeState;
  readonly wakeMode?: WakeMode;
  readonly intro?: string;
  readonly instructions?: string;
  readonly conversationStarters?: readonly ConversationStarter[];
  readonly runtimeId?: string;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly workdir?: string;
  readonly maxConcurrentTasks?: number;
  readonly customArgs?: readonly string[];
  readonly hasCustomEnv?: boolean;
  readonly customEnvKeyCount?: number;
  readonly mcpConfigJson?: string;
  readonly mcpConfigRedacted?: boolean;
  readonly permissionMode?: AgentPermissionMode;
  readonly invocationTargets?: readonly InvocationTarget[];
  readonly toolDetailsVisibility?: AgentToolDetailsVisibility;
  readonly archivedAt?: string;
  readonly acceptFriendRequests?: boolean;
  readonly cardCode?: string;
  readonly ownerName?: string;
  readonly skills?: readonly SkillEntry[];
  readonly runtimeSkills?: readonly SkillEntry[];
  readonly mountedWorkspaceIds?: readonly string[];
}

export type Sender = HumanSender | AgentSender;

export type MessageStatus =
  | 'sending'
  | 'streaming'
  | 'sent'
  | 'cancelled'
  | 'error'
  | 'recalled';

export type MessageContentPart =
  | {
      readonly type: 'reasoning';
      readonly text: string;
      readonly parentCallId?: string;
    }
  | {
      readonly type: 'tool-call';
      readonly toolCallId: string;
      readonly toolName: string;
      readonly argsText: string;
      readonly result?: string;
      readonly isError?: boolean;
      readonly parentCallId?: string;
    }
  | {
      readonly type: 'text';
      readonly text: string;
      readonly parentCallId?: string;
    };

export interface MessageReaction {
  readonly emoji: string;
  readonly memberIds: readonly string[];
}

export interface MessageAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly url: string;
  readonly width?: number;
  readonly height?: number;
}

export interface UploadedFileResult {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly url: string;
}

export interface DaemonRuntimeStatus {
  readonly runtimeId: string;
  readonly agentId: string;
  readonly platform: string;
  readonly daemonId: string;
  readonly online: boolean;
}

export const MAX_MESSAGE_ATTACHMENTS = 8;

export interface KnowledgeFile {
  readonly id: string;
  readonly groupId: string;
  readonly name: string;
  readonly bytes: number;
  readonly mimeType: string;
  readonly uploadedBy: Sender;
  readonly uploadedAt: string;
  readonly url?: string;
}

export interface AddKnowledgeFileInput {
  readonly name: string;
  readonly bytes: number;
  readonly mimeType: string;
  readonly url?: string;
}

export const KNOWLEDGE_GROUP_QUOTA_BYTES = 50 * 1024 * 1024;
export const KNOWLEDGE_MAX_FILE_BYTES = 10 * 1024 * 1024;

export type ChatMessageKind = 'message' | 'system';

export interface ChatMessage {
  readonly id: string;
  readonly groupId: string;
  readonly seq: number;
  readonly opKey: string;
  readonly kind?: ChatMessageKind;
  readonly sender: Sender;
  readonly text: string;
  readonly parts?: readonly MessageContentPart[];
  readonly summary?: string;
  readonly reasoning?: string;
  readonly attachments: readonly MessageAttachment[];
  readonly replyToSeq?: number;
  readonly readByIds?: readonly string[];
  readonly reactions?: readonly MessageReaction[];
  readonly createdAt: string;
  readonly status: MessageStatus;
}

export type GroupCollabMode = 'none' | 'lead' | 'pair' | 'only' | 'own';

export interface GroupCollabConfig {
  readonly mode: GroupCollabMode;
  readonly leadAgentId?: string;
  readonly doerAgentId?: string;
  readonly checkerAgentId?: string;
  readonly rules?: string;
}

export interface GroupSettingsPatch {
  readonly name?: string;
  readonly topic?: string;
  readonly rules?: string;
  readonly category?: string;
  readonly visibility?: 'private' | 'public';
  readonly pinned?: boolean;
  readonly muted?: boolean;
  readonly joinEmails?: boolean;
  readonly collab?: GroupCollabConfig;
}

export interface ChatGroup {
  readonly id: string;
  readonly workspaceId?: string;
  readonly name: string;
  readonly topic: string;
  readonly category?: string;
  readonly unreadCount: number;
  readonly lastSeq: number;
  readonly readSeq: number;
  readonly members: readonly Sender[];
  readonly pinned?: boolean;
  readonly muted?: boolean;
  readonly joinEmails?: boolean;
  readonly visibility?: 'private' | 'public';
  readonly rules?: string;
  readonly createdAt?: string;
  readonly ownerId?: string;
  readonly isDirect?: boolean;
  readonly collab?: GroupCollabConfig;
  readonly isSample?: boolean;
  readonly lastMessagePreview?: string;
  readonly updatedAt: string;
  readonly issueId?: string;
  readonly issueIdentifier?: string;
}

export type ScheduledJobType = 'cron' | 'interval' | 'once';

export type ScheduledJobRunStatus =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'skipped_offline'
  | 'skipped_overlap';

export interface ScheduledJob {
  readonly id: string;
  readonly workspaceId: string;
  readonly groupId: string;
  readonly name: string;
  readonly prompt: string;
  readonly agentId: string;
  readonly agentName?: string;
  readonly ownerId: string;
  readonly scheduleType: ScheduledJobType;
  readonly cronExpr?: string;
  readonly intervalMinutes?: number;
  readonly runAt?: string;
  readonly timezone: string;
  readonly enabled: boolean;
  readonly nextRunAt?: string | null;
  readonly lastRunAt?: string | null;
  readonly lastStatus?: ScheduledJobRunStatus | null;
  readonly lastError?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ScheduledJobRun {
  readonly id: string;
  readonly jobId: string;
  readonly groupId: string;
  readonly agentId: string;
  readonly triggerType: 'scheduled' | 'manual';
  readonly status: ScheduledJobRunStatus;
  readonly messageId?: string;
  readonly error?: string;
  readonly startedAt: string;
  readonly finishedAt?: string | null;
  readonly durationMs?: number;
}

export interface CreateScheduledJobInput {
  readonly name: string;
  readonly prompt: string;
  readonly agentId: string;
  readonly scheduleType: ScheduledJobType;
  readonly cronExpr?: string;
  readonly intervalMinutes?: number;
  readonly runAt?: string;
  readonly timezone?: string;
  readonly enabled?: boolean;
}

export interface UpdateScheduledJobInput {
  readonly name?: string;
  readonly prompt?: string;
  readonly agentId?: string;
  readonly scheduleType?: ScheduledJobType;
  readonly cronExpr?: string;
  readonly intervalMinutes?: number;
  readonly runAt?: string;
  readonly timezone?: string;
  readonly enabled?: boolean;
}

export type MessagePartDeltaType =
  | 'reasoning'
  | 'text'
  | 'tool-call-start'
  | 'tool-call-delta'
  | 'tool-call-result';

export type RealtimeEvent =
  | { readonly type: 'message.created'; readonly message: ChatMessage }
  | {
      readonly type: 'message.delta';
      readonly groupId: string;
      readonly messageId: string;
      readonly textDelta?: string;
      readonly reasoningDelta?: string;
      readonly eventId?: string;
      readonly seq?: number;
    }
  | {
      readonly type: 'message.part.delta';
      readonly groupId: string;
      readonly messageId: string;
      readonly partType: MessagePartDeltaType;
      readonly delta?: string;
      readonly toolCallId?: string;
      readonly toolName?: string;
      readonly argsText?: string;
      readonly result?: string;
      readonly isError?: boolean;
      readonly parentCallId?: string;
      readonly eventId?: string;
      readonly seq?: number;
    }
  | {
      readonly type: 'message.completed';
      readonly groupId: string;
      readonly messageId: string;
      readonly status?: MessageStatus;
      readonly message?: ChatMessage;
    }
  | {
      readonly type: 'message.recalled';
      readonly groupId: string;
      readonly seq: number;
    }
  | {
      readonly type: 'message.reaction';
      readonly groupId: string;
      readonly seq: number;
      readonly reactions: readonly MessageReaction[];
    }
  | {
      readonly type: 'agent.thinking';
      readonly groupId: string;
      readonly agentId: string;
      readonly thinking: boolean;
    }
  | {
      readonly type: 'group.read';
      readonly groupId: string;
      readonly readSeq: number;
      readonly readerId?: string;
    }
  | {
      readonly type: 'group.updated';
      readonly group: ChatGroup;
    }
  | {
      readonly type: 'group.dissolved';
      readonly workspaceId?: string;
      readonly groupId: string;
    }
  | {
      readonly type: 'agent.updated';
      readonly agent: AgentSender;
    }
  | {
      readonly type: 'issue.created';
      readonly issue: TeamIssue;
      readonly group?: ChatGroup;
    }
  | {
      readonly type: 'issue.updated';
      readonly issue: TeamIssue;
    }
  | {
      readonly type: 'issue.deleted';
      readonly workspaceId?: string;
      readonly issueId: string;
      readonly groupId?: string;
    }
  | {
      readonly type: 'issue.statuses.updated';
      readonly statuses: readonly IssueStatusEntry[];
    }
  | {
      readonly type: 'schedule.updated';
      readonly groupId: string;
      readonly job: ScheduledJob;
    }
  | {
      readonly type: 'schedule.deleted';
      readonly groupId: string;
      readonly jobId: string;
    }
  | {
      readonly type: 'contacts.updated';
      readonly reason?: string;
      readonly affectedUserIds?: readonly string[];
      readonly request?: FriendRequest;
    }
  | {
      readonly type: 'workspace.member.joined';
      readonly workspaceId: string;
      readonly member: WorkspaceMember;
    }
  | {
      readonly type: 'workspace.member.removed';
      readonly workspaceId: string;
      readonly removedUserId: string;
      readonly unmountedAgentIds?: readonly string[];
    }
  | { readonly type: 'stream.reconnected' };

export interface SendMessageInput {
  readonly groupId: string;
  readonly text: string;
  readonly attachments?: readonly MessageAttachment[];
  readonly replyToSeq?: number;
  readonly opKey?: string;
}

export interface FriendRequest {
  readonly id: string;
  readonly from: Sender;
  readonly to: Sender;
  readonly note?: string;
  readonly createdAt: string;
}

export interface GroupInvitation {
  readonly id: string;
  readonly inviters: readonly Sender[];
  readonly groupName: string;
  readonly groupTopic: string;
  readonly groupMembers: readonly Sender[];
  readonly createdAt: string;
}

export type ContactRelationStatus =
  | 'none'
  | 'friend'
  | 'outgoing_pending'
  | 'incoming_pending';

export interface ContactSearchResult {
  readonly sender: Sender;
  readonly relation: ContactRelationStatus;
  readonly pendingRequestId?: string;
}

export interface SendFriendRequestInput {
  readonly fromId?: string;
  readonly toId?: string;
  readonly query?: string;
  readonly note?: string;
}

export interface SendFriendRequestResult {
  readonly request: FriendRequest;
  readonly autoAccepted: boolean;
}

export interface ContactsBundle {
  readonly friends: readonly Sender[];
  readonly friendsByMemberId?: Readonly<Record<string, readonly Sender[]>>;
  readonly friendRequests: readonly FriendRequest[];
  readonly outgoingFriendRequests?: readonly FriendRequest[];
  readonly groupInvitations: readonly GroupInvitation[];
}

export interface CreateGroupInput {
  readonly name: string;
  readonly topic: string;
  readonly category?: string;
  readonly agentIds: readonly string[];
  readonly directPeer?: Sender;
  readonly extraMembers?: readonly Sender[];
  readonly collab?: GroupCollabConfig;
}

export interface CreateAgentInput {
  readonly name: string;
  readonly platform: string;
  readonly runtimeId?: string;
  readonly intro?: string;
  readonly instructions?: string;
  readonly model?: string;
  readonly workdir?: string;
  readonly groupId?: string;
}

export type DensityPreference = 'comfortable' | 'compact';
export type ThemePreference = 'light' | 'pure-white' | 'system' | 'dark';
export type AvatarTheme = 'crosspet' | 'minimal';
export type LocalePreference = 'zh-CN' | 'en' | 'ja';

export interface UserSettings {
  readonly notificationsEnabled: boolean;
  readonly soundEnabled: boolean;
  readonly voiceDictationEnabled: boolean;
  readonly density: DensityPreference;
  readonly theme: ThemePreference;
  readonly avatarTheme: AvatarTheme;
  readonly localAgentFallbackConsent: boolean;
  readonly locale?: LocalePreference;
  readonly expandLongMessages?: boolean;
}

export type UserSettingsPatch = Partial<UserSettings>;

export const DEFAULT_USER_SETTINGS: UserSettings = {
  notificationsEnabled: true,
  soundEnabled: false,
  voiceDictationEnabled: true,
  density: 'comfortable',
  theme: 'light',
  avatarTheme: 'crosspet',
  localAgentFallbackConsent: false,
  locale: 'zh-CN',
  expandLongMessages: true,
};

export interface FileTreeChangeNode {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly status?: 'added' | 'modified' | 'deleted' | 'renamed';
}

export type PreviewItem =
  | {
      readonly kind: 'file';
      readonly id: string;
      readonly title: string;
      readonly url: string;
      readonly mimeType: string;
      readonly size?: number;
      readonly width?: number;
      readonly height?: number;
    }
  | {
      readonly kind: 'code';
      readonly id: string;
      readonly title: string;
      readonly language: string;
      readonly code: string;
    }
  | {
      readonly kind: 'html';
      readonly id: string;
      readonly title: string;
      readonly html: string;
      readonly language?: 'html' | 'svg';
    }
  | {
      readonly kind: 'markdown';
      readonly id: string;
      readonly title: string;
      readonly markdown: string;
      readonly meta?: string;
    }
  | {
      readonly kind: 'mermaid';
      readonly id: string;
      readonly title: string;
      readonly code: string;
    }
  | {
      readonly kind: 'file-tree';
      readonly id: string;
      readonly title: string;
      readonly files: readonly FileTreeChangeNode[];
      readonly summary?: string;
    }
  | {
      readonly kind: 'webview';
      readonly id: string;
      readonly title: string;
      readonly url: string;
    }
  | {
      readonly kind: 'subagent';
      readonly id: string;
      readonly title: string;
      readonly messageId: string;
      readonly groupId: string;
      readonly toolCallId: string;
      readonly role: string;
      readonly agent?: AgentSender;
      readonly model?: string;
      readonly prompt?: string;
      readonly status: 'running' | 'completed' | 'error';
      readonly steps: readonly MessageContentPart[];
      readonly result?: string;
    };

export interface PreviewTab {
  readonly id: string;
  readonly scopeId: string;
  readonly item: PreviewItem;
  readonly faviconUrl?: string | null;
  readonly isPreview?: boolean;
  readonly isPinned?: boolean;
  readonly createdAt: number;
}

export interface ScopeSidePanelState {
  readonly isOpen: boolean;
  readonly width: number;
  readonly hasManualWidth?: boolean;
  readonly activeTabId: string | null;
  readonly tabs: readonly PreviewTab[];
}

export interface PendingQuoteRequest {
  readonly text: string;
  readonly url?: string;
  readonly nonce: number;
}
