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
  setActiveGroupAutoReadEnabled,
  useGroupStore,
  useScheduleStore,
} from '@chatbot/group-data-access';
import { resetIssueStore, useIssueStore } from '@chatbot/issue-data-access';
import {
  resetKnowledgeStore,
  useKnowledgeStore,
} from '@chatbot/knowledge-data-access';
import {
  resetSettingsStore,
  useSettingsStore,
} from '@chatbot/settings-data-access';
import {
  HttpChatTransport,
  MockChatTransport,
  createInitialFriendsByMemberId,
  getChatTransport,
  setChatTransport,
  type ChatTransport,
} from '@chatbot/shared-data-access-api';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  isSelfSender,
  type AuthSessionPayload,
  type ChatMessage,
  type KnowledgeFile,
  type RealtimeEvent,
  type Sender,
} from '@chatbot/shared-util-domain';
import {
  attachWindowFocusListener,
  handleRealtimeNotificationEvent,
  isNotificationWindowBackgrounded,
  resetNotificationState,
} from './notification-dispatcher';

const HEALTH_PROBE_TIMEOUT_MS = 1200;

let unsubscribeTransport: (() => void) | null = null;
let bootstrapInFlight: Promise<void> | null = null;
const lastAutoReadSeqByGroup = new Map<string, number>();

function resetDomainStoresToUnauthenticated(): void {
  disposeWorkspace();
  resetSettingsStore();
  resetAgentStore();
  resetContactsStore();
  resetKnowledgeStore();
  resetGroupStore();
  useScheduleStore.getState().resetScheduleStore();
  resetMessageStore();
  resetIssueStore();
  useSettingsStore.getState().setAuthStatus('unauthenticated');
}

function handleUnauthorized(): void {
  if (useSettingsStore.getState().authStatus === 'unauthenticated') {
    return;
  }
  resetDomainStoresToUnauthenticated();
}

function subscribeTransportEvents(transport: ChatTransport): void {
  unsubscribeTransport?.();
  lastAutoReadSeqByGroup.clear();
  setActiveGroupAutoReadEnabled(false);
  attachWindowFocusListener();
  unsubscribeTransport = transport.subscribe((event: RealtimeEvent) => {
    useMessageStore.getState().applyRealtimeEvent(event);
    useIssueStore.getState().applyRealtimeEvent(event);

    if (event.type === 'group.updated') {
      useGroupStore.getState().upsertGroup(event.group);
    } else if (event.type === 'issue.created' && event.group) {
      useGroupStore.getState().upsertGroup(event.group);
    } else if (event.type === 'agent.updated') {
      useAgentStore.getState().upsertAgent(event.agent);
    } else if (
      event.type === 'schedule.updated' ||
      event.type === 'schedule.deleted'
    ) {
      useScheduleStore.getState().applyScheduleEvent(event);
    } else if (event.type === 'contacts.updated') {
      void useContactsStore
        .getState()
        .refreshContacts(useSettingsStore.getState().currentUser?.id);
    }

    const settingsState = useSettingsStore.getState();
    const currentUserId = settingsState.currentUser?.id;
    const preAutoReadGroupState = useGroupStore.getState();
    if (
      event.type === 'message.created' &&
      event.message.kind !== 'system' &&
      event.message.seq > 0 &&
      !isSelfSender(event.message.sender) &&
      (!currentUserId || event.message.sender.id !== currentUserId) &&
      event.message.groupId === preAutoReadGroupState.activeGroupId &&
      !isNotificationWindowBackgrounded()
    ) {
      const { groupId, seq } = event.message;
      const activeGroup = preAutoReadGroupState.groups.find(
        (group) => group.id === groupId
      );
      const alreadyAutoReadSeq = Math.max(
        lastAutoReadSeqByGroup.get(groupId) ?? 0,
        activeGroup?.readSeq ?? 0
      );
      if (seq > alreadyAutoReadSeq) {
        lastAutoReadSeqByGroup.set(groupId, seq);
        useMessageStore.getState().applyRealtimeEvent({
          type: 'group.read',
          groupId,
          readSeq: seq,
          ...(currentUserId ? { readerId: currentUserId } : {}),
        });
        void transport.markGroupRead(groupId, seq).catch(() => undefined);
      }
    }

    const groupState = useGroupStore.getState();
    const ownAgentIds = useAgentStore
      .getState()
      .availableAgents.filter(
        (agent) =>
          !currentUserId || !agent.ownerId || agent.ownerId === currentUserId
      )
      .map((agent) => agent.id);
    const bridge = getDesktopBridge();
    void bridge.setBadgeCount(
      computeTotalUnread(
        groupState.groups,
        groupState.manualUnreadGroupIds,
        groupState.hiddenGroupIds
      )
    );

    handleRealtimeNotificationEvent(event, {
      notificationsEnabled: settingsState.settings.notificationsEnabled,
      soundEnabled: settingsState.settings.soundEnabled,
      activeGroupId: groupState.activeGroupId,
      ...(currentUserId ? { currentUserId } : {}),
      ownAgentIds,
      findGroup: (groupId) =>
        groupState.groups.find((group) => group.id === groupId),
      findMessage: (groupId, messageId) =>
        useMessageStore
          .getState()
          .messagesByGroup[groupId]?.find((msg) => msg.id === messageId),
      showNotification: (payload) => bridge.showNotification(payload),
    });
  });
}

