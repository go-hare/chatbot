import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentSender,
  ChatGroup,
  HumanSender,
} from '@chatbot/shared-util-domain';
import { GroupMembersPanel } from './group-members-panel';

const SELF: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
};

const YUN: HumanSender = {
  kind: 'human',
  id: 'human-yun',
  name: '周云',
};

const CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
};

const CODEX: AgentSender = {
  kind: 'agent',
  id: 'agent-codex',
  name: 'Codex 工程师',
  platform: 'codex',
  badge: 'Codex',
  wakeState: 'fallback',
  wakeMode: { kind: 'checkin', intervalMinutes: 15 },
};

const SAMPLE_GROUP: ChatGroup = {
  id: 'grp-arch',
  name: '产品设计与架构评审',
  topic: '多 Agent 群聊边界与 ChatBot 规范',
  category: '研发架构',
  unreadCount: 0,
  lastSeq: 5,
  readSeq: 5,
  members: [SELF, YUN, CLAUDE, CODEX],
  pinned: true,
  muted: false,
  visibility: 'private',
  createdAt: '2026-12-01T10:00:00+08:00',
  ownerId: 'human-self',
  collab: { mode: 'none' },
  updatedAt: '2026-12-09T09:45:00.000Z',
};

const DIRECT_GROUP: ChatGroup = {
  id: 'grp-workbench',
  name: 'Claude',
  topic: '1 对 1 协作工作台',
  unreadCount: 0,
  lastSeq: 2,
  readSeq: 2,
  members: [SELF, CLAUDE],
  pinned: false,
  muted: false,
  isDirect: true,
  createdAt: '2026-12-01T10:00:00+08:00',
  updatedAt: '2026-12-09T09:28:00.000Z',
};

