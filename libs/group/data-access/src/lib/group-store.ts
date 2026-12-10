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

export function computeTotalUnread(groups: readonly ChatGroup[]): number {
  return groups.reduce((acc, group) => acc + group.unreadCount, 0);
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
  return (
    sender.kind === 'human' &&
    (sender.id === selfUser.id || Boolean(sender.isSelf))
  );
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

export interface UpdateGroupSettingsOptions {
  readonly actor?: Sender | null;
  readonly availableAgents?: readonly AgentSender[];
}

export interface GroupStoreState {
  readonly groups: readonly ChatGroup[];
  readonly activeGroupId: string | null;
  readonly hydrateGroups: (
    groups: readonly ChatGroup[],
    activeGroupId: string | null
  ) => void;
  readonly upsertGroup: (group: ChatGroup) => void;
  readonly selectGroup: (groupId: string) => Promise<void>;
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
  ) => void;
  readonly removeMemberFromGroup: (groupId: string, memberId: string) => void;
  readonly transferGroupOwner: (groupId: string, memberId: string) => void;
  readonly leaveGroup: (groupId: string) => void;
  readonly dissolveGroup: (groupId: string) => void;
  readonly resetGroupStore: () => void;
}

export const useGroupStore = create<GroupStoreState>()((set, get) => ({
  groups: [],
  activeGroupId: null,

  hydrateGroups(groups: readonly ChatGroup[], activeGroupId: string | null) {
    ensureGroupStoreSubscriptions();
    const dedupedGroups = deduplicateGroupsById(groups);
    set({ groups: dedupedGroups, activeGroupId });
    void getDesktopBridge().setBadgeCount(computeTotalUnread(dedupedGroups));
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
    void getDesktopBridge().setBadgeCount(computeTotalUnread(get().groups));
  },

  async selectGroup(groupId: string) {
    const targetGroup = get().groups.find((group) => group.id === groupId);
    const prevReadSeq = targetGroup?.readSeq ?? 0;
    const unreadCount = targetGroup?.unreadCount ?? 0;
    const lastSeq = targetGroup?.lastSeq ?? 0;

    set({ activeGroupId: groupId });

    domainEventBus.emit({
      type: 'group.selected',
      groupId,
      prevReadSeq,
      unreadCount,
      lastSeq,
    });

    if (targetGroup && unreadCount > 0) {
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
      void getDesktopBridge().setBadgeCount(computeTotalUnread(get().groups));
    }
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
      return {
        groups: exists
          ? state.groups.map((group) =>
              group.id === syncedGroup.id ? syncedGroup : group
            )
          : [syncedGroup, ...state.groups],
        activeGroupId: syncedGroup.id,
      };
    });

    domainEventBus.emit({
      type: 'group.created',
      group: syncedGroup,
      initialMessages,
    });

    return syncedGroup;
  },

  async openDirectChatWith(
    target: Sender,
    currentUser: HumanSender | null = null,
    availableAgents: readonly AgentSender[] = []
  ) {
    const isSelfTarget = currentUser
      ? isMatchingSelfSender(target, currentUser)
      : isSelfSender(target);

    if (isSelfTarget) {
      return;
    }

    const existingDirect = get().groups.find(
      (group) =>
        group.members.length === 2 &&
        group.members.some((member) => member.id === target.id) &&
        group.members.some((member) =>
          currentUser
            ? isMatchingSelfSender(member, currentUser)
            : isSelfSender(member)
        )
    );

    if (existingDirect) {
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

  updateGroupSettings(
    groupId: string,
    patch: GroupSettingsPatch,
    options?: UpdateGroupSettingsOptions
  ) {
    let collabSystemText: string | null = null;
    let resolvedActor: Sender | null = options?.actor ?? null;

    set((state) => ({
      groups: state.groups.map((group) => {
        if (group.id !== groupId) {
          return group;
        }
        const trimmedName =
          patch.name !== undefined ? patch.name.trim() : undefined;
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

    if (collabSystemText) {
      domainEventBus.emit({
        type: 'system.notice',
        groupId,
        text: collabSystemText,
        actor: resolvedActor,
      });
    }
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
        return { ...group, members: nextMembers, collab: nextCollab };
      }),
    }));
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

  leaveGroup(groupId: string) {
    const prevActive = get().activeGroupId;
    let nextActiveGroupId: string | null = prevActive;

    set((state) => {
      const nextGroups = state.groups.filter((group) => group.id !== groupId);
      nextActiveGroupId =
        state.activeGroupId === groupId
          ? (nextGroups[0]?.id ?? null)
          : state.activeGroupId;
      return { groups: nextGroups, activeGroupId: nextActiveGroupId };
    });

    void getDesktopBridge().setBadgeCount(computeTotalUnread(get().groups));
    domainEventBus.emit({ type: 'group.removed', groupId });

    if (nextActiveGroupId && nextActiveGroupId !== prevActive) {
      void get().selectGroup(nextActiveGroupId);
    }
  },

  dissolveGroup(groupId: string) {
    get().leaveGroup(groupId);
  },

  resetGroupStore() {
    set({ groups: [], activeGroupId: null });
  },
}));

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
          return {
            groups: exists ? state.groups : [event.group, ...state.groups],
            activeGroupId: event.select ? event.group.id : state.activeGroupId,
          };
        });
        break;
      }

      case 'group.activity': {
        let seqToMarkRead: number | null = null;
        useGroupStore.setState((state) => ({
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
              isActiveGroup &&
              event.incrementUnread &&
              event.seq !== undefined &&
              nextLastSeq > group.readSeq
            ) {
              seqToMarkRead = nextLastSeq;
            }
            const shouldMarkRead = isActiveGroup || !event.incrementUnread;
            const nextReadSeq = shouldMarkRead
              ? Math.max(group.readSeq, nextLastSeq)
              : group.readSeq;
            return {
              ...group,
              lastSeq: nextLastSeq,
              readSeq: nextReadSeq,
              unreadCount: Math.max(0, nextLastSeq - nextReadSeq),
              lastMessagePreview: event.preview,
              updatedAt: event.updatedAt,
            };
          }),
        }));
        if (seqToMarkRead !== null) {
          void getChatTransport()
            .markGroupRead(event.groupId, seqToMarkRead)
            .catch(() => undefined);
        }
        void getDesktopBridge().setBadgeCount(
          computeTotalUnread(useGroupStore.getState().groups)
        );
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
        void getDesktopBridge().setBadgeCount(
          computeTotalUnread(useGroupStore.getState().groups)
        );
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
