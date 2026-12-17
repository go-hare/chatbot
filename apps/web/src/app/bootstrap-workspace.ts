import { resetAgentStore, useAgentStore } from '@chatbot/agent-data-access';
import {
  DEFAULT_MESSAGE_PAGE_LIMIT,
  resetMessageStore,
  useMessageStore,
  type MessagePageMeta,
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
  domainEventBus,
  getChatTransport,
  setChatTransport,
  type ChatTransport,
} from '@chatbot/shared-data-access-api';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  applyRealtimeEventToGroups,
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
  isChatTimelineVisible,
  isNotificationWindowBackgrounded,
  resetNotificationState,
} from './notification-dispatcher';

const HEALTH_PROBE_TIMEOUT_MS = 1200;
const RECONNECT_SYNC_MIN_INTERVAL_MS = 1000;

let unsubscribeTransport: (() => void) | null = null;
let bootstrapInFlight: Promise<void> | null = null;
let reconnectSyncInFlight: Promise<void> | null = null;
let lastReconnectSyncAt = 0;
let transportSubscriptionGeneration = 0;
const lastAutoReadSeqByGroup = new Map<string, number>();

function isEventSelfSender(
  sender: Sender,
  currentUserId: string | undefined
): boolean {
  return currentUserId
    ? sender.kind === 'human' && sender.id === currentUserId
    : isSelfSender(sender);
}

function normalizeSenderForCurrentUser(
  sender: Sender,
  currentUserId: string | undefined
): Sender {
  if (!currentUserId || sender.kind !== 'human') {
    return sender;
  }
  const shouldBeSelf = sender.id === currentUserId;
  if (Boolean(sender.isSelf) === shouldBeSelf) {
    return sender;
  }
  return { ...sender, isSelf: shouldBeSelf };
}

function normalizeIncomingRealtimeEvent(
  event: RealtimeEvent,
  currentUserId: string | undefined
): RealtimeEvent {
  if (!currentUserId) {
    return event;
  }
  if (event.type === 'message.created') {
    const nextSender = normalizeSenderForCurrentUser(
      event.message.sender,
      currentUserId
    );
    if (nextSender === event.message.sender) {
      return event;
    }
    return {
      ...event,
      message: {
        ...event.message,
        sender: nextSender,
      },
    };
  }
  if (event.type === 'message.completed' && event.message) {
    const nextSender = normalizeSenderForCurrentUser(
      event.message.sender,
      currentUserId
    );
    if (nextSender === event.message.sender) {
      return event;
    }
    return {
      ...event,
      message: {
        ...event.message,
        sender: nextSender,
      },
    };
  }
  if (event.type === 'contacts.updated' && event.request) {
    const nextFrom = normalizeSenderForCurrentUser(
      event.request.from,
      currentUserId
    );
    const nextTo = normalizeSenderForCurrentUser(
      event.request.to,
      currentUserId
    );
    if (nextFrom === event.request.from && nextTo === event.request.to) {
      return event;
    }
    return {
      ...event,
      request: {
        ...event.request,
        from: nextFrom,
        to: nextTo,
      },
    };
  }
  return event;
}

export function syncActiveGroupReadIfVisible(): void {
  if (isNotificationWindowBackgrounded() || !isChatTimelineVisible()) {
    return;
  }
  const groupState = useGroupStore.getState();
  const activeGroupId = groupState.activeGroupId;
  if (!activeGroupId) {
    return;
  }
  const activeGroup = groupState.groups.find(
    (group) => group.id === activeGroupId
  );
  if (
    !activeGroup ||
    activeGroup.lastSeq <= 0 ||
    (activeGroup.unreadCount <= 0 && activeGroup.readSeq >= activeGroup.lastSeq)
  ) {
    return;
  }
  const targetSeq = activeGroup.lastSeq;
  const alreadyAutoReadSeq = Math.max(
    lastAutoReadSeqByGroup.get(activeGroupId) ?? 0,
    activeGroup.readSeq
  );
  if (targetSeq <= alreadyAutoReadSeq && activeGroup.unreadCount <= 0) {
    return;
  }
  lastAutoReadSeqByGroup.set(activeGroupId, targetSeq);
  const currentUserId = useSettingsStore.getState().currentUser?.id;
  useMessageStore.getState().applyRealtimeEvent({
    type: 'group.read',
    groupId: activeGroupId,
    readSeq: targetSeq,
    ...(currentUserId ? { readerId: currentUserId } : {}),
  });
  void getChatTransport()
    .markGroupRead(activeGroupId, targetSeq)
    .catch(() => undefined);
}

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

