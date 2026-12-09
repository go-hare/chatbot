import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import {
  isSelfSender,
  type ChatGroup,
  type CreateGroupInput,
  type GroupCollabConfig,
  type GroupSettingsPatch,
  type Sender,
} from '@chatbot/shared-domain';
import { appendSystemMessage } from './message-slice';
import {
  computeTotalUnread,
  formatCollabSystemMessage,
  isCollabEqual,
  isMatchingSelfSender,
  syncSendersInMessages,
} from './store-helpers';
import type { ChatStoreSlice, GroupSlice } from './store-types';

export const createGroupSlice: ChatStoreSlice<GroupSlice> = (set, get) => ({
  groups: [],
  activeGroupId: null,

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

  async addMemberToGroup(groupId: string, member: Sender) {
    await get().transport.addMemberToGroup(groupId, member);

    set((state) => {
      let didAdd = false;
      const nextGroups = state.groups.map((group) => {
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

      return {
        groups: nextGroups,
        messagesByGroup: collabSystemText
          ? appendSystemMessage(
              state.messagesByGroup,
              groupId,
              collabSystemText,
              actor
            )
          : state.messagesByGroup,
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
      return { groups: nextGroups, activeGroupId: nextActiveGroupId };
    });
    void getDesktopBridge().setBadgeCount(computeTotalUnread(get().groups));
    if (nextActiveToLoad) {
      void get().selectGroup(nextActiveToLoad);
    }
  },

  dissolveGroup(groupId: string) {
    get().leaveGroup(groupId);
  },
});
