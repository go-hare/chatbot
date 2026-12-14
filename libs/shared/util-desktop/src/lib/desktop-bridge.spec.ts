import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type AppUpdateState,
  type DesktopBridge,
  type DesktopCapabilities,
  type DesktopDaemonBridge,
  type DesktopLocalFileResult,
  type DesktopUpdaterBridge,
  type DesktopWebViewAgentActionRequest,
  type DesktopWebViewAgentActionResult,
  type DesktopWebViewAgentErrorCode,
  type DesktopWebViewAgentState,
  type DesktopWebViewAgentTabOpenedEvent,
  type DesktopWebViewBridge,
  type DesktopWebViewCaptureResult,
  type DesktopWebViewContextMenuAction,
  type DesktopWebViewFindResult,
  type DesktopWebViewShortcutAction,
  type DesktopWebViewState,
  type DesktopWebViewWebMcpCallResult,
  type ManagedDaemonStatus,
  type SelectDaemonWorkdirResult,
  compareSemver,
  getDesktopBridge,
  isSafeExternalHttpUrl,
  parseAppVersionPayload,
  parseLocalFileUrl,
  toLocalFileUrl,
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

describe('parseLocalFileUrl', () => {
  it('parses POSIX file:/// and file://localhost/ URLs with case-insensitive scheme', () => {
    expect(parseLocalFileUrl('file:///Users/apple/report.md')).toBe(
      '/Users/apple/report.md'
    );
    expect(parseLocalFileUrl('FILE:///Users/apple/diagram.svg')).toBe(
      '/Users/apple/diagram.svg'
    );
    expect(parseLocalFileUrl('  file://localhost/Users/apple/notes.txt  ')).toBe(
      '/Users/apple/notes.txt'
    );
    expect(parseLocalFileUrl('File://LOCALHOST/Users/apple/notes.txt')).toBe(
      '/Users/apple/notes.txt'
    );
  });

  it('decodes percent-encoded spaces, Chinese characters, and literal percent signs', () => {
    expect(
      parseLocalFileUrl(
        'file:///Users/apple/my%20docs/%E6%B5%8B%E8%AF%95%20100%25.svg'
      )
    ).toBe('/Users/apple/my docs/测试 100%.svg');
    expect(parseLocalFileUrl('file:///Users/apple/中文 路径/chart.png')).toBe(
      '/Users/apple/中文 路径/chart.png'
    );
  });

  it('strips #hash fragments and ?query parameters', () => {
    expect(parseLocalFileUrl('file:///Users/apple/app.ts#L10-L20')).toBe(
      '/Users/apple/app.ts'
    );
    expect(
      parseLocalFileUrl('file:///Users/apple/preview.svg?raw=1&v=2#section')
    ).toBe('/Users/apple/preview.svg');
    expect(
      parseLocalFileUrl('file://localhost/Users/apple/doc.md#L1?ignored=true')
    ).toBe('/Users/apple/doc.md');
  });

  it('normalizes Windows drive paths from /C:/... to C:/...', () => {
    expect(parseLocalFileUrl('file:///C:/Users/apple/chart.png')).toBe(
      'C:/Users/apple/chart.png'
    );
    expect(
      parseLocalFileUrl('file://localhost/D:/work/my%20file.md#L5')
    ).toBe('D:/work/my file.md');
  });

  it('normalizes home-relative paths from /~/... to ~/...', () => {
    expect(parseLocalFileUrl('file:///~/Desktop/crm%20doc.md')).toBe(
      '~/Desktop/crm doc.md'
    );
    expect(parseLocalFileUrl('file:///~')).toBe('~');
  });

  it('rejects remote hosts, non-file schemes, malformed percent sequences, and empty inputs', () => {
    expect(parseLocalFileUrl('file://evil.com/etc/passwd')).toBeNull();
    expect(parseLocalFileUrl('file://user:pass@localhost/etc/passwd')).toBeNull();
    expect(parseLocalFileUrl('file://localhost:8080/etc/passwd')).toBeNull();
    expect(parseLocalFileUrl('http://example.com/file.svg')).toBeNull();
    expect(parseLocalFileUrl('https://example.com/file.svg')).toBeNull();
    expect(parseLocalFileUrl('javascript:alert(1)')).toBeNull();
    expect(parseLocalFileUrl('file:///Users/apple/bad%ZZ.md')).toBeNull();
    expect(parseLocalFileUrl('file:///Users/apple/%E0%A4%A')).toBeNull();
    expect(parseLocalFileUrl('file:///Users/apple/100%.md')).toBeNull();
    expect(parseLocalFileUrl('file:///Users/apple/null%00.txt')).toBeNull();
    expect(parseLocalFileUrl('file://')).toBeNull();
    expect(parseLocalFileUrl('file://localhost')).toBeNull();
    expect(parseLocalFileUrl('file:/Users/apple/single-slash.md')).toBeNull();
    expect(parseLocalFileUrl('/Users/apple/plain-path.md')).toBeNull();
    expect(parseLocalFileUrl('')).toBeNull();
    expect(parseLocalFileUrl('   ')).toBeNull();
    expect(parseLocalFileUrl(undefined)).toBeNull();
  });
});

