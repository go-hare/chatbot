import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resetSettingsStore,
  useSettingsStore,
} from '@chatbot/settings-data-access';
import type { AppUpdateState } from '@chatbot/shared-util-desktop';
import {
  DEFAULT_USER_SETTINGS,
  type AuthAccount,
  type DaemonRuntimeStatus,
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
  email: 'lin@chatbot.local',
  user: CURRENT_USER,
};

describe('SettingsModal', () => {
  afterEach(() => {
    resetSettingsStore();
    vi.restoreAllMocks();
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
    expect(screen.getByRole('heading', { name: '通知' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '通知与语音' })).toBeNull();
    expect(screen.getByText('ChatBot v0.0.1')).toBeTruthy();
    expect(screen.getByText('ChatBot 0.0.1')).toBeTruthy();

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

    expect(screen.queryByRole('switch', { name: '语音听写入口' })).toBeNull();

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

    const englishOption = screen.getByRole('radio', {
      name: /English.*敬请期待/,
    }) as HTMLButtonElement;
    const japaneseOption = screen.getByRole('radio', {
      name: /日本語.*敬请期待/,
    }) as HTMLButtonElement;
    expect(englishOption.disabled).toBe(true);
    expect(englishOption).toHaveAttribute('aria-disabled', 'true');
    expect(japaneseOption.disabled).toBe(true);
    expect(japaneseOption).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(englishOption);
    fireEvent.click(japaneseOption);
    expect(onUpdateSettings).not.toHaveBeenCalled();

    // Back to main
    fireEvent.click(screen.getByRole('button', { name: '返回偏好设置' }));
    expect(screen.getByRole('heading', { name: '偏好设置' })).toBeTruthy();

    // Drill into avatarTheme
    fireEvent.click(screen.getByRole('button', { name: /形象风格/ }));
    expect(screen.getByRole('heading', { name: '形象风格' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Q 版形象/ })).toBeTruthy();
    expect(screen.queryByText(/CC BY-NC-SA 4\.0/)).toBeNull();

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

    expect(screen.getByText('lin@chatbot.local · @linshen')).toBeTruthy();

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

  it('displays live runtime status on main row, renders grouped runtimes with refresh, and generates one-click PAT CLI commands', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const liveRuntimes: DaemonRuntimeStatus[] = [
      {
        runtimeId: 'rt-claude-01',
        agentId: 'agent-claude',
        platform: 'claude',
        daemonId: 'daemon-macbook-pro-abcdef123456',
        online: true,
      },
      {
        runtimeId: 'rt-codex-02',
        agentId: 'agent-codex',
        platform: 'codex',
        daemonId: 'daemon-macbook-pro-abcdef123456',
        online: true,
      },
      {
        runtimeId: 'rt-antigravity-03',
        agentId: 'agent-antigravity',
        platform: 'antigravity',
        daemonId: 'daemon-macbook-pro-abcdef123456',
        online: true,
      },
      {
        runtimeId: 'rt-opencode-04',
        agentId: 'agent-opencode',
        platform: 'opencode',
        daemonId: 'daemon-macbook-pro-abcdef123456',
        online: true,
      },
    ];

    let callCount = 0;
    const loadRuntimesSpy = vi
      .spyOn(useSettingsStore.getState(), 'loadDaemonRuntimes')
      .mockImplementation(async () => {
        callCount += 1;
        const next = callCount === 1 ? [] : liveRuntimes;
        useSettingsStore.setState({
          daemonRuntimes: next,
          daemonRuntimesLoading: false,
        });
        return next;
      });

    const createPatSpy = vi
      .spyOn(useSettingsStore.getState(), 'createPersonalAccessToken')
      .mockResolvedValue({
        token: {
          id: 'pat-rt-1',
          userId: 'user-self',
          name: 'Runtime Daemon',
          tokenPrefix: 'pat_live_rt1',
          createdAt: '2026-12-09T12:00:00.000Z',
        },
        plainToken: 'pat_live_rt1_secret_token',
      });

    render(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={vi.fn()}
        currentUser={CURRENT_USER}
        authAccount={AUTH_ACCOUNT}
      />
    );

    const runtimesRow = screen.getByRole('button', { name: /运行时/ });
    await waitFor(() => {
      expect(loadRuntimesSpy).toHaveBeenCalledTimes(1);
      expect(runtimesRow.textContent).toContain('未连接');
    });

    // Open Runtimes subpage (initially empty)
    fireEvent.click(runtimesRow);
    expect(screen.getByRole('heading', { name: '运行时' })).toBeTruthy();
    expect(screen.getByTestId('runtimes-online-count').textContent).toContain(
      '0 个在线'
    );
    expect(screen.getByText('暂未检测到在线运行环境')).toBeTruthy();

    // Refresh loads 4 live runtimes grouped under friendly host name
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(loadRuntimesSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('runtimes-online-count').textContent).toContain(
        '4 个在线'
      );
    });

    const hostCard = screen.getByTestId(
      'runtime-host-daemon-macbook-pro-abcdef123456'
    );
    expect(hostCard.textContent).toContain('macbook-pro');
    expect(hostCard.textContent).toContain('在线');
    expect(hostCard.textContent).toContain('Claude');
    expect(hostCard.textContent).toContain('Codex');
    expect(hostCard.textContent).toContain('Antigravity');
    expect(hostCard.textContent).toContain('OpenCode');
    expect(hostCard.textContent).toContain('rt-claude-01');
    expect(hostCard.textContent).toContain('rt-opencode-04');

    // Navigate back to main page and confirm live count badge on row
    fireEvent.click(screen.getByRole('button', { name: '返回偏好设置' }));
    expect(screen.getByRole('button', { name: /运行时/ }).textContent).toContain(
      '4 个在线'
    );

    // Re-enter Runtimes and generate one-click PAT CLI commands
    fireEvent.click(screen.getByRole('button', { name: /运行时/ }));
    fireEvent.click(
      screen.getByRole('button', { name: /生成接入命令（自动签发 PAT）/ })
    );

    await waitFor(() => {
      expect(createPatSpy).toHaveBeenCalledWith('Runtime Daemon');
      const commandBlock = screen.getByTestId('runtime-cli-commands');
      expect(commandBlock.textContent).toContain(
        'chatbot-daemon login --server'
      );
      expect(commandBlock.textContent).toContain(
        '--token pat_live_rt1_secret_token'
      );
      expect(commandBlock.textContent).toContain('\nchatbot-daemon start');
    });

    fireEvent.click(screen.getByRole('button', { name: '复制命令' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining(
          '--token pat_live_rt1_secret_token\nchatbot-daemon start'
        )
      );
      expect(screen.getByText('已复制命令')).toBeTruthy();
    });

    // Jump to PAT management page from amber notice link
    fireEvent.click(
      screen.getByRole('button', {
        name: /前往「访问令牌（Daemon PAT）」管理或吊销/,
      })
    );
    expect(
      screen.getByRole('heading', { name: '访问令牌（Daemon PAT）' })
    ).toBeTruthy();
  });

  it('opens directly on the requested initialPage when provided', async () => {
    render(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        initialPage="runtimes"
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={vi.fn()}
        currentUser={CURRENT_USER}
      />
    );

    expect(screen.getByRole('heading', { name: '运行时' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '返回偏好设置' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '返回偏好设置' }));
    expect(screen.getByRole('heading', { name: '偏好设置' })).toBeTruthy();
  });

  it('drills into appearance theme subpage and updates all 4 theme modes', () => {
    const onUpdateSettings = vi.fn();
    render(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={{ ...DEFAULT_USER_SETTINGS, theme: 'pure-white' }}
        onUpdateSettings={onUpdateSettings}
        currentUser={CURRENT_USER}
      />
    );

    const appearanceRow = screen.getByRole('button', { name: /外观主题/ });
    expect(appearanceRow.textContent).toContain('纯白');

    fireEvent.click(appearanceRow);
    expect(screen.getByRole('heading', { name: '外观主题' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: '选择外观主题' })).toBeTruthy();
    expect(
      screen.getByRole('radio', { name: /纯白/ }).getAttribute('aria-checked')
    ).toBe('true');

    fireEvent.click(screen.getByRole('radio', { name: /默认/ }));
    expect(onUpdateSettings).toHaveBeenCalledWith({ theme: 'light' });

    fireEvent.click(screen.getByRole('radio', { name: /跟随系统/ }));
    expect(onUpdateSettings).toHaveBeenCalledWith({ theme: 'system' });

    fireEvent.click(screen.getByRole('radio', { name: /^暗黑/ }));
    expect(onUpdateSettings).toHaveBeenCalledWith({ theme: 'dark' });
  });

  it('sends test notification with silent matching soundEnabled and shows desktop feedback', async () => {
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const originalBridge = window.chatbotDesktop;
    window.chatbotDesktop = {
      getCapabilities: () => ({
        isDesktop: true,
        platform: 'electron-mac',
        supportsNativeNotifications: true,
        supportsLocalAgentFallback: true,
        supportsGlobalShortcut: false,
        supportsNativeWebView: true,
        supportsDaemonManager: true,
        supportsTrafficLightInset: true,
        isFullscreen: false,
      }),
      showNotification,
      setBadgeCount: vi.fn().mockResolvedValue(undefined),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: false }),
      openExternal: vi.fn().mockResolvedValue(true),
    };

    try {
      const { rerender } = render(
        <SettingsModal
          isOpen={true}
          onOpenChange={vi.fn()}
          settings={{ ...DEFAULT_USER_SETTINGS, soundEnabled: false }}
          onUpdateSettings={vi.fn()}
          currentUser={CURRENT_USER}
        />
      );

      expect(
        screen.getByText('窗口切到后台或非当前会话收到回复时弹出系统通知')
      ).toBeTruthy();
      expect(
        screen.getByText('弹出系统通知时播放系统提示音（关闭则静音横幅）')
      ).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: /发送测试通知/ }));

      await waitFor(() => {
        expect(showNotification).toHaveBeenCalledWith({
          title: 'ChatBot',
          subtitle: '系统提醒测试',
          body: '桌面端系统通知已就绪，收到新消息时会在这里提醒你。',
          silent: true,
        });
        expect(screen.getByRole('status').textContent).toBe(
          '已发送测试通知；若未弹出，请在系统设置 → 通知中允许 ChatBot'
        );
      });

      rerender(
        <SettingsModal
          isOpen={true}
          onOpenChange={vi.fn()}
          settings={{ ...DEFAULT_USER_SETTINGS, soundEnabled: true }}
          onUpdateSettings={vi.fn()}
          currentUser={CURRENT_USER}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /发送测试通知/ }));

      await waitFor(() => {
        expect(showNotification).toHaveBeenLastCalledWith({
          title: 'ChatBot',
          subtitle: '系统提醒测试',
          body: '桌面端系统通知已就绪，收到新消息时会在这里提醒你。',
          silent: false,
        });
      });
    } finally {
      window.chatbotDesktop = originalBridge;
    }
  });

  it('requests browser notification permission and reports denied status in browser mode', async () => {
    const requestPermission = vi.fn().mockResolvedValue('denied');
    const MockNotification = vi.fn() as unknown as typeof Notification;
    Object.defineProperty(MockNotification, 'permission', {
      configurable: true,
      value: 'default',
    });
    Object.defineProperty(MockNotification, 'requestPermission', {
      configurable: true,
      value: requestPermission,
    });
    vi.stubGlobal('Notification', MockNotification);

    try {
      render(
        <SettingsModal
          isOpen={true}
          onOpenChange={vi.fn()}
          settings={{ ...DEFAULT_USER_SETTINGS, soundEnabled: true }}
          onUpdateSettings={vi.fn()}
          currentUser={CURRENT_USER}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /发送测试通知/ }));

      await waitFor(() => {
        expect(requestPermission).toHaveBeenCalledTimes(1);
        const alertEl = screen.getByRole('alert');
        expect(alertEl.textContent).toBe(
          '浏览器已拦截通知权限，请在站点设置中允许通知'
        );
        expect(alertEl.className).toContain('text-danger');
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows actionable macOS System Settings guidance with alert styling when desktop notification is rejected with UNErrorDomain', async () => {
    const showNotification = vi
      .fn()
      .mockRejectedValue(new Error('UNErrorDomain错误1'));
    const originalBridge = window.chatbotDesktop;
    window.chatbotDesktop = {
      getCapabilities: () => ({
        isDesktop: true,
        platform: 'electron-mac',
        supportsNativeNotifications: true,
        supportsLocalAgentFallback: true,
        supportsGlobalShortcut: false,
        supportsNativeWebView: true,
        supportsDaemonManager: true,
        supportsTrafficLightInset: true,
        isFullscreen: false,
      }),
      showNotification,
      setBadgeCount: vi.fn().mockResolvedValue(undefined),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: false }),
      openExternal: vi.fn().mockResolvedValue(true),
    };

    try {
      render(
        <SettingsModal
          isOpen={true}
          onOpenChange={vi.fn()}
          settings={{ ...DEFAULT_USER_SETTINGS, soundEnabled: true }}
          onUpdateSettings={vi.fn()}
          currentUser={CURRENT_USER}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /发送测试通知/ }));

      await waitFor(() => {
        expect(showNotification).toHaveBeenCalledTimes(1);
        const alertEl = screen.getByRole('alert');
        expect(alertEl.textContent).toBe(
          '系统未允许 ChatBot 发送通知，请在「系统设置 → 通知 → ChatBot」中开启允许通知'
        );
        expect(alertEl.className).toContain('text-danger');
      });
    } finally {
      window.chatbotDesktop = originalBridge;
    }
  });

  it('uses browser-appropriate notification copy and ignores stale in-flight test notification results after close/reopen', async () => {
    const notificationCtor = vi.fn();
    Object.defineProperty(notificationCtor, 'permission', {
      configurable: true,
      value: 'granted',
    });
    vi.stubGlobal('Notification', notificationCtor);

    try {
      render(
        <SettingsModal
          isOpen={true}
          onOpenChange={vi.fn()}
          settings={{ ...DEFAULT_USER_SETTINGS, soundEnabled: true }}
          onUpdateSettings={vi.fn()}
          currentUser={CURRENT_USER}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /发送测试通知/ }));

      await waitFor(() => {
        expect(notificationCtor).toHaveBeenCalledWith('ChatBot', {
          body: '系统提醒测试：浏览器通知已就绪，收到新消息时会在这里提醒你。',
          silent: false,
        });
        expect(screen.getByRole('status').textContent).toBe('已发送测试通知');
      });
    } finally {
      vi.unstubAllGlobals();
    }

    // Close and reopen while desktop showNotification is still pending -> stale rejection must NOT render
    let rejectPending!: (reason?: unknown) => void;
    const originalBridge = window.chatbotDesktop;
    window.chatbotDesktop = {
      getCapabilities: () => ({
        isDesktop: true,
        platform: 'electron-mac',
        supportsNativeNotifications: true,
        supportsLocalAgentFallback: true,
        supportsGlobalShortcut: false,
        supportsNativeWebView: true,
        supportsDaemonManager: true,
        supportsTrafficLightInset: true,
        isFullscreen: false,
      }),
      showNotification: vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectPending = reject;
          })
      ),
      setBadgeCount: vi.fn().mockResolvedValue(undefined),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: false }),
      openExternal: vi.fn().mockResolvedValue(true),
    };

    try {
      const { rerender } = render(
        <SettingsModal
          isOpen={true}
          onOpenChange={vi.fn()}
          settings={DEFAULT_USER_SETTINGS}
          onUpdateSettings={vi.fn()}
          currentUser={CURRENT_USER}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /发送测试通知/ }));

      rerender(
        <SettingsModal
          isOpen={false}
          onOpenChange={vi.fn()}
          settings={DEFAULT_USER_SETTINGS}
          onUpdateSettings={vi.fn()}
          currentUser={CURRENT_USER}
        />
      );
      rerender(
        <SettingsModal
          isOpen={true}
          onOpenChange={vi.fn()}
          settings={DEFAULT_USER_SETTINGS}
          onUpdateSettings={vi.fn()}
          currentUser={CURRENT_USER}
        />
      );

      rejectPending(new Error('UNErrorDomain错误1'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      window.chatbotDesktop = originalBridge;
    }
  });

  it('renders 版本与更新 section across update lifecycle states and wires action buttons', () => {
    const onCheckForUpdates = vi.fn();
    const onDownloadUpdate = vi.fn();
    const onInstallUpdate = vi.fn();

    const baseState: AppUpdateState = {
      currentVersion: '0.1.0',
      status: 'up-to-date',
      available: null,
      progressPercent: 0,
      transferredBytes: 0,
      totalBytes: 0,
      downloadedFilePath: null,
      checkedAt: '2026-12-11T08:00:00Z',
      error: null,
      supportsAutoInstall: true,
    };

    const { rerender } = render(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={vi.fn()}
        currentUser={CURRENT_USER}
        updateState={baseState}
        onCheckForUpdates={onCheckForUpdates}
        onDownloadUpdate={onDownloadUpdate}
        onInstallUpdate={onInstallUpdate}
      />
    );

    expect(screen.getByText('版本与更新')).toBeTruthy();
    expect(screen.getByText('ChatBot v0.1.0')).toBeTruthy();
    expect(screen.getByText('已是最新版本')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }));
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);

    rerender(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={vi.fn()}
        currentUser={CURRENT_USER}
        updateState={{ ...baseState, status: 'checking' }}
        onCheckForUpdates={onCheckForUpdates}
        onDownloadUpdate={onDownloadUpdate}
        onInstallUpdate={onInstallUpdate}
      />
    );
    expect(screen.getByText('正在检查更新...')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: '检查更新' }) as HTMLButtonElement)
        .disabled
    ).toBe(true);

    rerender(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={vi.fn()}
        currentUser={CURRENT_USER}
        updateState={{
          ...baseState,
          status: 'available',
          available: {
            version: '0.2.0',
            downloadUrl: 'https://example.com/ChatBot-0.2.0.dmg',
          },
        }}
        onCheckForUpdates={onCheckForUpdates}
        onDownloadUpdate={onDownloadUpdate}
        onInstallUpdate={onInstallUpdate}
      />
    );
    expect(screen.getByText('发现新版本 v0.2.0')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }));
    expect(onCheckForUpdates).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '下载更新' }));
    expect(onDownloadUpdate).toHaveBeenCalledTimes(1);

    rerender(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={vi.fn()}
        currentUser={CURRENT_USER}
        updateState={{
          ...baseState,
          status: 'available',
          available: {
            version: '0.2.0',
            releasePageUrl: 'https://example.com/releases/v0.2.0',
          },
        }}
        onCheckForUpdates={onCheckForUpdates}
        onDownloadUpdate={onDownloadUpdate}
        onInstallUpdate={onInstallUpdate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '前往下载' }));
    expect(onInstallUpdate).toHaveBeenCalledTimes(1);

    rerender(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={vi.fn()}
        currentUser={CURRENT_USER}
        updateState={{
          ...baseState,
          status: 'downloading',
          available: { version: '0.2.0' },
          progressPercent: 64,
        }}
        onCheckForUpdates={onCheckForUpdates}
        onDownloadUpdate={onDownloadUpdate}
        onInstallUpdate={onInstallUpdate}
      />
    );
    expect(screen.getByText('正在下载 64%')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: '下载中 64%' }) as HTMLButtonElement)
        .disabled
    ).toBe(true);

    rerender(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={vi.fn()}
        currentUser={CURRENT_USER}
        updateState={{
          ...baseState,
          status: 'ready',
          available: { version: '0.2.0' },
        }}
        onCheckForUpdates={onCheckForUpdates}
        onDownloadUpdate={onDownloadUpdate}
        onInstallUpdate={onInstallUpdate}
      />
    );
    expect(screen.getByText('新版本 v0.2.0 已就绪')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }));
    expect(onCheckForUpdates).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: '安装新版' }));
    expect(onInstallUpdate).toHaveBeenCalledTimes(2);

    rerender(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={vi.fn()}
        currentUser={CURRENT_USER}
        updateState={{
          ...baseState,
          status: 'error',
          error: '检查更新失败：网络连接超时',
        }}
        onCheckForUpdates={onCheckForUpdates}
        onDownloadUpdate={onDownloadUpdate}
        onInstallUpdate={onInstallUpdate}
      />
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('检查更新失败：网络连接超时');
    expect(alert.className).toContain('text-danger');
  });

  it('falls back to getDesktopBridge().updater when updater props are omitted', async () => {
    const initialState: AppUpdateState = {
      currentVersion: '0.1.5',
      status: 'up-to-date',
      available: null,
      progressPercent: 0,
      transferredBytes: 0,
      totalBytes: 0,
      downloadedFilePath: null,
      checkedAt: null,
      error: null,
      supportsAutoInstall: true,
    };
    const nextState: AppUpdateState = {
      ...initialState,
      status: 'available',
      available: {
        version: '0.2.0',
        downloadUrl: 'https://example.com/ChatBot-0.2.0.dmg',
      },
    };
    const checkForUpdates = vi.fn().mockResolvedValue(nextState);
    const originalBridge = window.chatbotDesktop;
    window.chatbotDesktop = {
      getCapabilities: () => ({
        isDesktop: true,
        platform: 'electron-mac',
        supportsNativeNotifications: true,
        supportsLocalAgentFallback: true,
        supportsGlobalShortcut: false,
        supportsNativeWebView: true,
        supportsDaemonManager: true,
        supportsTrafficLightInset: true,
        isFullscreen: false,
      }),
      showNotification: vi.fn().mockResolvedValue(undefined),
      setBadgeCount: vi.fn().mockResolvedValue(undefined),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: false }),
      openExternal: vi.fn().mockResolvedValue(true),
      updater: {
        getState: vi.fn().mockResolvedValue(initialState),
        checkForUpdates,
        downloadUpdate: vi.fn().mockResolvedValue(nextState),
        installUpdate: vi.fn().mockResolvedValue(true),
        onStateChange: vi.fn().mockReturnValue(() => undefined),
      },
    };

    try {
      render(
        <SettingsModal
          isOpen={true}
          onOpenChange={vi.fn()}
          settings={DEFAULT_USER_SETTINGS}
          onUpdateSettings={vi.fn()}
          currentUser={CURRENT_USER}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('ChatBot v0.1.5')).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: '检查更新' }));

      await waitFor(() => {
        expect(checkForUpdates).toHaveBeenCalledTimes(1);
        expect(screen.getByText('发现新版本 v0.2.0')).toBeTruthy();
      });
    } finally {
      window.chatbotDesktop = originalBridge;
    }
  });
});
