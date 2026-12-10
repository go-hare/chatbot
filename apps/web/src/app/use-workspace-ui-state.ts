import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import { useContactsStore } from '@chatbot/contacts-data-access';
import { useGroupStore } from '@chatbot/group-data-access';
import { useIssueStore } from '@chatbot/issue-data-access';
import { useSettingsStore } from '@chatbot/settings-data-access';
import type { SettingsPage } from '@chatbot/settings-feature';
import {
  isAgentSender,
  type AgentSender,
  type PreviewItem,
  type Sender,
} from '@chatbot/shared-util-domain';

export type MainPaneTab = 'messages' | 'knowledge';
export type ActiveView = 'chats' | 'issues' | 'workspace' | 'find';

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
  | { readonly kind: 'agent-settings'; readonly agentId: string }
  | { readonly kind: 'agent-card'; readonly agentId: string }
  | { readonly kind: 'agent-wake'; readonly agentId: string }
  | { readonly kind: 'member-profile'; readonly member: Sender }
  | { readonly kind: 'profile' }
  | { readonly kind: 'settings'; readonly initialPage?: SettingsPage };

const NO_MODAL: ActiveModal = { kind: 'none' };

export function useWorkspaceUiState(activeGroupId: string | null) {
  const [activeView, setActiveView] = useState<ActiveView>('chats');
  const [selectedIdentityId, setSelectedIdentityId] = useState<'self' | string>('self');
  const [activePaneTab, setActivePaneTab] = useState<MainPaneTab>('messages');
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [membersDrawerOpen, setMembersDrawerOpen] = useState(false);
  const [previewItem, setPreviewItem] = useState<PreviewItem | null>(null);
  const [addMembersAnchor, setAddMembersAnchor] = useState<DOMRect | null>(null);
  const [activeModal, setActiveModal] = useState<ActiveModal>(NO_MODAL);
  const [pendingMentionRequest, setPendingMentionRequest] =
    useState<PendingMentionRequest | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === ',') {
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

  const closeModal = useCallback(() => setActiveModal(NO_MODAL), []);
  const openCreateGroup = useCallback(() => setActiveModal({ kind: 'create-group' }), []);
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
  const openInviteOthers = useCallback(() => setActiveModal({ kind: 'invite-others' }), []);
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
  const openPreview = useCallback((item: PreviewItem) => {
    setMembersDrawerOpen(false);
    setAddMembersAnchor(null);
    setPreviewItem(item);
  }, []);
  const closePreview = useCallback(() => setPreviewItem(null), []);
  const openFindPeople = useCallback(() => {
    setMembersDrawerOpen(false);
    setPreviewItem(null);
    setActiveView('find');
  }, []);
  const openIssues = useCallback(() => {
    setMembersDrawerOpen(false);
    setPreviewItem(null);
    setActiveView('issues');
  }, []);
  const openWorkspace = useCallback(() => {
    setMembersDrawerOpen(false);
    setPreviewItem(null);
    setActiveView('workspace');
  }, []);
  const toggleMembersDrawer = useCallback(() => {
    setAddMembersAnchor(null);
    setMembersDrawerOpen((prev) => {
      const next = !prev;
      if (next) {
        setPreviewItem(null);
      }
      return next;
    });
  }, []);
  const closeMembersDrawer = useCallback(() => setMembersDrawerOpen(false), []);
  const toggleAddMembersAnchor = useCallback(
    (rect: DOMRect) => setAddMembersAnchor((prev) => (prev ? null : rect)),
    []
  );
  const openAddMembersAnchor = useCallback((rect: DOMRect) => setAddMembersAnchor(rect), []);
  const closeAddMembersAnchor = useCallback(() => setAddMembersAnchor(null), []);
  const requestMention = useCallback((agent: AgentSender) => {
    setActivePaneTab('messages');
    setMembersDrawerOpen(false);
    setPendingMentionRequest({ name: agent.name, nonce: Date.now() });
  }, []);
  const consumeMentionRequest = useCallback(() => setPendingMentionRequest(null), []);
  const switchToSelf = useCallback(() => setSelectedIdentityId('self'), []);
  const resetToSelfChat = useCallback(() => {
    setSelectedIdentityId('self');
    setActivePaneTab('messages');
    setMembersDrawerOpen(false);
    setPreviewItem(null);
    setActiveView('chats');
  }, []);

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
    previewItem,
    openPreview,
    closePreview,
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
