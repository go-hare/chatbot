import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetSettingsStore } from '@chatbot/settings-data-access';
import {
  DEFAULT_USER_SETTINGS,
  type AuthAccount,
  type HumanSender,
} from '@chatbot/shared-util-domain';
import { SettingsModal } from './settings-modal';

const CURRENT_USER: HumanSender = {
  kind: 'human',
  id: 'user-self',
  name: '林深',
  isSelf: true,
};

const AUTH_ACCOUNT: AuthAccount = {
  userId: 'user-self',
  username: 'linshen',
  email: 'lin@pachat.local',
  user: CURRENT_USER,
};

describe('SettingsModal', () => {
  afterEach(() => {
    resetSettingsStore();
  });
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

  it('displays authAccount email/username, manages PAT tokens, and triggers logout', async () => {
    const onOpenChange = vi.fn();
    const onLogout = vi.fn();

    render(
      <SettingsModal
        isOpen={true}
        onOpenChange={onOpenChange}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={vi.fn()}
        currentUser={CURRENT_USER}
        authAccount={AUTH_ACCOUNT}
        onLogout={onLogout}
      />
    );

    expect(screen.getByText('lin@pachat.local · @linshen')).toBeTruthy();

    // Drill into Daemon PAT subpage
    fireEvent.click(
      screen.getByRole('button', { name: /访问令牌（Daemon PAT）/ })
    );
    expect(
      screen.getByRole('heading', { name: '访问令牌（Daemon PAT）' })
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText('令牌名称'), {
      target: { value: 'MacBook Pro Daemon' },
    });
    fireEvent.change(screen.getByLabelText('有效期'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: '生成令牌' }));

    const banner = await screen.findByRole('status', {
      name: '新生成的访问令牌',
    });
    expect(banner.textContent).toContain(
      '令牌仅展示这一次，请立即保存用于本地 Daemon 登录'
    );
    expect(banner.textContent).toContain('pat_mock_');
    expect(screen.getByText('MacBook Pro Daemon')).toBeTruthy();
    expect(screen.getByText('生效中')).toBeTruthy();

    // Revoke token
    fireEvent.click(screen.getByRole('button', { name: '吊销' }));
    await waitFor(() => {
      expect(screen.getByText('已吊销')).toBeTruthy();
    });

    // Navigate back and click 退出登录
    fireEvent.click(screen.getByRole('button', { name: '返回偏好设置' }));
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));

    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onLogout).toHaveBeenCalledTimes(1);
    });
  });
});
