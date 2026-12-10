import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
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
} from '@chatbot/chat-ui';
import { useContactsStore } from '@chatbot/contacts-data-access';
import { useGroupStore } from '@chatbot/group-data-access';
import { useIssueStore } from '@chatbot/issue-data-access';
import { useSettingsStore } from '@chatbot/settings-data-access';
import type { SettingsPage } from '@chatbot/settings-feature';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  isAgentSender,
  type AgentSender,
  type PendingQuoteRequest,
  type PreviewItem,
  type ScopeSidePanelState,
  type Sender,
} from '@chatbot/shared-util-domain';

export type MainPaneTab = 'messages' | 'knowledge' | 'schedules';
export type ActiveView = 'chats' | 'issues' | 'workspace' | 'find';

export const GLOBAL_SIDE_PANEL_SCOPE = 'global';
export { DEFAULT_SIDE_PANEL_WIDTH };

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

export interface QuoteRequestInput {
  readonly text: string;
  readonly url?: string;
}

export interface PendingMentionRequest {
  readonly name: string;
  readonly nonce: number;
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

export type ActiveModal =
  | { readonly kind: 'none' }
  | { readonly kind: 'create-group' }
  | {
      readonly kind: 'pairing';
      readonly initialMode: 'own-list' | 'pick';
      readonly initialPlatformId: string | null;
      readonly attachToGroup: boolean;
    }
  | { readonly kind: 'invite-others' }
  | { readonly kind: 'agent-settings'; readonly agentId: string }
  | { readonly kind: 'agent-card'; readonly agentId: string }
  | { readonly kind: 'agent-wake'; readonly agentId: string }
  | { readonly kind: 'member-profile'; readonly member: Sender }
  | { readonly kind: 'profile' }
  | { readonly kind: 'settings'; readonly initialPage?: SettingsPage };

const NO_MODAL: ActiveModal = { kind: 'none' };

export function useWorkspaceUiState(activeGroupId: string | null) {
  const activeScopeId = resolveSidePanelScopeId(activeGroupId);

  const [activeView, setActiveView] = useState<ActiveView>('chats');
  const [selectedIdentityId, setSelectedIdentityId] = useState<'self' | string>(
    'self'
  );
  const [activePaneTab, setActivePaneTab] = useState<MainPaneTab>('messages');
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [membersDrawerOpen, setMembersDrawerOpen] = useState(false);
  const [sidePanelByScope, setSidePanelByScope] = useState<SidePanelByScope>(
    {}
  );
  const [addMembersAnchor, setAddMembersAnchor] = useState<DOMRect | null>(
    null
  );
  const [activeModal, setActiveModal] = useState<ActiveModal>(NO_MODAL);
  const [pendingMentionRequest, setPendingMentionRequest] =
    useState<PendingMentionRequest | null>(null);
  const [pendingQuoteRequest, setPendingQuoteRequest] =
    useState<PendingQuoteRequest | null>(null);

  const sidePanelByScopeRef = useRef<SidePanelByScope>(sidePanelByScope);
  const membersDrawerOpenRef = useRef<boolean>(membersDrawerOpen);
  const webTabCounterRef = useRef<number>(0);
  const quoteNonceRef = useRef<number>(0);

  const nextWebTabId = useCallback(() => {
    webTabCounterRef.current += 1;
    return `tab-web-${webTabCounterRef.current}`;
  }, []);

  const commitSidePanelByScope = useCallback((next: SidePanelByScope) => {
    sidePanelByScopeRef.current = next;
    setSidePanelByScope(next);
  }, []);

  const updateMembersDrawerOpen = useCallback((next: boolean) => {
    membersDrawerOpenRef.current = next;
    setMembersDrawerOpen(next);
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
        updateMembersDrawerOpen(false);
        setAddMembersAnchor(null);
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
    [
      activeScopeId,
      commitSidePanelByScope,
      nextWebTabId,
      updateMembersDrawerOpen,
    ]
  );

  const openNewBrowserTab = useCallback(
    (url = '', options?: WorkspaceOpenPreviewOptions): string => {
      const targetScope = options?.scopeId ?? activeScopeId;
      if (!options?.background) {
        updateMembersDrawerOpen(false);
        setAddMembersAnchor(null);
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
    [
      activeScopeId,
      commitSidePanelByScope,
      nextWebTabId,
      updateMembersDrawerOpen,
    ]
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
        updateMembersDrawerOpen(false);
        setAddMembersAnchor(null);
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
    [activeScopeId, commitSidePanelByScope, updateMembersDrawerOpen]
  );

  const selectTab = useCallback(
    (tabId: string) => {
      const prev = sidePanelByScopeRef.current;
      const current = getScopeSidePanelState(prev, activeScopeId);
      if (!current.tabs.some((tab) => tab.id === tabId)) {
        return;
      }
      updateMembersDrawerOpen(false);
      setAddMembersAnchor(null);
      const nextPanel = selectTabInScopePanel(current, tabId);
      if (nextPanel !== current) {
        commitSidePanelByScope({
          ...prev,
          [activeScopeId]: nextPanel,
        });
      }
    },
    [activeScopeId, commitSidePanelByScope, updateMembersDrawerOpen]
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
      updateMembersDrawerOpen(false);
      setAddMembersAnchor(null);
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
  }, [
    activeScopeId,
    closePanel,
    commitSidePanelByScope,
    openNewBrowserTab,
    updateMembersDrawerOpen,
  ]);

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
        !event.altKey &&
        !event.shiftKey &&
        event.key === ','
      ) {
        event.preventDefault();
        setActiveModal({ kind: 'settings' });
        return;
      }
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

  useEffect(() => {
    setAddMembersAnchor(null);
  }, [activeGroupId, activeView]);

  const closeModal = useCallback(() => setActiveModal(NO_MODAL), []);
  const openCreateGroup = useCallback(
    () => setActiveModal({ kind: 'create-group' }),
    []
  );
  const openPairingPick = useCallback(
    () =>
      setActiveModal({
        kind: 'pairing',
        initialMode: 'pick',
        initialPlatformId: null,
        attachToGroup: false,
      }),
    []
  );
  const openPairingOwnList = useCallback(
    () =>
      setActiveModal({
        kind: 'pairing',
        initialMode: 'own-list',
        initialPlatformId: null,
        attachToGroup: true,
      }),
    []
  );
  const openPairingForAgent = useCallback(
    (agent: AgentSender) =>
      setActiveModal({
        kind: 'pairing',
        initialMode: 'pick',
        initialPlatformId: agent.platform,
        attachToGroup: false,
      }),
    []
  );
  const openInviteOthers = useCallback(
    () => setActiveModal({ kind: 'invite-others' }),
    []
  );
  const openAgentSettings = useCallback(
    (agentId: string) => setActiveModal({ kind: 'agent-settings', agentId }),
    []
  );
  const openAgentCard = useCallback(
    (agentId: string) => setActiveModal({ kind: 'agent-card', agentId }),
    []
  );
  const openAgentWake = useCallback(
    (agentId: string) => setActiveModal({ kind: 'agent-wake', agentId }),
    []
  );
  const openMemberProfile = useCallback(
    (member: Sender) => setActiveModal({ kind: 'member-profile', member }),
    []
  );
  const openProfile = useCallback(() => setActiveModal({ kind: 'profile' }), []);
  const openSettings = useCallback(
    (initialPage?: SettingsPage) =>
      setActiveModal({ kind: 'settings', initialPage }),
    []
  );
  const dismissBanner = useCallback(() => setBannerDismissed(true), []);

  const openFindPeople = useCallback(() => {
    updateMembersDrawerOpen(false);
    setActiveView('find');
  }, [updateMembersDrawerOpen]);

  const openIssues = useCallback(() => {
    updateMembersDrawerOpen(false);
    setActiveView('issues');
  }, [updateMembersDrawerOpen]);

  const openWorkspace = useCallback(() => {
    updateMembersDrawerOpen(false);
    setActiveView('workspace');
  }, [updateMembersDrawerOpen]);

  const toggleMembersDrawer = useCallback(() => {
    setAddMembersAnchor(null);
    const next = !membersDrawerOpenRef.current;
    updateMembersDrawerOpen(next);
    if (next) {
      collapseScopePanel(activeScopeId);
      void getDesktopBridge().webView?.hideAll();
    }
  }, [activeScopeId, collapseScopePanel, updateMembersDrawerOpen]);

  const closeMembersDrawer = useCallback(
    () => updateMembersDrawerOpen(false),
    [updateMembersDrawerOpen]
  );

  const toggleAddMembersAnchor = useCallback(
    (rect: DOMRect) => setAddMembersAnchor((prev) => (prev ? null : rect)),
    []
  );
  const openAddMembersAnchor = useCallback(
    (rect: DOMRect) => setAddMembersAnchor(rect),
    []
  );
  const closeAddMembersAnchor = useCallback(
    () => setAddMembersAnchor(null),
    []
  );

  const requestMention = useCallback(
    (agent: AgentSender) => {
      setActivePaneTab('messages');
      updateMembersDrawerOpen(false);
      setPendingMentionRequest({ name: agent.name, nonce: Date.now() });
    },
    [updateMembersDrawerOpen]
  );
  const consumeMentionRequest = useCallback(
    () => setPendingMentionRequest(null),
    []
  );

  const requestQuote = useCallback(
    (input: QuoteRequestInput) => {
      const text = input.text.trim();
      if (!text) {
        return;
      }
      setActiveView('chats');
      setActivePaneTab('messages');
      updateMembersDrawerOpen(false);
      quoteNonceRef.current += 1;
      setPendingQuoteRequest({
        text,
        ...(input.url !== undefined ? { url: input.url } : {}),
        nonce: Date.now() + quoteNonceRef.current,
      });
    },
    [updateMembersDrawerOpen]
  );
  const consumeQuoteRequest = useCallback(
    () => setPendingQuoteRequest(null),
    []
  );

  const switchToSelf = useCallback(() => setSelectedIdentityId('self'), []);
  const resetToSelfChat = useCallback(() => {
    setSelectedIdentityId('self');
    setActivePaneTab('messages');
    updateMembersDrawerOpen(false);
    closePanel();
    setActiveView('chats');
  }, [closePanel, updateMembersDrawerOpen]);

  return {
    activeView,
    setActiveView,
    selectedIdentityId,
    setSelectedIdentityId,
    activePaneTab,
    setActivePaneTab,
    bannerDismissed,
    dismissBanner,
    membersDrawerOpen,
    toggleMembersDrawer,
    closeMembersDrawer,
    activeScopeId,
    activeSidePanel,
    sidePanelByScope,
    previewItem,
    openPreview,
    openNewBrowserTab,
    registerAgentBrowserTab,
    selectTab,
    closeTab,
    keepTabOpen,
    togglePinTab,
    reorderTabs,
    closeOtherTabs,
    selectNextTab,
    selectPreviousTab,
    closePanel,
    closePreview: closePanel,
    togglePanel,
    setSidePanelWidth,
    resetSidePanelWidth,
    updateTabMeta,
    destroyScopePanel,
    clearAllSidePanels,
    addMembersAnchor,
    toggleAddMembersAnchor,
    openAddMembersAnchor,
    closeAddMembersAnchor,
    activeModal,
    closeModal,
    openCreateGroup,
    openPairingPick,
    openPairingOwnList,
    openPairingForAgent,
    openInviteOthers,
    openAgentSettings,
    openAgentCard,
    openAgentWake,
    openMemberProfile,
    openProfile,
    openSettings,
    openIssues,
    openWorkspace,
    openFindPeople,
    pendingMentionRequest,
    requestMention,
    consumeMentionRequest,
    pendingQuoteRequest,
    requestQuote,
    consumeQuoteRequest,
    switchToSelf,
    resetToSelfChat,
  };
}

export type WorkspaceUiState = ReturnType<typeof useWorkspaceUiState>;

export function useWorkspaceView(selectedIdentityId: 'self' | string) {
  const currentUser = useSettingsStore((s) => s.currentUser);
  const settings = useSettingsStore((s) => s.settings);
  const workspaces = useSettingsStore((s) => s.workspaces);
  const activeWorkspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const workspaceMembers = useSettingsStore((s) => s.workspaceMembers);
  const availableAgents = useAgentStore((s) => s.availableAgents);
  const pendingContactsCount = useContactsStore(
    (s) => s.friendRequests.length + s.groupInvitations.length
  );
  const groups = useGroupStore((s) => s.groups);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const issues = useIssueStore((s) => s.issues);
  const issueStatuses = useIssueStore((s) => s.statuses);

  const derived = useMemo(() => {
    const activeGroup = groups.find((group) => group.id === activeGroupId) ?? null;
    const activeWorkspace =
      workspaces.find((ws) => ws.id === activeWorkspaceId) ??
      workspaces[0] ??
      null;
    const closedStatusKeys = new Set(
      issueStatuses
        .filter((st) => st.category === 'done' || st.category === 'closed')
        .map((st) => st.key)
    );
    const openIssuesCount = issues.filter(
      (issue) => !closedStatusKeys.has(issue.status)
    ).length;
    const boundIssue = activeGroup
      ? ((activeGroup.issueId
          ? issues.find((issue) => issue.id === activeGroup.issueId)
          : issues.find((issue) => issue.groupId === activeGroup.id)) ?? null)
      : null;
    const ownAgents = availableAgents.filter(
      (agent) =>
        !currentUser || !agent.ownerId || agent.ownerId === currentUser.id
    );
    const ownAgentIds = ownAgents.map((agent) => agent.id);
    const thinkingIds = new Set<string>();
    for (const group of groups) {
      for (const member of group.members) {
        if (member.kind === 'agent' && member.wakeState === 'thinking') thinkingIds.add(member.id);
      }
    }
    const railAgents = ownAgents.map((agent) => ({
      ...agent,
      wakeState: thinkingIds.has(agent.id) ? 'thinking' : agent.wakeState,
    }));
    const teamWorkspaces = workspaces.filter((ws) => ws.kind !== 'personal');
    const teamWorkspaceNamesById: Record<string, string> = {};
    if (teamWorkspaces.length > 1) {
      for (const ws of teamWorkspaces) {
        teamWorkspaceNamesById[ws.id] = ws.name;
      }
    }
    const selectedRailAgent =
      selectedIdentityId === 'self'
        ? null
        : (railAgents.find((agent) => agent.id === selectedIdentityId) ?? null);
    const activeAgents = (activeGroup?.members ?? []).filter(isAgentSender);
    const activeHumans = (activeGroup?.members ?? []).filter((m) => m.kind === 'human');
    const isViewingDirectWithSelf = Boolean(
      selectedRailAgent &&
        activeGroup?.isDirect &&
        currentUser &&
        activeGroup.members.some((m) => m.kind === 'human' && (m.id === currentUser.id || Boolean(m.isSelf))) &&
        activeGroup.members.some((m) => m.id === selectedRailAgent.id)
    );
    let directPartner: Sender | null = null;
    if (activeGroup?.isDirect) {
      directPartner = selectedRailAgent
        ? isViewingDirectWithSelf && currentUser
          ? currentUser
          : (activeGroup.members.find((m) => m.id !== selectedRailAgent.id) ?? activeGroup.members[0] ?? null)
        : (activeGroup.members.find((m) => !(m.kind === 'human' && m.isSelf)) ?? activeGroup.members[0] ?? null);
    }
    const chatHeaderTitle = isViewingDirectWithSelf ? '你' : (activeGroup?.name ?? '多 Agent 协作空间');

    return {
      activeGroup,
      activeWorkspace,
      openIssuesCount,
      boundIssue,
      ownAgentIds,
      railAgents,
      teamWorkspaceNamesById,
      selectedRailAgent,
      activeAgents,
      activeHumans,
      directPartner,
      chatHeaderTitle,
    };
  }, [
    groups,
    activeGroupId,
    workspaces,
    activeWorkspaceId,
    issues,
    issueStatuses,
    availableAgents,
    currentUser,
    selectedIdentityId,
  ]);

  return {
    currentUser,
    settings,
    workspaces,
    activeWorkspaceId,
    workspaceMembers,
    availableAgents,
    pendingContactsCount,
    groups,
    activeGroupId,
    issues,
    issueStatuses,
    avatarTheme: settings.avatarTheme,
    ...derived,
  };
}
