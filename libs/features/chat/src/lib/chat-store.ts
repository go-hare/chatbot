import { create } from 'zustand';
import {
  MockChatTransport,
  createInitialFriendRequests,
  createInitialFriendsByMemberId,
  createInitialGroupInvitations,
  createInitialKnowledgeFilesByGroup,
  type ChatTransport,
} from '@chatbot/shared-api-client';
import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import {
  DEFAULT_USER_SETTINGS,
  KNOWLEDGE_GROUP_QUOTA_BYTES,
  KNOWLEDGE_MAX_FILE_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  applyRealtimeEventToGroups,
  applyRealtimeEventToMessages,
  isAgentSender,
  isSelfSender,
  type AgentProfilePatch,
  type AgentSender,
  type ChatGroup,
  type ChatMessage,
  type CreateGroupInput,
  type FriendRequest,
  type GroupCollabConfig,
  type GroupInvitation,
  type GroupSettingsPatch,
  type HumanSender,
  type KnowledgeFile,
  type MessageAttachment,
  type PairingCode,
  type RealtimeEvent,
  type Sender,
  type UserProfilePatch,
  type UserSettings,
  type WakeMode,
} from '@chatbot/shared-domain';

export interface UnreadBoundarySnapshot {
  readonly readSeq: number;
  readonly count: number;
}

export interface ChatStoreState {
  readonly transport: ChatTransport;
  readonly initialized: boolean;
  readonly isLoading: boolean;
  readonly currentUser: HumanSender | null;
  readonly availableAgents: readonly AgentSender[];
  readonly friendRequests: readonly FriendRequest[];
  readonly groupInvitations: readonly GroupInvitation[];
  readonly friendsByMemberId: Readonly<Record<string, readonly Sender[]>>;
  readonly groups: readonly ChatGroup[];
  readonly activeGroupId: string | null;
  readonly messagesByGroup: Readonly<Record<string, readonly ChatMessage[]>>;
  readonly unreadBoundaryByGroup: Readonly<
    Record<string, UnreadBoundarySnapshot | undefined>
  >;
  readonly replyTargetByGroup: Readonly<Record<string, ChatMessage | null>>;
  readonly pendingAttachmentsByGroup: Readonly<
    Record<string, readonly MessageAttachment[]>
  >;
  readonly attachmentErrorByGroup: Readonly<Record<string, string | null>>;
  readonly knowledgeFilesByGroup: Readonly<
    Record<string, readonly KnowledgeFile[]>
  >;
  readonly settings: UserSettings;
  readonly initialize: (transport?: ChatTransport) => Promise<void>;
  readonly selectGroup: (groupId: string) => Promise<void>;
  readonly sendMessage: (groupId: string, text: string) => Promise<void>;
  readonly recallMessage: (groupId: string, seq: number) => Promise<void>;
  readonly cancelResponse: (groupId: string) => Promise<void>;
  readonly createGroup: (input: CreateGroupInput) => Promise<ChatGroup>;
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
  readonly openDirectChatWith: (sender: Sender) => Promise<void>;
  readonly createPairingCode: (groupId: string) => Promise<PairingCode>;
  readonly setReplyTarget: (
    groupId: string,
    message: ChatMessage | null
  ) => void;
  readonly addPendingAttachments: (
    groupId: string,
    files: FileList | readonly File[]
  ) => string | null;
  readonly removePendingAttachment: (groupId: string, id: string) => void;
  readonly uploadKnowledgeFiles: (
    groupId: string,
    files: FileList | readonly File[]
  ) => void;
  readonly deleteKnowledgeFile: (groupId: string, fileId: string) => void;
  readonly updateSettings: (partial: Partial<UserSettings>) => void;
  readonly updateUserProfile: (patch: UserProfilePatch) => void;
  readonly respondFriendRequest: (
    requestId: string,
    action: 'accept' | 'ignore'
  ) => void;
  readonly respondGroupInvitation: (
    invitationId: string,
    action: 'accept' | 'ignore'
  ) => Promise<void>;
  readonly dispose: () => void;
}

let unsubscribeTransport: (() => void) | null = null;
let attachmentCounter = 1;
let knowledgeFileCounter = 1;
let systemMessageCounter = 1;

function isCollabEqual(
  a?: GroupCollabConfig,
  b?: GroupCollabConfig
): boolean {
  const modeA = a?.mode ?? 'none';
  const modeB = b?.mode ?? 'none';
  return (
    modeA === modeB &&
    (a?.leadAgentId ?? '') === (b?.leadAgentId ?? '') &&
    (a?.doerAgentId ?? '') === (b?.doerAgentId ?? '') &&
    (a?.checkerAgentId ?? '') === (b?.checkerAgentId ?? '') &&
    (a?.rules ?? '') === (b?.rules ?? '')
  );
}

