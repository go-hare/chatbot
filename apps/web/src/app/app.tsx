import { useEffect } from 'react';
import { ChatWorkspace, useChatStore } from '@chatbot/feature-chat';
import { ContactsPanel } from '@chatbot/feature-contacts';
import { FindPeopleView, type FindMatchCard } from '@chatbot/feature-discover';
import { GroupMembersPanel, GroupSidebar, IdentityRail } from '@chatbot/feature-group';
import { KnowledgeBaseView } from '@chatbot/feature-knowledge';
import type { AgentSender } from '@chatbot/shared-domain';
import { AvatarThemeProvider, PACHAT_TOKENS } from '@chatbot/ui';
import { AnimatePresence, motion } from 'framer-motion';
import { ChatHeader } from './chat-header';
import { OnboardingBanner } from './onboarding-banner';
import { useWorkspaceUiState, useWorkspaceView } from './use-workspace-ui-state';
import { WorkspaceModals } from './workspace-modals';

export function App() {
  const activeGroupId = useChatStore((s) => s.activeGroupId);
  const ui = useWorkspaceUiState(activeGroupId);
  const view = useWorkspaceView(ui.selectedIdentityId);
  const { activeGroup } = view;
  const store = () => useChatStore.getState();

  useEffect(() => {
    void useChatStore.getState().initialize();
  }, []);

  const handleSelectIdentity = (id: 'self' | string) => {
    ui.setActiveView('chats');
    ui.setSelectedIdentityId(id);
    if (id === 'self' || view.activeGroup?.members.some((m) => m.id === id)) return;
    const match = view.groups.find((g) => g.members.some((m) => m.id === id));
    if (match) void store().selectGroup(match.id);
  };

  const handleStartMatchGroup = async (match: FindMatchCard, selectedAgent: AgentSender) => {
    await store().createGroup({
      name: match.suggestedGroupName,
      topic: `${match.personName} · ${match.summary}`,
      agentIds: Array.from(new Set([selectedAgent.id, match.agent.id])),
    });
    ui.resetToSelfChat();
  };

  const handleRespondGroupInvitation = async (invitationId: string, action: 'accept' | 'ignore') => {
    await store().respondGroupInvitation(invitationId, action);
    if (action === 'accept') {
      ui.setSelectedIdentityId('self');
      ui.setActivePaneTab('messages');
      ui.setActiveView('chats');
    }
  };

  const closeAndMutateGroup = (mutate: (groupId: string) => void) => {
    if (!view.activeGroup) return;
    ui.closeMembersDrawer();
    ui.closeAddMembersAnchor();
    mutate(view.activeGroup.id);
  };

  const onboardingBanner =
    !ui.bannerDismissed && view.activeGroup && view.selectedRailAgent === null ? (
      <OnboardingBanner availableAgents={view.availableAgents} onOpenPairing={ui.openPairingPick} onDismiss={ui.dismissBanner} />
    ) : null;

  return (
    <AvatarThemeProvider value={view.avatarTheme}>
      <div
        data-find={ui.activeView === 'find' ? '' : undefined}
        className="flex h-screen w-screen overflow-hidden bg-white text-[#141414] select-none"
      >
        <IdentityRail
          currentUser={view.currentUser}
          agents={view.railAgents}
          selectedIdentityId={ui.selectedIdentityId}
          isFindActive={ui.activeView === 'find'}
          onSelectIdentity={handleSelectIdentity}
          onOpenPairingModal={ui.openPairingPick}
          onOpenFindPeople={ui.openFindPeople}
          onOpenProfile={ui.openProfile}
          onOpenSettings={ui.openSettings}
        />

        {ui.activeView === 'find' ? (
          <FindPeopleView availableAgents={view.availableAgents} onStartMatchGroup={handleStartMatchGroup} onOpenPairingModal={ui.openPairingPick} />
        ) : (
          <>
            <GroupSidebar
              currentUser={view.currentUser}
              selectedAgent={view.selectedRailAgent}
              groups={view.groups}
              activeGroupId={view.activeGroupId}
              pendingContactsCount={view.friendRequests.length + view.groupInvitations.length}
              contactsSlot={
                <ContactsPanel
                  currentUser={view.currentUser}
                  selectedAgent={view.selectedRailAgent}
                  ownAgents={view.railAgents}
                  friendRequests={view.friendRequests}
                  groupInvitations={view.groupInvitations}
                  friendsByMemberId={view.friendsByMemberId}
                  onAddFriend={ui.openInviteOthers}
                  onRespondFriendRequest={(id, action) => store().respondFriendRequest(id, action)}
                  onRespondGroupInvitation={(id, action) => void handleRespondGroupInvitation(id, action)}
                  onSelectSender={ui.openMemberProfile}
                />
              }
              onSelectGroup={(groupId) => {
                ui.setActivePaneTab('messages');
                ui.closeMembersDrawer();
                void store().selectGroup(groupId);
              }}
              onOpenCreateGroup={ui.openCreateGroup}
              onOpenProfile={ui.openProfile}
              onOpenAgentSettings={(agent) => ui.openAgentSettings(agent.id)}
            />

            <main className="flex min-w-0 flex-1 flex-col bg-white select-text">
              <ChatHeader
                activeGroup={view.activeGroup}
                title={view.chatHeaderTitle}
                directPartner={view.directPartner}
                humansCount={view.activeHumans.length}
                agentsCount={view.activeAgents.length}
                activePaneTab={ui.activePaneTab}
                addMembersOpen={ui.addMembersAnchor !== null}
                membersDrawerOpen={ui.membersDrawerOpen}
                onSelectDirectPartner={ui.openMemberProfile}
                onToggleMembersDrawer={ui.toggleMembersDrawer}
                onToggleAddMembers={ui.toggleAddMembersAnchor}
                onSelectPaneTab={ui.setActivePaneTab}
              />

              <div className="relative flex min-h-0 flex-1 overflow-hidden">
                <div className="relative flex min-w-0 flex-1 flex-col">
                  {ui.activePaneTab === 'knowledge' && activeGroup ? (
                    <KnowledgeBaseView
                      group={activeGroup}
                      files={view.activeKnowledgeFiles}
                      onUploadFiles={(files) => store().uploadKnowledgeFiles(activeGroup.id, files)}
                      onDeleteFile={(fileId) => store().deleteKnowledgeFile(activeGroup.id, fileId)}
                    />
                  ) : (
                    <ChatWorkspace
                      viewingAgent={view.selectedRailAgent}
                      onSwitchToSelf={ui.switchToSelf}
                      topBannerSlot={onboardingBanner}
                      pendingMentionRequest={ui.pendingMentionRequest}
                      onConsumeMentionRequest={ui.consumeMentionRequest}
                      onSelectSender={ui.openMemberProfile}
                    />
                  )}
                </div>

                <AnimatePresence initial={false}>
                  {ui.membersDrawerOpen && activeGroup ? (
                    <>
                      <div key="members-backdrop" onPointerDown={ui.closeMembersDrawer} onClick={ui.closeMembersDrawer} className="absolute inset-0 z-20 bg-transparent" />
                      <motion.div
                        key="members-drawer"
                        initial={{ x: '100%' }}
                        animate={{ x: 0 }}
                        exit={{ x: '100%' }}
                        transition={{ duration: 0.24, ease: PACHAT_TOKENS.easing }}
                        className="absolute top-0 right-0 bottom-0 z-30 h-full"
                      >
                        <GroupMembersPanel
                          group={activeGroup}
                          ownAgentIds={view.ownAgentIds}
                          onClose={ui.closeMembersDrawer}
                          onMentionAgent={ui.requestMention}
                          onOpenAddMembers={ui.openAddMembersAnchor}
                          onOpenWakeSettings={(agent) => ui.openAgentWake(agent.id)}
                          onSelectSender={ui.openMemberProfile}
                          onUpdateGroupSettings={(patch) => store().updateGroupSettings(activeGroup.id, patch)}
                          onRemoveMember={(id) => store().removeMemberFromGroup(activeGroup.id, id)}
                          onTransferOwner={(id) => store().transferGroupOwner(activeGroup.id, id)}
                          onLeaveGroup={() => closeAndMutateGroup((id) => store().leaveGroup(id))}
                          onDissolveGroup={() => closeAndMutateGroup((id) => store().dissolveGroup(id))}
                        />
                      </motion.div>
                    </>
                  ) : null}
                </AnimatePresence>
              </div>
            </main>
          </>
        )}

        <WorkspaceModals ui={ui} activeGroup={view.activeGroup} railAgents={view.railAgents} activeAgents={view.activeAgents} />
      </div>
    </AvatarThemeProvider>
  );
}
