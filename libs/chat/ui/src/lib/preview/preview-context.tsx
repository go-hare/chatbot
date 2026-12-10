import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  PreviewItem,
  PreviewTab,
  ScopeSidePanelState,
} from '@chatbot/shared-util-domain';

export const DEFAULT_SIDE_PANEL_WIDTH = 480;
export const MIN_SIDE_PANEL_WIDTH = 340;
export const MAX_SIDE_PANEL_WIDTH = 720;

const DEFAULT_SCOPE_ID = 'global';
const NEW_BROWSER_TAB_TITLE = '新标签页';
const PLACEHOLDER_WEB_TITLES = new Set([NEW_BROWSER_TAB_TITLE, '网页预览']);

export interface OpenPreviewOptions {
  readonly background?: boolean;
}

export interface PreviewTabMetaPatch {
  readonly title?: string;
  readonly url?: string;
  readonly faviconUrl?: string | null;
}

export interface PreviewContextValue {
  readonly scopeId: string;
  readonly isOpen: boolean;
  readonly tabs: readonly PreviewTab[];
  readonly activeTabId: string | null;
  readonly activeTab: PreviewTab | null;
  readonly activeItem: PreviewItem | null;
  readonly openPreview: (
    item: PreviewItem,
    options?: OpenPreviewOptions
  ) => string;
  readonly closePreview: () => void;
  readonly selectTab: (tabId: string) => void;
  readonly closeTab: (tabId: string) => void;
  readonly openNewBrowserTab: (
    url?: string,
    options?: OpenPreviewOptions
  ) => string;
  readonly togglePanel: () => void;
  readonly closePanel: () => void;
  readonly updateTabMeta: (tabId: string, patch: PreviewTabMetaPatch) => void;
}

export function buildPreviewTabKey(scopeId: string, tabId: string): string {
  return `${scopeId}:${tabId}`;
}

export function createEmptyScopeSidePanelState(
  width = DEFAULT_SIDE_PANEL_WIDTH
): ScopeSidePanelState {
  return {
    isOpen: false,
    width,
    activeTabId: null,
    tabs: [],
  };
}

export const EMPTY_SCOPE_SIDE_PANEL: ScopeSidePanelState =
  createEmptyScopeSidePanelState();

export function clampSidePanelWidth(width: number): number {
  if (!Number.isFinite(width)) {
    return DEFAULT_SIDE_PANEL_WIDTH;
  }
  return Math.min(
    MAX_SIDE_PANEL_WIDTH,
    Math.max(MIN_SIDE_PANEL_WIDTH, Math.round(width))
  );
}

export function deriveWebTabTitle(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) {
    return NEW_BROWSER_TAB_TITLE;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.hostname || trimmed;
  } catch {
    return trimmed;
  }
}

type NonWebViewPreviewItem = Exclude<PreviewItem, { readonly kind: 'webview' }>;

function getNonWebViewDedupKey(item: NonWebViewPreviewItem): string | null {
  switch (item.kind) {
    case 'file':
      return item.url ? `file:${item.url}` : null;
    case 'code':
      return `code:${item.title}:${item.language}:${item.code}`;
    case 'html':
      return `html:${item.title}:${item.language ?? 'html'}:${item.html}`;
    case 'markdown':
      return `markdown:${item.title}:${item.markdown}`;
    case 'mermaid':
      return `mermaid:${item.title}:${item.code}`;
    case 'file-tree':
      return `file-tree:${item.title}:${item.files.map((file) => file.path).join('|')}`;
  }
}

function allocateUniqueId(
  existingTabs: readonly PreviewTab[],
  preferredId: string,
  nextId: () => string
): string {
  const usedIds = new Set(existingTabs.map((tab) => tab.id));
  if (preferredId && !usedIds.has(preferredId)) {
    return preferredId;
  }
  let candidate = nextId();
  while (usedIds.has(candidate)) {
    candidate = nextId();
  }
  return candidate;
}

export interface OpenPreviewResult {
  readonly nextPanel: ScopeSidePanelState;
  readonly tabId: string;
}

