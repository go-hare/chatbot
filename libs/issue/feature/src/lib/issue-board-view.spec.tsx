import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { resetIssueStore, useIssueStore } from '@chatbot/issue-data-access';
import type {
  AgentSender,
  CreateIssueInput,
  CreateIssueResponse,
  CreateIssueStatusInput,
  IssueStatusEntry,
  TeamIssue,
  UpdateIssueInput,
  UpdateIssueResponse,
  UpdateIssueStatusInput,
  Workspace,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';
import { IssueBoardView } from './issue-board-view';

const FIXTURE_TIMESTAMP = '2026-01-01T00:00:00.000Z';

const FIXTURE_WORKSPACES: readonly Workspace[] = [
  {
    id: 'ws-personal',
    name: '个人空间',
    slug: 'personal',
    description: '个人任务与日常协作',
    issuePrefix: 'MY',
    createdAt: FIXTURE_TIMESTAMP,
    kind: 'personal',
  },
  {
    id: 'ws-core',
    name: '核心研发空间',
    slug: 'core-eng',
    description: '核心研发团队任务看板',
    issuePrefix: 'TASK',
    createdAt: FIXTURE_TIMESTAMP,
    kind: 'team',
  },
  {
    id: 'ws-design',
    name: '产品体验实验室',
    slug: 'design-lab',
    description: '交互设计与体验评审',
    issuePrefix: 'UX',
    createdAt: FIXTURE_TIMESTAMP,
    kind: 'team',
  },
];

const FIXTURE_MEMBERS: readonly WorkspaceMember[] = [
  {
    id: 'wm-self',
    workspaceId: 'ws-core',
    userId: 'human-self',
    name: '林远',
    role: 'owner',
    createdAt: FIXTURE_TIMESTAMP,
  },
  {
    id: 'wm-yun',
    workspaceId: 'ws-core',
    userId: 'human-yun',
    name: '周云',
    role: 'member',
    createdAt: FIXTURE_TIMESTAMP,
  },
];

const FIXTURE_AGENTS: readonly AgentSender[] = [
  {
    kind: 'agent',
    id: 'agent-claude',
    workspaceId: 'ws-core',
    ownerId: 'human-self',
    name: 'Claude 架构师',
    platform: 'claude',
    badge: 'Claude',
    wakeState: 'online',
    mountedWorkspaceIds: ['ws-core', 'ws-design'],
  },
  {
    kind: 'agent',
    id: 'agent-antigravity',
    workspaceId: 'ws-core',
    ownerId: 'human-self',
    name: 'Antigravity 设计师',
    platform: 'antigravity',
    badge: 'Antigravity',
    wakeState: 'online',
    mountedWorkspaceIds: ['ws-core', 'ws-design'],
  },
  {
    kind: 'agent',
    id: 'agent-codex',
    workspaceId: 'ws-core',
    ownerId: 'human-self',
    name: 'Codex 工程师',
    platform: 'codex',
    badge: 'Codex',
    wakeState: 'online',
    mountedWorkspaceIds: ['ws-core'],
  },
  {
    kind: 'agent',
    id: 'agent-kimi',
    ownerId: 'human-self',
    name: 'Kimi 助手',
    platform: 'kimi',
    badge: 'Kimi',
    wakeState: 'online',
    mountedWorkspaceIds: [],
  },
];

function createFixtureStatuses(): IssueStatusEntry[] {
  return [
    {
      id: 'st-backlog',
      workspaceId: 'ws-core',
      key: 'backlog',
      name: '待规划',
      category: 'unstarted',
      color: '#8e8e93',
      icon: 'dotted',
      isSystem: true,
      position: 0,
      createdAt: FIXTURE_TIMESTAMP,
      updatedAt: FIXTURE_TIMESTAMP,
    },
    {
      id: 'st-todo',
      workspaceId: 'ws-core',
      key: 'todo',
      name: '待处理',
      category: 'unstarted',
      color: '#5b47c9',
      icon: 'circle',
      isSystem: true,
      position: 1,
      createdAt: FIXTURE_TIMESTAMP,
      updatedAt: FIXTURE_TIMESTAMP,
    },
    {
      id: 'st-in-progress',
      workspaceId: 'ws-core',
      key: 'in_progress',
      name: '进行中',
      category: 'started',
      color: '#2f80ed',
      icon: 'half',
      isSystem: true,
      position: 2,
      createdAt: FIXTURE_TIMESTAMP,
      updatedAt: FIXTURE_TIMESTAMP,
    },
    {
      id: 'st-in-review',
      workspaceId: 'ws-core',
      key: 'in_review',
      name: '评审中',
      category: 'started',
      color: '#e2a300',
      icon: 'three_quarters',
      isSystem: true,
      position: 3,
      createdAt: FIXTURE_TIMESTAMP,
      updatedAt: FIXTURE_TIMESTAMP,
    },
    {
      id: 'st-done',
      workspaceId: 'ws-core',
      key: 'done',
      name: '已完成',
      category: 'done',
      color: '#22a25a',
      icon: 'check',
      isSystem: true,
      position: 4,
      createdAt: FIXTURE_TIMESTAMP,
      updatedAt: FIXTURE_TIMESTAMP,
    },
  ];
}

function createFixtureIssues(): TeamIssue[] {
  return [
    {
      id: 'issue-1',
      workspaceId: 'ws-core',
      identifier: 'TASK-1',
      title: '完成 HttpChatTransport 与 SSE 事件流联调',
      description: '验证重连、事件回放与多端同步',
      status: 'in_progress',
      priority: 'high',
      assigneeIds: ['human-self', 'agent-claude'],
      groupId: 'grp-arch',
      chatMode: 'group',
      createdAt: FIXTURE_TIMESTAMP,
      updatedAt: FIXTURE_TIMESTAMP,
    },
    {
      id: 'issue-2',
      workspaceId: 'ws-core',
      identifier: 'TASK-2',
      title: '梳理任务看板状态图标与拖拽反馈动效',
      description: '统一列头图标、拖拽高亮与空状态排版',
      status: 'todo',
      priority: 'medium',
      assigneeIds: ['agent-antigravity'],
      groupId: 'grp-design',
      chatMode: 'direct',
      createdAt: FIXTURE_TIMESTAMP,
      updatedAt: FIXTURE_TIMESTAMP,
    },
  ];
}

const originalStoreActions = (() => {
  const state = useIssueStore.getState();
  return {
    createIssue: state.createIssue,
    updateIssue: state.updateIssue,
    deleteIssue: state.deleteIssue,
    createStatus: state.createStatus,
    updateStatus: state.updateStatus,
    reorderStatuses: state.reorderStatuses,
    deleteStatus: state.deleteStatus,
  };
})();

function seedIssueStore(): void {
  let issueCounter = 3;
  let statusCounter = 1;

  const createIssue = vi.fn(
    async (input: CreateIssueInput): Promise<CreateIssueResponse> => {
      const id = `issue-${issueCounter}`;
      const identifier = `TASK-${issueCounter}`;
      const groupId = `grp-issue-${issueCounter}`;
      issueCounter += 1;
      const trimmedWorkdir = input.workdir?.trim();
      const issue: TeamIssue = {
        id,
        workspaceId: 'ws-core',
        identifier,
        title: input.title,
        description: input.description ?? '',
        status: input.status ?? 'todo',
        priority: input.priority ?? 'medium',
        assigneeIds: [...input.assigneeIds],
        groupId,
        chatMode: input.assigneeIds.length >= 2 ? 'group' : 'direct',
        ...(trimmedWorkdir ? { workdir: trimmedWorkdir } : {}),
        createdAt: FIXTURE_TIMESTAMP,
        updatedAt: FIXTURE_TIMESTAMP,
      };
      useIssueStore.setState((state) => ({
        issues: [issue, ...state.issues],
        error: null,
      }));
      return {
        issue,
        group: {
          id: groupId,
          workspaceId: 'ws-core',
          name: `${identifier} ${issue.title}`,
          topic: issue.description,
          unreadCount: 0,
          lastSeq: 1,
          readSeq: 1,
          members: [],
          isDirect: issue.chatMode === 'direct',
          updatedAt: FIXTURE_TIMESTAMP,
          issueId: issue.id,
          issueIdentifier: issue.identifier,
        },
        openingMessage: {
          id: `msg-${id}`,
          groupId,
          seq: 1,
          opKey: `op-${id}`,
          kind: 'system',
          sender: {
            kind: 'human',
            id: 'human-self',
            name: '林远',
          },
          text: `创建任务 ${identifier}`,
          attachments: [],
          createdAt: FIXTURE_TIMESTAMP,
          status: 'sent',
        },
      };
    }
  );

  const updateIssue = vi.fn(
    async (
      issueId: string,
      patch: UpdateIssueInput
    ): Promise<UpdateIssueResponse> => {
      const existing = useIssueStore
        .getState()
        .issues.find((item) => item.id === issueId);
      if (!existing) {
        throw new Error(`Issue not found: ${issueId}`);
      }
      const updated: TeamIssue = {
        ...existing,
        ...patch,
        updatedAt: FIXTURE_TIMESTAMP,
      };
      useIssueStore.setState((state) => ({
        issues: state.issues.map((item) =>
          item.id === issueId ? updated : item
        ),
        error: null,
      }));
      return { issue: updated };
    }
  );

  const deleteIssue = vi.fn(
    async (
      issueId: string
    ): Promise<{ readonly deleted: true; readonly groupId?: string }> => {
      const existing = useIssueStore
        .getState()
        .issues.find((item) => item.id === issueId);
      useIssueStore.setState((state) => ({
        issues: state.issues.filter((item) => item.id !== issueId),
        error: null,
      }));
      return {
        deleted: true,
        ...(existing?.groupId ? { groupId: existing.groupId } : {}),
      };
    }
  );

  const createStatus = vi.fn(
    async (input: CreateIssueStatusInput): Promise<IssueStatusEntry> => {
      const currentStatuses = useIssueStore.getState().statuses;
      const id = `st-custom-${statusCounter}`;
      const key = input.key ?? `custom_${statusCounter}`;
      statusCounter += 1;
      const created: IssueStatusEntry = {
        id,
        workspaceId: 'ws-core',
        key,
        name: input.name,
        description: input.description,
        category: input.category,
        color: input.color,
        icon: input.icon,
        isSystem: false,
        position: currentStatuses.length,
        createdAt: FIXTURE_TIMESTAMP,
        updatedAt: FIXTURE_TIMESTAMP,
      };
      useIssueStore.setState((state) => ({
        statuses: [...state.statuses, created].sort(
          (a, b) => a.position - b.position
        ),
        error: null,
      }));
      return created;
    }
  );

  const updateStatus = vi.fn(
    async (
      statusId: string,
      patch: UpdateIssueStatusInput
    ): Promise<IssueStatusEntry> => {
      const existing = useIssueStore
        .getState()
        .statuses.find((st) => st.id === statusId);
      if (!existing) {
        throw new Error(`Status not found: ${statusId}`);
      }
      const updated: IssueStatusEntry = {
        ...existing,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined
          ? { description: patch.description }
          : {}),
        ...(patch.color !== undefined ? { color: patch.color } : {}),
        ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
        ...(patch.position !== undefined ? { position: patch.position } : {}),
        ...(patch.archived !== undefined
          ? { archivedAt: patch.archived ? FIXTURE_TIMESTAMP : undefined }
          : {}),
        updatedAt: FIXTURE_TIMESTAMP,
      };
      useIssueStore.setState((state) => ({
        statuses: state.statuses
          .map((st) => (st.id === statusId ? updated : st))
          .sort((a, b) => a.position - b.position),
        error: null,
      }));
      return updated;
    }
  );

  const reorderStatuses = vi.fn(
    async (
      statusIds: readonly string[]
    ): Promise<readonly IssueStatusEntry[]> => {
      const orderIndex = new Map(statusIds.map((id, index) => [id, index]));
      const reordered = useIssueStore
        .getState()
        .statuses.map((st) => ({
          ...st,
          position: orderIndex.get(st.id) ?? st.position,
        }))
        .sort((a, b) => a.position - b.position);
      useIssueStore.setState({ statuses: reordered, error: null });
      return reordered;
    }
  );

  const deleteStatus = vi.fn(
    async (statusId: string, fallbackStatusKey?: string): Promise<void> => {
      const state = useIssueStore.getState();
      const target = state.statuses.find((st) => st.id === statusId);
      const remainingStatuses = state.statuses.filter(
        (st) => st.id !== statusId
      );
      const migratedKey =
        fallbackStatusKey ?? remainingStatuses[0]?.key ?? 'todo';
      useIssueStore.setState({
        statuses: remainingStatuses,
        issues: target
          ? state.issues.map((issue) =>
              issue.status === target.key
                ? { ...issue, status: migratedKey }
                : issue
            )
          : state.issues,
        error: null,
      });
    }
  );

  useIssueStore.setState({
    activeWorkspaceId: 'ws-core',
    statuses: createFixtureStatuses(),
    issues: createFixtureIssues(),
    loading: false,
    error: null,
    createIssue,
    updateIssue,
    deleteIssue,
    createStatus,
    updateStatus,
    reorderStatuses,
    deleteStatus,
  });
}

