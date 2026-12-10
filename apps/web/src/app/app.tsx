import { useEffect, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import { ChatWorkspace } from '@chatbot/chat-feature';
import { CanvasPreviewSidebar, PreviewProvider } from '@chatbot/chat-ui';
import { ContactsPanel } from '@chatbot/contacts-feature';
import { FindPeopleView, type FindMatchCard } from '@chatbot/discover-feature';
import { useGroupStore } from '@chatbot/group-data-access';
import {
  GroupMembersPanel,
  GroupSidebar,
  IdentityRail,
  WorkspaceDetailView,
} from '@chatbot/group-feature';
import { useIssueStore } from '@chatbot/issue-data-access';
import { IssueBoardView } from '@chatbot/issue-feature';
import { KnowledgeBaseView } from '@chatbot/knowledge-feature';
import { useSettingsStore } from '@chatbot/settings-data-access';
import { AuthView } from '@chatbot/settings-feature';
import { AvatarThemeProvider, PACHAT_TOKENS } from '@chatbot/shared-ui';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import type {
  AgentSender,
  HumanSender,
  UpdateWorkspaceInput,
} from '@chatbot/shared-util-domain';
import { AnimatePresence, motion } from 'framer-motion';
import { Loader2 } from 'lucide-react';
import {
  bootstrapAppTransport,
  completeAuthentication,
  logoutCurrentUser,
  refreshGlobalInbox,
  switchWorkspace,
} from './bootstrap-workspace';
import { ChatHeader } from './chat-header';
import { OnboardingBanner } from './onboarding-banner';
import { useWorkspaceUiState, useWorkspaceView } from './use-workspace-ui-state';
import { WorkspaceModals } from './workspace-modals';

export function App() {
  const authStatus = useSettingsStore((s) => s.authStatus);
  const initialized = useSettingsStore((s) => s.initialized);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const ui = useWorkspaceUiState(activeGroupId);
  const view = useWorkspaceView(ui.selectedIdentityId);
  const { activeGroup } = view;
  const desktopBridge = getDesktopBridge();
  const desktopCapabilities = desktopBridge.getCapabilities();
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    () => desktopCapabilities.isFullscreen ?? false
  );
  const showTrafficLightInset =
    desktopCapabilities.supportsTrafficLightInset && !isFullscreen;

  const { setActiveView, setActivePaneTab, closeMembersDrawer } = ui;

  useEffect(() => {
    void bootstrapAppTransport();
  }, []);

  useEffect(() => {
    const bridge = getDesktopBridge();
    setIsFullscreen(bridge.getCapabilities().isFullscreen ?? false);
    const unsubscribe = bridge.onWindowStateChange?.((windowState) => {
      setIsFullscreen(windowState.isFullscreen);
    });
    return () => {
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    const bridge = getDesktopBridge();
    const unsubscribe = bridge.onNotificationClick?.((groupId) => {
      setActiveView('chats');
      setActivePaneTab('messages');
      closeMembersDrawer();
      void useGroupStore.getState().selectGroup(groupId);
    });
    return () => {
      unsubscribe?.();
    };
  }, [setActiveView, setActivePaneTab, closeMembersDrawer]);

  const handleLogout = async () => {
    ui.closeModal();
    ui.closeAddMembersAnchor();
    ui.resetToSelfChat();
    await logoutCurrentUser();
  };

  const handleSelectIdentity = (id: 'self' | string) => {
    ui.setActiveView('chats');
    ui.setSelectedIdentityId(id);
    if (id === 'self' || view.activeGroup?.members.some((m) => m.id === id)) return;
    const match = view.groups.find((g) => g.members.some((m) => m.id === id));
    if (match) void useGroupStore.getState().selectGroup(match.id);
  };

  const handleStartMatchGroup = async (match: FindMatchCard, selectedAgent: AgentSender) => {
    await useGroupStore.getState().createGroup(
      {
        name: match.suggestedGroupName,
        topic: `${match.personName} · ${match.summary}`,
        agentIds: Array.from(new Set([selectedAgent.id, match.agent.id])),
      },
      useSettingsStore.getState().currentUser,
      useAgentStore.getState().availableAgents
    );
    ui.resetToSelfChat();
  };

  const handleOpenIssueChat = (groupId: string) => {
    ui.setActivePaneTab('messages');
    ui.closeMembersDrawer();
    ui.setActiveView('chats');
    void useGroupStore.getState().selectGroup(groupId);
  };

  const handleSwitchWorkspace = async (workspaceId: string) => {
    await switchWorkspace(workspaceId);
  };

  const handleOpenWorkspace = () => {
    if (view.activeWorkspace?.kind === 'personal') {
      const firstTeam = view.workspaces.find((ws) => ws.kind !== 'personal');
      if (firstTeam) {
        void switchWorkspace(firstTeam.id);
      }
    }
    ui.openWorkspace();
  };

  const handleCreateWorkspace = async (name: string, issuePrefix?: string) => {
    const created = await useSettingsStore
      .getState()
      .createWorkspace(name, undefined, issuePrefix);
    await switchWorkspace(created.id);
  };

  const handleUpdateWorkspace = async (
    workspaceId: string,
    patch: UpdateWorkspaceInput
  ) => {
    await useSettingsStore.getState().updateWorkspace(workspaceId, patch);
  };

  const handleCreateWorkspaceInvite = (workspaceId?: string) =>
    useSettingsStore.getState().createWorkspaceInvite(workspaceId);

  const handleJoinWorkspace = async (code: string) => {
    const joined = await useSettingsStore.getState().joinWorkspace(code);
    await switchWorkspace(joined.workspace.id);
    await refreshGlobalInbox();
    return joined;
  };

  const handleMountAgent = async (workspaceId: string, agentId: string) => {
    await useAgentStore.getState().mountAgentToWorkspace(workspaceId, agentId);
  };

  const handleUnmountAgent = async (workspaceId: string, agentId: string) => {
    await useAgentStore
      .getState()
      .unmountAgentFromWorkspace(workspaceId, agentId);
  };

  const handleSelectWorkspaceAgent = (agent: AgentSender) => {
    const isOwn =
      agent.ownerId && view.currentUser
        ? agent.ownerId === view.currentUser.id
        : view.ownAgentIds.includes(agent.id);
    if (isOwn) {
      ui.openAgentSettings(agent.id);
    } else {
      ui.openMemberProfile(agent);
    }
  };

  const handleSelectWorkspaceMember = (member: HumanSender) => {
    if (view.currentUser && member.id === view.currentUser.id) {
      ui.openProfile();
    } else {
      ui.openMemberProfile(member);
    }
  };

  const handleUpdateIssueStatus = async (issueId: string, statusKey: string) => {
    await useIssueStore.getState().updateIssue(issueId, { status: statusKey });
  };

  const handleGroupClosed = () => {
    ui.closeMembersDrawer();
    ui.closeAddMembersAnchor();
  };

  const handleAgentCreated = async () => {
    await refreshGlobalInbox();
  };

  const handleToggleWebView = () => {
    if (ui.previewItem?.kind === 'webview') {
      ui.closePreview();
      return;
    }
    ui.openPreview({
      kind: 'webview',
      id: 'webview-browser',
      title: '网页预览',
      url: '',
    });
  };

  const onboardingBanner =
    !ui.bannerDismissed && view.activeGroup && view.selectedRailAgent === null ? (
      <OnboardingBanner availableAgents={view.availableAgents} onOpenPairing={ui.openPairingPick} onDismiss={ui.dismissBanner} />
    ) : null;

  if (authStatus === 'checking' && !initialized) {
    return (
      <div
        role="status"
        aria-label="正在验证登录状态"
        className="flex h-screen w-screen items-center justify-center bg-surface text-ink"
      >
        <div className="flex items-center gap-2.5 text-ui text-ink-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>正在加载工作台...</span>
        </div>
      </div>
    );
  }

  if (authStatus === 'unauthenticated') {
    return <AuthView onAuthenticated={completeAuthentication} />;
  }

  return (
    <AvatarThemeProvider value={view.avatarTheme}>
      <PreviewProvider
        activeItem={ui.previewItem}
        openPreview={ui.openPreview}
        closePreview={ui.closePreview}
      >
        <div
          data-find={ui.activeView === 'find' ? '' : undefined}
          className="flex h-screen w-screen overflow-hidden bg-surface text-ink select-none"
        >
        <IdentityRail
          currentUser={view.currentUser}
          agents={view.railAgents}
          selectedIdentityId={ui.selectedIdentityId}
          isFindActive={ui.activeView === 'find'}
          isIssuesActive={ui.activeView === 'issues'}
          isWorkspaceActive={ui.activeView === 'workspace'}
          activeWorkspaceName={view.activeWorkspace?.name}
          openIssuesCount={view.openIssuesCount}
          topInsetForTrafficLights={showTrafficLightInset}
          onSelectIdentity={handleSelectIdentity}
          onOpenPairingModal={ui.openPairingPick}
          onOpenIssues={ui.openIssues}
          onOpenWorkspace={handleOpenWorkspace}
          onOpenFindPeople={ui.openFindPeople}
          onOpenProfile={ui.openProfile}
          onOpenSettings={() => ui.openSettings()}
        />

        {ui.activeView === 'find' ? (
          <FindPeopleView availableAgents={view.availableAgents} onStartMatchGroup={handleStartMatchGroup} onOpenPairingModal={ui.openPairingPick} />
        ) : ui.activeView === 'issues' ? (
          <IssueBoardView
            workspaceName={view.activeWorkspace?.name}
            workspaces={view.workspaces}
            activeWorkspaceId={view.activeWorkspaceId}
            currentUserId={view.currentUser?.id}
            members={view.workspaceMembers}
            availableAgents={view.availableAgents}
            filterAgentId={view.selectedRailAgent?.id ?? null}
            onSwitchWorkspace={handleSwitchWorkspace}
            onOpenIssueChat={handleOpenIssueChat}
          />
        ) : ui.activeView === 'workspace' ? (
          <WorkspaceDetailView
            currentUser={view.currentUser}
            workspaces={view.workspaces}
            activeWorkspaceId={view.activeWorkspaceId}
            members={view.workspaceMembers}
            agents={view.availableAgents}
            onSwitchWorkspace={handleSwitchWorkspace}
            onCreateWorkspace={handleCreateWorkspace}
            onUpdateWorkspace={handleUpdateWorkspace}
            onCreateInvite={handleCreateWorkspaceInvite}
            onJoinWorkspace={handleJoinWorkspace}
            onMountAgent={handleMountAgent}
            onUnmountAgent={handleUnmountAgent}
            onSelectAgent={handleSelectWorkspaceAgent}
            onSelectMember={handleSelectWorkspaceMember}
          />
        ) : (
          <>
            <GroupSidebar
              currentUser={view.currentUser}
              selectedAgent={view.selectedRailAgent}
              groups={view.groups}
              activeGroupId={view.activeGroupId}
              workspaceNamesById={view.teamWorkspaceNamesById}
              pendingContactsCount={view.pendingContactsCount}
              contactsSlot={
                <ContactsPanel
                  currentUser={view.currentUser}
                  selectedAgent={view.selectedRailAgent}
                  ownAgents={view.railAgents}
                  onAddFriend={ui.openInviteOthers}
                  onSelectSender={ui.openMemberProfile}
                  onGroupInvitationAccepted={ui.resetToSelfChat}
                />
              }
              onSelectGroup={(groupId) => {
                ui.setActivePaneTab('messages');
                ui.closeMembersDrawer();
                void useGroupStore.getState().selectGroup(groupId);
              }}
              onOpenCreateGroup={ui.openCreateGroup}
              onOpenProfile={ui.openProfile}
              onOpenAgentSettings={(agent) => ui.openAgentSettings(agent.id)}
            />

            <main className="relative flex min-w-0 flex-1 flex-col bg-surface select-text">
              <ChatHeader
                activeGroup={view.activeGroup}
                title={view.chatHeaderTitle}
                directPartner={view.directPartner}
                humansCount={view.activeHumans.length}
                agentsCount={view.activeAgents.length}
                activePaneTab={ui.activePaneTab}
                addMembersOpen={ui.addMembersAnchor !== null}
                membersDrawerOpen={ui.membersDrawerOpen}
                webViewOpen={ui.previewItem?.kind === 'webview'}
                boundIssue={view.boundIssue}
                issueStatuses={view.issueStatuses}
                onUpdateIssueStatus={handleUpdateIssueStatus}
                onOpenIssuesBoard={ui.openIssues}
                onToggleWebView={handleToggleWebView}
                onSelectDirectPartner={ui.openMemberProfile}
                onToggleMembersDrawer={ui.toggleMembersDrawer}
                onToggleAddMembers={ui.toggleAddMembersAnchor}
                onSelectPaneTab={ui.setActivePaneTab}
              />

              <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                {ui.activePaneTab === 'knowledge' && activeGroup ? (
                  <KnowledgeBaseView
                    group={activeGroup}
                    uploader={view.currentUser ?? undefined}
                    onPreviewFile={ui.openPreview}
                  />
                ) : (
                  <ChatWorkspace
                    activeGroup={view.activeGroup}
                    currentUser={view.currentUser}
                    settings={view.settings}
                    viewingAgent={view.selectedRailAgent}
                    onSwitchToSelf={ui.switchToSelf}
                    topBannerSlot={onboardingBanner}
                    pendingMentionRequest={ui.pendingMentionRequest}
                    onConsumeMentionRequest={ui.consumeMentionRequest}
                    onSelectSender={ui.openMemberProfile}
                  />
                )}
              </div>

              {ui.membersDrawerOpen && activeGroup ? (
                <div
                  key="members-backdrop"
                  onPointerDown={ui.closeMembersDrawer}
                  onClick={ui.closeMembersDrawer}
                  className="absolute inset-0 z-20 bg-transparent"
                />
              ) : null}
            </main>

            <AnimatePresence initial={false}>
              {ui.membersDrawerOpen && activeGroup ? (
                <motion.div
                  key="members-drawer"
                  initial={{ width: 0, opacity: 0 }}
                  animate={{ width: 300, opacity: 1 }}
                  exit={{ width: 0, opacity: 0 }}
                  transition={{ duration: 0.2, ease: PACHAT_TOKENS.easing }}
                  className="h-full shrink-0 overflow-hidden"
                >
                  <GroupMembersPanel
                    group={activeGroup}
                    ownAgentIds={view.ownAgentIds}
                    onClose={ui.closeMembersDrawer}
                    onMentionAgent={ui.requestMention}
                    onOpenAddMembers={ui.openAddMembersAnchor}
                    onOpenWakeSettings={(agent) => ui.openAgentWake(agent.id)}
                    onSelectSender={ui.openMemberProfile}
                    onGroupClosed={handleGroupClosed}
                  />
                </motion.div>
              ) : null}
            </AnimatePresence>

            <CanvasPreviewSidebar
              item={ui.previewItem}
              onClose={ui.closePreview}
            />
          </>
        )}

        <WorkspaceModals
          ui={ui}
          activeGroup={view.activeGroup}
          railAgents={view.railAgents}
          activeAgents={view.activeAgents}
          onAgentCreated={handleAgentCreated}
          onLogout={handleLogout}
        />
        </div>
      </PreviewProvider>
    </AvatarThemeProvider>
  );
}
