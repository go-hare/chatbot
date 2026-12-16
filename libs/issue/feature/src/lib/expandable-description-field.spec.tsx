import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type {
  AgentSender,
  IssueStatusEntry,
  TeamIssue,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';
import { EditIssueModal } from './edit-issue-modal';

const FIXTURE_TIMESTAMP = '2026-12-12T00:00:00.000Z';

const FIXTURE_STATUSES: readonly IssueStatusEntry[] = [
  {
    id: 'st-todo',
    workspaceId: 'ws-core',
    key: 'todo',
    name: '待处理',
    category: 'unstarted',
    color: '#5b47c9',
    icon: 'circle',
    isSystem: true,
    position: 0,
    createdAt: FIXTURE_TIMESTAMP,
    updatedAt: FIXTURE_TIMESTAMP,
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
];

const FIXTURE_AGENTS: readonly AgentSender[] = [];

const FIXTURE_ISSUE: TeamIssue = {
  id: 'issue-1',
  workspaceId: 'ws-core',
  identifier: 'ISS-1',
  number: 1,
  title: '已有任务标题',
  description: '原始描述内容',
  status: 'todo',
  priority: 'medium',
  assigneeIds: [],
  creatorId: 'human-self',
  conversationId: 'conv-1',
  createdAt: FIXTURE_TIMESTAMP,
  updatedAt: FIXTURE_TIMESTAMP,
};

describe('EditIssueModal expandable description field', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('syncs existing issue description into the expanded editor, keeps EditIssueModal open on Escape, and submits updated text', async () => {
    const onOpenChange = vi.fn();
    const onUpdateIssue = vi.fn().mockResolvedValue(undefined);
    const onDeleteIssue = vi.fn().mockResolvedValue(undefined);

    render(
      <EditIssueModal
        isOpen
        onOpenChange={onOpenChange}
        issue={FIXTURE_ISSUE}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onUpdateIssue={onUpdateIssue}
        onDeleteIssue={onDeleteIssue}
      />
    );

    const inlineTextarea = screen.getByLabelText('任务描述（可选）');
    expect(inlineTextarea).toHaveValue('原始描述内容');

    fireEvent.click(screen.getByRole('button', { name: '放大编辑任务描述' }));

    const expandedDialog = screen.getByRole('dialog', {
      name: '放大编辑任务描述',
    });
    const expandedTextarea = within(expandedDialog).getByRole('textbox', {
      name: '任务描述',
    }) as HTMLTextAreaElement;
    expect(expandedTextarea).toHaveValue('原始描述内容');
    expect(document.activeElement).toBe(expandedTextarea);
    expect(within(expandedDialog).getByText('6 字 · 1 行')).toBeInTheDocument();

    fireEvent.change(expandedTextarea, {
      target: { value: '更新后的第一段\n更新后的第二段' },
    });
    expect(within(expandedDialog).getByText('15 字 · 2 行')).toBeInTheDocument();

    fireEvent.keyDown(expandedTextarea, { key: 'Escape' });

    expect(
      screen.queryByRole('dialog', { name: '放大编辑任务描述' })
    ).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText('任务描述（可选）')).toHaveValue(
      '更新后的第一段\n更新后的第二段'
    );

    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => {
      expect(onUpdateIssue).toHaveBeenCalledWith('issue-1', {
        title: '已有任务标题',
        description: '更新后的第一段\n更新后的第二段',
        status: 'todo',
        priority: 'medium',
        assigneeIds: [],
      });
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('closes only the expanded editor via the header 收起 button while preserving edits', () => {
    const onOpenChange = vi.fn();

    render(
      <EditIssueModal
        isOpen
        onOpenChange={onOpenChange}
        issue={FIXTURE_ISSUE}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onUpdateIssue={vi.fn().mockResolvedValue(undefined)}
        onDeleteIssue={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '放大编辑任务描述' }));
    const expandedDialog = screen.getByRole('dialog', {
      name: '放大编辑任务描述',
    });
    const expandedTextarea = within(expandedDialog).getByRole('textbox', {
      name: '任务描述',
    });
    fireEvent.change(expandedTextarea, {
      target: { value: '点击收起保留内容' },
    });

    fireEvent.click(within(expandedDialog).getByRole('button', { name: '收起' }));

    expect(
      screen.queryByRole('dialog', { name: '放大编辑任务描述' })
    ).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText('任务描述（可选）')).toHaveValue(
      '点击收起保留内容'
    );
  });
});
