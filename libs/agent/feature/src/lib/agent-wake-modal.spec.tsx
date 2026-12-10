import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { AvatarThemeProvider } from '@chatbot/shared-ui';
import { AgentWakeModal } from './agent-wake-modal';

const CLAUDE_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
};

describe('AgentWakeModal', () => {
  it('switches to checkin tier, updates interval selection, saves new wake mode, and closes', async () => {
    const onSaveWakeMode = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();

    render(
      <AvatarThemeProvider value="crosspet">
        <AgentWakeModal
          isOpen={true}
          onOpenChange={onOpenChange}
          agent={CLAUDE_AGENT}
          onSaveWakeMode={onSaveWakeMode}
        />
      </AvatarThemeProvider>
    );

    expect(screen.getByText('Claude 架构师')).toBeTruthy();
    expect(screen.queryByRole('group', { name: '选择巡检间隔' })).toBeNull();

    // Select "定时巡检" tier to reveal interval segmented control
    fireEvent.click(screen.getByRole('radio', { name: /定时巡检/ }));
    expect(screen.getByRole('group', { name: '选择巡检间隔' })).toBeTruthy();

    // Change interval to 30 分钟
    fireEvent.click(screen.getByRole('button', { name: '30 分钟' }));
    expect(
      screen.getByRole('button', { name: '30 分钟' }).getAttribute('aria-pressed')
    ).toBe('true');

    // Save wake settings
    fireEvent.click(screen.getByRole('button', { name: '保存唤醒设置' }));

    await waitFor(() => {
      expect(onSaveWakeMode).toHaveBeenCalledWith('agent-claude', {
        kind: 'checkin',
        intervalMinutes: 30,
      });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it('supports switching to paused tier cleanly', async () => {
    const onSaveWakeMode = vi.fn().mockResolvedValue(undefined);

    render(
      <AgentWakeModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        onSaveWakeMode={onSaveWakeMode}
      />
    );

    fireEvent.click(screen.getByRole('radio', { name: /已暂停/ }));
    fireEvent.click(screen.getByRole('button', { name: '保存唤醒设置' }));

    await waitFor(() => {
      expect(onSaveWakeMode).toHaveBeenCalledWith('agent-claude', {
        kind: 'paused',
      });
    });
  });

  it('does not preventDefault on Enter/Space when focused on nested interval buttons', () => {
    render(
      <AgentWakeModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        onSaveWakeMode={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const checkinRadio = screen.getByRole('radio', { name: /定时巡检/ });
    // Keyboard activation directly on the radio itself is handled & prevented
    const radioSpaceEvent = new KeyboardEvent('keydown', {
      key: ' ',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      checkinRadio.dispatchEvent(radioSpaceEvent);
    });
    expect(radioSpaceEvent.defaultPrevented).toBe(true);

    // Focusing/activating a nested interval button must NOT have default prevented by outer radio
    const intervalBtn = screen.getByRole('button', { name: '30 分钟' });
    const enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      intervalBtn.dispatchEvent(enterEvent);
    });
    expect(enterEvent.defaultPrevented).toBe(false);

    const spaceEvent = new KeyboardEvent('keydown', {
      key: ' ',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      intervalBtn.dispatchEvent(spaceEvent);
    });
    expect(spaceEvent.defaultPrevented).toBe(false);
  });

  it('surfaces role="alert" error message and keeps modal open when saving wake mode fails', async () => {
    const onSaveWakeMode = vi
      .fn()
      .mockRejectedValue(new Error('唤醒配置更新失败'));
    const onOpenChange = vi.fn();

    render(
      <AgentWakeModal
        isOpen={true}
        onOpenChange={onOpenChange}
        agent={CLAUDE_AGENT}
        onSaveWakeMode={onSaveWakeMode}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '保存唤醒设置' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('唤醒配置更新失败');
    });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