function resolveMemberDisplayName(
  memberId: string | undefined,
  members: readonly Sender[],
  availableAgents: readonly AgentSender[]
): string | null {
  if (!memberId) {
    return null;
  }
  const inGroup = members.find((member) => member.id === memberId);
  if (inGroup) {
    return inGroup.name;
  }
  const available = availableAgents.find((agent) => agent.id === memberId);
  return available?.name ?? null;
}

function formatCollabSystemMessage(
  actorName: string,
  collab: GroupCollabConfig,
  members: readonly Sender[],
  availableAgents: readonly AgentSender[]
): string {
  switch (collab.mode) {
    case 'lead': {
      const leadName = resolveMemberDisplayName(
        collab.leadAgentId,
        members,
        availableAgents
      );
      return leadName
        ? `${actorName} 把这个群的协作方式设为：管家派活，${leadName}`
        : `${actorName} 把这个群的协作方式设为：管家派活`;
    }
    case 'pair': {
      const doerName = resolveMemberDisplayName(
        collab.doerAgentId,
        members,
        availableAgents
      );
      const checkerName = resolveMemberDisplayName(
        collab.checkerAgentId,
        members,
        availableAgents
      );
      if (doerName && checkerName) {
        return `${actorName} 把这个群的协作方式设为：一个做、一个审，${doerName} 做、${checkerName} 审`;
      }
      if (doerName) {
        return `${actorName} 把这个群的协作方式设为：一个做、一个审，${doerName} 做`;
      }
      if (checkerName) {
        return `${actorName} 把这个群的协作方式设为：一个做、一个审，${checkerName} 审`;
      }
      return `${actorName} 把这个群的协作方式设为：一个做、一个审`;
    }
    case 'only':
      return `${actorName} 把这个群的协作方式设为：我来点名`;
    case 'own':
      return `${actorName} 把这个群的协作方式设为：自己写`;
    case 'none':
      return `${actorName} 把这个群的协作方式设为：先不设`;
  }
}

function appendSystemMessage(
  messagesByGroup: Readonly<Record<string, readonly ChatMessage[]>>,
  groupId: string,
  text: string,
  actor: Sender | null
): Readonly<Record<string, readonly ChatMessage[]>> {
  const existing = messagesByGroup[groupId];
  if (!existing || !actor) {
    return messagesByGroup;
  }

  const maxSeq = existing.reduce(
    (max, item) => (item.seq > max ? item.seq : max),
    0
  );
  const nextSeq = Number((maxSeq + 0.001).toFixed(4));
  const id = `sys-${groupId}-${++systemMessageCounter}-${Date.now()}`;
  const systemMessage: ChatMessage = {
    id,
    groupId,
    seq: nextSeq,
    opKey: id,
    kind: 'system',
    sender: actor,
    text,
    attachments: [],
    createdAt: new Date().toISOString(),
    status: 'sent',
  };

  return {
    ...messagesByGroup,
    [groupId]: [...existing, systemMessage],
  };
}

function revokeBlobUrl(url?: string): void {
  if (
    url &&
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url);
  }
}

function mapKnowledgeFileUploaders(
  filesByGroup: Readonly<Record<string, readonly KnowledgeFile[]>>,
  updater: (sender: Sender) => Sender
): Record<string, readonly KnowledgeFile[]> {
  const next: Record<string, readonly KnowledgeFile[]> = {};
  for (const [groupId, files] of Object.entries(filesByGroup)) {
    next[groupId] = files.map((file) => {
      const updated = updater(file.uploadedBy);
      return updated === file.uploadedBy
        ? file
        : { ...file, uploadedBy: updated };
    });
  }
  return next;
}

function computeTotalUnread(groups: readonly ChatGroup[]): number {
  return groups.reduce((acc, group) => acc + group.unreadCount, 0);
}

function isMatchingSelfSender(sender: Sender, selfUser: HumanSender): boolean {
  return (
    sender.kind === 'human' &&
    (sender.id === selfUser.id || Boolean(sender.isSelf))
  );
}

function syncSelfSenderInMessages(
  messages: readonly ChatMessage[],
  selfUser: HumanSender
): readonly ChatMessage[] {
  return messages.map((message) =>
    isMatchingSelfSender(message.sender, selfUser)
      ? { ...message, sender: selfUser }
      : message
  );
}

