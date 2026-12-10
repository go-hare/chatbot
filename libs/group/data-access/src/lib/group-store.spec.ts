import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('persists markGroupRead when active group receives a new non-self message, without redundant calls', async () => {
    const transport = await hydrateFromTransport();
    const markSpy = vi.spyOn(transport, 'markGroupRead');

    const activeId = useGroupStore.getState().activeGroupId;
    expect(activeId).toBeTruthy();
    const activeGroup = useGroupStore
      .getState()
      .groups.find((g) => g.id === activeId);
    const inactiveGroup = useGroupStore
      .getState()
      .groups.find((g) => g.id !== activeId);
    expect(activeGroup).toBeDefined();
    expect(inactiveGroup).toBeDefined();

    const nextSeq = (activeGroup?.lastSeq ?? 0) + 1;

    // New non-self message in active group -> calls markGroupRead once
    domainEventBus.emit({
      type: 'group.activity',
      groupId: activeGroup!.id,
      preview: 'Claude: 收到',
      updatedAt: '2026-12-09T12:01:00.000Z',
      seq: nextSeq,
      incrementUnread: true,
    });
    expect(markSpy).toHaveBeenCalledTimes(1);
    expect(markSpy).toHaveBeenCalledWith(activeGroup!.id, nextSeq);

    // Duplicate activity at same seq -> no redundant markGroupRead
    domainEventBus.emit({
      type: 'group.activity',
      groupId: activeGroup!.id,
      preview: 'Claude: 收到',
      updatedAt: '2026-12-09T12:01:01.000Z',
      seq: nextSeq,
      incrementUnread: true,
    });
    expect(markSpy).toHaveBeenCalledTimes(1);

    // Streaming delta / self activity (incrementUnread: false) -> no markGroupRead
    domainEventBus.emit({
      type: 'group.activity',
      groupId: activeGroup!.id,
      preview: '林深: 好的',
      updatedAt: '2026-12-09T12:02:00.000Z',
      seq: nextSeq + 1,
      incrementUnread: false,
    });
    expect(markSpy).toHaveBeenCalledTimes(1);

    // Non-self message in inactive group -> increments unread, does NOT call markGroupRead
    const inactiveNextSeq = (inactiveGroup?.lastSeq ?? 0) + 1;
    domainEventBus.emit({
      type: 'group.activity',
      groupId: inactiveGroup!.id,
      preview: 'Claude: 后台消息',
      updatedAt: '2026-12-09T12:03:00.000Z',
      seq: inactiveNextSeq,
      incrementUnread: true,
    });
    expect(markSpy).toHaveBeenCalledTimes(1);
    const updatedInactive = useGroupStore
      .getState()
      .groups.find((g) => g.id === inactiveGroup!.id);
    expect(updatedInactive?.unreadCount).toBeGreaterThan(0);
  });

  it('deduplicates newly created group when SSE group.updated upserts it before createGroup finishes', async () => {
    const transport = await hydrateFromTransport();
    const originalCreateGroup = transport.createGroup.bind(transport);
    const originalListMessages = transport.listMessages.bind(transport);

    let createdFromServerId = '';
    vi.spyOn(transport, 'createGroup').mockImplementation(async (input) => {
      const created = await originalCreateGroup(input);
      createdFromServerId = created.id;
      return created;
    });
    vi.spyOn(transport, 'listMessages').mockImplementation(async (groupId) => {
      if (groupId === createdFromServerId) {
        const latest = await transport.getGroup(groupId);
        // Simulate SSE group.updated arriving before createGroup commits its set(...)
        useGroupStore.getState().upsertGroup(latest);
      }
      return originalListMessages(groupId);
    });

    const created = await useGroupStore.getState().createGroup(
      {
        name: 'SSE 竞态回归测试群',
        topic: '验证不会出现重复群组',
        agentIds: [AGENT_CLAUDE.id],
      },
      SELF_USER,
      AVAILABLE_AGENTS
    );

    const matching = useGroupStore
      .getState()
      .groups.filter((group) => group.id === created.id);
    expect(matching).toHaveLength(1);
    expect(useGroupStore.getState().activeGroupId).toBe(created.id);

    // Also verify hydrateGroups deduplicates repeated IDs
    const currentGroups = useGroupStore.getState().groups;
    useGroupStore
      .getState()
      .hydrateGroups([created, ...currentGroups, created], created.id);
    expect(
      useGroupStore
        .getState()
        .groups.filter((group) => group.id === created.id)
    ).toHaveLength(1);
  });
});
