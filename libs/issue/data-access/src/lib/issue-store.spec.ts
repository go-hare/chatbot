import { afterEach, describe, expect, it } from 'vitest';
import {
  MockChatTransport,
  domainEventBus,
  resetDomainEventBus,
  setChatTransport,
  type DomainEvent,
} from '@chatbot/shared-data-access-api';
import { resetIssueStore, useIssueStore } from './issue-store';

describe('useIssueStore', () => {
  afterEach(() => {
    resetIssueStore();
    resetDomainEventBus();
    setChatTransport(new MockChatTransport());
  });

  it('hydrates statuses and issues from the active transport', async () => {
    setChatTransport(new MockChatTransport());
    await useIssueStore.getState().hydrate();

    const state = useIssueStore.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.statuses.length).toBeGreaterThanOrEqual(5);
    expect(state.issues.length).toBeGreaterThanOrEqual(3);
  });

  it('creates an issue, sets direct/group chatMode by assignee count, and publishes group.created', async () => {
    setChatTransport(new MockChatTransport());
    await useIssueStore.getState().hydrate();

    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    const directResult = await useIssueStore.getState().createIssue({
      title: '单人任务测试',
      description: '验证自动单聊绑定',
      status: 'todo',
      priority: 'high',
      assigneeIds: ['agent-claude'],
    });
    expect(directResult.issue.chatMode).toBe('direct');
    expect(directResult.group.isDirect).toBe(true);
    expect(directResult.group.issueIdentifier).toBe(
      directResult.issue.identifier
    );

    const groupCreatedEvents = emitted.filter((e) => e.type === 'group.created');
    expect(groupCreatedEvents).toHaveLength(1);
    expect(
      groupCreatedEvents[0]?.type === 'group.created' &&
        groupCreatedEvents[0].group.id
    ).toBe(directResult.group.id);

    const groupResult = await useIssueStore.getState().createIssue({
      title: '多人协作任务',
      status: 'in_progress',
      priority: 'urgent',
      assigneeIds: ['human-yun', 'agent-codex'],
    });
    expect(groupResult.issue.chatMode).toBe('group');
    expect(groupResult.group.isDirect).toBe(false);
  });

  it('updates issue status and publishes system.notice when a systemMessage is returned', async () => {
    setChatTransport(new MockChatTransport());
    await useIssueStore.getState().hydrate();

    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    const firstIssue = useIssueStore.getState().issues[0];
    expect(firstIssue).toBeDefined();
    if (!firstIssue) {
      return;
    }

    const updated = await useIssueStore
      .getState()
      .updateIssue(firstIssue.id, { status: 'done' });
    expect(updated.issue.status).toBe('done');
    expect(updated.systemMessage).toBeDefined();

    const notice = emitted.find((e) => e.type === 'system.notice');
    expect(notice?.type === 'system.notice' && notice.groupId).toBe(
      firstIssue.groupId
    );
  });

  it('supports custom status creation, update, reorder, and safe delete with fallback migration', async () => {
    setChatTransport(new MockChatTransport());
    await useIssueStore.getState().hydrate();

    const custom = await useIssueStore.getState().createStatus({
      name: '待验收',
      description: '等待产品经理最终确认',
      category: 'started',
      color: '#5b47c9',
      icon: 'three_quarters',
    });
    expect(custom.isSystem).toBe(false);
    expect(
      useIssueStore.getState().statuses.some((st) => st.id === custom.id)
    ).toBe(true);

    const edited = await useIssueStore.getState().updateStatus(custom.id, {
      name: '产品验收中',
    });
    expect(edited.name).toBe('产品验收中');

    // Move an issue into the custom status, then delete custom status with fallback 'todo'
    const issue = useIssueStore.getState().issues[0];
    if (issue) {
      await useIssueStore
        .getState()
        .updateIssue(issue.id, { status: custom.key });
      expect(
        useIssueStore.getState().issues.find((i) => i.id === issue.id)?.status
      ).toBe(custom.key);
    }

    const idsReversed = useIssueStore
      .getState()
      .statuses.map((st) => st.id)
      .reverse();
    await useIssueStore.getState().reorderStatuses(idsReversed);
    expect(useIssueStore.getState().statuses[0]?.id).toBe(idsReversed[0]);

    await useIssueStore.getState().deleteStatus(custom.id, 'todo');
    expect(
      useIssueStore.getState().statuses.some((st) => st.id === custom.id)
    ).toBe(false);
    if (issue) {
      expect(
        useIssueStore.getState().issues.find((i) => i.id === issue.id)?.status
      ).toBe('todo');
    }
  });

  it('deletes an issue returning bound groupId and removes issues on issue.deleted realtime events', async () => {
    setChatTransport(new MockChatTransport());
    await useIssueStore.getState().hydrate();

    const target = useIssueStore.getState().issues[0];
    expect(target).toBeDefined();
    if (!target) {
      return;
    }

    const result = await useIssueStore.getState().deleteIssue(target.id);
    expect(result).toEqual({ deleted: true, groupId: target.groupId });
    expect(
      useIssueStore.getState().issues.some((item) => item.id === target.id)
    ).toBe(false);

    const remaining = useIssueStore.getState().issues[0];
    expect(remaining).toBeDefined();
    if (!remaining) {
      return;
    }

    // Event from another workspace is ignored
    useIssueStore.getState().applyRealtimeEvent({
      type: 'issue.deleted',
      workspaceId: 'ws-other',
      issueId: remaining.id,
      groupId: remaining.groupId,
    });
    expect(
      useIssueStore.getState().issues.some((item) => item.id === remaining.id)
    ).toBe(true);

    // Event for active workspace removes the issue
    useIssueStore.getState().applyRealtimeEvent({
      type: 'issue.deleted',
      workspaceId: remaining.workspaceId,
      issueId: remaining.id,
      groupId: remaining.groupId,
    });
    expect(
      useIssueStore.getState().issues.some((item) => item.id === remaining.id)
    ).toBe(false);
  });

  it('hydrates and retains archived statuses for recovery even when SSE sends active-only statuses', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);
    await useIssueStore.getState().hydrate();

    const custom = await useIssueStore.getState().createStatus({
      name: '待回归',
      category: 'started',
      color: '#d97706',
      icon: 'half',
    });
    await useIssueStore.getState().updateStatus(custom.id, { archived: true });

    // Simulate backend broadcastStatuses sending only active (non-archived) statuses
    const activeOnly = useIssueStore
      .getState()
      .statuses.filter((st) => !st.archivedAt);
    useIssueStore.getState().applyRealtimeEvent({
      type: 'issue.statuses.updated',
      statuses: activeOnly,
    });
    expect(
      useIssueStore
        .getState()
        .statuses.some((st) => st.id === custom.id && Boolean(st.archivedAt))
    ).toBe(true);

    // Fresh hydrate with includeArchived=true loads archived status back
    resetIssueStore();
    await useIssueStore.getState().hydrate();
    const archivedList = await useIssueStore.getState().listArchivedStatuses();
    expect(archivedList.some((st) => st.id === custom.id)).toBe(true);

    // Restoring archived status clears archivedAt
    const restored = await useIssueStore
      .getState()
      .updateStatus(custom.id, { archived: false });
    expect(restored.archivedAt).toBeUndefined();
    expect(
      useIssueStore
        .getState()
        .statuses.find((st) => st.id === custom.id)?.archivedAt
    ).toBeUndefined();
  });
});
