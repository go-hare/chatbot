import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSender, ChatGroup } from '@chatbot/shared-domain';
import { GroupSidebar } from './group-sidebar';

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
    members: [
      { kind: 'human', id: 'u1', name: '林深', isSelf: true },
      claudeAgent,
    ],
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
  it('renders IM conversation rows, handles group selection, settings triggers, and switches to contacts tab', () => {
    const onSelectGroup = vi.fn();
    const onOpenCreateGroup = vi.fn();
    const onOpenSettings = vi.fn();
    const onContactAgent = vi.fn();

    render(
      <GroupSidebar
        currentUser={{ kind: 'human', id: 'u1', name: '林深', isSelf: true }}
        availableAgents={[claudeAgent]}
        groups={sampleGroups}
        activeGroupId="grp-1"
        onSelectGroup={onSelectGroup}
        onOpenCreateGroup={onOpenCreateGroup}
        onOpenSettings={onOpenSettings}
        onContactAgent={onContactAgent}
      />
    );

    expect(screen.getByText('你的全部群')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText('示例')).toBeTruthy();
    expect(screen.getByText('Claude: @林深 请检查最新边界规则')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '打开偏好设置' }));
    fireEvent.click(screen.getByRole('button', { name: '偏好设置' }));
    expect(onOpenSettings).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByText('日常随记'));
    expect(onSelectGroup).toHaveBeenCalledWith('grp-2');

    fireEvent.click(screen.getByRole('button', { name: /建群/ }));
    expect(onOpenCreateGroup).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('tab', { name: '通讯录' }));
    fireEvent.click(screen.getByText('Claude 架构师'));
    expect(onContactAgent).toHaveBeenCalledWith(claudeAgent);
  });

  it('renders clean agent header and opens AgentSettingsModal when an agent identity is selected', () => {
    const onOpenSettings = vi.fn();
    const onOpenAgentSettings = vi.fn();

    render(
      <GroupSidebar
        currentUser={{ kind: 'human', id: 'u1', name: '林深', isSelf: true }}
        selectedAgent={claudeAgent}
        availableAgents={[claudeAgent]}
        groups={sampleGroups}
        activeGroupId="grp-1"
        onSelectGroup={vi.fn()}
        onOpenCreateGroup={vi.fn()}
        onOpenSettings={onOpenSettings}
        onOpenAgentSettings={onOpenAgentSettings}
      />
    );

    expect(screen.getByText('Claude 架构师')).toBeTruthy();
    expect(screen.getByText('Claude · 在 1 个群中')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /设置 .* 的唤醒模式/ })
    ).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: '打开 Claude 架构师 设置' })
    );
    expect(onOpenAgentSettings).toHaveBeenCalledWith(claudeAgent);
    expect(onOpenSettings).not.toHaveBeenCalled();
  });
});
