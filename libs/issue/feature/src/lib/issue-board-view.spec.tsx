import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetIssueStore, useIssueStore } from '@chatbot/issue-data-access';
import {
  AVAILABLE_AGENTS,
  MockChatTransport,
  createInitialWorkspaceMembers,
  createInitialWorkspaces,
  resetDomainEventBus,
  setChatTransport,
} from '@chatbot/shared-data-access-api';
import { IssueBoardView } from './issue-board-view';

describe('IssueBoardView', () => {
  const members = createInitialWorkspaceMembers();

  beforeEach(async () => {
    setChatTransport(new MockChatTransport());
    await useIssueStore.getState().hydrate();
  });

  afterEach(() => {
    cleanup();
    resetIssueStore();
    resetDomainEventBus();
    setChatTransport(new MockChatTransport());
  });

  it('renders columns from workspace statuses and opens bound chat when clicking an issue card', () => {
    const onOpenIssueChat = vi.fn();

    render(
      <IssueBoardView
        workspaceName="核心研发空间"
        members={members}
        availableAgents={AVAILABLE_AGENTS}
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
        members={members}
        availableAgents={AVAILABLE_AGENTS}
        onOpenIssueChat={vi.fn()}
      />
    );

    // 1) Create direct issue with 1 agent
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

    // 2) Create group issue with 1 human + 1 agent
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
        members={members}
        availableAgents={AVAILABLE_AGENTS}
        onOpenIssueChat={vi.fn()}
      />
    );

    // Create custom status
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

    // Edit the custom status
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
        members={members}
        availableAgents={AVAILABLE_AGENTS}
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
    const workspaces = createInitialWorkspaces();

    const { rerender } = render(
      <IssueBoardView
        workspaces={workspaces}
        activeWorkspaceId="ws-design"
        currentUserId="human-self"
        members={members}
        availableAgents={AVAILABLE_AGENTS}
        onSwitchWorkspace={onSwitchWorkspace}
        onOpenIssueChat={vi.fn()}
      />
    );

    const switcher = screen.getByRole('group', { name: '切换看板空间' });
    expect(within(switcher).getByRole('button', { name: /个人空间.*MY/ })).toBeInTheDocument();
    expect(within(switcher).getByRole('button', { name: /核心研发空间.*TASK/ })).toBeInTheDocument();
    expect(within(switcher).getByRole('button', { name: /产品体验实验室.*UX/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Clicking 个人空间 switches space in 1 click
    fireEvent.click(within(switcher).getByRole('button', { name: /个人空间.*MY/ }));
    expect(onSwitchWorkspace).toHaveBeenCalledWith('ws-personal');

    // In team workspace ws-design, only agents mounted in ws-design (Claude, Antigravity) appear in CreateIssueModal
    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: /Claude 架构师/ })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Antigravity 设计师/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Kimi 助手/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));

    // In personal workspace ws-personal, all own personal agents (including unmounted Kimi) appear
    rerender(
      <IssueBoardView
        workspaces={workspaces}
        activeWorkspaceId="ws-personal"
        currentUserId="human-self"
        members={members.slice(0, 1)}
        availableAgents={AVAILABLE_AGENTS}
        onSwitchWorkspace={onSwitchWorkspace}
        onOpenIssueChat={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    const personalDialog = await screen.findByRole('dialog');
    expect(within(personalDialog).getByRole('button', { name: /Kimi 助手/ })).toBeInTheDocument();
  });

  it('moves an issue to another status column on drag-and-drop and ignores same-column drops', async () => {
    const updateSpy = vi.spyOn(useIssueStore.getState(), 'updateIssue');

    render(
      <IssueBoardView
        workspaceName="核心研发空间"
        members={members}
        availableAgents={AVAILABLE_AGENTS}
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

    // Dropping onto the same column does not invoke updateIssue
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.dragOver(sameColumn, { dataTransfer });
    fireEvent.drop(sameColumn, { dataTransfer });
    expect(updateSpy).not.toHaveBeenCalled();

    // Dragging onto a different column invokes updateIssue and moves the card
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
    const workspaces = createInitialWorkspaces();

    render(
      <IssueBoardView
        workspaces={workspaces}
        activeWorkspaceId="ws-design"
        currentUserId="human-self"
        members={members}
        availableAgents={AVAILABLE_AGENTS}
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
    const workspaces = createInitialWorkspaces();
    const createIssueSpy = vi
      .spyOn(useIssueStore.getState(), 'createIssue')
      .mockRejectedValueOnce(new Error('创建任务接口超时'));
    const createStatusSpy = vi
      .spyOn(useIssueStore.getState(), 'createStatus')
      .mockRejectedValueOnce(new Error('状态名称重复'));

    const { rerender } = render(
      <IssueBoardView
        workspaces={workspaces}
        activeWorkspaceId="ws-design"
        currentUserId="human-self"
        members={members}
        availableAgents={AVAILABLE_AGENTS}
        onSwitchWorkspace={vi.fn()}
        onOpenIssueChat={vi.fn()}
      />
    );

    // Select an agent in ws-design, cancel, switch to ws-personal -> selection must reset
    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /Claude 架构师/ }));
    expect(within(dialog).getByTestId('issue-chat-mode-badge')).toHaveTextContent(
      '1 位成员'
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));

    rerender(
      <IssueBoardView
        workspaces={workspaces}
        activeWorkspaceId="ws-personal"
        currentUserId="human-self"
        members={members.slice(0, 1)}
        availableAgents={AVAILABLE_AGENTS}
        onSwitchWorkspace={vi.fn()}
        onOpenIssueChat={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('issue-chat-mode-badge')).toHaveTextContent(
      '未选成员'
    );

    // Failed createIssue shows role="alert" inside modal and stays open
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

    // Failed StatusEditorModal submit shows role="alert"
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
});
