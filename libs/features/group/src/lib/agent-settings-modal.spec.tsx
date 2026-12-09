import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSender } from '@chatbot/shared-domain';
import { AgentSettingsModal } from './agent-settings-modal';

const CLAUDE_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  wakeMode: { kind: 'checkin', intervalMinutes: 15 },
};

describe('AgentSettingsModal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders agent header, wake status summary, and routes wake and reconnect actions', () => {
    const onOpenWakeModal = vi.fn();
    const onReconnectAgent = vi.fn();

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={3}
        onOpenWakeModal={onOpenWakeModal}
        onReconnectAgent={onReconnectAgent}
      />
    );

    expect(screen.getByRole('heading', { name: 'Claude 架构师' })).toBeTruthy();
    expect(screen.getByText('Claude · 在 3 个群中')).toBeTruthy();
    expect(screen.getAllByText('每 15 分钟巡检').length).toBeGreaterThanOrEqual(
      2
    );

    fireEvent.click(screen.getByRole('button', { name: /唤醒与在线设置/ }));
    expect(onOpenWakeModal).toHaveBeenCalledWith(CLAUDE_AGENT);

    fireEvent.click(
      screen.getByRole('button', { name: /重新连接 \/ 找回 Token/ })
    );
    expect(onReconnectAgent).toHaveBeenCalledWith(CLAUDE_AGENT);
  });

  it('toggles inline profile card with clipboard copy and demo remove notice', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
      />
    );

    expect(screen.queryByText('agent-claude')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /资料名片/ }));
    expect(screen.getByText('agent-claude')).toBeTruthy();
    expect(screen.getByText('claude')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '复制资料名片' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining('Claude 架构师')
      );
      expect(screen.getByText('已复制名片')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /移除 Agent/ }));
    expect(screen.getByText(/当前处于演示环境/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '知道了' }));
    expect(screen.queryByText(/当前处于演示环境/)).toBeNull();
  });
});