export function openPreviewInScopePanel(
  panel: ScopeSidePanelState,
  scopeId: string,
  item: PreviewItem,
  options: OpenPreviewOptions | undefined,
  nextWebTabId: () => string,
  now = Date.now()
): OpenPreviewResult {
  const background = Boolean(options?.background);

  if (item.kind === 'webview') {
    const trimmedUrl = item.url.trim();
    if (trimmedUrl.length > 0 && !background) {
      const existingIndex = panel.tabs.findIndex(
        (tab) =>
          tab.item.kind === 'webview' && tab.item.url.trim() === trimmedUrl
      );
      if (existingIndex >= 0) {
        const existingTab = panel.tabs[existingIndex];
        const nextTitle =
          existingTab.item.title.trim() &&
          !PLACEHOLDER_WEB_TITLES.has(existingTab.item.title.trim())
            ? existingTab.item.title
            : item.title.trim() || deriveWebTabTitle(trimmedUrl);
        const tabs =
          nextTitle === existingTab.item.title
            ? panel.tabs
            : panel.tabs.map((tab, index) =>
                index === existingIndex && tab.item.kind === 'webview'
                  ? { ...tab, item: { ...tab.item, title: nextTitle } }
                  : tab
              );
        return {
          tabId: existingTab.id,
          nextPanel: {
            ...panel,
            isOpen: true,
            activeTabId: existingTab.id,
            tabs,
          },
        };
      }
    }

    const tabId = allocateUniqueId(panel.tabs, '', nextWebTabId);
    const webItem: PreviewItem = {
      kind: 'webview',
      id: tabId,
      title: item.title.trim() || deriveWebTabTitle(trimmedUrl),
      url: trimmedUrl,
    };
    const newTab: PreviewTab = {
      id: tabId,
      scopeId,
      item: webItem,
      faviconUrl: null,
      createdAt: now,
    };
    return {
      tabId,
      nextPanel: {
        ...panel,
        isOpen: background ? panel.isOpen : true,
        activeTabId: background ? (panel.activeTabId ?? tabId) : tabId,
        tabs: [...panel.tabs, newTab],
      },
    };
  }

  const dedupKey = getNonWebViewDedupKey(item);
  const existingIndex = panel.tabs.findIndex((tab) => {
    if (tab.item.kind === 'webview') {
      return false;
    }
    if (tab.item.id === item.id) {
      return true;
    }
    if (dedupKey !== null && tab.item.kind === item.kind) {
      return getNonWebViewDedupKey(tab.item) === dedupKey;
    }
    return false;
  });

  if (existingIndex >= 0) {
    const existingTab = panel.tabs[existingIndex];
    const updatedTab: PreviewTab = {
      ...existingTab,
      item,
    };
    const tabs = panel.tabs.map((tab, index) =>
      index === existingIndex ? updatedTab : tab
    );
    return {
      tabId: existingTab.id,
      nextPanel: {
        ...panel,
        isOpen: background ? panel.isOpen : true,
        activeTabId: background
          ? (panel.activeTabId ?? existingTab.id)
          : existingTab.id,
        tabs,
      },
    };
  }

  const tabId = allocateUniqueId(panel.tabs, item.id, nextWebTabId);
  const newTab: PreviewTab = {
    id: tabId,
    scopeId,
    item,
    createdAt: now,
  };
  return {
    tabId,
    nextPanel: {
      ...panel,
      isOpen: background ? panel.isOpen : true,
      activeTabId: background ? (panel.activeTabId ?? tabId) : tabId,
      tabs: [...panel.tabs, newTab],
    },
  };
}

export function openNewBrowserTabInScopePanel(
  panel: ScopeSidePanelState,
  scopeId: string,
  url: string,
  options: OpenPreviewOptions | undefined,
  nextWebTabId: () => string,
  now = Date.now()
): OpenPreviewResult {
  const background = Boolean(options?.background);
  const trimmedUrl = url.trim();
  const tabId = allocateUniqueId(panel.tabs, '', nextWebTabId);
  const newTab: PreviewTab = {
    id: tabId,
    scopeId,
    item: {
      kind: 'webview',
      id: tabId,
      title: deriveWebTabTitle(trimmedUrl),
      url: trimmedUrl,
    },
    faviconUrl: null,
    createdAt: now,
  };
  return {
    tabId,
    nextPanel: {
      ...panel,
      isOpen: background ? panel.isOpen : true,
      activeTabId: background ? (panel.activeTabId ?? tabId) : tabId,
      tabs: [...panel.tabs, newTab],
    },
  };
}

