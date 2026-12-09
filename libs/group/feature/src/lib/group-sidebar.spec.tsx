import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentSender,
  ChatGroup,
  HumanSender,
} from '@chatbot/shared-util-domain';
import { GroupSidebar } from './group-sidebar';

const selfUser: HumanSender = {
  kind: 'human',
  id: 'u1',
  name: '林深',
  isSelf: true,
};

const humanYun: HumanSender = {
  kind: 'human',
  id: 'u2',
  name: '周云',
};

const claudeAgent: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'Anthropic',
  badge: 'Claude',
  wakeState: 'online',
};

const sampleGroups: ChatGroup[] = [
  {
    id: 'grp-1',
    name: '架构评审室',
    topic: 'Nx 模块边界审查',
    lastMessagePreview: 'Claude: @林深 请检查最新边界规则',
    unreadCount: 3,
    lastSeq: 5,
    readSeq: 2,
    members: [selfUser, claudeAgent],
    pinned: true,
    updatedAt: '2026-12-09T09:30:00.000Z',
  },
  {
    id: 'grp-2',
    name: '日常随记',
    topic: '个人笔记',
    lastMessagePreview: '记录一下今天的想法',
    unreadCount: 0,
    lastSeq: 1,
    readSeq: 1,
    members: [],
    isSample: true,
    updatedAt: '2026-12-09T08:00:00.000Z',
  },
];