describe('toLocalFileUrl', () => {
  it('encodes POSIX paths and round-trips spaces, Chinese, and special URL characters', () => {
    const paths = [
      '/Users/apple/diagram.svg',
      '/Users/apple/my docs/中文 文件.md',
      '/Users/apple/dir/100% #1?a=b.png',
    ];

    for (const filePath of paths) {
      const url = toLocalFileUrl(filePath);
      expect(url.startsWith('file:///')).toBe(true);
      expect(parseLocalFileUrl(url)).toBe(filePath);
    }

    expect(toLocalFileUrl('/Users/apple/my docs/中文 #1?x=1 100%.svg')).toBe(
      'file:///Users/apple/my%20docs/%E4%B8%AD%E6%96%87%20%231%3Fx%3D1%20100%25.svg'
    );
  });

  it('encodes Windows absolute paths preserving the drive letter and round-trips', () => {
    const winUrl = toLocalFileUrl('C:\\Users\\apple\\my docs\\图表.png');
    expect(winUrl).toBe(
      'file:///C:/Users/apple/my%20docs/%E5%9B%BE%E8%A1%A8.png'
    );
    expect(parseLocalFileUrl(winUrl)).toBe('C:/Users/apple/my docs/图表.png');
  });

  it('encodes home-relative ~/ paths and round-trips through parseLocalFileUrl', () => {
    const homeUrl = toLocalFileUrl('~/Desktop/CRM 方案.md');
    expect(homeUrl).toBe('file:///~/Desktop/CRM%20%E6%96%B9%E6%A1%88.md');
    expect(parseLocalFileUrl(homeUrl)).toBe('~/Desktop/CRM 方案.md');
  });

  it('normalizes existing file:// URLs by stripping hash/query and localhost', () => {
    expect(
      toLocalFileUrl(
        'FILE://localhost/Users/apple/my%20notes/%E6%96%87%E6%A1%A3.md?v=1#L10-L20'
      )
    ).toBe('file:///Users/apple/my%20notes/%E6%96%87%E6%A1%A3.md');
    expect(toLocalFileUrl('   ')).toBe('');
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
    expect(bridge.readLocalFile).toBeUndefined();

    expect(await bridge.consumePendingDeepLink?.()).toBeNull();
    const deepLinkListener = vi.fn();
    const unsubscribeDeepLink = bridge.onDeepLink?.(deepLinkListener);
    expect(typeof unsubscribeDeepLink).toBe('function');
    unsubscribeDeepLink?.();
    expect(deepLinkListener).not.toHaveBeenCalled();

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

  it('prepends subtitle when browserFallbackBridge.showNotification is called with subtitle', async () => {
    const notificationCtor = vi.fn();
    Object.defineProperty(notificationCtor, 'permission', {
      configurable: true,
      value: 'granted',
    });
    vi.stubGlobal('Notification', notificationCtor);

    const bridge = getDesktopBridge();
    await bridge.showNotification({
      title: '周云',
      subtitle: '核心架构群',
      body: '构建已经通过',
      silent: true,
    });
    expect(notificationCtor).toHaveBeenLastCalledWith('周云', {
      body: '核心架构群：构建已经通过',
      silent: true,
    });

    await bridge.showNotification({
      title: 'Claude',
      body: '私聊回复',
      silent: false,
    });
    expect(notificationCtor).toHaveBeenLastCalledWith('Claude', {
      body: '私聊回复',
      silent: false,
    });
  });

  it('returns window.chatbotDesktop when injected by Electron preload', async () => {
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
      tabKey: 'scope-1:tab-1',
      url: 'https://example.com',
      title: 'Example',
      faviconUrl: 'https://example.com/favicon.ico',
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      error: null,
    };

    const mockCaptureResult: DesktopWebViewCaptureResult = {
      pngBytes: new Uint8Array([137, 80, 78, 71]),
      width: 800,
      height: 600,
    };

    const findListeners: Array<(result: DesktopWebViewFindResult) => void> = [];
    const contextMenuListeners: Array<
      (action: DesktopWebViewContextMenuAction) => void
    > = [];
    const shortcutListeners: Array<
      (action: DesktopWebViewShortcutAction) => void
    > = [];

    const mockWebView: DesktopWebViewBridge = {
      show: vi.fn(async () => mockWebViewState),
      setBounds: vi.fn(async () => undefined),
      setVisible: vi.fn(async () => undefined),
      hideAll: vi.fn(async () => undefined),
      navigate: vi.fn(async () => mockWebViewState),
      goBack: vi.fn(async () => undefined),
      goForward: vi.fn(async () => undefined),
      reload: vi.fn(async () => undefined),
      destroy: vi.fn(async () => undefined),
      destroyScope: vi.fn(async () => undefined),
      findInPage: vi.fn(async () => 42),
      stopFindInPage: vi.fn(async () => undefined),
      capturePage: vi.fn(async () => mockCaptureResult),
      onStateChange: vi.fn(() => () => undefined),
      onFoundInPage: vi.fn((listener) => {
        findListeners.push(listener);
        return () => undefined;
      }),
      onContextMenuAction: vi.fn((listener) => {
        contextMenuListeners.push(listener);
        return () => undefined;
      }),
      onShortcutAction: vi.fn((listener) => {
        shortcutListeners.push(listener);
        return () => undefined;
      }),
    };

    const mockDaemonStatus: ManagedDaemonStatus = {
      state: 'running',
      binaryPath: '/usr/local/bin/chatbot-daemon',
      binaryFound: true,
      configPath: '/Users/test/.chatbot-daemon/config.json',
      configured: true,
      serverUrl: 'https://chat.example.com',
      ownerUserId: 'user-1',
      pid: 12345,
      workdir: '/Users/test/workspace',
      lastError: null,
      recentLogs: [],
      detectedClis: ['claude', 'codex'],
    };

    const mockSelectWorkdirResult: SelectDaemonWorkdirResult = {
      canceled: false,
      workdir: '/Users/test/ChatBotWorkspace',
      status: {
        ...mockDaemonStatus,
        workdir: '/Users/test/ChatBotWorkspace',
      },
    };

    const mockPickWorkdirResult: SelectDaemonWorkdirResult = {
      canceled: false,
      workdir: '/Users/test/projects/demo-app',
    };

    const mockDaemon: DesktopDaemonBridge = {
      getStatus: vi.fn(async () => mockDaemonStatus),
      configureAndStart: vi.fn(async () => mockDaemonStatus),
      start: vi.fn(async () => mockDaemonStatus),
      stop: vi.fn(async () => mockDaemonStatus),
      restart: vi.fn(async () => mockDaemonStatus),
      probe: vi.fn(async () => ['claude', 'codex']),
      syncAccount: vi.fn(async () => mockDaemonStatus),
      selectWorkdir: vi.fn(async () => mockSelectWorkdirResult),
      pickWorkdir: vi.fn(async () => mockPickWorkdirResult),
      onStatusChange: vi.fn(() => () => undefined),
    };

    const mockLocalFileResult: DesktopLocalFileResult = {
      ok: true,
      path: '/Users/test/diagram.svg',
      name: 'diagram.svg',
      mimeType: 'image/svg+xml',
      size: 128,
      textContent: '<svg></svg>',
    };

    const deepLinkListeners: Array<(url: string) => void> = [];
    const unsubscribeDeepLinkSpy = vi.fn();

    const injectedBridge: DesktopBridge = {
      getCapabilities: () => mockCapabilities,
      showNotification: vi.fn(async () => undefined),
      setBadgeCount: vi.fn(async () => undefined),
      copyText: vi.fn(async () => true),
      requestLocalAgentConsent: vi.fn(async () => ({ granted: true })),
      openExternal: vi.fn(async () => true),
      readLocalFile: vi.fn(async () => mockLocalFileResult),
      onWindowStateChange: vi.fn(() => () => undefined),
      onNotificationClick: vi.fn(() => () => undefined),
      consumePendingDeepLink: vi.fn(async () => 'chatbot://join/grp-arch'),
      onDeepLink: vi.fn((listener) => {
        deepLinkListeners.push(listener);
        return unsubscribeDeepLinkSpy;
      }),
      webView: mockWebView,
      daemon: mockDaemon,
    };

    vi.stubGlobal('window', { chatbotDesktop: injectedBridge });

    const bridge = getDesktopBridge();
    expect(bridge).toBe(injectedBridge);
    expect(bridge.getCapabilities()).toEqual(mockCapabilities);
    expect(bridge.webView).toBe(mockWebView);
    expect(bridge.daemon).toBe(mockDaemon);
    const syncedLogin = await bridge.daemon?.syncAccount('user-1');
    expect(syncedLogin).toEqual(mockDaemonStatus);
    expect(syncedLogin?.ownerUserId).toBe('user-1');
    expect(mockDaemon.syncAccount).toHaveBeenCalledWith('user-1');
    await bridge.daemon?.syncAccount(null);
    expect(mockDaemon.syncAccount).toHaveBeenCalledWith(null);
    await bridge.daemon?.configureAndStart({
      serverUrl: 'https://chat.example.com',
      token: 'pat_test',
      ownerUserId: 'user-1',
    });
    expect(mockDaemon.configureAndStart).toHaveBeenCalledWith({
      serverUrl: 'https://chat.example.com',
      token: 'pat_test',
      ownerUserId: 'user-1',
    });
    const selectedWorkdir = await bridge.daemon?.selectWorkdir?.();
    expect(selectedWorkdir).toEqual(mockSelectWorkdirResult);
    expect(mockDaemon.selectWorkdir).toHaveBeenCalledTimes(1);
    const pickedWorkdir = await bridge.daemon?.pickWorkdir?.(
      '/Users/test/projects'
    );
    expect(pickedWorkdir).toEqual(mockPickWorkdirResult);
    expect(mockDaemon.pickWorkdir).toHaveBeenCalledWith('/Users/test/projects');
    await bridge.daemon?.pickWorkdir?.();
    expect(mockDaemon.pickWorkdir).toHaveBeenLastCalledWith();
    expect(mockDaemon.pickWorkdir).toHaveBeenCalledTimes(2);
    expect(await bridge.readLocalFile?.('/Users/test/diagram.svg')).toEqual(
      mockLocalFileResult
    );
    expect(await bridge.consumePendingDeepLink?.()).toBe(
      'chatbot://join/grp-arch'
    );
    expect(injectedBridge.consumePendingDeepLink).toHaveBeenCalledTimes(1);

    const onDeepLinkSpy = vi.fn();
    const unsubscribeDeepLink = bridge.onDeepLink?.(onDeepLinkSpy);
    expect(injectedBridge.onDeepLink).toHaveBeenCalledWith(onDeepLinkSpy);
    deepLinkListeners[0]?.('chatbot://c/ag-cl9x');
    expect(onDeepLinkSpy).toHaveBeenCalledWith('chatbot://c/ag-cl9x');
    unsubscribeDeepLink?.();
    expect(unsubscribeDeepLinkSpy).toHaveBeenCalledTimes(1);

    const shown = await bridge.webView?.show({
      tabKey: 'scope-1:tab-1',
      url: 'https://example.com',
      bounds: { x: 0, y: 0, width: 800, height: 600 },
    });
    expect(shown).toEqual(mockWebViewState);

    const requestId = await bridge.webView?.findInPage({
      tabKey: 'scope-1:tab-1',
      text: 'example',
      forward: true,
      findNext: false,
    });
    expect(requestId).toBe(42);

    const capture = await bridge.webView?.capturePage('scope-1:tab-1');
    expect(capture).toEqual(mockCaptureResult);

    await bridge.webView?.hideAll();
    await bridge.webView?.destroyScope('scope-1');
    expect(mockWebView.hideAll).toHaveBeenCalledTimes(1);
    expect(mockWebView.destroyScope).toHaveBeenCalledWith('scope-1');

    const onFindSpy = vi.fn();
    const onContextMenuSpy = vi.fn();
    const onShortcutSpy = vi.fn();
    bridge.webView?.onFoundInPage(onFindSpy);
    bridge.webView?.onContextMenuAction(onContextMenuSpy);
    bridge.webView?.onShortcutAction?.(onShortcutSpy);

    const findResult: DesktopWebViewFindResult = {
      tabKey: 'scope-1:tab-1',
      requestId: 42,
      activeMatchOrdinal: 1,
      matches: 3,
      finalUpdate: true,
    };
    findListeners[0]?.(findResult);
    expect(onFindSpy).toHaveBeenCalledWith(findResult);

    const quoteAction: DesktopWebViewContextMenuAction = {
      type: 'quote-selection',
      tabKey: 'scope-1:tab-1',
      text: 'Selected text',
      url: 'https://example.com',
    };
    contextMenuListeners[0]?.(quoteAction);
    expect(onContextMenuSpy).toHaveBeenCalledWith(quoteAction);

    const shortcutAction: DesktopWebViewShortcutAction = {
      type: 'find',
      tabKey: 'scope-1:tab-1',
    };
    shortcutListeners[0]?.(shortcutAction);
    expect(onShortcutSpy).toHaveBeenCalledWith(shortcutAction);
  });

  it('supports multi-agent ownership, conflict errors, release control, and tab opened events on DesktopWebViewBridge', async () => {
    const agentStateListeners: Array<(state: DesktopWebViewAgentState) => void> =
      [];
    const agentTabOpenedListeners: Array<
      (event: DesktopWebViewAgentTabOpenedEvent) => void
    > = [];

    const errorCodes: readonly DesktopWebViewAgentErrorCode[] = [
      'TAB_LOCKED',
      'AGENT_BUSY',
      'PROTECTED_ORIGIN',
      'CANCELLED',
      'TIMEOUT',
      'ERROR',
    ];
    expect(errorCodes).toHaveLength(6);

    const lockedActionResult: DesktopWebViewAgentActionResult = {
      ok: false,
      tabKey: 'scope-1:tab-1',
      errorCode: 'TAB_LOCKED',
      error: 'Tab is currently controlled by another agent',
      lockedByAgentId: 'agent-1',
      lockedByAgentName: 'Researcher',
    };

    const legacyActionResult: DesktopWebViewAgentActionResult = {
      ok: false,
      tabKey: 'scope-1:tab-1',
      errorCode: 'USER_TAKEOVER',
    };
    expect(legacyActionResult.errorCode).toBe('USER_TAKEOVER');

    const busyMcpResult: DesktopWebViewWebMcpCallResult = {
      ok: false,
      errorCode: 'AGENT_BUSY',
      error: 'Agent already controls another tab',
      lockedByAgentId: 'agent-2',
      lockedByAgentName: 'Planner',
    };

    const mockWebViewState: DesktopWebViewState = {
      tabKey: 'scope-1:tab-1',
      url: 'https://example.com',
      title: 'Example',
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
    };

    const mockWebView: DesktopWebViewBridge = {
      show: vi.fn(async () => mockWebViewState),
      setBounds: vi.fn(async () => undefined),
      setVisible: vi.fn(async () => undefined),
      hideAll: vi.fn(async () => undefined),
      navigate: vi.fn(async () => mockWebViewState),
      goBack: vi.fn(async () => undefined),
      goForward: vi.fn(async () => undefined),
      reload: vi.fn(async () => undefined),
      destroy: vi.fn(async () => undefined),
      destroyScope: vi.fn(async () => undefined),
      findInPage: vi.fn(async () => 1),
      stopFindInPage: vi.fn(async () => undefined),
      capturePage: vi.fn(async () => ({
        pngBytes: new Uint8Array([1]),
        width: 1,
        height: 1,
      })),
      agentExecute: vi.fn(async () => lockedActionResult),
      releaseAgentControl: vi.fn(async () => undefined),
      callWebMcpTool: vi.fn(async () => busyMcpResult),
      onStateChange: vi.fn(() => () => undefined),
      onFoundInPage: vi.fn(() => () => undefined),
      onContextMenuAction: vi.fn(() => () => undefined),
      onAgentStateChange: vi.fn((listener) => {
        agentStateListeners.push(listener);
        return () => undefined;
      }),
      onAgentTabOpened: vi.fn((listener) => {
        agentTabOpenedListeners.push(listener);
        return () => undefined;
      }),
    };

    const actionRequest: DesktopWebViewAgentActionRequest = {
      tabKey: 'scope-1:tab-1',
      kind: 'click',
      selector: '#submit',
      agentId: 'agent-2',
      agentName: 'Planner',
    };

    const actionResult = await mockWebView.agentExecute?.(actionRequest);
    expect(actionResult).toEqual(lockedActionResult);

    const mcpResult = await mockWebView.callWebMcpTool?.({
      tabKey: 'scope-1:tab-1',
      name: 'search',
      argsJson: '{}',
      agentId: 'agent-2',
      agentName: 'Planner',
    });
    expect(mcpResult).toEqual(busyMcpResult);

    await mockWebView.releaseAgentControl?.({
      tabKey: 'scope-1:tab-1',
      agentId: 'agent-1',
    });
    expect(mockWebView.releaseAgentControl).toHaveBeenCalledWith({
      tabKey: 'scope-1:tab-1',
      agentId: 'agent-1',
    });

    const onAgentStateSpy = vi.fn();
    const onAgentTabOpenedSpy = vi.fn();
    mockWebView.onAgentStateChange?.(onAgentStateSpy);
    mockWebView.onAgentTabOpened?.(onAgentTabOpenedSpy);

    const agentState: DesktopWebViewAgentState = {
      tabKey: 'scope-1:tab-1',
      active: true,
      actionLabel: 'Clicking submit',
      agentId: 'agent-1',
      agentName: 'Researcher',
    };
    agentStateListeners[0]?.(agentState);
    expect(onAgentStateSpy).toHaveBeenCalledWith(agentState);

    const tabOpenedEvent: DesktopWebViewAgentTabOpenedEvent = {
      scopeId: 'scope-1',
      tabId: 'tab-2',
      tabKey: 'scope-1:tab-2',
      url: 'https://example.com/docs',
      title: 'Docs',
      background: true,
      agentId: 'agent-1',
      agentName: 'Researcher',
    };
    agentTabOpenedListeners[0]?.(tabOpenedEvent);
    expect(onAgentTabOpenedSpy).toHaveBeenCalledWith(tabOpenedEvent);
  });

  it('exposes typed updater bridge on injected DesktopBridge', async () => {
    const updaterState: AppUpdateState = {
      currentVersion: '0.0.1',
      status: 'available',
      available: {
        version: '0.2.0',
        notes: 'New features',
        downloadUrl: 'https://downloads.example.com/ChatBot-0.2.0.dmg',
      },
      progressPercent: 0,
      transferredBytes: 0,
      totalBytes: 0,
      downloadedFilePath: null,
      checkedAt: '2026-12-11T00:00:00.000Z',
      error: null,
      supportsAutoInstall: true,
    };

    const mockUpdater: DesktopUpdaterBridge = {
      getState: vi.fn(async () => updaterState),
      checkForUpdates: vi.fn(async () => updaterState),
      downloadUpdate: vi.fn(async () => updaterState),
      installUpdate: vi.fn(async () => true),
      onStateChange: vi.fn(() => () => undefined),
    };

    const injectedBridge: DesktopBridge = {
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
      showNotification: vi.fn(async () => undefined),
      setBadgeCount: vi.fn(async () => undefined),
      copyText: vi.fn(async () => true),
      requestLocalAgentConsent: vi.fn(async () => ({ granted: true })),
      openExternal: vi.fn(async () => true),
      updater: mockUpdater,
    };

    vi.stubGlobal('window', { chatbotDesktop: injectedBridge });

    const bridge = getDesktopBridge();
    expect(bridge.updater).toBe(mockUpdater);
    expect(await bridge.updater?.getState()).toEqual(updaterState);
    expect(await bridge.updater?.installUpdate()).toBe(true);
  });
});

describe('compareSemver', () => {
  it('compares major, minor, patch, and optional leading v prefix', () => {
    expect(compareSemver('0.0.1', '0.0.1')).toBe(0);
    expect(compareSemver('v1.2.3', '1.2.3')).toBe(0);
    expect(compareSemver('V1.2.4', '1.2.3')).toBe(1);
    expect(compareSemver('1.10.0', '1.2.9')).toBe(1);
    expect(compareSemver('2.0.0', '1.99.99')).toBe(1);
    expect(compareSemver('0.0.1', '0.0.2')).toBe(-1);
    expect(compareSemver('1.2', '1.2.0')).toBe(0);
  });

  it('orders prerelease and build metadata per SemVer 2.0.0', () => {
    expect(compareSemver('1.0.0', '1.0.0-alpha')).toBe(1);
    expect(compareSemver('1.0.0-alpha', '1.0.0')).toBe(-1);
    expect(compareSemver('1.0.0-alpha.1', '1.0.0-alpha')).toBe(1);
    expect(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10')).toBe(-1);
    expect(compareSemver('1.0.0-alpha', '1.0.0-beta')).toBe(-1);
    expect(compareSemver('1.0.0-1', '1.0.0-alpha')).toBe(-1);
    expect(compareSemver('1.0.0+build.1', '1.0.0+build.99')).toBe(0);
  });
});

describe('parseAppVersionPayload', () => {
  it('unwraps { data } envelope and accepts direct objects', () => {
    expect(
      parseAppVersionPayload({
        data: {
          version: '1.2.0',
          hasUpdate: true,
          notes: 'Release notes',
          mandatory: true,
          downloadUrl: 'https://cdn.example.com/ChatBot-1.2.0.dmg',
          releasePageUrl: 'https://example.com/releases/1.2.0',
          sha256: 'abc123',
          size: 4096,
        },
      })
    ).toEqual({
      info: {
        version: '1.2.0',
        notes: 'Release notes',
        mandatory: true,
        downloadUrl: 'https://cdn.example.com/ChatBot-1.2.0.dmg',
        releasePageUrl: 'https://example.com/releases/1.2.0',
        sha256: 'abc123',
        size: 4096,
      },
      hasUpdate: true,
    });

    expect(parseAppVersionPayload({ version: '0.1.0' })).toEqual({
      info: { version: '0.1.0' },
    });

    expect(parseAppVersionPayload({})).toBeNull();
    expect(parseAppVersionPayload(null)).toBeNull();
  });
});

describe('browserFallbackBridge.updater', () => {
  it('checks /api/v1/app/version, notifies listeners, and installs via safe URL or page reload', async () => {
    const openSpy = vi.fn(() => null);
    const reloadSpy = vi.fn();
    vi.stubGlobal('window', {
      __CHATBOT_VERSION__: '0.1.0',
      open: openSpy,
      location: { reload: reloadSpy },
    });

    const fetchMock = vi.fn<
      (input: string, init?: RequestInit) => Promise<{
        ok: boolean;
        status: number;
        json: () => Promise<unknown>;
      }>
    >(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          version: '0.2.0',
          notes: 'Bug fixes',
          releasePageUrl: 'https://example.com/releases/v0.2.0',
          downloadUrl: 'https://example.com/download/v0.2.0',
        },
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const bridge = getDesktopBridge();
    const updater = bridge.updater;
    if (!updater) {
      throw new Error('Expected browserFallbackBridge.updater to be defined');
    }

    const observedStatuses: string[] = [];
    const unsubscribe = updater.onStateChange((next) => {
      observedStatuses.push(next.status);
    });

    try {
      const checked = await updater.checkForUpdates();
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/app/version?platform=web&currentVersion=0.1.0',
        expect.objectContaining({ headers: { Accept: 'application/json' } })
      );
      expect(observedStatuses).toEqual(['checking', 'available']);
      expect(checked.status).toBe('available');
      expect(checked.currentVersion).toBe('0.1.0');
      expect(checked.available?.version).toBe('0.2.0');
      expect(checked.supportsAutoInstall).toBe(false);

      const installed = await updater.installUpdate();
      expect(installed).toBe(true);
      expect(openSpy).toHaveBeenCalledWith(
        'https://example.com/releases/v0.2.0',
        '_blank',
        'noopener,noreferrer'
      );
      expect(reloadSpy).not.toHaveBeenCalled();

      // When version has no external links, installUpdate reloads the page cleanly
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            version: '0.3.0',
            releasePageUrl: 'javascript:alert(1)',
          },
        }),
      });
      await updater.checkForUpdates();
      expect(await updater.installUpdate()).toBe(true);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it('transitions to up-to-date and error states cleanly', async () => {
    vi.stubGlobal('window', { __CHATBOT_VERSION__: '1.0.0' });
    const fetchMock = vi.fn<
      (input: string, init?: RequestInit) => Promise<{
        ok: boolean;
        status: number;
        json: () => Promise<unknown>;
      }>
    >(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: { version: '1.0.0' },
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const updater = getDesktopBridge().updater;
    if (!updater) {
      throw new Error('Expected browserFallbackBridge.updater to be defined');
    }
    const upToDate = await updater.checkForUpdates();
    expect(upToDate.status).toBe('up-to-date');
    expect(upToDate.available).toBeNull();
    expect(upToDate.error).toBeNull();

    fetchMock.mockRejectedValueOnce(new Error('network offline'));
    const failed = await updater.checkForUpdates();
    expect(failed.status).toBe('error');
    expect(failed.error).toContain('检查更新失败');
    expect(failed.error).toContain('network offline');
  });
});
