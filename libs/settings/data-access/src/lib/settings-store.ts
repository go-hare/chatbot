import { create } from 'zustand';
import {
  domainEventBus,
  getChatTransport,
  type RemoveWorkspaceMemberResult,
} from '@chatbot/shared-data-access-api';
import {
  DEFAULT_USER_SETTINGS,
  type AuthAccount,
  type AuthSessionPayload,
  type AuthStatus,
  type CreatedPersonalAccessToken,
  type DaemonRuntimeStatus,
  type HumanSender,
  type JoinWorkspaceResponse,
  type PersonalAccessToken,
  type RegisterUserInput,
  type UpdateWorkspaceInput,
  type UserProfilePatch,
  type UserSettings,
  type Workspace,
  type WorkspaceInvite,
  type WorkspaceMember,
} from '@chatbot/shared-util-domain';
import {
  normalizeThemePreference,
  readStoredThemePreference,
} from './theme-sync';

export interface HydrateSettingsInput {
  readonly currentUser: HumanSender | null;
  readonly settings?: UserSettings;
  readonly initialized?: boolean;
  readonly isLoading?: boolean;
}

export interface SettingsStoreState {
  readonly initialized: boolean;
  readonly isLoading: boolean;
  readonly bootstrapError: string | null;
  readonly authStatus: AuthStatus;
  readonly authAccount: AuthAccount | null;
  readonly personalAccessTokens: readonly PersonalAccessToken[];
  readonly daemonRuntimes: readonly DaemonRuntimeStatus[];
  readonly daemonRuntimesLoading: boolean;
  readonly currentUser: HumanSender | null;
  readonly settings: UserSettings;
  readonly workspaces: readonly Workspace[];
  readonly activeWorkspaceId: string;
  readonly workspaceMembers: readonly WorkspaceMember[];
  readonly setAuthStatus: (status: AuthStatus) => void;
  readonly hydrateAuthAccount: (account: AuthAccount | null) => void;
  readonly loginWithPassword: (
    identifier: string,
    password: string
  ) => Promise<AuthSessionPayload>;
  readonly registerAccount: (
    input: RegisterUserInput
  ) => Promise<AuthSessionPayload>;
  readonly loadPersonalAccessTokens: () => Promise<PersonalAccessToken[]>;
  readonly createPersonalAccessToken: (
    name: string,
    expiresInDays?: number
  ) => Promise<CreatedPersonalAccessToken>;
  readonly revokePersonalAccessToken: (tokenId: string) => Promise<void>;
  readonly loadDaemonRuntimes: () => Promise<DaemonRuntimeStatus[]>;
  readonly changePassword: (
    oldPassword: string,
    newPassword: string
  ) => Promise<void>;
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
  readonly updateWorkspace: (
    workspaceId: string,
    patch: UpdateWorkspaceInput
  ) => Promise<Workspace>;
  readonly createWorkspaceInvite: (
    workspaceId?: string
  ) => Promise<WorkspaceInvite>;
  readonly joinWorkspace: (code: string) => Promise<JoinWorkspaceResponse>;
  readonly removeWorkspaceMember: (
    workspaceId: string,
    userId: string
  ) => Promise<RemoveWorkspaceMemberResult>;
  readonly setLoading: (isLoading: boolean) => void;
  readonly setBootstrapError: (error: string | null) => void;
  readonly updateSettings: (partial: Partial<UserSettings>) => Promise<void>;
  readonly updateUserProfile: (patch: UserProfilePatch) => Promise<void>;
  readonly resetSettingsStore: () => void;
}

function createInitialSettings(): UserSettings {
  const storedTheme = readStoredThemePreference();
  return storedTheme
    ? { ...DEFAULT_USER_SETTINGS, theme: storedTheme }
    : DEFAULT_USER_SETTINGS;
}

function normalizeUserSettings(settings: UserSettings): UserSettings {
  return {
    ...settings,
    theme: normalizeThemePreference(settings.theme),
  };
}

