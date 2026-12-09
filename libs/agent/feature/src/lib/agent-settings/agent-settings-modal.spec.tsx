import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSender } from '@chatbot/shared-util-domain';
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

const GLM_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-glm',
  name: 'GLM 助手',
  platform: 'glm',
  badge: 'GLM',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
};

describe('AgentSettingsModal', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders centered header, standalone platform card, and switches primary platform inline', () => {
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

  it('expands 更多平台 drawer, selects secondary and 未列出 / 其他平台 options, auto-expands for secondary platforms, and cancels without changing', () => {
    const onUpdateAgentPlatform = vi.fn();
    const { rerender } = render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
        onUpdateAgentPlatform={onUpdateAgentPlatform}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(screen.queryByRole('button', { name: 'GLM' })).toBeNull();

    // Cancel closes without invoking callback
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('group', { name: '选择 Agent 平台' })).toBeNull();
    expect(onUpdateAgentPlatform).not.toHaveBeenCalled();

    // Expand 更多平台 drawer and pick GLM
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    fireEvent.click(screen.getByRole('button', { name: '更多平台' }));
    expect(screen.getByRole('button', { name: 'GLM' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Grok' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '豆包' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'MiniMax' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '未列出 / 其他平台' })
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '未列出 / 其他平台' }));
    expect(onUpdateAgentPlatform).toHaveBeenCalledWith(
      'agent-claude',
      'other',
      'Agent'
    );

    // Secondary platform agent auto-expands 更多平台 when picker opens
    rerender(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={GLM_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
        onUpdateAgentPlatform={onUpdateAgentPlatform}
      />
    );

    expect(screen.getByText('智谱清言')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(screen.getByRole('button', { name: 'GLM' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'GLM' }).getAttribute('aria-pressed')
    ).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: '豆包' }));
    expect(onUpdateAgentPlatform).toHaveBeenCalledWith(
      'agent-glm',
      'doubao',
      '豆包'
    );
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

  it('hands off 身份卡 row to onOpenProfileCard, triggers reconnect, and toggles delete notice', () => {
    const onOpenProfileCard = vi.fn();
    const onReconnectAgent = vi.fn();

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
        onOpenProfileCard={onOpenProfileCard}
        onReconnectAgent={onReconnectAgent}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /身份卡/ }));
    expect(onOpenProfileCard).toHaveBeenCalledWith(CLAUDE_AGENT);

    fireEvent.click(screen.getByRole('button', { name: /重新接入/ }));
    expect(onReconnectAgent).toHaveBeenCalledWith(CLAUDE_AGENT);

    fireEvent.click(screen.getByRole('button', { name: /删除 agent/ }));
    expect(screen.getByText(/当前处于演示环境/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '知道了' }));
    expect(screen.queryByText(/当前处于演示环境/)).toBeNull();
  });
});
