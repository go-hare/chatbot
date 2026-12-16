import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  resetSettingsStore,
  useSettingsStore,
} from '@chatbot/settings-data-access';
import type {
  CuaDriverStatus,
  DesktopBridge,
  DesktopCuaDriverBridge,
  DesktopDaemonBridge,
  ManagedDaemonStatus,
  SelectDaemonWorkdirResult,
} from '@chatbot/shared-util-desktop';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildRuntimeConnectCommands,
  SettingsRuntimesPage,
} from './settings-runtimes-page';

function createDaemonStatus(
  overrides: Partial<ManagedDaemonStatus> = {}
): ManagedDaemonStatus {
  return {
    state: 'not_configured',
    binaryPath: '/Applications/ChatBot.app/Contents/Resources/bin/chatbot-daemon',
    binaryFound: true,
    configPath: '/Users/demo/.chatbot/daemon.json',
    configured: false,
    serverUrl: null,
    ownerUserId: null,
    pid: null,
    workdir: '/Users/demo/ChatBotWorkspace',
    lastError: null,
    recentLogs: [],
    detectedClis: ['claude', 'codex'],
    ...overrides,
  };
}

function installDesktopDaemonBridge(
  initialStatus: ManagedDaemonStatus,
  options?: {
    readonly selectWorkdir?: () => Promise<SelectDaemonWorkdirResult>;
    readonly backendOrigin?: string;
    readonly cuaDriver?: DesktopCuaDriverBridge;
  }
) {
  let statusListener: ((status: ManagedDaemonStatus) => void) | null = null;
  let currentOwnerUserId = initialStatus.ownerUserId;

  const daemon: DesktopDaemonBridge = {
    getStatus: vi.fn().mockResolvedValue(initialStatus),
    configureAndStart: vi.fn(async (options) => {
      currentOwnerUserId = options.ownerUserId ?? null;
      return createDaemonStatus({
        state: 'running',
        configured: true,
        serverUrl: options.serverUrl,
        ownerUserId: currentOwnerUserId,
        pid: 4242,
        recentLogs: ['[daemon] connected to server'],
      });
    }),
    start: vi.fn(async () =>
      createDaemonStatus({
        state: 'running',
        configured: true,
        serverUrl: 'http://localhost:3000',
        ownerUserId: currentOwnerUserId,
        pid: 4343,
      })
    ),
    stop: vi.fn(async () =>
      createDaemonStatus({
        state: 'stopped',
        configured: true,
        serverUrl: 'http://localhost:3000',
        ownerUserId: currentOwnerUserId,
        pid: null,
      })
    ),
    restart: vi.fn(async () =>
      createDaemonStatus({
        state: 'running',
        configured: true,
        serverUrl: 'http://localhost:3000',
        ownerUserId: currentOwnerUserId,
        pid: 4545,
      })
    ),
    probe: vi.fn().mockResolvedValue(['claude', 'codex']),
    syncAccount: vi.fn().mockResolvedValue(initialStatus),
    selectWorkdir: vi.fn(
      options?.selectWorkdir ??
        (async () => ({
          canceled: true,
          workdir: null,
        }))
    ),
    onStatusChange: vi.fn((listener: (status: ManagedDaemonStatus) => void) => {
      statusListener = listener;
      return () => {
        if (statusListener === listener) {
          statusListener = null;
        }
      };
    }),
  };

  const bridge: DesktopBridge = {
    getCapabilities: () => ({
      isDesktop: true,
      platform: 'electron-mac',
      supportsNativeNotifications: true,
      supportsLocalAgentFallback: true,
      supportsGlobalShortcut: true,
      supportsNativeWebView: true,
      supportsDaemonManager: true,
      supportsTrafficLightInset: true,
      isFullscreen: false,
      ...(options?.backendOrigin !== undefined
        ? { backendOrigin: options.backendOrigin }
        : {}),
    }),
    showNotification: vi.fn().mockResolvedValue(undefined),
    setBadgeCount: vi.fn().mockResolvedValue(undefined),
    copyText: vi.fn().mockResolvedValue(true),
    requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: true }),
    openExternal: vi.fn().mockResolvedValue(true),
    daemon,
    ...(options?.cuaDriver ? { cuaDriver: options.cuaDriver } : {}),
  };

  window.chatbotDesktop = bridge;

  return {
    daemon,
    emitStatus: (next: ManagedDaemonStatus) => {
      statusListener?.(next);
    },
  };
}

