import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatGroup } from '@chatbot/shared-domain';
import { GroupSidebar } from './group-sidebar';

const sampleGroups: ChatGroup[] = [
  {
    id: 'grp-1',
    name: '架构评审室',
    topic: 'Nx 模块边界审查',
    unreadCount: 3,
    lastSeq: 5,
    readSeq: 2,
    members: [
      {
        kind: 'agent',
        id: 'agent-claude',
        name: 'Claude 架构师',
        platform: 'Anthropic',
        badge: 'Claude',
        wakeState: 'online',
      },
    ],
    pinned: true,
    updatedAt: '2026-12-09T09:30:00.000Z',
  },
  {
    id: 'grp-2',
    name: '日常随记',
    topic: '个人笔记',
    unreadCount: 0,
    lastSeq: 1,
    readSeq: 1,
    members: [],
    updatedAt: '2026-12-09T08:00:00.000Z',
  },
];

describe('GroupSidebar', () => {
  it('filters groups by search query and emits selection callback', () => {
    const onSelectGroup = vi.fn();
    render(
      <GroupSidebar
        currentUser={{ kind: 'human', id: 'u1', name: '林深', isSelf: true }}
        groups={sampleGroups}
        activeGroupId="grp-1"
        onSelectGroup={onSelectGroup}
        onOpenCreateGroup={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    );

    expect(screen.getByText('3')).toBeTruthy();

    const searchInput = screen.getByPlaceholderText('搜索群聊、话题或 Agent…');
    fireEvent.change(searchInput, { target: { value: '随记' } });

    expect(screen.queryByText('架构评审室')).toBeNull();
    const targetButton = screen.getByText('日常随记');
    fireEvent.click(targetButton);
    expect(onSelectGroup).toHaveBeenCalledWith('grp-2');
  });
});