export function selectTabInScopePanel(
  panel: ScopeSidePanelState,
  tabId: string
): ScopeSidePanelState {
  const exists = panel.tabs.some((tab) => tab.id === tabId);
  if (!exists) {
    return panel;
  }
  if (panel.isOpen && panel.activeTabId === tabId) {
    return panel;
  }
  return {
    ...panel,
    isOpen: true,
    activeTabId: tabId,
  };
}

export interface CloseTabResult {
  readonly nextPanel: ScopeSidePanelState;
  readonly closedTab: PreviewTab | null;
}

export function closeTabInScopePanel(
  panel: ScopeSidePanelState,
  tabId: string
): CloseTabResult {
  const removedIndex = panel.tabs.findIndex((tab) => tab.id === tabId);
  if (removedIndex < 0) {
    return { nextPanel: panel, closedTab: null };
  }
  const closedTab = panel.tabs[removedIndex];
  const remainingTabs = panel.tabs.filter((tab) => tab.id !== tabId);

  if (remainingTabs.length === 0) {
    return {
      closedTab,
      nextPanel: {
        ...panel,
        isOpen: false,
        activeTabId: null,
        tabs: [],
      },
    };
  }

  const nextActiveTabId =
    panel.activeTabId === tabId
      ? remainingTabs[Math.min(removedIndex, remainingTabs.length - 1)].id
      : panel.activeTabId;

  return {
    closedTab,
    nextPanel: {
      ...panel,
      activeTabId: nextActiveTabId,
      tabs: remainingTabs,
    },
  };
}

export function closeScopePanel(
  panel: ScopeSidePanelState
): ScopeSidePanelState {
  if (!panel.isOpen) {
    return panel;
  }
  return {
    ...panel,
    isOpen: false,
  };
}

export function setScopePanelWidth(
  panel: ScopeSidePanelState,
  width: number
): ScopeSidePanelState {
  const clamped = clampSidePanelWidth(width);
  if (panel.width === clamped) {
    return panel;
  }
  return {
    ...panel,
    width: clamped,
  };
}

export function updateTabMetaInScopePanel(
  panel: ScopeSidePanelState,
  tabId: string,
  patch: PreviewTabMetaPatch
): ScopeSidePanelState {
  const index = panel.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) {
    return panel;
  }

  const currentTab = panel.tabs[index];
  const nextFaviconUrl =
    patch.faviconUrl !== undefined ? patch.faviconUrl : currentTab.faviconUrl;
  const nextTitle =
    patch.title !== undefined && patch.title.trim().length > 0
      ? patch.title
      : currentTab.item.title;

  let nextItem: PreviewItem = currentTab.item;
  if (currentTab.item.kind === 'webview') {
    const nextUrl =
      patch.url !== undefined ? patch.url : currentTab.item.url;
    if (
      nextTitle !== currentTab.item.title ||
      nextUrl !== currentTab.item.url
    ) {
      nextItem = {
        ...currentTab.item,
        title: nextTitle,
        url: nextUrl,
      };
    }
  } else if (nextTitle !== currentTab.item.title) {
    nextItem = {
      ...currentTab.item,
      title: nextTitle,
    };
  }

  if (nextItem === currentTab.item && nextFaviconUrl === currentTab.faviconUrl) {
    return panel;
  }

  const nextTab: PreviewTab = {
    ...currentTab,
    item: nextItem,
    faviconUrl: nextFaviconUrl,
  };
  const nextTabs = panel.tabs.map((tab, tabIndex) =>
    tabIndex === index ? nextTab : tab
  );

  return {
    ...panel,
    tabs: nextTabs,
  };
}

const DEFAULT_PREVIEW_CONTEXT: PreviewContextValue = {
  scopeId: DEFAULT_SCOPE_ID,
  isOpen: false,
  tabs: [],
  activeTabId: null,
  activeTab: null,
  activeItem: null,
  openPreview: () => '',
  closePreview: () => undefined,
  selectTab: () => undefined,
  closeTab: () => undefined,
  openNewBrowserTab: () => '',
  togglePanel: () => undefined,
  closePanel: () => undefined,
  updateTabMeta: () => undefined,
};

const PreviewProviderPresenceContext = createContext<boolean>(false);

export const PreviewContext = createContext<PreviewContextValue>(
  DEFAULT_PREVIEW_CONTEXT
);