describe('GroupSidebar', () => {
  it('renders IM conversation rows, pending contacts badge, and mounts contactsSlot on tab switch', () => {
    const onSelectGroup = vi.fn();
    const onOpenCreateGroup = vi.fn();
    const onOpenProfile = vi.fn();
    const onSlotAction = vi.fn();

    render(
      <GroupSidebar
        currentUser={selfUser}
        groups={sampleGroups}
        activeGroupId="grp-1"
        pendingContactsCount={2}
        contactsSlot={
          <div data-testid="mock-contacts-slot">
            <span>新请求 (2)</span>
            <button type="button" onClick={onSlotAction}>
              添加好友
            </button>
          </div>
        }
        onSelectGroup={onSelectGroup}
        onOpenCreateGroup={onOpenCreateGroup}
        onOpenProfile={onOpenProfile}
      />
    );

    expect(screen.getByText('你的全部群')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText('示例')).toBeTruthy();
    expect(screen.getByText('Claude: @林深 请检查最新边界规则')).toBeTruthy();
    expect(screen.getByTestId('contacts-pending-badge')).toHaveTextContent('2');
    expect(screen.queryByTestId('mock-contacts-slot')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '打开你的资料' }));
    fireEvent.click(screen.getByRole('button', { name: '你的资料' }));
    expect(onOpenProfile).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByText('日常随记'));
    expect(onSelectGroup).toHaveBeenCalledWith('grp-2');

    fireEvent.click(screen.getByRole('button', { name: /建群/ }));
    expect(onOpenCreateGroup).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('tab', { name: /通讯录/ }));
    expect(screen.getByTestId('mock-contacts-slot')).toBeTruthy();
    expect(screen.getByText('新请求 (2)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '添加好友' }));
    expect(onSlotAction).toHaveBeenCalledTimes(1);
  });

  it('renders clean agent header, flips DM row to 你 with currentUser avatar, and handles empty group state', () => {
    const onOpenProfile = vi.fn();
    const onOpenAgentSettings = vi.fn();

    const groupsWithDirect: ChatGroup[] = [
      {
        ...sampleGroups[0],
        members: [selfUser, humanYun, claudeAgent],
        collab: { mode: 'none' },
      },
      {
        id: 'grp-dm-claude',
        name: 'Claude',
        topic: '1 对 1 协作工作台',
        lastMessagePreview: 'Claude: 好的，直接发我',
        unreadCount: 0,
        lastSeq: 2,
        readSeq: 2,
        members: [selfUser, claudeAgent],
        isDirect: true,
        updatedAt: '2026-12-09T09:10:00.000Z',
      },
      sampleGroups[1],
    ];

    const { rerender } = render(
      <GroupSidebar
        currentUser={selfUser}
        selectedAgent={claudeAgent}
        groups={groupsWithDirect}
        activeGroupId="grp-1"
        onSelectGroup={vi.fn()}
        onOpenCreateGroup={vi.fn()}
        onOpenProfile={onOpenProfile}
        onOpenAgentSettings={onOpenAgentSettings}
      />
    );

    expect(screen.getByText('Claude 架构师')).toBeTruthy();
    expect(screen.getByText('Claude Code · 在 2 个群里')).toBeTruthy();
    expect(screen.queryByTestId('contacts-pending-badge')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /设置 .* 的唤醒模式/ })
    ).toBeNull();

    expect(screen.getByText('架构评审室')).toBeTruthy();
    const dmButton = screen.getByRole('button', {
      name: /Claude: 好的，直接发我/,
    });
    expect(dmButton).toHaveTextContent('你');
    expect(dmButton).toHaveTextContent('林深');
    expect(dmButton.querySelector('img[data-crosspet-character]')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: '打开 Claude 架构师 设置' })
    );
    expect(onOpenAgentSettings).toHaveBeenCalledWith(claudeAgent);
    expect(onOpenProfile).not.toHaveBeenCalled();

    rerender(
      <GroupSidebar
        currentUser={selfUser}
        selectedAgent={claudeAgent}
        groups={[sampleGroups[1]]}
        activeGroupId={null}
        onSelectGroup={vi.fn()}
        onOpenCreateGroup={vi.fn()}
        onOpenProfile={onOpenProfile}
        onOpenAgentSettings={onOpenAgentSettings}
      />
    );
    expect(screen.getByText('Claude Code · 还没加入群')).toBeTruthy();
  });

  it('renders 任务 pill badge for issue-bound groups without embedding an organization switcher', () => {
    const issueGroup: ChatGroup = {
      id: 'grp-issue-1',
      name: 'TASK-1 对齐状态流转',
      topic: '任务讨论',
      unreadCount: 0,
      lastSeq: 1,
      readSeq: 1,
      members: [selfUser, claudeAgent],
      issueId: 'issue-1',
      issueIdentifier: 'TASK-1',
      isSample: true,
      updatedAt: '2026-12-09T10:00:00.000Z',
    };

    render(
      <GroupSidebar
        currentUser={selfUser}
        groups={[issueGroup, ...sampleGroups]}
        activeGroupId="grp-issue-1"
        onSelectGroup={vi.fn()}
        onOpenCreateGroup={vi.fn()}
        onOpenProfile={vi.fn()}
      />
    );

    expect(screen.getByText('任务')).toBeTruthy();
    expect(screen.getByText('示例')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '切换组织' })).toBeNull();
  });

  it('renders subtle workspace pill only for team groups matching workspaceNamesById', () => {
    const teamGroup: ChatGroup = {
      id: 'grp-lab-1',
      workspaceId: 'ws-lab',
      name: '评测集攻关',
      topic: '多 Agent 评测',
      unreadCount: 0,
      lastSeq: 1,
      readSeq: 1,
      members: [selfUser, humanYun, claudeAgent],
      updatedAt: '2026-12-09T10:10:00.000Z',
    };
    const personalDm: ChatGroup = {
      id: 'grp-personal-dm',
      workspaceId: 'ws-personal',
      name: 'Claude',
      topic: '个人工作台',
      unreadCount: 0,
      lastSeq: 1,
      readSeq: 1,
      members: [selfUser, claudeAgent],
      isDirect: true,
      updatedAt: '2026-12-09T10:05:00.000Z',
    };

    render(
      <GroupSidebar
        currentUser={selfUser}
        groups={[teamGroup, personalDm]}
        activeGroupId="grp-lab-1"
        workspaceNamesById={{ 'ws-lab': 'AI 研发实验室' }}
        onSelectGroup={vi.fn()}
        onOpenCreateGroup={vi.fn()}
        onOpenProfile={vi.fn()}
      />
    );

    const pills = screen.getAllByTestId('group-workspace-pill');
    expect(pills).toHaveLength(1);
    expect(pills[0]).toHaveTextContent('AI 研发实验室');
  });
});
