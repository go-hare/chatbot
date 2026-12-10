// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type {
  DesktopBridge,
  DesktopWebViewBridge,
} from '@chatbot/shared-util-desktop';
import type { PreviewItem } from '@chatbot/shared-util-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SIDE_PANEL_WIDTH,
  useWorkspaceUiState,
} from './use-workspace-ui-state';

function createMockWebViewBridge() {
  const hideAll = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const destroy = vi
    .fn<(tabKey: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  const destroyScope = vi
    .fn<(scopeId: string) => Promise<void>>()
    .mockResolvedValue(undefined);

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

  return { bridge, hideAll, destroy, destroyScope };
}

describe('useWorkspaceUiState multi-tab per-scope side panel', () => {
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

  it('isolates tabs, active tab, width, and open state across group scopes and falls back to global', () => {
    const { result, rerender } = renderHook(
      ({ groupId }: { readonly groupId: string | null }) =>
        useWorkspaceUiState(groupId),
      { initialProps: { groupId: null as string | null } }
    );

    expect(result.current.activeScopeId).toBe('global');
    expect(result.current.activeSidePanel).toEqual({
      isOpen: false,
      width: DEFAULT_SIDE_PANEL_WIDTH,
      activeTabId: null,
      tabs: [],
    });

    // Switch to Group A and open tabs + adjust width
    rerender({ groupId: 'grp-a' });
    expect(result.current.activeScopeId).toBe('grp-a');

    const docA: PreviewItem = {
      kind: 'markdown',
      id: 'md-a',
      title: 'Design A',
      markdown: '# A',
    };
    act(() => {
      result.current.openPreview(docA);
      result.current.setSidePanelWidth(600);
    });
    expect(result.current.activeSidePanel.isOpen).toBe(true);
    expect(result.current.activeSidePanel.width).toBe(600);
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);
    expect(result.current.previewItem).toEqual(docA);

    // Switch to Group B: clean isolated empty scope
    rerender({ groupId: 'grp-b' });
    expect(result.current.activeScopeId).toBe('grp-b');
    expect(result.current.activeSidePanel.isOpen).toBe(false);
    expect(result.current.activeSidePanel.tabs).toHaveLength(0);
    expect(result.current.previewItem).toBeNull();

    // Open a tab in Group B and verify width clamping
    act(() => {
      result.current.openNewBrowserTab('https://b.example.com');
      result.current.setSidePanelWidth(999);
    });
    expect(result.current.activeSidePanel.width).toBe(720);
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);

    act(() => {
      result.current.setSidePanelWidth(120);
    });
    expect(result.current.activeSidePanel.width).toBe(340);

    // Switch back to Group A: tabs, open state, and width are restored intact
    rerender({ groupId: 'grp-a' });
    expect(result.current.activeSidePanel.isOpen).toBe(true);
    expect(result.current.activeSidePanel.width).toBe(600);
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);
    expect(result.current.previewItem).toEqual(docA);
  });

  it('deduplicates non-webview items and handles background browser tabs', () => {
    const { result } = renderHook(() => useWorkspaceUiState('grp-a'));

    const codeV1: PreviewItem = {
      kind: 'code',
      id: 'code-1',
      title: 'index.ts',
      language: 'ts',
      code: 'const x = 1;',
    };
    const codeV2SameId: PreviewItem = {
      kind: 'code',
      id: 'code-1',
      title: 'index.ts',
      language: 'ts',
      code: 'const x = 2;',
    };
    const codeSameContentDiffId: PreviewItem = {
      kind: 'code',
      id: 'code-duplicate',
      title: 'index.ts',
      language: 'ts',
      code: 'const x = 2;',
    };

    let codeTabId = '';
    act(() => {
      codeTabId = result.current.openPreview(codeV1);
      result.current.openPreview(codeV2SameId);
      result.current.openPreview(codeSameContentDiffId);
    });
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);
    expect(result.current.activeSidePanel.activeTabId).toBe(codeTabId);
    expect(result.current.previewItem).toMatchObject({
      kind: 'code',
      code: 'const x = 2;',
    });

    // openNewBrowserTab with background: true appends without stealing focus
    let bgWebId = '';
    act(() => {
      bgWebId = result.current.openNewBrowserTab('https://docs.example.com', {
        background: true,
      });
    });
    expect(result.current.activeSidePanel.tabs).toHaveLength(2);
    expect(result.current.activeSidePanel.activeTabId).toBe(codeTabId);

    // openNewBrowserTab without background always creates a fresh unique tab even for same URL
    let fgWebId = '';
    act(() => {
      fgWebId = result.current.openNewBrowserTab('https://docs.example.com');
    });
    expect(fgWebId).not.toBe(bgWebId);
    expect(result.current.activeSidePanel.tabs).toHaveLength(3);
    expect(result.current.activeSidePanel.activeTabId).toBe(fgWebId);

    // updateTabMeta updates title/url/faviconUrl cleanly
    act(() => {
      result.current.updateTabMeta(fgWebId, {
        title: 'Example Docs',
        url: 'https://docs.example.com/intro',
        faviconUrl: 'https://docs.example.com/icon.png',
      });
    });
    const updatedTab = result.current.activeSidePanel.tabs.find(
      (tab) => tab.id === fgWebId
    );
    expect(updatedTab?.faviconUrl).toBe('https://docs.example.com/icon.png');
    expect(updatedTab?.item).toMatchObject({
      kind: 'webview',
      title: 'Example Docs',
      url: 'https://docs.example.com/intro',
    });
  });

  it('keeps tabs alive on closePanel (calling hideAll only) and destroys native webview on closeTab', () => {
    const { result } = renderHook(() => useWorkspaceUiState('grp-a'));

    let codeTabId = '';
    let webTabId = '';
    act(() => {
      codeTabId = result.current.openPreview({
        kind: 'code',
        id: 'code-1',
        title: 'main.ts',
        language: 'ts',
        code: 'console.log(1);',
      });
      webTabId = result.current.openNewBrowserTab('https://example.com');
    });

    // closePanel keeps tabs intact and calls hideAll (NOT destroy)
    act(() => {
      result.current.closePanel();
    });
    expect(result.current.activeSidePanel.isOpen).toBe(false);
    expect(result.current.activeSidePanel.tabs).toHaveLength(2);
    expect(result.current.activeSidePanel.activeTabId).toBe(webTabId);
    expect(result.current.previewItem).toBeNull();
    expect(mockBridge.hideAll).toHaveBeenCalledTimes(1);
    expect(mockBridge.destroy).not.toHaveBeenCalled();

    // selectTab reopens panel onto requested tab
    act(() => {
      result.current.selectTab(webTabId);
    });
    expect(result.current.activeSidePanel.isOpen).toBe(true);
    expect(result.current.activeSidePanel.activeTabId).toBe(webTabId);

    // closeTab on webview destroys keyed native WebView and selects remaining neighbor
    act(() => {
      result.current.closeTab(webTabId);
    });
    expect(mockBridge.destroy).toHaveBeenCalledWith(`grp-a:${webTabId}`);
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);
    expect(result.current.activeSidePanel.activeTabId).toBe(codeTabId);

    // closeTab on non-webview does not call destroy and closes panel when last tab removed
    mockBridge.destroy.mockClear();
    act(() => {
      result.current.closeTab(codeTabId);
    });
    expect(mockBridge.destroy).not.toHaveBeenCalled();
    expect(result.current.activeSidePanel.tabs).toHaveLength(0);
    expect(result.current.activeSidePanel.activeTabId).toBeNull();
    expect(result.current.activeSidePanel.isOpen).toBe(false);
  });

  it('toggles panel via togglePanel and Cmd/Ctrl+Shift+B shortcut only in chats view', () => {
    const { result } = renderHook(() => useWorkspaceUiState('grp-a'));

    // Shortcut when empty opens a new blank browser tab
    act(() => {
      const event = new KeyboardEvent('keydown', {
        key: 'B',
        metaKey: true,
        shiftKey: true,
        cancelable: true,
      });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
    expect(result.current.activeSidePanel.isOpen).toBe(true);
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);
    expect(result.current.activeSidePanel.tabs[0].item).toMatchObject({
      kind: 'webview',
      title: '新标签页',
      url: '',
    });

    // Shortcut again collapses panel while preserving tab
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'b',
          ctrlKey: true,
          shiftKey: true,
          cancelable: true,
        })
      );
    });
    expect(result.current.activeSidePanel.isOpen).toBe(false);
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);
    expect(mockBridge.hideAll).toHaveBeenCalledTimes(1);

    // Switching to issues view hides webview without deleting tabs, and shortcut does not fire
    act(() => {
      result.current.openIssues();
    });
    expect(result.current.activeView).toBe('issues');
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);
    expect(mockBridge.hideAll).toHaveBeenCalledTimes(2);

    act(() => {
      const event = new KeyboardEvent('keydown', {
        key: 'b',
        metaKey: true,
        shiftKey: true,
        cancelable: true,
      });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });
    expect(result.current.activeSidePanel.isOpen).toBe(false);

    // Return to chats and togglePanel reopens preserved tab
    act(() => {
      result.current.setActiveView('chats');
    });
    act(() => {
      result.current.togglePanel();
    });
    expect(result.current.activeSidePanel.isOpen).toBe(true);
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);
  });

  it('preserves tabs when opening members drawer or switching views, and cleans up via destroyScopePanel / clearAllSidePanels', () => {
    const { result } = renderHook(() => useWorkspaceUiState('grp-a'));

    act(() => {
      result.current.openNewBrowserTab('https://keep-alive.test');
    });
    expect(result.current.activeSidePanel.isOpen).toBe(true);

    // Opening members drawer collapses panel and hides native webview, keeping tabs alive
    act(() => {
      result.current.toggleMembersDrawer();
    });
    expect(result.current.membersDrawerOpen).toBe(true);
    expect(result.current.activeSidePanel.isOpen).toBe(false);
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);
    expect(mockBridge.hideAll).toHaveBeenCalledTimes(1);

    // openFindPeople & openWorkspace also keep tabs alive and call hideAll
    act(() => {
      result.current.openFindPeople();
      result.current.openWorkspace();
    });
    expect(result.current.activeSidePanel.tabs).toHaveLength(1);
    expect(mockBridge.hideAll).toHaveBeenCalledTimes(3);

    // destroyScopePanel removes scope state and calls destroyScope(scopeId)
    act(() => {
      result.current.destroyScopePanel('grp-a');
    });
    expect(result.current.sidePanelByScope['grp-a']).toBeUndefined();
    expect(result.current.activeSidePanel.tabs).toHaveLength(0);
    expect(mockBridge.destroyScope).toHaveBeenCalledWith('grp-a');

    // clearAllSidePanels resets every scope and calls hideAll
    act(() => {
      result.current.openNewBrowserTab('https://one.test', {
        scopeId: 'grp-a',
      });
      result.current.openNewBrowserTab('https://two.test', {
        scopeId: 'grp-b',
      });
    });
    expect(Object.keys(result.current.sidePanelByScope)).toEqual([
      'grp-a',
      'grp-b',
    ]);

    mockBridge.hideAll.mockClear();
    act(() => {
      result.current.clearAllSidePanels();
    });
    expect(result.current.sidePanelByScope).toEqual({});
    expect(mockBridge.hideAll).toHaveBeenCalledTimes(1);
  });

  it('manages pendingQuoteRequest lifecycle and switches back to chat messages pane', () => {
    const { result } = renderHook(() => useWorkspaceUiState('grp-a'));

    act(() => {
      result.current.openIssues();
      result.current.setActivePaneTab('knowledge');
      result.current.toggleMembersDrawer();
    });
    expect(result.current.activeView).toBe('issues');
    expect(result.current.activePaneTab).toBe('knowledge');
    expect(result.current.membersDrawerOpen).toBe(true);

    act(() => {
      result.current.requestQuote({
        text: 'Quoted paragraph from browser',
        url: 'https://docs.example.com/spec',
      });
    });
    expect(result.current.activeView).toBe('chats');
    expect(result.current.activePaneTab).toBe('messages');
    expect(result.current.membersDrawerOpen).toBe(false);
    expect(result.current.pendingQuoteRequest).toMatchObject({
      text: 'Quoted paragraph from browser',
      url: 'https://docs.example.com/spec',
    });
    const firstNonce = result.current.pendingQuoteRequest?.nonce ?? 0;
    expect(firstNonce).toBeGreaterThan(0);

    act(() => {
      result.current.requestQuote({ text: 'Second quote' });
    });
    expect(result.current.pendingQuoteRequest?.nonce).toBeGreaterThan(
      firstNonce
    );
    expect(result.current.pendingQuoteRequest?.url).toBeUndefined();

    act(() => {
      result.current.consumeQuoteRequest();
    });
    expect(result.current.pendingQuoteRequest).toBeNull();
  });
});
