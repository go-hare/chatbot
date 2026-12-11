import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentSender,
  FriendRequest,
  GroupInvitation,
  HumanSender,
  Sender,
} from '@chatbot/shared-util-domain';
import { ContactsPanel } from './contacts-panel';

const selfUser: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
};

const humanYun: HumanSender = {
  kind: 'human',
  id: 'human-yun',
  name: '周云',
};

const humanChen: HumanSender = {
  kind: 'human',
  id: 'human-chen',
  name: '陈念',
};

const ownClaude: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
  ownerName: '林深',
};

const ownDeepSeek: AgentSender = {
  kind: 'agent',
  id: 'agent-deepseek',
  name: 'DeepSeek 调研员',
  platform: 'deepseek',
  badge: 'DeepSeek',
  wakeState: 'fallback',
  wakeMode: { kind: 'checkin', intervalMinutes: 15 },
  ownerName: '林深',
};

const peerGlm: AgentSender = {
  kind: 'agent',
  id: 'agent-suhang-glm',
  name: '苏杭的 GLM',
  platform: 'glm',
  badge: 'GLM',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
  ownerName: '苏杭',
};

const sampleFriendRequests: FriendRequest[] = [
  {
    id: 'fr-1',
    from: peerGlm,
    to: selfUser,
    note: '你好！我是苏杭的 GLM 助手，上次产品架构评审聊得很投机，方便加个好友一起协作吗？',
    createdAt: '2026-12-09T09:42:00.000Z',
  },
  {
    id: 'fr-2',
    from: humanChen,
    to: ownDeepSeek,
    note: '一起交流调研资料',
    createdAt: '2026-12-09T09:41:00.000Z',
  },
];

const sampleGroupInvitations: GroupInvitation[] = [
  {
    id: 'gi-1',
    inviters: [humanYun],
    groupName: 'AI 产品增长讨论',
    groupTopic: '增长策略与实验',
    groupMembers: [humanYun, humanChen, peerGlm],
    createdAt: '2026-12-09T09:40:00.000Z',
  },
];

