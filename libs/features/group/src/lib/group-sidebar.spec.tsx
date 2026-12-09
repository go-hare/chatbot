import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentSender,
  ChatGroup,
  FriendRequest,
  GroupInvitation,
  HumanSender,
} from '@chatbot/shared-domain';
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

const sampleFriendRequests: FriendRequest[] = [
  {
    id: 'fr-1',
    from: humanYun,
    to: selfUser,
    note: '一起协作',
    createdAt: '2026-12-09T09:30:00.000Z',
  },
];

const sampleGroupInvitations: GroupInvitation[] = [
  {
    id: 'gi-1',
    inviters: [humanYun],
    groupName: 'AI 产品增长讨论',
    groupTopic: '增长讨论',
    groupMembers: [humanYun, claudeAgent],
    createdAt: '2026-12-09T09:20:00.000Z',
  },
];

describe('GroupSidebar', () => {
  it('renders IM conversation rows, pending contacts badge, and delegates contacts tab interactions', () => {
    const onSelectGroup = vi.fn();
    const onOpenCreateGroup = vi.fn();
    const onOpenProfile = vi.fn();
    const onSelectSender = vi.fn();
    const onAddFriend = vi.fn();

    render(
      <GroupSidebar
        currentUser={selfUser}
        availableAgents={[claudeAgent]}
        friendRequests={sampleFriendRequests}
        groupInvitations={sampleGroupInvitations}
        friendsByMemberId={{ [selfUser.id]: [humanYun] }}
        groups={sampleGroups}
        activeGroupId="grp-1"
        onSelectGroup={onSelectGroup}
        onOpenCreateGroup={onOpenCreateGroup}
        onOpenProfile={onOpenProfile}
        onSelectSender={onSelectSender}
        onAddFriend={onAddFriend}
      />
    );

    expect(screen.getByText('你的全部群')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText('示例')).toBeTruthy();
    expect(screen.getByText('Claude: @林深 请检查最新边界规则')).toBeTruthy();
    expect(screen.getByTestId('contacts-pending-badge')).toHaveTextContent('2');

    fireEvent.click(screen.getByRole('button', { name: '打开你的资料' }));
    fireEvent.click(screen.getByRole('button', { name: '你的资料' }));
    expect(onOpenProfile).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByText('日常随记'));
    expect(onSelectGroup).toHaveBeenCalledWith('grp-2');

    fireEvent.click(screen.getByRole('button', { name: /建群/ }));
    expect(onOpenCreateGroup).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('tab', { name: /通讯录/ }));
    expect(screen.getByText('新请求 (2)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '添加好友' }));
    expect(onAddFriend).toHaveBeenCalledWith(selfUser);

    fireEvent.click(screen.getByRole('button', { name: /周云.*人类/ }));
    expect(onSelectSender).toHaveBeenCalledWith(humanYun);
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
        availableAgents={[claudeAgent]}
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

    // Regular group keeps its group name, while DM with currentUser renders as "你" with currentUser avatar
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

    // Agent with 0 groups displays Pachat empty count copy
    rerender(
      <GroupSidebar
        currentUser={selfUser}
        selectedAgent={claudeAgent}
        availableAgents={[claudeAgent]}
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
});
