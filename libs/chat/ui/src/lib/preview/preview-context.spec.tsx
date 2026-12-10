// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { PreviewItem, PreviewTab } from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildPreviewTabKey,
  PreviewProvider,
  useHasPreviewProvider,
  usePreview,
  type PreviewProviderProps,
} from './preview-context';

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
});
