import type { StateCreator } from 'zustand';
import type { ChatTransport } from '@chatbot/shared-api-client';
import type {
  AgentProfilePatch,
  AgentSender,
  ChatGroup,
  ChatMessage,
  CreateGroupInput,
  FriendRequest,
  GroupInvitation,
  GroupSettingsPatch,
  HumanSender,
  KnowledgeFile,
  MessageAttachment,
  PairingCode,
  Sender,
  UserProfilePatch,
  UserSettings,
  WakeMode,
} from '@chatbot/shared-domain';

export interface UnreadBoundarySnapshot {
  readonly readSeq: number;
  readonly count: number;
}

export interface SessionSlice {
  readonly initialized: boolean;
  readonly isLoading: boolean;
  readonly currentUser: HumanSender | null;
  readonly settings: UserSettings;
  readonly updateSettings: (partial: Partial<UserSettings>) => void;
  readonly updateUserProfile: (patch: UserProfilePatch) => void;
}

export interface AgentSlice {
  readonly availableAgents: readonly AgentSender[];
  readonly updateAgentWakeMode: (
    agentId: string,
    mode: WakeMode
  ) => Promise<void>;
  readonly updateAgentPlatform: (
    agentId: string,
    platform: string,
    badge: string
  ) => void;
  readonly updateAgentProfile: (
    agentId: string,
    patch: AgentProfilePatch
  ) => void;
  readonly createPairingCode: (groupId: string) => Promise<PairingCode>;
}

export interface GroupSlice {
  readonly groups: readonly ChatGroup[];
  readonly activeGroupId: string | null;
  readonly selectGroup: (groupId: string) => Promise<void>;
  readonly createGroup: (input: CreateGroupInput) => Promise<ChatGroup>;
  readonly openDirectChatWith: (sender: Sender) => Promise<void>;
  readonly addMemberToGroup: (
    groupId: string,
    member: Sender
  ) => Promise<void>;
  readonly updateGroupSettings: (
    groupId: string,
    patch: GroupSettingsPatch
  ) => void;
  readonly removeMemberFromGroup: (groupId: string, memberId: string) => void;
  readonly transferGroupOwner: (groupId: string, memberId: string) => void;
  readonly leaveGroup: (groupId: string) => void;
  readonly dissolveGroup: (groupId: string) => void;
}

export interface MessageSlice {
  readonly messagesByGroup: Readonly<Record<string, readonly ChatMessage[]>>;
  readonly unreadBoundaryByGroup: Readonly<
    Record<string, UnreadBoundarySnapshot | undefined>
  >;
  readonly replyTargetByGroup: Readonly<Record<string, ChatMessage | null>>;
  readonly pendingAttachmentsByGroup: Readonly<
    Record<string, readonly MessageAttachment[]>
  >;
  readonly attachmentErrorByGroup: Readonly<Record<string, string | null>>;
  readonly sendMessage: (groupId: string, text: string) => Promise<void>;
  readonly recallMessage: (groupId: string, seq: number) => Promise<void>;
  readonly cancelResponse: (groupId: string) => Promise<void>;
  readonly setReplyTarget: (
    groupId: string,
    message: ChatMessage | null
  ) => void;
  readonly addPendingAttachments: (
    groupId: string,
    files: FileList | readonly File[]
  ) => string | null;
  readonly removePendingAttachment: (groupId: string, id: string) => void;
}

export interface KnowledgeSlice {
  readonly knowledgeFilesByGroup: Readonly<
    Record<string, readonly KnowledgeFile[]>
  >;
  readonly uploadKnowledgeFiles: (
    groupId: string,
    files: FileList | readonly File[]
  ) => void;
  readonly deleteKnowledgeFile: (groupId: string, fileId: string) => void;
}

export interface SocialSlice {
  readonly friendRequests: readonly FriendRequest[];
  readonly groupInvitations: readonly GroupInvitation[];
  readonly friendsByMemberId: Readonly<Record<string, readonly Sender[]>>;
  readonly respondFriendRequest: (
    requestId: string,
    action: 'accept' | 'ignore'
  ) => void;
  readonly respondGroupInvitation: (
    invitationId: string,
    action: 'accept' | 'ignore'
  ) => Promise<void>;
}

export interface ChatStoreCore {
  readonly transport: ChatTransport;
  readonly initialize: (transport?: ChatTransport) => Promise<void>;
  readonly dispose: () => void;
}

export type ChatStoreState = ChatStoreCore &
  SessionSlice &
  AgentSlice &
  GroupSlice &
  MessageSlice &
  KnowledgeSlice &
  SocialSlice;

export type ChatStoreSlice<T> = StateCreator<ChatStoreState, [], [], T>;