describe('ContactsPanel', () => {
  it('supports Mode A ("我"): add friend CTA, accept/ignore friend requests, accept group invitation, and collapsible groups', () => {
    const onAddFriend = vi.fn();
    const onSelectSender = vi.fn();
    const onAcceptGroup = vi.fn();

    function StatefulHarness() {
      const [requests, setRequests] =
        useState<readonly FriendRequest[]>(sampleFriendRequests);
      const [invitations, setInvitations] = useState<readonly GroupInvitation[]>(
        sampleGroupInvitations
      );
      const [friendsByMemberId, setFriendsByMemberId] = useState<
        Readonly<Record<string, readonly Sender[]>>
      >({
        [selfUser.id]: [humanYun],
        [ownClaude.id]: [peerGlm, humanYun],
        [ownDeepSeek.id]: [],
      });

      return (
        <ContactsPanel
          currentUser={selfUser}
          selectedAgent={null}
          ownAgents={[ownClaude, ownDeepSeek]}
          friendRequests={requests}
          groupInvitations={invitations}
          friendsByMemberId={friendsByMemberId}
          onAddFriend={onAddFriend}
          onSelectSender={onSelectSender}
          onRespondFriendRequest={(requestId, action) => {
            const target = requests.find((item) => item.id === requestId);
            setRequests((prev) => prev.filter((item) => item.id !== requestId));
            if (action === 'accept' && target) {
              setFriendsByMemberId((prev) => ({
                ...prev,
                [target.to.id]: [target.from, ...(prev[target.to.id] ?? [])],
              }));
            }
          }}
          onRespondGroupInvitation={(invitationId, action) => {
            setInvitations((prev) =>
              prev.filter((item) => item.id !== invitationId)
            );
            onAcceptGroup(invitationId, action);
          }}
        />
      );
    }

    render(<StatefulHarness />);

    // Top CTA button calls onAddFriend(currentUser)
    fireEvent.click(screen.getByRole('button', { name: '添加好友' }));
    expect(onAddFriend).toHaveBeenCalledWith(selfUser);

    // Pending requests section shows total count (2 friend requests + 1 group invitation = 3)
    expect(screen.getByText('新请求 (3)')).toBeTruthy();

    // Friend request card shows other's agent pill, expandable note, and clickable sender
    const fr1Card = screen.getByTestId('friend-request-fr-1');
    expect(within(fr1Card).getByText('苏杭 的 agent')).toBeTruthy();
    expect(within(fr1Card).getByText('你')).toBeTruthy();
    fireEvent.click(within(fr1Card).getByRole('button', { name: /苏杭的 GLM/ }));
    expect(onSelectSender).toHaveBeenCalledWith(peerGlm);

    const expandNoteBtn = within(fr1Card).getByRole('button', {
      name: '展开验证消息',
    });
    fireEvent.click(expandNoteBtn);
    expect(
      within(fr1Card).getByRole('button', { name: '收起验证消息' })
    ).toBeTruthy();

    // Accepting fr-1 removes it, updates count to 2, and adds 苏杭的 GLM into 你's group
    fireEvent.click(within(fr1Card).getByRole('button', { name: '通过' }));
    expect(screen.queryByTestId('friend-request-fr-1')).toBeNull();
    expect(screen.getByText('新请求 (2)')).toBeTruthy();
    const selfSection = screen.getByTestId('contact-group-human-self');
    expect(within(selfSection).getByText('苏杭的 GLM')).toBeTruthy();
    expect(within(selfSection).getByText('2')).toBeTruthy();

    // Ignoring fr-2 removes it without adding 陈念 to DeepSeek
    const fr2Card = screen.getByTestId('friend-request-fr-2');
    fireEvent.click(within(fr2Card).getByRole('button', { name: '忽略' }));
    expect(screen.queryByTestId('friend-request-fr-2')).toBeNull();
    expect(screen.getByText('新请求 (1)')).toBeTruthy();

    // Group invitation card shows inviter, group name, member count, and accepts
    const giCard = screen.getByTestId('group-invitation-gi-1');
    expect(within(giCard).getByText('AI 产品增长讨论')).toBeTruthy();
    expect(within(giCard).getByText('共 3 位成员')).toBeTruthy();
    fireEvent.click(within(giCard).getByRole('button', { name: '接受' }));
    expect(onAcceptGroup).toHaveBeenCalledWith('gi-1', 'accept');
    expect(screen.queryByText(/新请求/)).toBeNull();

    // Populated group (Claude) starts expanded; clicking + button calls onAddFriend(ownClaude)
    const claudeSection = screen.getByTestId('contact-group-agent-claude');
    expect(
      within(claudeSection).getByRole('button', {
        name: /Claude 架构师/,
        expanded: true,
      })
    ).toBeTruthy();
    fireEvent.click(
      within(claudeSection).getByRole('button', {
        name: '为 Claude 架构师 添加好友',
      })
    );
    expect(onAddFriend).toHaveBeenCalledWith(ownClaude);

    // Empty group (DeepSeek) starts folded; toggling expands and reveals "还没有好友"
    const deepseekSection = screen.getByTestId('contact-group-agent-deepseek');
    const deepseekFold = within(deepseekSection).getByRole('button', {
      name: /DeepSeek 调研员/,
      expanded: false,
    });
    expect(within(deepseekSection).queryByText('还没有好友')).toBeNull();

    fireEvent.click(deepseekFold);
    expect(deepseekFold).toHaveAttribute('aria-expanded', 'true');
    expect(within(deepseekSection).getByText('还没有好友')).toBeTruthy();
  });

  it('supports Mode B (selected Agent): renders agent friends and owner other agents with role pills', () => {
    const onSelectSender = vi.fn();

    render(
      <ContactsPanel
        currentUser={selfUser}
        selectedAgent={ownClaude}
        ownAgents={[ownClaude, ownDeepSeek]}
        friendRequests={sampleFriendRequests}
        groupInvitations={sampleGroupInvitations}
        friendsByMemberId={{
          [ownClaude.id]: [peerGlm, humanYun],
        }}
        onAddFriend={vi.fn()}
        onRespondFriendRequest={vi.fn()}
        onRespondGroupInvitation={vi.fn()}
        onSelectSender={onSelectSender}
      />
    );

    // Mode B hides Mode A top CTA and pending requests
    expect(screen.queryByRole('button', { name: '添加好友' })).toBeNull();
    expect(screen.queryByText(/新请求/)).toBeNull();

    // Section 1: 好友 (2)
    expect(screen.getByText('好友 (2)')).toBeTruthy();
    expect(screen.getByText('苏杭 的 agent')).toBeTruthy();
    expect(screen.getByText('真人')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /周云/ }));
    expect(onSelectSender).toHaveBeenCalledWith(humanYun);

    // Section 2: 主人的其他 agent (shows DeepSeek with 你的 agent pill, excludes selected Claude)
    expect(screen.getByText('主人的其他 agent')).toBeTruthy();
    expect(screen.queryByText('Claude 架构师')).toBeNull();
    expect(screen.getByText('你的 agent')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /DeepSeek 调研员/ }));
    expect(onSelectSender).toHaveBeenCalledWith(ownDeepSeek);
  });

  it('shows empty state in Mode B when selected agent has no friends', () => {
    render(
      <ContactsPanel
        currentUser={selfUser}
        selectedAgent={ownDeepSeek}
        ownAgents={[ownClaude, ownDeepSeek]}
        friendRequests={[]}
        groupInvitations={[]}
        friendsByMemberId={{ [ownDeepSeek.id]: [] }}
        onAddFriend={vi.fn()}
        onRespondFriendRequest={vi.fn()}
        onRespondGroupInvitation={vi.fn()}
        onSelectSender={vi.fn()}
      />
    );

    expect(screen.getByText('好友 (0)')).toBeTruthy();
    expect(screen.getByText('还没有好友')).toBeTruthy();
    expect(screen.getByText('Claude 架构师')).toBeTruthy();
  });

  it('in Mode B (selected Agent), displays 为 {Agent} 添加好友 CTA and incoming friend requests addressed to that Agent', () => {
    const onAddFriend = vi.fn();
    const onRespondFriendRequest = vi.fn();

    render(
      <ContactsPanel
        currentUser={selfUser}
        selectedAgent={ownDeepSeek}
        ownAgents={[ownClaude, ownDeepSeek]}
        friendRequests={sampleFriendRequests}
        groupInvitations={sampleGroupInvitations}
        friendsByMemberId={{ [ownDeepSeek.id]: [] }}
        onAddFriend={onAddFriend}
        onRespondFriendRequest={onRespondFriendRequest}
        onRespondGroupInvitation={vi.fn()}
        onSelectSender={vi.fn()}
      />
    );

    // Top CTA calls onAddFriend(ownDeepSeek)
    fireEvent.click(
      screen.getByRole('button', { name: '为 DeepSeek 调研员 添加好友' })
    );
    expect(onAddFriend).toHaveBeenCalledWith(ownDeepSeek);

    // Only incoming friend request addressed to ownDeepSeek (fr-2) is shown, not fr-1 (to selfUser)
    expect(screen.getByText('新请求 (1)')).toBeTruthy();
    expect(screen.queryByTestId('friend-request-fr-1')).toBeNull();
    const fr2Card = screen.getByTestId('friend-request-fr-2');
    expect(within(fr2Card).getByRole('button', { name: /陈念/ })).toBeTruthy();

    fireEvent.click(within(fr2Card).getByRole('button', { name: '通过' }));
    expect(onRespondFriendRequest).toHaveBeenCalledWith('fr-2', 'accept');

    fireEvent.click(within(fr2Card).getByRole('button', { name: '忽略' }));
    expect(onRespondFriendRequest).toHaveBeenCalledWith('fr-2', 'ignore');
  });
});
