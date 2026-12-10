import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type DesktopBridge,
  type DesktopCapabilities,
  type DesktopDaemonBridge,
  type DesktopWebViewBridge,
  type DesktopWebViewState,
  type ManagedDaemonStatus,
  getDesktopBridge,
  isSafeExternalHttpUrl,
} from './desktop-bridge';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('isSafeExternalHttpUrl', () => {
  it('accepts http and https URLs', () => {
    expect(isSafeExternalHttpUrl('http://example.com')).toBe(true);
    expect(isSafeExternalHttpUrl('https://example.com/docs?q=1#top')).toBe(
      true
    );
    expect(isSafeExternalHttpUrl('  https://example.com/trimmed  ')).toBe(true);
    expect(isSafeExternalHttpUrl('HTTP://EXAMPLE.COM/path')).toBe(true);
  });

  it('rejects non-http(s) protocols and invalid URLs', () => {
    expect(isSafeExternalHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalHttpUrl('JAVASCRIPT:void(0)')).toBe(false);
    expect(isSafeExternalHttpUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalHttpUrl('data:text/html,<h1>hi</h1>')).toBe(false);
    expect(isSafeExternalHttpUrl('mailto:test@example.com')).toBe(false);
    expect(isSafeExternalHttpUrl('ftp://files.example.com')).toBe(false);
    expect(isSafeExternalHttpUrl('')).toBe(false);
    expect(isSafeExternalHttpUrl('   ')).toBe(false);
    expect(isSafeExternalHttpUrl('/relative/path')).toBe(false);
    expect(isSafeExternalHttpUrl('not a url')).toBe(false);
  });
});

describe('getDesktopBridge', () => {
  it('returns a safe browser fallback when window.chatbotDesktop is absent', async () => {
    const bridge = getDesktopBridge();
    const capabilities = bridge.getCapabilities();

    expect(capabilities.isDesktop).toBe(false);
    expect(capabilities.platform).toBe('web');
    expect(capabilities.supportsLocalAgentFallback).toBe(false);
    expect(capabilities.supportsGlobalShortcut).toBe(false);
    expect(capabilities.supportsNativeWebView).toBe(false);
    expect(capabilities.supportsDaemonManager).toBe(false);
    expect(capabilities.supportsTrafficLightInset).toBe(false);
    expect(capabilities.isFullscreen).toBe(false);

    expect(bridge.webView).toBeUndefined();
    expect(bridge.daemon).toBeUndefined();

    const consent = await bridge.requestLocalAgentConsent('agent-claude');
    expect(consent.granted).toBe(false);
    expect(consent.reason).toBeTruthy();
  });

  it('opens safe http(s) URLs with noopener,noreferrer in browser fallback', async () => {
    const openSpy = vi.fn(() => null);
    vi.stubGlobal('window', { open: openSpy });

    const bridge = getDesktopBridge();
    const opened = await bridge.openExternal('  https://example.com/docs  ');

    expect(opened).toBe(true);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(
      'https://example.com/docs',
      '_blank',
      'noopener,noreferrer'
    );
  });

  it('blocks unsafe protocols and returns false without calling window.open', async () => {
    const openSpy = vi.fn(() => null);
    vi.stubGlobal('window', { open: openSpy });

    const bridge = getDesktopBridge();

    expect(await bridge.openExternal('javascript:alert(1)')).toBe(false);
    expect(await bridge.openExternal('file:///Users/test/secret.txt')).toBe(
      false
    );
    expect(await bridge.openExternal('data:text/html,<script></script>')).toBe(
      false
    );
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('returns false from openExternal when window is unavailable or window.open throws', async () => {
    const bridge = getDesktopBridge();
    expect(await bridge.openExternal('https://example.com')).toBe(false);

    const throwingOpen = vi.fn(() => {
      throw new Error('blocked');
    });
    vi.stubGlobal('window', { open: throwingOpen });

    expect(await bridge.openExternal('https://example.com')).toBe(false);
    expect(throwingOpen).toHaveBeenCalledTimes(1);
  });

  it('returns window.chatbotDesktop when injected by Electron preload', () => {
    const mockCapabilities: DesktopCapabilities = {
      isDesktop: true,
      platform: 'electron-mac',
      supportsNativeNotifications: true,
      supportsLocalAgentFallback: true,
      supportsGlobalShortcut: true,
      supportsNativeWebView: true,
      supportsDaemonManager: true,
      supportsTrafficLightInset: true,
      isFullscreen: false,
    };

    const mockWebViewState: DesktopWebViewState = {
      url: 'https://example.com',
      title: 'Example',
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      error: null,
    };

    const mockWebView: DesktopWebViewBridge = {
      show: vi.fn(async () => mockWebViewState),
      setBounds: vi.fn(async () => undefined),
      setVisible: vi.fn(async () => undefined),
      navigate: vi.fn(async () => mockWebViewState),
      goBack: vi.fn(async () => undefined),
      goForward: vi.fn(async () => undefined),
      reload: vi.fn(async () => undefined),
      destroy: vi.fn(async () => undefined),
      onStateChange: vi.fn(() => () => undefined),
    };

    const mockDaemonStatus: ManagedDaemonStatus = {
      state: 'running',
      binaryPath: '/usr/local/bin/pachat-daemon',
      binaryFound: true,
      configPath: '/Users/test/.pachat/daemon.json',
      configured: true,
      serverUrl: 'https://chat.example.com',
      pid: 12345,
      workdir: '/Users/test/workspace',
      lastError: null,
      recentLogs: [],
      detectedClis: ['claude', 'codex'],
    };

    const mockDaemon: DesktopDaemonBridge = {
      getStatus: vi.fn(async () => mockDaemonStatus),
      configureAndStart: vi.fn(async () => mockDaemonStatus),
      start: vi.fn(async () => mockDaemonStatus),
      stop: vi.fn(async () => mockDaemonStatus),
      restart: vi.fn(async () => mockDaemonStatus),
      probe: vi.fn(async () => ['claude', 'codex']),
      onStatusChange: vi.fn(() => () => undefined),
    };

    const injectedBridge: DesktopBridge = {
      getCapabilities: () => mockCapabilities,
      showNotification: vi.fn(async () => undefined),
      setBadgeCount: vi.fn(async () => undefined),
      copyText: vi.fn(async () => true),
      requestLocalAgentConsent: vi.fn(async () => ({ granted: true })),
      openExternal: vi.fn(async () => true),
      onWindowStateChange: vi.fn(() => () => undefined),
      onNotificationClick: vi.fn(() => () => undefined),
      webView: mockWebView,
      daemon: mockDaemon,
    };

    vi.stubGlobal('window', { chatbotDesktop: injectedBridge });

    const bridge = getDesktopBridge();
    expect(bridge).toBe(injectedBridge);
    expect(bridge.getCapabilities()).toEqual(mockCapabilities);
    expect(bridge.webView).toBe(mockWebView);
    expect(bridge.daemon).toBe(mockDaemon);
  });
});