async function hydrateWorkspaceFromTransport(
  transport: ChatTransport
): Promise<void> {
  useSettingsStore.getState().setLoading(true);

  const workspaces = await transport.listWorkspaces();
  const currentWsId = transport.getWorkspaceId();
  const resolvedWorkspaceId = workspaces.some((ws) => ws.id === currentWsId)
    ? currentWsId
    : (workspaces[0]?.id ?? currentWsId);

  if (resolvedWorkspaceId && resolvedWorkspaceId !== currentWsId) {
    transport.setWorkspaceId(resolvedWorkspaceId);
  }

  const [
    currentUser,
    userSettings,
    workspaceMembers,
    availableAgents,
    groups,
    contacts,
  ] = await Promise.all([
    transport.getCurrentUser(),
    transport.getUserSettings(),
    transport.listWorkspaceMembers(resolvedWorkspaceId),
    transport.listAvailableAgents('all'),
    transport.listGroups('all'),
    transport.listContacts(),
  ]);

  const firstGroup = groups[0] ?? null;
  const firstGroupId = firstGroup?.id ?? null;
  const messagesByGroup: Record<string, readonly ChatMessage[]> = {};
  const unreadBoundaryByGroup: Record<
    string,
    UnreadBoundarySnapshot | undefined
  > = {};
  const knowledgeByGroup: Record<string, readonly KnowledgeFile[]> = {};

  if (firstGroupId) {
    const [initialMessages, initialKnowledge] = await Promise.all([
      transport.listMessages(firstGroupId),
      transport.listKnowledgeFiles(firstGroupId),
    ]);
    messagesByGroup[firstGroupId] = initialMessages;
    knowledgeByGroup[firstGroupId] = initialKnowledge;

    if (firstGroup && firstGroup.unreadCount > 0) {
      unreadBoundaryByGroup[firstGroupId] = {
        readSeq: firstGroup.readSeq,
        count: firstGroup.unreadCount,
      };
    }
  }

  const friendsByMemberId: Record<string, readonly Sender[]> =
    contacts.friendsByMemberId
      ? {
          ...contacts.friendsByMemberId,
          ...(currentUser.id in contacts.friendsByMemberId
            ? {}
            : { [currentUser.id]: contacts.friends }),
        }
      : transport instanceof MockChatTransport
        ? {
            ...createInitialFriendsByMemberId(),
            [currentUser.id]: contacts.friends,
          }
        : {
            [currentUser.id]: contacts.friends,
          };

  useSettingsStore.getState().hydrateSettings({
    currentUser,
    settings: userSettings,
    initialized: true,
    isLoading: false,
  });
  useSettingsStore
    .getState()
    .hydrateWorkspaces(workspaces, resolvedWorkspaceId, workspaceMembers);
  useAgentStore.getState().hydrateAgents(availableAgents);
  useContactsStore.getState().hydrateContacts({
    friendRequests: contacts.friendRequests,
    outgoingFriendRequests: contacts.outgoingFriendRequests ?? [],
    groupInvitations: contacts.groupInvitations,
    friendsByMemberId,
  });
  useKnowledgeStore.getState().hydrateKnowledge(knowledgeByGroup);
  useGroupStore.getState().hydrateGroups(groups, firstGroupId);
  useMessageStore.getState().hydrateMessages({
    messagesByGroup,
    unreadBoundaryByGroup,
    selfUser: currentUser,
    agents: availableAgents,
  });
  await useIssueStore.getState().hydrate(resolvedWorkspaceId);

  subscribeTransportEvents(transport);

  if (firstGroup && firstGroup.unreadCount > 0) {
    await transport.markGroupRead(firstGroup.id, firstGroup.lastSeq);
  }

  const finalGroupState = useGroupStore.getState();
  void getDesktopBridge().setBadgeCount(
    computeTotalUnread(
      finalGroupState.groups,
      finalGroupState.manualUnreadGroupIds,
      finalGroupState.hiddenGroupIds
    )
  );
}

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
  const session = await transport.getAuthSession();
  useSettingsStore.getState().hydrateAuthAccount(session?.account ?? null);
  useSettingsStore.getState().setAuthStatus('authenticated');
  await hydrateWorkspaceFromTransport(transport);
}

