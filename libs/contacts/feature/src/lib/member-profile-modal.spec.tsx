import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSender, HumanSender } from '@chatbot/shared-util-domain';
import { MemberProfileModal } from './member-profile-modal';

const SELF_HUMAN: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
  intro: '全栈架构师，专注多 Agent 协作工具与桌面端交互设计。',
  acceptFriendRequests: true,
  cardCode: 'ls8x2k',
};

const PEER_HUMAN: HumanSender = {
  kind: 'human',
  id: 'human-yun',
  name: '周云',
  intro: '前端基础设施负责人，偏爱类型安全与克制的工程架构。',
  acceptFriendRequests: true,
  cardCode: 'zy4k9m',
};

const OWN_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
  intro: '专注系统架构设计、模块边界审查与复杂方案拆解。',
  acceptFriendRequests: true,
  cardCode: 'ag-cl9x',
  ownerName: '林深',
};

const OTHER_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-other-ds',
  name: 'DeepSeek 助手',
  platform: 'deepseek',
  badge: 'DeepSeek',
  wakeState: 'fallback',
  wakeMode: { kind: 'checkin', intervalMinutes: 15 },
  intro: '擅长长文档检索与竞品分析。',
  acceptFriendRequests: false,
  cardCode: 'ag-ext1',
  ownerName: '苏杭',
};

