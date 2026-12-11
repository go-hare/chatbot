import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import { useMessageStore } from '@chatbot/chat-data-access';
import { ChatWorkspace } from '@chatbot/chat-feature';
import {
  AppUpdateButton,
  CanvasPreviewSidebar,
  ChatHeader,
  OnboardingBanner,
  PreviewProvider,
  extractSubagentChildParts,
  parseSubagentMeta,
  resolveSubagentFinalReport,
} from '@chatbot/chat-ui';
import { ContactsPanel } from '@chatbot/contacts-feature';
import { FindPeopleView, type FindMatchCard } from '@chatbot/discover-feature';
import { useGroupStore, useScheduleStore } from '@chatbot/group-data-access';
import {
  GroupMembersPanel,
  GroupSchedulesView,
  GroupSidebar,
  IdentityRail,
  WorkspaceDetailView,
} from '@chatbot/group-feature';
import { useIssueStore } from '@chatbot/issue-data-access';
import { IssueBoardView } from '@chatbot/issue-feature';
import { KnowledgeBaseView } from '@chatbot/knowledge-feature';
import {
  applyThemeToDocument,
  useSettingsStore,
} from '@chatbot/settings-data-access';
import { AuthView } from '@chatbot/settings-feature';
import { AvatarThemeProvider, CHATBOT_TOKENS, cn } from '@chatbot/shared-ui';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import type {
  AgentSender,
  ChatGroup,
  HumanSender,
  MessageContentPart,
  PreviewItem,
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
  syncActiveGroupReadIfVisible,
} from './bootstrap-workspace';
import { setChatTimelineVisible } from './notification-dispatcher';
import { useAppUpdater } from './use-app-updater';
import { useWorkspaceUiState, useWorkspaceView } from './use-workspace-ui-state';
import { WorkspaceModals } from './workspace-modals';

interface WorkspaceToastNotice {
  readonly id: number;
  readonly message: string;
  readonly tone: 'info' | 'error';
}

const TOAST_AUTO_DISMISS_MS = 2400;

export function parseScopeIdFromTabKey(tabKey: string): string | undefined {
  const colonIdx = tabKey.lastIndexOf(':');
  if (colonIdx <= 0) {
    return undefined;
  }
  const scopeId = tabKey.slice(0, colonIdx).trim();
  return scopeId.length > 0 ? scopeId : undefined;
}

