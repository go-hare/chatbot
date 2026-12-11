// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { PreviewItem, PreviewTab } from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildPreviewTabKey,
  EMPTY_SCOPE_SIDE_PANEL,
  openNewBrowserTabInScopePanel,
  PreviewProvider,
  registerExternalBrowserTabInScopePanel,
  useHasPreviewProvider,
  usePreview,
  type PreviewProviderProps,
} from './preview-context';
import { NativeAgentControlOverlay } from './webview-native-overlays';

function createWrapper(props: Omit<PreviewProviderProps, 'children'> = {}) {
  return function Wrapper({ children }: { readonly children: ReactNode }) {
    return <PreviewProvider {...props}>{children}</PreviewProvider>;
  };
}

describe('PreviewContext', () => {
  afterEach(() => {
    cleanup();
  });

  it('builds deterministic scoped tab keys', () => {
    expect(buildPreviewTabKey('grp-arch', 'tab-web-1')).toBe(
      'grp-arch:tab-web-1'
    );
    expect(buildPreviewTabKey('global', 'file-1')).toBe('global:file-1');
  });

  it('manages multi-tab keep-alive state in uncontrolled mode', () => {
    const { result } = renderHook(
      () => ({
        preview: usePreview(),
        hasProvider: useHasPreviewProvider(),
      }),
      { wrapper: createWrapper({ scopeId: 'grp-demo' }) }
    );

    expect(result.current.hasProvider).toBe(true);
    expect(result.current.preview.scopeId).toBe('grp-demo');
    expect(result.current.preview.isOpen).toBe(false);
    expect(result.current.preview.tabs).toHaveLength(0);
    expect(result.current.preview.activeItem).toBeNull();

    const codeV1: PreviewItem = {
      kind: 'code',
      id: 'code-1',
      title: 'app.ts',
      language: 'typescript',
      code: 'export const v = 1;',
    };
    const codeV2: PreviewItem = {
      kind: 'code',
      id: 'code-1',
      title: 'app.ts',
      language: 'typescript',
      code: 'export const v = 2;',
    };

    let codeTabId = '';
    act(() => {
      codeTabId = result.current.preview.openPreview(codeV1);
    });
    expect(codeTabId).toBe('code-1');
    expect(result.current.preview.isOpen).toBe(true);
    expect(result.current.preview.tabs).toHaveLength(1);
    expect(result.current.preview.activeTabId).toBe('code-1');
    expect(result.current.preview.activeItem).toEqual(codeV1);

    // Re-opening same non-webview item.id deduplicates and refreshes content
    act(() => {
      const reusedId = result.current.preview.openPreview(codeV2);
      expect(reusedId).toBe('code-1');
    });
    expect(result.current.preview.tabs).toHaveLength(1);
    expect(result.current.preview.activeItem).toEqual(codeV2);

    // Opening webview items with distinct URLs creates separate tabs
    let webTab1 = '';
    let webTab2 = '';
    act(() => {
      webTab1 = result.current.preview.openPreview({
        kind: 'webview',
        id: 'web-a',
        title: 'Docs',
        url: 'https://docs.example.com',
      });
      webTab2 = result.current.preview.openPreview({
        kind: 'webview',
        id: 'web-a',
        title: 'API',
        url: 'https://api.example.com',
      });
    });
    expect(webTab1).not.toBe(webTab2);
    expect(result.current.preview.tabs).toHaveLength(3);
    expect(result.current.preview.activeTabId).toBe(webTab2);

    // openNewBrowserTab with background: true keeps current active tab
    let bgTabId = '';
    act(() => {
      bgTabId = result.current.preview.openNewBrowserTab(
        'https://bg.example.com',
        { background: true }
      );
    });
    expect(result.current.preview.tabs).toHaveLength(4);
    expect(result.current.preview.activeTabId).toBe(webTab2);
    expect(
      result.current.preview.tabs.find((tab) => tab.id === bgTabId)?.item
    ).toMatchObject({
      kind: 'webview',
      url: 'https://bg.example.com',
      title: 'bg.example.com',
    });

    // updateTabMeta updates title, url, and faviconUrl on target tab only
    act(() => {
      result.current.preview.updateTabMeta(bgTabId, {
        title: 'Background Docs',
        url: 'https://bg.example.com/guide',
        faviconUrl: 'https://bg.example.com/favicon.ico',
      });
    });
    const updatedBgTab = result.current.preview.tabs.find(
      (tab) => tab.id === bgTabId
    );
    expect(updatedBgTab?.faviconUrl).toBe('https://bg.example.com/favicon.ico');
    expect(updatedBgTab?.item).toMatchObject({
      kind: 'webview',
      title: 'Background Docs',
      url: 'https://bg.example.com/guide',
    });

    // closePanel collapses panel while keeping tabs & activeTabId alive
    act(() => {
      result.current.preview.closePanel();
    });
    expect(result.current.preview.isOpen).toBe(false);
    expect(result.current.preview.activeItem).toBeNull();
    expect(result.current.preview.tabs).toHaveLength(4);
    expect(result.current.preview.activeTabId).toBe(webTab2);

    // togglePanel reopens existing tabs
    act(() => {
      result.current.preview.togglePanel();
    });
    expect(result.current.preview.isOpen).toBe(true);
    expect(result.current.preview.activeTabId).toBe(webTab2);

    // closeTab removes active tab and selects right neighbor (bgTabId)
    act(() => {
      result.current.preview.closeTab(webTab2);
    });
    expect(result.current.preview.tabs).toHaveLength(3);
    expect(result.current.preview.activeTabId).toBe(bgTabId);

    // Closing last-position active tab selects left neighbor (webTab1)
    act(() => {
      result.current.preview.closeTab(bgTabId);
    });
    expect(result.current.preview.tabs).toHaveLength(2);
    expect(result.current.preview.activeTabId).toBe(webTab1);

    // Closing remaining tabs closes the panel cleanly
    act(() => {
      result.current.preview.closeTab(webTab1);
      result.current.preview.closeTab(codeTabId);
    });
    expect(result.current.preview.tabs).toHaveLength(0);
    expect(result.current.preview.activeTabId).toBeNull();
    expect(result.current.preview.isOpen).toBe(false);
    expect(result.current.preview.activeItem).toBeNull();
  });

  it('forwards controlled state and callbacks cleanly', () => {
    const tabA: PreviewTab = {
      id: 'tab-a',
      scopeId: 'grp-1',
      item: {
        kind: 'markdown',
        id: 'md-1',
        title: 'Spec.md',
        markdown: '# Spec',
      },
      createdAt: 100,
    };
    const openPreview = vi.fn().mockReturnValue('tab-b');
    const closePanel = vi.fn();
    const selectTab = vi.fn();
    const closeTab = vi.fn();
    const openNewBrowserTab = vi.fn().mockReturnValue('tab-web-9');
    const togglePanel = vi.fn();
    const updateTabMeta = vi.fn();

    const { result, rerender } = renderHook(() => usePreview(), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <PreviewProvider
          scopeId="grp-1"
          isOpen={true}
          tabs={[tabA]}
          activeTabId="tab-a"
          openPreview={openPreview}
          closePanel={closePanel}
          selectTab={selectTab}
          closeTab={closeTab}
          openNewBrowserTab={openNewBrowserTab}
          togglePanel={togglePanel}
          updateTabMeta={updateTabMeta}
        >
          {children}
        </PreviewProvider>
      ),
    });

    expect(result.current.scopeId).toBe('grp-1');
    expect(result.current.isOpen).toBe(true);
    expect(result.current.tabs).toEqual([tabA]);
    expect(result.current.activeTab).toEqual(tabA);
    expect(result.current.activeItem).toEqual(tabA.item);

    const nextItem: PreviewItem = {
      kind: 'webview',
      id: 'web-2',
      title: 'Example',
      url: 'https://example.com',
    };
    expect(result.current.openPreview(nextItem, { background: true })).toBe(
      'tab-b'
    );
    expect(openPreview).toHaveBeenCalledWith(nextItem, { background: true });

    expect(
      result.current.openNewBrowserTab('https://new.test', { background: true })
    ).toBe('tab-web-9');
    expect(openNewBrowserTab).toHaveBeenCalledWith('https://new.test', {
      background: true,
    });

    result.current.selectTab('tab-a');
    expect(selectTab).toHaveBeenCalledWith('tab-a');

    result.current.closeTab('tab-a');
    expect(closeTab).toHaveBeenCalledWith('tab-a');

    result.current.closePreview();
    expect(closePanel).toHaveBeenCalledTimes(1);

    result.current.togglePanel();
    expect(togglePanel).toHaveBeenCalledTimes(1);

    result.current.updateTabMeta('tab-a', { title: 'Updated Spec' });
    expect(updateTabMeta).toHaveBeenCalledWith('tab-a', {
      title: 'Updated Spec',
    });

    // When controlled isOpen is false, tabs remain intact while activeItem is null
    const collapsed = renderHook(() => usePreview(), {
      wrapper: createWrapper({
        scopeId: 'grp-1',
        isOpen: false,
        tabs: [tabA],
        activeTabId: 'tab-a',
      }),
    });
    expect(collapsed.result.current.isOpen).toBe(false);
    expect(collapsed.result.current.tabs).toEqual([tabA]);
    expect(collapsed.result.current.activeTab).toEqual(tabA);
    expect(collapsed.result.current.activeItem).toBeNull();

    // Legacy single-item controlled mode still works for existing consumers
    const legacyClose = vi.fn();
    const legacy = renderHook(() => usePreview(), {
      wrapper: createWrapper({
        activeItem: tabA.item,
        closePreview: legacyClose,
      }),
    });
    expect(legacy.result.current.isOpen).toBe(true);
    expect(legacy.result.current.activeItem).toEqual(tabA.item);
    expect(legacy.result.current.tabs).toHaveLength(1);
    legacy.result.current.closePanel();
    expect(legacyClose).toHaveBeenCalledTimes(1);
    rerender();
  });

  it('opens distinct non-webview items in separate permanent tabs by default and deduplicates re-opens', () => {
    const { result } = renderHook(() => usePreview(), {
      wrapper: createWrapper({ scopeId: 'grp-default-tabs' }),
    });

    const fileA: PreviewItem = {
      kind: 'code',
      id: 'file-a',
      title: 'a.ts',
      language: 'ts',
      code: 'const a = 1;',
    };
    const fileB: PreviewItem = {
      kind: 'markdown',
      id: 'file-b',
      title: 'b.md',
      markdown: '# B',
    };
    const fileC: PreviewItem = {
      kind: 'file',
      id: 'file-c',
      title: 'c.pdf',
      url: 'https://files.example.com/c.pdf',
      mimeType: 'application/pdf',
    };

    act(() => {
      result.current.openPreview(fileA);
      result.current.openPreview(fileB);
    });
    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.tabs.map((t) => t.id)).toEqual(['file-a', 'file-b']);
    expect(result.current.tabs[0].isPreview).toBeUndefined();
    expect(result.current.tabs[1].isPreview).toBeUndefined();
    expect(result.current.activeTabId).toBe('file-b');

    act(() => {
      result.current.openPreview(fileA);
    });
    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.activeTabId).toBe('file-a');

    act(() => {
      result.current.openPreview(fileC, { preview: true });
    });
    expect(result.current.tabs).toHaveLength(3);
    expect(result.current.tabs[2]).toMatchObject({ id: 'file-c', isPreview: true });

    act(() => {
      result.current.openPreview(fileC);
    });
    expect(result.current.tabs).toHaveLength(3);
    expect(result.current.tabs[2]).toMatchObject({ id: 'file-c', isPreview: false });
    expect(result.current.activeTabId).toBe('file-c');
  });

  it('supports preview-tab reuse, keepTabOpen, pin/unpin ordering, reorderTabs, closeOtherTabs, and tab cycling', () => {
    const { result } = renderHook(() => usePreview(), {
      wrapper: createWrapper({ scopeId: 'grp-antigravity' }),
    });

    const fileA: PreviewItem = {
      kind: 'code',
      id: 'file-a',
      title: 'a.ts',
      language: 'ts',
      code: 'const a = 1;',
    };
    const fileB: PreviewItem = {
      kind: 'markdown',
      id: 'file-b',
      title: 'b.md',
      markdown: '# B',
    };
    const fileC: PreviewItem = {
      kind: 'code',
      id: 'file-c',
      title: 'c.ts',
      language: 'ts',
      code: 'const c = 3;',
    };

    // Opt-in preview: true reuses the single transient preview tab
    act(() => {
      result.current.openPreview(fileA, { preview: true });
    });
    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.tabs[0].isPreview).toBe(true);

    act(() => {
      result.current.openPreview(fileB, { preview: true });
    });
    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.activeTabId).toBe('file-b');
    expect(result.current.tabs[0].isPreview).toBe(true);

    // Promote file-b via keepTabOpen, then open file-c as a new opt-in preview tab
    act(() => {
      result.current.keepTabOpen('file-b');
      result.current.openPreview(fileC, { preview: true });
    });
    expect(result.current.tabs).toHaveLength(2);
    expect(result.current.tabs[0]).toMatchObject({ id: 'file-b', isPreview: false });
    expect(result.current.tabs[1]).toMatchObject({ id: 'file-c', isPreview: true });

    // Default openPreview appends permanently without replacing the preview tab
    act(() => {
      result.current.openPreview(fileA);
    });
    expect(result.current.tabs.map((t) => t.id)).toEqual(['file-b', 'file-c', 'file-a']);
    expect(result.current.tabs[2].isPreview).toBeUndefined();

    // Pinning file-a moves it to front, clears preview if set, and blocks closeTab
    act(() => {
      result.current.togglePinTab('file-a');
    });
    expect(result.current.tabs.map((t) => t.id)).toEqual(['file-a', 'file-b', 'file-c']);
    expect(result.current.tabs[0].isPinned).toBe(true);

    act(() => {
      result.current.closeTab('file-a');
    });
    expect(result.current.tabs).toHaveLength(3);

    // Reorder keeps pinned tabs at front even if unpinned id is listed first
    act(() => {
      result.current.reorderTabs(['file-c', 'file-a', 'file-b']);
    });
    expect(result.current.tabs.map((t) => t.id)).toEqual(['file-a', 'file-c', 'file-b']);

    // Cycle next/previous wraps across tabs
    act(() => {
      result.current.selectTab('file-a');
      result.current.selectPreviousTab();
    });
    expect(result.current.activeTabId).toBe('file-b');
    act(() => {
      result.current.selectNextTab();
    });
    expect(result.current.activeTabId).toBe('file-a');

    // closeOtherTabs skips pinned tabs
    act(() => {
      result.current.closeOtherTabs('file-c', 'right');
    });
    expect(result.current.tabs.map((t) => t.id)).toEqual(['file-a', 'file-c']);

    act(() => {
      result.current.togglePinTab('file-a');
      result.current.closeOtherTabs('file-c', 'left');
    });
    expect(result.current.tabs.map((t) => t.id)).toEqual(['file-c']);
  });

  it('registers external agent-opened browser tabs with exact tabId, deduplicates cleanly, and respects background flag', () => {
    // 1. Background tab on closed panel keeps panel closed while seeding exact tabId
    const first = registerExternalBrowserTabInScopePanel(
      EMPTY_SCOPE_SIDE_PANEL,
      'grp-arch',
      {
        tabId: 'tab-agent-1',
        url: 'https://docs.example.com/spec',
        title: 'Agent Spec',
        background: true,
      },
      1000
    );
    expect(first.tabId).toBe('tab-agent-1');
    expect(first.nextPanel.isOpen).toBe(false);
    expect(first.nextPanel.activeTabId).toBe('tab-agent-1');
    expect(first.nextPanel.tabs).toHaveLength(1);
    expect(first.nextPanel.tabs[0]).toMatchObject({
      id: 'tab-agent-1',
      scopeId: 'grp-arch',
      item: {
        kind: 'webview',
        id: 'tab-agent-1',
        title: 'Agent Spec',
        url: 'https://docs.example.com/spec',
      },
    });

    // 2. Open user's foreground tab, then register second agent tab in background -> no hijack
    let seq = 0;
    const withUserTab = openNewBrowserTabInScopePanel(
      first.nextPanel,
      'grp-arch',
      'https://user.example.com',
      { background: false, viewportWidth: 1440 },
      () => `tab-web-${++seq}`,
      2000
    );
    expect(withUserTab.nextPanel.isOpen).toBe(true);
    expect(withUserTab.nextPanel.activeTabId).toBe('tab-web-1');

    const bgSecondAgent = registerExternalBrowserTabInScopePanel(
      withUserTab.nextPanel,
      'grp-arch',
      {
        tabId: 'tab-agent-2',
        url: 'https://api.example.com/v2',
        title: 'API Docs',
        background: true,
      },
      3000
    );
    expect(bgSecondAgent.tabId).toBe('tab-agent-2');
    expect(bgSecondAgent.nextPanel.tabs.map((t) => t.id)).toEqual([
      'tab-agent-1',
      'tab-web-1',
      'tab-agent-2',
    ]);
    expect(bgSecondAgent.nextPanel.activeTabId).toBe('tab-web-1');
    expect(bgSecondAgent.nextPanel.isOpen).toBe(true);

    // 3. Re-registering same exact tabId deduplicates without adding a duplicate entry
    const dedupSame = registerExternalBrowserTabInScopePanel(
      bgSecondAgent.nextPanel,
      'grp-arch',
      {
        tabId: 'tab-agent-2',
        url: 'https://api.example.com/v2',
        title: 'API Docs',
        background: true,
      },
      4000
    );
    expect(dedupSame.nextPanel).toBe(bgSecondAgent.nextPanel);

    const dedupUpdated = registerExternalBrowserTabInScopePanel(
      bgSecondAgent.nextPanel,
      'grp-arch',
      {
        tabId: 'tab-agent-2',
        url: 'https://api.example.com/v2/auth',
        title: 'Auth API',
        background: true,
      },
      5000
    );
    expect(dedupUpdated.nextPanel.tabs).toHaveLength(3);
    expect(dedupUpdated.nextPanel.activeTabId).toBe('tab-web-1');
    expect(dedupUpdated.nextPanel.tabs[2].item).toMatchObject({
      kind: 'webview',
      id: 'tab-agent-2',
      url: 'https://api.example.com/v2/auth',
      title: 'Auth API',
    });

    // 4. Registering with background: false focuses the tab and opens the panel
    const fgAgent = registerExternalBrowserTabInScopePanel(
      EMPTY_SCOPE_SIDE_PANEL,
      'grp-arch',
      {
        tabId: 'tab-agent-fg',
        url: 'https://fg.example.com',
        title: '',
        background: false,
        viewportWidth: 1440,
      },
      6000
    );
    expect(fgAgent.tabId).toBe('tab-agent-fg');
    expect(fgAgent.nextPanel.isOpen).toBe(true);
    expect(fgAgent.nextPanel.activeTabId).toBe('tab-agent-fg');
    expect(fgAgent.nextPanel.width).toBe(560);
    expect(fgAgent.nextPanel.tabs[0].item).toMatchObject({
      title: 'fg.example.com',
      url: 'https://fg.example.com',
    });

    // 5. Empty tabId is safely ignored
    const empty = registerExternalBrowserTabInScopePanel(
      fgAgent.nextPanel,
      'grp-arch',
      {
        tabId: '   ',
        url: 'https://ignored.example.com',
      }
    );
    expect(empty.tabId).toBe('');
    expect(empty.nextPanel).toBe(fgAgent.nextPanel);
  });
});