export interface PreviewProviderProps {
  readonly scopeId?: string;
  readonly initialItem?: PreviewItem | null;
  readonly isOpen?: boolean;
  readonly tabs?: readonly PreviewTab[];
  readonly activeTabId?: string | null;
  readonly activeItem?: PreviewItem | null;
  readonly openPreview?: (
    item: PreviewItem,
    options?: OpenPreviewOptions
  ) => string | void;
  readonly closePreview?: () => void;
  readonly selectTab?: (tabId: string) => void;
  readonly closeTab?: (tabId: string) => void;
  readonly openNewBrowserTab?: (
    url?: string,
    options?: OpenPreviewOptions
  ) => string | void;
  readonly togglePanel?: () => void;
  readonly closePanel?: () => void;
  readonly updateTabMeta?: (tabId: string, patch: PreviewTabMetaPatch) => void;
  readonly children: ReactNode;
}

function createInitialPanelState(
  scopeId: string,
  initialItem: PreviewItem | null
): ScopeSidePanelState {
  if (!initialItem) {
    return EMPTY_SCOPE_SIDE_PANEL;
  }
  const initialTab: PreviewTab = {
    id: initialItem.id || 'tab-initial',
    scopeId,
    item: initialItem,
    createdAt: Date.now(),
  };
  return {
    isOpen: true,
    width: DEFAULT_SIDE_PANEL_WIDTH,
    activeTabId: initialTab.id,
    tabs: [initialTab],
  };
}

