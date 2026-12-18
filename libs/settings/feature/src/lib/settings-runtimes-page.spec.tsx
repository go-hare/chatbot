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

function createCuaDriverStatus(
  overrides: Partial<CuaDriverStatus> = {}
): CuaDriverStatus {
  return {
    state: 'running',
    enabled: true,
    bundled: true,
    binaryPath: '/Applications/ChatBot.app/Contents/Resources/bin/cua-driver',
    version: '0.73.7',
    socketPath: '/tmp/chatbot-cua-driver-501.sock',
    lastError: null,
    permissions: {
      accessibility: true,
      screenRecording: true,
      platformNeedsGrant: true,
    },
    ...overrides,
  };
}

function createCuaDriverBridge(
  initialStatus: CuaDriverStatus,
  overrides: Partial<DesktopCuaDriverBridge> = {}
) {
  let statusListener: ((status: CuaDriverStatus) => void) | null = null;

  const bridge: DesktopCuaDriverBridge = {
    getStatus: vi.fn().mockResolvedValue(initialStatus),
    setEnabled: vi.fn(
      async (enabled: boolean): Promise<CuaDriverStatus> => ({
        ...initialStatus,
        enabled,
        state: enabled ? 'running' : 'stopped',
        lastError: null,
        socketPath: enabled ? '/tmp/chatbot-cua-driver-501.sock' : null,
      })
    ),
    openPermissions: vi.fn().mockResolvedValue(undefined),
    refreshPermissions: vi.fn().mockResolvedValue(initialStatus),
    onStatusChange: vi.fn((listener: (status: CuaDriverStatus) => void) => {
      statusListener = listener;
      return () => {
        if (statusListener === listener) {
          statusListener = null;
        }
      };
    }),
    ...overrides,
  };

  return {
    cuaDriver: bridge,
    emitCuaStatus: (next: CuaDriverStatus) => {
      statusListener?.(next);
    },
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

  it('renders desktop control panel, shows amber 需授权 badge until macOS permissions are granted, and toggles enabled state', async () => {
    const initialCuaStatus = createCuaDriverStatus({
      state: 'running',
      enabled: true,
      permissions: {
        accessibility: false,
        screenRecording: false,
        platformNeedsGrant: true,
      },
    });

    const grantedStatus = createCuaDriverStatus({
      state: 'running',
      enabled: true,
      permissions: {
        accessibility: true,
        screenRecording: true,
        platformNeedsGrant: true,
      },
    });

    const { cuaDriver } = createCuaDriverBridge(initialCuaStatus, {
      refreshPermissions: vi.fn().mockResolvedValue(grantedStatus),
      setEnabled: vi.fn(
        async (enabled: boolean): Promise<CuaDriverStatus> => ({
          ...grantedStatus,
          enabled,
          state: enabled ? 'running' : 'stopped',
          socketPath: enabled ? grantedStatus.socketPath : null,
        })
      ),
    });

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
      const badge = screen.getByTestId('cua-driver-state-badge');
      expect(badge.textContent).toContain('需授权');
      expect(badge.className).toContain('bg-status-warn-bg');
    });

    expect(screen.getByRole('heading', { name: '桌面操控' })).toBeTruthy();
    expect(screen.getByTestId('cua-driver-panel').textContent).not.toMatch(
      /cua|v0\.73\.7/i
    );
    expect(screen.getByText('辅助功能（Accessibility）')).toBeTruthy();
    expect(screen.getByText('屏幕录制（Screen Recording）')).toBeTruthy();
    expect(
      screen.getByTestId('cua-driver-screen-restart-hint').textContent
    ).toContain('重启应用');

    const grantButtons = screen.getAllByRole('button', { name: '去授权' });
    fireEvent.click(grantButtons[0]);
    fireEvent.click(grantButtons[1]);
    await waitFor(() => {
      expect(cuaDriver.openPermissions).toHaveBeenNthCalledWith(
        1,
        'accessibility'
      );
      expect(cuaDriver.openPermissions).toHaveBeenNthCalledWith(2, 'screen');
    });

    fireEvent.click(screen.getByRole('button', { name: '刷新权限' }));
    await waitFor(() => {
      expect(cuaDriver.refreshPermissions).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId('cua-driver-state-badge').textContent
      ).toContain('运行中');
    });
    expect(screen.queryByTestId('cua-driver-screen-restart-hint')).toBeNull();

    fireEvent.click(screen.getByTestId('cua-driver-toggle'));
    await waitFor(() => {
      expect(cuaDriver.setEnabled).toHaveBeenCalledWith(false);
      expect(
        screen.getByTestId('cua-driver-state-badge').textContent
      ).toContain('已停用');
    });
  });

  it('renders desktop control error card with 重新检查 button when initial getStatus fails and recovers on retry', async () => {
    const recoveredStatus = createCuaDriverStatus({
      state: 'running',
      enabled: true,
      permissions: {
        accessibility: true,
        screenRecording: true,
        platformNeedsGrant: false,
      },
    });

    const getStatus = vi
      .fn<DesktopCuaDriverBridge['getStatus']>()
      .mockRejectedValueOnce(
        new Error('IPC desktop:cua-driver:get-status failed for CuaDriver')
      )
      .mockResolvedValueOnce(recoveredStatus);

    const { cuaDriver } = createCuaDriverBridge(recoveredStatus, { getStatus });

    installDesktopDaemonBridge(
      createDaemonStatus({ state: 'running', configured: true, pid: 4242 }),
      { cuaDriver }
    );

    render(<SettingsRuntimesPage />);

    const alert = await screen.findByTestId('cua-driver-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(screen.getByTestId('cua-driver-panel').textContent).not.toMatch(
      /cua/i
    );

    const recheckButton = screen.getByRole('button', { name: '重新检查' });
    fireEvent.click(recheckButton);

    await waitFor(() => {
      expect(getStatus).toHaveBeenCalledTimes(2);
      expect(
        screen.getByTestId('cua-driver-state-badge').textContent
      ).toContain('运行中');
    });
    expect(screen.queryByTestId('cua-driver-error')).toBeNull();
  });

  it('auto-refreshes permissions on window focus when macOS running status is missing screen recording permission', async () => {
    const deniedStatus = createCuaDriverStatus({
      state: 'running',
      enabled: true,
      permissions: {
        accessibility: true,
        screenRecording: false,
        platformNeedsGrant: true,
      },
    });
    const grantedStatus = createCuaDriverStatus({
      state: 'running',
      enabled: true,
      permissions: {
        accessibility: true,
        screenRecording: true,
        platformNeedsGrant: true,
      },
    });

    const { cuaDriver } = createCuaDriverBridge(deniedStatus, {
      refreshPermissions: vi.fn().mockResolvedValue(grantedStatus),
    });

    installDesktopDaemonBridge(
      createDaemonStatus({ state: 'running', configured: true, pid: 4242 }),
      { cuaDriver }
    );

    render(<SettingsRuntimesPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId('cua-driver-state-badge').textContent
      ).toContain('需授权');
      expect(screen.getByTestId('cua-driver-screen-restart-hint')).toBeTruthy();
    });

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      expect(cuaDriver.refreshPermissions).toHaveBeenCalledTimes(1);
      expect(
        screen.getByTestId('cua-driver-state-badge').textContent
      ).toContain('运行中');
    });
  });

  it('renders unavailable desktop control state with muted explanation and without a 停用 button', async () => {
    const unavailableStatus = createCuaDriverStatus({
      state: 'unavailable',
      enabled: true,
      bundled: false,
      binaryPath: null,
      version: null,
      socketPath: null,
      lastError: '未找到内置桌面操控组件',
      permissions: {
        accessibility: false,
        screenRecording: false,
        platformNeedsGrant: false,
      },
    });

    const { cuaDriver } = createCuaDriverBridge(unavailableStatus);

    installDesktopDaemonBridge(
      createDaemonStatus({ state: 'running', configured: true, pid: 4242 }),
      { cuaDriver }
    );

    render(<SettingsRuntimesPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId('cua-driver-state-badge').textContent
      ).toContain('未内置');
    });

    expect(screen.getByTestId('cua-driver-unavailable-note')).toBeTruthy();
    expect(screen.queryByTestId('cua-driver-toggle')).toBeNull();
    expect(screen.queryByRole('button', { name: '停用' })).toBeNull();
    expect(screen.queryByRole('button', { name: '启用' })).toBeNull();
    expect(screen.getByTestId('cua-driver-panel').textContent).not.toMatch(
      /cua/i
    );
  });

  it('renders error desktop control state with one-click 重试启动 button calling setEnabled(true)', async () => {
    const errorStatus = createCuaDriverStatus({
      state: 'error',
      enabled: true,
      socketPath: null,
      lastError: 'spawn cua-driver ENOENT',
      permissions: {
        accessibility: true,
        screenRecording: true,
        platformNeedsGrant: false,
      },
    });

    const recoveredStatus = createCuaDriverStatus({
      state: 'running',
      enabled: true,
      permissions: {
        accessibility: true,
        screenRecording: true,
        platformNeedsGrant: false,
      },
    });

    const { cuaDriver } = createCuaDriverBridge(errorStatus, {
      setEnabled: vi.fn().mockResolvedValue(recoveredStatus),
    });

    installDesktopDaemonBridge(
      createDaemonStatus({ state: 'running', configured: true, pid: 4242 }),
      { cuaDriver }
    );

    render(<SettingsRuntimesPage />);

    await waitFor(() => {
      expect(
        screen.getByTestId('cua-driver-state-badge').textContent
      ).toContain('启动失败');
    });

    const alert = screen.getByTestId('cua-driver-error');
    expect(alert.textContent).not.toMatch(/cua/i);
    expect(screen.getByRole('button', { name: '停用' })).toBeTruthy();

    const retryButton = screen.getByRole('button', { name: '重试启动' });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(cuaDriver.setEnabled).toHaveBeenCalledWith(true);
      expect(
        screen.getByTestId('cua-driver-state-badge').textContent
      ).toContain('运行中');
    });
    expect(screen.queryByTestId('cua-driver-error')).toBeNull();
  });
});
