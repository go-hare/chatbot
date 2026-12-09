import {
  DEFAULT_USER_SETTINGS,
  type ChatMessage,
  type HumanSender,
  type UserProfilePatch,
  type UserSettings,
} from '@chatbot/shared-domain';
import {
  isMatchingSelfSender,
  mapKnowledgeFileUploaders,
  syncSelfSenderInMessages,
} from './store-helpers';
import type { ChatStoreSlice, SessionSlice } from './store-types';

export const createSessionSlice: ChatStoreSlice<SessionSlice> = (set) => ({
  initialized: false,
  isLoading: false,
  currentUser: null,
  settings: DEFAULT_USER_SETTINGS,

  updateSettings(partial: Partial<UserSettings>) {
    set((state) => ({
      settings: {
        ...state.settings,
        ...partial,
      },
    }));
  },

  updateUserProfile(patch: UserProfilePatch) {
    set((state) => {
      if (!state.currentUser) {
        return state;
      }

      const trimmedName =
        patch.name !== undefined ? patch.name.trim() : undefined;
      const nextUser: HumanSender = {
        ...state.currentUser,
        name:
          trimmedName && trimmedName.length > 0
            ? trimmedName
            : state.currentUser.name,
        avatar:
          'avatar' in patch ? patch.avatar : state.currentUser.avatar,
        intro:
          patch.intro !== undefined
            ? patch.intro.trim()
            : state.currentUser.intro,
        acceptFriendRequests:
          patch.acceptFriendRequests !== undefined
            ? patch.acceptFriendRequests
            : state.currentUser.acceptFriendRequests,
      };

      const nextGroups = state.groups.map((group) => ({
        ...group,
        members: group.members.map((member) =>
          isMatchingSelfSender(member, nextUser) ? nextUser : member
        ),
      }));

      const nextMessagesByGroup: Record<string, readonly ChatMessage[]> = {};
      for (const [groupId, messages] of Object.entries(state.messagesByGroup)) {
        nextMessagesByGroup[groupId] = syncSelfSenderInMessages(
          messages,
          nextUser
        );
      }

      const nextKnowledgeFilesByGroup = mapKnowledgeFileUploaders(
        state.knowledgeFilesByGroup,
        (sender) => (isMatchingSelfSender(sender, nextUser) ? nextUser : sender)
      );

      return {
        currentUser: nextUser,
        groups: nextGroups,
        messagesByGroup: nextMessagesByGroup,
        knowledgeFilesByGroup: nextKnowledgeFilesByGroup,
      };
    });
  },
});
