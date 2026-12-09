import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentSender,
  ChatGroup,
  HumanSender,
  Workspace,
  WorkspaceMember,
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

  it('renders 任务 pill badge for issue-bound groups and supports organization switcher popover with members and org agents', async () => {
    const onSwitchWorkspace = vi.fn();
    const onCreateWorkspace = vi.fn();

    const workspaces: Workspace[] = [
      {
        id: 'ws-1',
        name: 'Pachat 产品团队',
        slug: 'pachat-prod',
        description: '产品协作',
        issuePrefix: 'TASK',
        createdAt: '2026-12-01T09:00:00.000Z',
      },
      {
        id: 'ws-2',
        name: '基础设施团队',
        slug: 'infra',
        description: '网关与存储',
        issuePrefix: 'INFRA',
        createdAt: '2026-12-02T09:00:00.000Z',
      },
    ];
    const members: WorkspaceMember[] = [
      {
        id: 'wm-1',
        workspaceId: 'ws-1',
        userId: 'u1',
        name: '林深',
        role: 'owner',
        createdAt: '2026-12-01T09:00:00.000Z',
      },
      {
        id: 'wm-2',
        workspaceId: 'ws-1',
        userId: 'u2',
        name: '周云',
        role: 'admin',
        createdAt: '2026-12-01T09:00:00.000Z',
      },
    ];
    const orgAgents: AgentSender[] = [
      { ...claudeAgent, ownerName: '林深' },
      {
        kind: 'agent',
        id: 'agent-kimi',
        name: 'Kimi 调研员',
        platform: 'kimi',
        badge: 'Kimi',
        wakeState: 'online',
        ownerName: '周云',
      },
    ];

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
        workspaces={workspaces}
        activeWorkspaceId="ws-1"
        workspaceMembers={members}
        organizationAgents={orgAgents}
        onSwitchWorkspace={onSwitchWorkspace}
        onCreateWorkspace={onCreateWorkspace}
        onSelectGroup={vi.fn()}
        onOpenCreateGroup={vi.fn()}
        onOpenProfile={vi.fn()}
      />
    );

    // Issue-bound row displays 任务 badge instead of 示例
    expect(screen.getByText('任务')).toBeTruthy();
    expect(screen.getByText('示例')).toBeTruthy();

    // Open organization switcher
    fireEvent.click(screen.getByRole('button', { name: '切换组织' }));
    const dialog = screen.getByRole('dialog', { name: '组织切换器' });
    expect(dialog).toBeTruthy();
    expect(screen.getByText('林深 · Claude 架构师')).toBeTruthy();
    expect(screen.getByText('周云 · Kimi 调研员')).toBeTruthy();

    // Switch workspace
    fireEvent.click(screen.getByRole('button', { name: /基础设施团队/ }));
    expect(onSwitchWorkspace).toHaveBeenCalledWith('ws-2');

    // Reopen and create a new workspace inline
    fireEvent.click(screen.getByRole('button', { name: '切换组织' }));
    fireEvent.click(screen.getByRole('button', { name: '新建组织' }));
    fireEvent.change(screen.getByLabelText('新组织名称'), {
      target: { value: 'AI 增长组' },
    });
    fireEvent.change(screen.getByLabelText('任务前缀（可选）'), {
      target: { value: 'GROW' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));

    await waitFor(() => {
      expect(onCreateWorkspace).toHaveBeenCalledWith('AI 增长组', 'GROW');
    });
  });
});
