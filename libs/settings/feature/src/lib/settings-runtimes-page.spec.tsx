import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  resetSettingsStore,
  useSettingsStore,
} from '@chatbot/settings-data-access';
import type {
  DesktopBridge,
  DesktopDaemonBridge,
  ManagedDaemonStatus,
} from '@chatbot/shared-util-desktop';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsRuntimesPage } from './settings-runtimes-page';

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
    pid: null,
    workdir: '/Users/demo',
    lastError: null,
    recentLogs: [],
    detectedClis: ['claude', 'codex'],
    ...overrides,
  };
}

function installDesktopDaemonBridge(initialStatus: ManagedDaemonStatus) {
  let statusListener: ((status: ManagedDaemonStatus) => void) | null = null;

  const daemon: DesktopDaemonBridge = {
    getStatus: vi.fn().mockResolvedValue(initialStatus),
    configureAndStart: vi.fn().mockResolvedValue(
      createDaemonStatus({
        state: 'running',
        configured: true,
        serverUrl: 'http://localhost:3000',
        pid: 4242,
        recentLogs: ['[daemon] connected to server'],
      })
    ),
    start: vi.fn().mockResolvedValue(
      createDaemonStatus({
        state: 'running',
        configured: true,
        serverUrl: 'http://localhost:3000',
        pid: 4343,
      })
    ),
    stop: vi.fn().mockResolvedValue(
      createDaemonStatus({
        state: 'stopped',
        configured: true,
        serverUrl: 'http://localhost:3000',
        pid: null,
      })
    ),
    restart: vi.fn().mockResolvedValue(
      createDaemonStatus({
        state: 'running',
        configured: true,
        serverUrl: 'http://localhost:3000',
        pid: 4545,
      })
    ),
    probe: vi.fn().mockResolvedValue(['claude', 'codex']),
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
    }),
    showNotification: vi.fn().mockResolvedValue(undefined),
    setBadgeCount: vi.fn().mockResolvedValue(undefined),
    copyText: vi.fn().mockResolvedValue(true),
    requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: true }),
    openExternal: vi.fn().mockResolvedValue(true),
    daemon,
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
});
