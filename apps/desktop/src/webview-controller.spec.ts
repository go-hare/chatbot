import type {
  DesktopWebViewContextMenuAction,
  DesktopWebViewFindResult,
  DesktopWebViewShortcutAction,
  DesktopWebViewState,
} from '@chatbot/shared-util-desktop';
import type {
  BaseWindow,
  BrowserWindow,
  MenuItemConstructorOptions,
  View,
  WebContentsView,
} from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { WcvZOrderController } from './wcv-zorder-controller';
import {
  DEFAULT_AGENT_TAB_BOUNDS,
  MAX_ACTIVE_VIEWS,
  WebViewRegistry,
  buildWebViewContextMenuTemplate,
  resolveWebViewUrl,
  sanitizeTabKey,
  sanitizeWebViewBounds,
} from './webview-controller';

describe('sanitizeTabKey', () => {
  it('trims valid keys and rejects empty strings', () => {
    expect(sanitizeTabKey('  grp-1:tab-a  ')).toBe('grp-1:tab-a');
    expect(() => sanitizeTabKey('')).toThrow();
    expect(() => sanitizeTabKey('   ')).toThrow();
  });
});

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

describe('buildWebViewContextMenuTemplate', () => {
  it('builds link, selection, editable, and page sections and fires callbacks', () => {
    const onContextMenuAction = vi.fn();
    const openExternal = vi.fn();
    const copyText = vi.fn();
    const goBack = vi.fn();
    const goForward = vi.fn();
    const reload = vi.fn();

    const template = buildWebViewContextMenuTemplate({
      tabKey: 'grp-1:tab-1',
      pageUrl: 'https://example.com/article',
      canGoBack: true,
      canGoForward: false,
      params: {
        linkURL: 'https://example.com/next',
        selectionText: '  important quote  ',
        isEditable: true,
      },
      onContextMenuAction,
      openExternal,
      copyText,
      goBack,
      goForward,
      reload,
    });

    const byLabel = (label: string): MenuItemConstructorOptions => {
      const found = template.find((item) => item.label === label);
      expect(found).toBeDefined();
      return found as MenuItemConstructorOptions;
    };

    const invokeClick = (item: MenuItemConstructorOptions): void => {
      const click = item.click as (() => void) | undefined;
      expect(click).toBeTypeOf('function');
      click?.();
    };

    invokeClick(byLabel('在新标签打开链接'));
    expect(onContextMenuAction).toHaveBeenCalledWith({
      type: 'open-in-new-tab',
      tabKey: 'grp-1:tab-1',
      url: 'https://example.com/next',
    });

    invokeClick(byLabel('在外部浏览器打开'));
    expect(openExternal).toHaveBeenCalledWith('https://example.com/next');

    invokeClick(byLabel('复制链接地址'));
    expect(copyText).toHaveBeenCalledWith('https://example.com/next');

    invokeClick(byLabel('引用到对话'));
    expect(onContextMenuAction).toHaveBeenCalledWith({
      type: 'quote-selection',
      tabKey: 'grp-1:tab-1',
      text: 'important quote',
      url: 'https://example.com/article',
    });

    expect(byLabel('剪切').role).toBe('cut');
    expect(byLabel('粘贴').role).toBe('paste');
    expect(byLabel('全选').role).toBe('selectAll');

    invokeClick(byLabel('截图发送到对话'));
    expect(onContextMenuAction).toHaveBeenCalledWith({
      type: 'capture-to-chat',
      tabKey: 'grp-1:tab-1',
    });

    const backItem = byLabel('后退');
    const forwardItem = byLabel('前进');
    expect(backItem.enabled).toBe(true);
    expect(forwardItem.enabled).toBe(false);

    invokeClick(backItem);
    invokeClick(forwardItem);
    invokeClick(byLabel('刷新'));
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(goForward).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('omits link, selection, and editable items when absent or unsafe', () => {
    const template = buildWebViewContextMenuTemplate({
      tabKey: 'grp-1:tab-1',
      pageUrl: 'https://example.com',
      canGoBack: false,
      canGoForward: false,
      params: {
        linkURL: 'javascript:alert(1)',
        selectionText: '   ',
        isEditable: false,
      },
      onContextMenuAction: vi.fn(),
      openExternal: vi.fn(),
      copyText: vi.fn(),
      goBack: vi.fn(),
      goForward: vi.fn(),
      reload: vi.fn(),
    });

    const labels = template
      .map((item) => item.label)
      .filter((label): label is string => Boolean(label));
    expect(labels).toEqual(['截图发送到对话', '后退', '前进', '刷新']);
  });
});

interface FakeViewHandle {
  readonly view: WebContentsView;
  readonly setBounds: ReturnType<typeof vi.fn>;
  readonly setVisible: ReturnType<typeof vi.fn>;
  readonly loadURL: ReturnType<typeof vi.fn>;
  readonly reload: ReturnType<typeof vi.fn>;
  readonly close: ReturnType<typeof vi.fn>;
  readonly goBack: ReturnType<typeof vi.fn>;
  readonly goForward: ReturnType<typeof vi.fn>;
  readonly findInPage: ReturnType<typeof vi.fn>;
  readonly stopFindInPage: ReturnType<typeof vi.fn>;
  readonly capturePage: ReturnType<typeof vi.fn>;
  readonly emit: (event: string, ...args: unknown[]) => void;
  readonly getWindowOpenHandler: () =>
    | ((details: { readonly url: string }) => { readonly action: string })
    | null;
  readonly isDestroyed: () => boolean;
  readonly setCurrentUrl: (nextUrl: string) => void;
  readonly setNavHistory: (
    back: boolean,
    forward: boolean,
    title: string
  ) => void;
  readonly setCaptureImage: (
    width: number,
    height: number,
    pngBytes: Uint8Array
  ) => void;
}

function createFakeViewHandle(): FakeViewHandle {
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
  let captureWidth = 640;
  let captureHeight = 480;
  let captureBytes: Uint8Array = new Uint8Array([137, 80, 78, 71]);
  let nextFindRequestId = 1;

  const setBounds = vi.fn();
  const setVisible = vi.fn();
  const loadURL = vi.fn(async (nextUrl: string) => {
    currentUrl = nextUrl;
  });
  const reload = vi.fn();
  const close = vi.fn(() => {
    destroyed = true;
  });
  const goBack = vi.fn();
  const goForward = vi.fn();
  const findInPage = vi.fn(() => {
    const id = nextFindRequestId;
    nextFindRequestId += 1;
    return id;
  });
  const stopFindInPage = vi.fn();
  const capturePage = vi.fn(async () => ({
    getSize: () => ({ width: captureWidth, height: captureHeight }),
    toPNG: () => Buffer.from(captureBytes),
  }));

  const fakeView = {
    setBounds,
    setVisible,
    webContents: {
      isDestroyed: () => destroyed,
      loadURL,
      getURL: () => currentUrl,
      getTitle: () => currentTitle,
      reload,
      close,
      findInPage,
      stopFindInPage,
      capturePage,
      navigationHistory: {
        canGoBack: () => canGoBack,
        canGoForward: () => canGoForward,
        goBack,
        goForward,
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
      removeListener: (event: string, listener: Listener) => {
        const list = listeners.get(event);
        if (!list) {
          return;
        }
        listeners.set(
          event,
          list.filter((item) => item !== listener)
        );
      },
    },
  };

  return {
    view: fakeView as unknown as WebContentsView,
    setBounds,
    setVisible,
    loadURL,
    reload,
    close,
    goBack,
    goForward,
    findInPage,
    stopFindInPage,
    capturePage,
    emit: (event: string, ...args: unknown[]) => {
      for (const listener of [...(listeners.get(event) ?? [])]) {
        listener(...args);
      }
    },
    getWindowOpenHandler: () => windowOpenHandler,
    isDestroyed: () => destroyed,
    setCurrentUrl: (nextUrl: string) => {
      currentUrl = nextUrl;
    },
    setNavHistory: (back: boolean, forward: boolean, title: string) => {
      canGoBack = back;
      canGoForward = forward;
      currentTitle = title;
    },
    setCaptureImage: (
      width: number,
      height: number,
      pngBytes: Uint8Array
    ) => {
      captureWidth = width;
      captureHeight = height;
      captureBytes = pngBytes;
    },
  };
}

function createHarness(options?: { readonly maxActiveViews?: number }) {
  const createdViews: FakeViewHandle[] = [];
  const addChildView = vi.fn();
  const removeChildView = vi.fn();
  const openExternal = vi.fn(async () => undefined);
  const copyText = vi.fn();
  const showContextMenu = vi.fn();
  const states: DesktopWebViewState[] = [];
  const findResults: DesktopWebViewFindResult[] = [];
  const contextMenuActions: DesktopWebViewContextMenuAction[] = [];
  const shortcutActions: DesktopWebViewShortcutAction[] = [];
  const destroyedTabs: string[] = [];
  let clock = 1000;

  const fakeWindow = {
    isDestroyed: () => false,
    contentView: {
      addChildView,
      removeChildView,
    },
  } as unknown as BrowserWindow;

  const registry = new WebViewRegistry({
    mainWindow: fakeWindow,
    createView: () => {
      const handle = createFakeViewHandle();
      createdViews.push(handle);
      return handle.view;
    },
    openExternal,
    copyText,
    showContextMenu,
    onStateChange: (state) => states.push(state),
    onFoundInPage: (result) => findResults.push(result),
    onContextMenuAction: (action) => contextMenuActions.push(action),
    onShortcutAction: (action) => shortcutActions.push(action),
    onTabDestroyed: (tabKey) => destroyedTabs.push(tabKey),
    maxActiveViews: options?.maxActiveViews,
    now: () => {
      clock += 10;
      return clock;
    },
  });

  return {
    registry,
    fakeWindow,
    createdViews,
    addChildView,
    removeChildView,
    openExternal,
    copyText,
    showContextMenu,
    states,
    findResults,
    contextMenuActions,
    shortcutActions,
    destroyedTabs,
  };
}

describe('WebViewRegistry', () => {
  it('defaults MAX_ACTIVE_VIEWS to 8', () => {
    expect(MAX_ACTIVE_VIEWS).toBe(8);
  });

  it('keeps tabs alive across switches without reloading and enforces single visibility', async () => {
    const harness = createHarness();
    const boundsA = { x: -5, y: 12.6, width: 400.2, height: 300.8 };
    const boundsB = { x: 10, y: 20, width: 500, height: 400 };

    const stateA = await harness.registry.show({
      tabKey: 'grp-1:tab-a',
      url: 'https://example.com/a',
      bounds: boundsA,
    });
    expect(harness.createdViews).toHaveLength(1);
    const viewA = harness.createdViews[0];
    expect(harness.addChildView).toHaveBeenCalledTimes(1);
    expect(viewA.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 13,
      width: 400,
      height: 301,
    });
    expect(viewA.setVisible).toHaveBeenLastCalledWith(true);
    expect(viewA.loadURL).toHaveBeenCalledTimes(1);
    expect(stateA.tabKey).toBe('grp-1:tab-a');
    expect(stateA.url).toBe('https://example.com/a');

    // Update navigation state and favicon on tab A
    viewA.setNavHistory(true, false, 'Docs A');
    viewA.emit('did-stop-loading');
    viewA.emit('page-favicon-updated', {}, [
      'javascript:evil()',
      'https://example.com/favicon.ico',
    ]);
    expect(harness.registry.getState('grp-1:tab-a')).toMatchObject({
      tabKey: 'grp-1:tab-a',
      url: 'https://example.com/a',
      title: 'Docs A',
      faviconUrl: 'https://example.com/favicon.ico',
      isLoading: false,
      canGoBack: true,
      canGoForward: false,
      error: null,
    });

    // Switch to tab B -> hides tab A without destroying it
    await harness.registry.show({
      tabKey: 'grp-1:tab-b',
      url: 'https://example.com/b',
      bounds: boundsB,
    });
    expect(harness.createdViews).toHaveLength(2);
    const viewB = harness.createdViews[1];
    expect(viewA.setVisible).toHaveBeenLastCalledWith(false);
    expect(viewA.isDestroyed()).toBe(false);
    expect(viewB.setVisible).toHaveBeenLastCalledWith(true);
    expect(viewB.loadURL).toHaveBeenCalledWith('https://example.com/b');

    // Switch back to tab A -> re-shows WITHOUT reloading URL!
    await harness.registry.show({
      tabKey: 'grp-1:tab-a',
      url: 'https://example.com/should-not-reload',
      bounds: boundsB,
    });
    expect(harness.createdViews).toHaveLength(2);
    expect(viewB.setVisible).toHaveBeenLastCalledWith(false);
    expect(viewA.setVisible).toHaveBeenLastCalledWith(true);
    expect(viewA.setBounds).toHaveBeenLastCalledWith(boundsB);
    expect(viewA.loadURL).toHaveBeenCalledTimes(1);

    // ERR_ABORTED (-3) must not record an error, real load error is recorded
    viewA.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://example.com/a', true);
    expect(harness.registry.getState('grp-1:tab-a')?.error).toBeNull();
    viewA.emit(
      'did-fail-load',
      {},
      -105,
      'ERR_NAME_NOT_RESOLVED',
      'https://bad.invalid',
      true
    );
    expect(harness.registry.getState('grp-1:tab-a')?.error).toBe(
      'ERR_NAME_NOT_RESOLVED (-105)'
    );
  });

  it('evicts the least-recently-used hidden view and rehydrates it at its last visited URL', async () => {
    const harness = createHarness({ maxActiveViews: 2 });
    const bounds = { x: 0, y: 0, width: 600, height: 500 };

    await harness.registry.show({
      tabKey: 'grp-1:tab-1',
      url: 'https://example.com/start-1',
      bounds,
    });
    const view1 = harness.createdViews[0];
    // Simulate user navigating within tab-1 before switching away
    view1.setCurrentUrl('https://example.com/deep-page-1');
    view1.emit('did-navigate', {}, 'https://example.com/deep-page-1');

    await harness.registry.show({
      tabKey: 'grp-1:tab-2',
      url: 'https://example.com/start-2',
      bounds,
    });
    const view2 = harness.createdViews[1];

    // Opening tab-3 exceeds maxActiveViews (2) -> evicts oldest hidden tab (tab-1)
    await harness.registry.show({
      tabKey: 'grp-1:tab-3',
      url: 'https://example.com/start-3',
      bounds,
    });
    expect(view1.isDestroyed()).toBe(true);
    expect(harness.removeChildView).toHaveBeenCalledWith(view1.view);
    expect(view2.isDestroyed()).toBe(false);
    expect(harness.registry.getState('grp-1:tab-1')).toBeNull();

    // Re-opening evicted tab-1 rehydrates at its last visited URL instead of initial URL
    await harness.registry.show({
      tabKey: 'grp-1:tab-1',
      url: 'https://example.com/start-1',
      bounds,
    });
    const rehydratedView1 = harness.createdViews[3];
    expect(rehydratedView1.loadURL).toHaveBeenCalledWith(
      'https://example.com/deep-page-1'
    );
    expect(view2.isDestroyed()).toBe(true);
  });

  it('supports hideAll without destroying and destroyScope without affecting other scopes', async () => {
    const harness = createHarness();
    const bounds = { x: 0, y: 0, width: 400, height: 300 };

    await harness.registry.show({
      tabKey: 'grp-1:a',
      url: 'https://example.com/1a',
      bounds,
    });
    await harness.registry.show({
      tabKey: 'grp-1:b',
      url: 'https://example.com/1b',
      bounds,
    });
    await harness.registry.show({
      tabKey: 'grp-2:a',
      url: 'https://example.com/2a',
      bounds,
    });

    const [view1a, view1b, view2a] = harness.createdViews;

    harness.registry.hideAll();
    expect(view2a.setVisible).toHaveBeenLastCalledWith(false);
    expect(view2a.isDestroyed()).toBe(false);
    expect(view1a.isDestroyed()).toBe(false);

    harness.registry.destroyScope('grp-1');
    expect(view1a.isDestroyed()).toBe(true);
    expect(view1b.isDestroyed()).toBe(true);
    expect(view2a.isDestroyed()).toBe(false);
    expect(harness.registry.getState('grp-1:a')).toBeNull();
    expect(harness.registry.getState('grp-1:b')).toBeNull();
    expect(harness.registry.getState('grp-2:a')?.url).toBe(
      'https://example.com/2a'
    );

    // destroy is idempotent
    harness.registry.destroy('grp-2:a');
    harness.registry.destroy('grp-2:a');
    expect(view2a.close).toHaveBeenCalledTimes(1);
  });

  it('forwards findInPage requests, found-in-page events, and stopFindInPage', async () => {
    const harness = createHarness();
    await harness.registry.show({
      tabKey: 'grp-1:find',
      url: 'https://example.com/search',
      bounds: { x: 0, y: 0, width: 500, height: 400 },
    });
    const view = harness.createdViews[0];

    const requestId = harness.registry.findInPage({
      tabKey: 'grp-1:find',
      text: 'electron',
      forward: false,
      findNext: true,
    });
    expect(requestId).toBe(1);
    expect(view.findInPage).toHaveBeenCalledWith('electron', {
      forward: false,
      findNext: true,
    });

    view.emit('found-in-page', {}, {
      requestId: 1,
      activeMatchOrdinal: 2,
      matches: 5,
      finalUpdate: true,
    });
    expect(harness.findResults).toEqual([
      {
        tabKey: 'grp-1:find',
        requestId: 1,
        activeMatchOrdinal: 2,
        matches: 5,
        finalUpdate: true,
      },
    ]);

    // Empty text clears selection and returns 0
    expect(
      harness.registry.findInPage({ tabKey: 'grp-1:find', text: '   ' })
    ).toBe(0);
    expect(view.stopFindInPage).toHaveBeenCalledWith('clearSelection');

    harness.registry.stopFindInPage('grp-1:find');
    expect(view.stopFindInPage).toHaveBeenCalledTimes(2);
  });

  it('captures page PNG bytes and throws cleanly when image is 0x0', async () => {
    const harness = createHarness();
    await harness.registry.show({
      tabKey: 'grp-1:cap',
      url: 'https://example.com/shot',
      bounds: { x: 0, y: 0, width: 800, height: 600 },
    });
    const view = harness.createdViews[0];
    view.setCaptureImage(800, 600, new Uint8Array([1, 2, 3, 4]));

    const captured = await harness.registry.capturePage('grp-1:cap');
    expect(captured.pngBytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(captured.pngBytes)).toEqual([1, 2, 3, 4]);
    expect(captured.width).toBe(800);
    expect(captured.height).toBe(600);

    view.setCaptureImage(0, 0, new Uint8Array());
    await expect(harness.registry.capturePage('grp-1:cap')).rejects.toThrow(
      '当前网页尚未渲染完成，无法截图'
    );
  });

  it('denies popups and emits open-in-new-tab only for safe http(s) URLs', async () => {
    const harness = createHarness();
    await harness.registry.show({
      tabKey: 'grp-1:popup',
      url: 'https://example.com/main',
      bounds: { x: 0, y: 0, width: 500, height: 400 },
    });
    const view = harness.createdViews[0];
    const openHandler = view.getWindowOpenHandler();
    expect(openHandler).not.toBeNull();

    expect(openHandler?.({ url: 'https://example.com/new-tab' })).toEqual({
      action: 'deny',
    });
    expect(harness.contextMenuActions).toEqual([
      {
        type: 'open-in-new-tab',
        tabKey: 'grp-1:popup',
        url: 'https://example.com/new-tab',
      },
    ]);

    expect(openHandler?.({ url: 'javascript:alert(1)' })).toEqual({
      action: 'deny',
    });
    expect(harness.contextMenuActions).toHaveLength(1);
    expect(harness.openExternal).not.toHaveBeenCalled();
  });

  it('shows native context menu on context-menu event and relays Cmd/Ctrl+F shortcut', async () => {
    const harness = createHarness();
    await harness.registry.show({
      tabKey: 'grp-1:interact',
      url: 'https://example.com/page',
      bounds: { x: 0, y: 0, width: 500, height: 400 },
    });
    const view = harness.createdViews[0];

    view.emit('context-menu', {}, {
      linkURL: 'https://example.com/ref',
      selectionText: 'selected snippet',
      isEditable: false,
    });
    expect(harness.showContextMenu).toHaveBeenCalledTimes(1);
    const [template, targetWin] = harness.showContextMenu.mock.calls[0] as [
      MenuItemConstructorOptions[],
      BrowserWindow,
    ];
    expect(targetWin).toBe(harness.fakeWindow);
    expect(template.some((item) => item.label === '引用到对话')).toBe(true);
    expect(template.some((item) => item.label === '截图发送到对话')).toBe(true);

    // Cmd+F on macOS
    const preventMac = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventMac },
      {
        type: 'keyDown',
        key: 'f',
        meta: true,
        control: false,
        alt: false,
        shift: false,
      }
    );
    expect(preventMac).toHaveBeenCalledTimes(1);

    // Ctrl+F on Windows/Linux
    const preventCtrl = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventCtrl },
      {
        type: 'keyDown',
        key: 'F',
        meta: false,
        control: true,
        alt: false,
        shift: false,
      }
    );
    expect(preventCtrl).toHaveBeenCalledTimes(1);

    // Non-matching inputs are ignored
    const preventIgnored = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventIgnored },
      {
        type: 'keyDown',
        key: 'f',
        meta: true,
        control: false,
        alt: false,
        shift: true,
      }
    );
    expect(preventIgnored).not.toHaveBeenCalled();

    expect(harness.shortcutActions).toEqual([
      { type: 'find', tabKey: 'grp-1:interact' },
      { type: 'find', tabKey: 'grp-1:interact' },
    ]);
  });

  it('relays unmodified Escape from before-input-event without preventing default and ignores modified Escape', async () => {
    const harness = createHarness();
    await harness.registry.show({
      tabKey: 'grp-1:esc',
      url: 'https://example.com/modal',
      bounds: { x: 0, y: 0, width: 500, height: 400 },
    });
    const view = harness.createdViews[0];

    const preventPlainEscape = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventPlainEscape },
      {
        type: 'keyDown',
        key: 'Escape',
        meta: false,
        control: false,
        alt: false,
        shift: false,
      }
    );
    expect(preventPlainEscape).not.toHaveBeenCalled();

    // Modified Escape combos and keyUp events are ignored
    const preventShiftEscape = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventShiftEscape },
      {
        type: 'keyDown',
        key: 'Escape',
        meta: false,
        control: false,
        alt: false,
        shift: true,
      }
    );
    const preventCmdEscape = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventCmdEscape },
      {
        type: 'keyDown',
        key: 'Escape',
        meta: true,
        control: false,
        alt: false,
        shift: false,
      }
    );
    const preventKeyUpEscape = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventKeyUpEscape },
      {
        type: 'keyUp',
        key: 'Escape',
        meta: false,
        control: false,
        alt: false,
        shift: false,
      }
    );
    expect(preventShiftEscape).not.toHaveBeenCalled();
    expect(preventCmdEscape).not.toHaveBeenCalled();
    expect(preventKeyUpEscape).not.toHaveBeenCalled();

    expect(harness.shortcutActions).toEqual([
      { type: 'escape', tabKey: 'grp-1:esc' },
    ]);
  });

  it('forwards Ctrl+Tab / Ctrl+Shift+Tab and Cmd/Ctrl+Alt+Arrow tab-cycling shortcuts from guest WebContentsView', async () => {
    const harness = createHarness();
    await harness.registry.show({
      tabKey: 'grp-1:cycle',
      url: 'https://example.com/tabs',
      bounds: { x: 0, y: 0, width: 500, height: 400 },
    });
    const view = harness.createdViews[0];

    const preventNextTab = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventNextTab },
      {
        type: 'keyDown',
        key: 'Tab',
        meta: false,
        control: true,
        alt: false,
        shift: false,
      }
    );
    const preventPrevTab = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventPrevTab },
      {
        type: 'keyDown',
        key: 'Tab',
        meta: false,
        control: true,
        alt: false,
        shift: true,
      }
    );
    const preventAltRight = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventAltRight },
      {
        type: 'keyDown',
        key: 'ArrowRight',
        meta: true,
        control: false,
        alt: true,
        shift: false,
      }
    );
    const preventAltLeft = vi.fn();
    view.emit(
      'before-input-event',
      { preventDefault: preventAltLeft },
      {
        type: 'keyDown',
        key: 'ArrowLeft',
        meta: false,
        control: true,
        alt: true,
        shift: false,
      }
    );

    expect(preventNextTab).toHaveBeenCalledTimes(1);
    expect(preventPrevTab).toHaveBeenCalledTimes(1);
    expect(preventAltRight).toHaveBeenCalledTimes(1);
    expect(preventAltLeft).toHaveBeenCalledTimes(1);
    expect(harness.shortcutActions).toEqual([
      { type: 'next-tab', tabKey: 'grp-1:cycle' },
      { type: 'prev-tab', tabKey: 'grp-1:cycle' },
      { type: 'next-tab', tabKey: 'grp-1:cycle' },
      { type: 'prev-tab', tabKey: 'grp-1:cycle' },
    ]);
  });

  it('updates and broadcasts DesktopWebViewState.zOrder via handleZOrderChange', async () => {
    const harness = createHarness();
    await harness.registry.show({
      tabKey: 'grp-1:z',
      url: 'https://example.com/z',
      bounds: { x: 0, y: 0, width: 500, height: 400 },
    });

    const initialCount = harness.states.length;
    harness.registry.handleZOrderChange('grp-1:z', 0);
    expect(harness.registry.getState('grp-1:z')?.zOrder).toBe(0);
    expect(harness.states).toHaveLength(initialCount + 1);
    expect(harness.states.at(-1)?.zOrder).toBe(0);

    // No-op when zOrder has not changed
    harness.registry.handleZOrderChange('grp-1:z', 0);
    expect(harness.states).toHaveLength(initialCount + 1);

    harness.registry.handleZOrderChange('grp-1:z', 1);
    expect(harness.registry.getState('grp-1:z')?.zOrder).toBe(1);
    expect(harness.states.at(-1)?.zOrder).toBe(1);
  });

  it('opens background agent tabs without hijacking the active visible tab and notifies onTabDestroyed on teardown', async () => {
    const harness = createHarness({ maxActiveViews: 3 });

    // User has a visible tab active
    await harness.registry.show({
      tabKey: 'grp-1:user-tab',
      url: 'https://user.example.com',
      bounds: { x: 10, y: 20, width: 700, height: 500 },
    });
    const userView = harness.createdViews[0];

    // Agent opens a background tab -> user tab remains visible
    const bgOpened = await harness.registry.openAgentTab({
      scopeId: 'grp-1',
      url: 'https://agent.example.com/docs',
    });
    expect(bgOpened.scopeId).toBe('grp-1');
    expect(bgOpened.tabId).toMatch(/^tab-web-agent-[0-9a-f]{8}$/);
    expect(bgOpened.tabKey).toBe(`grp-1:${bgOpened.tabId}`);
    expect(bgOpened.url).toBe('https://agent.example.com/docs');
    expect(bgOpened.background).toBe(true);

    const bgView = harness.createdViews[1];
    expect(bgView.setVisible).toHaveBeenLastCalledWith(false);
    expect(userView.setVisible).toHaveBeenLastCalledWith(true);
    expect(
      harness.registry.listTabSummaries().find((t) => t.tabKey === 'grp-1:user-tab')
        ?.visible
    ).toBe(true);
    expect(
      harness.registry.listTabSummaries().find((t) => t.tabKey === bgOpened.tabKey)
        ?.visible
    ).toBe(false);

    // Rejects unsafe URLs
    await expect(
      harness.registry.openAgentTab({
        scopeId: 'grp-1',
        url: 'javascript:alert(1)',
      })
    ).rejects.toThrow();

    // Foreground open hides previous visible tab
    const fgOpened = await harness.registry.openAgentTab({
      scopeId: 'grp-1',
      background: false,
    });
    expect(fgOpened.background).toBe(false);
    expect(userView.setVisible).toHaveBeenLastCalledWith(false);
    expect(harness.createdViews[2].setVisible).toHaveBeenLastCalledWith(true);

    // Destroy & destroyScope notify onTabDestroyed
    harness.registry.destroy(bgOpened.tabKey);
    expect(harness.destroyedTabs).toContain(bgOpened.tabKey);

    harness.registry.destroyScope('grp-1');
    expect(harness.destroyedTabs).toContain('grp-1:user-tab');
    expect(harness.destroyedTabs).toContain(fgOpened.tabKey);
  });

  it('keeps openAgentTab(background: false) hidden when no visible same-scope sidebar bounds exist and reveals on renderer show()', async () => {
    const harness = createHarness();

    // Case 1: Cold start (no views open) -> must NOT paint 960x720 view at (0,0)
    const coldOpened = await harness.registry.openAgentTab({
      scopeId: 'grp-cold',
      url: 'https://cold.example.com',
      background: false,
    });
    expect(coldOpened.background).toBe(false);
    const coldView = harness.createdViews[0];
    expect(coldView.setBounds).toHaveBeenCalledWith(DEFAULT_AGENT_TAB_BOUNDS);
    expect(coldView.setVisible).not.toHaveBeenCalledWith(true);
    expect(coldView.setVisible).toHaveBeenLastCalledWith(false);
    expect(
      harness.registry
        .listTabSummaries()
        .find((t) => t.tabKey === coldOpened.tabKey)?.visible
    ).toBe(false);

    // Once renderer mounts BrowserWebView for grp-cold and calls show() with real sidebar bounds, it reveals without reloading
    const sidebarBounds = { x: 640, y: 48, width: 780, height: 820 };
    await harness.registry.show({
      tabKey: coldOpened.tabKey,
      url: 'https://cold.example.com',
      bounds: sidebarBounds,
    });
    expect(coldView.setBounds).toHaveBeenLastCalledWith(sidebarBounds);
    expect(coldView.setVisible).toHaveBeenLastCalledWith(true);
    expect(coldView.loadURL).toHaveBeenCalledTimes(1);

    // Case 2: Active visible view is in grp-cold, agent opens foreground tab in INACTIVE scope grp-other
    const otherOpened = await harness.registry.openAgentTab({
      scopeId: 'grp-other',
      url: 'https://other.example.com',
      background: false,
    });
    const otherView = harness.createdViews[1];
    // Inactive scope must stay hidden and MUST NOT hide active scope grp-cold
    expect(otherView.setVisible).not.toHaveBeenCalledWith(true);
    expect(otherView.setVisible).toHaveBeenLastCalledWith(false);
    expect(coldView.setVisible).toHaveBeenLastCalledWith(true);
    expect(
      harness.registry
        .listTabSummaries()
        .find((t) => t.tabKey === coldOpened.tabKey)?.visible
    ).toBe(true);
    expect(
      harness.registry
        .listTabSummaries()
        .find((t) => t.tabKey === otherOpened.tabKey)?.visible
    ).toBe(false);
  });

  it('registers tab in WcvZOrderController before loadURL and preserves setOverlayActive(true) before or during show()', async () => {
    const children: View[] = [];
    const clipView = {} as unknown as View;
    const hubView = {
      setBackgroundColor: vi.fn(),
      webContents: { isDestroyed: () => false },
    } as unknown as WebContentsView;
    children.push(clipView, hubView);

    const fakeWindow = {
      isDestroyed: () => false,
      contentView: {
        children,
        addChildView: vi.fn((view: View, index?: number) => {
          if (typeof index === 'number') {
            children.splice(
              Math.max(0, Math.min(index, children.length)),
              0,
              view
            );
          } else {
            children.push(view);
          }
        }),
        removeChildView: vi.fn((view: View) => {
          const idx = children.indexOf(view);
          if (idx >= 0) {
            children.splice(idx, 1);
          }
        }),
      },
    } as unknown as BaseWindow;

    const createdViews: FakeViewHandle[] = [];
    const states: DesktopWebViewState[] = [];
    const registryRef: { current: WebViewRegistry | null } = { current: null };
    const zOrderController = new WcvZOrderController({
      parentWindow: fakeWindow,
      hubView,
      clipView,
      onZOrderChange: (tabKey, zOrder) => {
        registryRef.current?.handleZOrderChange(tabKey, zOrder);
      },
    });

    const registry = new WebViewRegistry({
      mainWindow: fakeWindow,
      createView: () => {
        const handle = createFakeViewHandle();
        createdViews.push(handle);
        return handle.view;
      },
      openExternal: vi.fn(async () => undefined),
      copyText: vi.fn(),
      showContextMenu: vi.fn(),
      onStateChange: (state) => states.push(state),
      onFoundInPage: vi.fn(),
      onContextMenuAction: vi.fn(),
      onShortcutAction: vi.fn(),
      zOrderController,
    });
    registryRef.current = registry;

    // Scenario A: setOverlayActive(true) arrives BEFORE show()
    registry.setOverlayActive({ tabKey: 'grp-1:pre', overlayActive: true });
    const preState = await registry.show({
      tabKey: 'grp-1:pre',
      url: 'https://pre.example.com',
      bounds: { x: 400, y: 40, width: 600, height: 500 },
    });
    const preView = createdViews[0];
    expect(preState.zOrder).toBe(0);
    expect(zOrderController.getZOrder('grp-1:pre')).toBe(0);
    expect(children).toEqual([clipView, preView.view, hubView]);

    // Scenario B: setOverlayActive(true) arrives WHILE loadURL is still pending inside show()
    let releaseSlowLoad!: () => void;
    const slowRegistry = new WebViewRegistry({
      mainWindow: fakeWindow,
      createView: () => {
        const handle = createFakeViewHandle();
        handle.loadURL.mockImplementation(async (nextUrl: string) => {
          handle.setCurrentUrl(nextUrl);
          await new Promise<void>((resolve) => {
            releaseSlowLoad = resolve;
          });
        });
        createdViews.push(handle);
        return handle.view;
      },
      openExternal: vi.fn(async () => undefined),
      copyText: vi.fn(),
      showContextMenu: vi.fn(),
      onStateChange: (state) => states.push(state),
      onFoundInPage: vi.fn(),
      onContextMenuAction: vi.fn(),
      onShortcutAction: vi.fn(),
      zOrderController,
    });
    registryRef.current = slowRegistry;

    const slowShowPromise = slowRegistry.show({
      tabKey: 'grp-1:slow',
      url: 'https://slow.example.com',
      bounds: { x: 400, y: 40, width: 600, height: 500 },
    });
    const slowView = createdViews[createdViews.length - 1];
    // View is already registered in WcvZOrderController BEFORE loadURL settles
    expect(zOrderController.getZOrder('grp-1:slow')).toBe(1);

    slowRegistry.setOverlayActive({ tabKey: 'grp-1:slow', overlayActive: true });
    expect(zOrderController.getZOrder('grp-1:slow')).toBe(0);
    expect(children.indexOf(slowView.view)).toBeLessThan(
      children.indexOf(hubView)
    );

    releaseSlowLoad();
    const slowState = await slowShowPromise;
    expect(slowState.zOrder).toBe(0);
    expect(zOrderController.getZOrder('grp-1:slow')).toBe(0);
  });
});
