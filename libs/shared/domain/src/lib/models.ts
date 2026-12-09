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
  readonly name: string;
  readonly avatar?: string;
  readonly platform: string;
  readonly badge: string;
  readonly wakeState: AgentWakeState;
  readonly wakeMode?: WakeMode;
  readonly intro?: string;
  readonly acceptFriendRequests?: boolean;
  readonly cardCode?: string;
  readonly ownerName?: string;
}

export type Sender = HumanSender | AgentSender;

export type MessageStatus =
  | 'sending'
  | 'streaming'
  | 'sent'
  | 'error'
  | 'recalled';

export interface MessageAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly url: string;
  readonly width?: number;
  readonly height?: number;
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
  readonly summary?: string;
  readonly reasoning?: string;
  readonly attachments: readonly MessageAttachment[];
  readonly replyToSeq?: number;
  readonly readByIds?: readonly string[];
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
}

export type RealtimeEvent =
  | { readonly type: 'message.created'; readonly message: ChatMessage }
  | {
      readonly type: 'message.delta';
      readonly groupId: string;
      readonly messageId: string;
      readonly textDelta?: string;
      readonly reasoningDelta?: string;
    }
  | {
      readonly type: 'message.completed';
      readonly groupId: string;
      readonly messageId: string;
    }
  | {
      readonly type: 'message.recalled';
      readonly groupId: string;
      readonly seq: number;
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
    };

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

export interface CreateGroupInput {
  readonly name: string;
  readonly topic: string;
  readonly category?: string;
  readonly agentIds: readonly string[];
  readonly directPeer?: Sender;
  readonly extraMembers?: readonly Sender[];
}

export interface PairingCode {
  readonly code: string;
  readonly expiresAt: string;
  readonly commandHint: string;
}

export type DensityPreference = 'comfortable' | 'compact';
export type ThemePreference = 'light' | 'system';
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
