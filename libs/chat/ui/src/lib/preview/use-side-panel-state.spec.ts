// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type {
  DesktopBridge,
  DesktopWebViewBridge,
} from '@chatbot/shared-util-desktop';
import type { PreviewItem } from '@chatbot/shared-util-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SIDE_PANEL_WIDTH } from './preview-context';
import {
  GLOBAL_SIDE_PANEL_SCOPE,
  resolveSidePanelScopeId,
  useSidePanelState,
} from './use-side-panel-state';

function createMockWebViewBridge() {
  const hideAll = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const destroy = vi
    .fn<(tabKey: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  const destroyScope = vi
    .fn<(scopeId: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  let shortcutListener:
    | ((action: {
        readonly type: 'next-tab' | 'prev-tab';
        readonly tabKey: string;
      }) => void)
    | undefined;

  const webView: DesktopWebViewBridge = {
    show: vi.fn(),
    setBounds: vi.fn(),
    setVisible: vi.fn(),
    hideAll,
    navigate: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    destroy,
    destroyScope,
    findInPage: vi.fn(),
    stopFindInPage: vi.fn(),
    capturePage: vi.fn(),
    onStateChange: vi.fn(() => () => undefined),
    onFoundInPage: vi.fn(() => () => undefined),
    onContextMenuAction: vi.fn(() => () => undefined),
    onShortcutAction: vi.fn((fn) => {
      shortcutListener = fn;
      return () => {
        shortcutListener = undefined;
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
    webView,
  };

  return {
    bridge,
    hideAll,
    destroy,
    destroyScope,
    emitShortcut: (type: 'next-tab' | 'prev-tab', tabKey: string) =>
      shortcutListener?.({ type, tabKey }),
  };
}

describe('useSidePanelState', () => {
  let mockBridge: ReturnType<typeof createMockWebViewBridge>;

  beforeEach(() => {
    mockBridge = createMockWebViewBridge();
    window.chatbotDesktop = mockBridge.bridge;
  });

  afterEach(() => {
    cleanup();
    delete window.chatbotDesktop;
    vi.restoreAllMocks();
  });

  it('isolates tabs, active tab, width, and open state per scope and resolves null to global', () => {
    expect(resolveSidePanelScopeId(null)).toBe(GLOBAL_SIDE_PANEL_SCOPE);
    expect(resolveSidePanelScopeId('grp-1')).toBe('grp-1');

    const { result, rerender } = renderHook(
      ({ activeScopeId }: { readonly activeScopeId: string }) =>
        useSidePanelState({ activeScopeId }),
      { initialProps: { activeScopeId: 'scope-a' } }
    );

    const docA: PreviewItem = {
      kind: 'markdown',
      id: 'doc-a',
      title: 'Spec A',
      markdown: '# Spec A',
    };

    act(() => {
      result.current.openPreview(docA);
      result.current.setSidePanelWidth(610);
    });

    expect(result.current.activeSidePanel.isOpen).toBe(true);
    expect(result.current.activeSidePanel.width).toBe(610);
    expect(result.current.previewItem).toEqual(docA);

    rerender({ activeScopeId: 'scope-b' });
    expect(result.current.activeSidePanel).toEqual({
      isOpen: false,
      width: DEFAULT_SIDE_PANEL_WIDTH,
      activeTabId: null,
      tabs: [],
    });
    expect(result.current.previewItem).toBeNull();

    act(() => {
      result.current.openNewBrowserTab('https://b.example.com');
    });
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);

    rerender({ activeScopeId: 'scope-a' });
    expect(result.current.activeSidePanel.isOpen).toBe(true);
    expect(result.current.activeSidePanel.width).toBe(610);
    expect(result.current.previewItem).toEqual(docA);
  });

  it('invokes onBeforeOpenPanel only on foreground opens in active scope while keeping callback identities stable', () => {
    const onBeforeOpenPanel = vi.fn();

    const { result, rerender } = renderHook(
      ({ activeScopeId }: { readonly activeScopeId: string }) =>
        useSidePanelState({
          activeScopeId,
          onBeforeOpenPanel: () => onBeforeOpenPanel(),
        }),
      { initialProps: { activeScopeId: 'scope-a' } }
    );

    const initialOpenPreview = result.current.openPreview;
    const initialOpenNewBrowserTab = result.current.openNewBrowserTab;
    const initialRegisterAgentBrowserTab =
      result.current.registerAgentBrowserTab;

    // Background open does not trigger onBeforeOpenPanel
    let bgId = '';
    act(() => {
      bgId = result.current.openNewBrowserTab('https://bg.example.com', {
        background: true,
      });
    });
    expect(onBeforeOpenPanel).not.toHaveBeenCalled();

    // Foreground agent tab in a different scope does not trigger onBeforeOpenPanel
    act(() => {
      result.current.registerAgentBrowserTab({
        scopeId: 'scope-b',
        tabId: 'agent-b',
        url: 'https://other.example.com',
        background: false,
      });
    });
    expect(onBeforeOpenPanel).not.toHaveBeenCalled();

    // Foreground openPreview, selectTab, and togglePanel reopen trigger onBeforeOpenPanel
    act(() => {
      result.current.openPreview({
        kind: 'code',
        id: 'code-1',
        title: 'a.ts',
        language: 'ts',
        code: 'const a = 1;',
      });
    });
    expect(onBeforeOpenPanel).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.closePanel();
    });
    expect(mockBridge.hideAll).toHaveBeenCalledTimes(1);
    expect(onBeforeOpenPanel).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.togglePanel();
    });
    expect(result.current.activeSidePanel.isOpen).toBe(true);
    expect(onBeforeOpenPanel).toHaveBeenCalledTimes(2);

    act(() => {
      result.current.selectTab(bgId);
    });
    expect(onBeforeOpenPanel).toHaveBeenCalledTimes(3);

    // Inline onBeforeOpenPanel re-render preserves callback identities for the same scope
    rerender({ activeScopeId: 'scope-a' });
    expect(result.current.openPreview).toBe(initialOpenPreview);
    expect(result.current.openNewBrowserTab).toBe(initialOpenNewBrowserTab);
    expect(result.current.registerAgentBrowserTab).toBe(
      initialRegisterAgentBrowserTab
    );
  });

  it('supports pin, reorder, keepTabOpen, closeOtherTabs, closeTab, destroyScopePanel, and clearAllSidePanels', () => {
    const { result } = renderHook(() =>
      useSidePanelState({ activeScopeId: 'scope-a' })
    );

    let tab1 = '';
    let tab2 = '';
    let tab3 = '';
    act(() => {
      tab1 = result.current.openPreview({
        kind: 'code',
        id: 'code-1',
        title: 'one.ts',
        language: 'ts',
        code: 'export const one = 1;',
      });
      result.current.keepTabOpen(tab1);
      tab2 = result.current.openNewBrowserTab('https://two.example.com');
      tab3 = result.current.openNewBrowserTab('https://three.example.com');
    });

    expect(result.current.activeSidePanel.tabs.map((t) => t.id)).toEqual([
      tab1,
      tab2,
      tab3,
    ]);

    // Pinning moves tab3 to the pinned prefix and prevents closeTab
    act(() => {
      result.current.togglePinTab(tab3);
    });
    expect(result.current.activeSidePanel.tabs.map((t) => t.id)).toEqual([
      tab3,
      tab1,
      tab2,
    ]);
    expect(result.current.activeSidePanel.tabs[0].isPinned).toBe(true);

    act(() => {
      result.current.closeTab(tab3);
    });
    expect(result.current.activeSidePanel.tabs).toHaveLength(3);

    // Reordering unpinned tabs keeps pinned tabs anchored at the front
    act(() => {
      result.current.reorderTabs([tab2, tab1, tab3]);
    });
    expect(result.current.activeSidePanel.tabs.map((t) => t.id)).toEqual([
      tab3,
      tab2,
      tab1,
    ]);

    // closeOtherTabs closes unpinned tabs and destroys their webview instances while sparing pinned tabs
    act(() => {
      result.current.closeOtherTabs(tab1, 'all');
    });
    expect(mockBridge.destroy).toHaveBeenCalledWith(`scope-a:${tab2}`);
    expect(result.current.activeSidePanel.tabs.map((t) => t.id)).toEqual([
      tab3,
      tab1,
    ]);

    // destroyScopePanel removes the scope and destroys native scope views
    act(() => {
      result.current.destroyScopePanel('scope-a');
    });
    expect(result.current.sidePanelByScope['scope-a']).toBeUndefined();
    expect(mockBridge.destroyScope).toHaveBeenCalledWith('scope-a');

    // clearAllSidePanels clears all scopes and hides webviews
    act(() => {
      result.current.openNewBrowserTab('https://reset.example.com', {
        scopeId: 'scope-x',
      });
    });
    mockBridge.hideAll.mockClear();
    act(() => {
      result.current.clearAllSidePanels();
    });
    expect(result.current.sidePanelByScope).toEqual({});
    expect(mockBridge.hideAll).toHaveBeenCalledTimes(1);
  });

  it('cycles tabs via keyboard and WebView shortcut actions and collapses a scope without destroying tabs', () => {
    const { result } = renderHook(() =>
      useSidePanelState({ activeScopeId: 'scope-k' })
    );

    let first = '';
    let second = '';
    act(() => {
      first = result.current.openNewBrowserTab('https://first.example.com');
      second = result.current.openNewBrowserTab('https://second.example.com');
    });
    expect(result.current.activeSidePanel.activeTabId).toBe(second);

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          ctrlKey: true,
          cancelable: true,
        })
      );
    });
    expect(result.current.activeSidePanel.activeTabId).toBe(first);

    act(() => {
      mockBridge.emitShortcut('next-tab', `scope-k:${first}`);
    });
    expect(result.current.activeSidePanel.activeTabId).toBe(second);

    act(() => {
      result.current.collapseScopePanel('scope-k');
    });
    expect(result.current.activeSidePanel.isOpen).toBe(false);
    expect(result.current.activeSidePanel.tabs).toHaveLength(2);
  });
});