export async function completeAuthentication(
  payload: AuthSessionPayload
): Promise<void> {
  useSettingsStore.getState().hydrateAuthAccount(payload.account);
  try {
    await hydrateWorkspaceFromTransport(getChatTransport());
    useSettingsStore.getState().setAuthStatus('authenticated');
  } catch (error) {
    useSettingsStore.getState().setLoading(false);
    useSettingsStore.getState().hydrateAuthAccount(null);
    useSettingsStore.getState().setAuthStatus('unauthenticated');
    throw error;
  }
}

export async function logoutCurrentUser(): Promise<void> {
  try {
    await getChatTransport().logout();
  } catch {
    // Gracefully proceed with local cleanup even if the network call fails.
  }
  resetDomainStoresToUnauthenticated();
}

export async function switchWorkspace(workspaceId: string): Promise<void> {
  const trimmed = workspaceId.trim();
  if (!trimmed) {
    return;
  }

  const transport = getChatTransport();
  transport.setWorkspaceId(trimmed);

  const [workspaces, workspaceMembers] = await Promise.all([
    transport.listWorkspaces(),
    transport.listWorkspaceMembers(trimmed),
  ]);

  useSettingsStore
    .getState()
    .hydrateWorkspaces(workspaces, trimmed, workspaceMembers);

  await useIssueStore.getState().hydrate(trimmed);
}

export async function refreshGlobalInbox(): Promise<void> {
  const transport = getChatTransport();
  const [availableAgents, groups] = await Promise.all([
    transport.listAvailableAgents('all'),
    transport.listGroups('all'),
  ]);
  useAgentStore.getState().hydrateAgents(availableAgents);
  const currentActiveGroupId = useGroupStore.getState().activeGroupId;
  const nextActiveGroupId =
    currentActiveGroupId && groups.some((g) => g.id === currentActiveGroupId)
      ? currentActiveGroupId
      : (groups[0]?.id ?? null);
  useGroupStore.getState().hydrateGroups(groups, nextActiveGroupId);
}

async function isBackendHealthy(): Promise<boolean> {
  if (typeof fetch !== 'function') {
    return false;
  }
  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller && typeof window !== 'undefined'
      ? window.setTimeout(() => controller.abort(), HEALTH_PROBE_TIMEOUT_MS)
      : null;

  try {
    const res = await fetch('/api/health', {
      method: 'GET',
      signal: controller?.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    if (timer !== null && typeof window !== 'undefined') {
      window.clearTimeout(timer);
    }
  }
}

export async function bootstrapAppTransport(): Promise<void> {
  const settingsState = useSettingsStore.getState();
  if (
    settingsState.initialized ||
    settingsState.authStatus === 'unauthenticated'
  ) {
    return;
  }
  if (bootstrapInFlight) {
    return bootstrapInFlight;
  }

  const run = async (): Promise<void> => {
    const mode = import.meta.env.MODE;
    const apiMode = import.meta.env.VITE_API_MODE;

    if (mode === 'test' || apiMode === 'mock') {
      await bootstrapWorkspace();
      return;
    }

    const healthy = await isBackendHealthy();
    if (healthy) {
      const transport = new HttpChatTransport({
        baseUrl: '',
        onUnauthorized: handleUnauthorized,
      });
      setChatTransport(transport);
      try {
        const session = await transport.getAuthSession();
        if (session) {
          useSettingsStore.getState().hydrateAuthAccount(session.account);
          await hydrateWorkspaceFromTransport(transport);
          useSettingsStore.getState().setAuthStatus('authenticated');
        } else {
          useSettingsStore.getState().hydrateAuthAccount(null);
          useSettingsStore.getState().setAuthStatus('unauthenticated');
        }
      } catch {
        useSettingsStore.getState().setLoading(false);
        useSettingsStore.getState().hydrateAuthAccount(null);
        useSettingsStore.getState().setAuthStatus('unauthenticated');
      }
      return;
    }

    await bootstrapWorkspace(new MockChatTransport());
  };

  bootstrapInFlight = run().finally(() => {
    bootstrapInFlight = null;
  });
  return bootstrapInFlight;
}

export function disposeWorkspace(): void {
  unsubscribeTransport?.();
  unsubscribeTransport = null;
  lastAutoReadSeqByGroup.clear();
  setActiveGroupAutoReadEnabled(true);
  resetNotificationState();
}

export function resetWorkspaceStores(): void {
  bootstrapInFlight = null;
  disposeWorkspace();
  resetSettingsStore();
  resetAgentStore();
  resetContactsStore();
  resetKnowledgeStore();
  resetGroupStore();
  useScheduleStore.getState().resetScheduleStore();
  resetMessageStore();
  resetIssueStore();
  setChatTransport(new MockChatTransport());
}
