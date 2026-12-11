import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type {
  DesktopBridge,
  DesktopWebViewAgentState,
  DesktopWebViewBridge,
  DesktopWebViewDeviceChooserEvent,
  DesktopWebViewDialogRequest,
  DesktopWebViewFindResult,
  DesktopWebViewShortcutAction,
  DesktopWebViewState,
} from '@chatbot/shared-util-desktop';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserWebView,
  normalizeWebViewUrl,
} from './browser-webview';
import {
  NativeDeviceChooserOverlay,
  NativeJsDialogOverlay,
} from './webview-native-overlays';

interface NativeWebViewHarness {
  readonly webView: DesktopWebViewBridge;
  readonly openExternal: ReturnType<typeof vi.fn>;
  readonly emitState: (state: DesktopWebViewState) => void;
  readonly emitFindResult: (result: DesktopWebViewFindResult) => void;
  readonly emitShortcut: (action: DesktopWebViewShortcutAction) => void;
}

function installNativeDesktopBridge(): NativeWebViewHarness {
  const stateListeners = new Set<(state: DesktopWebViewState) => void>();
  const findListeners = new Set<(result: DesktopWebViewFindResult) => void>();
  const shortcutListeners = new Set<
    (action: DesktopWebViewShortcutAction) => void
  >();

  const webView: DesktopWebViewBridge = {
    show: vi.fn().mockImplementation(async ({ tabKey: key, url }) => ({
      tabKey: key,
      url,
      title: 'First',
      faviconUrl: 'https://first.example.test/favicon.ico',
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      error: null,
    })),
    setBounds: vi.fn().mockResolvedValue(undefined),
    setVisible: vi.fn().mockResolvedValue(undefined),
    hideAll: vi.fn().mockResolvedValue(undefined),
    navigate: vi.fn().mockImplementation(async ({ tabKey: key, url }) => ({
      tabKey: key,
      url,
      title: 'Second',
      faviconUrl: 'https://second.example.test/favicon.ico',
      isLoading: false,
      canGoBack: true,
      canGoForward: false,
      error: null,
    })),
    goBack: vi.fn().mockResolvedValue(undefined),
    goForward: vi.fn().mockResolvedValue(undefined),
    reload: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    destroyScope: vi.fn().mockResolvedValue(undefined),
    findInPage: vi.fn().mockResolvedValue(1),
    stopFindInPage: vi.fn().mockResolvedValue(undefined),
    capturePage: vi.fn().mockResolvedValue({
      pngBytes: new Uint8Array([1, 2, 3]),
      width: 640,
      height: 480,
    }),
    onStateChange: vi.fn((listener: (state: DesktopWebViewState) => void) => {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    }),
    onFoundInPage: vi.fn(
      (listener: (result: DesktopWebViewFindResult) => void) => {
        findListeners.add(listener);
        return () => {
          findListeners.delete(listener);
        };
      }
    ),
    onContextMenuAction: vi.fn(() => () => undefined),
    onShortcutAction: vi.fn(
      (listener: (action: DesktopWebViewShortcutAction) => void) => {
        shortcutListeners.add(listener);
        return () => {
          shortcutListeners.delete(listener);
        };
      }
    ),
  };

  const openExternal = vi.fn().mockResolvedValue(true);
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
    openExternal,
    webView,
  };
  window.chatbotDesktop = bridge;

  return {
    webView,
    openExternal,
    emitState: (state) => {
      for (const listener of stateListeners) {
        listener(state);
      }
    },
    emitFindResult: (result) => {
      for (const listener of findListeners) {
        listener(result);
      }
    },
    emitShortcut: (action) => {
      for (const listener of shortcutListeners) {
        listener(action);
      }
    },
  };
}

describe('normalizeWebViewUrl', () => {
  it('blocks empty values and non-http(s) schemes', () => {
    expect(normalizeWebViewUrl('')).toBeNull();
    expect(normalizeWebViewUrl('   ')).toBeNull();
    expect(normalizeWebViewUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeWebViewUrl('  JAVASCRIPT:void(0)')).toBeNull();
    expect(normalizeWebViewUrl('data:text/html,<h1>xss</h1>')).toBeNull();
    expect(normalizeWebViewUrl('vbscript:msgbox(1)')).toBeNull();
    expect(normalizeWebViewUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeWebViewUrl('ftp://files.example.com')).toBeNull();
    expect(normalizeWebViewUrl('http://')).toBeNull();
  });

  it('prepends http:// for local loopback hosts and https:// for domains', () => {
    expect(normalizeWebViewUrl('localhost')).toBe('http://localhost/');
    expect(normalizeWebViewUrl('localhost:3000/app')).toBe(
      'http://localhost:3000/app'
    );
    expect(normalizeWebViewUrl('127.0.0.1:5173')).toBe(
      'http://127.0.0.1:5173/'
    );
    expect(normalizeWebViewUrl('0.0.0.0:8080/health')).toBe(
      'http://0.0.0.0:8080/health'
    );
    expect(normalizeWebViewUrl('www.assistant-ui.com')).toBe(
      'https://www.assistant-ui.com/'
    );
    expect(normalizeWebViewUrl('example.com:8443/docs')).toBe(
      'https://example.com:8443/docs'
    );
    expect(normalizeWebViewUrl('https://docs.example.test/guide?a=1')).toBe(
      'https://docs.example.test/guide?a=1'
    );
  });
});