async function syncActiveGroupMessages(
  transport: ChatTransport,
  groupId: string,
  generation: number
): Promise<void> {
  const fetched =
    typeof transport.listMessagesPage === 'function'
      ? (
          await transport.listMessagesPage(groupId, {
            limit: DEFAULT_MESSAGE_PAGE_LIMIT,
          })
        ).messages
      : await transport.listMessages(groupId);
  if (generation !== transportSubscriptionGeneration) {
    return;
  }
  const currentUserId = useSettingsStore.getState().currentUser?.id;
  const agentsById = new Map(
    useAgentStore
      .getState()
      .availableAgents.map((agent) => [agent.id, agent] as const)
  );
  const normalizedFetched = fetched.map((message) => {
    let nextSender = normalizeSenderForCurrentUser(
      message.sender,
      currentUserId
    );
    if (nextSender.kind === 'agent') {
      const latestAgent = agentsById.get(nextSender.id);
      if (latestAgent) {
        nextSender = {
          ...latestAgent,
          wakeState: nextSender.wakeState,
        };
      }
    }
    return nextSender === message.sender
      ? message
      : { ...message, sender: nextSender };
  });

  useMessageStore.setState((state) => {
    const existing = state.messagesByGroup[groupId] ?? [];
    const merged = normalizedFetched.map((incoming) => {
      const match = existing.find(
        (item) =>
          item.id === incoming.id ||
          (incoming.opKey && item.opKey === incoming.opKey) ||
          (incoming.seq > 0 && item.seq === incoming.seq)
      );
      if (!match?.readByIds || match.readByIds.length === 0) {
        return incoming;
      }
      const mergedReadByIds = [...match.readByIds];
      for (const id of incoming.readByIds ?? []) {
        if (!mergedReadByIds.includes(id)) {
          mergedReadByIds.push(id);
        }
      }
      return {
        ...incoming,
        readByIds: mergedReadByIds,
      };
    });

    for (const item of existing) {
      const alreadyPresent = merged.some(
        (m) =>
          m.id === item.id ||
          (item.opKey && m.opKey === item.opKey) ||
          (item.seq > 0 && m.seq === item.seq)
      );
      if (!alreadyPresent) {
        merged.push(item);
      }
    }
    merged.sort((a, b) => a.seq - b.seq);
    return {
      messagesByGroup: {
        ...state.messagesByGroup,
        [groupId]: merged,
      },
    };
  });
  useMessageStore.getState().clearStaleThinkingAgents(groupId);
}

function scheduleReconnectCatchUpSync(transport: ChatTransport): void {
  const activeGroupId = useGroupStore.getState().activeGroupId;
  useMessageStore.getState().invalidateHistoryForReconnect(activeGroupId);
  useMessageStore.getState().clearStaleThinkingAgents();

  const now = Date.now();
  if (
    reconnectSyncInFlight !== null ||
    now - lastReconnectSyncAt < RECONNECT_SYNC_MIN_INTERVAL_MS
  ) {
    return;
  }
  lastReconnectSyncAt = now;
  const generation = transportSubscriptionGeneration;
  const run = async (): Promise<void> => {
    const currentActiveGroupId = useGroupStore.getState().activeGroupId;
    const activeWorkspaceId = useSettingsStore.getState().activeWorkspaceId;
    const tasks: Array<Promise<unknown>> = [
      refreshGlobalInbox().catch(() => undefined),
    ];
    if (activeWorkspaceId) {
      tasks.push(
        transport
          .listWorkspaceMembers(activeWorkspaceId)
          .then((members) => {
            if (
              generation !== transportSubscriptionGeneration ||
              useSettingsStore.getState().activeWorkspaceId !==
                activeWorkspaceId
            ) {
              return;
            }
            useSettingsStore.setState({ workspaceMembers: members });
          })
          .catch(() => undefined)
      );
    }
    if (currentActiveGroupId) {
      tasks.push(
        syncActiveGroupMessages(
          transport,
          currentActiveGroupId,
          generation
        ).catch(() => undefined)
      );
    }
    await Promise.all(tasks);
    if (generation !== transportSubscriptionGeneration) {
      return;
    }
    useMessageStore.getState().clearStaleThinkingAgents();
    syncActiveGroupReadIfVisible();
  };
  reconnectSyncInFlight = run().finally(() => {
    reconnectSyncInFlight = null;
  });
}

