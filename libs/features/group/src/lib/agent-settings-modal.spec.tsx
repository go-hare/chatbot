import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSender } from '@chatbot/shared-domain';
import { AgentSettingsModal } from './agent-settings-modal';

const CLAUDE_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
};

const DEEPSEEK_CHECKIN_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-deepseek',
  name: 'DeepSeek 调研员',
  platform: 'deepseek',
  badge: 'DeepSeek',
  wakeState: 'fallback',
  wakeMode: { kind: 'checkin', intervalMinutes: 15 },
};

const PAUSED_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-kimi',
  name: 'Kimi 助手',
  platform: 'kimi',
  badge: 'Kimi',
  wakeState: 'offline',
  wakeMode: { kind: 'paused' },
};

describe('AgentSettingsModal', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders centered header, standalone platform card, and switches platform inline', () => {
    const onUpdateAgentPlatform = vi.fn();
    const { rerender } = render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={1}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
        onUpdateAgentPlatform={onUpdateAgentPlatform}
      />
    );

    expect(screen.getByRole('heading', { name: 'Claude' })).toBeTruthy();
    expect(screen.getByText('Claude Code · 在 1 个群里')).toBeTruthy();
    expect(screen.getByText('平台')).toBeTruthy();
    expect(screen.getByText('Claude Code')).toBeTruthy();
    expect(screen.getByText('克劳德·科德')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(screen.getByRole('group', { name: '选择 Agent 平台' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }));
    expect(onUpdateAgentPlatform).toHaveBeenCalledWith(
      'agent-claude',
      'deepseek',
      'DeepSeek'
    );
    expect(screen.queryByRole('group', { name: '选择 Agent 平台' })).toBeNull();

    rerender(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={{ ...CLAUDE_AGENT, platform: 'deepseek', badge: 'DeepSeek' }}
        groupCount={1}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
        onUpdateAgentPlatform={onUpdateAgentPlatform}
      />
    );

    expect(screen.getByText('DeepSeek · 在 1 个群里')).toBeTruthy();
    expect(screen.getByText('深度求索')).toBeTruthy();
  });

  it('renders wake status pill, runs simulated test wake without opening wake modal, and opens wake modal on row click', () => {
    vi.useFakeTimers();
    const onOpenWakeModal = vi.fn();

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={3}
        onOpenWakeModal={onOpenWakeModal}
        onReconnectAgent={vi.fn()}
      />
    );

    expect(screen.getByText('随时待命')).toBeTruthy();
    expect(screen.getByText('刚刚来过')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '测试叫醒' }));
    expect(onOpenWakeModal).not.toHaveBeenCalled();
    expect(screen.getByText('正在发送叫醒信号…')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(450);
    });

    expect(screen.getByText('测试叫醒成功 · 280ms 响应')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '状态' }));
    expect(onOpenWakeModal).toHaveBeenCalledWith(CLAUDE_AGENT);
  });

  it('renders checkin and paused status pills for non-oncall agents', () => {
    const { rerender } = render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={DEEPSEEK_CHECKIN_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
      />
    );

    expect(screen.getByText('定时巡检')).toBeTruthy();

    rerender(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={PAUSED_AGENT}
        groupCount={1}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
      />
    );

    expect(screen.getByText('已暂停')).toBeTruthy();
    expect(screen.getByText('月之暗面')).toBeTruthy();
  });

  it('handles identity card copy, reconnect action, and delete agent notice', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const onReconnectAgent = vi.fn();

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={onReconnectAgent}
      />
    );

    expect(screen.queryByText('agent-claude')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /身份卡/ }));
    expect(screen.getByText('agent-claude')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '复制身份卡' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining('Claude Code')
      );
      expect(screen.getByText('已复制身份卡')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /重新接入/ }));
    expect(onReconnectAgent).toHaveBeenCalledWith(CLAUDE_AGENT);

    fireEvent.click(screen.getByRole('button', { name: /删除 agent/ }));
    expect(screen.getByText(/当前处于演示环境/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '知道了' }));
    expect(screen.queryByText(/当前处于演示环境/)).toBeNull();
  });
});
