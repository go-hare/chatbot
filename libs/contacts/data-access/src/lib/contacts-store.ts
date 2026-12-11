import { create } from 'zustand';
import {
  domainEventBus,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
import type {
  AgentSkillsBundle,
  ContactSearchResult,
  ContactsBundle,
  FriendRequest,
  GroupInvitation,
  SendFriendRequestInput,
  SendFriendRequestResult,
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
  readonly outgoingFriendRequests?: readonly FriendRequest[];
  readonly groupInvitations: readonly GroupInvitation[];
  readonly friendsByMemberId: Readonly<Record<string, readonly Sender[]>>;
  readonly currentUserId?: string | null;
}

export interface ContactsStoreState {
  readonly friendRequests: readonly FriendRequest[];
  readonly outgoingFriendRequests: readonly FriendRequest[];
  readonly groupInvitations: readonly GroupInvitation[];
  readonly friendsByMemberId: Readonly<Record<string, readonly Sender[]>>;
  readonly hydrateContacts: (input: HydrateContactsInput) => void;
  readonly refreshContacts: (currentUserId?: string) => Promise<void>;
  readonly searchContacts: (
    query: string,
    forMemberId?: string
  ) => Promise<readonly ContactSearchResult[]>;
  readonly sendFriendRequest: (
    input: SendFriendRequestInput
  ) => Promise<SendFriendRequestResult>;
  readonly removeFriend: (friendId: string, ownerId?: string) => Promise<void>;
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
  outgoingFriendRequests: [] as readonly FriendRequest[],
  groupInvitations: [] as readonly GroupInvitation[],
  friendsByMemberId: {} as Readonly<Record<string, readonly Sender[]>>,
};

let contactsSyncRevision = 0;
let knownCurrentUserId: string | null = null;

function inferCurrentUserId(input: HydrateContactsInput): string | null {
  if (input.currentUserId !== undefined) {
    return input.currentUserId ?? null;
  }
  for (const request of [
    ...input.friendRequests,
    ...(input.outgoingFriendRequests ?? []),
  ]) {
    if (request.to.kind === 'human' && request.to.isSelf) {
      return request.to.id;
    }
    if (request.from.kind === 'human' && request.from.isSelf) {
      return request.from.id;
    }
  }
  return null;
}

function addFriendUnique(
  list: readonly Sender[] | undefined,
  friend: Sender
): readonly Sender[] {
  const existing = list ?? [];
  if (existing.some((item) => item.id === friend.id)) {
    return existing;
  }
  return [friend, ...existing];
}

function resolveFriendsMapFromBundle(
  bundle: ContactsBundle,
  currentFriendsByMemberId: Readonly<Record<string, readonly Sender[]>>,
  currentUserId?: string
): Readonly<Record<string, readonly Sender[]>> {
  if (bundle.friendsByMemberId) {
    if (currentUserId && !(currentUserId in bundle.friendsByMemberId)) {
      return {
        ...bundle.friendsByMemberId,
        [currentUserId]: bundle.friends,
      };
    }
    return bundle.friendsByMemberId;
  }
  if (currentUserId) {
    return {
      ...currentFriendsByMemberId,
      [currentUserId]: bundle.friends,
    };
  }
  return currentFriendsByMemberId;
}

export const useContactsStore = create<ContactsStoreState>()((set, get) => ({
  ...INITIAL_STATE,

  hydrateContacts(input: HydrateContactsInput) {
    contactsSyncRevision += 1;
    knownCurrentUserId = inferCurrentUserId(input);
    set({
      friendRequests: input.friendRequests,
      outgoingFriendRequests: input.outgoingFriendRequests ?? [],
      groupInvitations: input.groupInvitations,
      friendsByMemberId: input.friendsByMemberId,
    });
  },

  async refreshContacts(currentUserId?: string) {
    if (currentUserId) {
      knownCurrentUserId = currentUserId;
    }
    const effectiveUserId = currentUserId ?? knownCurrentUserId ?? undefined;
    contactsSyncRevision += 1;
    const myRev = contactsSyncRevision;
    const bundle = await getChatTransport().listContacts();
    if (contactsSyncRevision !== myRev) {
      return;
    }
    set((state) => ({
      friendRequests: bundle.friendRequests,
      outgoingFriendRequests: bundle.outgoingFriendRequests ?? [],
      groupInvitations: bundle.groupInvitations,
      friendsByMemberId: resolveFriendsMapFromBundle(
        bundle,
        state.friendsByMemberId,
        effectiveUserId
      ),
    }));
  },

  searchContacts(query: string, forMemberId?: string) {
    return getChatTransport().searchContacts(query, forMemberId);
  },

  async sendFriendRequest(input: SendFriendRequestInput) {
    const result = await getChatTransport().sendFriendRequest(input);
    const { request, autoAccepted } = result;

    contactsSyncRevision += 1;
    set((state) => {
      if (autoAccepted) {
        const nextFriends: Record<string, readonly Sender[]> = {
          ...state.friendsByMemberId,
          [request.from.id]: addFriendUnique(
            state.friendsByMemberId[request.from.id],
            request.to
          ),
        };
        if (request.to.id in state.friendsByMemberId) {
          nextFriends[request.to.id] = addFriendUnique(
            state.friendsByMemberId[request.to.id],
            request.from
          );
        }
        return {
          friendRequests: state.friendRequests.filter(
            (item) =>
              item.id !== request.id &&
              !(
                (item.from.id === request.from.id &&
                  item.to.id === request.to.id) ||
                (item.from.id === request.to.id &&
                  item.to.id === request.from.id)
              )
          ),
          outgoingFriendRequests: state.outgoingFriendRequests.filter(
            (item) =>
              item.id !== request.id &&
              !(
                item.from.id === request.from.id && item.to.id === request.to.id
              )
          ),
          friendsByMemberId: nextFriends,
        };
      }

      const filteredOutgoing = state.outgoingFriendRequests.filter(
        (item) =>
          item.id !== request.id &&
          !(item.from.id === request.from.id && item.to.id === request.to.id)
      );
      return {
        outgoingFriendRequests: [request, ...filteredOutgoing],
      };
    });

    try {
      await get().refreshContacts();
    } catch {
      // Local state is already updated with the server response.
    }

    return result;
  },

  async removeFriend(friendId: string, ownerId?: string) {
    const effectiveOwnerId = ownerId ?? knownCurrentUserId ?? undefined;
    await getChatTransport().removeFriend(friendId, ownerId);

    contactsSyncRevision += 1;
    set((state) => {
      const nextFriends: Record<string, readonly Sender[]> = {
        ...state.friendsByMemberId,
      };
      if (effectiveOwnerId) {
        if (nextFriends[effectiveOwnerId]) {
          nextFriends[effectiveOwnerId] = nextFriends[effectiveOwnerId].filter(
            (friend) => friend.id !== friendId
          );
        }
        if (nextFriends[friendId]) {
          nextFriends[friendId] = nextFriends[friendId].filter(
            (friend) => friend.id !== effectiveOwnerId
          );
        }
      }
      return { friendsByMemberId: nextFriends };
    });

    try {
      await get().refreshContacts(effectiveOwnerId);
    } catch {
      // Preserve updated local state when refresh fails.
    }
  },

  async respondFriendRequest(requestId: string, action: 'accept' | 'ignore') {
    const stateBefore = get();
    const existing = stateBefore.friendRequests.find(
      (item) => item.id === requestId
    );
    const prevFriendRequests = stateBefore.friendRequests;
    const prevFriendsByMemberId = stateBefore.friendsByMemberId;
    let optimisticRev: number | null = null;

    if (existing) {
      contactsSyncRevision += 1;
      optimisticRev = contactsSyncRevision;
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
        const nextFriends: Record<string, readonly Sender[]> = {
          ...state.friendsByMemberId,
          [targetId]: addFriendUnique(
            state.friendsByMemberId[targetId],
            request.from
          ),
        };
        if (request.from.id in state.friendsByMemberId) {
          nextFriends[request.from.id] = addFriendUnique(
            state.friendsByMemberId[request.from.id],
            request.to
          );
        }

        return {
          friendRequests: nextRequests,
          friendsByMemberId: nextFriends,
        };
      });
    }

    try {
      await getChatTransport().respondFriendRequest(
        requestId,
        action === 'accept'
      );
      if (!existing) {
        await get().refreshContacts();
      }
    } catch (error) {
      if (existing) {
        if (optimisticRev !== null && contactsSyncRevision === optimisticRev) {
          contactsSyncRevision += 1;
          set({
            friendRequests: prevFriendRequests,
            friendsByMemberId: prevFriendsByMemberId,
          });
        } else {
          void get()
            .refreshContacts()
            .catch(() => undefined);
        }
      }
      throw error;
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

    contactsSyncRevision += 1;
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
    contactsSyncRevision += 1;
    knownCurrentUserId = null;
    set({ ...INITIAL_STATE });
  },
}));

export function resetContactsStore(): void {
  useContactsStore.getState().resetContactsStore();
}
