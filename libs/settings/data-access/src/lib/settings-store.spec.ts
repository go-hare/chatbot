import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_WORKSPACE_ID,
  MockChatTransport,
  SELF_USER,
  createInitialWorkspaceMembers,
  createInitialWorkspaces,
  domainEventBus,
  resetDomainEventBus,
  setChatTransport,
  type DomainEvent,
} from '@chatbot/shared-data-access-api';
import { resetSettingsStore, useSettingsStore } from './settings-store';

describe('useSettingsStore', () => {
  afterEach(() => {
    resetSettingsStore();
    resetDomainEventBus();
    setChatTransport(new MockChatTransport());
  });

  it('hydrates settings, persists partial updates via transport, and persists profile edits while emitting user.updated', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);
    const updateSettingsSpy = vi.spyOn(transport, 'updateUserSettings');
    const updateProfileSpy = vi.spyOn(transport, 'updateUserProfile');
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    useSettingsStore.getState().hydrateSettings({ currentUser: SELF_USER });
    expect(useSettingsStore.getState().initialized).toBe(true);
    expect(useSettingsStore.getState().currentUser?.name).toBe('林深');

    await useSettingsStore.getState().updateSettings({
      expandLongMessages: false,
      density: 'compact',
    });
    expect(updateSettingsSpy).toHaveBeenCalledWith({
      expandLongMessages: false,
      density: 'compact',
    });
    expect(useSettingsStore.getState().settings.expandLongMessages).toBe(false);
    expect(useSettingsStore.getState().settings.density).toBe('compact');
    expect((await transport.getUserSettings()).density).toBe('compact');

    await useSettingsStore.getState().updateUserProfile({
      name: '  林深 · 架构  ',
      intro: '  负责多 Agent 架构  ',
      acceptFriendRequests: false,
    });

    expect(updateProfileSpy).toHaveBeenCalledWith({
      name: '林深 · 架构',
      intro: '负责多 Agent 架构',
      acceptFriendRequests: false,
    });
    const updatedUser = useSettingsStore.getState().currentUser;
    expect(updatedUser?.name).toBe('林深 · 架构');
    expect(updatedUser?.intro).toBe('负责多 Agent 架构');
    expect(updatedUser?.acceptFriendRequests).toBe(false);
    expect((await transport.getCurrentUser()).name).toBe('林深 · 架构');
    expect(emitted).toEqual([{ type: 'user.updated', user: updatedUser }]);
  });

  it('hydrates workspaces, creates and switches to a new workspace, and resets cleanly', async () => {
    setChatTransport(new MockChatTransport());
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    const initialWorkspaces = createInitialWorkspaces();
    const initialMembers = createInitialWorkspaceMembers();
    useSettingsStore
      .getState()
      .hydrateWorkspaces(initialWorkspaces, DEFAULT_WORKSPACE_ID, initialMembers);

    expect(useSettingsStore.getState().workspaces).toHaveLength(
      initialWorkspaces.length
    );
    expect(useSettingsStore.getState().activeWorkspaceId).toBe(
      DEFAULT_WORKSPACE_ID
    );
    expect(useSettingsStore.getState().workspaceMembers).toHaveLength(4);

    const created = await useSettingsStore
      .getState()
      .createWorkspace('ChatBot', '产品协作空间', 'PROD');

    expect(created.name).toBe('ChatBot');
    expect(created.issuePrefix).toBe('PROD');
    expect(useSettingsStore.getState().activeWorkspaceId).toBe(created.id);
    expect(
      useSettingsStore.getState().workspaces.some((w) => w.id === created.id)
    ).toBe(true);
    expect(emitted).toContainEqual({
      type: 'workspace.switched',
      workspaceId: created.id,
    });

    resetSettingsStore();
    expect(useSettingsStore.getState().workspaces).toEqual([]);
    expect(useSettingsStore.getState().activeWorkspaceId).toBe('');
    expect(useSettingsStore.getState().workspaceMembers).toEqual([]);
  });

  it('updates workspace metadata, generates workspace invite codes, and joins workspaces by code', async () => {
    setChatTransport(new MockChatTransport());

    const initialWorkspaces = createInitialWorkspaces();
    const initialMembers = createInitialWorkspaceMembers();
    useSettingsStore
      .getState()
      .hydrateWorkspaces(initialWorkspaces, DEFAULT_WORKSPACE_ID, initialMembers);

    const updated = await useSettingsStore
      .getState()
      .updateWorkspace(DEFAULT_WORKSPACE_ID, {
        name: '核心平台工程',
        description: '多 Agent 协作平台',
        issuePrefix: 'CORE',
      });

    expect(updated.name).toBe('核心平台工程');
    expect(updated.description).toBe('多 Agent 协作平台');
    expect(updated.issuePrefix).toBe('CORE');
    expect(
      useSettingsStore
        .getState()
        .workspaces.find((ws) => ws.id === DEFAULT_WORKSPACE_ID)?.name
    ).toBe('核心平台工程');

    const invite = await useSettingsStore
      .getState()
      .createWorkspaceInvite('ws-design');
    expect(invite.code).toMatch(/^INV-/);
    expect(invite.workspaceId).toBe('ws-design');

    const joined = await useSettingsStore.getState().joinWorkspace(invite.code);
    expect(joined.workspace.id).toBe('ws-design');
    expect(
      useSettingsStore
        .getState()
        .workspaces.some((ws) => ws.id === joined.workspace.id)
    ).toBe(true);

    await expect(
      useSettingsStore.getState().joinWorkspace('   ')
    ).rejects.toThrow('Invite code is required');
  });

  it('manages auth status, account hydration, password changes, and PAT CRUD', async () => {
    setChatTransport(new MockChatTransport());

    expect(useSettingsStore.getState().authStatus).toBe('checking');
    expect(useSettingsStore.getState().authAccount).toBeNull();
    expect(useSettingsStore.getState().personalAccessTokens).toEqual([]);

    const payload = await useSettingsStore
      .getState()
      .loginWithPassword('lin@chatbot.local', 'password123');
    useSettingsStore.getState().setAuthStatus('authenticated');

    expect(useSettingsStore.getState().authStatus).toBe('authenticated');
    expect(useSettingsStore.getState().authAccount?.email).toBe(
      'lin@chatbot.local'
    );
    expect(payload.account.username).toBe('linshen');

    const created = await useSettingsStore
      .getState()
      .createPersonalAccessToken('MacBook Daemon', 30);
    expect(created.plainToken).toMatch(/^pat_mock_/);
    expect(useSettingsStore.getState().personalAccessTokens).toHaveLength(1);

    const listed = await useSettingsStore.getState().loadPersonalAccessTokens();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe('MacBook Daemon');

    await useSettingsStore
      .getState()
      .revokePersonalAccessToken(created.token.id);
    expect(
      useSettingsStore.getState().personalAccessTokens[0]?.revokedAt
    ).toBeTruthy();

    await useSettingsStore
      .getState()
      .changePassword('password123', 'updatedpass');
    await expect(
      useSettingsStore.getState().changePassword('wrongpass', 'anotherpass')
    ).rejects.toThrow();

    resetSettingsStore();
    expect(useSettingsStore.getState().authStatus).toBe('checking');
    expect(useSettingsStore.getState().authAccount).toBeNull();
    expect(useSettingsStore.getState().personalAccessTokens).toEqual([]);
  });

  it('loads daemon runtimes from transport, handles errors gracefully, and resets cleanly', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);

    expect(useSettingsStore.getState().daemonRuntimes).toEqual([]);
    expect(useSettingsStore.getState().daemonRuntimesLoading).toBe(false);

    const sampleRuntimes = [
      {
        runtimeId: 'rt-claude-1',
        agentId: 'agent-claude',
        platform: 'claude',
        daemonId: 'daemon-macbook-a1b2c3d4e5f6',
        online: true,
      },
      {
        runtimeId: 'rt-codex-1',
        agentId: 'agent-codex',
        platform: 'codex',
        daemonId: 'daemon-macbook-a1b2c3d4e5f6',
        online: true,
      },
    ];
    vi.spyOn(transport, 'listDaemonStatus').mockResolvedValueOnce(
      sampleRuntimes
    );

    const loaded = await useSettingsStore.getState().loadDaemonRuntimes();
    expect(loaded).toEqual(sampleRuntimes);
    expect(useSettingsStore.getState().daemonRuntimes).toEqual(sampleRuntimes);
    expect(useSettingsStore.getState().daemonRuntimesLoading).toBe(false);

    resetSettingsStore();
    expect(useSettingsStore.getState().daemonRuntimes).toEqual([]);
    expect(useSettingsStore.getState().daemonRuntimesLoading).toBe(false);

    vi.spyOn(transport, 'listDaemonStatus').mockRejectedValueOnce(
      new Error('network error')
    );
    const fallback = await useSettingsStore.getState().loadDaemonRuntimes();
    expect(fallback).toEqual([]);
    expect(useSettingsStore.getState().daemonRuntimes).toEqual([]);
    expect(useSettingsStore.getState().daemonRuntimesLoading).toBe(false);
  });

  it('removes another workspace member and removes workspace on self leave', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);

    useSettingsStore.getState().hydrateSettings({ currentUser: SELF_USER });
    useSettingsStore
      .getState()
      .hydrateWorkspaces(
        createInitialWorkspaces(),
        DEFAULT_WORKSPACE_ID,
        createInitialWorkspaceMembers()
      );

    const removeResult = await useSettingsStore
      .getState()
      .removeWorkspaceMember(DEFAULT_WORKSPACE_ID, 'human-suhang');
    expect(removeResult).toEqual({
      workspaceId: DEFAULT_WORKSPACE_ID,
      removedUserId: 'human-suhang',
      unmountedAgentIds: [],
    });
    expect(
      useSettingsStore
        .getState()
        .workspaceMembers.some((m) => m.userId === 'human-suhang')
    ).toBe(false);
    expect(
      useSettingsStore
        .getState()
        .workspaces.some((ws) => ws.id === DEFAULT_WORKSPACE_ID)
    ).toBe(true);

    // Self leave as non-owner 周云 removes the workspace from workspaces list
    const session = await transport.login('zhou@chatbot.local', 'password123');
    useSettingsStore
      .getState()
      .hydrateSettings({ currentUser: session.account.user });
    useSettingsStore
      .getState()
      .hydrateWorkspaces(
        await transport.listWorkspaces(),
        DEFAULT_WORKSPACE_ID,
        await transport.listWorkspaceMembers(DEFAULT_WORKSPACE_ID)
      );

    const leaveResult = await useSettingsStore
      .getState()
      .removeWorkspaceMember(DEFAULT_WORKSPACE_ID, session.account.user.id);
    expect(leaveResult.removedUserId).toBe(session.account.user.id);
    expect(
      useSettingsStore
        .getState()
        .workspaceMembers.some((m) => m.userId === session.account.user.id)
    ).toBe(false);
    expect(
      useSettingsStore
        .getState()
        .workspaces.some((ws) => ws.id === DEFAULT_WORKSPACE_ID)
    ).toBe(false);
  });

  it('rolls back updateSettings and updateUserProfile when transport rejects', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    try {
      useSettingsStore.getState().hydrateSettings({ currentUser: SELF_USER });
      const initialSettings = useSettingsStore.getState().settings;

      vi.spyOn(transport, 'updateUserSettings').mockRejectedValueOnce(
        new Error('settings save failed')
      );
      await useSettingsStore.getState().updateSettings({
        density: 'compact',
        soundEnabled: true,
      });
      expect(useSettingsStore.getState().settings).toEqual(initialSettings);

      vi.spyOn(transport, 'updateUserProfile').mockRejectedValueOnce(
        new Error('profile save failed')
      );
      await useSettingsStore.getState().updateUserProfile({
        name: '失败的新名字',
        intro: '失败的新简介',
      });
      expect(useSettingsStore.getState().currentUser).toEqual(SELF_USER);
      expect(emitted.at(-1)).toEqual({ type: 'user.updated', user: SELF_USER });
    } finally {
      errorSpy.mockRestore();
    }
  });
});
