import { create } from 'zustand';
import {
  domainEventBus,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
import {
  DEFAULT_USER_SETTINGS,
  type HumanSender,
  type UserProfilePatch,
  type UserSettings,
  type Workspace,
  type WorkspaceMember,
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
  readonly workspaces: readonly Workspace[];
  readonly activeWorkspaceId: string;
  readonly workspaceMembers: readonly WorkspaceMember[];
  readonly hydrateSettings: (input: HydrateSettingsInput) => void;
  readonly hydrateWorkspaces: (
    workspaces: readonly Workspace[],
    activeWorkspaceId: string,
    members: readonly WorkspaceMember[]
  ) => void;
  readonly createWorkspace: (
    name: string,
    description?: string,
    issuePrefix?: string
  ) => Promise<Workspace>;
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
  workspaces: [] as readonly Workspace[],
  activeWorkspaceId: '',
  workspaceMembers: [] as readonly WorkspaceMember[],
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

  hydrateWorkspaces(
    workspaces: readonly Workspace[],
    activeWorkspaceId: string,
    members: readonly WorkspaceMember[]
  ) {
    set({
      workspaces,
      activeWorkspaceId,
      workspaceMembers: members,
    });
  },

  async createWorkspace(
    name: string,
    description?: string,
    issuePrefix?: string
  ) {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new Error('Workspace name is required');
    }
    const transport = getChatTransport();
    const created = await transport.createWorkspace({
      name: trimmedName,
      description,
      issuePrefix,
    });
    transport.setWorkspaceId(created.id);
    const members = await transport.listWorkspaceMembers(created.id);

    set((state) => ({
      workspaces: state.workspaces.some((ws) => ws.id === created.id)
        ? state.workspaces.map((ws) => (ws.id === created.id ? created : ws))
        : [...state.workspaces, created],
      activeWorkspaceId: created.id,
      workspaceMembers: members,
    }));

    domainEventBus.emit({
      type: 'workspace.switched',
      workspaceId: created.id,
    });

    return created;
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
