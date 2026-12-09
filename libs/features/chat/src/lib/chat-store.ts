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
  isSelfSender,
  type ChatMessage,
  type RealtimeEvent,
} from '@chatbot/shared-domain';
import { createAgentSlice } from './slices/agent-slice';
import { createGroupSlice } from './slices/group-slice';
import { createKnowledgeSlice } from './slices/knowledge-slice';
import { applyRealtimeEvent, createMessageSlice } from './slices/message-slice';
import { createSessionSlice } from './slices/session-slice';
import { createSocialSlice } from './slices/social-slice';
import { computeTotalUnread } from './slices/store-helpers';
import type {
  ChatStoreState,
  UnreadBoundarySnapshot,
} from './slices/store-types';

export type {
  AgentSlice,
  ChatStoreCore,
  ChatStoreSlice,
  ChatStoreState,
  GroupSlice,
  KnowledgeSlice,
  MessageSlice,
  SessionSlice,
  SocialSlice,
  UnreadBoundarySnapshot,
} from './slices/store-types';

let unsubscribeTransport: (() => void) | null = null;

export const useChatStore = create<ChatStoreState>()((set, get, store) => ({
  ...createSessionSlice(set, get, store),
  ...createAgentSlice(set, get, store),
  ...createGroupSlice(set, get, store),
  ...createMessageSlice(set, get, store),
  ...createKnowledgeSlice(set, get, store),
  ...createSocialSlice(set, get, store),

  transport: new MockChatTransport(),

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
      const { groups: nextGroups, messagesByGroup: nextMessagesByGroup } =
        applyRealtimeEvent(state, event);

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

  dispose() {
    unsubscribeTransport?.();
    unsubscribeTransport = null;
  },
}));
