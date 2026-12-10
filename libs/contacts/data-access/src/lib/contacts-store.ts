import { create } from 'zustand';
import {
  domainEventBus,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
import type {
  AgentSkillsBundle,
  FriendRequest,
  GroupInvitation,
  Sender,
} from '@chatbot/shared-util-domain';

export async function fetchAgentPublicSkills(
  agentId: string
): Promise<AgentSkillsBundle | null> {
  try {
    return await getChatTransport().listAgentSkills(agentId);
  } catch {
    return null;
  }
}

export interface HydrateContactsInput {
  readonly friendRequests: readonly FriendRequest[];
  readonly groupInvitations: readonly GroupInvitation[];
  readonly friendsByMemberId: Readonly<Record<string, readonly Sender[]>>;
}

export interface ContactsStoreState {
  readonly friendRequests: readonly FriendRequest[];
  readonly groupInvitations: readonly GroupInvitation[];
  readonly friendsByMemberId: Readonly<Record<string, readonly Sender[]>>;
  readonly hydrateContacts: (input: HydrateContactsInput) => void;
  readonly respondFriendRequest: (
    requestId: string,
    action: 'accept' | 'ignore'
  ) => Promise<void>;
  readonly respondGroupInvitation: (
    invitationId: string,
    action: 'accept' | 'ignore'
  ) => Promise<void>;
  readonly resetContactsStore: () => void;
}

const INITIAL_STATE = {
  friendRequests: [] as readonly FriendRequest[],
  groupInvitations: [] as readonly GroupInvitation[],
  friendsByMemberId: {} as Readonly<Record<string, readonly Sender[]>>,
};

export const useContactsStore = create<ContactsStoreState>()((set, get) => ({
  ...INITIAL_STATE,

  hydrateContacts(input: HydrateContactsInput) {
    set({
      friendRequests: input.friendRequests,
      groupInvitations: input.groupInvitations,
      friendsByMemberId: input.friendsByMemberId,
    });
  },

  async respondFriendRequest(requestId: string, action: 'accept' | 'ignore') {
    const existing = get().friendRequests.find((item) => item.id === requestId);
    if (!existing) {
      return;
    }

    set((state) => {
      const request = state.friendRequests.find(
        (item) => item.id === requestId
      );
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

    try {
      await getChatTransport().respondFriendRequest(
        requestId,
        action === 'accept'
      );
    } catch {
      // Preserve optimistic local update when transport rejects
    }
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

    const transport = getChatTransport();
    const accept = action === 'accept';
    const joinedGroup = await transport.respondGroupInvitation(
      invitationId,
      accept
    );

    if (accept && joinedGroup) {
      const messages = await transport.listMessages(joinedGroup.id);

      domainEventBus.emit({
        type: 'group.joined',
        group: joinedGroup,
        messages,
        select: true,
      });
    }
  },

  resetContactsStore() {
    set({ ...INITIAL_STATE });
  },
}));

export function resetContactsStore(): void {
  useContactsStore.getState().resetContactsStore();
}
