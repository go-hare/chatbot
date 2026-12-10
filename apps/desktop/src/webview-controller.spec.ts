import type { DesktopWebViewState } from '@chatbot/shared-util-desktop';
import type { BrowserWindow, WebContentsView } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  WebViewController,
  resolveWebViewUrl,
  sanitizeWebViewBounds,
} from './webview-controller';

describe('sanitizeWebViewBounds', () => {
  it('rounds finite positive values and clamps negative/non-finite numbers to 0', () => {
    expect(
      sanitizeWebViewBounds({ x: 10.4, y: 24.6, width: 800.2, height: 600.9 })
    ).toEqual({
      x: 10,
      y: 25,
      width: 800,
      height: 601,
    });

    expect(
      sanitizeWebViewBounds({
        x: -20,
        y: Number.NaN,
        width: Number.POSITIVE_INFINITY,
        height: -1,
      })
    ).toEqual({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
  });
});

describe('resolveWebViewUrl', () => {
  it('accepts valid http and https URLs and normalizes whitespace', () => {
    expect(resolveWebViewUrl('  https://example.com/docs?q=1  ')).toBe(
      'https://example.com/docs?q=1'
    );
    expect(resolveWebViewUrl('http://127.0.0.1:4200')).toBe(
      'http://127.0.0.1:4200/'
    );
  });

  it('rejects unsafe or malformed schemes', () => {
    const rejectedUrls = [
      '',
      '   ',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,<h1>x</h1>',
      'blob:https://example.com/123',
      'chrome://settings',
      'not-a-url',
    ];
    for (const badUrl of rejectedUrls) {
      expect(() => resolveWebViewUrl(badUrl)).toThrow();
    }
  });
});

describe('WebViewController', () => {
  function createFakeController() {
    type Listener = (...args: unknown[]) => void;
    const listeners = new Map<string, Listener[]>();
    let windowOpenHandler:
      | ((details: { readonly url: string }) => { readonly action: string })
      | null = null;
    let destroyed = false;
    let currentUrl = '';
    let currentTitle = 'Preview';
    let canGoBack = false;
    let canGoForward = false;

    const loadURL = vi.fn(async (nextUrl: string) => {
      currentUrl = nextUrl;
    });
    const setBounds = vi.fn();
    const setVisible = vi.fn();
    const addChildView = vi.fn();
    const removeChildView = vi.fn();
    const openExternal = vi.fn(async () => undefined);
    const states: DesktopWebViewState[] = [];

    const fakeView = {
      setBounds,
      setVisible,
      webContents: {
        isDestroyed: () => destroyed,
        loadURL,
        getURL: () => currentUrl,
        getTitle: () => currentTitle,
        reload: vi.fn(),
        close: vi.fn(() => {
          destroyed = true;
        }),
        navigationHistory: {
          canGoBack: () => canGoBack,
          canGoForward: () => canGoForward,
          goBack: vi.fn(),
          goForward: vi.fn(),
        },
        setWindowOpenHandler: (
          handler: (details: { readonly url: string }) => {
            readonly action: string;
          }
        ) => {
          windowOpenHandler = handler;
        },
        on: (event: string, listener: Listener) => {
          const list = listeners.get(event) ?? [];
          list.push(listener);
          listeners.set(event, list);
        },
      },
    };

    const fakeWindow = {
      isDestroyed: () => false,
      contentView: {
        addChildView,
        removeChildView,
      },
    };

    const controller = new WebViewController({
      mainWindow: fakeWindow as unknown as BrowserWindow,
      createView: () => fakeView as unknown as WebContentsView,
      openExternal,
      onStateChange: (nextState) => states.push(nextState),
    });

    const emit = (event: string, ...args: unknown[]): void => {
      for (const listener of listeners.get(event) ?? []) {
        listener(...args);
      }
    };

    return {
      controller,
      states,
      loadURL,
      setBounds,
      setVisible,
      addChildView,
      removeChildView,
      openExternal,
      emit,
      getWindowOpenHandler: () => windowOpenHandler,
      setNavHistory: (back: boolean, forward: boolean, title: string) => {
        canGoBack = back;
        canGoForward = forward;
        currentTitle = title;
      },
    };
  }

  it('attaches view, sanitizes bounds, broadcasts navigation events, and denies popups', async () => {
    const harness = createFakeController();

    const state = await harness.controller.show({
      url: 'https://example.com/a',
      bounds: { x: -5, y: 12.6, width: 400.2, height: 300.8 },
    });

    expect(harness.addChildView).toHaveBeenCalledTimes(1);
    expect(harness.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 13,
      width: 400,
      height: 301,
    });
    expect(harness.setVisible).toHaveBeenCalledWith(true);
    expect(state.url).toBe('https://example.com/a');

    harness.setNavHistory(true, false, 'Example Docs');
    harness.emit('did-stop-loading');
    expect(harness.controller.getState()).toMatchObject({
      url: 'https://example.com/a',
      title: 'Example Docs',
      isLoading: false,
      canGoBack: true,
      canGoForward: false,
      error: null,
    });

    // ERR_ABORTED (-3) must not record an error
    harness.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://example.com/a', true);
    expect(harness.controller.getState().error).toBeNull();

    // Real load error is reported
    harness.emit(
      'did-fail-load',
      {},
      -105,
      'ERR_NAME_NOT_RESOLVED',
      'https://bad.invalid',
      true
    );
    expect(harness.controller.getState().error).toBe(
      'ERR_NAME_NOT_RESOLVED (-105)'
    );

    // Window open handler denies popups and navigates safe http(s) URLs in-view
    const openHandler = harness.getWindowOpenHandler();
    expect(openHandler).not.toBeNull();
    expect(openHandler?.({ url: 'https://example.com/popup' })).toEqual({
      action: 'deny',
    });
    expect(harness.loadURL).toHaveBeenLastCalledWith(
      'https://example.com/popup'
    );

    // Unsafe popup URL is denied without loading or opening externally
    harness.loadURL.mockClear();
    expect(openHandler?.({ url: 'javascript:alert(1)' })).toEqual({
      action: 'deny',
    });
    expect(harness.loadURL).not.toHaveBeenCalled();
    expect(harness.openExternal).not.toHaveBeenCalled();

    // Destroy is idempotent
    harness.controller.destroy();
    harness.controller.destroy();
    expect(harness.removeChildView).toHaveBeenCalledTimes(1);
  });
});
