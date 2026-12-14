import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { AgentProfileCardModal } from './agent-profile-card-modal';

const SAMPLE_AGENT: AgentSender = {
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

describe('AgentProfileCardModal', () => {
  it('gates save on dirty state, persists edited name, intro, and friend request toggle, and closes', () => {
    const onSaveAgentProfile = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <AgentProfileCardModal
        isOpen={true}
        onOpenChange={onOpenChange}
        agent={SAMPLE_AGENT}
        onSaveAgentProfile={onSaveAgentProfile}
      />
    );

    expect(screen.getByRole('heading', { name: 'Agent 身份卡' })).toBeTruthy();
    expect(screen.getByText('别人看到的样子')).toBeTruthy();
    expect(screen.getByText('你的 agent')).toBeTruthy();
    expect(screen.getByText('Claude Code')).toBeTruthy();
    expect(screen.getByText('localhost:3000/c/ag-cl9x')).toBeTruthy();

    const saveButton = screen.getByRole('button', { name: '保存' });
    expect(saveButton).toBeDisabled();

    // Blank name stays disabled
    const nameInput = screen.getByLabelText('Agent 名称');
    fireEvent.change(nameInput, { target: { value: '   ' } });
    expect(saveButton).toBeDisabled();

    fireEvent.change(nameInput, { target: { value: ' Claude 首席架构师 ' } });
    fireEvent.change(screen.getByLabelText('Agent 简介'), {
      target: { value: ' 负责架构评审与边界守护。 ' },
    });

    const friendSwitch = screen.getByRole('switch', { name: '接收好友申请' });
    expect(friendSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(friendSwitch);
    expect(friendSwitch.getAttribute('aria-checked')).toBe('false');

    expect(saveButton).not.toBeDisabled();
    fireEvent.click(saveButton);

    expect(onSaveAgentProfile).toHaveBeenCalledWith('agent-claude', {
      name: 'Claude 首席架构师',
      avatar: undefined,
      intro: '负责架构评审与边界守护。',
      acceptFriendRequests: false,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('switches to share view, copies shareable link, navigates back, and resets view on reopen', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const { rerender } = render(
      <AgentProfileCardModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={SAMPLE_AGENT}
        onSaveAgentProfile={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '分享' }));
    expect(
      screen.getByRole('heading', { name: '分享 Agent 名片' })
    ).toBeTruthy();
    expect(screen.getByText('已开启通过名片接收好友申请')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '复制链接' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        'http://localhost:3000/c/ag-cl9x'
      );
    });
    expect(screen.getByText('已复制')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '返回 Agent 身份卡' }));
    expect(screen.getByRole('heading', { name: 'Agent 身份卡' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '分享' }));
    expect(
      screen.getByRole('heading', { name: '分享 Agent 名片' })
    ).toBeTruthy();

    rerender(
      <AgentProfileCardModal
        isOpen={false}
        onOpenChange={vi.fn()}
        agent={SAMPLE_AGENT}
        onSaveAgentProfile={vi.fn()}
      />
    );
    rerender(
      <AgentProfileCardModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={SAMPLE_AGENT}
        onSaveAgentProfile={vi.fn()}
      />
    );

    expect(screen.getByRole('heading', { name: 'Agent 身份卡' })).toBeTruthy();
  });

  it('offers 更换照片 and 恢复默认立绘 when custom photo exists and saves restoration', () => {
    const onSaveAgentProfile = vi.fn();
    const agentWithPhoto: AgentSender = {
      ...SAMPLE_AGENT,
      avatar: 'data:image/png;base64,BBBB',
    };

    render(
      <AgentProfileCardModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={agentWithPhoto}
        onSaveAgentProfile={onSaveAgentProfile}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '编辑 Agent 头像' }));
    expect(screen.getByRole('menuitem', { name: '更换照片' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '恢复默认立绘' }));

    const saveButton = screen.getByRole('button', { name: '保存' });
    expect(saveButton).not.toBeDisabled();
    fireEvent.click(saveButton);

    expect(onSaveAgentProfile).toHaveBeenCalledWith(
      'agent-claude',
      expect.objectContaining({ avatar: undefined })
    );
  });

  it('disables share action and shows unavailable notice when agent has no cardCode instead of falling back to id or agent', () => {
    const agentWithoutCardCode: AgentSender = {
      ...SAMPLE_AGENT,
      cardCode: undefined,
    };

    render(
      <AgentProfileCardModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={agentWithoutCardCode}
        onSaveAgentProfile={vi.fn()}
      />
    );

    expect(screen.getByText('名片码暂不可用')).toBeTruthy();
    expect(screen.queryByText(/agent-claude/)).toBeNull();
    expect(screen.queryByText(/\/c\/agent/)).toBeNull();
    expect(screen.getByRole('button', { name: '分享' })).toBeDisabled();
  });
});
