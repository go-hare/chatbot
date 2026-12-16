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
import { ErrorBoundary } from './app-error-boundary';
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
import { useContactsStore } from '@chatbot/contacts-data-access';
import { ContactsPanel } from '@chatbot/contacts-feature';
import { FindPeopleView } from '@chatbot/discover-feature';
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
import { getChatTransport } from '@chatbot/shared-data-access-api';
import { AvatarThemeProvider, CHATBOT_TOKENS, cn } from '@chatbot/shared-ui';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  parseInviteLink,
  type AgentSender,
  type ChatGroup,
  type HumanSender,
  type InviteIntent,
  type MessageContentPart,
  type PreviewItem,
  type Sender,
  type UpdateIssueInput,
  type UpdateWorkspaceInput,
} from '@chatbot/shared-util-domain';
import { AnimatePresence, motion } from 'framer-motion';
import { Link2, Loader2, RefreshCw, WifiOff, X } from 'lucide-react';
import {
  bootstrapAppTransport,
  completeAuthentication,
  logoutCurrentUser,
  refreshGlobalInbox,
  removeDeletedIssueGroup,
  switchWorkspace,
  syncActiveGroupReadIfVisible,
} from './bootstrap-workspace';
import { InviteIntentModal } from './invite-intent-modal';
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
const PENDING_INVITE_STORAGE_KEY = 'chatbot:pending-invite-intent';
const DAEMON_SYNC_UNAUTHENTICATED_KEY = '__unauthenticated__';

function parseStoredInviteIntent(raw: string | null): InviteIntent | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    if (
      (parsed['kind'] === 'workspace-invite' ||
        parsed['kind'] === 'group-invite') &&
      typeof parsed['code'] === 'string' &&
      parsed['code'].trim().length > 0
    ) {
      return {
        kind: parsed['kind'],
        code: parsed['code'].trim().toUpperCase(),
      };
    }
    if (
      parsed['kind'] === 'card' &&
      typeof parsed['cardCode'] === 'string' &&
      parsed['cardCode'].trim().length > 0
    ) {
      return {
        kind: 'card',
        cardCode: parsed['cardCode'].trim(),
      };
    }
  } catch {
    return null;
  }
  return null;
}

function readStoredPendingInviteIntent(): InviteIntent | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return parseStoredInviteIntent(
      window.sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY)
    );
  } catch {
    return null;
  }
}

function writeStoredPendingInviteIntent(intent: InviteIntent | null): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (intent) {
      window.sessionStorage.setItem(
        PENDING_INVITE_STORAGE_KEY,
        JSON.stringify(intent)
      );
    } else {
      window.sessionStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function readInitialPendingInviteIntent(): InviteIntent | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const fromUrl = parseInviteLink(window.location.href);
  if (fromUrl) {
    return fromUrl;
  }
  return readStoredPendingInviteIntent();
}