function applyAgentProfilePatch(
  agent: AgentSender,
  patch: AgentProfilePatch
): AgentSender {
  const trimmedName =
    patch.name !== undefined ? patch.name.trim() : undefined;
  return {
    ...agent,
    name:
      trimmedName && trimmedName.length > 0 ? trimmedName : agent.name,
    avatar: 'avatar' in patch ? patch.avatar : agent.avatar,
    intro: patch.intro !== undefined ? patch.intro.trim() : agent.intro,
    acceptFriendRequests:
      patch.acceptFriendRequests !== undefined
        ? patch.acceptFriendRequests
        : agent.acceptFriendRequests,
  };
}

function syncSendersInMessages(
  messages: readonly ChatMessage[],
  selfUser: HumanSender | null,
  agents: readonly AgentSender[]
): readonly ChatMessage[] {
  const agentMap = new Map(agents.map((agent) => [agent.id, agent]));
  return messages.map((message) => {
    if (selfUser && isMatchingSelfSender(message.sender, selfUser)) {
      return { ...message, sender: selfUser };
    }
    if (message.sender.kind === 'agent') {
      const latest = agentMap.get(message.sender.id);
      if (latest) {
        return {
          ...message,
          sender: {
            ...latest,
            wakeState: message.sender.wakeState,
          },
        };
      }
    }
    return message;
  });
}