describe('IssueBoardView', () => {
  beforeEach(() => {
    seedIssueStore();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useIssueStore.setState(originalStoreActions);
    resetIssueStore();
  });

  it('renders columns from workspace statuses and opens bound chat when clicking an issue card', () => {
    const onOpenIssueChat = vi.fn();

    render(
      <IssueBoardView
        workspaceName="核心研发空间"
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onOpenIssueChat={onOpenIssueChat}
      />
    );

    expect(screen.getByTestId('issue-column-backlog')).toBeInTheDocument();
    expect(screen.getByTestId('issue-column-todo')).toBeInTheDocument();
    expect(screen.getByTestId('issue-column-in_progress')).toBeInTheDocument();
    expect(screen.getByTestId('issue-column-in_review')).toBeInTheDocument();
    expect(screen.getByTestId('issue-column-done')).toBeInTheDocument();

    const firstCard = screen.getByTestId('issue-card-TASK-1');
    expect(firstCard).toBeInTheDocument();
    fireEvent.click(
      within(firstCard).getByRole('button', {
        name: /完成 HttpChatTransport 与 SSE 事件流联调/,
      })
    );
    expect(onOpenIssueChat).toHaveBeenCalledWith('grp-arch');
  });

  it('creates direct issue for 1 assignee and group issue for 2 mixed human+agent assignees', async () => {
    render(
      <IssueBoardView
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onOpenIssueChat={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));

    const titleInput = await screen.findByLabelText('任务标题');
    fireEvent.change(titleInput, { target: { value: '单聊任务验证' } });
    fireEvent.click(screen.getByRole('button', { name: /Claude 架构师/ }));
    expect(screen.getByTestId('issue-chat-mode-badge')).toHaveTextContent(
      '1 位成员 → 自动创建任务单聊'
    );
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(screen.getByText('单聊任务验证')).toBeInTheDocument();
    });
    const directIssue = useIssueStore
      .getState()
      .issues.find((i) => i.title === '单聊任务验证');
    expect(directIssue?.chatMode).toBe('direct');

    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));

    const titleInput2 = await screen.findByLabelText('任务标题');
    fireEvent.change(titleInput2, { target: { value: '群聊协作任务验证' } });
    fireEvent.click(screen.getByRole('button', { name: /周云/ }));
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));
    expect(screen.getByTestId('issue-chat-mode-badge')).toHaveTextContent(
      '2 位成员 → 自动创建任务群聊'
    );
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(screen.getByText('群聊协作任务验证')).toBeInTheDocument();
    });
    const groupIssue = useIssueStore
      .getState()
      .issues.find((i) => i.title === '群聊协作任务验证');
    expect(groupIssue?.chatMode).toBe('group');
    expect(groupIssue?.assigneeIds).toEqual(
      expect.arrayContaining(['human-yun', 'agent-codex'])
    );
  });

  it('creates and edits a custom status column via StatusEditorModal', async () => {
    render(
      <IssueBoardView
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onOpenIssueChat={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '添加状态' }));
    const nameInput = await screen.findByLabelText('状态名称');
    fireEvent.change(nameInput, { target: { value: '待验收' } });
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: '添加状态',
      })
    );

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '编辑状态 待验收' })
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '编辑状态 待验收' }));
    const editInput = await screen.findByLabelText('状态名称');
    fireEvent.change(editInput, { target: { value: '最终验收' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '编辑状态 最终验收' })
      ).toBeInTheDocument();
    });
  });

  it('filters issues by filterAgentId and toggles to show all issues on click', () => {
    render(
      <IssueBoardView
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        filterAgentId="agent-antigravity"
        onOpenIssueChat={vi.fn()}
      />
    );

    expect(screen.getByTestId('issue-card-TASK-2')).toBeInTheDocument();
    expect(screen.queryByTestId('issue-card-TASK-1')).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /仅看 Antigravity 设计师/ })
    );
    expect(screen.getByTestId('issue-card-TASK-1')).toBeInTheDocument();
    expect(screen.getByTestId('issue-card-TASK-2')).toBeInTheDocument();
  });

  it('renders 1-click space switcher pills and filters CreateIssueModal agents by active workspace', async () => {
    const onSwitchWorkspace = vi.fn();

    const { rerender } = render(
      <IssueBoardView
        workspaces={FIXTURE_WORKSPACES}
        activeWorkspaceId="ws-design"
        currentUserId="human-self"
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onSwitchWorkspace={onSwitchWorkspace}
        onOpenIssueChat={vi.fn()}
      />
    );

    const switcher = screen.getByRole('group', { name: '切换看板空间' });
    expect(
      within(switcher).getByRole('button', { name: /个人空间.*MY/ })
    ).toBeInTheDocument();
    expect(
      within(switcher).getByRole('button', { name: /核心研发空间.*TASK/ })
    ).toBeInTheDocument();
    expect(
      within(switcher).getByRole('button', { name: /产品体验实验室.*UX/ })
    ).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(
      within(switcher).getByRole('button', { name: /个人空间.*MY/ })
    );
    expect(onSwitchWorkspace).toHaveBeenCalledWith('ws-personal');

    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByRole('button', { name: /Claude 架构师/ })
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: /Antigravity 设计师/ })
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Kimi 助手/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));

    rerender(
      <IssueBoardView
        workspaces={FIXTURE_WORKSPACES}
        activeWorkspaceId="ws-personal"
        currentUserId="human-self"
        members={FIXTURE_MEMBERS.slice(0, 1)}
        availableAgents={FIXTURE_AGENTS}
        onSwitchWorkspace={onSwitchWorkspace}
        onOpenIssueChat={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    const personalDialog = await screen.findByRole('dialog');
    expect(
      within(personalDialog).getByRole('button', { name: /Kimi 助手/ })
    ).toBeInTheDocument();
  });

  it('moves an issue to another status column on drag-and-drop and ignores same-column drops', async () => {
    const updateSpy = vi.spyOn(useIssueStore.getState(), 'updateIssue');

    render(
      <IssueBoardView
        workspaceName="核心研发空间"
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onOpenIssueChat={vi.fn()}
      />
    );

    const task1 = useIssueStore
      .getState()
      .issues.find((item) => item.identifier === 'TASK-1');
    expect(task1).toBeTruthy();
    if (!task1) {
      return;
    }

    const card = screen.getByTestId('issue-card-TASK-1');
    expect(card).toHaveAttribute('draggable', 'true');
    expect(card).toHaveAttribute('data-issue-id', task1.id);

    const sameColumn = screen.getByTestId(`issue-column-${task1.status}`);
    const targetStatusKey = task1.status === 'done' ? 'todo' : 'done';
    const targetColumn = screen.getByTestId(`issue-column-${targetStatusKey}`);
    expect(targetColumn).toHaveAttribute('data-status-column', targetStatusKey);

    const dataStore: Record<string, string> = {};
    const dataTransfer = {
      effectAllowed: 'none',
      dropEffect: 'none',
      setData: (format: string, value: string) => {
        dataStore[format] = value;
      },
      getData: (format: string) => dataStore[format] ?? '',
    };

    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.dragOver(sameColumn, { dataTransfer });
    fireEvent.drop(sameColumn, { dataTransfer });
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.dragOver(targetColumn, { dataTransfer });
    expect(targetColumn.className).toContain('ring-brand-violet/40');
    fireEvent.drop(targetColumn, { dataTransfer });

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(task1.id, {
        status: targetStatusKey,
      });
    });
    await waitFor(() => {
      expect(
        within(targetColumn).getByTestId('issue-card-TASK-1')
      ).toBeInTheDocument();
    });
  });

  it('applies desktop-drag-region to the header and desktop-no-drag to header controls', () => {
    render(
      <IssueBoardView
        workspaces={FIXTURE_WORKSPACES}
        activeWorkspaceId="ws-design"
        currentUserId="human-self"
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        filterAgentId="agent-antigravity"
        onSwitchWorkspace={vi.fn()}
        onOpenIssueChat={vi.fn()}
      />
    );

    const header = screen.getByRole('banner');
    expect(header).toHaveClass('desktop-drag-region');
    expect(
      within(header).getByRole('group', { name: '切换看板空间' })
    ).toHaveClass('desktop-no-drag');
    expect(
      within(header).getByRole('button', { name: '添加状态' })
    ).toHaveClass('desktop-no-drag');
    expect(
      within(header).getByRole('button', { name: '新建任务' })
    ).toHaveClass('desktop-no-drag');
    expect(
      within(header).getByRole('button', { name: /仅看 Antigravity 设计师/ })
    ).toHaveClass('desktop-no-drag');
  });

  it('resets CreateIssueModal stale assignees across reopens and workspace changes, and displays modal errors cleanly', async () => {
    const createIssueSpy = vi
      .spyOn(useIssueStore.getState(), 'createIssue')
      .mockRejectedValueOnce(new Error('创建任务接口超时'));
    const createStatusSpy = vi
      .spyOn(useIssueStore.getState(), 'createStatus')
      .mockRejectedValueOnce(new Error('状态名称重复'));

    const { rerender } = render(
      <IssueBoardView
        workspaces={FIXTURE_WORKSPACES}
        activeWorkspaceId="ws-design"
        currentUserId="human-self"
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onSwitchWorkspace={vi.fn()}
        onOpenIssueChat={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: /Claude 架构师/ })
    );
    expect(
      within(dialog).getByTestId('issue-chat-mode-badge')
    ).toHaveTextContent('1 位成员');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));

    rerender(
      <IssueBoardView
        workspaces={FIXTURE_WORKSPACES}
        activeWorkspaceId="ws-personal"
        currentUserId="human-self"
        members={FIXTURE_MEMBERS.slice(0, 1)}
        availableAgents={FIXTURE_AGENTS}
        onSwitchWorkspace={vi.fn()}
        onOpenIssueChat={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByTestId('issue-chat-mode-badge')
    ).toHaveTextContent('未选成员');

    fireEvent.change(within(dialog).getByLabelText('任务标题'), {
      target: { value: '失败回显测试' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        '创建任务接口超时'
      );
    });
    expect(createIssueSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));

    fireEvent.click(screen.getByRole('button', { name: '添加状态' }));
    const statusDialog = await screen.findByRole('dialog');
    fireEvent.change(within(statusDialog).getByLabelText('状态名称'), {
      target: { value: '重复状态' },
    });
    fireEvent.click(
      within(statusDialog).getByRole('button', { name: '添加状态' })
    );

    await waitFor(() => {
      expect(within(statusDialog).getByRole('alert')).toHaveTextContent(
        '状态名称重复'
      );
    });
    expect(createStatusSpy).toHaveBeenCalledTimes(1);
  });

  it('renders a compact workdir badge with basename and full-path tooltip when issue.workdir is set', async () => {
    useIssueStore.setState((state) => ({
      issues: state.issues.map((item) =>
        item.identifier === 'TASK-1'
          ? { ...item, workdir: '/Users/dev/projects/chatbot-core/' }
          : item
      ),
    }));

    render(
      <IssueBoardView
        workspaceName="核心研发空间"
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onOpenIssueChat={vi.fn()}
      />
    );

    const task1Badge = screen.getByTestId('issue-workdir-TASK-1');
    expect(task1Badge).toHaveTextContent('chatbot-core');
    expect(task1Badge).toHaveAttribute(
      'title',
      '/Users/dev/projects/chatbot-core/'
    );
    expect(screen.queryByTestId('issue-workdir-TASK-2')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('任务标题'), {
      target: { value: '独立仓库任务' },
    });
    fireEvent.change(within(dialog).getByLabelText('执行目录（可选）'), {
      target: { value: '/Users/dev/repos/payments-api' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      const createdBadge = screen.getByTestId('issue-workdir-TASK-3');
      expect(createdBadge).toHaveTextContent('payments-api');
      expect(createdBadge).toHaveAttribute(
        'title',
        '/Users/dev/repos/payments-api'
      );
    });
  });

  it('edits an existing issue title, priority, assignees, and workdir via EditIssueModal and submits onUpdateIssue', async () => {
    const onUpdateIssue = vi.fn(
      async (issueId: string, patch: UpdateIssueInput) => {
        await useIssueStore.getState().updateIssue(issueId, patch);
      }
    );

    render(
      <IssueBoardView
        workspaceName="核心研发空间"
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onOpenIssueChat={vi.fn()}
        onUpdateIssue={onUpdateIssue}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '编辑任务 TASK-1' }));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByLabelText('任务标题')).toHaveValue(
      '完成 HttpChatTransport 与 SSE 事件流联调'
    );
    expect(within(dialog).getByLabelText('任务状态')).toHaveValue('in_progress');
    expect(
      within(dialog).getByRole('button', { name: /Claude 架构师/ })
    ).toHaveAttribute('aria-pressed', 'true');

    fireEvent.change(within(dialog).getByLabelText('任务标题'), {
      target: { value: '联调 SSE 断线重连与删除事件' },
    });
    fireEvent.change(within(dialog).getByLabelText('执行目录（可选）'), {
      target: { value: '/Users/dev/repos/chatbot-web' },
    });
    fireEvent.click(within(dialog).getByRole('radio', { name: '紧急' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Codex 工程师/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修改' }));

    await waitFor(() => {
      expect(onUpdateIssue).toHaveBeenCalledWith('issue-1', {
        title: '联调 SSE 断线重连与删除事件',
        description: '验证重连、事件回放与多端同步',
        status: 'in_progress',
        priority: 'urgent',
        assigneeIds: ['human-self', 'agent-claude', 'agent-codex'],
        workdir: '/Users/dev/repos/chatbot-web',
      });
    });

    await waitFor(() => {
      expect(
        screen.getByText('联调 SSE 断线重连与删除事件')
      ).toBeInTheDocument();
      expect(screen.getByTestId('issue-workdir-TASK-1')).toHaveTextContent(
        'chatbot-web'
      );
    });
  });

  it('requires inline two-step confirmation before deleting an issue and submits onDeleteIssue', async () => {
    const onDeleteIssue = vi.fn(async (issueId: string) => {
      await useIssueStore.getState().deleteIssue(issueId);
    });

    render(
      <IssueBoardView
        workspaceName="核心研发空间"
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onOpenIssueChat={vi.fn()}
        onDeleteIssue={onDeleteIssue}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '编辑任务 TASK-2' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: '删除任务' }));
    expect(onDeleteIssue).not.toHaveBeenCalled();
    expect(
      within(dialog).getByText('删除任务将同时移除其绑定的任务会话，确认删除？')
    ).toBeInTheDocument();

    // Canceling deletion keeps the issue intact
    fireEvent.click(within(dialog).getByRole('button', { name: '取消删除' }));
    expect(onDeleteIssue).not.toHaveBeenCalled();
    expect(screen.getByTestId('issue-card-TASK-2')).toBeInTheDocument();

    // Confirming deletion calls onDeleteIssue and removes the card
    fireEvent.click(within(dialog).getByRole('button', { name: '删除任务' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }));

    await waitFor(() => {
      expect(onDeleteIssue).toHaveBeenCalledWith('issue-2');
      expect(screen.queryByTestId('issue-card-TASK-2')).toBeNull();
    });
  });

  it('shows archived statuses in StatusEditorModal and restores them back onto the board', async () => {
    useIssueStore.setState((state) => ({
      statuses: state.statuses.map((st) =>
        st.key === 'backlog' ? { ...st, archivedAt: FIXTURE_TIMESTAMP } : st
      ),
    }));
    const updateStatusSpy = vi.spyOn(useIssueStore.getState(), 'updateStatus');

    render(
      <IssueBoardView
        workspaceName="核心研发空间"
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onOpenIssueChat={vi.fn()}
      />
    );

    // Archived column is hidden from the active board
    expect(screen.queryByTestId('issue-column-backlog')).toBeNull();
    const archivedHeaderBtn = screen.getByRole('button', {
      name: '已归档列 (1)',
    });
    expect(archivedHeaderBtn).toBeInTheDocument();
    expect(archivedHeaderBtn).toHaveClass('desktop-no-drag');

    fireEvent.click(archivedHeaderBtn);
    const dialog = await screen.findByRole('dialog');
    const archivedSection = within(dialog).getByTestId(
      'archived-statuses-section'
    );
    expect(archivedSection).toHaveTextContent('已归档列 (1)');
    expect(archivedSection).toHaveTextContent('待规划');

    fireEvent.click(
      within(archivedSection).getByRole('button', { name: '恢复状态 待规划' })
    );

    await waitFor(() => {
      expect(updateStatusSpy).toHaveBeenCalledWith('st-backlog', {
        archived: false,
      });
      expect(screen.getByTestId('issue-column-backlog')).toBeInTheDocument();
    });
  });
});
