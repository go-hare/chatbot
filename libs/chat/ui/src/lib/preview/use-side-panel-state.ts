import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import type {
  PreviewItem,
  ScopeSidePanelState,
} from '@chatbot/shared-util-domain';
import {
  buildPreviewTabKey,
  closeOtherTabsInScopePanel,
  closeScopePanel,
  closeTabInScopePanel,
  cycleTabInScopePanel,
  DEFAULT_SIDE_PANEL_WIDTH,
  EMPTY_SCOPE_SIDE_PANEL,
  keepTabOpenInScopePanel,
  openNewBrowserTabInScopePanel,
  openPreviewInScopePanel,
  registerExternalBrowserTabInScopePanel,
  reorderTabsInScopePanel,
  selectTabInScopePanel,
  setScopePanelWidth,
  togglePinTabInScopePanel,
  updateTabMetaInScopePanel,
  type CloseOtherTabsDirection,
  type OpenPreviewOptions,
  type PreviewTabMetaPatch,
} from './preview-context';

export const GLOBAL_SIDE_PANEL_SCOPE = 'global';

export type SidePanelByScope = Readonly<Record<string, ScopeSidePanelState>>;

export interface WorkspaceOpenPreviewOptions extends OpenPreviewOptions {
  readonly scopeId?: string;
}

export interface RegisterAgentBrowserTabInput {
  readonly scopeId: string;
  readonly tabId: string;
  readonly url: string;
  readonly title?: string;
  readonly background?: boolean;
}

export function resolveSidePanelScopeId(activeGroupId: string | null): string {
  return activeGroupId ?? GLOBAL_SIDE_PANEL_SCOPE;
}

export function getScopeSidePanelState(
  sidePanelByScope: SidePanelByScope,
  scopeId: string
): ScopeSidePanelState {
  return sidePanelByScope[scopeId] ?? EMPTY_SCOPE_SIDE_PANEL;
}

export interface UseSidePanelStateOptions {
  readonly activeScopeId: string;
  readonly onBeforeOpenPanel?: () => void;
}

export interface UseSidePanelStateResult {
  readonly sidePanelByScope: SidePanelByScope;
  readonly activeSidePanel: ScopeSidePanelState;
  readonly previewItem: PreviewItem | null;
  readonly openPreview: (
    item: PreviewItem,
    options?: WorkspaceOpenPreviewOptions
  ) => string;
  readonly openNewBrowserTab: (
    url?: string,
    options?: WorkspaceOpenPreviewOptions
  ) => string;
  readonly registerAgentBrowserTab: (
    input: RegisterAgentBrowserTabInput
  ) => string;
  readonly selectTab: (tabId: string) => void;
  readonly closeTab: (tabId: string, scopeIdOverride?: string) => void;
  readonly closePanel: () => void;
  readonly collapseScopePanel: (scopeId: string) => void;
  readonly togglePanel: () => void;
  readonly setSidePanelWidth: (width: number) => void;
  readonly resetSidePanelWidth: () => void;
  readonly keepTabOpen: (tabId: string, scopeIdOverride?: string) => void;
  readonly togglePinTab: (tabId: string, scopeIdOverride?: string) => void;
  readonly reorderTabs: (
    orderedTabIds: readonly string[],
    scopeIdOverride?: string
  ) => void;
  readonly closeOtherTabs: (
    anchorTabId: string,
    direction: CloseOtherTabsDirection,
    scopeIdOverride?: string
  ) => void;
  readonly selectNextTab: () => void;
  readonly selectPreviousTab: () => void;
  readonly updateTabMeta: (
    tabId: string,
    patch: PreviewTabMetaPatch,
    scopeIdOverride?: string
  ) => void;
  readonly destroyScopePanel: (scopeId: string) => void;
  readonly clearAllSidePanels: () => void;
}

