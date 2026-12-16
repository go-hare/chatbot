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

  it('opens WeChat-style context menu on right-click with pin, mute, read/unread, hide, and ownership-aware remove actions', () => {
    const onTogglePinGroup = vi.fn();
    const onToggleMuteGroup = vi.fn();
    const onMarkGroupRead = vi.fn();
    const onMarkGroupUnread = vi.fn();
    const onHideGroup = vi.fn();
    const onRemoveGroup = vi.fn();

    const ownedGroup: ChatGroup = {
      id: 'grp-owned',
      name: '核心架构群',
      topic: '架构讨论',
      unreadCount: 0,
      lastSeq: 3,
      readSeq: 3,
      members: [selfUser, humanYun, claudeAgent],
      ownerId: selfUser.id,
      pinned: false,
      muted: false,
      updatedAt: '2026-12-09T11:00:00.000Z',
    };
    const memberGroup: ChatGroup = {
      id: 'grp-member',
      name: '前端周会',
      topic: '周会同步',
      unreadCount: 2,
      lastSeq: 5,
      readSeq: 3,
      members: [selfUser, humanYun, claudeAgent],
      ownerId: humanYun.id,
      pinned: true,
      muted: true,
      updatedAt: '2026-12-09T10:30:00.000Z',
    };
    const directChat: ChatGroup = {
      id: 'grp-direct',
      name: 'Claude 架构师',
      topic: '1 对 1',
      unreadCount: 0,
      lastSeq: 1,
      readSeq: 1,
      members: [selfUser, claudeAgent],
      isDirect: true,
      updatedAt: '2026-12-09T10:00:00.000Z',
    };

    render(
      <GroupSidebar
        currentUser={selfUser}
        groups={[ownedGroup, memberGroup, directChat]}
        activeGroupId="grp-owned"
        manualUnreadGroupIds={['grp-direct']}
        onSelectGroup={vi.fn()}
        onOpenCreateGroup={vi.fn()}
        onOpenProfile={vi.fn()}
        onTogglePinGroup={onTogglePinGroup}
        onToggleMuteGroup={onToggleMuteGroup}
        onMarkGroupRead={onMarkGroupRead}
        onMarkGroupUnread={onMarkGroupUnread}
        onHideGroup={onHideGroup}
        onRemoveGroup={onRemoveGroup}
      />
    );

    // Muted group shows BellOff indicator and manual unread group shows badge "1"
    expect(screen.getByLabelText('消息免打扰')).toBeInTheDocument();
    expect(screen.getByLabelText('1 条未读消息')).toHaveTextContent('1');

    // 1. Right-click owned, unpinned, unmuted, read group
    fireEvent.contextMenu(
      screen.getByRole('button', { name: /核心架构群/ }),
      { clientX: 120, clientY: 160 }
    );
    expect(screen.getByRole('menuitem', { name: '置顶聊天' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '消息免打扰' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '标为未读' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '不显示该聊天' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '解散群聊' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: '置顶聊天' }));
    expect(onTogglePinGroup).toHaveBeenCalledWith(ownedGroup);

    fireEvent.contextMenu(screen.getByRole('button', { name: /核心架构群/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: '消息免打扰' }));
    expect(onToggleMuteGroup).toHaveBeenCalledWith(ownedGroup);

    fireEvent.contextMenu(screen.getByRole('button', { name: /核心架构群/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: '标为未读' }));
    expect(onMarkGroupUnread).toHaveBeenCalledWith(ownedGroup);

    fireEvent.contextMenu(screen.getByRole('button', { name: /核心架构群/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: '不显示该聊天' }));
    expect(onHideGroup).toHaveBeenCalledWith(ownedGroup);

    fireEvent.contextMenu(screen.getByRole('button', { name: /核心架构群/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: '解散群聊' }));
    expect(onRemoveGroup).toHaveBeenCalledWith(ownedGroup);

    // 2. Right-click non-owned, pinned, muted, unread group -> shows 取消置顶, 取消免打扰, 标为已读, 退出群聊
    fireEvent.contextMenu(screen.getByRole('button', { name: /前端周会/ }));
    expect(screen.getByRole('menuitem', { name: '取消置顶' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '取消免打扰' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '标为已读' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '退出群聊' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '标为已读' }));
    expect(onMarkGroupRead).toHaveBeenCalledWith(memberGroup);

    // 3. Right-click direct chat (manually unread) -> shows 标为已读 and 删除聊天
    fireEvent.contextMenu(screen.getByRole('button', { name: /Claude 架构师/ }));
    expect(screen.getByRole('menuitem', { name: '标为已读' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '删除聊天' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '删除聊天' }));
    expect(onRemoveGroup).toHaveBeenCalledWith(directChat);
  });

  it('filters hidden groups from main list and restores them via collapsible footer', () => {
    const onSelectGroup = vi.fn();
    const onUnhideGroup = vi.fn();

    render(
      <GroupSidebar
        currentUser={selfUser}
        groups={sampleGroups}
        activeGroupId="grp-1"
        hiddenGroupIds={['grp-2']}
        onSelectGroup={onSelectGroup}
        onOpenCreateGroup={vi.fn()}
        onOpenProfile={vi.fn()}
        onUnhideGroup={onUnhideGroup}
      />
    );

    // Main list shows grp-1, hides grp-2
    expect(screen.getByText('架构评审室')).toBeInTheDocument();
    expect(screen.queryByText('日常随记')).toBeNull();

    // Footer shows collapsed hidden entry
    const footerToggle = screen.getByRole('button', {
      name: /已隐藏 1 个会话/,
    });
    expect(footerToggle).toHaveAttribute('aria-expanded', 'false');

    // Expanding reveals hidden group and clicking restores + selects it
    fireEvent.click(footerToggle);
    expect(footerToggle).toHaveAttribute('aria-expanded', 'true');
    const restoreBtn = screen.getByRole('button', { name: /日常随记/ });
    fireEvent.click(restoreBtn);
    expect(onUnhideGroup).toHaveBeenCalledWith('grp-2');
    expect(onSelectGroup).toHaveBeenCalledWith('grp-2');
  });

  it('pins the header above a dedicated ScrollArea list body with hidden scrollbars and no outer scrollbar-gutter', () => {
    const { container } = render(
      <GroupSidebar
        currentUser={selfUser}
        groups={sampleGroups}
        activeGroupId="grp-1"
        onSelectGroup={vi.fn()}
        onOpenCreateGroup={vi.fn()}
        onOpenProfile={vi.fn()}
      />
    );

    const aside = container.querySelector('aside');
    expect(aside).not.toBeNull();
    expect(aside).toHaveClass('overflow-hidden');
    expect(aside).not.toHaveClass('overflow-y-auto');
    expect(aside).not.toHaveClass('[scrollbar-gutter:stable]');

    const header = aside?.firstElementChild;
    expect(header).not.toBeNull();
    expect(header).toHaveClass('flex-none', 'desktop-drag-region');
    expect(header).not.toHaveClass('sticky');

    const scrollInner = container.querySelector(
      '[data-slot="group-sidebar-scroll"]'
    );
    expect(scrollInner).not.toBeNull();

    const scrollRegion = scrollInner?.parentElement;
    expect(scrollRegion).not.toBeNull();
    expect(scrollRegion).toHaveAttribute('data-slot', 'scroll-shadow');
    expect(scrollRegion).toHaveClass(
      'overflow-y-auto',
      'min-h-0',
      'flex-1',
      '[scrollbar-width:none]',
      '[&::-webkit-scrollbar]:hidden'
    );
    expect(
      (header?.compareDocumentPosition(scrollRegion as Node) ?? 0) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('preserves the message preview with shimmer and renders the 2x2 thinking matrix indicator when agents are thinking', () => {
    const secondAgent = {
      ...claudeAgent,
      id: 'agent-codex',
      name: 'Codex 助手',
      wakeState: 'thinking' as const,
    };
    const thinkingGroups: ChatGroup[] = [
      {
        ...sampleGroups[0],
        id: 'grp-thinking-1',
        name: 'Claude Code',
        lastMessagePreview: '正在排查数据库迁移脚本',
        members: [
          selfUser,
          { ...claudeAgent, wakeState: 'thinking' },
        ],
      },
      {
        ...sampleGroups[1],
        id: 'grp-thinking-2',
        name: '双 Agent 协作群',
        lastMessagePreview: '',
        topic: '',
        members: [
          selfUser,
          { ...claudeAgent, wakeState: 'thinking' },
          secondAgent,
        ],
      },
    ];

    render(
      <GroupSidebar
        currentUser={selfUser}
        groups={thinkingGroups}
        activeGroupId="grp-thinking-1"
        onSelectGroup={vi.fn()}
        onOpenCreateGroup={vi.fn()}
        onOpenProfile={vi.fn()}
      />
    );

    const preview = screen.getByText('正在排查数据库迁移脚本');
    expect(preview).toHaveClass('thinking-shimmer-text');
    expect(screen.queryByText(/位 Agent 正在思考/)).toBeNull();

    const singleIndicator = screen.getByRole('status', {
      name: `${claudeAgent.name} 正在思考…`,
    });
    expect(singleIndicator).toHaveAttribute(
      'data-slot',
      'group-thinking-indicator'
    );
    expect(singleIndicator.querySelectorAll('.thinking-matrix-dot')).toHaveLength(
      4
    );

    const fallbackPreview = screen.getByText('正在思考…');
    expect(fallbackPreview).toHaveClass('thinking-shimmer-text');
    const multiIndicator = screen.getByRole('status', {
      name: `${claudeAgent.name}、Codex 助手 正在思考…`,
    });
    expect(multiIndicator).toHaveTextContent('2');
  });
});
