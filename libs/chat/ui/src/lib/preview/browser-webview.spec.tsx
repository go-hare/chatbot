import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  DesktopBridge,
  DesktopWebViewBridge,
  DesktopWebViewState,
} from '@chatbot/shared-util-desktop';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserWebView,
  normalizeWebViewUrl,
} from './browser-webview';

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

  it('navigates via URL bar, blocks dangerous schemes, supports history back/forward, reload, and viewport switching', () => {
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

    // Viewport switcher updates container width across 桌面 / 平板 / 手机
    const viewportFrame = document.querySelector(
      '[data-slot="browser-webview-viewport"]'
    ) as HTMLElement;
    expect(viewportFrame.getAttribute('data-viewport')).toBe('desktop');
    expect(viewportFrame.style.width).toBe('100%');

    fireEvent.click(screen.getByRole('button', { name: '平板' }));
    expect(viewportFrame.getAttribute('data-viewport')).toBe('tablet');
    expect(viewportFrame.style.width).toBe('768px');

    fireEvent.click(screen.getByRole('button', { name: '手机' }));
    expect(viewportFrame.getAttribute('data-viewport')).toBe('mobile');
    expect(viewportFrame.style.width).toBe('390px');

    fireEvent.click(screen.getByRole('button', { name: '桌面' }));
    expect(viewportFrame.getAttribute('data-viewport')).toBe('desktop');
    expect(viewportFrame.style.width).toBe('100%');

    // X-Frame-Options hint strip renders and can be dismissed
    expect(
      screen.getByText(/部分外部网站可能禁止 iframe 嵌入/)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '隐藏提示' }));
    expect(
      screen.queryByText(/部分外部网站可能禁止 iframe 嵌入/)
    ).toBeNull();
  });

  it('uses native WebContentsView host in Electron desktop mode, wires navigation/bounds/external open/destroy, hides iframe hint, and guards overlays', async () => {
    let stateListener: ((state: DesktopWebViewState) => void) | null = null;

    const webView: DesktopWebViewBridge = {
      show: vi.fn().mockResolvedValue({
        url: 'https://first.example.test/',
        title: 'First',
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      }),
      setBounds: vi.fn().mockResolvedValue(undefined),
      setVisible: vi.fn().mockResolvedValue(undefined),
      navigate: vi.fn().mockResolvedValue({
        url: 'https://second.example.test/docs',
        title: 'Second',
        isLoading: false,
        canGoBack: true,
        canGoForward: false,
        error: null,
      }),
      goBack: vi.fn().mockResolvedValue(undefined),
      goForward: vi.fn().mockResolvedValue(undefined),
      reload: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn().mockResolvedValue(undefined),
      onStateChange: vi.fn((listener: (state: DesktopWebViewState) => void) => {
        stateListener = listener;
        return () => {
          if (stateListener === listener) {
            stateListener = null;
          }
        };
      }),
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

    const { unmount } = render(
      <BrowserWebView initialUrl="https://first.example.test" title="原生预览" />
    );

    // Mounts native viewport host instead of iframe, and hides X-Frame-Options hint
    const host = document.querySelector(
      '[data-slot="native-webview-host"]'
    ) as HTMLElement;
    expect(host).toBeTruthy();
    expect(
      document.querySelector('[data-slot="browser-webview-iframe"]')
    ).toBeNull();
    expect(
      document.querySelector('[data-slot="browser-webview-hint"]')
    ).toBeNull();
    expect(
      document.querySelector('[data-slot="native-webview-badge"]')
    ).toBeTruthy();

    await waitFor(() => {
      expect(webView.show).toHaveBeenCalledWith({
        url: 'https://first.example.test/',
        bounds: expect.objectContaining({
          x: expect.any(Number),
          y: expect.any(Number),
          width: expect.any(Number),
          height: expect.any(Number),
        }),
      });
    });

    // Submitting a URL calls nativeWebView.navigate and reflects state changes
    const addressInput = screen.getByLabelText('网页地址') as HTMLInputElement;
    fireEvent.change(addressInput, {
      target: { value: 'second.example.test/docs' },
    });
    fireEvent.submit(addressInput.closest('form') as HTMLFormElement);

    await waitFor(() => {
      expect(webView.navigate).toHaveBeenCalledWith(
        'https://second.example.test/docs'
      );
    });

    // Simulate native state update with both back and forward enabled
    act(() => {
      stateListener?.({
        url: 'https://second.example.test/docs',
        title: 'Docs',
        isLoading: false,
        canGoBack: true,
        canGoForward: true,
        error: null,
      });
    });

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
    expect(webView.goBack).toHaveBeenCalledTimes(1);

    fireEvent.click(forwardBtn);
    expect(webView.goForward).toHaveBeenCalledTimes(1);

    fireEvent.click(reloadBtn);
    expect(webView.reload).toHaveBeenCalledTimes(1);

    // External open delegates to bridge.openExternal
    fireEvent.click(screen.getByRole('button', { name: '在外部浏览器打开' }));
    expect(openExternal).toHaveBeenCalledWith(
      'https://second.example.test/docs'
    );

    // Viewport switch triggers setBounds sync
    fireEvent.click(screen.getByRole('button', { name: '平板' }));
    expect(webView.setBounds).toHaveBeenCalled();

    // Overlay safety guard hides native view when [role="dialog"] mounts and restores + resyncs bounds on dismiss
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);

    await waitFor(() => {
      expect(webView.setVisible).toHaveBeenCalledWith(false);
    });

    const boundsCallsBeforeDismiss = (
      webView.setBounds as ReturnType<typeof vi.fn>
    ).mock.calls.length;
    document.body.removeChild(dialog);

    await waitFor(() => {
      expect(webView.setVisible).toHaveBeenCalledWith(true);
      expect(
        (webView.setBounds as ReturnType<typeof vi.fn>).mock.calls.length
      ).toBeGreaterThan(boundsCallsBeforeDismiss);
    });

    // Unmount destroys the native WebContentsView
    unmount();
    expect(webView.destroy).toHaveBeenCalledTimes(1);
  });
});