describe('MemberProfileModal', () => {
  it('renders self human profile with 真人 + 我 pills and triggers onEditSelf', () => {
    const onEditSelf = vi.fn();

    render(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={SELF_HUMAN}
        onEditSelf={onEditSelf}
      />
    );

    expect(screen.getByRole('heading', { name: '林深' })).toBeTruthy();
    expect(screen.getByText('真人')).toBeTruthy();
    expect(screen.getByText('我')).toBeTruthy();
    expect(screen.getByText(SELF_HUMAN.intro ?? '')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '编辑我的资料' }));
    expect(onEditSelf).toHaveBeenCalledTimes(1);
  });

  it('renders own agent profile with status ring, platform badge, 你的 agent pill, and handoff actions', () => {
    const onMessageSender = vi.fn();
    const onEditAgentCard = vi.fn();
    const onOpenAgentSettings = vi.fn();

    const { rerender } = render(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={OWN_AGENT}
        isOwnAgent={true}
        onMessageSender={onMessageSender}
        onEditAgentCard={onEditAgentCard}
        onOpenAgentSettings={onOpenAgentSettings}
      />
    );

    expect(screen.getByRole('heading', { name: 'Claude 架构师' })).toBeTruthy();
    expect(screen.getByText('Claude Code')).toBeTruthy();
    expect(screen.getByText('你的 agent')).toBeTruthy();
    expect(
      document.querySelector('[data-status-ring="online"]')
    ).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '发私聊' }));
    expect(onMessageSender).toHaveBeenCalledWith(OWN_AGENT);

    fireEvent.click(screen.getByRole('button', { name: '编辑身份卡' }));
    expect(onEditAgentCard).toHaveBeenCalledWith(OWN_AGENT);

    fireEvent.click(screen.getByRole('button', { name: 'Agent 设置' }));
    expect(onOpenAgentSettings).toHaveBeenCalledWith(OWN_AGENT);

    // Status ring updates for thinking and offline states
    rerender(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={{ ...OWN_AGENT, wakeState: 'thinking' }}
        isOwnAgent={true}
      />
    );
    expect(
      document.querySelector('[data-status-ring="thinking"]')
    ).not.toBeNull();

    rerender(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={{ ...OWN_AGENT, wakeState: 'offline', wakeMode: { kind: 'paused' } }}
        isOwnAgent={true}
      />
    );
    expect(
      document.querySelector('[data-status-ring="offline"]')
    ).not.toBeNull();
  });

  it('renders peer human and other agent profiles with 发消息, toggleable 加好友, and copy card link', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const onMessageSender = vi.fn();

    const { rerender } = render(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={PEER_HUMAN}
        onMessageSender={onMessageSender}
      />
    );

    expect(screen.getByRole('heading', { name: '周云' })).toBeTruthy();
    expect(screen.getByText('真人')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '发消息' }));
    expect(onMessageSender).toHaveBeenCalledWith(PEER_HUMAN);

    const addFriendBtn = screen.getByRole('button', { name: '加好友' });
    fireEvent.click(addFriendBtn);
    expect(screen.getByText('已发送好友申请')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '复制名片链接' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        'http://localhost:3000/c/zy4k9m'
      );
    });

    // Other user's agent shows owner pill, amber checkin ring, and disabled friend request when acceptFriendRequests is false
    rerender(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={OTHER_AGENT}
        isOwnAgent={false}
        onMessageSender={onMessageSender}
      />
    );

    expect(screen.getByText('苏杭 的 agent')).toBeTruthy();
    expect(screen.getByText('DeepSeek')).toBeTruthy();
    expect(
      document.querySelector('[data-status-ring="checkin"]')
    ).not.toBeNull();
    expect(
      screen.getByRole('button', { name: '暂不接收好友' })
    ).toBeDisabled();
  });

  it('drills into read-only 技能与插件 view for other users agents without exposing settings, env, mcp, or delete actions', () => {
    const peerAgentWithSkills: AgentSender = {
      ...OTHER_AGENT,
      skills: [
        {
          id: 'sk-1',
          key: 'doc-search',
          name: '长文档检索',
          description: '支持跨文档语义定位与摘要',
          root: 'workspace',
          enabled: true,
        },
        {
          id: 'sk-2',
          key: 'disabled-secret',
          name: '未启用内部技能',
          description: '不应公开展示',
          root: 'workspace',
          enabled: false,
        },
      ],
      runtimeSkills: [
        {
          id: 'sk-3',
          key: 'pstack-audit',
          name: 'pstack 质量审查',
          description: '自动审查交付产物',
          root: 'plugin',
          plugin: 'pstack',
          enabled: true,
        },
      ],
    };

    render(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={peerAgentWithSkills}
        isOwnAgent={false}
      />
    );

    expect(screen.getByText('苏杭 的 agent')).toBeTruthy();
    expect(screen.getByText('1 个技能 · 1 个插件')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /技能与插件/ }));
    expect(
      screen.getByRole('heading', { name: 'DeepSeek 助手 的技能与插件' })
    ).toBeTruthy();
    expect(screen.getByText('长文档检索')).toBeTruthy();
    expect(screen.getByText('pstack 质量审查')).toBeTruthy();
    expect(screen.getByText('skill')).toBeTruthy();
    expect(screen.getByText('plugin · pstack')).toBeTruthy();
    expect(screen.queryByText('未启用内部技能')).toBeNull();

    // Strictly read-only: no settings, env, MCP, or delete controls
    expect(screen.queryByRole('button', { name: '设置' })).toBeNull();
    expect(screen.queryByText(/环境变量/)).toBeNull();
    expect(screen.queryByText(/MCP/)).toBeNull();
    expect(screen.queryByRole('button', { name: /删除/ })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.getByRole('heading', { name: 'DeepSeek 助手' })).toBeTruthy();
  });

  it('supports persistent friend relation states: none (callback + error), outgoing_pending, incoming_pending, and friend removal', async () => {
    const onSendFriendRequest = vi
      .fn()
      .mockRejectedValueOnce(new Error('对方暂不接收好友申请'))
      .mockResolvedValueOnce(undefined);
    const onAcceptFriendRequest = vi.fn().mockResolvedValue(undefined);
    const onRemoveFriend = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={PEER_HUMAN}
        relationStatus="none"
        onSendFriendRequest={onSendFriendRequest}
        onAcceptFriendRequest={onAcceptFriendRequest}
        onRemoveFriend={onRemoveFriend}
      />
    );

    // Server error surfaces in alert and does not flip button to sent
    fireEvent.click(screen.getByRole('button', { name: '加好友' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('对方暂不接收好友申请');
    });
    expect(screen.getByRole('button', { name: '加好友' })).toBeTruthy();

    // Retry succeeds -> transitions to disabled 已发送好友申请
    fireEvent.click(screen.getByRole('button', { name: '加好友' }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '已发送好友申请' })
      ).toBeDisabled();
    });
    expect(onSendFriendRequest).toHaveBeenCalledWith(PEER_HUMAN);

    // incoming_pending renders 通过好友申请 and invokes onAcceptFriendRequest
    rerender(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={PEER_HUMAN}
        relationStatus="incoming_pending"
        incomingRequestId="fr-inc-1"
        onAcceptFriendRequest={onAcceptFriendRequest}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '通过好友申请' }));
    await waitFor(() => {
      expect(onAcceptFriendRequest).toHaveBeenCalledWith('fr-inc-1');
      expect(screen.getByRole('button', { name: '删除好友' })).toBeTruthy();
    });

    // friend renders 删除好友 -> confirmation -> invokes onRemoveFriend
    rerender(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={PEER_HUMAN}
        relationStatus="friend"
        onRemoveFriend={onRemoveFriend}
      />
    );
    expect(screen.queryByRole('button', { name: '加好友' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '删除好友' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => {
      expect(onRemoveFriend).toHaveBeenCalledWith(PEER_HUMAN);
      expect(screen.getByRole('button', { name: '加好友' })).toBeTruthy();
    });
  });

  it('transitions directly to friend when onSendFriendRequest returns autoAccepted: true and ignores stale async completions after switching member', async () => {
    const onSendFriendRequest = vi.fn().mockResolvedValueOnce({
      request: {
        id: 'fr-auto-1',
        from: SELF_HUMAN,
        to: PEER_HUMAN,
        createdAt: '2026-12-11T00:00:00.000Z',
      },
      autoAccepted: true,
    });

    const { rerender } = render(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={PEER_HUMAN}
        relationStatus="none"
        onSendFriendRequest={onSendFriendRequest}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '加好友' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '删除好友' })).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: '已发送好友申请' })).toBeNull();

    // Switching member mid-flight ignores stale failure from previous member
    let rejectStale!: (reason?: unknown) => void;
    const pendingSend = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectStale = reject;
        })
    );
    const secondPeer: HumanSender = {
      ...PEER_HUMAN,
      id: 'human-suhang',
      name: '苏杭',
    };
    const thirdPeer: HumanSender = {
      ...PEER_HUMAN,
      id: 'human-chen',
      name: '陈念',
    };

    rerender(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={secondPeer}
        relationStatus="none"
        onSendFriendRequest={pendingSend}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '加好友' }));

    rerender(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={thirdPeer}
        relationStatus="none"
        onSendFriendRequest={pendingSend}
      />
    );

    rejectStale(new Error('旧成员请求失败'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: '加好友' })).toBeEnabled();
  });

  it('hides the copy card link button when member has no cardCode instead of falling back to internal id', () => {
    const memberWithoutCardCode: HumanSender = {
      kind: 'human',
      id: 'human-no-card',
      name: '无名片成员',
      intro: '还没有名片码',
      acceptFriendRequests: true,
    };

    const { rerender } = render(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={memberWithoutCardCode}
      />
    );

    expect(screen.queryByRole('button', { name: '复制名片链接' })).toBeNull();

    const agentWithoutCardCode: AgentSender = {
      ...OWN_AGENT,
      id: 'agent-no-card',
      cardCode: undefined,
    };

    rerender(
      <MemberProfileModal
        isOpen={true}
        onOpenChange={vi.fn()}
        member={agentWithoutCardCode}
        isOwnAgent={true}
      />
    );

    expect(screen.queryByRole('button', { name: '复制名片链接' })).toBeNull();
  });
});
