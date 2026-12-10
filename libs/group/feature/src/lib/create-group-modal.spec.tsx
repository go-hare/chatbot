import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { AvatarThemeProvider } from '@chatbot/shared-ui';
import { CreateGroupModal } from './create-group-modal';

const AGENTS: readonly AgentSender[] = [
  {
    kind: 'agent',
    id: 'agent-claude',
    name: 'Claude 架构师',
    platform: 'claude',
    badge: 'Claude',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'agent-codex',
    name: 'Codex 工程师',
    platform: 'codex',
    badge: 'Codex',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'agent-antigravity',
    name: 'Antigravity 设计师',
    platform: 'antigravity',
    badge: 'Antigravity',
    wakeState: 'online',
  },
];

describe('CreateGroupModal', () => {
  it('allows picking a category, toggling CrossPet agents, and submitting the new group', async () => {
    const onCreateGroup = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();

    render(
      <AvatarThemeProvider value="crosspet">
        <CreateGroupModal
          isOpen={true}
          onOpenChange={onOpenChange}
          availableAgents={AGENTS}
          onCreateGroup={onCreateGroup}
        />
      </AvatarThemeProvider>
    );

    expect(screen.getByText('新建协作群聊')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('群聊名称'), {
      target: { value: '视觉体验专项' },
    });
    fireEvent.click(screen.getByRole('radio', { name: '设计创意' }));
    fireEvent.change(screen.getByLabelText('群聊议题（可选）'), {
      target: { value: '统一弹窗动效与层级' },
    });

    // Deselect Codex (preselected) and select Antigravity
    fireEvent.click(screen.getByRole('button', { name: 'Codex 工程师' }));
    fireEvent.click(screen.getByRole('button', { name: 'Antigravity 设计师' }));

    fireEvent.click(screen.getByRole('button', { name: '创建群聊' }));

    await waitFor(() => {
      expect(onCreateGroup).toHaveBeenCalledWith({
        name: '视觉体验专项',
        topic: '统一弹窗动效与层级',
        category: '设计创意',
        agentIds: ['agent-claude', 'agent-antigravity'],
      });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it('renders an empty agent state when no agents are available and displays an alert on submit error', async () => {
    const onCreateGroup = vi
      .fn()
      .mockRejectedValueOnce(new Error('创建群聊服务异常'));
    const onOpenChange = vi.fn();

    render(
      <AvatarThemeProvider value="crosspet">
        <CreateGroupModal
          isOpen={true}
          onOpenChange={onOpenChange}
          availableAgents={[]}
          onCreateGroup={onCreateGroup}
        />
      </AvatarThemeProvider>
    );

    expect(screen.getByText(/还没有已接入的 Agent/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('群聊名称'), {
      target: { value: '错误测试群' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建群聊' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('创建群聊服务异常');
    });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
