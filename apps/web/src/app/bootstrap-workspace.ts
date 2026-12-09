import { resetAgentStore, useAgentStore } from '@chatbot/agent-data-access';
import {
  resetMessageStore,
  useMessageStore,
  type UnreadBoundarySnapshot,
} from '@chatbot/chat-data-access';
import {
  resetContactsStore,
  useContactsStore,
} from '@chatbot/contacts-data-access';
import {
  computeTotalUnread,
  resetGroupStore,
  useGroupStore,
} from '@chatbot/group-data-access';
import {
  resetKnowledgeStore,
  useKnowledgeStore,
} from '@chatbot/knowledge-data-access';
import {
  resetSettingsStore,
  useSettingsStore,
} from '@chatbot/settings-data-access';
import {
  MockChatTransport,
  createInitialFriendRequests,
  createInitialFriendsByMemberId,
  createInitialGroupInvitations,
  createInitialKnowledgeFilesByGroup,
  getChatTransport,
  setChatTransport,
  type ChatTransport,
} from '@chatbot/shared-data-access-api';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  isSelfSender,
  type ChatMessage,
  type RealtimeEvent,
} from '@chatbot/shared-util-domain';

let unsubscribeTransport: (() => void) | null = null;

export async function bootstrapWorkspace(
  customTransport?: ChatTransport
): Promise<void> {
  if (useSettingsStore.getState().initialized && !customTransport) {
    return;
  }

  unsubscribeTransport?.();
  unsubscribeTransport = null;

  if (customTransport) {
    setChatTransport(customTransport);
  }
  const transport = getChatTransport();

  useSettingsStore.getState().setLoading(true);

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

  useSettingsStore.getState().hydrateSettings({
    currentUser,
    initialized: true,
    isLoading: false,
  });
  useAgentStore.getState().hydrateAgents(availableAgents);
  useContactsStore.getState().hydrateContacts({
    friendRequests: createInitialFriendRequests(),
    groupInvitations: createInitialGroupInvitations(),
    friendsByMemberId: createInitialFriendsByMemberId(),
  });
  useKnowledgeStore
    .getState()
    .hydrateKnowledge(createInitialKnowledgeFilesByGroup());
  useGroupStore.getState().hydrateGroups(groups, firstGroupId);
  useMessageStore.getState().hydrateMessages({
    messagesByGroup,
    unreadBoundaryByGroup,
    selfUser: currentUser,
    agents: availableAgents,
  });

  unsubscribeTransport = transport.subscribe((event: RealtimeEvent) => {
    useMessageStore.getState().applyRealtimeEvent(event);

    const groupState = useGroupStore.getState();
    const settingsState = useSettingsStore.getState();
    const bridge = getDesktopBridge();
    void bridge.setBadgeCount(computeTotalUnread(groupState.groups));

    if (
      event.type === 'message.created' &&
      !isSelfSender(event.message.sender) &&
      event.message.groupId !== groupState.activeGroupId &&
      settingsState.settings.notificationsEnabled
    ) {
      const targetGroup = groupState.groups.find(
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

  if (firstGroup && firstGroup.unreadCount > 0) {
    await transport.markGroupRead(firstGroup.id, firstGroup.lastSeq);
  }

  void getDesktopBridge().setBadgeCount(
    computeTotalUnread(useGroupStore.getState().groups)
  );
}

export function disposeWorkspace(): void {
  unsubscribeTransport?.();
  unsubscribeTransport = null;
}

export function resetWorkspaceStores(): void {
  disposeWorkspace();
  resetSettingsStore();
  resetAgentStore();
  resetContactsStore();
  resetKnowledgeStore();
  resetGroupStore();
  resetMessageStore();
  setChatTransport(new MockChatTransport());
}