function formatPendingInviteBannerText(intent: InviteIntent): string {
  switch (intent.kind) {
    case 'workspace-invite':
      return `已识别邀请链接（${intent.code}），登录后将自动为你打开加入确认`;
    case 'group-invite':
      return `已识别群聊邀请链接（${intent.code}），登录后将自动为你打开加入确认`;
    case 'card':
      return `已识别名片链接（${intent.cardCode}），登录后将自动为你打开名片确认`;
  }
}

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
  const currentUser = useSettingsStore((s) => s.currentUser);
  const initialized = useSettingsStore((s) => s.initialized);
  const isLoading = useSettingsStore((s) => s.isLoading);
  const bootstrapError = useSettingsStore((s) => s.bootstrapError);
  const theme = useSettingsStore((s) => s.settings.theme);
  const friendsByMemberId = useContactsStore((s) => s.friendsByMemberId);
  const allStoreAgents = useAgentStore((s) => s.availableAgents);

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
  const [pendingInviteIntent, setPendingInviteIntent] =
    useState<InviteIntent | null>(() => readInitialPendingInviteIntent());
  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef<number>(0);
  const prevScopeIdRef = useRef<string>(ui.activeScopeId);
  const prevAuthStatusRef = useRef(authStatus);
  const lastSyncedDaemonAccountRef = useRef<string | null>(null);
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

  useEffect(() => {
    if (authStatus === 'checking') {
      return;
    }
    if (authStatus === 'authenticated') {
      const userId = currentUser?.id;
      if (!userId) {
        return;
      }
      const syncKey = `user:${userId}`;
      if (lastSyncedDaemonAccountRef.current === syncKey) {
        return;
      }
      lastSyncedDaemonAccountRef.current = syncKey;
      try {
        void Promise.resolve(
          getDesktopBridge().daemon?.syncAccount?.(userId)
        ).catch(() => undefined);
      } catch {
        // Ignore IPC errors so desktop bridge failures never crash the app
      }
      return;
    }
    if (authStatus === 'unauthenticated') {
      if (
        lastSyncedDaemonAccountRef.current === DAEMON_SYNC_UNAUTHENTICATED_KEY
      ) {
        return;
      }
      lastSyncedDaemonAccountRef.current = DAEMON_SYNC_UNAUTHENTICATED_KEY;
      try {
        void Promise.resolve(
          getDesktopBridge().daemon?.syncAccount?.(null)
        ).catch(() => undefined);
      } catch {
        // Ignore IPC errors so desktop bridge failures never crash the app
      }
    }
  }, [authStatus, currentUser?.id]);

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
    const unsubscribe = bridge.onDeepLink?.((rawUrl) => {
      const parsed = parseInviteLink(rawUrl);
      if (parsed) {
        setPendingInviteIntent(parsed);
      }
    });
    void bridge
      .consumePendingDeepLink?.()
      .then((rawUrl) => {
        if (!rawUrl) {
          return;
        }
        const parsed = parseInviteLink(rawUrl);
        if (parsed) {
          setPendingInviteIntent(parsed);
        }
      })
      .catch(() => undefined);
    return () => {
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const { protocol, href } = window.location;
    if (protocol !== 'http:' && protocol !== 'https:') {
      return;
    }
    if (!parseInviteLink(href)) {
      return;
    }
    const basePath = import.meta.env.BASE_URL || '/';
    try {
      window.history.replaceState(null, '', basePath);
    } catch {
      // Ignore history API restrictions
    }
  }, []);

  useEffect(() => {
    const prevAuthStatus = prevAuthStatusRef.current;
    prevAuthStatusRef.current = authStatus;
    if (authStatus === 'authenticated') {
      if (pendingInviteIntent !== null) {
        writeStoredPendingInviteIntent(null);
      }
      return;
    }
    if (
      authStatus === 'unauthenticated' &&
      prevAuthStatus === 'authenticated'
    ) {
      setPendingInviteIntent(null);
      writeStoredPendingInviteIntent(null);
      return;
    }
    writeStoredPendingInviteIntent(pendingInviteIntent);
  }, [authStatus, pendingInviteIntent]);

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
    setPendingInviteIntent(null);
    writeStoredPendingInviteIntent(null);
    lastSyncedDaemonAccountRef.current = DAEMON_SYNC_UNAUTHENTICATED_KEY;
    try {
      await getDesktopBridge().daemon?.syncAccount?.(null);
    } catch {
      // Proceed with logout even if stopping the local daemon fails transiently
    }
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

  const handleStartDirectChat = useCallback(
    async (target: Sender) => {
      ui.resetToSelfChat();
      await useGroupStore
        .getState()
        .openDirectChatWith(
          target,
          useSettingsStore.getState().currentUser,
          useAgentStore.getState().availableAgents
        );
    },
    [ui]
  );

  const handleStartMatchGroup = async (
    target: Sender,
    selectedAgent: AgentSender | null
  ) => {
    const agentIds = Array.from(
      new Set([
        ...(selectedAgent ? [selectedAgent.id] : []),
        ...(target.kind === 'agent' ? [target.id] : []),
      ])
    );
    await useGroupStore.getState().createGroup(
      {
        name: `与 ${target.name} 的协作群`,
        topic: target.intro?.trim() || `与 ${target.name} 开启多 Agent 协作`,
        agentIds,
        ...(target.kind === 'human' ? { extraMembers: [target] } : {}),
      },
      useSettingsStore.getState().currentUser,
      useAgentStore.getState().availableAgents
    );
    ui.resetToSelfChat();
  };

  const currentUserFriends = useMemo<readonly Sender[]>(
    () => (currentUser ? (friendsByMemberId[currentUser.id] ?? []) : []),
    [currentUser, friendsByMemberId]
  );

  const chattedMemberIds = useMemo<ReadonlySet<string>>(() => {
    const ids = new Set<string>();
    for (const group of view.groups) {
      for (const member of group.members) {
        if (currentUser && member.id === currentUser.id) {
          continue;
        }
        ids.add(member.id);
      }
    }
    return ids;
  }, [view.groups, currentUser]);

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

  const handleJoinWorkspace = useCallback(async (code: string) => {
    const joined = await useSettingsStore.getState().joinWorkspace(code);
    try {
      await switchWorkspace(joined.workspace.id);
    } catch {
      // Keep successful workspace join intact if switching fails transiently
    }
    try {
      await refreshGlobalInbox();
    } catch {
      // Transient inbox refresh failure must not mask a successful join
    }
    return joined;
  }, []);

  const handleCreateGroupInvite = useCallback(
    (groupId: string, reset?: boolean) =>
      getChatTransport().createGroupInvite(groupId, reset),
    []
  );

  const handlePreviewInvite = useCallback(
    (code: string) => getChatTransport().previewInvite(code),
    []
  );

  const handlePreviewCard = useCallback(
    (cardCode: string) => getChatTransport().previewCard(cardCode),
    []
  );

  const handleCloseInviteIntent = useCallback(() => {
    setPendingInviteIntent(null);
    writeStoredPendingInviteIntent(null);
  }, []);

  const handleConfirmJoinWorkspace = useCallback(
    async (code: string) => {
      const joined = await useSettingsStore.getState().joinWorkspace(code);
      setPendingInviteIntent(null);
      writeStoredPendingInviteIntent(null);
      try {
        await switchWorkspace(joined.workspace.id);
      } catch {
        // Keep successful workspace join intact if switching fails transiently
      }
      try {
        await refreshGlobalInbox();
      } catch {
        // Transient inbox refresh failure must not mask a successful join
      }
      showToastNotice(`已加入组织「${joined.workspace.name}」`);
    },
    [showToastNotice]
  );

  const handleJoinGroupByInvite = useCallback(
    async (code: string) => {
      const result = await getChatTransport().joinGroupByInvite(code);
      setPendingInviteIntent(null);
      writeStoredPendingInviteIntent(null);
      try {
        await refreshGlobalInbox();
      } catch {
        // Transient inbox refresh failure must not mask a successful join
      }
      useGroupStore.getState().upsertGroup(result.group);
      setSelectedIdentityId('self');
      setActiveView('chats');
      setActivePaneTab('messages');
      closeMembersDrawer();
      try {
        await useGroupStore.getState().selectGroup(result.group.id);
      } catch {
        // Group is already joined and upserted; keep join completion intact
      }
      showToastNotice(
        result.alreadyMember
          ? `已在群聊「${result.group.name}」中`
          : `已加入群聊「${result.group.name}」`
      );
    },
    [
      setSelectedIdentityId,
      setActiveView,
      setActivePaneTab,
      closeMembersDrawer,
      showToastNotice,
    ]
  );

  const handleSendFriendRequestByCard = useCallback(
    async (cardCode: string) => {
      const currentUser = useSettingsStore.getState().currentUser;
      const result = await useContactsStore.getState().sendFriendRequest({
        ...(currentUser ? { fromId: currentUser.id } : {}),
        query: cardCode,
      });
      showToastNotice(
        result.autoAccepted
          ? `已与「${result.request.to.name}」成为好友`
          : `已向「${result.request.to.name}」发送好友申请`
      );
      return { autoAccepted: result.autoAccepted };
    },
    [showToastNotice]
  );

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

  const archivedOwnAgents = useMemo<readonly AgentSender[]>(
    () =>
      allStoreAgents.filter(
        (agent) =>
          Boolean(agent.archivedAt) &&
          (!view.currentUser ||
            !agent.ownerId ||
            agent.ownerId === view.currentUser.id)
      ),
    [allStoreAgents, view.currentUser]
  );

  const handleRestoreAgent = async (agentId: string) => {
    await useAgentStore
      .getState()
      .updateAgentConfig(agentId, { archived: false });
    showToastNotice('已恢复启用 Agent');
  };

  const handleUpdateIssue = async (
    issueId: string,
    patch: UpdateIssueInput
  ) => {
    await useIssueStore.getState().updateIssue(issueId, patch);
  };

  const handleDeleteIssue = async (issueId: string) => {
    const existingGroupId = useIssueStore
      .getState()
      .issues.find((item) => item.id === issueId)?.groupId;
    const result = await useIssueStore.getState().deleteIssue(issueId);
    const resolvedGroupId = result.groupId ?? existingGroupId;
    removeDeletedIssueGroup(resolvedGroupId, issueId);
    if (resolvedGroupId) {
      handleGroupClosed(resolvedGroupId);
    }
    showToastNotice('已删除任务');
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
    initialized &&
    !ui.bannerDismissed &&
    view.railAgents.length < 2 &&
    view.activeGroup &&
    view.selectedRailAgent === null ? (
      <OnboardingBanner
        availableAgents={view.availableAgents}
        onOpenPairing={ui.openPairingPick}
        onDismiss={ui.dismissBanner}
      />
    ) : null;

  if (bootstrapError && !initialized) {
    return (
      <div
        role="alert"
        aria-label="无法连接到服务器"
        className="ui-page-gradient flex h-screen w-screen items-center justify-center px-6 text-ink"
      >
        <div className="flex w-full max-w-[380px] flex-col items-center rounded-panel border border-line bg-surface p-7 text-center shadow-card">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-danger-bg text-danger">
            <WifiOff className="h-5 w-5" aria-hidden="true" />
          </span>
          <h1 className="mt-4 text-[18px] font-bold tracking-[-0.015em] text-ink">
            无法连接到服务器
          </h1>
          <p className="mt-2 text-ui-sm leading-relaxed text-ink-secondary">
            {bootstrapError}
          </p>
          <button
            type="button"
            disabled={isLoading}
            onClick={() => {
              void bootstrapAppTransport();
            }}
            className="ui-btn-primary mt-5 inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-full px-6 text-ui-base font-semibold disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{isLoading ? '正在重连…' : '重试连接'}</span>
          </button>
        </div>
      </div>
    );
  }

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
    return (
      <div className="relative flex h-screen w-screen flex-col overflow-y-auto">
        {pendingInviteIntent ? (
          <div
            role="status"
            data-testid="pending-invite-auth-banner"
            className="fixed top-4 left-1/2 z-50 flex max-w-[min(560px,calc(100vw-32px))] -translate-x-1/2 items-center gap-2 rounded-full border border-brand-violet/25 bg-surface/95 py-1.5 pr-2 pl-4 text-ui-xs font-medium text-ink shadow-popover backdrop-blur-md"
          >
            <Link2
              className="h-3.5 w-3.5 shrink-0 text-brand-violet"
              aria-hidden="true"
            />
            <span className="truncate">
              {formatPendingInviteBannerText(pendingInviteIntent)}
            </span>
            <button
              type="button"
              aria-label="取消待处理邀请"
              onClick={handleCloseInviteIntent}
              className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}
        <AuthView onAuthenticated={completeAuthentication} />
      </div>
    );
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
          <FindPeopleView
            availableAgents={view.railAgents}
            existingFriends={currentUserFriends}
            chattedMemberIds={chattedMemberIds}
            currentUserId={view.currentUser?.id}
            onStartMatchGroup={handleStartMatchGroup}
            onStartDirectChat={handleStartDirectChat}
            onOpenPairingModal={ui.openPairingPick}
          />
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
            onUpdateIssue={handleUpdateIssue}
            onDeleteIssue={handleDeleteIssue}
          />
        ) : ui.activeView === 'workspace' ? (
          <WorkspaceDetailView
            currentUser={view.currentUser}
            workspaces={view.workspaces}
            activeWorkspaceId={view.activeWorkspaceId}
            members={view.workspaceMembers}
            agents={view.availableAgents}
            archivedAgents={archivedOwnAgents}
            onRestoreAgent={handleRestoreAgent}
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
                    onCheckForUpdates={updater.checkForUpdates}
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
                  <ErrorBoundary resetKeys={[view.activeGroup?.id ?? '']}>
                    <ChatWorkspace
                      activeGroup={view.activeGroup}
                      groupWorkdir={view.boundIssue?.workdir}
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
                  </ErrorBoundary>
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
                    currentUserId={view.currentUser?.id ?? null}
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
          onCreateGroupInvite={handleCreateGroupInvite}
          onLogout={handleLogout}
          updateState={updater.updateState}
          onCheckForUpdates={updater.checkForUpdates}
          onDownloadUpdate={updater.downloadUpdate}
          onInstallUpdate={updater.installUpdate}
        />

        <InviteIntentModal
          intent={pendingInviteIntent}
          onClose={handleCloseInviteIntent}
          onPreviewInvite={handlePreviewInvite}
          onPreviewCard={handlePreviewCard}
          onConfirmJoinWorkspace={handleConfirmJoinWorkspace}
          onConfirmJoinGroup={handleJoinGroupByInvite}
          onConfirmSendFriendRequest={handleSendFriendRequestByCard}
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
