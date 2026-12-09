import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import { useContactsStore } from '@chatbot/contacts-data-access';
import { useGroupStore } from '@chatbot/group-data-access';
import { useKnowledgeStore } from '@chatbot/knowledge-data-access';
import { useSettingsStore } from '@chatbot/settings-data-access';
import { isAgentSender, type AgentSender, type Sender } from '@chatbot/shared-util-domain';

export type MainPaneTab = 'messages' | 'knowledge';
export type ActiveView = 'chats' | 'find';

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
    }
  | { readonly kind: 'invite-others' }
  | { readonly kind: 'agent-settings'; readonly agentId: string }
  | { readonly kind: 'agent-card'; readonly agentId: string }
  | { readonly kind: 'agent-wake'; readonly agentId: string }
  | { readonly kind: 'member-profile'; readonly member: Sender }
  | { readonly kind: 'profile' }
  | { readonly kind: 'settings' };

const NO_MODAL: ActiveModal = { kind: 'none' };

export function useWorkspaceUiState(activeGroupId: string | null) {
  const [activeView, setActiveView] = useState<ActiveView>('chats');
  const [selectedIdentityId, setSelectedIdentityId] = useState<'self' | string>('self');
  const [activePaneTab, setActivePaneTab] = useState<MainPaneTab>('messages');
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [membersDrawerOpen, setMembersDrawerOpen] = useState(false);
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
    () => setActiveModal({ kind: 'pairing', initialMode: 'pick', initialPlatformId: null }),
    []
  );
  const openPairingOwnList = useCallback(
    () => setActiveModal({ kind: 'pairing', initialMode: 'own-list', initialPlatformId: null }),
    []
  );
  const openPairingForAgent = useCallback(
    (agent: AgentSender) =>
      setActiveModal({ kind: 'pairing', initialMode: 'pick', initialPlatformId: agent.platform }),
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
  const openSettings = useCallback(() => setActiveModal({ kind: 'settings' }), []);
  const dismissBanner = useCallback(() => setBannerDismissed(true), []);
  const openFindPeople = useCallback(() => {
    setMembersDrawerOpen(false);
    setActiveView('find');
  }, []);
  const toggleMembersDrawer = useCallback(() => {
    setAddMembersAnchor(null);
    setMembersDrawerOpen((prev) => !prev);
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
  const availableAgents = useAgentStore((s) => s.availableAgents);
  const friendRequests = useContactsStore((s) => s.friendRequests);
  const groupInvitations = useContactsStore((s) => s.groupInvitations);
  const friendsByMemberId = useContactsStore((s) => s.friendsByMemberId);
  const groups = useGroupStore((s) => s.groups);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const knowledgeFilesByGroup = useKnowledgeStore((s) => s.knowledgeFilesByGroup);

  const derived = useMemo(() => {
    const activeGroup = groups.find((group) => group.id === activeGroupId) ?? null;
    const activeKnowledgeFiles = activeGroupId ? (knowledgeFilesByGroup[activeGroupId] ?? []) : [];
    const ownAgentIds = availableAgents.map((agent) => agent.id);
    const thinkingIds = new Set<string>();
    for (const group of groups) {
      for (const member of group.members) {
        if (member.kind === 'agent' && member.wakeState === 'thinking') thinkingIds.add(member.id);
      }
    }
    const railAgents = availableAgents.map((agent) => ({
      ...agent,
      wakeState: thinkingIds.has(agent.id) ? 'thinking' : agent.wakeState,
    }));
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
      activeKnowledgeFiles,
      ownAgentIds,
      railAgents,
      selectedRailAgent,
      activeAgents,
      activeHumans,
      directPartner,
      chatHeaderTitle,
    };
  }, [groups, activeGroupId, knowledgeFilesByGroup, availableAgents, currentUser, selectedIdentityId]);

  return {
    currentUser,
    settings,
    availableAgents,
    friendRequests,
    groupInvitations,
    friendsByMemberId,
    groups,
    activeGroupId,
    avatarTheme: settings.avatarTheme,
    ...derived,
  };
}