export function PreviewProvider({
  scopeId = DEFAULT_SCOPE_ID,
  initialItem = null,
  isOpen: isOpenProp,
  tabs: tabsProp,
  activeTabId: activeTabIdProp,
  activeItem: activeItemProp,
  openPreview: openPreviewProp,
  closePreview: closePreviewProp,
  selectTab: selectTabProp,
  closeTab: closeTabProp,
  openNewBrowserTab: openNewBrowserTabProp,
  togglePanel: togglePanelProp,
  closePanel: closePanelProp,
  updateTabMeta: updateTabMetaProp,
  children,
}: PreviewProviderProps) {
  const [internalPanel, setInternalPanel] = useState<ScopeSidePanelState>(() =>
    createInitialPanelState(scopeId, initialItem)
  );
  const internalPanelRef = useRef<ScopeSidePanelState>(internalPanel);
  const tabCounterRef = useRef<number>(0);

  const nextWebTabId = useCallback(() => {
    tabCounterRef.current += 1;
    return `tab-web-${tabCounterRef.current}`;
  }, []);

  const commitInternalPanel = useCallback((nextPanel: ScopeSidePanelState) => {
    internalPanelRef.current = nextPanel;
    setInternalPanel(nextPanel);
  }, []);

  const legacySingleTab = useMemo<PreviewTab | null>(() => {
    if (tabsProp !== undefined || activeItemProp === undefined || !activeItemProp) {
      return null;
    }
    return {
      id: activeItemProp.id || 'tab-active',
      scopeId,
      item: activeItemProp,
      createdAt: 0,
    };
  }, [tabsProp, activeItemProp, scopeId]);

  const tabs = useMemo<readonly PreviewTab[]>(
    () =>
      tabsProp !== undefined
        ? tabsProp
        : activeItemProp !== undefined
          ? legacySingleTab
            ? [legacySingleTab]
            : []
          : internalPanel.tabs,
    [tabsProp, activeItemProp, legacySingleTab, internalPanel.tabs]
  );

  const activeTabId: string | null =
    tabsProp !== undefined
      ? activeTabIdProp !== undefined
        ? activeTabIdProp
        : (tabs[0]?.id ?? null)
      : activeItemProp !== undefined
        ? (legacySingleTab?.id ?? null)
        : internalPanel.activeTabId;

  const activeTab: PreviewTab | null = useMemo(() => {
    if (!activeTabId) {
      return null;
    }
    return tabs.find((tab) => tab.id === activeTabId) ?? null;
  }, [tabs, activeTabId]);

  const isOpen: boolean =
    isOpenProp !== undefined
      ? isOpenProp
      : tabsProp !== undefined
        ? activeTab !== null
        : activeItemProp !== undefined
          ? activeItemProp !== null
          : internalPanel.isOpen;

  const activeItem: PreviewItem | null =
    activeItemProp !== undefined
      ? isOpen
        ? activeItemProp
        : null
      : isOpen
        ? (activeTab?.item ?? null)
        : null;

  const openPreview = useCallback(
    (item: PreviewItem, options?: OpenPreviewOptions): string => {
      if (openPreviewProp) {
        const result =
          options !== undefined
            ? openPreviewProp(item, options)
            : openPreviewProp(item);
        return typeof result === 'string' ? result : item.id;
      }
      const { nextPanel, tabId } = openPreviewInScopePanel(
        internalPanelRef.current,
        scopeId,
        item,
        options,
        nextWebTabId
      );
      commitInternalPanel(nextPanel);
      return tabId;
    },
    [openPreviewProp, scopeId, nextWebTabId, commitInternalPanel]
  );

  const openNewBrowserTab = useCallback(
    (url = '', options?: OpenPreviewOptions): string => {
      if (openNewBrowserTabProp) {
        const result =
          options !== undefined
            ? openNewBrowserTabProp(url, options)
            : openNewBrowserTabProp(url);
        return typeof result === 'string' ? result : '';
      }
      const { nextPanel, tabId } = openNewBrowserTabInScopePanel(
        internalPanelRef.current,
        scopeId,
        url,
        options,
        nextWebTabId
      );
      commitInternalPanel(nextPanel);
      return tabId;
    },
    [openNewBrowserTabProp, scopeId, nextWebTabId, commitInternalPanel]
  );

  const selectTab = useCallback(
    (tabId: string) => {
      if (selectTabProp) {
        selectTabProp(tabId);
        return;
      }
      commitInternalPanel(selectTabInScopePanel(internalPanelRef.current, tabId));
    },
    [selectTabProp, commitInternalPanel]
  );

  const closeTab = useCallback(
    (tabId: string) => {
      if (closeTabProp) {
        closeTabProp(tabId);
        return;
      }
      const { nextPanel } = closeTabInScopePanel(internalPanelRef.current, tabId);
      commitInternalPanel(nextPanel);
    },
    [closeTabProp, commitInternalPanel]
  );

  const closePanel = useCallback(() => {
    if (closePanelProp) {
      closePanelProp();
      return;
    }
    if (closePreviewProp) {
      closePreviewProp();
      return;
    }
    commitInternalPanel(closeScopePanel(internalPanelRef.current));
  }, [closePanelProp, closePreviewProp, commitInternalPanel]);

  const togglePanel = useCallback(() => {
    if (togglePanelProp) {
      togglePanelProp();
      return;
    }
    const current = internalPanelRef.current;
    if (current.isOpen) {
      commitInternalPanel(closeScopePanel(current));
      return;
    }
    if (current.tabs.length > 0) {
      commitInternalPanel({
        ...current,
        isOpen: true,
        activeTabId: current.activeTabId ?? current.tabs[0].id,
      });
      return;
    }
    const { nextPanel } = openNewBrowserTabInScopePanel(
      current,
      scopeId,
      '',
      undefined,
      nextWebTabId
    );
    commitInternalPanel(nextPanel);
  }, [togglePanelProp, scopeId, nextWebTabId, commitInternalPanel]);

  const updateTabMeta = useCallback(
    (tabId: string, patch: PreviewTabMetaPatch) => {
      if (updateTabMetaProp) {
        updateTabMetaProp(tabId, patch);
        return;
      }
      commitInternalPanel(
        updateTabMetaInScopePanel(internalPanelRef.current, tabId, patch)
      );
    },
    [updateTabMetaProp, commitInternalPanel]
  );

  const value = useMemo<PreviewContextValue>(
    () => ({
      scopeId,
      isOpen,
      tabs,
      activeTabId,
      activeTab,
      activeItem,
      openPreview,
      closePreview: closePanel,
      selectTab,
      closeTab,
      openNewBrowserTab,
      togglePanel,
      closePanel,
      updateTabMeta,
    }),
    [
      scopeId,
      isOpen,
      tabs,
      activeTabId,
      activeTab,
      activeItem,
      openPreview,
      closePanel,
      selectTab,
      closeTab,
      openNewBrowserTab,
      togglePanel,
      updateTabMeta,
    ]
  );

  return (
    <PreviewProviderPresenceContext.Provider value={true}>
      <PreviewContext.Provider value={value}>
        {children}
      </PreviewContext.Provider>
    </PreviewProviderPresenceContext.Provider>
  );
}

export function usePreview(): PreviewContextValue {
  return useContext(PreviewContext);
}

export function useHasPreviewProvider(): boolean {
  return useContext(PreviewProviderPresenceContext);
}
