import { describe, expect, it } from 'vitest';
import type { RealtimeEvent } from '@chatbot/shared-util-domain';
import { MockChatTransport } from './mock-chat-transport';

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for mock transport condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('MockChatTransport', () => {
  it('routes @mention messages to the targeted agent and streams reasoning + text deltas', async () => {
    const transport = new MockChatTransport({
      chunkDelayMs: 2,
      thinkingDelayMs: 5,
    });
    const events: RealtimeEvent[] = [];
    const unsubscribe = transport.subscribe((event) => events.push(event));

    await transport.sendMessage({
      groupId: 'grp-arch',
      text: '@Codex 请帮我检查 HeroUI v3 样式编译',
    });

    await waitFor(() =>
      events.some((event) => event.type === 'message.completed')
    );
    unsubscribe();

    const thinkingStart = events.find(
      (event) => event.type === 'agent.thinking' && event.thinking
    );
    expect(thinkingStart?.type === 'agent.thinking' && thinkingStart.agentId).toBe(
      'agent-codex'
    );

    const hasReasoningDelta = events.some(
      (event) => event.type === 'message.delta' && Boolean(event.reasoningDelta)
    );
    const hasTextDelta = events.some(
      (event) => event.type === 'message.delta' && Boolean(event.textDelta)
    );
    expect(hasReasoningDelta).toBe(true);
    expect(hasTextDelta).toBe(true);

    const messages = await transport.listMessages('grp-arch');
    const lastMessage = messages[messages.length - 1];
    expect(lastMessage?.sender.id).toBe('agent-codex');
    expect(lastMessage?.status).toBe('sent');
    expect(lastMessage?.text.length).toBeGreaterThan(20);
  });

  it('recalls a sent message and clears its visible content', async () => {
    const transport = new MockChatTransport({
      chunkDelayMs: 5,
      thinkingDelayMs: 20,
    });
    const sent = await transport.sendMessage({
      groupId: 'grp-workbench',
      text: '一条需要撤回的消息',
    });
    await transport.cancelActiveResponse('grp-workbench');
    await transport.recallMessage('grp-workbench', sent.seq);

    const messages = await transport.listMessages('grp-workbench');
    const recalled = messages.find((m) => m.seq === sent.seq);
    expect(recalled?.status).toBe('recalled');
    expect(recalled?.text).toBe('');
  });

  it('creates new groups and pairing codes cleanly', async () => {
    const transport = new MockChatTransport();
    const created = await transport.createGroup({
      name: '前端规范小组',
      topic: '审查组件封装',
      category: '研发架构',
      agentIds: ['agent-claude', 'agent-gemini'],
    });

    expect(created.name).toBe('前端规范小组');
    expect(created.category).toBe('研发架构');
    expect(created.members.filter((m) => m.kind === 'agent')).toHaveLength(2);

    const pairing = await transport.createPairingCode(created.id);
    expect(pairing.code).toMatch(/^\d{3}-\d{3}$/);
    expect(pairing.commandHint).toContain(created.id);
  });

  it('adds members idempotently and updates agent wake modes across groups', async () => {
    const transport = new MockChatTransport();
    const agents = await transport.listAvailableAgents();
    const kimi = agents.find((agent) => agent.id === 'agent-kimi');
    expect(kimi).toBeDefined();

    const updatedGroup = await transport.addMemberToGroup('grp-arch', kimi!);
    expect(updatedGroup.members.some((m) => m.id === 'agent-kimi')).toBe(true);

    // Adding the same member again is idempotent
    const secondAdd = await transport.addMemberToGroup('grp-arch', kimi!);
    expect(
      secondAdd.members.filter((m) => m.id === 'agent-kimi')
    ).toHaveLength(1);

    const pausedClaude = await transport.updateAgentWakeMode('agent-claude', {
      kind: 'paused',
    });
    expect(pausedClaude.wakeState).toBe('offline');
    expect(pausedClaude.wakeMode).toEqual({ kind: 'paused' });

    const groups = await transport.listGroups();
    const archClaude = groups
      .find((g) => g.id === 'grp-arch')
      ?.members.find((m) => m.id === 'agent-claude');
    expect(archClaude?.kind === 'agent' && archClaude.wakeState).toBe('offline');
  });

  it('filters groups/agents by scope and mounts/unmounts personal agents to team workspaces', async () => {
    const transport = new MockChatTransport();

    const allGroups = await transport.listGroups('all');
    const designGroups = await transport.listGroups('ws-design');
    expect(allGroups.length).toBeGreaterThan(designGroups.length);
    expect(designGroups.every((g) => g.workspaceId === 'ws-design')).toBe(true);

    const allAgents = await transport.listAvailableAgents('all');
    const designAgentsBefore = await transport.listAvailableAgents('ws-design');
    expect(allAgents.some((a) => a.id === 'agent-kimi')).toBe(true);
    expect(designAgentsBefore.some((a) => a.id === 'agent-kimi')).toBe(false);

    const mounted = await transport.mountAgentToWorkspace('ws-design', 'agent-kimi');
    expect(mounted.mountedWorkspaceIds).toContain('ws-design');

    const designAgentsAfter = await transport.listAvailableAgents('ws-design');
    expect(designAgentsAfter.some((a) => a.id === 'agent-kimi')).toBe(true);

    const unmounted = await transport.unmountAgentFromWorkspace('ws-design', 'agent-kimi');
    expect(unmounted.mountedWorkspaceIds).not.toContain('ws-design');
    // Unmounting never deletes the personal agent
    expect(
      (await transport.listAvailableAgents('all')).some((a) => a.id === 'agent-kimi')
    ).toBe(true);

    await expect(
      transport.mountAgentToWorkspace('ws-personal', 'agent-kimi')
    ).rejects.toThrow('个人空间不支持挂载组织 Agent');
  });
});