const INITIAL_STATE = {
  initialized: false,
  isLoading: false,
  bootstrapError: null as string | null,
  authStatus: 'checking' as AuthStatus,
  authAccount: null as AuthAccount | null,
  personalAccessTokens: [] as readonly PersonalAccessToken[],
  daemonRuntimes: [] as readonly DaemonRuntimeStatus[],
  daemonRuntimesLoading: false,
  currentUser: null as HumanSender | null,
  settings: DEFAULT_USER_SETTINGS,
  workspaces: [] as readonly Workspace[],
  activeWorkspaceId: '',
  workspaceMembers: [] as readonly WorkspaceMember[],
};

export const useSettingsStore = create<SettingsStoreState>()((set, get) => ({
  ...INITIAL_STATE,
  settings: createInitialSettings(),

  setAuthStatus(status: AuthStatus) {
    set({ authStatus: status });
  },

  hydrateAuthAccount(account: AuthAccount | null) {
    set({ authAccount: account });
  },

  async loginWithPassword(identifier: string, password: string) {
    const transport = getChatTransport();
    const payload = await transport.login(identifier, password);
    set({ authAccount: payload.account });
    return payload;
  },

  async registerAccount(input: RegisterUserInput) {
    const transport = getChatTransport();
    const payload = await transport.register(input);
    set({ authAccount: payload.account });
    return payload;
  },

  async loadPersonalAccessTokens() {
    const transport = getChatTransport();
    const tokens = await transport.listPersonalAccessTokens();
    set({ personalAccessTokens: tokens });
    return tokens;
  },

  async createPersonalAccessToken(name: string, expiresInDays?: number) {
    const transport = getChatTransport();
    const created = await transport.createPersonalAccessToken(
      name,
      expiresInDays
    );
    set((state) => ({
      personalAccessTokens: [
        created.token,
        ...state.personalAccessTokens.filter((t) => t.id !== created.token.id),
      ],
    }));
    return created;
  },

  async revokePersonalAccessToken(tokenId: string) {
    const transport = getChatTransport();
    await transport.revokePersonalAccessToken(tokenId);
    const tokens = await transport.listPersonalAccessTokens();
    set({ personalAccessTokens: tokens });
  },

  async loadDaemonRuntimes() {
    set({ daemonRuntimesLoading: true });
    try {
      const runtimes = await getChatTransport().listDaemonStatus();
      set({ daemonRuntimes: runtimes, daemonRuntimesLoading: false });
      return runtimes;
    } catch {
      set({ daemonRuntimes: [], daemonRuntimesLoading: false });
      return [];
    }
  },

  async changePassword(oldPassword: string, newPassword: string) {
    const transport = getChatTransport();
    await transport.changePassword(oldPassword, newPassword);
  },

  hydrateSettings(input: HydrateSettingsInput) {
    set((state) => ({
      currentUser: input.currentUser,
      settings: input.settings
        ? normalizeUserSettings(input.settings)
        : state.settings,
      initialized: input.initialized ?? true,
      isLoading: input.isLoading ?? false,
      bootstrapError: null,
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

  async updateWorkspace(workspaceId: string, patch: UpdateWorkspaceInput) {
    const transport = getChatTransport();
    const updated = await transport.updateWorkspace(workspaceId, patch);

    set((state) => ({
      workspaces: state.workspaces.some((ws) => ws.id === updated.id)
        ? state.workspaces.map((ws) => (ws.id === updated.id ? updated : ws))
        : [...state.workspaces, updated],
    }));

    return updated;
  },

  async createWorkspaceInvite(workspaceId?: string) {
    const transport = getChatTransport();
    const targetWorkspaceId =
      workspaceId ?? (get().activeWorkspaceId || undefined);
    return transport.createWorkspaceInvite(targetWorkspaceId);
  },

  async joinWorkspace(code: string) {
    const trimmedCode = code.trim();
    if (!trimmedCode) {
      throw new Error('Invite code is required');
    }
    const transport = getChatTransport();
    const joined = await transport.joinWorkspace(trimmedCode);

    set((state) => ({
      workspaces: state.workspaces.some((ws) => ws.id === joined.workspace.id)
        ? state.workspaces.map((ws) =>
            ws.id === joined.workspace.id ? joined.workspace : ws
          )
        : [...state.workspaces, joined.workspace],
      workspaceMembers:
        state.activeWorkspaceId === joined.workspace.id &&
        !state.workspaceMembers.some((m) => m.userId === joined.member.userId)
          ? [...state.workspaceMembers, joined.member]
          : state.workspaceMembers,
    }));

    return joined;
  },

  async removeWorkspaceMember(workspaceId: string, userId: string) {
    const transport = getChatTransport();
    const result = await transport.removeWorkspaceMember(workspaceId, userId);

    set((state) => {
      const isSelf = state.currentUser?.id === userId;
      return {
        workspaces: isSelf
          ? state.workspaces.filter((ws) => ws.id !== workspaceId)
          : state.workspaces,
        workspaceMembers:
          state.activeWorkspaceId === workspaceId
            ? state.workspaceMembers.filter((m) => m.userId !== userId)
            : state.workspaceMembers.filter(
                (m) => !(m.workspaceId === workspaceId && m.userId === userId)
              ),
      };
    });

    return result;
  },

  setLoading(isLoading: boolean) {
    set({ isLoading });
  },

  setBootstrapError(error: string | null) {
    set({ bootstrapError: error });
  },

  async updateSettings(partial: Partial<UserSettings>) {
    const previousSettings = get().settings;
    const normalizedPartial: Partial<UserSettings> =
      partial.theme !== undefined
        ? { ...partial, theme: normalizeThemePreference(partial.theme) }
        : partial;

    set((state) => ({
      settings: normalizeUserSettings({
        ...state.settings,
        ...normalizedPartial,
      }),
    }));

    try {
      const persisted =
        await getChatTransport().updateUserSettings(normalizedPartial);
      if (persisted) {
        set((state) => ({
          settings: normalizeUserSettings({
            ...state.settings,
            ...persisted,
          }),
        }));
      }
    } catch (error) {
      console.error('[settings-store] updateSettings failed:', error);
      set({ settings: previousSettings });
    }
  },

  async updateUserProfile(patch: UserProfilePatch) {
    const currentUser = get().currentUser;
    if (!currentUser) {
      return;
    }
    const previousAuthAccount = get().authAccount;

    const trimmedName =
      patch.name !== undefined ? patch.name.trim() : undefined;
    const normalizedPatch: UserProfilePatch = {
      ...(trimmedName && trimmedName.length > 0 ? { name: trimmedName } : {}),
      ...('avatar' in patch ? { avatar: patch.avatar } : {}),
      ...(patch.intro !== undefined ? { intro: patch.intro.trim() } : {}),
      ...(patch.acceptFriendRequests !== undefined
        ? { acceptFriendRequests: patch.acceptFriendRequests }
        : {}),
    };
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

    set((state) => ({
      currentUser: nextUser,
      authAccount: state.authAccount
        ? { ...state.authAccount, user: nextUser }
        : state.authAccount,
    }));
    domainEventBus.emit({ type: 'user.updated', user: nextUser });

    try {
      const persisted =
        await getChatTransport().updateUserProfile(normalizedPatch);
      const mergedUser: HumanSender = {
        ...nextUser,
        ...persisted,
      };
      set((state) => ({
        currentUser: mergedUser,
        authAccount: state.authAccount
          ? { ...state.authAccount, user: mergedUser }
          : state.authAccount,
      }));
      if (
        mergedUser.name !== nextUser.name ||
        mergedUser.avatar !== nextUser.avatar ||
        mergedUser.intro !== nextUser.intro ||
        mergedUser.acceptFriendRequests !== nextUser.acceptFriendRequests
      ) {
        domainEventBus.emit({ type: 'user.updated', user: mergedUser });
      }
    } catch (error) {
      console.error('[settings-store] updateUserProfile failed:', error);
      set((state) => ({
        currentUser,
        authAccount: state.authAccount
          ? { ...state.authAccount, user: currentUser }
          : previousAuthAccount,
      }));
      domainEventBus.emit({ type: 'user.updated', user: currentUser });
    }
  },

  resetSettingsStore() {
    set({ ...INITIAL_STATE });
  },
}));

export function resetSettingsStore(): void {
  useSettingsStore.getState().resetSettingsStore();
}