export function App() {
  const authStatus = useSettingsStore((s) => s.authStatus);
  const initialized = useSettingsStore((s) => s.initialized);
  const theme = useSettingsStore((s) => s.settings.theme);

  useEffect(() => applyThemeToDocument(theme), [theme]);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const hiddenGroupIds = useGroupStore((s) => s.hiddenGroupIds);
  const manualUnreadGroupIds = useGroupStore((s) => s.manualUnreadGroupIds);
  const activeGroupSchedules = useScheduleStore((s) =>
    activeGroupId ? s.jobsByGroup[activeGroupId] : undefined
  );
  const enabledScheduleCount = activeGroupSchedules
    ? activeGroupSchedules.filter((job) => job.enabled).length
    : 0;
  const messagesByGroup = useMessageStore((s) => s.messagesByGroup);
  const updater = useAppUpdater();
  const hasActiveAgentTask = useMemo(
    () =>
      Object.values(messagesByGroup).some((messages) =>
        messages.some((message) => message.status === 'streaming')
      ),
    [messagesByGroup]
  );
  const ui = useWorkspaceUiState(activeGroupId);
  const view = useWorkspaceView(ui.selectedIdentityId);
  const { activeGroup } = view;
  const desktopBridge = getDesktopBridge();
  const desktopCapabilities = desktopBridge.getCapabilities();
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    () => desktopCapabilities.isFullscreen ?? false
  );
  const [toastNotice, setToastNotice] = useState<WorkspaceToastNotice | null>(
    null
  );
  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef<number>(0);
  const prevScopeIdRef = useRef<string>(ui.activeScopeId);
  const showTrafficLightInset =
    desktopCapabilities.supportsTrafficLightInset && !isFullscreen;

  const {
    setActiveView,
    setSelectedIdentityId,
    setActivePaneTab,
    closeMembersDrawer,
    openNewBrowserTab,
    registerAgentBrowserTab,
    requestQuote,
    destroyScopePanel,
    clearAllSidePanels,
    closeModal,
    closeAddMembersAnchor,
    resetToSelfChat,
  } = ui;

  const sidePanelByScopeRef = useRef(ui.sidePanelByScope);
  sidePanelByScopeRef.current = ui.sidePanelByScope;
  const isChatTimelineVisibleNow =
    authStatus === 'authenticated' &&
    ui.activeView === 'chats' &&
    ui.activePaneTab === 'messages';

  useEffect(() => {
    setChatTimelineVisible(isChatTimelineVisibleNow);
    if (isChatTimelineVisibleNow) {
      syncActiveGroupReadIfVisible();
    }
    return () => {
      setChatTimelineVisible(true);
    };
  }, [isChatTimelineVisibleNow]);

  useEffect(() => {
    if (authStatus !== 'unauthenticated') {
      return;
    }
    for (const scopeId of Object.keys(sidePanelByScopeRef.current)) {
      destroyScopePanel(scopeId);
    }
    clearAllSidePanels();
    closeModal();
    closeAddMembersAnchor();
    resetToSelfChat();
  }, [
    authStatus,
    destroyScopePanel,
    clearAllSidePanels,
    closeModal,
    closeAddMembersAnchor,
    resetToSelfChat,
  ]);

  const showToastNotice = useCallback(
    (message: string, tone: 'info' | 'error' = 'info') => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastSeqRef.current += 1;
      setToastNotice({ id: toastSeqRef.current, message, tone });
      toastTimerRef.current = window.setTimeout(() => {
        setToastNotice(null);
        toastTimerRef.current = null;
      }, TOAST_AUTO_DISMISS_MS);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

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

  const resolveLivePreviewItem = useCallback(
    (item: PreviewItem): PreviewItem => {
      if (item.kind !== 'subagent') {
        return item;
      }
      const groupMessages = messagesByGroup[item.groupId];
      const message = groupMessages?.find((m) => m.id === item.messageId);
      if (!message?.parts) {
        return item;
      }
      const parentPart = message.parts.find(
        (
          part
        ): part is Extract<MessageContentPart, { readonly type: 'tool-call' }> =>
          part.type === 'tool-call' && part.toolCallId === item.toolCallId
      );
      if (!parentPart) {
        return item;
      }
      const liveSteps = extractSubagentChildParts(
        message.parts,
        item.toolCallId
      );
      const liveMeta = parseSubagentMeta(
        parentPart.toolName,
        undefined,
        parentPart.argsText
      );
      const liveResult = resolveSubagentFinalReport(
        liveSteps,
        parentPart.result
      );
      const isError = Boolean(parentPart.isError);
      const isRunning =
        parentPart.result === undefined &&
        !isError &&
        (message.status === 'streaming' || message.status === 'sending');
      const liveStatus: 'running' | 'completed' | 'error' = isRunning
        ? 'running'
        : isError
          ? 'error'
          : 'completed';
      const liveAgent =
        message.sender.kind === 'agent' ? message.sender : item.agent;
      return {
        ...item,
        ...(liveAgent ? { agent: liveAgent } : {}),
        title: liveMeta.title || item.title,
        role: liveMeta.role || item.role,
        ...(liveMeta.model ? { model: liveMeta.model } : {}),
        ...(liveMeta.prompt ? { prompt: liveMeta.prompt } : {}),
        status: liveStatus,
        steps: liveSteps,
        ...(liveResult ? { result: liveResult } : {}),
      };
    },
    [messagesByGroup]
  );

  const handleCaptureWebViewToChat = useCallback(
    async (tabKey: string) => {
      const webView = getDesktopBridge().webView;
      if (!webView) {
        showToastNotice('当前环境暂不支持网页截图', 'error');
        return;
      }
      const targetGroupId =
        useGroupStore.getState().activeGroupId ??
        useGroupStore.getState().groups[0]?.id ??
        null;
      if (!targetGroupId) {
        showToastNotice('请先进入一个群聊后再添加网页截图', 'error');
        return;
      }
      try {
        const capture = await webView.capturePage(tabKey);
        const file = new File(
          [new Uint8Array(capture.pngBytes)],
          `browser-capture-${Date.now()}.png`,
          { type: 'image/png' }
        );
        setSelectedIdentityId('self');
        setActiveView('chats');
        setActivePaneTab('messages');
        const err = useMessageStore
          .getState()
          .addPendingAttachments(targetGroupId, [file]);
        if (err) {
          showToastNotice(err, 'error');
          return;
        }
        showToastNotice('已将网页截图加入待发附件', 'info');
      } catch {
        showToastNotice('网页截图失败，请稍后重试', 'error');
      }
    },
    [setSelectedIdentityId, setActiveView, setActivePaneTab, showToastNotice]
  );

  useEffect(() => {
    const bridge = getDesktopBridge();
    const unsubscribe = bridge.webView?.onContextMenuAction((action) => {
      const scopeId = parseScopeIdFromTabKey(action.tabKey);
      switch (action.type) {
        case 'open-in-new-tab':
          openNewBrowserTab(action.url, { scopeId });
          break;
        case 'quote-selection':
          setSelectedIdentityId('self');
          setActiveView('chats');
          setActivePaneTab('messages');
          requestQuote({ text: action.text, url: action.url });
          break;
        case 'capture-to-chat':
          void handleCaptureWebViewToChat(action.tabKey);
          break;
      }
    });
    return () => {
      unsubscribe?.();
    };
  }, [
    openNewBrowserTab,
    requestQuote,
    handleCaptureWebViewToChat,
    setSelectedIdentityId,
    setActiveView,
    setActivePaneTab,
  ]);

  useEffect(() => {
    const bridge = getDesktopBridge();
    const unsubscribe = bridge.webView?.onAgentTabOpened?.((event) => {
      registerAgentBrowserTab(event);
    });
    return () => {
      unsubscribe?.();
    };
  }, [registerAgentBrowserTab]);

  useLayoutEffect(() => {
    const scopeChanged = prevScopeIdRef.current !== ui.activeScopeId;
    prevScopeIdRef.current = ui.activeScopeId;
    if (scopeChanged) {
      void getDesktopBridge().webView?.hideAll();
    }
  }, [ui.activeScopeId]);

  const handleLogout = async () => {
    for (const scopeId of Object.keys(ui.sidePanelByScope)) {
      ui.destroyScopePanel(scopeId);
    }
    ui.clearAllSidePanels();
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

  const handleOpenAgentSettings = useCallback(
    (agent: AgentSender) => {
      ui.openAgentSettings(agent.id);
    },
    [ui]
  );

  const handleStartAgentDirectChat = useCallback(
    async (agent: AgentSender) => {
      ui.resetToSelfChat();
      await useGroupStore
        .getState()
        .openDirectChatWith(
          agent,
          useSettingsStore.getState().currentUser,
          useAgentStore.getState().availableAgents
        );
    },
    [ui]
  );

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
    ui.setSelectedIdentityId('self');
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

  const handleRemoveWorkspaceMember = async (
    workspaceId: string,
    userId: string
  ) => {
    const currentUser = useSettingsStore.getState().currentUser;
    const result = await useSettingsStore
      .getState()
      .removeWorkspaceMember(workspaceId, userId);

    if (result.unmountedAgentIds.length > 0) {
      const unmountedSet = new Set(result.unmountedAgentIds);
      const agentStore = useAgentStore.getState();
      for (const agent of agentStore.availableAgents) {
        if (!unmountedSet.has(agent.id)) {
          continue;
        }
        const nextMounted = (agent.mountedWorkspaceIds ?? []).filter(
          (id) => id !== workspaceId
        );
        agentStore.upsertAgent({
          ...agent,
          mountedWorkspaceIds: nextMounted,
        });
      }
    }

    if (currentUser && userId === currentUser.id) {
      const remainingWorkspaces = useSettingsStore.getState().workspaces;
      const nextWorkspace =
        remainingWorkspaces.find((ws) => ws.kind !== 'personal') ??
        remainingWorkspaces[0];
      if (nextWorkspace) {
        await handleSwitchWorkspace(nextWorkspace.id);
      }
      await refreshGlobalInbox();
    }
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

  const handleGroupClosed = (targetGroupId?: string) => {
    const resolvedGroupId = targetGroupId ?? activeGroup?.id;
    if (resolvedGroupId) {
      ui.destroyScopePanel(resolvedGroupId);
    }
    if (!targetGroupId || targetGroupId === activeGroup?.id) {
      ui.closeMembersDrawer();
      ui.closeAddMembersAnchor();
    }
  };

  const handleTogglePinGroup = (group: ChatGroup) => {
    const nextPinned = !group.pinned;
    useGroupStore.getState().updateGroupSettings(group.id, {
      pinned: nextPinned,
    });
    showToastNotice(nextPinned ? '已置顶会话' : '已取消置顶');
  };

  const handleToggleMuteGroup = (group: ChatGroup) => {
    const nextMuted = !group.muted;
    useGroupStore.getState().updateGroupSettings(group.id, {
      muted: nextMuted,
    });
    showToastNotice(nextMuted ? '已开启消息免打扰' : '已取消消息免打扰');
  };

  const handleMarkGroupRead = (group: ChatGroup) => {
    void useGroupStore.getState().markGroupAsRead(group.id);
  };

  const handleMarkGroupUnread = (group: ChatGroup) => {
    useGroupStore.getState().markGroupAsUnread(group.id);
  };

  const handleHideGroup = (group: ChatGroup) => {
    useGroupStore.getState().hideGroupFromList(group.id);
    showToastNotice('已隐藏该聊天，收到新消息时会自动显示');
  };

  const handleUnhideGroup = (groupId: string) => {
    useGroupStore.getState().unhideGroupInList(groupId);
  };

  const handleRemoveGroup = (group: ChatGroup) => {
    const agentCount = group.members.filter((m) => m.kind === 'agent').length;
    const isDirect =
      Boolean(group.isDirect) ||
      (group.isDirect !== false &&
        group.collab === undefined &&
        group.members.length === 2 &&
        agentCount === 1);
    const isOwner = Boolean(
      !isDirect &&
        view.currentUser &&
        group.ownerId &&
        group.ownerId === view.currentUser.id
    );
    handleGroupClosed(group.id);
    if (isOwner) {
      useGroupStore.getState().dissolveGroup(group.id);
      showToastNotice('已解散群聊');
    } else {
      useGroupStore.getState().leaveGroup(group.id);
      showToastNotice(isDirect ? '已删除聊天' : '已退出群聊');
    }
  };

  const handleAgentCreated = async () => {
    await refreshGlobalInbox();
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
        className="ui-page-gradient flex h-screen w-screen items-center justify-center text-ink"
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
        scopeId={ui.activeScopeId}
        isOpen={ui.activeSidePanel.isOpen}
        tabs={ui.activeSidePanel.tabs}
        activeTabId={ui.activeSidePanel.activeTabId}
        openPreview={ui.openPreview}
        closePreview={ui.closePanel}
        selectTab={ui.selectTab}
        closeTab={ui.closeTab}
        keepTabOpen={ui.keepTabOpen}
        togglePinTab={ui.togglePinTab}
        reorderTabs={ui.reorderTabs}
        closeOtherTabs={ui.closeOtherTabs}
        selectNextTab={ui.selectNextTab}
        selectPreviousTab={ui.selectPreviousTab}
        openNewBrowserTab={ui.openNewBrowserTab}
        togglePanel={ui.togglePanel}
        closePanel={ui.closePanel}
        updateTabMeta={ui.updateTabMeta}
      >
        <div
          data-find={ui.activeView === 'find' ? '' : undefined}
          data-browser-hole-transparent="true"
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
          onLogout={handleLogout}
          onStartDirectChat={handleStartAgentDirectChat}
          onOpenAgentSettings={handleOpenAgentSettings}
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
            onRemoveMember={handleRemoveWorkspaceMember}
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
              hiddenGroupIds={hiddenGroupIds}
              manualUnreadGroupIds={manualUnreadGroupIds}
              contactsSlot={
                <ContactsPanel
                  currentUser={view.currentUser}
                  selectedAgent={view.selectedRailAgent}
                  ownAgents={view.railAgents}
                  onAddFriend={ui.openAddFriend}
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
              onOpenAgentSettings={handleOpenAgentSettings}
              onTogglePinGroup={handleTogglePinGroup}
              onToggleMuteGroup={handleToggleMuteGroup}
              onMarkGroupRead={handleMarkGroupRead}
              onMarkGroupUnread={handleMarkGroupUnread}
              onHideGroup={handleHideGroup}
              onUnhideGroup={handleUnhideGroup}
              onRemoveGroup={handleRemoveGroup}
            />

            <main className="ui-page-gradient relative flex min-w-0 flex-1 flex-col select-text">
              <ChatHeader
                activeGroup={view.activeGroup}
                title={view.chatHeaderTitle}
                directPartner={view.directPartner}
                humansCount={view.activeHumans.length}
                agentsCount={view.activeAgents.length}
                activePaneTab={ui.activePaneTab}
                enabledScheduleCount={enabledScheduleCount}
                addMembersOpen={ui.addMembersAnchor !== null}
                membersDrawerOpen={ui.membersDrawerOpen}
                webViewOpen={ui.activeSidePanel.isOpen}
                previewTabCount={ui.activeSidePanel.tabs.length}
                boundIssue={view.boundIssue}
                issueStatuses={view.issueStatuses}
                onUpdateIssueStatus={handleUpdateIssueStatus}
                onOpenIssuesBoard={ui.openIssues}
                onToggleWebView={ui.togglePanel}
                onSelectDirectPartner={ui.openMemberProfile}
                onToggleMembersDrawer={ui.toggleMembersDrawer}
                onToggleAddMembers={ui.toggleAddMembersAnchor}
                onSelectPaneTab={ui.setActivePaneTab}
                updateSlot={
                  <AppUpdateButton
                    state={updater.updateState}
                    isDismissed={updater.isDismissed}
                    hasActiveAgentTask={hasActiveAgentTask}
                    onDownload={updater.downloadUpdate}
                    onInstall={updater.installUpdate}
                    onDismiss={updater.dismissVersion}
                  />
                }
              />

              <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                {ui.activePaneTab === 'knowledge' && activeGroup ? (
                  <KnowledgeBaseView
                    group={activeGroup}
                    uploader={view.currentUser ?? undefined}
                    onPreviewFile={ui.openPreview}
                  />
                ) : ui.activePaneTab === 'schedules' && activeGroup ? (
                  <GroupSchedulesView
                    group={activeGroup}
                    currentUser={view.currentUser}
                    onJumpToMessages={() => ui.setActivePaneTab('messages')}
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
                    pendingQuoteRequest={ui.pendingQuoteRequest}
                    onConsumeQuoteRequest={ui.consumeQuoteRequest}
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
                  transition={{ duration: 0.2, ease: CHATBOT_TOKENS.easing }}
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

          </>
        )}

        <CanvasPreviewSidebar
          isOpen={ui.activeSidePanel.isOpen}
          scopeId={ui.activeScopeId}
          tabs={ui.activeSidePanel.tabs}
          activeTabId={ui.activeSidePanel.activeTabId}
          width={ui.activeSidePanel.width}
          availableAgents={view.availableAgents}
          onWidthChange={ui.setSidePanelWidth}
          onWidthReset={ui.resetSidePanelWidth}
          onSelectTab={ui.selectTab}
          onCloseTab={ui.closeTab}
          onKeepTabOpen={ui.keepTabOpen}
          onTogglePinTab={ui.togglePinTab}
          onReorderTabs={ui.reorderTabs}
          onCloseOtherTabs={ui.closeOtherTabs}
          onOpenNewBrowserTab={() => ui.openNewBrowserTab('')}
          onClose={ui.closePanel}
          onUpdateTabMeta={ui.updateTabMeta}
          onCaptureToChat={handleCaptureWebViewToChat}
          resolveLivePreviewItem={resolveLivePreviewItem}
        />

        <WorkspaceModals
          ui={ui}
          activeGroup={view.activeGroup}
          selectedRailAgent={view.selectedRailAgent}
          railAgents={view.railAgents}
          activeAgents={view.activeAgents}
          onAgentCreated={handleAgentCreated}
          onLogout={handleLogout}
          updateState={updater.updateState}
          onCheckForUpdates={updater.checkForUpdates}
          onDownloadUpdate={updater.downloadUpdate}
          onInstallUpdate={updater.installUpdate}
        />

        {toastNotice ? (
          <div
            role="status"
            aria-live="polite"
            data-slot="workspace-toast"
            data-native-overlay="true"
            className={cn(
              'pointer-events-none fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full border px-3.5 py-1.5 text-ui-xs font-medium shadow-popover',
              toastNotice.tone === 'error'
                ? 'border-danger/30 bg-danger-bg text-danger'
                : 'border-line bg-surface-inverse text-surface'
            )}
          >
            {toastNotice.message}
          </div>
        ) : null}
        </div>
      </PreviewProvider>
    </AvatarThemeProvider>
  );
}