export function removeDeletedIssueGroup(
  groupId?: string,
  issueId?: string
): string | null {
  const groupState = useGroupStore.getState();
  const targetGroup =
    (groupId
      ? groupState.groups.find((group) => group.id === groupId)
      : undefined) ??
    (issueId
      ? groupState.groups.find((group) => group.issueId === issueId)
      : undefined);
  const resolvedGroupId = targetGroup?.id ?? null;
  if (!resolvedGroupId) {
    return null;
  }

  const prevActive = groupState.activeGroupId;
  const nextGroups = groupState.groups.filter(
    (group) => group.id !== resolvedGroupId
  );
  const nextHiddenGroupIds = groupState.hiddenGroupIds.filter(
    (id) => id !== resolvedGroupId
  );
  const nextManualUnreadGroupIds = groupState.manualUnreadGroupIds.filter(
    (id) => id !== resolvedGroupId
  );
  const hiddenSet = new Set(nextHiddenGroupIds);
  const nextActiveGroupId =
    prevActive === resolvedGroupId
      ? (nextGroups.find((group) => !hiddenSet.has(group.id))?.id ??
        nextGroups[0]?.id ??
        null)
      : prevActive;

  useGroupStore.setState({
    groups: nextGroups,
    activeGroupId: nextActiveGroupId,
    hiddenGroupIds: nextHiddenGroupIds,
    manualUnreadGroupIds: nextManualUnreadGroupIds,
  });

  lastAutoReadSeqByGroup.delete(resolvedGroupId);
  domainEventBus.emit({ type: 'group.removed', groupId: resolvedGroupId });

  const updatedState = useGroupStore.getState();
  void getDesktopBridge().setBadgeCount(
    computeTotalUnread(
      updatedState.groups,
      updatedState.manualUnreadGroupIds,
      updatedState.hiddenGroupIds
    )
  );

  if (nextActiveGroupId && nextActiveGroupId !== prevActive) {
    void useGroupStore.getState().selectGroup(nextActiveGroupId);
  }
  return resolvedGroupId;
}

