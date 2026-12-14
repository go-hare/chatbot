import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import {
  DEFAULT_SIDE_PANEL_WIDTH,
  GLOBAL_SIDE_PANEL_SCOPE,
  getScopeSidePanelState,
  resolveSidePanelScopeId,
  useSidePanelState,
  type MainPaneTab,
  type RegisterAgentBrowserTabInput,
  type SidePanelByScope,
  type WorkspaceOpenPreviewOptions,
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
  type Sender,
} from '@chatbot/shared-util-domain';

export type ActiveView = 'chats' | 'issues' | 'workspace' | 'find';

export {
  DEFAULT_SIDE_PANEL_WIDTH,
  GLOBAL_SIDE_PANEL_SCOPE,
  getScopeSidePanelState,
  resolveSidePanelScopeId,
  type MainPaneTab,
  type RegisterAgentBrowserTabInput,
  type SidePanelByScope,
  type WorkspaceOpenPreviewOptions,
};

export interface QuoteRequestInput {
  readonly text: string;
  readonly url?: string;
}

export interface PendingMentionRequest {
  readonly name: string;
  readonly nonce: number;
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
  | { readonly kind: 'add-friend'; readonly forMember: Sender | null }
  | { readonly kind: 'agent-settings'; readonly agentId: string }
  | { readonly kind: 'agent-card'; readonly agentId: string }
  | { readonly kind: 'agent-wake'; readonly agentId: string }
  | { readonly kind: 'member-profile'; readonly member: Sender }
  | { readonly kind: 'profile' }
  | { readonly kind: 'settings'; readonly initialPage?: SettingsPage };

const NO_MODAL: ActiveModal = { kind: 'none' };

export function getOnboardingBannerDismissKey(userId: string | null): string {
  return userId
    ? `chatbot:onboarding-banner-dismissed:${userId}`
    : 'chatbot:onboarding-banner-dismissed:anon';
}

function readOnboardingBannerDismissed(userId: string | null): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return (
      window.localStorage.getItem(getOnboardingBannerDismissKey(userId)) === '1'
    );
  } catch {
    return false;
  }
}

function writeOnboardingBannerDismissed(userId: string | null): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(getOnboardingBannerDismissKey(userId), '1');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function useWorkspaceUiState(activeGroupId: string | null) {
  const activeScopeId = resolveSidePanelScopeId(activeGroupId);
  const currentUserId = useSettingsStore((s) => s.currentUser?.id ?? null);

  const [activeView, setActiveView] = useState<ActiveView>('chats');
  const [selectedIdentityId, setSelectedIdentityId] = useState<'self' | string>(
    'self'
  );
  const [activePaneTab, setActivePaneTab] = useState<MainPaneTab>('messages');
  const [bannerDismissState, setBannerDismissState] = useState<{
    readonly userId: string | null;
    readonly dismissed: boolean;
  }>(() => ({
    userId: currentUserId,
    dismissed: readOnboardingBannerDismissed(currentUserId),
  }));
  const bannerDismissed =
    bannerDismissState.userId === currentUserId
      ? bannerDismissState.dismissed
      : readOnboardingBannerDismissed(currentUserId);
  const [membersDrawerOpen, setMembersDrawerOpen] = useState(false);
  const [addMembersAnchor, setAddMembersAnchor] = useState<DOMRect | null>(
    null
  );
  const [activeModal, setActiveModal] = useState<ActiveModal>(NO_MODAL);
  const [pendingMentionRequest, setPendingMentionRequest] =
    useState<PendingMentionRequest | null>(null);
  const [pendingQuoteRequest, setPendingQuoteRequest] =
    useState<PendingQuoteRequest | null>(null);

  const membersDrawerOpenRef = useRef<boolean>(membersDrawerOpen);
  const quoteNonceRef = useRef<number>(0);

  const updateMembersDrawerOpen = useCallback((next: boolean) => {
    membersDrawerOpenRef.current = next;
    setMembersDrawerOpen(next);
  }, []);

  const sidePanel = useSidePanelState({
    activeScopeId,
    onBeforeOpenPanel: () => {
      updateMembersDrawerOpen(false);
      setAddMembersAnchor(null);
    },
  });

  const { collapseScopePanel, closePanel } = sidePanel;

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
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    setAddMembersAnchor(null);
  }, [activeGroupId, activeView]);

  useEffect(() => {
    setBannerDismissState({
      userId: currentUserId,
      dismissed: readOnboardingBannerDismissed(currentUserId),
    });
  }, [currentUserId]);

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
  const openInviteOthers = useCallback(
    () => setActiveModal({ kind: 'invite-others' }),
    []
  );
  const openAddFriend = useCallback(
    (forMember?: Sender | null) =>
      setActiveModal({ kind: 'add-friend', forMember: forMember ?? null }),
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
  const dismissBanner = useCallback(() => {
    writeOnboardingBannerDismissed(currentUserId);
    setBannerDismissState({ userId: currentUserId, dismissed: true });
  }, [currentUserId]);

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
    activeSidePanel: sidePanel.activeSidePanel,
    sidePanelByScope: sidePanel.sidePanelByScope,
    previewItem: sidePanel.previewItem,
    openPreview: sidePanel.openPreview,
    openNewBrowserTab: sidePanel.openNewBrowserTab,
    registerAgentBrowserTab: sidePanel.registerAgentBrowserTab,
    selectTab: sidePanel.selectTab,
    closeTab: sidePanel.closeTab,
    keepTabOpen: sidePanel.keepTabOpen,
    togglePinTab: sidePanel.togglePinTab,
    reorderTabs: sidePanel.reorderTabs,
    closeOtherTabs: sidePanel.closeOtherTabs,
    selectNextTab: sidePanel.selectNextTab,
    selectPreviousTab: sidePanel.selectPreviousTab,
    closePanel,
    closePreview: closePanel,
    togglePanel: sidePanel.togglePanel,
    setSidePanelWidth: sidePanel.setSidePanelWidth,
    resetSidePanelWidth: sidePanel.resetSidePanelWidth,
    updateTabMeta: sidePanel.updateTabMeta,
    destroyScopePanel: sidePanel.destroyScopePanel,
    clearAllSidePanels: sidePanel.clearAllSidePanels,
    addMembersAnchor,
    toggleAddMembersAnchor,
    openAddMembersAnchor,
    closeAddMembersAnchor,
    activeModal,
    closeModal,
    openCreateGroup,
    openPairingPick,
    openPairingOwnList,
    openInviteOthers,
    openAddFriend,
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
    const activeAvailableAgents = availableAgents.filter(
      (agent) => !agent.archivedAt
    );
    const ownAgents = activeAvailableAgents.filter(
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
      availableAgents: activeAvailableAgents,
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
    pendingContactsCount,
    groups,
    activeGroupId,
    issues,
    issueStatuses,
    avatarTheme: settings.avatarTheme,
    ...derived,
  };
}
