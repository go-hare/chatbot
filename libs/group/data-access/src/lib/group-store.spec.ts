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
import {
  HIDDEN_GROUPS_STORAGE_KEY,
  MANUAL_UNREAD_GROUPS_STORAGE_KEY,
  computeTotalUnread,
  resetGroupStore,
  useGroupStore,
} from './group-store';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('useGroupStore', () => {
  afterEach(() => {
    resetGroupStore();
    vi.unstubAllGlobals();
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

  it('ignores task-bound 2-member chats and creates a dedicated non-issue direct chat', async () => {
    await hydrateFromTransport();

    useGroupStore.getState().upsertGroup({
      id: 'grp-task-3',
      name: '单聊任务：[TASK-3]',
      topic: '处理 TASK-3',
      category: '任务',
      unreadCount: 0,
      lastSeq: 1,
      readSeq: 1,
      members: [SELF_USER, AGENT_CODEX],
      updatedAt: '2026-12-10T12:00:00.000Z',
      issueId: 'issue-task-3',
      issueIdentifier: 'TASK-3',
    });

    const countBefore = useGroupStore.getState().groups.length;
    await useGroupStore
      .getState()
      .openDirectChatWith(AGENT_CODEX, SELF_USER, AVAILABLE_AGENTS);

    const stateAfter = useGroupStore.getState();
    expect(stateAfter.activeGroupId).not.toBe('grp-task-3');
    expect(stateAfter.groups).toHaveLength(countBefore + 1);

    const directGroup = stateAfter.groups.find(
      (g) => g.id === stateAfter.activeGroupId
    );
    expect(directGroup?.issueId).toBeUndefined();
    expect(directGroup?.isDirect).toBe(true);
    expect(directGroup?.members.map((m) => m.id)).toEqual([
      SELF_USER.id,
      AGENT_CODEX.id,
    ]);

    // Reopening reuses the newly created non-issue direct chat, not the task chat
    await useGroupStore
      .getState()
      .openDirectChatWith(AGENT_CODEX, SELF_USER, AVAILABLE_AGENTS);
    expect(useGroupStore.getState().groups).toHaveLength(countBefore + 1);
    expect(useGroupStore.getState().activeGroupId).toBe(directGroup?.id);
  });

  it('unhides and selects an existing non-issue direct chat when previously hidden', async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    await hydrateFromTransport();

    const countBefore = useGroupStore.getState().groups.length;
    useGroupStore.getState().hideGroupFromList('grp-workbench');
    expect(useGroupStore.getState().hiddenGroupIds).toContain('grp-workbench');
    expect(useGroupStore.getState().activeGroupId).not.toBe('grp-workbench');

    await useGroupStore
      .getState()
      .openDirectChatWith(AGENT_CLAUDE, SELF_USER, AVAILABLE_AGENTS);

    expect(useGroupStore.getState().activeGroupId).toBe('grp-workbench');
    expect(useGroupStore.getState().hiddenGroupIds).not.toContain(
      'grp-workbench'
    );
    expect(storage.getItem(HIDDEN_GROUPS_STORAGE_KEY)).toBe(JSON.stringify([]));
    expect(useGroupStore.getState().groups).toHaveLength(countBefore);
  });

  it('deduplicates concurrent openDirectChatWith calls for the same target and cleans up after failure', async () => {
    const transport = await hydrateFromTransport();
    const originalCreateGroup = transport.createGroup.bind(transport);

    let releaseCreateGroup!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseCreateGroup = resolve;
    });

    const createGroupSpy = vi
      .spyOn(transport, 'createGroup')
      .mockImplementation(async (input) => {
        await gate;
        return originalCreateGroup(input);
      });

    const countBefore = useGroupStore.getState().groups.length;
    const first = useGroupStore
      .getState()
      .openDirectChatWith(AGENT_CODEX, SELF_USER, AVAILABLE_AGENTS);
    const second = useGroupStore
      .getState()
      .openDirectChatWith(AGENT_CODEX, SELF_USER, AVAILABLE_AGENTS);

    expect(createGroupSpy).toHaveBeenCalledTimes(1);

    releaseCreateGroup();
    await Promise.all([first, second]);

    expect(createGroupSpy).toHaveBeenCalledTimes(1);
    const stateAfter = useGroupStore.getState();
    expect(stateAfter.groups).toHaveLength(countBefore + 1);
    const codexDirectChats = stateAfter.groups.filter(
      (group) =>
        !group.issueId &&
        group.members.length === 2 &&
        group.members.some((member) => member.id === AGENT_CODEX.id)
    );
    expect(codexDirectChats).toHaveLength(1);
    expect(stateAfter.activeGroupId).toBe(codexDirectChats[0]?.id);

    // Failed createGroup cleans up in-flight entry so a later call retries cleanly
    createGroupSpy.mockRejectedValueOnce(new Error('network timeout'));
    await expect(
      useGroupStore
        .getState()
        .openDirectChatWith(TEAMMATE_YUN, SELF_USER, AVAILABLE_AGENTS)
    ).rejects.toThrow('network timeout');

    createGroupSpy.mockImplementationOnce((input) => originalCreateGroup(input));
    await useGroupStore
      .getState()
      .openDirectChatWith(TEAMMATE_YUN, SELF_USER, AVAILABLE_AGENTS);
    const yunDirectChats = useGroupStore
      .getState()
      .groups.filter(
        (group) =>
          !group.issueId &&
          group.members.length === 2 &&
          group.members.some((member) => member.id === TEAMMATE_YUN.id)
      );
    expect(yunDirectChats).toHaveLength(1);
  });

  it('updates group settings, emits system.notice on collab change & addMember, removes members, transfers owner, and leaves/dissolves groups', async () => {
    const transport = await hydrateFromTransport();
    const updateGroupSpy = vi.spyOn(transport, 'updateGroup');
    const removeMemberSpy = vi.spyOn(transport, 'removeGroupMember');
    const dissolveGroupSpy = vi.spyOn(transport, 'dissolveGroup');
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    await useGroupStore.getState().updateGroupSettings(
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

    expect(updateGroupSpy).toHaveBeenCalledWith('grp-arch', {
      name: '架构与设计新版',
      topic: '新议题',
      rules: '先给结论再展开',
      category: '工作协作',
      visibility: 'public',
      pinned: true,
      muted: true,
      joinEmails: true,
      collab: { mode: 'lead', leadAgentId: 'agent-claude' },
    });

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
    await useGroupStore.getState().updateGroupSettings('grp-arch', {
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

    // Remove member calls transport.removeGroupMember and clears stale leadAgentId
    await useGroupStore
      .getState()
      .removeMemberFromGroup('grp-arch', 'agent-claude');
    expect(removeMemberSpy).toHaveBeenCalledWith('grp-arch', 'agent-claude');
    const afterRemove = useGroupStore
      .getState()
      .groups.find((g) => g.id === 'grp-arch');
    expect(afterRemove?.members.some((m) => m.id === 'agent-claude')).toBe(false);
    expect(afterRemove?.collab?.leadAgentId).toBeUndefined();

    // Leave group calls removeGroupMember for self, removes group, and emits group.removed
    const countBeforeLeave = useGroupStore.getState().groups.length;
    await useGroupStore.getState().leaveGroup('grp-arch');
    expect(removeMemberSpy).toHaveBeenCalledWith('grp-arch', SELF_USER.id);
    expect(dissolveGroupSpy).not.toHaveBeenCalled();
    expect(useGroupStore.getState().groups).toHaveLength(countBeforeLeave - 1);
    expect(
      emitted.some(
        (e) => e.type === 'group.removed' && e.groupId === 'grp-arch'
      )
    ).toBe(true);

    // Dissolve group calls transport.dissolveGroup (not removeGroupMember), removes group, and emits group.removed
    const groupToDissolve = useGroupStore.getState().groups[0]!;
    removeMemberSpy.mockClear();
    const countBeforeDissolve = useGroupStore.getState().groups.length;
    await useGroupStore.getState().dissolveGroup(groupToDissolve.id);
    expect(dissolveGroupSpy).toHaveBeenCalledWith(groupToDissolve.id);
    expect(removeMemberSpy).not.toHaveBeenCalled();
    expect(useGroupStore.getState().groups).toHaveLength(
      countBeforeDissolve - 1
    );
    expect(
      emitted.some(
        (e) => e.type === 'group.removed' && e.groupId === groupToDissolve.id
      )
    ).toBe(true);
    const remainingPersisted = await transport.listGroups();
    expect(
      remainingPersisted.some((g) => g.id === groupToDissolve.id)
    ).toBe(false);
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

  it('hides groups from list, switches active group, persists preference, and auto-unhides on new activity or selection', async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    await hydrateFromTransport();
    const initialGroups = useGroupStore.getState().groups;
    expect(initialGroups.length).toBeGreaterThanOrEqual(2);

    const firstGroup = initialGroups[0]!;
    const secondGroup = initialGroups[1]!;

    expect(useGroupStore.getState().activeGroupId).toBe(firstGroup.id);

    // Hiding active group switches activeGroupId to next visible group
    useGroupStore.getState().hideGroupFromList(firstGroup.id);
    expect(useGroupStore.getState().hiddenGroupIds).toEqual([firstGroup.id]);
    expect(useGroupStore.getState().activeGroupId).toBe(secondGroup.id);
    expect(storage.getItem(HIDDEN_GROUPS_STORAGE_KEY)).toBe(
      JSON.stringify([firstGroup.id])
    );

    // Explicit unhide restores visibility
    useGroupStore.getState().unhideGroupInList(firstGroup.id);
    expect(useGroupStore.getState().hiddenGroupIds).toEqual([]);

    // Re-hide firstGroup, then deliver a new message via group.activity -> auto-unhides
    useGroupStore.getState().hideGroupFromList(firstGroup.id);
    expect(useGroupStore.getState().hiddenGroupIds).toContain(firstGroup.id);

    domainEventBus.emit({
      type: 'group.activity',
      groupId: firstGroup.id,
      preview: 'Claude: 有新进展',
      updatedAt: '2026-12-10T10:00:00.000Z',
      seq: firstGroup.lastSeq + 1,
      incrementUnread: true,
    });
    expect(useGroupStore.getState().hiddenGroupIds).not.toContain(firstGroup.id);

    // Hide again, then selectGroup -> auto-unhides
    useGroupStore.getState().hideGroupFromList(firstGroup.id);
    expect(useGroupStore.getState().hiddenGroupIds).toContain(firstGroup.id);
    await useGroupStore.getState().selectGroup(firstGroup.id);
    expect(useGroupStore.getState().hiddenGroupIds).not.toContain(firstGroup.id);
    expect(useGroupStore.getState().activeGroupId).toBe(firstGroup.id);
  });

  it('supports manual unread toggling, badge calculation, markGroupAsRead transport sync, and auto-clear on selectGroup', async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    const transport = await hydrateFromTransport();
    const markSpy = vi.spyOn(transport, 'markGroupRead');
    const groups = useGroupStore.getState().groups;
    const readGroup = groups.find((g) => g.unreadCount === 0) ?? groups[0]!;

    // Ensure group starts with 0 unread
    if (readGroup.unreadCount > 0) {
      await useGroupStore.getState().markGroupAsRead(readGroup.id);
      markSpy.mockClear();
    }

    const baseUnread = computeTotalUnread(useGroupStore.getState().groups);

    // Mark as unread adds to manualUnreadGroupIds and increments badge count by 1
    useGroupStore.getState().markGroupAsUnread(readGroup.id);
    expect(useGroupStore.getState().manualUnreadGroupIds).toContain(
      readGroup.id
    );
    expect(storage.getItem(MANUAL_UNREAD_GROUPS_STORAGE_KEY)).toBe(
      JSON.stringify([readGroup.id])
    );
    expect(
      computeTotalUnread(
        useGroupStore.getState().groups,
        useGroupStore.getState().manualUnreadGroupIds,
        useGroupStore.getState().hiddenGroupIds
      )
    ).toBe(baseUnread + 1);

    // Selecting the group automatically clears manual unread
    await useGroupStore.getState().selectGroup(readGroup.id);
    expect(useGroupStore.getState().manualUnreadGroupIds).not.toContain(
      readGroup.id
    );

    // Re-mark manual unread and clear via markGroupAsRead (no transport call needed when unreadCount === 0)
    useGroupStore.getState().markGroupAsUnread(readGroup.id);
    await useGroupStore.getState().markGroupAsRead(readGroup.id);
    expect(useGroupStore.getState().manualUnreadGroupIds).not.toContain(
      readGroup.id
    );
    expect(markSpy).not.toHaveBeenCalled();

    // When a group has server unreadCount > 0, markGroupAsRead calls transport.markGroupRead
    const inactiveGroup = useGroupStore
      .getState()
      .groups.find((g) => g.id !== useGroupStore.getState().activeGroupId)!;
    const nextSeq = inactiveGroup.lastSeq + 2;
    domainEventBus.emit({
      type: 'group.activity',
      groupId: inactiveGroup.id,
      preview: 'Claude: 未读消息',
      updatedAt: '2026-12-10T10:05:00.000Z',
      seq: nextSeq,
      incrementUnread: true,
    });
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === inactiveGroup.id)?.unreadCount
    ).toBeGreaterThan(0);

    await useGroupStore.getState().markGroupAsRead(inactiveGroup.id);
    expect(markSpy).toHaveBeenCalledWith(inactiveGroup.id, nextSeq);
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === inactiveGroup.id)?.unreadCount
    ).toBe(0);

    // Leaving a group clears any stale hidden/manual-unread entry
    useGroupStore.getState().markGroupAsUnread(inactiveGroup.id);
    useGroupStore.getState().hideGroupFromList(inactiveGroup.id);
    await useGroupStore.getState().leaveGroup(inactiveGroup.id);
    expect(useGroupStore.getState().hiddenGroupIds).not.toContain(
      inactiveGroup.id
    );
    expect(useGroupStore.getState().manualUnreadGroupIds).not.toContain(
      inactiveGroup.id
    );
  });

  it('excludes muted groups from computeTotalUnread for both unreadCount and manualUnreadGroupIds', () => {
    const groups = [
      {
        id: 'grp-unmuted',
        name: '普通群',
        topic: '',
        unreadCount: 3,
        lastSeq: 5,
        readSeq: 2,
        members: [SELF_USER],
        muted: false,
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
      {
        id: 'grp-muted-unread',
        name: '免打扰未读群',
        topic: '',
        unreadCount: 7,
        lastSeq: 10,
        readSeq: 3,
        members: [SELF_USER],
        muted: true,
        updatedAt: '2026-12-10T10:01:00.000Z',
      },
      {
        id: 'grp-muted-manual',
        name: '免打扰手动未读群',
        topic: '',
        unreadCount: 0,
        lastSeq: 4,
        readSeq: 4,
        members: [SELF_USER],
        muted: true,
        updatedAt: '2026-12-10T10:02:00.000Z',
      },
      {
        id: 'grp-unmuted-manual',
        name: '普通手动未读群',
        topic: '',
        unreadCount: 0,
        lastSeq: 4,
        readSeq: 4,
        members: [SELF_USER],
        muted: false,
        updatedAt: '2026-12-10T10:03:00.000Z',
      },
    ];

    expect(
      computeTotalUnread(
        groups,
        ['grp-muted-manual', 'grp-unmuted-manual'],
        []
      )
    ).toBe(4);
  });

  it('selectGroup calls markGroupRead when prevReadSeq lags behind lastSeq even if unreadCount is 0', async () => {
    const transport = await hydrateFromTransport();
    const markSpy = vi.spyOn(transport, 'markGroupRead');

    useGroupStore.getState().upsertGroup({
      id: 'grp-stale-readseq',
      name: '已读进度滞后群',
      topic: '',
      unreadCount: 0,
      lastSeq: 8,
      readSeq: 5,
      members: [SELF_USER, TEAMMATE_YUN],
      updatedAt: '2026-12-11T06:00:00.000Z',
    });

    useGroupStore.getState().upsertGroup({
      id: 'grp-empty',
      name: '空群',
      topic: '',
      unreadCount: 0,
      lastSeq: 0,
      readSeq: 0,
      members: [SELF_USER, TEAMMATE_YUN],
      updatedAt: '2026-12-11T06:00:00.000Z',
    });

    await useGroupStore.getState().selectGroup('grp-stale-readseq');
    expect(markSpy).toHaveBeenCalledTimes(1);
    expect(markSpy).toHaveBeenCalledWith('grp-stale-readseq', 8);
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === 'grp-stale-readseq')?.readSeq
    ).toBe(8);

    // Selecting an already caught-up or empty group does not call markGroupRead
    markSpy.mockClear();
    await useGroupStore.getState().selectGroup('grp-stale-readseq');
    await useGroupStore.getState().selectGroup('grp-empty');
    expect(markSpy).not.toHaveBeenCalled();
  });

  it('preserves unreadCount on group.activity delta/completed/system events with markRead: false and only marks read when markRead: true', async () => {
    await hydrateFromTransport();
    const activeId = useGroupStore.getState().activeGroupId;
    const inactiveGroup = useGroupStore
      .getState()
      .groups.find((g) => g.id !== activeId);
    expect(inactiveGroup).toBeDefined();
    if (!inactiveGroup) {
      return;
    }

    const baseSeq = inactiveGroup.lastSeq;

    // Peer starts streaming reply -> unreadCount increments
    domainEventBus.emit({
      type: 'group.activity',
      groupId: inactiveGroup.id,
      preview: 'Claude: ...',
      updatedAt: '2026-12-11T07:00:00.000Z',
      seq: baseSeq + 1,
      incrementUnread: true,
      markRead: false,
    });
    const unreadAfterCreate = useGroupStore
      .getState()
      .groups.find((g) => g.id === inactiveGroup.id)?.unreadCount;
    expect(unreadAfterCreate).toBeGreaterThan(0);

    // Streaming delta & completed emit incrementUnread: false, markRead: false -> MUST NOT wipe unreadCount
    domainEventBus.emit({
      type: 'group.activity',
      groupId: inactiveGroup.id,
      preview: 'Claude: 完整回复',
      updatedAt: '2026-12-11T07:00:05.000Z',
      seq: baseSeq + 1,
      incrementUnread: false,
      markRead: false,
    });
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === inactiveGroup.id)?.unreadCount
    ).toBe(unreadAfterCreate);

    // Self message emits markRead: true -> clears unreadCount
    domainEventBus.emit({
      type: 'group.activity',
      groupId: inactiveGroup.id,
      preview: '林深: 收到',
      updatedAt: '2026-12-11T07:01:00.000Z',
      seq: baseSeq + 2,
      incrementUnread: false,
      markRead: true,
    });
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === inactiveGroup.id)?.unreadCount
    ).toBe(0);
  });

  it('catches markGroupRead network errors inside selectGroup without unhandled rejection', async () => {
    const transport = await hydrateFromTransport();
    vi.spyOn(transport, 'markGroupRead').mockRejectedValueOnce(
      new Error('network down')
    );

    useGroupStore.getState().upsertGroup({
      id: 'grp-net-fail',
      name: '断网群',
      topic: '',
      unreadCount: 2,
      lastSeq: 10,
      readSeq: 8,
      members: [SELF_USER, TEAMMATE_YUN],
      updatedAt: '2026-12-11T07:02:00.000Z',
    });

    await expect(
      useGroupStore.getState().selectGroup('grp-net-fail')
    ).resolves.toBeUndefined();
    expect(useGroupStore.getState().activeGroupId).toBe('grp-net-fail');
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === 'grp-net-fail')?.readSeq
    ).toBe(8);
  });

  it('rolls back updateGroupSettings, removeMemberFromGroup, leaveGroup, and dissolveGroup on transport failure', async () => {
    const transport = await hydrateFromTransport();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    try {
      const archBefore = useGroupStore
        .getState()
        .groups.find((g) => g.id === 'grp-arch');
      expect(archBefore).toBeDefined();
      if (!archBefore) {
        return;
      }
      const activeBefore = useGroupStore.getState().activeGroupId;

      vi.spyOn(transport, 'updateGroup').mockRejectedValueOnce(
        new Error('update denied')
      );
      await useGroupStore.getState().updateGroupSettings('grp-arch', {
        name: '不应该保留的群名',
        pinned: !archBefore.pinned,
      });
      expect(
        useGroupStore.getState().groups.find((g) => g.id === 'grp-arch')
      ).toEqual(archBefore);

      vi.spyOn(transport, 'removeGroupMember').mockRejectedValueOnce(
        new Error('remove denied')
      );
      await useGroupStore
        .getState()
        .removeMemberFromGroup('grp-arch', 'agent-claude');
      expect(
        useGroupStore
          .getState()
          .groups.find((g) => g.id === 'grp-arch')
          ?.members.some((m) => m.id === 'agent-claude')
      ).toBe(true);

      vi.spyOn(transport, 'removeGroupMember').mockRejectedValueOnce(
        new Error('leave denied')
      );
      await useGroupStore.getState().leaveGroup('grp-arch');
      expect(
        useGroupStore.getState().groups.some((g) => g.id === 'grp-arch')
      ).toBe(true);
      expect(useGroupStore.getState().activeGroupId).toBe(activeBefore);
      expect(emitted.some((e) => e.type === 'group.removed')).toBe(false);

      vi.spyOn(transport, 'dissolveGroup').mockRejectedValueOnce(
        new Error('dissolve denied')
      );
      await useGroupStore.getState().dissolveGroup('grp-arch');
      expect(
        useGroupStore.getState().groups.some((g) => g.id === 'grp-arch')
      ).toBe(true);
      expect(useGroupStore.getState().activeGroupId).toBe(activeBefore);
      expect(emitted.some((e) => e.type === 'group.removed')).toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