describe('SettingsRuntimesPage', () => {
  afterEach(() => {
    cleanup();
    delete window.chatbotDesktop;
    resetSettingsStore();
    vi.restoreAllMocks();
  });

  it('hides managed desktop daemon card in Web browser mode', () => {
    render(<SettingsRuntimesPage />);

    expect(screen.queryByTestId('desktop-daemon-card')).toBeNull();
    expect(screen.getByText('已连接的运行环境')).toBeTruthy();
    expect(screen.getByText('接入新运行环境')).toBeTruthy();
  });

  it('renders managed daemon card, executes one-click PAT authorization + configureAndStart, and controls restart/stop/start', async () => {
    useSettingsStore.setState({
      currentUser: {
        kind: 'human',
        id: 'user-self',
        name: '林深',
        isSelf: true,
      },
    });

    const loadRuntimesSpy = vi
      .spyOn(useSettingsStore.getState(), 'loadDaemonRuntimes')
      .mockResolvedValue([]);

    const createPatSpy = vi
      .spyOn(useSettingsStore.getState(), 'createPersonalAccessToken')
      .mockResolvedValue({
        token: {
          id: 'pat-desktop-1',
          userId: 'user-self',
          name: 'desktop-daemon',
          tokenPrefix: 'pat_desk_1',
          createdAt: '2026-12-10T05:00:00.000Z',
        },
        plainToken: 'pat_desk_1_secret',
      });

    const { daemon } = installDesktopDaemonBridge(
      createDaemonStatus({
        state: 'not_configured',
        configured: false,
        recentLogs: ['[init] waiting for daemon config'],
      })
    );

    render(<SettingsRuntimesPage />);

    // Initial status loads and shows 未配置 pill + detected CLIs
    await waitFor(() => {
      expect(daemon.getStatus).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId('managed-daemon-status-pill').textContent
      ).toContain('未配置');
    });
    expect(screen.getByText('Claude')).toBeTruthy();
    expect(screen.getByText('Codex')).toBeTruthy();

    // Collapsible logs toggle reveals recent logs
    const logsToggle = screen.getByRole('button', { name: /查看运行日志/ });
    expect(screen.queryByTestId('managed-daemon-logs')).toBeNull();
    fireEvent.click(logsToggle);
    expect(screen.getByTestId('managed-daemon-logs').textContent).toContain(
      '[init] waiting for daemon config'
    );

    // One-click authorize & start creates PAT ('desktop-daemon') and invokes configureAndStart
    fireEvent.click(
      screen.getByRole('button', { name: /一键授权并启动本机 Daemon/ })
    );

    await waitFor(() => {
      expect(createPatSpy).toHaveBeenCalledWith('desktop-daemon');
      expect(daemon.configureAndStart).toHaveBeenCalledWith({
        serverUrl: window.location.origin,
        token: 'pat_desk_1_secret',
        ownerUserId: 'user-self',
      });
      expect(
        screen.getByTestId('managed-daemon-status-pill').textContent
      ).toContain('运行中');
    });
    expect(screen.getByText('4242')).toBeTruthy();
    expect(loadRuntimesSpy).toHaveBeenCalled();

    // Running state exposes 重启 and 停止 controls
    fireEvent.click(screen.getByRole('button', { name: '重启' }));
    await waitFor(() => {
      expect(daemon.restart).toHaveBeenCalledTimes(1);
      expect(screen.getByText('4545')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    await waitFor(() => {
      expect(daemon.stop).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId('managed-daemon-status-pill').textContent
      ).toContain('未启动');
    });

    // Stopped + configured state exposes 启动 Daemon
    fireEvent.click(screen.getByRole('button', { name: '启动 Daemon' }));
    await waitFor(() => {
      expect(daemon.start).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId('managed-daemon-status-pill').textContent
      ).toContain('运行中');
      expect(screen.getByText('4343')).toBeTruthy();
    });
  });

  it('auto-refreshes daemon runtimes when live daemon status transitions to running or external, and shows lastError', async () => {
    const loadRuntimesSpy = vi
      .spyOn(useSettingsStore.getState(), 'loadDaemonRuntimes')
      .mockResolvedValue([]);

    const { emitStatus } = installDesktopDaemonBridge(
      createDaemonStatus({
        state: 'error',
        configured: true,
        serverUrl: 'http://127.0.0.1:7900',
        lastError: 'connection refused on 127.0.0.1:7900',
      })
    );

    render(<SettingsRuntimesPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId('managed-daemon-status-pill').textContent
      ).toContain('启动失败');
    });
    expect(screen.getByTestId('managed-daemon-error').textContent).toContain(
      'connection refused on 127.0.0.1:7900'
    );
    expect(loadRuntimesSpy).not.toHaveBeenCalled();

    act(() => {
      emitStatus(
        createDaemonStatus({
          state: 'starting',
          configured: true,
          serverUrl: 'http://127.0.0.1:7900',
        })
      );
    });
    expect(
      screen.getByTestId('managed-daemon-status-pill').textContent
    ).toContain('启动中');
    expect(loadRuntimesSpy).not.toHaveBeenCalled();

    act(() => {
      emitStatus(
        createDaemonStatus({
          state: 'external',
          configured: true,
          serverUrl: 'http://127.0.0.1:7900',
          pid: 9001,
        })
      );
    });

    await waitFor(() => {
      expect(
        screen.getByTestId('managed-daemon-status-pill').textContent
      ).toContain('外部运行中');
      expect(loadRuntimesSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('warns on daemon owner mismatch, disables plain start, and re-authorizes for the current account', async () => {
    useSettingsStore.setState({
      currentUser: {
        kind: 'human',
        id: 'user-self',
        name: '林深',
        isSelf: true,
      },
    });

    const loadRuntimesSpy = vi
      .spyOn(useSettingsStore.getState(), 'loadDaemonRuntimes')
      .mockResolvedValue([]);

    const createPatSpy = vi
      .spyOn(useSettingsStore.getState(), 'createPersonalAccessToken')
      .mockResolvedValue({
        token: {
          id: 'pat-reauth-1',
          userId: 'user-self',
          name: 'desktop-daemon',
          tokenPrefix: 'pat_reauth',
          createdAt: '2026-12-11T05:00:00.000Z',
        },
        plainToken: 'pat_reauth_secret',
      });

    const { daemon } = installDesktopDaemonBridge(
      createDaemonStatus({
        state: 'stopped',
        configured: true,
        serverUrl: 'http://127.0.0.1:7900',
        ownerUserId: 'user-other',
      })
    );

    render(<SettingsRuntimesPage />);

    const mismatchBanner = await screen.findByTestId(
      'managed-daemon-owner-mismatch'
    );
    expect(mismatchBanner.getAttribute('role')).toBe('status');
    expect(mismatchBanner.textContent).toContain('其他账号');
    expect(mismatchBanner.textContent).toContain('已跳过自动启动');

    const startButton = screen.getByRole('button', { name: '启动 Daemon' });
    expect((startButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(startButton);
    expect(daemon.start).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('button', { name: '为当前账号重新授权并启动' })
    );

    await waitFor(() => {
      expect(createPatSpy).toHaveBeenCalledWith('desktop-daemon');
      expect(daemon.configureAndStart).toHaveBeenCalledWith({
        serverUrl: window.location.origin,
        token: 'pat_reauth_secret',
        ownerUserId: 'user-self',
      });
      expect(
        screen.getByTestId('managed-daemon-status-pill').textContent
      ).toContain('运行中');
    });
    expect(screen.queryByTestId('managed-daemon-owner-mismatch')).toBeNull();
    expect(loadRuntimesSpy).toHaveBeenCalled();
  });

  it('warns on legacy unattributed external daemon and still allows stopping it', async () => {
    useSettingsStore.setState({
      currentUser: {
        kind: 'human',
        id: 'user-self',
        name: '林深',
        isSelf: true,
      },
    });

    const { daemon } = installDesktopDaemonBridge(
      createDaemonStatus({
        state: 'external',
        configured: true,
        serverUrl: 'http://127.0.0.1:7900',
        ownerUserId: null,
        pid: 8888,
      })
    );

    render(<SettingsRuntimesPage />);

    const mismatchBanner = await screen.findByTestId(
      'managed-daemon-owner-mismatch'
    );
    expect(mismatchBanner.textContent).toContain('未归属账号');

    expect(
      screen.getByRole('button', { name: '为当前账号重新授权并启动' })
    ).toBeTruthy();

    const stopButton = screen.getByRole('button', { name: '停止' });
    expect((stopButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(stopButton);

    await waitFor(() => {
      expect(daemon.stop).toHaveBeenCalledTimes(1);
    });
  });

  it('does not show false owner mismatch when an older desktop main process omits ownerUserId', async () => {
    useSettingsStore.setState({
      currentUser: {
        kind: 'human',
        id: 'user-self',
        name: '林深',
        isSelf: true,
      },
    });

    const { daemon } = installDesktopDaemonBridge(
      createDaemonStatus({
        state: 'running',
        configured: true,
        serverUrl: 'http://127.0.0.1:7900',
        ownerUserId: undefined as unknown as null,
        pid: 7777,
      })
    );

    render(<SettingsRuntimesPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId('managed-daemon-status-pill').textContent
      ).toContain('运行中');
    });

    expect(screen.queryByTestId('managed-daemon-owner-mismatch')).toBeNull();
    expect(
      screen.queryByRole('button', { name: '为当前账号重新授权并启动' })
    ).toBeNull();

    const restartButton = screen.getByRole('button', { name: '重启' });
    const stopButton = screen.getByRole('button', { name: '停止' });
    expect((restartButton as HTMLButtonElement).disabled).toBe(false);
    expect((stopButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(restartButton);
    await waitFor(() => {
      expect(daemon.restart).toHaveBeenCalledTimes(1);
    });
  });

  it('displays 工作目录 and updates it when clicking 更改目录, refreshing runtimes if running', async () => {
    const loadRuntimesSpy = vi
      .spyOn(useSettingsStore.getState(), 'loadDaemonRuntimes')
      .mockResolvedValue([]);

    const updatedStatus = createDaemonStatus({
      state: 'running',
      configured: true,
      serverUrl: 'http://127.0.0.1:7900',
      pid: 5151,
      workdir: '/Users/demo/Projects/chatbot-agent',
    });

    const { daemon } = installDesktopDaemonBridge(
      createDaemonStatus({
        state: 'running',
        configured: true,
        serverUrl: 'http://127.0.0.1:7900',
        pid: 5050,
        workdir: '/Users/demo/ChatBotWorkspace',
      }),
      {
        selectWorkdir: async () => ({
          canceled: false,
          workdir: '/Users/demo/Projects/chatbot-agent',
          status: updatedStatus,
        }),
      }
    );

    render(<SettingsRuntimesPage />);

    const workdirEl = await screen.findByTestId('managed-daemon-workdir');
    expect(screen.getByText('工作目录')).toBeTruthy();
    expect(workdirEl.textContent).toBe('/Users/demo/ChatBotWorkspace');
    expect(workdirEl.getAttribute('title')).toBe('/Users/demo/ChatBotWorkspace');

    const changeBtn = screen.getByRole('button', { name: '更改目录' });
    fireEvent.click(changeBtn);

    await waitFor(() => {
      expect(daemon.selectWorkdir).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('managed-daemon-workdir').textContent).toBe(
        '/Users/demo/Projects/chatbot-agent'
      );
      expect(
        screen.getByTestId('managed-daemon-workdir').getAttribute('title')
      ).toBe('/Users/demo/Projects/chatbot-agent');
      expect(loadRuntimesSpy).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('managed-daemon-error')).toBeNull();
  });

  it('displays an inline alert when 更改目录 rejects an unsafe path', async () => {
    const initialStatus = createDaemonStatus({
      state: 'stopped',
      configured: true,
      serverUrl: 'http://127.0.0.1:7900',
      workdir: '/Users/demo/ChatBotWorkspace',
    });

    const { daemon } = installDesktopDaemonBridge(initialStatus, {
      selectWorkdir: async () => ({
        canceled: false,
        workdir: null,
        error:
          '不能将用户主目录（$HOME）设为 Agent 工作目录，请选择专用子目录（例如 ~/ChatBotWorkspace）',
        status: initialStatus,
      }),
    });

    render(<SettingsRuntimesPage />);

    await screen.findByTestId('managed-daemon-workdir');

    fireEvent.click(screen.getByRole('button', { name: '更改目录' }));

    await waitFor(() => {
      expect(daemon.selectWorkdir).toHaveBeenCalledTimes(1);
      const alert = screen.getByTestId('managed-daemon-error');
      expect(alert.getAttribute('role')).toBe('alert');
      expect(alert.textContent).toContain('$HOME');
    });
    expect(screen.getByTestId('managed-daemon-workdir').textContent).toBe(
      '/Users/demo/ChatBotWorkspace'
    );
  });

  it('uses desktop capabilities.backendOrigin instead of ephemeral window.location.origin for connect commands and configureAndStart', async () => {
    useSettingsStore.setState({
      currentUser: {
        kind: 'human',
        id: 'user-self',
        name: '林深',
        isSelf: true,
      },
    });

    vi.spyOn(
      useSettingsStore.getState(),
      'loadDaemonRuntimes'
    ).mockResolvedValue([]);

    vi.spyOn(
      useSettingsStore.getState(),
      'createPersonalAccessToken'
    ).mockResolvedValue({
      token: {
        id: 'pat-prod-1',
        userId: 'user-self',
        name: 'desktop-daemon',
        tokenPrefix: 'pat_prod_1',
        createdAt: '2026-12-14T00:00:00.000Z',
      },
      plainToken: 'pat_prod_1_secret',
    });

    const { daemon } = installDesktopDaemonBridge(
      createDaemonStatus({
        state: 'not_configured',
        configured: false,
      }),
      {
        backendOrigin: 'https://bot.550max.com/',
      }
    );

    expect(buildRuntimeConnectCommands('pat_cli_demo')).toBe(
      'chatbot-daemon login --server https://bot.550max.com --token pat_cli_demo\nchatbot-daemon start'
    );

    render(<SettingsRuntimesPage />);

    await waitFor(() => {
      expect(daemon.getStatus).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(
      screen.getByRole('button', { name: /一键授权并启动本机 Daemon/ })
    );

    await waitFor(() => {
      expect(daemon.configureAndStart).toHaveBeenCalledWith({
        serverUrl: 'https://bot.550max.com',
        token: 'pat_prod_1_secret',
        ownerUserId: 'user-self',
      });
    });
  });

  it('renders Cua Driver desktop control panel, toggles enabled state, and opens macOS permission panes', async () => {
    const initialCuaStatus: CuaDriverStatus = {
      state: 'running',
      enabled: true,
      binaryFound: true,
      binaryPath: '/Applications/ChatBot.app/Contents/Resources/bin/cua-driver',
      version: '0.73.7',
      socketPath: '/tmp/chatbot-cua-driver-501.sock',
      pid: 6789,
      lastError: null,
      permissions: {
        accessibility: false,
        screenRecording: true,
        platformNeedsGrant: true,
      },
    };

    const cuaDriver: DesktopCuaDriverBridge = {
      getStatus: vi.fn().mockResolvedValue(initialCuaStatus),
      setEnabled: vi.fn(async (enabled: boolean) => ({
        ...initialCuaStatus,
        enabled,
        state: enabled ? 'running' : 'stopped',
        pid: enabled ? 6789 : null,
      })),
      openPermissions: vi.fn().mockResolvedValue(true),
      refreshPermissions: vi.fn().mockResolvedValue({
        ...initialCuaStatus,
        permissions: {
          accessibility: true,
          screenRecording: true,
          platformNeedsGrant: true,
        },
      }),
      onStatusChange: vi.fn(() => () => undefined),
    };

    installDesktopDaemonBridge(
      createDaemonStatus({
        state: 'running',
        configured: true,
        serverUrl: 'https://bot.550max.com',
        pid: 4242,
      }),
      { cuaDriver }
    );

    render(<SettingsRuntimesPage />);

    await waitFor(() => {
      expect(screen.getByTestId('cua-driver-panel')).toBeTruthy();
      expect(screen.getByTestId('cua-driver-state-badge').textContent).toContain(
        '运行中'
      );
    });
    expect(screen.getByRole('heading', { name: '桌面操控' })).toBeTruthy();
    expect(screen.getByTestId('cua-driver-panel').textContent).not.toMatch(
      /cua|v0\.73\.7/i
    );
    expect(screen.getByText('辅助功能（Accessibility）')).toBeTruthy();
    expect(screen.getByText('录屏权限（Screen Recording）')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '去授权' }));
    await waitFor(() => {
      expect(cuaDriver.openPermissions).toHaveBeenCalledWith('accessibility');
    });

    fireEvent.click(screen.getByRole('button', { name: '重新检测' }));
    await waitFor(() => {
      expect(cuaDriver.refreshPermissions).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByTestId('cua-driver-toggle'));
    await waitFor(() => {
      expect(cuaDriver.setEnabled).toHaveBeenCalledWith(false);
      expect(screen.getByTestId('cua-driver-state-badge').textContent).toContain(
        '已停用'
      );
    });
  });
});