describe('BrowserWebView', () => {
  afterEach(() => {
    cleanup();
    delete window.chatbotDesktop;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows quick presets in empty state and launches preview on preset click', () => {
    render(<BrowserWebView initialUrl="" title="网页预览" />);

    expect(screen.getByText('输入网址开始网页预览')).toBeTruthy();
    expect(
      document.querySelector('[data-slot="browser-webview-iframe"]')
    ).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /本地前端 · 3000/ }));

    const iframe = document.querySelector(
      '[data-slot="browser-webview-iframe"]'
    ) as HTMLIFrameElement;
    expect(iframe).toBeTruthy();
    expect(iframe.getAttribute('src')).toBe('http://localhost:3000/');
    expect(iframe.getAttribute('sandbox')).toBe(
      'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads'
    );
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');

    // Loading bar clears once iframe load event fires
    expect(
      document.querySelector('[data-slot="browser-webview-loading"]')
    ).toBeTruthy();
    fireEvent.load(iframe);
    expect(
      document.querySelector('[data-slot="browser-webview-loading"]')
    ).toBeNull();

    // External new-tab link reflects active URL
    const externalLink = screen.getByRole('link', { name: '在新标签页打开' });
    expect(externalLink.getAttribute('href')).toBe('http://localhost:3000/');
    expect(externalLink.getAttribute('target')).toBe('_blank');
    expect(externalLink.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('navigates via URL bar, blocks dangerous schemes, supports history back/forward, reload, and renders full-bleed iframe without viewport switcher', () => {
    render(
      <BrowserWebView initialUrl="https://first.example.test" title="示例页" />
    );

    const addressInput = screen.getByLabelText('网页地址') as HTMLInputElement;
    const backBtn = screen.getByRole('button', {
      name: '后退',
    }) as HTMLButtonElement;
    const forwardBtn = screen.getByRole('button', {
      name: '前进',
    }) as HTMLButtonElement;
    const reloadBtn = screen.getByRole('button', {
      name: '刷新页面',
    }) as HTMLButtonElement;

    expect(addressInput.value).toBe('https://first.example.test/');
    expect(backBtn.disabled).toBe(true);
    expect(forwardBtn.disabled).toBe(true);

    // Blocked dangerous scheme shows inline error without changing iframe src
    fireEvent.change(addressInput, {
      target: { value: 'javascript:alert(1)' },
    });
    fireEvent.submit(addressInput.closest('form') as HTMLFormElement);
    expect(screen.getByRole('alert').textContent).toContain(
      '请输入有效的 http:// 或 https:// 网址'
    );
    expect(
      document
        .querySelector('[data-slot="browser-webview-iframe"]')
        ?.getAttribute('src')
    ).toBe('https://first.example.test/');

    // Valid domain without scheme normalizes to https:// and pushes onto history
    fireEvent.change(addressInput, {
      target: { value: 'second.example.test/docs' },
    });
    fireEvent.submit(addressInput.closest('form') as HTMLFormElement);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(addressInput.value).toBe('https://second.example.test/docs');
    expect(
      document
        .querySelector('[data-slot="browser-webview-iframe"]')
        ?.getAttribute('src')
    ).toBe('https://second.example.test/docs');
    expect(backBtn.disabled).toBe(false);
    expect(forwardBtn.disabled).toBe(true);

    // Navigate Back then Forward
    fireEvent.click(backBtn);
    expect(addressInput.value).toBe('https://first.example.test/');
    expect(backBtn.disabled).toBe(true);
    expect(forwardBtn.disabled).toBe(false);

    fireEvent.click(forwardBtn);
    expect(addressInput.value).toBe('https://second.example.test/docs');
    expect(forwardBtn.disabled).toBe(true);

    // Reload bumps data-reload-key and remounts iframe
    const beforeReload = document.querySelector(
      '[data-slot="browser-webview-iframe"]'
    );
    expect(beforeReload?.getAttribute('data-reload-key')).toBe('0');
    fireEvent.click(reloadBtn);
    const afterReload = document.querySelector(
      '[data-slot="browser-webview-iframe"]'
    );
    expect(afterReload).not.toBe(beforeReload);
    expect(afterReload?.getAttribute('data-reload-key')).toBe('1');

    // Renders full-bleed iframe without the viewport switcher row
    expect(screen.queryByRole('group', { name: '视口尺寸' })).toBeNull();
    expect(
      document.querySelector('[data-slot="browser-webview-viewport"]')
    ).toBeNull();
    expect(afterReload?.className).toContain('h-full');
    expect(afterReload?.className).toContain('w-full');

    // X-Frame-Options hint strip renders and can be dismissed
    expect(
      screen.getByText(/部分外部网站可能禁止 iframe 嵌入/)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '隐藏提示' }));
    expect(
      screen.queryByText(/部分外部网站可能禁止 iframe 嵌入/)
    ).toBeNull();
  });

  it('wires keyed DesktopWebViewBridge lifecycle, filters events strictly by tabKey, toggles visibility without destroy on unmount, and guards overlays', async () => {
    const tabKey = 'scope-1:tab-a';
    const harness = installNativeDesktopBridge();
    const onMetaChange = vi.fn();

    const { rerender, unmount } = render(
      <BrowserWebView
        tabKey={tabKey}
        initialUrl="https://first.example.test"
        title="原生预览"
        isVisible={true}
        onMetaChange={onMetaChange}
      />
    );

    const host = document.querySelector(
      '[data-slot="native-webview-host"]'
    ) as HTMLElement;
    expect(host).toBeTruthy();
    expect(host.className).toContain('h-full');
    expect(host.className).toContain('w-full');
    expect(
      document.querySelector('[data-slot="browser-webview-iframe"]')
    ).toBeNull();
    expect(
      document.querySelector('[data-slot="browser-webview-hint"]')
    ).toBeNull();
    expect(screen.queryByRole('group', { name: '视口尺寸' })).toBeNull();
    expect(
      document.querySelector('[data-slot="native-webview-badge"]')
    ).toBeNull();

    await waitFor(() => {
      expect(harness.webView.show).toHaveBeenCalledWith({
        tabKey,
        url: 'https://first.example.test/',
        bounds: expect.objectContaining({
          x: expect.any(Number),
          y: expect.any(Number),
          width: expect.any(Number),
          height: expect.any(Number),
        }),
      });
    });

    await waitFor(() => {
      expect(onMetaChange).toHaveBeenCalledWith({
        title: 'First',
        url: 'https://first.example.test/',
        faviconUrl: 'https://first.example.test/favicon.ico',
      });
    });

    // Submitting a URL calls keyed nativeWebView.navigate
    const addressInput = screen.getByLabelText('网页地址') as HTMLInputElement;
    fireEvent.change(addressInput, {
      target: { value: 'second.example.test/docs' },
    });
    fireEvent.submit(addressInput.closest('form') as HTMLFormElement);

    await waitFor(() => {
      expect(harness.webView.navigate).toHaveBeenCalledWith({
        tabKey,
        url: 'https://second.example.test/docs',
      });
    });

    // Strictly ignores state updates belonging to another tabKey
    const metaCallsBeforeOtherTab = onMetaChange.mock.calls.length;
    act(() => {
      harness.emitState({
        tabKey: 'scope-1:tab-other',
        url: 'https://other.example.test/',
        title: 'Other Tab',
        faviconUrl: 'https://other.example.test/favicon.ico',
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        error: 'Should not appear',
      });
    });
    expect(addressInput.value).toBe('https://second.example.test/docs');
    expect(screen.queryByText('Should not appear')).toBeNull();
    expect(onMetaChange).toHaveBeenCalledTimes(metaCallsBeforeOtherTab);

    // Accepts state updates for matching tabKey and avoids redundant onMetaChange
    act(() => {
      harness.emitState({
        tabKey,
        url: 'https://second.example.test/docs',
        title: 'Docs',
        faviconUrl: 'https://second.example.test/favicon.ico',
        isLoading: false,
        canGoBack: true,
        canGoForward: true,
        error: null,
      });
    });
    expect(onMetaChange).toHaveBeenLastCalledWith({ title: 'Docs' });
    const metaCallsAfterDocs = onMetaChange.mock.calls.length;
    act(() => {
      harness.emitState({
        tabKey,
        url: 'https://second.example.test/docs',
        title: 'Docs',
        faviconUrl: 'https://second.example.test/favicon.ico',
        isLoading: false,
        canGoBack: true,
        canGoForward: true,
        error: null,
      });
    });
    expect(onMetaChange).toHaveBeenCalledTimes(metaCallsAfterDocs);

    const backBtn = screen.getByRole('button', {
      name: '后退',
    }) as HTMLButtonElement;
    const forwardBtn = screen.getByRole('button', {
      name: '前进',
    }) as HTMLButtonElement;
    const reloadBtn = screen.getByRole('button', {
      name: '刷新页面',
    }) as HTMLButtonElement;

    expect(backBtn.disabled).toBe(false);
    expect(forwardBtn.disabled).toBe(false);

    fireEvent.click(backBtn);
    expect(harness.webView.goBack).toHaveBeenCalledWith(tabKey);

    fireEvent.click(forwardBtn);
    expect(harness.webView.goForward).toHaveBeenCalledWith(tabKey);

    fireEvent.click(reloadBtn);
    expect(harness.webView.reload).toHaveBeenCalledWith(tabKey);

    // External open delegates to bridge.openExternal
    fireEvent.click(screen.getByRole('button', { name: '在外部浏览器打开' }));
    expect(harness.openExternal).toHaveBeenCalledWith(
      'https://second.example.test/docs'
    );

    // Toggling the find bar triggers keyed setBounds sync
    fireEvent.click(screen.getByRole('button', { name: '页内查找' }));
    expect(harness.webView.setBounds).toHaveBeenCalledWith({
      tabKey,
      bounds: expect.objectContaining({
        x: expect.any(Number),
        y: expect.any(Number),
      }),
    });
    fireEvent.click(screen.getByRole('button', { name: '关闭页内查找' }));

    // Overlay safety guard hides native view when [role="dialog"] mounts and restores + resyncs bounds on dismiss
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);

    await waitFor(() => {
      expect(harness.webView.setVisible).toHaveBeenCalledWith({
        tabKey,
        visible: false,
      });
    });

    const boundsCallsBeforeDismiss = (
      harness.webView.setBounds as ReturnType<typeof vi.fn>
    ).mock.calls.length;
    document.body.removeChild(dialog);

    await waitFor(() => {
      expect(harness.webView.setVisible).toHaveBeenCalledWith({
        tabKey,
        visible: true,
      });
      expect(
        (harness.webView.setBounds as ReturnType<typeof vi.fn>).mock.calls.length
      ).toBeGreaterThan(boundsCallsBeforeDismiss);
    });

    // Setting isVisible={false} hides the keyed native view
    rerender(
      <BrowserWebView
        tabKey={tabKey}
        initialUrl="https://first.example.test"
        title="原生预览"
        isVisible={false}
        onMetaChange={onMetaChange}
      />
    );
    await waitFor(() => {
      expect(harness.webView.setVisible).toHaveBeenLastCalledWith({
        tabKey,
        visible: false,
      });
    });

    // Scheme A keep-alive: unmount NEVER calls destroy()
    unmount();
    expect(harness.webView.destroy).not.toHaveBeenCalled();
  });

  it('supports floating find-in-page bar (button, Cmd+F, shortcut action, match count, prev/next, close) and capture-to-chat', async () => {
    const tabKey = 'scope-2:tab-find';
    const harness = installNativeDesktopBridge();
    const onCaptureToChat = vi.fn().mockResolvedValue(undefined);

    render(
      <BrowserWebView
        tabKey={tabKey}
        initialUrl="https://docs.example.test"
        title="文档"
        isVisible={true}
        onCaptureToChat={onCaptureToChat}
      />
    );

    await waitFor(() => {
      expect(harness.webView.show).toHaveBeenCalledTimes(1);
    });

    // Capture button delegates tabKey to onCaptureToChat
    fireEvent.click(screen.getByRole('button', { name: '截图发送到对话' }));
    await waitFor(() => {
      expect(onCaptureToChat).toHaveBeenCalledWith(tabKey);
    });

    // Toolbar Find button toggles floating find bar
    const findToggleBtn = screen.getByRole('button', { name: '页内查找' });
    expect(findToggleBtn.getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeNull();

    fireEvent.click(findToggleBtn);
    expect(findToggleBtn.getAttribute('aria-pressed')).toBe('true');
    const findInput = screen.getByLabelText('页内查找内容') as HTMLInputElement;
    expect(findInput).toBeTruthy();

    // Typing triggers debounced findInPage
    vi.useFakeTimers();
    fireEvent.change(findInput, { target: { value: 'gateway' } });
    expect(harness.webView.findInPage).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(130);
    });
    expect(harness.webView.findInPage).toHaveBeenCalledWith({
      tabKey,
      text: 'gateway',
      forward: true,
      findNext: false,
    });
    vi.useRealTimers();

    // Ignores found-in-page results from another tabKey
    act(() => {
      harness.emitFindResult({
        tabKey: 'scope-2:other-tab',
        requestId: 9,
        activeMatchOrdinal: 99,
        matches: 99,
        finalUpdate: true,
      });
    });
    expect(screen.getByText('0 / 0')).toBeTruthy();

    // Displays activeMatchOrdinal / matches for matching tabKey
    act(() => {
      harness.emitFindResult({
        tabKey,
        requestId: 1,
        activeMatchOrdinal: 1,
        matches: 12,
        finalUpdate: true,
      });
    });
    expect(screen.getByText('1 / 12')).toBeTruthy();

    // Next / Prev buttons and Enter / Shift+Enter call findInPage with findNext: true
    fireEvent.click(screen.getByRole('button', { name: '下一处' }));
    expect(harness.webView.findInPage).toHaveBeenLastCalledWith({
      tabKey,
      text: 'gateway',
      forward: true,
      findNext: true,
    });

    fireEvent.click(screen.getByRole('button', { name: '上一处' }));
    expect(harness.webView.findInPage).toHaveBeenLastCalledWith({
      tabKey,
      text: 'gateway',
      forward: false,
      findNext: true,
    });

    fireEvent.keyDown(findInput, { key: 'Enter', shiftKey: true });
    expect(harness.webView.findInPage).toHaveBeenLastCalledWith({
      tabKey,
      text: 'gateway',
      forward: false,
      findNext: true,
    });

    // Closing calls stopFindInPage and hides find bar
    fireEvent.click(screen.getByRole('button', { name: '关闭页内查找' }));
    expect(harness.webView.stopFindInPage).toHaveBeenCalledWith(tabKey);
    expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeNull();

    // Re-opens via Cmd+F on window, closes via Escape
    fireEvent.keyDown(window, { key: 'f', metaKey: true });
    expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText('页内查找内容'), { key: 'Escape' });
    expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeNull();

    // Ignores shortcut action for another tabKey, opens for matching tabKey
    act(() => {
      harness.emitShortcut({ type: 'find', tabKey: 'scope-2:other-tab' });
    });
    expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeNull();

    act(() => {
      harness.emitShortcut({ type: 'find', tabKey });
    });
    expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeTruthy();
  });

  it('intercepts Escape in capture phase to close only the find bar without triggering bubble-phase window listeners, and handles guest escape shortcuts', async () => {
    const tabKey = 'scope-3:tab-esc';
    const harness = installNativeDesktopBridge();

    // Register a bubble-phase window listener BEFORE mounting BrowserWebView (mimicking CanvasPreviewSidebar)
    const sidebarEscapeSpy = vi.fn();
    const rawBubbleSpy = vi.fn();
    const handleSidebarEscape = (event: KeyboardEvent) => {
      rawBubbleSpy(event);
      if (event.key === 'Escape' && !event.defaultPrevented) {
        sidebarEscapeSpy();
      }
    };
    window.addEventListener('keydown', handleSidebarEscape);

    try {
      render(
        <BrowserWebView
          tabKey={tabKey}
          initialUrl="https://docs.example.test/escape"
          title="Escape Test"
          isVisible={true}
        />
      );

      await waitFor(() => {
        expect(harness.webView.show).toHaveBeenCalledTimes(1);
      });

      // Open find bar, then move focus outside find input to the address bar
      fireEvent.keyDown(window, { key: 'f', metaKey: true });
      expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeTruthy();
      const addressInput = screen.getByLabelText('网页地址') as HTMLInputElement;
      addressInput.focus();
      expect(document.activeElement).toBe(addressInput);

      // Modified Escape does not dismiss find bar
      fireEvent.keyDown(addressInput, { key: 'Escape', shiftKey: true });
      expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeTruthy();

      // Unmodified Escape from address bar is captured by BrowserWebView, calls preventDefault + stopFindInPage, and never triggers bubble window listener
      rawBubbleSpy.mockClear();
      sidebarEscapeSpy.mockClear();
      const escapeFromAddress = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        addressInput.dispatchEvent(escapeFromAddress);
      });
      expect(escapeFromAddress.defaultPrevented).toBe(true);
      expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeNull();
      expect(harness.webView.stopFindInPage).toHaveBeenCalledWith(tabKey);
      expect(rawBubbleSpy).not.toHaveBeenCalled();
      expect(sidebarEscapeSpy).not.toHaveBeenCalled();

      // Once find bar is closed, Escape propagates normally to bubble-phase listeners (e.g. CanvasPreviewSidebar)
      const escapeAfterClosed = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        addressInput.dispatchEvent(escapeAfterClosed);
      });
      expect(sidebarEscapeSpy).toHaveBeenCalledTimes(1);

      // Guest WebContentsView escape shortcut closes open find bar and calls stopFindInPage
      act(() => {
        harness.emitShortcut({ type: 'find', tabKey });
      });
      expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeTruthy();

      (harness.webView.stopFindInPage as ReturnType<typeof vi.fn>).mockClear();
      act(() => {
        harness.emitShortcut({ type: 'escape', tabKey: 'scope-3:other-tab' });
      });
      expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeTruthy();
      expect(harness.webView.stopFindInPage).not.toHaveBeenCalled();

      act(() => {
        harness.emitShortcut({ type: 'escape', tabKey });
      });
      expect(document.querySelector('[data-slot="webview-find-bar"]')).toBeNull();
      expect(harness.webView.stopFindInPage).toHaveBeenCalledWith(tabKey);

      // Emitting escape again when find bar is already closed is a no-op
      (harness.webView.stopFindInPage as ReturnType<typeof vi.fn>).mockClear();
      act(() => {
        harness.emitShortcut({ type: 'escape', tabKey });
      });
      expect(harness.webView.stopFindInPage).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', handleSidebarEscape);
    }
  });

  it('coalesces rapid window resize bounds sync via requestAnimationFrame and cancels pending frame on unmount', async () => {
    const tabKey = 'scope-4:tab-raf';
    const harness = installNativeDesktopBridge();

    let nextRafId = 1;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback: FrameRequestCallback) => {
        const id = nextRafId;
        nextRafId += 1;
        rafCallbacks.set(id, callback);
        return id;
      });
    const cancelRafSpy = vi
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation((id: number) => {
        rafCallbacks.delete(id);
      });

    const { unmount } = render(
      <BrowserWebView
        tabKey={tabKey}
        initialUrl="https://docs.example.test/resize"
        title="Resize Test"
        isVisible={true}
      />
    );

    await waitFor(() => {
      expect(harness.webView.show).toHaveBeenCalledTimes(1);
    });

    (harness.webView.setBounds as ReturnType<typeof vi.fn>).mockClear();
    rafSpy.mockClear();

    // Multiple rapid resize events in the same frame schedule only one rAF and zero immediate setBounds
    fireEvent(window, new Event('resize'));
    fireEvent(window, new Event('resize'));
    fireEvent(window, new Event('resize'));
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(harness.webView.setBounds).not.toHaveBeenCalled();

    // Flushing the animation frame calls setBounds exactly once
    act(() => {
      for (const [id, cb] of [...rafCallbacks.entries()]) {
        rafCallbacks.delete(id);
        cb(16);
      }
    });
    expect(harness.webView.setBounds).toHaveBeenCalledTimes(1);

    // Scheduling another resize and unmounting cancels the pending animation frame
    fireEvent(window, new Event('resize'));
    expect(rafCallbacks.size).toBe(1);
    unmount();
    expect(cancelRafSpy).toHaveBeenCalledTimes(1);
    expect(rafCallbacks.size).toBe(0);
  });

  it('uses Z-order overlay demotion without hiding and renders hosted JS dialog, device chooser, download bar, and upload notice', async () => {
    const tabKey = 'scope-5:tab-hosted';
    const harness = installNativeDesktopBridge();
    const dialogListeners = new Set<
      (req: {
        requestId: string;
        tabKey: string;
        kind: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
        message: string;
        defaultValue: string;
        origin: string;
      }) => void
    >();
    const deviceListeners = new Set<
      (ev: {
        type: 'open' | 'update' | 'close';
        requestId: string;
        tabKey?: string;
        kind?: 'hid' | 'usb' | 'serial' | 'bluetooth';
        origin?: string;
        devices?: readonly { id: string; label: string }[];
      }) => void
    >();
    const downloadListeners = new Set<
      (item: {
        downloadId: string;
        tabKey: string;
        filename: string;
        url: string;
        savePath: string;
        mimeType: string;
        receivedBytes: number;
        totalBytes: number;
        isExecutable: boolean;
        state:
          | 'awaiting-approval'
          | 'progressing'
          | 'completed'
          | 'cancelled'
          | 'interrupted';
      }) => void
    >();
    const uploadListeners = new Set<
      (notice: { tabKey: string; reason: string }) => void
    >();

    const setOverlayActive = vi.fn().mockResolvedValue(undefined);
    const respondToDialog = vi.fn().mockResolvedValue(undefined);
    const respondToDeviceChooser = vi.fn().mockResolvedValue(undefined);
    const respondToDownload = vi.fn().mockResolvedValue(undefined);
    const takeOverFromAgent = vi.fn().mockResolvedValue(undefined);
    const agentListeners = new Set<
      (state: {
        tabKey: string;
        active: boolean;
        actionLabel?: string;
        cursorX?: number;
        cursorY?: number;
        cursorAction?: string;
      }) => void
    >();

    Object.assign(harness.webView, {
      setOverlayActive,
      respondToDialog,
      respondToDeviceChooser,
      respondToDownload,
      takeOverFromAgent,
      getDownloadDir: vi.fn().mockResolvedValue('/tmp/downloads'),
      chooseDownloadDir: vi.fn().mockResolvedValue('/tmp/custom-downloads'),
      showDownloadedItem: vi.fn().mockResolvedValue(true),
      onDialogRequest: vi.fn((cb) => {
        dialogListeners.add(cb);
        return () => dialogListeners.delete(cb);
      }),
      onDeviceChooserEvent: vi.fn((cb) => {
        deviceListeners.add(cb);
        return () => deviceListeners.delete(cb);
      }),
      onDownloadStateChange: vi.fn((cb) => {
        downloadListeners.add(cb);
        return () => downloadListeners.delete(cb);
      }),
      onUploadNotice: vi.fn((cb) => {
        uploadListeners.add(cb);
        return () => uploadListeners.delete(cb);
      }),
      onAgentStateChange: vi.fn((cb) => {
        agentListeners.add(cb);
        return () => agentListeners.delete(cb);
      }),
    });

    render(
      <BrowserWebView
        tabKey={tabKey}
        initialUrl="https://app.example.test"
        title="Hosted App"
        isVisible={true}
      />
    );

    await waitFor(() => {
      expect(harness.webView.show).toHaveBeenCalledTimes(1);
    });
    expect(document.body.dataset.hasBrowserHole).toBe('true');

    // Hosted prompt opens -> renders role="alertdialog" and demotes via setOverlayActive without calling setVisible(false)
    act(() => {
      for (const listener of dialogListeners) {
        listener({
          requestId: 'dlg-1',
          tabKey,
          kind: 'prompt',
          message: 'Project name?',
          defaultValue: 'chatbot',
          origin: 'https://app.example.test',
        });
      }
    });

    await waitFor(() => {
      expect(setOverlayActive).toHaveBeenCalledWith({
        tabKey,
        overlayActive: true,
      });
    });
    expect(harness.webView.setVisible).not.toHaveBeenCalledWith({
      tabKey,
      visible: false,
    });

    const input = screen.getByLabelText('网页输入内容') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'chatbot-v2' } });
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(respondToDialog).toHaveBeenCalledWith({
      requestId: 'dlg-1',
      accepted: true,
      promptValue: 'chatbot-v2',
    });

    // Hosted USB device chooser
    act(() => {
      for (const listener of deviceListeners) {
        listener({
          type: 'open',
          requestId: 'dev-1',
          tabKey,
          kind: 'usb',
          origin: 'https://app.example.test',
          devices: [{ id: 'u1', label: 'Debugger Probe (1234:5678)' }],
        });
      }
    });
    fireEvent.click(screen.getByRole('button', { name: '配对连接' }));
    expect(respondToDeviceChooser).toHaveBeenCalledWith({
      requestId: 'dev-1',
      deviceId: 'u1',
    });

    // Hosted executable download approval + upload notice banner
    act(() => {
      for (const listener of downloadListeners) {
        listener({
          downloadId: 'dl-1',
          tabKey,
          filename: 'agent-setup.dmg',
          url: 'https://app.example.test/agent-setup.dmg',
          savePath: '/tmp/downloads/agent-setup.dmg',
          mimeType: 'application/x-apple-diskimage',
          receivedBytes: 0,
          totalBytes: 1024,
          isExecutable: true,
          state: 'awaiting-approval',
        });
      }
      for (const listener of uploadListeners) {
        listener({
          tabKey,
          reason: '文件超过单文件 50 MiB 上限。',
        });
      }
    });

    expect(screen.getByText('文件超过单文件 50 MiB 上限。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '允许' }));
    expect(respondToDownload).toHaveBeenCalledWith({
      downloadId: 'dl-1',
      action: 'allow',
    });

    // Hosted Agent control overlay + virtual cursor + user takeover button
    act(() => {
      for (const listener of agentListeners) {
        listener({
          tabKey,
          active: true,
          actionLabel: '点击元素 #submit',
          cursorX: 88,
          cursorY: 144,
          cursorAction: 'click',
        });
      }
    });
    expect(screen.getByText('点击元素 #submit')).toBeTruthy();
    expect(
      document.querySelector('[data-slot="webview-agent-cursor"]')
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '暂停并接管' }));
    expect(takeOverFromAgent).toHaveBeenCalledWith(tabKey);
  });

  it('syncs data-has-browser-hole on both document.documentElement and document.body and cleans up when hidden or unmounted', async () => {
    const harness = installNativeDesktopBridge();
    const setOverlayActive = vi.fn().mockResolvedValue(undefined);
    Object.assign(harness.webView, { setOverlayActive });

    const { rerender, unmount } = render(
      <>
        <BrowserWebView
          tabKey="hole:tab-1"
          initialUrl="https://one.example.test"
          title="Tab 1"
          isVisible={true}
        />
        <BrowserWebView
          tabKey="hole:tab-2"
          initialUrl="https://two.example.test"
          title="Tab 2"
          isVisible={false}
        />
      </>
    );

    await waitFor(() => {
      expect(document.documentElement.dataset.hasBrowserHole).toBe('true');
      expect(document.body.dataset.hasBrowserHole).toBe('true');
    });

    // Hiding the only visible tab removes data-has-browser-hole from both html and body
    rerender(
      <>
        <BrowserWebView
          tabKey="hole:tab-1"
          initialUrl="https://one.example.test"
          title="Tab 1"
          isVisible={false}
        />
        <BrowserWebView
          tabKey="hole:tab-2"
          initialUrl="https://two.example.test"
          title="Tab 2"
          isVisible={false}
        />
      </>
    );

    await waitFor(() => {
      expect(document.documentElement.dataset.hasBrowserHole).toBeUndefined();
      expect(document.body.dataset.hasBrowserHole).toBeUndefined();
    });

    // Showing both tabs and then hiding one keeps the attribute until both are gone
    rerender(
      <>
        <BrowserWebView
          tabKey="hole:tab-1"
          initialUrl="https://one.example.test"
          title="Tab 1"
          isVisible={true}
        />
        <BrowserWebView
          tabKey="hole:tab-2"
          initialUrl="https://two.example.test"
          title="Tab 2"
          isVisible={true}
        />
      </>
    );

    await waitFor(() => {
      expect(document.documentElement.dataset.hasBrowserHole).toBe('true');
      expect(document.body.dataset.hasBrowserHole).toBe('true');
    });

    rerender(
      <>
        <BrowserWebView
          tabKey="hole:tab-1"
          initialUrl="https://one.example.test"
          title="Tab 1"
          isVisible={false}
        />
        <BrowserWebView
          tabKey="hole:tab-2"
          initialUrl="https://two.example.test"
          title="Tab 2"
          isVisible={true}
        />
      </>
    );

    expect(document.documentElement.dataset.hasBrowserHole).toBe('true');
    expect(document.body.dataset.hasBrowserHole).toBe('true');

    unmount();
    expect(document.documentElement.dataset.hasBrowserHole).toBeUndefined();
    expect(document.body.dataset.hasBrowserHole).toBeUndefined();
  });

  it('demotes native WebView overlay when a [role="listbox"] element mounts and restores on removal', async () => {
    const tabKey = 'scope-6:tab-listbox';
    const harness = installNativeDesktopBridge();
    const setOverlayActive = vi.fn().mockResolvedValue(undefined);
    Object.assign(harness.webView, { setOverlayActive });

    render(
      <BrowserWebView
        tabKey={tabKey}
        initialUrl="https://listbox.example.test"
        title="Listbox Overlay"
        isVisible={true}
      />
    );

    await waitFor(() => {
      expect(harness.webView.show).toHaveBeenCalledTimes(1);
    });

    setOverlayActive.mockClear();
    const listbox = document.createElement('div');
    listbox.setAttribute('role', 'listbox');
    document.body.appendChild(listbox);

    try {
      await waitFor(() => {
        expect(setOverlayActive).toHaveBeenCalledWith({
          tabKey,
          overlayActive: true,
        });
      });
      expect(harness.webView.setVisible).not.toHaveBeenCalledWith({
        tabKey,
        visible: false,
      });

      document.body.removeChild(listbox);

      await waitFor(() => {
        expect(setOverlayActive).toHaveBeenCalledWith({
          tabKey,
          overlayActive: false,
        });
      });
    } finally {
      if (listbox.parentNode) {
        listbox.parentNode.removeChild(listbox);
      }
    }
  });

  it('handles Escape and Enter keyboard shortcuts for NativeJsDialogOverlay alert/confirm and NativeDeviceChooserOverlay', () => {
    const bubbleEscapeSpy = vi.fn();
    const onBubbleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        bubbleEscapeSpy();
      }
    };
    window.addEventListener('keydown', onBubbleEscape);

    try {
      // Alert: Enter confirms, Escape dismisses without propagating to bubble listeners
      const alertDialog: DesktopWebViewDialogRequest = {
        requestId: 'alert-1',
        tabKey: 'tab-kbd',
        kind: 'alert',
        message: 'Saved successfully',
        defaultValue: '',
        origin: 'https://kbd.example.test',
      };
      const onAlertRespond = vi.fn();
      const { rerender, unmount } = render(
        <NativeJsDialogOverlay
          dialog={alertDialog}
          onRespond={onAlertRespond}
        />
      );

      fireEvent.keyDown(window, { key: 'Enter' });
      expect(onAlertRespond).toHaveBeenLastCalledWith(true, undefined);

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onAlertRespond).toHaveBeenLastCalledWith(true);
      expect(bubbleEscapeSpy).not.toHaveBeenCalled();

      // Confirm: Enter confirms (true), Escape cancels (false)
      const confirmDialog: DesktopWebViewDialogRequest = {
        requestId: 'confirm-1',
        tabKey: 'tab-kbd',
        kind: 'confirm',
        message: 'Delete draft?',
        defaultValue: '',
        origin: 'https://kbd.example.test',
      };
      const onConfirmRespond = vi.fn();
      rerender(
        <NativeJsDialogOverlay
          dialog={confirmDialog}
          onRespond={onConfirmRespond}
        />
      );

      fireEvent.keyDown(window, { key: 'Enter' });
      expect(onConfirmRespond).toHaveBeenLastCalledWith(true, undefined);

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onConfirmRespond).toHaveBeenLastCalledWith(false);
      expect(bubbleEscapeSpy).not.toHaveBeenCalled();

      unmount();

      // Device chooser: Escape cancels (null), Enter confirms selected device
      const chooserWithDevices: DesktopWebViewDeviceChooserEvent = {
        type: 'open',
        requestId: 'chooser-1',
        tabKey: 'tab-kbd',
        kind: 'usb',
        origin: 'https://kbd.example.test',
        devices: [
          { id: 'dev-a', label: 'Sensor A' },
          { id: 'dev-b', label: 'Sensor B' },
        ],
      };
      const onChooserRespond = vi.fn();
      const chooserRender = render(
        <NativeDeviceChooserOverlay
          chooser={chooserWithDevices}
          onRespond={onChooserRespond}
        />
      );

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onChooserRespond).toHaveBeenLastCalledWith(null);
      expect(bubbleEscapeSpy).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Sensor B' }));
      fireEvent.keyDown(window, { key: 'Enter' });
      expect(onChooserRespond).toHaveBeenLastCalledWith('dev-b');

      // Device chooser with empty list: Enter is a no-op, Escape cancels
      onChooserRespond.mockClear();
      chooserRender.rerender(
        <NativeDeviceChooserOverlay
          chooser={{
            ...chooserWithDevices,
            requestId: 'chooser-empty',
            devices: [],
          }}
          onRespond={onChooserRespond}
        />
      );

      fireEvent.keyDown(window, { key: 'Enter' });
      expect(onChooserRespond).not.toHaveBeenCalled();

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onChooserRespond).toHaveBeenCalledWith(null);

      chooserRender.unmount();
    } finally {
      window.removeEventListener('keydown', onBubbleEscape);
    }
  });

  it('hides native WebView when a [data-native-overlay="true"] element enters the DOM and restores when removed', async () => {
    const tabKey = 'scope-overlay:tab-1';
    const harness = installNativeDesktopBridge();

    render(
      <BrowserWebView
        tabKey={tabKey}
        initialUrl="https://overlay.example.test"
        title="叠加检测"
        isVisible={true}
      />
    );

    await waitFor(() => {
      expect(harness.webView.show).toHaveBeenCalled();
    });

    const overlay = document.createElement('div');
    overlay.setAttribute('data-native-overlay', 'true');
    document.body.appendChild(overlay);

    await waitFor(() => {
      expect(harness.webView.setVisible).toHaveBeenCalledWith({
        tabKey,
        visible: false,
      });
    });

    document.body.removeChild(overlay);

    await waitFor(() => {
      expect(harness.webView.setVisible).toHaveBeenCalledWith({
        tabKey,
        visible: true,
      });
    });
  });

  it('renders the controlling agent AgentAvatar in the takeover capsule and falls back to Bot when no agent identity is provided', async () => {
    const tabKey = 'scope-agent-avatar:tab-1';
    const harness = installNativeDesktopBridge();
    const agentListeners = new Set<(state: DesktopWebViewAgentState) => void>();

    Object.assign(harness.webView, {
      onAgentStateChange: vi.fn((cb: (state: DesktopWebViewAgentState) => void) => {
        agentListeners.add(cb);
        return () => agentListeners.delete(cb);
      }),
    });

    const claudeAgent: AgentSender = {
      kind: 'agent',
      id: 'agent-claude',
      name: 'Claude 架构师',
      platform: 'claude_code',
      badge: 'Claude',
      wakeState: 'thinking',
    };

    render(
      <BrowserWebView
        tabKey={tabKey}
        initialUrl="https://agent.example.test"
        title="Agent 控制预览"
        isVisible={true}
        availableAgents={[claudeAgent]}
      />
    );

    await waitFor(() => {
      expect(harness.webView.show).toHaveBeenCalledTimes(1);
    });

    act(() => {
      for (const listener of agentListeners) {
        listener({
          tabKey,
          active: true,
          agentId: 'agent-claude',
          agentName: 'Claude 架构师',
          actionLabel: '填写表单',
        });
      }
    });

    const overlay = document.querySelector(
      '[data-slot="webview-agent-control"]'
    ) as HTMLElement;
    expect(overlay).toBeTruthy();
    expect(
      overlay.querySelector('img[data-crosspet-character="claude"]')
    ).toBeTruthy();
    expect(overlay.querySelector('svg.lucide-bot')).toBeNull();
    expect(screen.getByText('Claude 架构师 · 填写表单')).toBeTruthy();

    act(() => {
      for (const listener of agentListeners) {
        listener({
          tabKey,
          active: true,
          actionLabel: '执行自动化操作',
        });
      }
    });

    const fallbackOverlay = document.querySelector(
      '[data-slot="webview-agent-control"]'
    ) as HTMLElement;
    expect(fallbackOverlay).toBeTruthy();
    expect(
      fallbackOverlay.querySelector('img[data-crosspet-character]')
    ).toBeNull();
    expect(fallbackOverlay.querySelector('svg.lucide-bot')).toBeTruthy();
    expect(screen.getByText('执行自动化操作')).toBeTruthy();
  });
});