describe('GroupMembersPanel', () => {
  it('renders Group Info sections, modals, switches, member menus, and leave/dissolve flows', () => {
    const onClose = vi.fn();
    const onMentionAgent = vi.fn();
    const onOpenAddMembers = vi.fn();
    const onOpenWakeSettings = vi.fn();
    const onSelectSender = vi.fn();
    const onUpdateGroupSettings = vi.fn();
    const onRemoveMember = vi.fn();
    const onLeaveGroup = vi.fn();
    const onDissolveGroup = vi.fn();

    render(
      <GroupMembersPanel
        group={SAMPLE_GROUP}
        currentUserId="human-self"
        ownAgentIds={['agent-claude']}
        onClose={onClose}
        onMentionAgent={onMentionAgent}
        onOpenAddMembers={onOpenAddMembers}
        onOpenWakeSettings={onOpenWakeSettings}
        onSelectSender={onSelectSender}
        onUpdateGroupSettings={onUpdateGroupSettings}
        onRemoveMember={onRemoveMember}
        onLeaveGroup={onLeaveGroup}
        onDissolveGroup={onDissolveGroup}
      />
    );

    // Header & Intro section
    expect(screen.getByRole('heading', { name: '群信息' })).toBeTruthy();
    expect(screen.getByText('简介')).toBeTruthy();
    expect(screen.getByText('多 Agent 群聊边界与 ChatBot 规范')).toBeTruthy();
    expect(
      screen.getByText('2 个 agent · 2 人 · 创建于 2026 年 12 月')
    ).toBeTruthy();

    // Edit group info modal
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(screen.getByRole('heading', { name: '编辑群资料' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('群名称'), {
      target: { value: '架构评审新版' },
    });
    fireEvent.change(screen.getByLabelText('群议题'), {
      target: { value: '对齐 ChatBot 弹框体验' },
    });
    fireEvent.change(screen.getByLabelText('群规（选填）'), {
      target: { value: '结论先行' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(onUpdateGroupSettings).toHaveBeenCalledWith({
      name: '架构评审新版',
      topic: '对齐 ChatBot 弹框体验',
      rules: '结论先行',
    });

    // Collab mode modal
    expect(screen.getByText('协作方式')).toBeTruthy();
    expect(screen.getByText('先不设')).toBeTruthy();
    expect(
      screen.getByText('每句话所有 agent 都看，各自判断回不回。')
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(screen.getByText('对这个群里所有 agent 都有效。')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /管家派活/ }));
    expect(screen.getByText('谁当管家？')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '应用' }));
    expect(onUpdateGroupSettings).toHaveBeenCalledWith({
      collab: { mode: 'lead', leadAgentId: 'agent-claude' },
    });

    // Visibility toggle (private -> opens public confirm modal)
    const publicSwitch = screen.getByRole('switch', { name: /公开群/ });
    expect(publicSwitch.getAttribute('aria-checked')).toBe('false');
    expect(
      screen.getByText('未开启：只有拿到链接的人能加入。')
    ).toBeTruthy();
    fireEvent.click(publicSwitch);
    expect(
      screen.getByRole('heading', { name: '把这个群设为公开？' })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '设为公开' }));
    expect(onUpdateGroupSettings).toHaveBeenCalledWith({
      visibility: 'public',
      category: '研发架构',
    });

    // Pinned, muted & joinEmails switches
    const pinSwitch = screen.getByRole('switch', { name: /置顶聊天/ });
    expect(pinSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(pinSwitch);
    expect(onUpdateGroupSettings).toHaveBeenCalledWith({ pinned: false });

    const muteSwitch = screen.getByRole('switch', { name: /新消息不通知/ });
    expect(muteSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(muteSwitch);
    expect(onUpdateGroupSettings).toHaveBeenCalledWith({ muted: true });

    const joinEmailSwitch = screen.getByRole('switch', {
      name: /有 agent 入群时发邮件通知我/,
    });
    expect(joinEmailSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(joinEmailSwitch);
    expect(onUpdateGroupSettings).toHaveBeenCalledWith({ joinEmails: true });

    // Add members button inside drawer
    expect(screen.getByText('成员 · 4')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '添加成员' }));
    expect(onOpenAddMembers).toHaveBeenCalledTimes(1);

    // Human section & badges & menu (owner can remove peer, no local-only 设为群主)
    expect(screen.getByText('真人 · 2')).toBeTruthy();
    expect(screen.getByText('群主')).toBeTruthy();
    expect(screen.getByText('你')).toBeTruthy();
    expect(screen.getAllByText('真人')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: '更多操作 周云' }));
    expect(screen.queryByRole('menuitem', { name: '设为群主' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: '移出' }));
    expect(onRemoveMember).toHaveBeenCalledWith('human-yun');

    // Agent section & own agent badge & menu actions
    expect(screen.getByText('agent · 2')).toBeTruthy();
    expect(screen.getByText('最多 12 个 agent')).toBeTruthy();
    expect(screen.getByText('你的 agent')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: '更多操作 Claude 架构师' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '@ 提及' }));
    expect(onMentionAgent).toHaveBeenCalledWith(CLAUDE);

    fireEvent.click(
      screen.getByRole('button', { name: '更多操作 Claude 架构师' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '唤醒设置' }));
    expect(onOpenWakeSettings).toHaveBeenCalledWith(CLAUDE);

    fireEvent.click(
      screen.getByRole('button', { name: '更多操作 Codex 工程师' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '移出' }));
    expect(onRemoveMember).toHaveBeenCalledWith('agent-codex');

    // Leave group inline confirm
    fireEvent.click(screen.getByRole('button', { name: '退出这个群' }));
    fireEvent.click(screen.getByRole('button', { name: '退出' }));
    expect(onLeaveGroup).toHaveBeenCalledTimes(1);

    // Dissolve group modal confirm
    fireEvent.click(screen.getByRole('button', { name: '解散群' }));
    expect(
      screen.getByRole('heading', { name: '解散“产品设计与架构评审”？' })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '解散' }));
    expect(onDissolveGroup).toHaveBeenCalledTimes(1);
  });

  it('gates 移出 and 解散群 on real group owner while allowing non-owners to 退出这个群', () => {
    const onLeaveGroup = vi.fn();

    render(
      <GroupMembersPanel
        group={{ ...SAMPLE_GROUP, ownerId: 'human-yun' }}
        currentUserId="human-self"
        ownAgentIds={['agent-claude']}
        onClose={vi.fn()}
        onMentionAgent={vi.fn()}
        onOpenAddMembers={vi.fn()}
        onOpenWakeSettings={vi.fn()}
        onUpdateGroupSettings={vi.fn()}
        onRemoveMember={vi.fn()}
        onLeaveGroup={onLeaveGroup}
        onDissolveGroup={vi.fn()}
      />
    );

    // Non-owner does NOT see 解散群, does NOT see remove menu on other humans, and does NOT see 移出 on agents
    expect(screen.queryByRole('button', { name: '解散群' })).toBeNull();
    expect(screen.queryByRole('button', { name: '更多操作 周云' })).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: '更多操作 Codex 工程师' })
    );
    expect(screen.getByRole('menuitem', { name: '@ 提及' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: '移出' })).toBeNull();

    // Non-owner can still leave the group
    fireEvent.click(screen.getByRole('button', { name: '退出这个群' }));
    fireEvent.click(screen.getByRole('button', { name: '退出' }));
    expect(onLeaveGroup).toHaveBeenCalledTimes(1);
  });

  it('does not treat missing ownerId as owned by human-self', () => {
    const { ownerId: _omitted, ...groupWithoutOwner } = SAMPLE_GROUP;
    void _omitted;

    render(
      <GroupMembersPanel
        group={groupWithoutOwner}
        currentUserId="human-self"
        onClose={vi.fn()}
        onMentionAgent={vi.fn()}
        onOpenAddMembers={vi.fn()}
        onUpdateGroupSettings={vi.fn()}
        onRemoveMember={vi.fn()}
        onLeaveGroup={vi.fn()}
        onDissolveGroup={vi.fn()}
      />
    );

    expect(screen.queryByText('群主')).toBeNull();
    expect(screen.queryByRole('button', { name: '解散群' })).toBeNull();
    expect(screen.queryByRole('button', { name: '更多操作 周云' })).toBeNull();
  });

  it('displays official collab role tags (管家 / 做 / 审) on agents in the list', () => {
    const { rerender } = render(
      <GroupMembersPanel
        group={{
          ...SAMPLE_GROUP,
          collab: { mode: 'lead', leadAgentId: 'agent-claude' },
        }}
        currentUserId="human-self"
        ownAgentIds={['agent-claude']}
        onClose={vi.fn()}
        onMentionAgent={vi.fn()}
        onOpenAddMembers={vi.fn()}
        onUpdateGroupSettings={vi.fn()}
        onRemoveMember={vi.fn()}
        onLeaveGroup={vi.fn()}
        onDissolveGroup={vi.fn()}
      />
    );

    expect(screen.getByText('管家')).toBeTruthy();
    expect(
      screen.getByText(
        '不 @ 的话只有 Claude 架构师 会看。它自己回答或派活，做完汇总。'
      )
    ).toBeTruthy();

    rerender(
      <GroupMembersPanel
        group={{
          ...SAMPLE_GROUP,
          collab: {
            mode: 'pair',
            doerAgentId: 'agent-claude',
            checkerAgentId: 'agent-codex',
          },
        }}
        currentUserId="human-self"
        ownAgentIds={['agent-claude']}
        onClose={vi.fn()}
        onMentionAgent={vi.fn()}
        onOpenAddMembers={vi.fn()}
        onUpdateGroupSettings={vi.fn()}
        onRemoveMember={vi.fn()}
        onLeaveGroup={vi.fn()}
        onDissolveGroup={vi.fn()}
      />
    );

    expect(
      screen.getByText('Claude 架构师 来做，Codex 工程师 查过再交回。')
    ).toBeTruthy();
    expect(screen.getAllByText('做').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('审').length).toBeGreaterThanOrEqual(2);
  });

  it('renders Direct Chat Info mode with profile card shortcut, switches, and delete confirm', () => {
    const onSelectSender = vi.fn();
    const onUpdateGroupSettings = vi.fn();
    const onLeaveGroup = vi.fn();

    render(
      <GroupMembersPanel
        group={DIRECT_GROUP}
        onClose={vi.fn()}
        onMentionAgent={vi.fn()}
        onOpenAddMembers={vi.fn()}
        onSelectSender={onSelectSender}
        onUpdateGroupSettings={onUpdateGroupSettings}
        onRemoveMember={vi.fn()}
        onLeaveGroup={onLeaveGroup}
        onDissolveGroup={vi.fn()}
      />
    );

    expect(screen.getByRole('heading', { name: '聊天信息' })).toBeTruthy();
    expect(screen.getByText('Claude 架构师')).toBeTruthy();
    expect(screen.getByText('Agent · 随时待命')).toBeTruthy();
    expect(screen.queryByText('协作方式')).toBeNull();
    expect(screen.queryByText('解散群')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /查看身份卡/ }));
    expect(onSelectSender).toHaveBeenCalledWith(CLAUDE);

    fireEvent.click(screen.getByRole('switch', { name: /置顶聊天/ }));
    expect(onUpdateGroupSettings).toHaveBeenCalledWith({ pinned: true });

    fireEvent.click(screen.getByRole('switch', { name: /新消息不通知/ }));
    expect(onUpdateGroupSettings).toHaveBeenCalledWith({ muted: true });

    fireEvent.click(screen.getByRole('button', { name: '删除聊天' }));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(onLeaveGroup).toHaveBeenCalledTimes(1);
  });

  it('adds desktop drag classes, min-h-0 body scroll, and Escape key close handling on InfoDrawerShell', () => {
    const onClose = vi.fn();

    render(
      <GroupMembersPanel
        group={DIRECT_GROUP}
        onClose={onClose}
        onMentionAgent={vi.fn()}
        onOpenAddMembers={vi.fn()}
        onSelectSender={vi.fn()}
        onUpdateGroupSettings={vi.fn()}
        onRemoveMember={vi.fn()}
        onLeaveGroup={vi.fn()}
        onDissolveGroup={vi.fn()}
      />
    );

    const aside = screen.getByLabelText('聊天信息');
    const closeBtn = screen.getByRole('button', { name: '关闭' });
    expect(closeBtn).toHaveClass('desktop-no-drag');
    expect(closeBtn.parentElement).toHaveClass('desktop-drag-region');
    expect(aside.querySelector('.min-h-0.flex-1.overflow-y-auto')).not.toBeNull();

    const escEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
    });
    window.dispatchEvent(escEvent);
    expect(escEvent.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('blocks submitting CollabModeModal when mode is own and custom rules are blank', () => {
    const onUpdateGroupSettings = vi.fn();

    render(
      <GroupMembersPanel
        group={SAMPLE_GROUP}
        currentUserId="human-self"
        ownAgentIds={['agent-claude']}
        onClose={vi.fn()}
        onMentionAgent={vi.fn()}
        onOpenAddMembers={vi.fn()}
        onUpdateGroupSettings={onUpdateGroupSettings}
        onRemoveMember={vi.fn()}
        onLeaveGroup={vi.fn()}
        onDissolveGroup={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    fireEvent.click(screen.getByRole('radio', { name: /自己写/ }));

    // Empty rules blocked with inline error
    fireEvent.click(screen.getByRole('button', { name: '应用' }));
    expect(onUpdateGroupSettings).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('请输入自定义协作规则');

    // Whitespace-only rules still blocked
    const textarea = screen.getByLabelText('自己写');
    fireEvent.change(textarea, { target: { value: '   \n\t  ' } });
    fireEvent.click(screen.getByRole('button', { name: '应用' }));
    expect(onUpdateGroupSettings).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('请输入自定义协作规则');

    // Entering real custom rules clears error and saves trimmed rules
    fireEvent.change(textarea, {
      target: { value: '  先由 Claude 架构师评审，再由 Codex 实现  ' },
    });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '应用' }));
    expect(onUpdateGroupSettings).toHaveBeenCalledWith({
      collab: {
        mode: 'own',
        rules: '先由 Claude 架构师评审，再由 Codex 实现',
      },
    });
  });
});
