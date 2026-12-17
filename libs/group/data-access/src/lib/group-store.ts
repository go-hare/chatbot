import { create } from 'zustand';
import {
  domainEventBus,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  isSelfSender,
  transitionAgentWakeState,
  type AgentSender,
  type ChatGroup,
  type CreateGroupInput,
  type GroupCollabConfig,
  type GroupSettingsPatch,
  type HumanSender,
  type Sender,
} from '@chatbot/shared-util-domain';

export const HIDDEN_GROUPS_STORAGE_KEY = 'chatbot:hidden-groups:v1';
export const MANUAL_UNREAD_GROUPS_STORAGE_KEY = 'chatbot:manual-unread-groups:v1';

const inFlightDirectChats = new Map<string, Promise<void>>();
let activeGroupAutoReadEnabled = true;

export function setActiveGroupAutoReadEnabled(enabled: boolean): void {
  activeGroupAutoReadEnabled = enabled;
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readPersistedIdList(key: string): readonly string[] {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(key);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
    return result;
  } catch {
    return [];
  }
}

function writePersistedIdList(key: string, ids: readonly string[]): void {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(key, JSON.stringify(ids));
  } catch {
    // Ignore storage quota or restricted-environment errors
  }
}

function clearPersistedIdList(key: string): void {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage access errors in restricted environments
  }
}

function addUniqueId(list: readonly string[], id: string): readonly string[] {
  return list.includes(id) ? list : [...list, id];
}

function removeId(list: readonly string[], id: string): readonly string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : list;
}

export function computeTotalUnread(
  groups: readonly ChatGroup[],
  manualUnreadGroupIds: readonly string[] = [],
  hiddenGroupIds: readonly string[] = []
): number {
  const manualUnreadSet =
    manualUnreadGroupIds.length > 0 ? new Set(manualUnreadGroupIds) : null;
  const hiddenSet =
    hiddenGroupIds.length > 0 ? new Set(hiddenGroupIds) : null;
  return groups.reduce((acc, group) => {
    if (group.muted) {
      return acc;
    }
    if (group.unreadCount > 0) {
      return acc + group.unreadCount;
    }
    if (manualUnreadSet?.has(group.id) && !hiddenSet?.has(group.id)) {
      return acc + 1;
    }
    return acc;
  }, 0);
}

function deduplicateGroupsById(
  groups: readonly ChatGroup[]
): readonly ChatGroup[] {
  const seen = new Set<string>();
  const result: ChatGroup[] = [];
  for (const group of groups) {
    if (seen.has(group.id)) {
      continue;
    }
    seen.add(group.id);
    result.push(group);
  }
  return result;
}

function isMatchingSelfSender(sender: Sender, selfUser: HumanSender): boolean {
  return sender.kind === 'human' && sender.id === selfUser.id;
}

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

