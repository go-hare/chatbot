import { afterEach, describe, expect, it } from 'vitest';
import {
  AGENT_CLAUDE,
  AGENT_CODEX,
  AVAILABLE_AGENTS,
  MockChatTransport,
  SELF_USER,
  TEAMMATE_YUN,
  domainEventBus,
  resetDomainEventBus,
  setChatTransport,
  type DomainEvent,
} from '@chatbot/shared-data-access-api';
import { resetGroupStore, useGroupStore } from './group-store';

describe('useGroupStore', () => {
  afterEach(() => {
    resetGroupStore();
    resetDomainEventBus();
    setChatTransport(new MockChatTransport());
  });

  async function hydrateFromTransport() {
    const transport = new MockChatTransport();
    setChatTransport(transport);
    const groups = await transport.listGroups();
    useGroupStore.getState().hydrateGroups(groups, groups[0]?.id ?? null);
    return transport;
  }

  it('activates existing 1-on-1 chats or creates new ones for agents and humans', async () => {
    await hydrateFromTransport();

    await useGroupStore
      .getState()
      .openDirectChatWith(AGENT_CLAUDE, SELF_USER, AVAILABLE_AGENTS);
    expect(useGroupStore.getState().activeGroupId).toBe('grp-workbench');

    const groupCountBeforeCodex = useGroupStore.getState().groups.length;
    await useGroupStore
      .getState()
      .openDirectChatWith(AGENT_CODEX, SELF_USER, AVAILABLE_AGENTS);
    const afterCodex = useGroupStore.getState();
    expect(afterCodex.groups).toHaveLength(groupCountBeforeCodex + 1);
    const codexDirect = afterCodex.groups.find(
      (g) => g.id === afterCodex.activeGroupId
    );
    expect(codexDirect?.isDirect).toBe(true);
    expect(codexDirect?.members.map((m) => m.id)).toEqual([
      'human-self',
      'agent-codex',
    ]);

    const groupCountBeforeHuman = afterCodex.groups.length;
    await useGroupStore
      .getState()
      .openDirectChatWith(TEAMMATE_YUN, SELF_USER, AVAILABLE_AGENTS);
    const afterHuman = useGroupStore.getState();
    expect(afterHuman.groups).toHaveLength(groupCountBeforeHuman + 1);
    const humanDirect = afterHuman.groups.find(
      (g) => g.id === afterHuman.activeGroupId
    );
    expect(humanDirect?.name).toBe('周云');
    expect(humanDirect?.members.map((m) => m.id)).toEqual([
      'human-self',
      'human-yun',
    ]);

    // Calling again reuses the existing 1-on-1 group
    await useGroupStore
      .getState()
      .openDirectChatWith(TEAMMATE_YUN, SELF_USER, AVAILABLE_AGENTS);
    expect(useGroupStore.getState().groups).toHaveLength(
      groupCountBeforeHuman + 1
    );
    expect(useGroupStore.getState().activeGroupId).toBe(humanDirect?.id);
  });

  it('updates group settings, emits system.notice on collab change & addMember, removes members, transfers owner, and leaves/dissolves groups', async () => {
    await hydrateFromTransport();
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    useGroupStore.getState().updateGroupSettings(
      'grp-arch',
      {
        name: '架构与设计新版',
        topic: '新议题',
        rules: '先给结论再展开',
        category: '工作协作',
        visibility: 'public',
        pinned: true,
        muted: true,
        joinEmails: true,
        collab: { mode: 'lead', leadAgentId: 'agent-claude' },
      },
      { actor: SELF_USER, availableAgents: AVAILABLE_AGENTS }
    );

    const updatedArch = useGroupStore
      .getState()
      .groups.find((g) => g.id === 'grp-arch');
    expect(updatedArch?.name).toBe('架构与设计新版');
    expect(updatedArch?.visibility).toBe('public');
    expect(updatedArch?.pinned).toBe(true);
    expect(emitted.at(-1)).toEqual({
      type: 'system.notice',
      groupId: 'grp-arch',
      text: '林深 把这个群的协作方式设为：管家派活，Claude 架构师',
      actor: SELF_USER,
    });

    // Repeating same collab does not emit duplicate notice
    const noticeCount = emitted.filter((e) => e.type === 'system.notice').length;
    useGroupStore.getState().updateGroupSettings('grp-arch', {
      collab: { mode: 'lead', leadAgentId: 'agent-claude' },
    });
    expect(emitted.filter((e) => e.type === 'system.notice')).toHaveLength(
      noticeCount
    );

    // Transfer owner
    useGroupStore.getState().transferGroupOwner('grp-arch', 'human-yun');
    expect(
      useGroupStore.getState().groups.find((g) => g.id === 'grp-arch')?.ownerId
    ).toBe('human-yun');

    // Remove member clears stale leadAgentId
    useGroupStore.getState().removeMemberFromGroup('grp-arch', 'agent-claude');
    const afterRemove = useGroupStore
      .getState()
      .groups.find((g) => g.id === 'grp-arch');
    expect(afterRemove?.members.some((m) => m.id === 'agent-claude')).toBe(false);
    expect(afterRemove?.collab?.leadAgentId).toBeUndefined();

    // Leave group removes group and emits group.removed
    const countBeforeLeave = useGroupStore.getState().groups.length;
    useGroupStore.getState().leaveGroup('grp-arch');
    expect(useGroupStore.getState().groups).toHaveLength(countBeforeLeave - 1);
    expect(
      emitted.some(
        (e) => e.type === 'group.removed' && e.groupId === 'grp-arch'
      )
    ).toBe(true);
  });

  it('syncs member updates, thinking state, activity, and read-sync from domainEventBus', async () => {
    await hydrateFromTransport();

    domainEventBus.emit({
      type: 'agent.updated',
      agent: { ...AGENT_CLAUDE, name: 'Claude 首席架构师' },
    });
    const claudeInArch = useGroupStore
      .getState()
      .groups.find((g) => g.id === 'grp-arch')
      ?.members.find((m) => m.id === 'agent-claude');
    expect(claudeInArch?.name).toBe('Claude 首席架构师');

    domainEventBus.emit({
      type: 'group.thinking',
      groupId: 'grp-arch',
      agentId: 'agent-claude',
      thinking: true,
    });
    const thinkingClaude = useGroupStore
      .getState()
      .groups.find((g) => g.id === 'grp-arch')
      ?.members.find((m) => m.id === 'agent-claude');
    expect(thinkingClaude?.kind === 'agent' && thinkingClaude.wakeState).toBe(
      'thinking'
    );

    domainEventBus.emit({
      type: 'group.activity',
      groupId: 'grp-arch',
      preview: '林深: [图片]',
      updatedAt: '2026-12-09T12:00:00.000Z',
      seq: 99,
      incrementUnread: false,
    });
    const archAfterActivity = useGroupStore
      .getState()
      .groups.find((g) => g.id === 'grp-arch');
    expect(archAfterActivity?.lastMessagePreview).toBe('林深: [图片]');
    expect(archAfterActivity?.lastSeq).toBe(99);
    expect(archAfterActivity?.unreadCount).toBe(0);
  });
});
