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
    const transport = new MockChatTransport();
    setChatTransport(transport);
    const updateAgentSpy = vi.spyOn(transport, 'updateAgent');
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    useAgentStore.getState().hydrateAgents(AVAILABLE_AGENTS);

    await useAgentStore.getState().updateAgentProfile('agent-claude', {
      name: 'Claude 首席架构师',
      avatar: 'data:image/png;base64,TEST',
      intro: '新的架构简介',
      acceptFriendRequests: false,
    });

    expect(updateAgentSpy).toHaveBeenCalledWith('agent-claude', {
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
    expect(
      (await transport.listAvailableAgents()).find(
        (a) => a.id === 'agent-claude'
      )?.name
    ).toBe('Claude 首席架构师');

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

    const created = await useAgentStore.getState().createAgent({
      name: 'Claude 前端评审',
      platform: 'claude',
      runtimeId: 'rt-claude-1',
      intro: '专注性能审查',
      groupId: 'grp-arch',
    });
    expect(created.name).toBe('Claude 前端评审');
    expect(created.wakeState).toBe('online');
    expect(
      useAgentStore
        .getState()
        .availableAgents.some((agent) => agent.id === created.id)
    ).toBe(true);
    expect(emitted.filter((event) => event.type === 'agent.updated')).toHaveLength(4);

    const runtimes = await useAgentStore.getState().loadAvailableRuntimes();
    expect(Array.isArray(runtimes)).toBe(true);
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

  it('rolls back updateAgentProfile and emits restored agent.updated when transport rejects', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    try {
      useAgentStore.getState().hydrateAgents(AVAILABLE_AGENTS);
      const originalClaude = useAgentStore
        .getState()
        .availableAgents.find((a) => a.id === 'agent-claude');
      expect(originalClaude).toBeDefined();
      if (!originalClaude) {
        return;
      }

      vi.spyOn(transport, 'updateAgent').mockRejectedValueOnce(
        new Error('agent profile rejected')
      );

      await useAgentStore.getState().updateAgentProfile('agent-claude', {
        name: '被拒绝的新名称',
        intro: '被拒绝的新简介',
      });

      const afterRollback = useAgentStore
        .getState()
        .availableAgents.find((a) => a.id === 'agent-claude');
      expect(afterRollback).toEqual(originalClaude);
      expect(emitted.at(-1)).toEqual({
        type: 'agent.updated',
        agent: originalClaude,
      });
    } finally {
      errorSpy.mockRestore();
    }
  });
});
