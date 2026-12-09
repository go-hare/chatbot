import { isAgentSender } from '@chatbot/shared-domain';
import type { ChatStoreSlice, SocialSlice } from './store-types';

export const createSocialSlice: ChatStoreSlice<SocialSlice> = (set, get) => ({
  friendRequests: [],
  groupInvitations: [],
  friendsByMemberId: {},

  respondFriendRequest(requestId: string, action: 'accept' | 'ignore') {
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
});