export function useSidePanelState({
  activeScopeId,
  onBeforeOpenPanel,
}: UseSidePanelStateOptions): UseSidePanelStateResult {
  const [sidePanelByScope, setSidePanelByScope] = useState<SidePanelByScope>(
    {}
  );

  const sidePanelByScopeRef = useRef<SidePanelByScope>(sidePanelByScope);
  const webTabCounterRef = useRef<number>(0);
  const onBeforeOpenPanelRef = useRef<(() => void) | undefined>(
    onBeforeOpenPanel
  );
  onBeforeOpenPanelRef.current = onBeforeOpenPanel;

  const nextWebTabId = useCallback(() => {
    webTabCounterRef.current += 1;
    return `tab-web-${webTabCounterRef.current}`;
  }, []);

  const commitSidePanelByScope = useCallback((next: SidePanelByScope) => {
    sidePanelByScopeRef.current = next;
    setSidePanelByScope(next);
  }, []);

  const collapseScopePanel = useCallback(
    (scopeId: string) => {
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, scopeId);
      const nextPanel = closeScopePanel(current);
      if (nextPanel === current) {
        return;
      }
      commitSidePanelByScope({
        ...prev,
        [scopeId]: nextPanel,
      });
    },
    [commitSidePanelByScope]
  );

  const activeSidePanel = useMemo(
    () => getScopeSidePanelState(sidePanelByScope, activeScopeId),
    [sidePanelByScope, activeScopeId]
  );

  const previewItem = useMemo<PreviewItem | null>(() => {
    if (!activeSidePanel.isOpen || !activeSidePanel.activeTabId) {
      return null;
    }
    const activeTab =
      activeSidePanel.tabs.find(
        (tab) => tab.id === activeSidePanel.activeTabId
      ) ?? null;
    return activeTab?.item ?? null;
  }, [activeSidePanel]);

  const openPreview = useCallback(
    (item: PreviewItem, options?: WorkspaceOpenPreviewOptions): string => {
      const targetScope = options?.scopeId ?? activeScopeId;
      if (!options?.background) {
        onBeforeOpenPanelRef.current?.();
      }
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, targetScope);
      const { nextPanel, tabId } = openPreviewInScopePanel(
        current,
        targetScope,
        item,
        options,
        nextWebTabId
      );
      commitSidePanelByScope({
        ...prev,
        [targetScope]: nextPanel,
      });
      return tabId;
    },
    [activeScopeId, commitSidePanelByScope, nextWebTabId]
  );

  const openNewBrowserTab = useCallback(
    (url = '', options?: WorkspaceOpenPreviewOptions): string => {
      const targetScope = options?.scopeId ?? activeScopeId;
      if (!options?.background) {
        onBeforeOpenPanelRef.current?.();
      }
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, targetScope);
      const { nextPanel, tabId } = openNewBrowserTabInScopePanel(
        current,
        targetScope,
        url,
        options,
        nextWebTabId
      );
      commitSidePanelByScope({
        ...prev,
        [targetScope]: nextPanel,
      });
      return tabId;
    },
    [activeScopeId, commitSidePanelByScope, nextWebTabId]
  );

  const registerAgentBrowserTab = useCallback(
    (input: RegisterAgentBrowserTabInput): string => {
      const targetScope = input.scopeId.trim() || activeScopeId;
      const tabId = input.tabId.trim();
      if (!tabId) {
        return '';
      }
      const background = input.background ?? true;
      if (!background && targetScope === activeScopeId) {
        onBeforeOpenPanelRef.current?.();
      }
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, targetScope);
      const { nextPanel, tabId: registeredTabId } =
        registerExternalBrowserTabInScopePanel(current, targetScope, {
          tabId,
          url: input.url,
          title: input.title,
          background,
        });
      if (nextPanel !== current) {
        commitSidePanelByScope({
          ...prev,
          [targetScope]: nextPanel,
        });
      }
      return registeredTabId;
    },
    [activeScopeId, commitSidePanelByScope]
  );

  const selectTab = useCallback(
    (tabId: string) => {
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, activeScopeId);
      if (!current.tabs.some((tab) => tab.id === tabId)) {
        return;
      }
      onBeforeOpenPanelRef.current?.();
      const nextPanel = selectTabInScopePanel(current, tabId);
      if (nextPanel !== current) {
        commitSidePanelByScope({
          ...prev,
          [activeScopeId]: nextPanel,
        });
      }
    },
    [activeScopeId, commitSidePanelByScope]
  );

  const closeTab = useCallback(
    (tabId: string, scopeIdOverride?: string) => {
      const targetScope = scopeIdOverride ?? activeScopeId;
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, targetScope);
      const { nextPanel, closedTab } = closeTabInScopePanel(current, tabId);
      if (!closedTab) {
        return;
      }
      commitSidePanelByScope({
        ...prev,
        [targetScope]: nextPanel,
      });
      if (closedTab.item.kind === 'webview') {
        void getDesktopBridge().webView?.destroy(
          buildPreviewTabKey(targetScope, tabId)
        );
      }
    },
    [activeScopeId, commitSidePanelByScope]
  );

  const closePanel = useCallback(() => {
    collapseScopePanel(activeScopeId);
    void getDesktopBridge().webView?.hideAll();
  }, [activeScopeId, collapseScopePanel]);

  const togglePanel = useCallback(() => {
    const prev = sidePanelByScopeRef.current;
    const current = getScopeSidePanelState(prev, activeScopeId);
    if (current.isOpen) {
      closePanel();
      return;
    }
    if (current.tabs.length > 0) {
      onBeforeOpenPanelRef.current?.();
      const nextPanel: ScopeSidePanelState = {
        ...current,
        isOpen: true,
        activeTabId: current.activeTabId ?? current.tabs[0].id,
      };
      commitSidePanelByScope({
        ...prev,
        [activeScopeId]: nextPanel,
      });
      return;
    }
    openNewBrowserTab('');
  }, [activeScopeId, closePanel, commitSidePanelByScope, openNewBrowserTab]);

  const setSidePanelWidth = useCallback(
    (width: number) => {
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, activeScopeId);
      const nextPanel = setScopePanelWidth(current, width, { manual: true });
      if (nextPanel === current) {
        return;
      }
      commitSidePanelByScope({
        ...prev,
        [activeScopeId]: nextPanel,
      });
    },
    [activeScopeId, commitSidePanelByScope]
  );

  const resetSidePanelWidth = useCallback(() => {
    const prev = sidePanelByScopeRef.current;
    const current = getScopeSidePanelState(prev, activeScopeId);
    const nextPanel = setScopePanelWidth(current, DEFAULT_SIDE_PANEL_WIDTH, {
      manual: false,
    });
    if (nextPanel === current) {
      return;
    }
    commitSidePanelByScope({
      ...prev,
      [activeScopeId]: nextPanel,
    });
  }, [activeScopeId, commitSidePanelByScope]);

  const keepTabOpen = useCallback(
    (tabId: string, scopeIdOverride?: string) => {
      const targetScope = scopeIdOverride ?? activeScopeId;
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, targetScope);
      const nextPanel = keepTabOpenInScopePanel(current, tabId);
      if (nextPanel === current) {
        return;
      }
      commitSidePanelByScope({
        ...prev,
        [targetScope]: nextPanel,
      });
    },
    [activeScopeId, commitSidePanelByScope]
  );

  const togglePinTab = useCallback(
    (tabId: string, scopeIdOverride?: string) => {
      const targetScope = scopeIdOverride ?? activeScopeId;
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, targetScope);
      const nextPanel = togglePinTabInScopePanel(current, tabId);
      if (nextPanel === current) {
        return;
      }
      commitSidePanelByScope({
        ...prev,
        [targetScope]: nextPanel,
      });
    },
    [activeScopeId, commitSidePanelByScope]
  );

  const reorderTabs = useCallback(
    (orderedTabIds: readonly string[], scopeIdOverride?: string) => {
      const targetScope = scopeIdOverride ?? activeScopeId;
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, targetScope);
      const nextPanel = reorderTabsInScopePanel(current, orderedTabIds);
      if (nextPanel === current) {
        return;
      }
      commitSidePanelByScope({
        ...prev,
        [targetScope]: nextPanel,
      });
    },
    [activeScopeId, commitSidePanelByScope]
  );

  const closeOtherTabs = useCallback(
    (
      anchorTabId: string,
      direction: CloseOtherTabsDirection,
      scopeIdOverride?: string
    ) => {
      const targetScope = scopeIdOverride ?? activeScopeId;
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, targetScope);
      const { nextPanel, closedTabs } = closeOtherTabsInScopePanel(
        current,
        anchorTabId,
        direction
      );
      if (closedTabs.length === 0) {
        return;
      }
      commitSidePanelByScope({
        ...prev,
        [targetScope]: nextPanel,
      });
      const webView = getDesktopBridge().webView;
      if (webView) {
        for (const tab of closedTabs) {
          if (tab.item.kind === 'webview') {
            void webView.destroy(buildPreviewTabKey(targetScope, tab.id));
          }
        }
      }
    },
    [activeScopeId, commitSidePanelByScope]
  );

  const selectNextTab = useCallback(() => {
    const prev = sidePanelByScopeRef.current;
    const current = getScopeSidePanelState(prev, activeScopeId);
    const nextPanel = cycleTabInScopePanel(current, 1);
    if (nextPanel === current) {
      return;
    }
    commitSidePanelByScope({
      ...prev,
      [activeScopeId]: nextPanel,
    });
  }, [activeScopeId, commitSidePanelByScope]);

  const selectPreviousTab = useCallback(() => {
    const prev = sidePanelByScopeRef.current;
    const current = getScopeSidePanelState(prev, activeScopeId);
    const nextPanel = cycleTabInScopePanel(current, -1);
    if (nextPanel === current) {
      return;
    }
    commitSidePanelByScope({
      ...prev,
      [activeScopeId]: nextPanel,
    });
  }, [activeScopeId, commitSidePanelByScope]);

  const updateTabMeta = useCallback(
    (
      tabId: string,
      patch: PreviewTabMetaPatch,
      scopeIdOverride?: string
    ) => {
      const targetScope = scopeIdOverride ?? activeScopeId;
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, targetScope);
      const nextPanel = updateTabMetaInScopePanel(current, tabId, patch);
      if (nextPanel === current) {
        return;
      }
      commitSidePanelByScope({
        ...prev,
        [targetScope]: nextPanel,
      });
    },
    [activeScopeId, commitSidePanelByScope]
  );

  const destroyScopePanel = useCallback(
    (scopeId: string) => {
      const prev = sidePanelByScopeRef.current;
      if (scopeId in prev) {
        const next: Record<string, ScopeSidePanelState> = { ...prev };
        delete next[scopeId];
        commitSidePanelByScope(next);
      }
      void getDesktopBridge().webView?.destroyScope(scopeId);
    },
    [commitSidePanelByScope]
  );

  const clearAllSidePanels = useCallback(() => {
    commitSidePanelByScope({});
    void getDesktopBridge().webView?.hideAll();
  }, [commitSidePanelByScope]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'b'
      ) {
        event.preventDefault();
        togglePanel();
        return;
      }
      const current = getScopeSidePanelState(
        sidePanelByScopeRef.current,
        activeScopeId
      );
      if (!current.isOpen || current.tabs.length <= 1) {
        return;
      }
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key === 'Tab'
      ) {
        event.preventDefault();
        if (event.shiftKey) {
          selectPreviousTab();
        } else {
          selectNextTab();
        }
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.altKey &&
        !event.shiftKey &&
        (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
      ) {
        event.preventDefault();
        if (event.key === 'ArrowRight') {
          selectNextTab();
        } else {
          selectPreviousTab();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeScopeId, togglePanel, selectNextTab, selectPreviousTab]);

  useEffect(() => {
    const webView = getDesktopBridge().webView;
    const unsub = webView?.onShortcutAction?.((action) => {
      const current = getScopeSidePanelState(
        sidePanelByScopeRef.current,
        activeScopeId
      );
      if (!current.isOpen || current.tabs.length <= 1) {
        return;
      }
      if (action.type === 'next-tab') {
        selectNextTab();
      } else if (action.type === 'prev-tab') {
        selectPreviousTab();
      }
    });
    return () => {
      unsub?.();
    };
  }, [activeScopeId, selectNextTab, selectPreviousTab]);

  return {
    sidePanelByScope,
    activeSidePanel,
    previewItem,
    openPreview,
    openNewBrowserTab,
    registerAgentBrowserTab,
    selectTab,
    closeTab,
    closePanel,
    collapseScopePanel,
    togglePanel,
    setSidePanelWidth,
    resetSidePanelWidth,
    keepTabOpen,
    togglePinTab,
    reorderTabs,
    closeOtherTabs,
    selectNextTab,
    selectPreviousTab,
    updateTabMeta,
    destroyScopePanel,
    clearAllSidePanels,
  };
}