export function formatCollabSystemMessage(
  actorName: string,
  collab: GroupCollabConfig,
  members: readonly Sender[],
  availableAgents: readonly AgentSender[] = []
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

function clearRemovedMemberFromCollab(
  collab: GroupCollabConfig | undefined,
  memberId: string
): GroupCollabConfig | undefined {
  if (!collab) {
    return collab;
  }
  const clearedLead =
    collab.leadAgentId === memberId ? undefined : collab.leadAgentId;
  const clearedDoer =
    collab.doerAgentId === memberId ? undefined : collab.doerAgentId;
  const clearedChecker =
    collab.checkerAgentId === memberId ? undefined : collab.checkerAgentId;
  if (
    clearedLead === collab.leadAgentId &&
    clearedDoer === collab.doerAgentId &&
    clearedChecker === collab.checkerAgentId
  ) {
    return collab;
  }
  return {
    ...collab,
    leadAgentId: clearedLead,
    doerAgentId: clearedDoer,
    checkerAgentId: clearedChecker,
  };
}

export interface UpdateGroupSettingsOptions {
  readonly actor?: Sender | null;
  readonly availableAgents?: readonly AgentSender[];
}

export interface GroupStoreState {
  readonly groups: readonly ChatGroup[];
  readonly activeGroupId: string | null;
  readonly hiddenGroupIds: readonly string[];
  readonly manualUnreadGroupIds: readonly string[];
  readonly hydrateGroups: (
    groups: readonly ChatGroup[],
    activeGroupId: string | null
  ) => void;
  readonly upsertGroup: (group: ChatGroup) => void;
  readonly selectGroup: (groupId: string) => Promise<void>;
  readonly hideGroupFromList: (groupId: string) => void;
  readonly unhideGroupInList: (groupId: string) => void;
  readonly markGroupAsRead: (groupId: string) => Promise<void>;
  readonly markGroupAsUnread: (groupId: string) => void;
  readonly createGroup: (
    input: CreateGroupInput,
    currentUser?: HumanSender | null,
    availableAgents?: readonly AgentSender[]
  ) => Promise<ChatGroup>;
  readonly openDirectChatWith: (
    target: Sender,
    currentUser?: HumanSender | null,
    availableAgents?: readonly AgentSender[]
  ) => Promise<void>;
  readonly addMemberToGroup: (groupId: string, member: Sender) => Promise<void>;
  readonly updateGroupSettings: (
    groupId: string,
    patch: GroupSettingsPatch,
    options?: UpdateGroupSettingsOptions
  ) => Promise<void>;
  readonly removeMemberFromGroup: (
    groupId: string,
    memberId: string
  ) => Promise<void>;
  readonly transferGroupOwner: (groupId: string, memberId: string) => void;
  readonly leaveGroup: (
    groupId: string,
    selfUserId?: string
  ) => Promise<void>;
  readonly dissolveGroup: (groupId: string) => Promise<void>;
  readonly resetGroupStore: () => void;
}

function syncDockBadge(
  state: Pick<
    GroupStoreState,
    'groups' | 'manualUnreadGroupIds' | 'hiddenGroupIds'
  >
): void {
  void getDesktopBridge().setBadgeCount(
    computeTotalUnread(
      state.groups,
      state.manualUnreadGroupIds,
      state.hiddenGroupIds
    )
  );
}

export const useGroupStore = create<GroupStoreState>()((set, get) => {
  const removeGroupLocally = (groupId: string): void => {
    const prevActive = get().activeGroupId;
    let nextActiveGroupId: string | null = prevActive;

    set((state) => {
      const nextGroups = state.groups.filter((group) => group.id !== groupId);
      const nextHiddenGroupIds = removeId(state.hiddenGroupIds, groupId);
      const nextManualUnreadGroupIds = removeId(
        state.manualUnreadGroupIds,
        groupId
      );
      if (nextHiddenGroupIds !== state.hiddenGroupIds) {
        writePersistedIdList(HIDDEN_GROUPS_STORAGE_KEY, nextHiddenGroupIds);
      }
      if (nextManualUnreadGroupIds !== state.manualUnreadGroupIds) {
        writePersistedIdList(
          MANUAL_UNREAD_GROUPS_STORAGE_KEY,
          nextManualUnreadGroupIds
        );
      }
      const hiddenSet = new Set(nextHiddenGroupIds);
      nextActiveGroupId =
        state.activeGroupId === groupId
          ? (nextGroups.find((group) => !hiddenSet.has(group.id))?.id ??
            nextGroups[0]?.id ??
            null)
          : state.activeGroupId;
      return {
        groups: nextGroups,
        activeGroupId: nextActiveGroupId,
        hiddenGroupIds: nextHiddenGroupIds,
        manualUnreadGroupIds: nextManualUnreadGroupIds,
      };
    });

    syncDockBadge(get());
    domainEventBus.emit({ type: 'group.removed', groupId });

    if (nextActiveGroupId && nextActiveGroupId !== prevActive) {
      void get().selectGroup(nextActiveGroupId);
    }
  };

  return {
  groups: [],
  activeGroupId: null,
  hiddenGroupIds: readPersistedIdList(HIDDEN_GROUPS_STORAGE_KEY),
  manualUnreadGroupIds: readPersistedIdList(MANUAL_UNREAD_GROUPS_STORAGE_KEY),

  hydrateGroups(groups: readonly ChatGroup[], activeGroupId: string | null) {
    ensureGroupStoreSubscriptions();
    const dedupedGroups = deduplicateGroupsById(groups);
    set({ groups: dedupedGroups, activeGroupId });
    syncDockBadge(get());
  },

  upsertGroup(group: ChatGroup) {
    set((state) => {
      const exists = state.groups.some((item) => item.id === group.id);
      return {
        groups: exists
          ? state.groups.map((item) => (item.id === group.id ? group : item))
          : [group, ...state.groups],
      };
    });
    syncDockBadge(get());
  },

  async selectGroup(groupId: string) {
    const stateBefore = get();
    const targetGroup = stateBefore.groups.find((group) => group.id === groupId);
    const prevReadSeq = targetGroup?.readSeq ?? 0;
    const unreadCount = targetGroup?.unreadCount ?? 0;
    const lastSeq = targetGroup?.lastSeq ?? 0;
    const nextHiddenGroupIds = removeId(stateBefore.hiddenGroupIds, groupId);
    const nextManualUnreadGroupIds = removeId(
      stateBefore.manualUnreadGroupIds,
      groupId
    );
    const hiddenChanged = nextHiddenGroupIds !== stateBefore.hiddenGroupIds;
    const manualUnreadChanged =
      nextManualUnreadGroupIds !== stateBefore.manualUnreadGroupIds;

    if (hiddenChanged) {
      writePersistedIdList(HIDDEN_GROUPS_STORAGE_KEY, nextHiddenGroupIds);
    }
    if (manualUnreadChanged) {
      writePersistedIdList(
        MANUAL_UNREAD_GROUPS_STORAGE_KEY,
        nextManualUnreadGroupIds
      );
    }

    set({
      activeGroupId: groupId,
      ...(hiddenChanged ? { hiddenGroupIds: nextHiddenGroupIds } : {}),
      ...(manualUnreadChanged
        ? { manualUnreadGroupIds: nextManualUnreadGroupIds }
        : {}),
    });

    domainEventBus.emit({
      type: 'group.selected',
      groupId,
      prevReadSeq,
      unreadCount,
      lastSeq,
    });

    if (
      targetGroup &&
      lastSeq > 0 &&
      (unreadCount > 0 || prevReadSeq < lastSeq)
    ) {
      try {
        await getChatTransport().markGroupRead(groupId, lastSeq);
        set((state) => ({
          groups: state.groups.map((group) => {
            if (group.id !== groupId) {
              return group;
            }
            const nextReadSeq = Math.max(group.readSeq, lastSeq);
            return {
              ...group,
              readSeq: nextReadSeq,
              unreadCount: Math.max(0, group.lastSeq - nextReadSeq),
            };
          }),
        }));
      } catch {
        // Avoid unhandled rejection when read-sync fails transiently
      }
      syncDockBadge(get());
    } else if (hiddenChanged || manualUnreadChanged) {
      syncDockBadge(get());
    }
  },

  hideGroupFromList(groupId: string) {
    const stateBefore = get();
    const nextHiddenGroupIds = addUniqueId(stateBefore.hiddenGroupIds, groupId);
    const nextManualUnreadGroupIds = removeId(
      stateBefore.manualUnreadGroupIds,
      groupId
    );
    const hiddenSet = new Set(nextHiddenGroupIds);
    const prevActive = stateBefore.activeGroupId;
    const nextActiveGroupId =
      prevActive === groupId
        ? (stateBefore.groups.find((group) => !hiddenSet.has(group.id))?.id ??
          null)
        : prevActive;

    if (nextHiddenGroupIds !== stateBefore.hiddenGroupIds) {
      writePersistedIdList(HIDDEN_GROUPS_STORAGE_KEY, nextHiddenGroupIds);
    }
    if (nextManualUnreadGroupIds !== stateBefore.manualUnreadGroupIds) {
      writePersistedIdList(
        MANUAL_UNREAD_GROUPS_STORAGE_KEY,
        nextManualUnreadGroupIds
      );
    }

    set({
      hiddenGroupIds: nextHiddenGroupIds,
      manualUnreadGroupIds: nextManualUnreadGroupIds,
      activeGroupId: nextActiveGroupId,
    });

    syncDockBadge(get());

    if (nextActiveGroupId && nextActiveGroupId !== prevActive) {
      void get().selectGroup(nextActiveGroupId);
    }
  },

  unhideGroupInList(groupId: string) {
    const stateBefore = get();
    const nextHiddenGroupIds = removeId(stateBefore.hiddenGroupIds, groupId);
    if (nextHiddenGroupIds === stateBefore.hiddenGroupIds) {
      return;
    }
    writePersistedIdList(HIDDEN_GROUPS_STORAGE_KEY, nextHiddenGroupIds);
    set({ hiddenGroupIds: nextHiddenGroupIds });
    syncDockBadge(get());
  },

  async markGroupAsRead(groupId: string) {
    const stateBefore = get();
    const targetGroup = stateBefore.groups.find((group) => group.id === groupId);
    const nextManualUnreadGroupIds = removeId(
      stateBefore.manualUnreadGroupIds,
      groupId
    );
    const manualUnreadChanged =
      nextManualUnreadGroupIds !== stateBefore.manualUnreadGroupIds;

    if (manualUnreadChanged) {
      writePersistedIdList(
        MANUAL_UNREAD_GROUPS_STORAGE_KEY,
        nextManualUnreadGroupIds
      );
      set({ manualUnreadGroupIds: nextManualUnreadGroupIds });
    }

    if (targetGroup && targetGroup.unreadCount > 0) {
      const targetLastSeq = targetGroup.lastSeq;
      await getChatTransport().markGroupRead(groupId, targetLastSeq);
      set((state) => ({
        groups: state.groups.map((group) => {
          if (group.id !== groupId) {
            return group;
          }
          const nextReadSeq = Math.max(group.readSeq, targetLastSeq);
          return {
            ...group,
            readSeq: nextReadSeq,
            unreadCount: Math.max(0, group.lastSeq - nextReadSeq),
          };
        }),
      }));
    }

    syncDockBadge(get());
  },

  markGroupAsUnread(groupId: string) {
    const stateBefore = get();
    const nextManualUnreadGroupIds = addUniqueId(
      stateBefore.manualUnreadGroupIds,
      groupId
    );
    if (nextManualUnreadGroupIds === stateBefore.manualUnreadGroupIds) {
      return;
    }
    writePersistedIdList(
      MANUAL_UNREAD_GROUPS_STORAGE_KEY,
      nextManualUnreadGroupIds
    );
    set({ manualUnreadGroupIds: nextManualUnreadGroupIds });
    syncDockBadge(get());
  },

  async createGroup(
    input: CreateGroupInput,
    currentUser: HumanSender | null = null,
    availableAgents: readonly AgentSender[] = []
  ) {
    const transport = getChatTransport();
    const created = await transport.createGroup(input);
    const initialMessages = await transport.listMessages(created.id);

    const agentMap = new Map(availableAgents.map((agent) => [agent.id, agent]));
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

    set((state) => {
      const exists = state.groups.some((group) => group.id === syncedGroup.id);
      const nextHiddenGroupIds = removeId(state.hiddenGroupIds, syncedGroup.id);
      if (nextHiddenGroupIds !== state.hiddenGroupIds) {
        writePersistedIdList(HIDDEN_GROUPS_STORAGE_KEY, nextHiddenGroupIds);
      }
      return {
        groups: exists
          ? state.groups.map((group) =>
              group.id === syncedGroup.id ? syncedGroup : group
            )
          : [syncedGroup, ...state.groups],
        activeGroupId: syncedGroup.id,
        hiddenGroupIds: nextHiddenGroupIds,
      };
    });

    domainEventBus.emit({
      type: 'group.created',
      group: syncedGroup,
      initialMessages,
    });

    return syncedGroup;
  },

  openDirectChatWith(
    target: Sender,
    currentUser: HumanSender | null = null,
    availableAgents: readonly AgentSender[] = []
  ): Promise<void> {
    const isSelfTarget = currentUser
      ? isMatchingSelfSender(target, currentUser)
      : isSelfSender(target);

    if (isSelfTarget) {
      return Promise.resolve();
    }

    const inflightKey = target.id;
    const existingInflight = inFlightDirectChats.get(inflightKey);
    if (existingInflight) {
      return existingInflight;
    }

    const pending: Promise<void> = (async () => {
      const existingDirect = get().groups.find(
        (group) =>
          !group.issueId &&
          group.members.length === 2 &&
          group.members.some((member) => member.id === target.id) &&
          group.members.some((member) =>
            currentUser
              ? isMatchingSelfSender(member, currentUser)
              : isSelfSender(member)
          )
      );

      if (existingDirect) {
        if (get().hiddenGroupIds.includes(existingDirect.id)) {
          get().unhideGroupInList(existingDirect.id);
        }
        await get().selectGroup(existingDirect.id);
        return;
      }

      await get().createGroup(
        {
          name: target.name,
          topic: target.intro?.trim() || `与 ${target.name} 的 1 对 1 对话`,
          category: '私聊',
          agentIds: target.kind === 'agent' ? [target.id] : [],
          directPeer: target,
        },
        currentUser,
        availableAgents
      );
    })().finally(() => {
      if (inFlightDirectChats.get(inflightKey) === pending) {
        inFlightDirectChats.delete(inflightKey);
      }
    });

    inFlightDirectChats.set(inflightKey, pending);
    return pending;
  },

  async addMemberToGroup(groupId: string, member: Sender) {
    await getChatTransport().addMemberToGroup(groupId, member);

    let didAdd = false;
    set((state) => ({
      groups: state.groups.map((group) => {
        if (group.id !== groupId) {
          return group;
        }
        if (group.members.some((existing) => existing.id === member.id)) {
          return group;
        }
        didAdd = true;
        return {
          ...group,
          members: [...group.members, member],
        };
      }),
    }));

    if (didAdd) {
      domainEventBus.emit({
        type: 'system.notice',
        groupId,
        text: `${member.name} 加入了群聊`,
        actor: member,
      });
    }
  },

  async updateGroupSettings(
    groupId: string,
    patch: GroupSettingsPatch,
    options?: UpdateGroupSettingsOptions
  ) {
    const trimmedName =
      patch.name !== undefined ? patch.name.trim() : undefined;
    const normalizedPatch: GroupSettingsPatch = {
      ...(trimmedName && trimmedName.length > 0 ? { name: trimmedName } : {}),
      ...(patch.topic !== undefined ? { topic: patch.topic.trim() } : {}),
      ...(patch.rules !== undefined ? { rules: patch.rules.trim() } : {}),
      ...(patch.category !== undefined
        ? { category: patch.category.trim() || undefined }
        : {}),
      ...(patch.visibility !== undefined
        ? { visibility: patch.visibility }
        : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.muted !== undefined ? { muted: patch.muted } : {}),
      ...(patch.joinEmails !== undefined
        ? { joinEmails: patch.joinEmails }
        : {}),
      ...(patch.collab !== undefined ? { collab: patch.collab } : {}),
    };

    const previousGroup = get().groups.find((group) => group.id === groupId);
    let collabSystemText: string | null = null;
    let resolvedActor: Sender | null = options?.actor ?? null;

    set((state) => ({
      groups: state.groups.map((group) => {
        if (group.id !== groupId) {
          return group;
        }
        if (
          patch.collab !== undefined &&
          !isCollabEqual(group.collab, patch.collab)
        ) {
          resolvedActor =
            resolvedActor ??
            group.members.find((member) => isSelfSender(member)) ??
            null;
          collabSystemText = formatCollabSystemMessage(
            resolvedActor?.name ?? '你',
            patch.collab,
            group.members,
            options?.availableAgents ?? []
          );
        }
        return {
          ...group,
          name:
            trimmedName && trimmedName.length > 0 ? trimmedName : group.name,
          topic: patch.topic !== undefined ? patch.topic.trim() : group.topic,
          rules: patch.rules !== undefined ? patch.rules.trim() : group.rules,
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
      }),
    }));

    syncDockBadge(get());

    if (collabSystemText) {
      domainEventBus.emit({
        type: 'system.notice',
        groupId,
        text: collabSystemText,
        actor: resolvedActor,
      });
    }

    try {
      const updatedFromServer = await getChatTransport().updateGroup(
        groupId,
        normalizedPatch
      );
      set((state) => ({
        groups: state.groups.map((group) => {
          if (group.id !== groupId) {
            return group;
          }
          return {
            ...group,
            ...updatedFromServer,
            name: updatedFromServer.name || group.name,
            members:
              updatedFromServer.members.length > 0
                ? updatedFromServer.members
                : group.members,
            rules: updatedFromServer.rules ?? group.rules,
            category: updatedFromServer.category ?? group.category,
            visibility: updatedFromServer.visibility ?? group.visibility,
            pinned: updatedFromServer.pinned ?? group.pinned,
            muted: updatedFromServer.muted ?? group.muted,
            joinEmails: updatedFromServer.joinEmails ?? group.joinEmails,
            collab: updatedFromServer.collab ?? group.collab,
          };
        }),
      }));
      syncDockBadge(get());
    } catch (error) {
      console.error('[group-store] updateGroupSettings failed:', error);
      if (previousGroup) {
        set((state) => ({
          groups: state.groups.map((group) =>
            group.id === groupId ? previousGroup : group
          ),
        }));
        syncDockBadge(get());
      }
    }
  },

  async removeMemberFromGroup(groupId: string, memberId: string) {
    const previousGroup = get().groups.find((group) => group.id === groupId);
    set((state) => ({
      groups: state.groups.map((group) => {
        if (group.id !== groupId) {
          return group;
        }
        const nextMembers = group.members.filter(
          (member) => member.id !== memberId
        );
        const nextCollab = clearRemovedMemberFromCollab(group.collab, memberId);
        return { ...group, members: nextMembers, collab: nextCollab };
      }),
    }));

    try {
      const updatedFromServer = await getChatTransport().removeGroupMember(
        groupId,
        memberId
      );
      set((state) => ({
        groups: state.groups.map((group) => {
          if (group.id !== groupId) {
            return group;
          }
          return {
            ...group,
            ...updatedFromServer,
            members: updatedFromServer.members.filter(
              (member) => member.id !== memberId
            ),
            collab: clearRemovedMemberFromCollab(
              updatedFromServer.collab ?? group.collab,
              memberId
            ),
          };
        }),
      }));
    } catch (error) {
      console.error('[group-store] removeMemberFromGroup failed:', error);
      if (previousGroup) {
        set((state) => ({
          groups: state.groups.map((group) =>
            group.id === groupId ? previousGroup : group
          ),
        }));
      }
    }
  },

  transferGroupOwner(groupId: string, memberId: string) {
    set((state) => ({
      groups: state.groups.map((group) => {
        if (group.id !== groupId) {
          return group;
        }
        if (!group.members.some((member) => member.id === memberId)) {
          return group;
        }
        return { ...group, ownerId: memberId };
      }),
    }));
  },

  async leaveGroup(groupId: string, selfUserId?: string) {
    const snapshot = get();
    const targetGroup = snapshot.groups.find((group) => group.id === groupId);
    const targetSelfId =
      selfUserId ??
      targetGroup?.members.find((member) => isSelfSender(member))?.id;

    if (targetSelfId) {
      try {
        await getChatTransport().removeGroupMember(groupId, targetSelfId);
      } catch (error) {
        console.error('[group-store] leaveGroup failed:', error);
        set({
          groups: snapshot.groups,
          activeGroupId: snapshot.activeGroupId,
          hiddenGroupIds: snapshot.hiddenGroupIds,
          manualUnreadGroupIds: snapshot.manualUnreadGroupIds,
        });
        syncDockBadge(get());
        return;
      }
    }

    removeGroupLocally(groupId);
  },

  async dissolveGroup(groupId: string) {
    const snapshot = get();
    try {
      await getChatTransport().dissolveGroup(groupId);
    } catch (error) {
      console.error('[group-store] dissolveGroup failed:', error);
      set({
        groups: snapshot.groups,
        activeGroupId: snapshot.activeGroupId,
        hiddenGroupIds: snapshot.hiddenGroupIds,
        manualUnreadGroupIds: snapshot.manualUnreadGroupIds,
      });
      syncDockBadge(get());
      return;
    }

    removeGroupLocally(groupId);
  },

  resetGroupStore() {
    inFlightDirectChats.clear();
    activeGroupAutoReadEnabled = true;
    clearPersistedIdList(HIDDEN_GROUPS_STORAGE_KEY);
    clearPersistedIdList(MANUAL_UNREAD_GROUPS_STORAGE_KEY);
    set({
      groups: [],
      activeGroupId: null,
      hiddenGroupIds: [],
      manualUnreadGroupIds: [],
    });
  },
};
});

let unsubscribeGroupBus: (() => void) | null = null;

export function ensureGroupStoreSubscriptions(): void {
  if (unsubscribeGroupBus) {
    return;
  }
  unsubscribeGroupBus = domainEventBus.subscribe((event) => {
    switch (event.type) {
      case 'agent.updated': {
        useGroupStore.setState((state) => ({
          groups: state.groups.map((group) => ({
            ...group,
            members: group.members.map((member) => {
              if (member.kind !== 'agent' || member.id !== event.agent.id) {
                return member;
              }
              return {
                ...event.agent,
                wakeState:
                  member.wakeState === 'thinking' &&
                  event.agent.wakeState !== 'offline'
                    ? 'thinking'
                    : event.agent.wakeState,
              };
            }),
          })),
        }));
        break;
      }

      case 'user.updated': {
        useGroupStore.setState((state) => ({
          groups: state.groups.map((group) => ({
            ...group,
            members: group.members.map((member) =>
              isMatchingSelfSender(member, event.user) ? event.user : member
            ),
          })),
        }));
        break;
      }

      case 'group.created': {
        useGroupStore.setState((state) => {
          const exists = state.groups.some((g) => g.id === event.group.id);
          if (exists) {
            return state;
          }
          return {
            groups: [event.group, ...state.groups],
          };
        });
        break;
      }

      case 'group.joined': {
        useGroupStore.setState((state) => {
          const exists = state.groups.some((g) => g.id === event.group.id);
          const nextHiddenGroupIds = removeId(
            state.hiddenGroupIds,
            event.group.id
          );
          if (nextHiddenGroupIds !== state.hiddenGroupIds) {
            writePersistedIdList(HIDDEN_GROUPS_STORAGE_KEY, nextHiddenGroupIds);
          }
          return {
            groups: exists ? state.groups : [event.group, ...state.groups],
            activeGroupId: event.select ? event.group.id : state.activeGroupId,
            hiddenGroupIds: nextHiddenGroupIds,
          };
        });
        break;
      }

      case 'group.activity': {
        let seqToMarkRead: number | null = null;
        useGroupStore.setState((state) => {
          const targetBefore = state.groups.find(
            (group) => group.id === event.groupId
          );
          const hasNewMessage =
            Boolean(event.incrementUnread) ||
            (event.seq !== undefined &&
              targetBefore !== undefined &&
              event.seq > targetBefore.lastSeq);
          const nextHiddenGroupIds =
            hasNewMessage && state.hiddenGroupIds.includes(event.groupId)
              ? removeId(state.hiddenGroupIds, event.groupId)
              : state.hiddenGroupIds;
          if (nextHiddenGroupIds !== state.hiddenGroupIds) {
            writePersistedIdList(HIDDEN_GROUPS_STORAGE_KEY, nextHiddenGroupIds);
          }
          return {
            hiddenGroupIds: nextHiddenGroupIds,
            groups: state.groups.map((group) => {
              if (group.id !== event.groupId) {
                return group;
              }
              const nextLastSeq =
                event.seq !== undefined
                  ? Math.max(group.lastSeq, event.seq)
                  : group.lastSeq;
              const isActiveGroup = group.id === state.activeGroupId;
              if (
                activeGroupAutoReadEnabled &&
                isActiveGroup &&
                event.incrementUnread &&
                event.seq !== undefined &&
                nextLastSeq > group.readSeq
              ) {
                seqToMarkRead = nextLastSeq;
              }
              const shouldMarkRead =
                (activeGroupAutoReadEnabled && isActiveGroup) ||
                Boolean(event.markRead);
              const nextReadSeq = shouldMarkRead
                ? Math.max(group.readSeq, nextLastSeq)
                : group.readSeq;
              const seqUnread = Math.max(0, nextLastSeq - nextReadSeq);
              const nextUnreadCount = shouldMarkRead
                ? 0
                : event.completed &&
                    event.incrementUnread &&
                    nextLastSeq <= nextReadSeq
                  ? Math.max(group.unreadCount + 1, 1)
                  : Math.max(group.unreadCount, seqUnread);
              return {
                ...group,
                lastSeq: nextLastSeq,
                readSeq: nextReadSeq,
                unreadCount: nextUnreadCount,
                lastMessagePreview: event.preview,
                updatedAt: event.updatedAt,
              };
            }),
          };
        });
        if (seqToMarkRead !== null) {
          void getChatTransport()
            .markGroupRead(event.groupId, seqToMarkRead)
            .catch(() => undefined);
        }
        syncDockBadge(useGroupStore.getState());
        break;
      }

      case 'group.thinking': {
        useGroupStore.setState((state) => ({
          groups: state.groups.map((group) => {
            if (group.id !== event.groupId) {
              return group;
            }
            return {
              ...group,
              members: group.members.map((member) => {
                if (member.kind !== 'agent' || member.id !== event.agentId) {
                  return member;
                }
                return {
                  ...member,
                  wakeState: transitionAgentWakeState(
                    member.wakeState,
                    event.thinking
                  ),
                };
              }),
            };
          }),
        }));
        break;
      }

      case 'message.read-sync': {
        useGroupStore.setState((state) => ({
          groups: state.groups.map((group) => {
            if (group.id !== event.groupId) {
              return group;
            }
            const nextReadSeq = Math.max(group.readSeq, event.readSeq);
            return {
              ...group,
              readSeq: nextReadSeq,
              unreadCount: Math.max(0, group.lastSeq - nextReadSeq),
            };
          }),
        }));
        syncDockBadge(useGroupStore.getState());
        break;
      }

      default:
        break;
    }
  });
}

domainEventBus.onReset(() => {
  unsubscribeGroupBus = null;
});

ensureGroupStoreSubscriptions();

export function resetGroupStore(): void {
  useGroupStore.getState().resetGroupStore();
}