describe('NativeAgentControlOverlay', () => {
  afterEach(() => {
    cleanup();
  });

  it('displays owning agent name when provided and falls back cleanly when absent', () => {
    const onTakeOver = vi.fn();
    const { rerender } = render(
      <NativeAgentControlOverlay
        agentState={{
          tabKey: 'grp-arch:tab-agent-1',
          active: true,
          agentId: 'agent-claude',
          agentName: 'Claude 架构师',
        }}
        onTakeOver={onTakeOver}
      />
    );
    expect(screen.getByText('Claude 架构师 正在操作此页面')).toBeTruthy();

    rerender(
      <NativeAgentControlOverlay
        agentState={{
          tabKey: 'grp-arch:tab-agent-1',
          active: true,
          agentId: 'agent-codex',
          agentName: 'Codex 工程师',
          actionLabel: '点击元素 #deploy',
        }}
        onTakeOver={onTakeOver}
      />
    );
    expect(screen.getByText('Codex 工程师 · 点击元素 #deploy')).toBeTruthy();

    rerender(
      <NativeAgentControlOverlay
        agentState={{
          tabKey: 'grp-arch:tab-agent-1',
          active: true,
          actionLabel: '读取页面结构',
        }}
        onTakeOver={onTakeOver}
      />
    );
    expect(screen.getByText('读取页面结构')).toBeTruthy();

    rerender(
      <NativeAgentControlOverlay
        agentState={{
          tabKey: 'grp-arch:tab-agent-1',
          active: true,
        }}
        onTakeOver={onTakeOver}
      />
    );
    expect(screen.getByText('Agent 正在操作此页面')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '暂停并接管' }));
    expect(onTakeOver).toHaveBeenCalledTimes(1);

    rerender(
      <NativeAgentControlOverlay
        agentState={{
          tabKey: 'grp-arch:tab-agent-1',
          active: false,
          agentName: 'Claude 架构师',
        }}
        onTakeOver={onTakeOver}
      />
    );
    expect(
      document.querySelector('[data-slot="webview-agent-control"]')
    ).toBeNull();
  });
});
