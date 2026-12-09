import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AVAILABLE_AGENTS,
  MockChatTransport,
  domainEventBus,
  resetDomainEventBus,
  setChatTransport,
  type DomainEvent,
} from '@chatbot/shared-data-access-api';
import { resetAgentStore, useAgentStore } from './agent-store';

describe('useAgentStore', () => {
  afterEach(() => {
    resetAgentStore();
    resetDomainEventBus();
    setChatTransport(new MockChatTransport());
  });

  it('updates agent profile, platform, and wake mode while emitting agent.updated events', async () => {
    setChatTransport(new MockChatTransport());
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    useAgentStore.getState().hydrateAgents(AVAILABLE_AGENTS);

    useAgentStore.getState().updateAgentProfile('agent-claude', {
      name: 'Claude 首席架构师',
      avatar: 'data:image/png;base64,TEST',
      intro: '新的架构简介',
      acceptFriendRequests: false,
    });

    const afterProfile = useAgentStore
      .getState()
      .availableAgents.find((a) => a.id === 'agent-claude');
    expect(afterProfile?.name).toBe('Claude 首席架构师');
    expect(afterProfile?.avatar).toBe('data:image/png;base64,TEST');
    expect(afterProfile?.intro).toBe('新的架构简介');
    expect(afterProfile?.acceptFriendRequests).toBe(false);

    useAgentStore.getState().updateAgentPlatform('agent-claude', 'kimi', 'Kimi');
    const afterPlatform = useAgentStore
      .getState()
      .availableAgents.find((a) => a.id === 'agent-claude');
    expect(afterPlatform?.platform).toBe('kimi');
    expect(afterPlatform?.badge).toBe('Kimi');

    await useAgentStore
      .getState()
      .updateAgentWakeMode('agent-claude', { kind: 'checkin', intervalMinutes: 30 });
    const afterWake = useAgentStore
      .getState()
      .availableAgents.find((a) => a.id === 'agent-claude');
    expect(afterWake?.wakeMode).toEqual({ kind: 'checkin', intervalMinutes: 30 });
    expect(afterWake?.wakeState).toBe('fallback');
    // Profile edits preserved across wake mode update
    expect(afterWake?.name).toBe('Claude 首席架构师');

    expect(emitted.filter((event) => event.type === 'agent.updated')).toHaveLength(3);

    const code = await useAgentStore.getState().createPairingCode('grp-arch');
    expect(code.code).toMatch(/^\d{3}-\d{3}$/);
  });

  it('mounts and unmounts personal agents to team workspaces without deleting them', async () => {
    setChatTransport(new MockChatTransport());
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    useAgentStore.getState().hydrateAgents(AVAILABLE_AGENTS);

    const mounted = await useAgentStore
      .getState()
      .mountAgentToWorkspace('ws-design', 'agent-kimi');
    expect(mounted.mountedWorkspaceIds).toContain('ws-design');
    expect(
      useAgentStore
        .getState()
        .availableAgents.find((a) => a.id === 'agent-kimi')
        ?.mountedWorkspaceIds
    ).toContain('ws-design');

    const unmounted = await useAgentStore
      .getState()
      .unmountAgentFromWorkspace('ws-design', 'agent-kimi');
    expect(unmounted.mountedWorkspaceIds).not.toContain('ws-design');
    expect(
      useAgentStore
        .getState()
        .availableAgents.some((a) => a.id === 'agent-kimi')
    ).toBe(true);

    expect(emitted.filter((e) => e.type === 'agent.updated')).toHaveLength(2);
  });

  it('refreshes live daemon runtimes and creates daemon pairing PATs via transport', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);
    vi.spyOn(transport, 'listDaemonStatus').mockResolvedValue([
      {
        runtimeId: 'rt-claude',
        agentId: 'agent-claude',
        platform: 'claude',
        daemonId: 'daemon-local',
        online: true,
      },
    ]);

    const runtimes = await useAgentStore.getState().refreshDaemonStatus();
    expect(runtimes).toHaveLength(1);
    expect(useAgentStore.getState().daemonStatusLoaded).toBe(true);
    expect(useAgentStore.getState().daemonRuntimes[0]?.platform).toBe('claude');

    const created = await useAgentStore
      .getState()
      .createDaemonPairingToken('Daemon - Claude Code');
    expect(created.token.name).toBe('Daemon - Claude Code');
    expect(created.plainToken).toMatch(/^pat_/);
  });
});