function subscribeTransportEvents(transport: ChatTransport): void {
  unsubscribeTransport?.();
  transportSubscriptionGeneration += 1;
  reconnectSyncInFlight = null;
  lastReconnectSyncAt = 0;
  lastAutoReadSeqByGroup.clear();
  setActiveGroupAutoReadEnabled(false);
  attachWindowFocusListener(syncActiveGroupReadIfVisible);
  unsubscribeTransport = transport.subscribe((rawEvent: RealtimeEvent) => {
    const settingsState = useSettingsStore.getState();
    const currentUserId = settingsState.currentUser?.id;
    const event = normalizeIncomingRealtimeEvent(rawEvent, currentUserId);

    useMessageStore.getState().applyRealtimeEvent(event);
    useIssueStore.getState().applyRealtimeEvent(event);

    if (event.type === 'group.updated') {
      useGroupStore.getState().upsertGroup(event.group);
    } else if (event.type === 'group.dissolved') {
      removeDeletedIssueGroup(event.groupId);
    } else if (event.type === 'message.recalled') {
      const hasLoadedRecalledMsg = (
        useMessageStore.getState().messagesByGroup[event.groupId] ?? []
      ).some((msg) => msg.seq === event.seq);
      if (!hasLoadedRecalledMsg) {
        useGroupStore.setState((state) => {
          const nextGroups = applyRealtimeEventToGroups(
            state.groups,
            event,
            state.activeGroupId
          );
          return nextGroups === state.groups ? state : { groups: nextGroups };
        });
      }
    } else if (event.type === 'issue.created' && event.group) {
      useGroupStore.getState().upsertGroup(event.group);
    } else if (event.type === 'issue.deleted') {
      removeDeletedIssueGroup(event.groupId, event.issueId);
    } else if (event.type === 'agent.updated') {
      useAgentStore.getState().upsertAgent(event.agent);
    } else if (
      event.type === 'schedule.updated' ||
      event.type === 'schedule.deleted'
    ) {
      useScheduleStore.getState().applyScheduleEvent(event);
    } else if (event.type === 'contacts.updated') {
      const shouldRefresh =
        !event.affectedUserIds ||
        !currentUserId ||
        event.affectedUserIds.includes(currentUserId);
      if (shouldRefresh) {
        void useContactsStore
          .getState()
          .refreshContacts(currentUserId)
          .catch(() => undefined);
      }
    } else if (event.type === 'workspace.member.joined') {
      useSettingsStore.setState((state) => {
        if (state.activeWorkspaceId !== event.workspaceId) {
          return state;
        }
        const exists = state.workspaceMembers.some(
          (m) => m.userId === event.member.userId
        );
        return {
          workspaceMembers: exists
            ? state.workspaceMembers.map((m) =>
                m.userId === event.member.userId ? event.member : m
              )
            : [...state.workspaceMembers, event.member],
        };
      });
    } else if (event.type === 'workspace.member.removed') {
      useSettingsStore.setState((state) => {
        const isSelf = state.currentUser?.id === event.removedUserId;
        const nextWorkspaces = isSelf
          ? state.workspaces.filter((ws) => ws.id !== event.workspaceId)
          : state.workspaces;
        const nextMembers =
          state.activeWorkspaceId === event.workspaceId
            ? state.workspaceMembers.filter(
                (m) => m.userId !== event.removedUserId
              )
            : state.workspaceMembers.filter(
                (m) =>
                  !(
                    m.workspaceId === event.workspaceId &&
                    m.userId === event.removedUserId
                  )
              );
        return {
          workspaces: nextWorkspaces,
          workspaceMembers: nextMembers,
        };
      });
      if (event.unmountedAgentIds && event.unmountedAgentIds.length > 0) {
        const unmountedSet = new Set(event.unmountedAgentIds);
        useAgentStore.setState((state) => ({
          availableAgents: state.availableAgents.map((agent) => {
            if (
              !unmountedSet.has(agent.id) ||
              !agent.mountedWorkspaceIds?.includes(event.workspaceId)
            ) {
              return agent;
            }
            return {
              ...agent,
              mountedWorkspaceIds: agent.mountedWorkspaceIds.filter(
                (wsId) => wsId !== event.workspaceId
              ),
            };
          }),
        }));
      }
    } else if (event.type === 'stream.reconnected') {
      scheduleReconnectCatchUpSync(transport);
    }

    const preAutoReadGroupState = useGroupStore.getState();
    const autoReadCandidate: ChatMessage | undefined =
      event.type === 'message.created'
        ? event.message.status === 'streaming'
          ? undefined
          : event.message
        : event.type === 'message.completed'
          ? (useMessageStore
              .getState()
              .messagesByGroup[event.groupId]?.find(
                (msg) => msg.id === event.messageId
              ) ?? event.message)
          : undefined;
    if (
      autoReadCandidate &&
      autoReadCandidate.kind !== 'system' &&
      autoReadCandidate.seq > 0 &&
      !isEventSelfSender(autoReadCandidate.sender, currentUserId) &&
      autoReadCandidate.groupId === preAutoReadGroupState.activeGroupId &&
      !isNotificationWindowBackgrounded() &&
      isChatTimelineVisible()
    ) {
      const { groupId, seq } = autoReadCandidate;
      const activeGroup = preAutoReadGroupState.groups.find(
        (group) => group.id === groupId
      );
      const alreadyAutoReadSeq = Math.max(
        lastAutoReadSeqByGroup.get(groupId) ?? 0,
        activeGroup?.readSeq ?? 0
      );
      const targetSeq = Math.max(seq, activeGroup?.lastSeq ?? 0);
      if (
        targetSeq > alreadyAutoReadSeq ||
        (activeGroup?.unreadCount ?? 0) > 0
      ) {
        const nextReadSeq = Math.max(alreadyAutoReadSeq, targetSeq);
        lastAutoReadSeqByGroup.set(groupId, nextReadSeq);
        useMessageStore.getState().applyRealtimeEvent({
          type: 'group.read',
          groupId,
          readSeq: nextReadSeq,
          ...(currentUserId ? { readerId: currentUserId } : {}),
        });
        if (targetSeq > alreadyAutoReadSeq) {
          void transport.markGroupRead(groupId, targetSeq).catch(() => undefined);
        }
      }
    }

    const groupState = useGroupStore.getState();
    const ownAgentIds = currentUserId
      ? useAgentStore
          .getState()
          .availableAgents.filter(
            (agent) => !agent.ownerId || agent.ownerId === currentUserId
          )
          .map((agent) => agent.id)
      : [];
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
      isChatTimelineVisible,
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
  const pageMetaByGroup: Record<string, MessagePageMeta | undefined> = {};
  const unreadBoundaryByGroup: Record<
    string,
    UnreadBoundarySnapshot | undefined
  > = {};
  const knowledgeByGroup: Record<string, readonly KnowledgeFile[]> = {};

  if (firstGroupId) {
    const [initialMessagesResult, initialKnowledge] = await Promise.all([
      typeof transport.listMessagesPage === 'function'
        ? transport.listMessagesPage(firstGroupId, {
            limit: DEFAULT_MESSAGE_PAGE_LIMIT,
          })
        : transport.listMessages(firstGroupId).then((messages) => ({
            messages,
            limit: DEFAULT_MESSAGE_PAGE_LIMIT,
            hasMore: false,
            nextBeforeSeq: null,
          })),
      transport.listKnowledgeFiles(firstGroupId),
    ]);
    messagesByGroup[firstGroupId] = initialMessagesResult.messages;
    pageMetaByGroup[firstGroupId] = {
      hasMore: initialMessagesResult.hasMore,
      nextBeforeSeq: initialMessagesResult.nextBeforeSeq,
    };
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
    currentUserId: currentUser.id,
  });
  useKnowledgeStore.getState().hydrateKnowledge(knowledgeByGroup);
  useGroupStore.getState().hydrateGroups(groups, firstGroupId);
  useMessageStore.getState().hydrateMessages({
    messagesByGroup,
    activeGroupId: firstGroupId,
    pageMetaByGroup,
    unreadBoundaryByGroup,
    selfUser: currentUser,
    agents: availableAgents,
  });
  await useIssueStore.getState().hydrate(resolvedWorkspaceId);

  subscribeTransportEvents(transport);

  if (firstGroup && firstGroup.unreadCount > 0) {
    try {
      await transport.markGroupRead(firstGroup.id, firstGroup.lastSeq);
      useGroupStore.setState((state) => ({
        groups: state.groups.map((group) => {
          if (group.id !== firstGroup.id) {
            return group;
          }
          const nextReadSeq = Math.max(group.readSeq, firstGroup.lastSeq);
          return {
            ...group,
            readSeq: nextReadSeq,
            unreadCount: Math.max(0, group.lastSeq - nextReadSeq),
          };
        }),
      }));
    } catch {
      // Continue hydration even if initial markGroupRead fails transiently.
    }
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
  disposeWorkspace();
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

    useSettingsStore.getState().setBootstrapError(null);
    useSettingsStore.getState().setLoading(true);

    if (mode === 'test' || apiMode === 'mock') {
      await bootstrapWorkspace();
      return;
    }

    const healthy = await isBackendHealthy();
    if (!healthy) {
      useSettingsStore.getState().setLoading(false);
      useSettingsStore
        .getState()
        .setBootstrapError(
          '无法连接到后端服务，请确认服务已启动或检查网络连接后重试。'
        );
      return;
    }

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
        useSettingsStore.getState().setLoading(false);
        useSettingsStore.getState().hydrateAuthAccount(null);
        useSettingsStore.getState().setAuthStatus('unauthenticated');
      }
    } catch {
      useSettingsStore.getState().setLoading(false);
      useSettingsStore.getState().hydrateAuthAccount(null);
      useSettingsStore.getState().setAuthStatus('unauthenticated');
    }
  };

  bootstrapInFlight = run().finally(() => {
    bootstrapInFlight = null;
  });
  return bootstrapInFlight;
}

export function disposeWorkspace(): void {
  unsubscribeTransport?.();
  unsubscribeTransport = null;
  transportSubscriptionGeneration += 1;
  reconnectSyncInFlight = null;
  lastReconnectSyncAt = 0;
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
