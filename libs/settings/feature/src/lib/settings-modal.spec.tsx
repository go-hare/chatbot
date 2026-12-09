import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_USER_SETTINGS,
  type HumanSender,
} from '@chatbot/shared-util-domain';
import { SettingsModal } from './settings-modal';

const CURRENT_USER: HumanSender = {
  kind: 'human',
  id: 'user-self',
  name: '林深',
  isSelf: true,
};

describe('SettingsModal', () => {
  it('renders single-column grouped list without horizontal tabs and toggles switches', () => {
    const onUpdateSettings = vi.fn();

    render(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={onUpdateSettings}
        currentUser={CURRENT_USER}
      />
    );

    expect(screen.getByText('偏好设置')).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getAllByText('林深').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('个人账号 · 所有群聊')).toBeTruthy();
    expect(screen.getByText(/宿主环境：/)).toBeTruthy();
    expect(
      screen.getByText(
        'Chatbot 0.1.0 · CrossPet 立绘 CC BY-NC-SA 4.0（非商业使用）'
      )
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('switch', { name: '自动展开长消息' }));
    expect(onUpdateSettings).toHaveBeenCalledWith({
      expandLongMessages: false,
    });

    fireEvent.click(screen.getByRole('switch', { name: '紧凑信息流' }));
    expect(onUpdateSettings).toHaveBeenCalledWith({ density: 'compact' });

    fireEvent.click(screen.getByRole('switch', { name: '后台消息通知' }));
    expect(onUpdateSettings).toHaveBeenCalledWith({
      notificationsEnabled: false,
    });

    fireEvent.click(screen.getByRole('switch', { name: '提示音' }));
    expect(onUpdateSettings).toHaveBeenCalledWith({ soundEnabled: true });

    fireEvent.click(screen.getByRole('switch', { name: '语音听写入口' }));
    expect(onUpdateSettings).toHaveBeenCalledWith({
      voiceDictationEnabled: false,
    });

    fireEvent.click(
      screen.getByRole('switch', { name: '本地 Agent 兜底监听' })
    );
    expect(onUpdateSettings).toHaveBeenCalledWith({
      localAgentFallbackConsent: true,
    });
  });

  it('drills into languages and avatarTheme subpages, navigates back, and resets on close/reopen', () => {
    const onUpdateSettings = vi.fn();
    const { rerender } = render(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={onUpdateSettings}
        currentUser={CURRENT_USER}
      />
    );

    expect(screen.queryByRole('button', { name: '返回偏好设置' })).toBeNull();

    // Drill into languages
    fireEvent.click(screen.getByRole('button', { name: /语言/ }));
    expect(screen.getByRole('heading', { name: '语言' })).toBeTruthy();
    expect(
      screen.getByRole('radio', { name: '简体中文' }).getAttribute('aria-checked')
    ).toBe('true');

    fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    expect(onUpdateSettings).toHaveBeenCalledWith({ locale: 'en' });

    fireEvent.click(screen.getByRole('radio', { name: '日本語' }));
    expect(onUpdateSettings).toHaveBeenCalledWith({ locale: 'ja' });

    // Back to main
    fireEvent.click(screen.getByRole('button', { name: '返回偏好设置' }));
    expect(screen.getByRole('heading', { name: '偏好设置' })).toBeTruthy();

    // Drill into avatarTheme
    fireEvent.click(screen.getByRole('button', { name: /形象风格/ }));
    expect(screen.getByRole('heading', { name: '形象风格' })).toBeTruthy();
    expect(screen.getByText(/CC BY-NC-SA 4\.0/)).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /极简图标/ }));
    expect(onUpdateSettings).toHaveBeenCalledWith({ avatarTheme: 'minimal' });

    // Close and reopen resets page to main
    rerender(
      <SettingsModal
        isOpen={false}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={onUpdateSettings}
        currentUser={CURRENT_USER}
      />
    );
    rerender(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={onUpdateSettings}
        currentUser={CURRENT_USER}
      />
    );

    expect(screen.getByRole('heading', { name: '偏好设置' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '返回偏好设置' })).toBeNull();
  });
});
