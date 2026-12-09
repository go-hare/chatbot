import { create } from 'zustand';
import { domainEventBus } from '@chatbot/shared-data-access-api';
import {
  DEFAULT_USER_SETTINGS,
  type HumanSender,
  type UserProfilePatch,
  type UserSettings,
} from '@chatbot/shared-util-domain';

export interface HydrateSettingsInput {
  readonly currentUser: HumanSender | null;
  readonly settings?: UserSettings;
  readonly initialized?: boolean;
  readonly isLoading?: boolean;
}

export interface SettingsStoreState {
  readonly initialized: boolean;
  readonly isLoading: boolean;
  readonly currentUser: HumanSender | null;
  readonly settings: UserSettings;
  readonly hydrateSettings: (input: HydrateSettingsInput) => void;
  readonly setLoading: (isLoading: boolean) => void;
  readonly updateSettings: (partial: Partial<UserSettings>) => void;
  readonly updateUserProfile: (patch: UserProfilePatch) => void;
  readonly resetSettingsStore: () => void;
}

const INITIAL_STATE = {
  initialized: false,
  isLoading: false,
  currentUser: null as HumanSender | null,
  settings: DEFAULT_USER_SETTINGS,
};

export const useSettingsStore = create<SettingsStoreState>()((set, get) => ({
  ...INITIAL_STATE,

  hydrateSettings(input: HydrateSettingsInput) {
    set((state) => ({
      currentUser: input.currentUser,
      settings: input.settings ?? state.settings,
      initialized: input.initialized ?? true,
      isLoading: input.isLoading ?? false,
    }));
  },

  setLoading(isLoading: boolean) {
    set({ isLoading });
  },

  updateSettings(partial: Partial<UserSettings>) {
    set((state) => ({
      settings: {
        ...state.settings,
        ...partial,
      },
    }));
  },

  updateUserProfile(patch: UserProfilePatch) {
    const currentUser = get().currentUser;
    if (!currentUser) {
      return;
    }

    const trimmedName =
      patch.name !== undefined ? patch.name.trim() : undefined;
    const nextUser: HumanSender = {
      ...currentUser,
      name:
        trimmedName && trimmedName.length > 0 ? trimmedName : currentUser.name,
      avatar: 'avatar' in patch ? patch.avatar : currentUser.avatar,
      intro: patch.intro !== undefined ? patch.intro.trim() : currentUser.intro,
      acceptFriendRequests:
        patch.acceptFriendRequests !== undefined
          ? patch.acceptFriendRequests
          : currentUser.acceptFriendRequests,
    };

    set({ currentUser: nextUser });
    domainEventBus.emit({ type: 'user.updated', user: nextUser });
  },

  resetSettingsStore() {
    set({ ...INITIAL_STATE });
  },
}));

export function resetSettingsStore(): void {
  useSettingsStore.getState().resetSettingsStore();
}