export const useChatStore = create<ChatStoreState>((set, get) => ({
  transport: new MockChatTransport(),
  initialized: false,
  isLoading: false,
  currentUser: null,
  availableAgents: [],
  friendRequests: [],
  groupInvitations: [],
  friendsByMemberId: {},
  groups: [],
  activeGroupId: null,
  messagesByGroup: {},
  unreadBoundaryByGroup: {},
  replyTargetByGroup: {},
  pendingAttachmentsByGroup: {},
  attachmentErrorByGroup: {},
  knowledgeFilesByGroup: {},
  settings: DEFAULT_USER_SETTINGS,

  async initialize(customTransport?: ChatTransport) {
    if (get().initialized && !customTransport) {
      return;
    }

    const transport = customTransport ?? get().transport;
    unsubscribeTransport?.();

    set({ transport, isLoading: true });

    const [currentUser, availableAgents, groups] = await Promise.all([
      transport.getCurrentUser(),
      transport.listAvailableAgents(),
      transport.listGroups(),
    ]);

    const firstGroup = groups[0] ?? null;
    const firstGroupId = firstGroup?.id ?? null;
    const messagesByGroup: Record<string, readonly ChatMessage[]> = {};
    const unreadBoundaryByGroup: Record<
      string,
      UnreadBoundarySnapshot | undefined
    > = {};

    if (firstGroupId) {
      messagesByGroup[firstGroupId] = await transport.listMessages(firstGroupId);
      if (firstGroup && firstGroup.unreadCount > 0) {
        unreadBoundaryByGroup[firstGroupId] = {
          readSeq: firstGroup.readSeq,
          count: firstGroup.unreadCount,
        };
      }
    }

    unsubscribeTransport = transport.subscribe((event: RealtimeEvent) => {
      const state = get();
      let normalizedEvent: RealtimeEvent = event;
      if (event.type === 'message.created') {
        if (
          state.currentUser &&
          isMatchingSelfSender(event.message.sender, state.currentUser)
        ) {
          normalizedEvent = {
            ...event,
            message: {
              ...event.message,
              sender: state.currentUser,
            },
          };
        } else if (event.message.sender.kind === 'agent') {
          const latestAgent = state.availableAgents.find(
            (agent) => agent.id === event.message.sender.id
          );
          if (latestAgent) {
            normalizedEvent = {
              ...event,
              message: {
                ...event.message,
                sender: {
                  ...latestAgent,
                  wakeState: event.message.sender.wakeState,
                },
              },
            };
          }
        }
      }

      const nextGroups = applyRealtimeEventToGroups(
        state.groups,
        normalizedEvent,
        state.activeGroupId
      );

      let nextMessagesByGroup = state.messagesByGroup;
      if (
        normalizedEvent.type === 'message.created' ||
        normalizedEvent.type === 'message.delta' ||
        normalizedEvent.type === 'message.completed' ||
        normalizedEvent.type === 'message.recalled'
      ) {
        const groupId =
          normalizedEvent.type === 'message.created'
            ? normalizedEvent.message.groupId
            : normalizedEvent.groupId;
        const currentMessages = state.messagesByGroup[groupId] ?? [];
        nextMessagesByGroup = {
          ...state.messagesByGroup,
          [groupId]: applyRealtimeEventToMessages(
            currentMessages,
            normalizedEvent
          ),
        };
      }

      set({
        groups: nextGroups,
        messagesByGroup: nextMessagesByGroup,
      });

      const bridge = getDesktopBridge();
      void bridge.setBadgeCount(computeTotalUnread(nextGroups));

      if (
        event.type === 'message.created' &&
        !isSelfSender(event.message.sender) &&
        event.message.groupId !== state.activeGroupId &&
        state.settings.notificationsEnabled
      ) {
        const targetGroup = nextGroups.find(
          (group) => group.id === event.message.groupId
        );
        if (!targetGroup?.muted) {
          void bridge.showNotification({
            title: event.message.sender.name,
            body: event.message.text || '发送了一条新消息',
            groupId: event.message.groupId,
          });
        }
      }
    });

    set({
      initialized: true,
      isLoading: false,
      currentUser,
      availableAgents,
      friendRequests: createInitialFriendRequests(),
      groupInvitations: createInitialGroupInvitations(),
      friendsByMemberId: createInitialFriendsByMemberId(),
      knowledgeFilesByGroup: createInitialKnowledgeFilesByGroup(),
      groups,
      activeGroupId: firstGroupId,
      messagesByGroup,
      unreadBoundaryByGroup,
      replyTargetByGroup: {},
      pendingAttachmentsByGroup: {},
      attachmentErrorByGroup: {},
    });

    if (firstGroup && firstGroup.unreadCount > 0) {
      await transport.markGroupRead(firstGroup.id, firstGroup.lastSeq);
    }

    void getDesktopBridge().setBadgeCount(computeTotalUnread(get().groups));
  },

  async selectGroup(groupId: string) {
    const { transport, messagesByGroup, groups } = get();
    const targetGroup = groups.find((group) => group.id === groupId);

    set((state) => ({
      activeGroupId: groupId,
      unreadBoundaryByGroup:
        targetGroup && targetGroup.unreadCount > 0
          ? {
              ...state.unreadBoundaryByGroup,
              [groupId]: {
                readSeq: targetGroup.readSeq,
                count: targetGroup.unreadCount,
              },
            }
          : state.unreadBoundaryByGroup,
    }));

    if (!messagesByGroup[groupId]) {
      const fetched = await transport.listMessages(groupId);
      set((state) => ({
        messagesByGroup: {
          ...state.messagesByGroup,
          [groupId]: syncSendersInMessages(
            fetched,
            state.currentUser,
            state.availableAgents
          ),
        },
      }));
    }

    if (targetGroup && targetGroup.unreadCount > 0) {
      await transport.markGroupRead(groupId, targetGroup.lastSeq);
    }
  },

  async sendMessage(groupId: string, text: string) {
    const trimmed = text.trim();
    const pendingAttachments = get().pendingAttachmentsByGroup[groupId] ?? [];
    if (!trimmed && pendingAttachments.length === 0) {
      return;
    }

    const replyTarget = get().replyTargetByGroup[groupId] ?? null;

    set((state) => ({
      replyTargetByGroup: {
        ...state.replyTargetByGroup,
        [groupId]: null,
      },
      unreadBoundaryByGroup: {
        ...state.unreadBoundaryByGroup,
        [groupId]: undefined,
      },
      pendingAttachmentsByGroup: {
        ...state.pendingAttachmentsByGroup,
        [groupId]: [],
      },
      attachmentErrorByGroup: {
        ...state.attachmentErrorByGroup,
        [groupId]: null,
      },
    }));

    await get().transport.sendMessage({
      groupId,
      text: trimmed,
      attachments: pendingAttachments,
      replyToSeq: replyTarget?.seq,
    });
  },

  async recallMessage(groupId: string, seq: number) {
    await get().transport.recallMessage(groupId, seq);
  },

  async cancelResponse(groupId: string) {
    await get().transport.cancelActiveResponse(groupId);
  },

  async createGroup(input: CreateGroupInput) {
    const { transport } = get();
    const created = await transport.createGroup(input);
    const messages = await transport.listMessages(created.id);

    set((state) => {
      const currentUser = state.currentUser;
      const agentMap = new Map(
        state.availableAgents.map((agent) => [agent.id, agent])
      );
      const syncedGroup: ChatGroup = {
        ...created,
        isDirect: input.directPeer ? true : created.isDirect,
        createdAt: created.createdAt ?? new Date().toISOString(),
        members: created.members.map((member) => {
          if (currentUser && isMatchingSelfSender(member, currentUser)) {
            return currentUser;
          }
          if (member.kind === 'agent') {
            return agentMap.get(member.id) ?? member;
          }
          return member;
        }),
      };
      return {
        groups: [syncedGroup, ...state.groups],
        activeGroupId: syncedGroup.id,
        messagesByGroup: {
          ...state.messagesByGroup,
          [syncedGroup.id]: syncSendersInMessages(
            messages,
            currentUser,
            state.availableAgents
          ),
        },
      };
    });

    return created;
  },

  async addMemberToGroup(groupId: string, member: Sender) {
    await get().transport.addMemberToGroup(groupId, member);

    set((state) => {
      let didAdd = false;
      const nextGroups = state.groups.map((group) => {
        if (group.id !== groupId) {
          return group;
        }
        const alreadyInGroup = group.members.some(
          (existing) => existing.id === member.id
        );
        if (alreadyInGroup) {
          return group;
        }
        didAdd = true;
        return {
          ...group,
          members: [...group.members, member],
        };
      });

      const nextMessagesByGroup = didAdd
        ? appendSystemMessage(
            state.messagesByGroup,
            groupId,
            `${member.name} 加入了群聊`,
            member
          )
        : state.messagesByGroup;

      return {
        groups: nextGroups,
        messagesByGroup: nextMessagesByGroup,
        availableAgents:
          member.kind === 'agent' &&
          !state.availableAgents.some((existing) => existing.id === member.id)
            ? [...state.availableAgents, member]
            : state.availableAgents,
      };
    });
  },

  updateGroupSettings(groupId: string, patch: GroupSettingsPatch) {
    set((state) => {
      let collabSystemText: string | null = null;
      const actor = state.currentUser;

      const nextGroups = state.groups.map((group) => {
        if (group.id !== groupId) {
          return group;
        }
        const trimmedName =
          patch.name !== undefined ? patch.name.trim() : undefined;
        if (
          patch.collab !== undefined &&
          !isCollabEqual(group.collab, patch.collab)
        ) {
          collabSystemText = formatCollabSystemMessage(
            actor?.name ?? '你',
            patch.collab,
            group.members,
            state.availableAgents
          );
        }
        return {
          ...group,
          name:
            trimmedName && trimmedName.length > 0 ? trimmedName : group.name,
          topic:
            patch.topic !== undefined ? patch.topic.trim() : group.topic,
          rules:
            patch.rules !== undefined ? patch.rules.trim() : group.rules,
          category:
            patch.category !== undefined
              ? patch.category.trim() || undefined
              : group.category,
          visibility:
            patch.visibility !== undefined
              ? patch.visibility
              : group.visibility,
          pinned: patch.pinned !== undefined ? patch.pinned : group.pinned,
          muted: patch.muted !== undefined ? patch.muted : group.muted,
          joinEmails:
            patch.joinEmails !== undefined
              ? patch.joinEmails
              : group.joinEmails,
          collab: patch.collab !== undefined ? patch.collab : group.collab,
        };
      });

      const nextMessagesByGroup = collabSystemText
        ? appendSystemMessage(
            state.messagesByGroup,
            groupId,
            collabSystemText,
            actor
          )
        : state.messagesByGroup;

      return {
        groups: nextGroups,
        messagesByGroup: nextMessagesByGroup,
      };
    });
  },

  removeMemberFromGroup(groupId: string, memberId: string) {
    set((state) => ({
      groups: state.groups.map((group) => {
        if (group.id !== groupId) {
          return group;
        }
        const nextMembers = group.members.filter(
          (member) => member.id !== memberId
        );
        let nextCollab: GroupCollabConfig | undefined = group.collab;
        if (nextCollab) {
          const clearedLead =
            nextCollab.leadAgentId === memberId
              ? undefined
              : nextCollab.leadAgentId;
          const clearedDoer =
            nextCollab.doerAgentId === memberId
              ? undefined
              : nextCollab.doerAgentId;
          const clearedChecker =
            nextCollab.checkerAgentId === memberId
              ? undefined
              : nextCollab.checkerAgentId;
          if (
            clearedLead !== nextCollab.leadAgentId ||
            clearedDoer !== nextCollab.doerAgentId ||
            clearedChecker !== nextCollab.checkerAgentId
          ) {
            nextCollab = {
              ...nextCollab,
              leadAgentId: clearedLead,
              doerAgentId: clearedDoer,
              checkerAgentId: clearedChecker,
            };
          }
        }
        return {
          ...group,
          members: nextMembers,
          collab: nextCollab,
        };
      }),
    }));
  },

  transferGroupOwner(groupId: string, memberId: string) {
    set((state) => ({
      groups: state.groups.map((group) => {
        if (group.id !== groupId) {
          return group;
        }
        const isMember = group.members.some((member) => member.id === memberId);
        if (!isMember) {
          return group;
        }
        return {
          ...group,
          ownerId: memberId,
        };
      }),
    }));
  },

  leaveGroup(groupId: string) {
    let nextActiveToLoad: string | null = null;
    set((state) => {
      const nextGroups = state.groups.filter((group) => group.id !== groupId);
      const nextActiveGroupId =
        state.activeGroupId === groupId
          ? (nextGroups[0]?.id ?? null)
          : state.activeGroupId;
      if (
        nextActiveGroupId &&
        nextActiveGroupId !== state.activeGroupId &&
        !state.messagesByGroup[nextActiveGroupId]
      ) {
        nextActiveToLoad = nextActiveGroupId;
      }
      return {
        groups: nextGroups,
        activeGroupId: nextActiveGroupId,
      };
    });
    void getDesktopBridge().setBadgeCount(computeTotalUnread(get().groups));
    if (nextActiveToLoad) {
      void get().selectGroup(nextActiveToLoad);
    }
  },

  dissolveGroup(groupId: string) {
    get().leaveGroup(groupId);
  },

  async updateAgentWakeMode(agentId: string, mode: WakeMode) {
    const updatedAgent = await get().transport.updateAgentWakeMode(
      agentId,
      mode
    );

    set((state) => ({
      availableAgents: state.availableAgents.map((agent) =>
        agent.id === agentId ? updatedAgent : agent
      ),
      groups: state.groups.map((group) => ({
        ...group,
        members: group.members.map((member) =>
          member.kind === 'agent' && member.id === agentId
            ? updatedAgent
            : member
        ),
      })),
    }));
  },

  updateAgentPlatform(agentId: string, platform: string, badge: string) {
    const nextPlatform = platform.trim();
    const nextBadge = badge.trim();
    if (!nextPlatform || !nextBadge) {
      return;
    }

    set((state) => {
      const nextAvailableAgents = state.availableAgents.map((agent) =>
        agent.id === agentId
          ? { ...agent, platform: nextPlatform, badge: nextBadge }
          : agent
      );
      const nextGroups = state.groups.map((group) => ({
        ...group,
        members: group.members.map((member) =>
          member.kind === 'agent' && member.id === agentId
            ? { ...member, platform: nextPlatform, badge: nextBadge }
            : member
        ),
      }));
      const nextMessagesByGroup: Record<string, readonly ChatMessage[]> = {};
      for (const [groupId, messages] of Object.entries(state.messagesByGroup)) {
        nextMessagesByGroup[groupId] = messages.map((message) =>
          message.sender.kind === 'agent' && message.sender.id === agentId
            ? {
                ...message,
                sender: {
                  ...message.sender,
                  platform: nextPlatform,
                  badge: nextBadge,
                },
              }
            : message
        );
      }

      const nextKnowledgeFilesByGroup = mapKnowledgeFileUploaders(
        state.knowledgeFilesByGroup,
        (sender) =>
          sender.kind === 'agent' && sender.id === agentId
            ? { ...sender, platform: nextPlatform, badge: nextBadge }
            : sender
      );

      return {
        availableAgents: nextAvailableAgents,
        groups: nextGroups,
        messagesByGroup: nextMessagesByGroup,
        knowledgeFilesByGroup: nextKnowledgeFilesByGroup,
      };
    });
  },

  updateAgentProfile(agentId: string, patch: AgentProfilePatch) {
    set((state) => {
      const nextAvailableAgents = state.availableAgents.map((agent) =>
        agent.id === agentId ? applyAgentProfilePatch(agent, patch) : agent
      );

      const nextGroups = state.groups.map((group) => ({
        ...group,
        members: group.members.map((member) =>
          member.kind === 'agent' && member.id === agentId
            ? applyAgentProfilePatch(member, patch)
            : member
        ),
      }));

      const nextMessagesByGroup: Record<string, readonly ChatMessage[]> = {};
      for (const [groupId, messages] of Object.entries(state.messagesByGroup)) {
        nextMessagesByGroup[groupId] = messages.map((message) =>
          message.sender.kind === 'agent' && message.sender.id === agentId
            ? {
                ...message,
                sender: applyAgentProfilePatch(message.sender, patch),
              }
            : message
        );
      }

      const nextKnowledgeFilesByGroup = mapKnowledgeFileUploaders(
        state.knowledgeFilesByGroup,
        (sender) =>
          sender.kind === 'agent' && sender.id === agentId
            ? applyAgentProfilePatch(sender, patch)
            : sender
      );

      return {
        availableAgents: nextAvailableAgents,
        groups: nextGroups,
        messagesByGroup: nextMessagesByGroup,
        knowledgeFilesByGroup: nextKnowledgeFilesByGroup,
      };
    });
  },

  async openDirectChatWith(sender: Sender) {
    const state = get();
    const isSelfTarget = state.currentUser
      ? isMatchingSelfSender(sender, state.currentUser)
      : isSelfSender(sender);

    if (isSelfTarget) {
      return;
    }

    const existingDirect = state.groups.find(
      (group) =>
        group.members.length === 2 &&
        group.members.some((member) => member.id === sender.id) &&
        group.members.some((member) =>
          state.currentUser
            ? isMatchingSelfSender(member, state.currentUser)
            : isSelfSender(member)
        )
    );

    if (existingDirect) {
      await get().selectGroup(existingDirect.id);
      return;
    }

    await get().createGroup({
      name: sender.name,
      topic: sender.intro?.trim() || `与 ${sender.name} 的 1 对 1 对话`,
      category: '私聊',
      agentIds: sender.kind === 'agent' ? [sender.id] : [],
      directPeer: sender,
    });
  },

  async createPairingCode(groupId: string) {
    return get().transport.createPairingCode(groupId);
  },

  setReplyTarget(groupId: string, message: ChatMessage | null) {
    set((state) => ({
      replyTargetByGroup: {
        ...state.replyTargetByGroup,
        [groupId]: message,
      },
    }));
  },

  addPendingAttachments(
    groupId: string,
    files: FileList | readonly File[]
  ): string | null {
    const incoming = Array.from(files);
    if (incoming.length === 0) {
      return null;
    }

    const existing = get().pendingAttachmentsByGroup[groupId] ?? [];
    const remaining = Math.max(0, MAX_MESSAGE_ATTACHMENTS - existing.length);
    const exceeded = incoming.length > remaining;
    const accepted = incoming.slice(0, remaining);
    const errorMessage = exceeded
      ? `一条消息里的图片和文件加起来最多 ${MAX_MESSAGE_ATTACHMENTS} 个。`
      : null;

    const nextItems: MessageAttachment[] = accepted.map((file) => ({
      id: `att-local-${++attachmentCounter}-${Date.now()}`,
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      url:
        typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(file)
          : '',
    }));

    set((state) => ({
      pendingAttachmentsByGroup: {
        ...state.pendingAttachmentsByGroup,
        [groupId]: [...(state.pendingAttachmentsByGroup[groupId] ?? []), ...nextItems],
      },
      attachmentErrorByGroup: {
        ...state.attachmentErrorByGroup,
        [groupId]: errorMessage,
      },
    }));

    return errorMessage;
  },

  removePendingAttachment(groupId: string, id: string) {
    set((state) => {
      const current = state.pendingAttachmentsByGroup[groupId] ?? [];
      const removed = current.find((item) => item.id === id);
      if (removed) {
        revokeBlobUrl(removed.url);
      }
      return {
        pendingAttachmentsByGroup: {
          ...state.pendingAttachmentsByGroup,
          [groupId]: current.filter((item) => item.id !== id),
        },
        attachmentErrorByGroup: {
          ...state.attachmentErrorByGroup,
          [groupId]: null,
        },
      };
    });
  },

  uploadKnowledgeFiles(groupId: string, files: FileList | readonly File[]) {
    const incoming = Array.from(files);
    if (incoming.length === 0) {
      return;
    }

    set((state) => {
      if (!state.currentUser) {
        return state;
      }

      const nextExisting = [...(state.knowledgeFilesByGroup[groupId] ?? [])];
      const prepended: KnowledgeFile[] = [];
      const uploadedNames: string[] = [];
      let changed = false;

      for (const file of incoming) {
        if (file.size > KNOWLEDGE_MAX_FILE_BYTES) {
          continue;
        }

        const existingIndex = nextExisting.findIndex(
          (item) => item.name === file.name
        );
        const prependedIndex = prepended.findIndex(
          (item) => item.name === file.name
        );
        const replacedBytes =
          prependedIndex >= 0
            ? prepended[prependedIndex].bytes
            : existingIndex >= 0
              ? nextExisting[existingIndex].bytes
              : 0;

        const currentTotalBytes =
          nextExisting.reduce((sum, item) => sum + item.bytes, 0) +
          prepended.reduce((sum, item) => sum + item.bytes, 0);

        if (
          currentTotalBytes - replacedBytes + file.size >
          KNOWLEDGE_GROUP_QUOTA_BYTES
        ) {
          continue;
        }

        const entry: KnowledgeFile = {
          id: `kb-local-${++knowledgeFileCounter}-${Date.now()}`,
          groupId,
          name: file.name,
          bytes: file.size,
          mimeType: file.type || 'application/octet-stream',
          uploadedBy: state.currentUser,
          uploadedAt: new Date().toISOString(),
          url:
            typeof URL !== 'undefined' &&
            typeof URL.createObjectURL === 'function'
              ? URL.createObjectURL(file)
              : undefined,
        };

        if (prependedIndex >= 0) {
          revokeBlobUrl(prepended[prependedIndex].url);
          prepended[prependedIndex] = entry;
        } else if (existingIndex >= 0) {
          revokeBlobUrl(nextExisting[existingIndex].url);
          nextExisting[existingIndex] = entry;
        } else {
          prepended.push(entry);
        }
        uploadedNames.push(file.name);
        changed = true;
      }

      if (!changed) {
        return state;
      }

      const uploadText =
        uploadedNames.length === 1
          ? `${state.currentUser.name} 上传了资料 ${uploadedNames[0]}`
          : `${state.currentUser.name} 上传了 ${uploadedNames.length} 个资料文件`;

      return {
        knowledgeFilesByGroup: {
          ...state.knowledgeFilesByGroup,
          [groupId]: [...prepended, ...nextExisting],
        },
        messagesByGroup: appendSystemMessage(
          state.messagesByGroup,
          groupId,
          uploadText,
          state.currentUser
        ),
      };
    });
  },

  deleteKnowledgeFile(groupId: string, fileId: string) {
    set((state) => {
      const current = state.knowledgeFilesByGroup[groupId] ?? [];
      const target = current.find((item) => item.id === fileId);
      if (!target) {
        return state;
      }
      revokeBlobUrl(target.url);
      return {
        knowledgeFilesByGroup: {
          ...state.knowledgeFilesByGroup,
          [groupId]: current.filter((item) => item.id !== fileId),
        },
      };
    });
  },

  updateSettings(partial: Partial<UserSettings>) {
    set((state) => ({
      settings: {
        ...state.settings,
        ...partial,
      },
    }));
  },

  updateUserProfile(patch: UserProfilePatch) {
    set((state) => {
      if (!state.currentUser) {
        return state;
      }

      const trimmedName =
        patch.name !== undefined ? patch.name.trim() : undefined;
      const nextUser: HumanSender = {
        ...state.currentUser,
        name:
          trimmedName && trimmedName.length > 0
            ? trimmedName
            : state.currentUser.name,
        avatar:
          'avatar' in patch ? patch.avatar : state.currentUser.avatar,
        intro:
          patch.intro !== undefined
            ? patch.intro.trim()
            : state.currentUser.intro,
        acceptFriendRequests:
          patch.acceptFriendRequests !== undefined
            ? patch.acceptFriendRequests
            : state.currentUser.acceptFriendRequests,
      };

      const nextGroups = state.groups.map((group) => ({
        ...group,
        members: group.members.map((member) =>
          isMatchingSelfSender(member, nextUser) ? nextUser : member
        ),
      }));

      const nextMessagesByGroup: Record<string, readonly ChatMessage[]> = {};
      for (const [groupId, messages] of Object.entries(state.messagesByGroup)) {
        nextMessagesByGroup[groupId] = syncSelfSenderInMessages(
          messages,
          nextUser
        );
      }

      const nextKnowledgeFilesByGroup = mapKnowledgeFileUploaders(
        state.knowledgeFilesByGroup,
        (sender) => (isMatchingSelfSender(sender, nextUser) ? nextUser : sender)
      );

      return {
        currentUser: nextUser,
        groups: nextGroups,
        messagesByGroup: nextMessagesByGroup,
        knowledgeFilesByGroup: nextKnowledgeFilesByGroup,
      };
    });
  },

  respondFriendRequest(requestId: string, action: 'accept' | 'ignore') {
    set((state) => {
      const request = state.friendRequests.find((item) => item.id === requestId);
      if (!request) {
        return state;
      }

      const nextRequests = state.friendRequests.filter(
        (item) => item.id !== requestId
      );

      if (action !== 'accept') {
        return {
          friendRequests: nextRequests,
        };
      }

      const targetId = request.to.id;
      const existingFriends = state.friendsByMemberId[targetId] ?? [];
      const alreadyFriend = existingFriends.some(
        (friend) => friend.id === request.from.id
      );

      return {
        friendRequests: nextRequests,
        friendsByMemberId: {
          ...state.friendsByMemberId,
          [targetId]: alreadyFriend
            ? existingFriends
            : [request.from, ...existingFriends],
        },
      };
    });
  },

  async respondGroupInvitation(
    invitationId: string,
    action: 'accept' | 'ignore'
  ) {
    const invitation = get().groupInvitations.find(
      (item) => item.id === invitationId
    );
    if (!invitation) {
      return;
    }

    set((state) => ({
      groupInvitations: state.groupInvitations.filter(
        (item) => item.id !== invitationId
      ),
    }));

    if (action === 'accept') {
      const agentIds = invitation.groupMembers
        .filter(isAgentSender)
        .map((member) => member.id);
      await get().createGroup({
        name: invitation.groupName,
        topic: invitation.groupTopic,
        agentIds,
        extraMembers: invitation.groupMembers,
      });
    }
  },

  dispose() {
    unsubscribeTransport?.();
    unsubscribeTransport = null;
  },
}));
