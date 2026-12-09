import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChatWorkspace,
  KnowledgeBaseView,
  useChatStore,
} from '@chatbot/feature-chat';
import {
  AgentPairingModal,
  AgentProfileCardModal,
  AgentSettingsModal,
  AgentWakeModal,
  CreateGroupModal,
  FindPeopleView,
  GroupMembersPanel,
  GroupSidebar,
  IdentityRail,
  InviteOthersModal,
  MemberProfileModal,
  type FindMatchCard,
} from '@chatbot/feature-group';
import { ProfileCardModal, SettingsModal } from '@chatbot/feature-settings';
import { SEED_HUMAN_CONTACTS } from '@chatbot/shared-api-client';
import {
  isAgentSender,
  type AgentSender,
  type CreateGroupInput,
  type Sender,
} from '@chatbot/shared-domain';
import {
  AgentAvatar,
  AppDropdown,
  AvatarThemeProvider,
  PACHAT_TOKENS,
  cn,
} from '@chatbot/ui';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BookOpen,
  Bot,
  KeyRound,
  MessageCircle,
  MoreHorizontal,
  Plus,
  Settings,
  UserPlus,
  Users,
  X,
} from 'lucide-react';

type MainPaneTab = 'messages' | 'knowledge';
type ActiveView = 'chats' | 'find';

const BANNER_FALLBACK_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
};

export function App() {
  const initialize = useChatStore((s) => s.initialize);
  const currentUser = useChatStore((s) => s.currentUser);
  const availableAgents = useChatStore((s) => s.availableAgents);
  const friendRequests = useChatStore((s) => s.friendRequests);
  const groupInvitations = useChatStore((s) => s.groupInvitations);
  const friendsByMemberId = useChatStore((s) => s.friendsByMemberId);
  const groups = useChatStore((s) => s.groups);
  const activeGroupId = useChatStore((s) => s.activeGroupId);
  const knowledgeFilesByGroup = useChatStore((s) => s.knowledgeFilesByGroup);
  const settings = useChatStore((s) => s.settings);
  const selectGroup = useChatStore((s) => s.selectGroup);
  const createGroup = useChatStore((s) => s.createGroup);
  const addMemberToGroup = useChatStore((s) => s.addMemberToGroup);
  const uploadKnowledgeFiles = useChatStore((s) => s.uploadKnowledgeFiles);
  const deleteKnowledgeFile = useChatStore((s) => s.deleteKnowledgeFile);
  const updateAgentWakeMode = useChatStore((s) => s.updateAgentWakeMode);
  const updateAgentPlatform = useChatStore((s) => s.updateAgentPlatform);
  const updateAgentProfile = useChatStore((s) => s.updateAgentProfile);
  const openDirectChatWith = useChatStore((s) => s.openDirectChatWith);
  const createPairingCode = useChatStore((s) => s.createPairingCode);
  const updateSettings = useChatStore((s) => s.updateSettings);
  const updateUserProfile = useChatStore((s) => s.updateUserProfile);
  const respondFriendRequest = useChatStore((s) => s.respondFriendRequest);
  const respondGroupInvitation = useChatStore((s) => s.respondGroupInvitation);

  const [activeView, setActiveView] = useState<ActiveView>('chats');
  const [selectedIdentityId, setSelectedIdentityId] = useState<'self' | string>(
    'self'
  );
  const [activePaneTab, setActivePaneTab] = useState<MainPaneTab>('messages');
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [membersDrawerOpen, setMembersDrawerOpen] = useState(false);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [pairingModal, setPairingModal] = useState<{
    readonly isOpen: boolean;
    readonly initialMode: 'own-list' | 'pick';
    readonly initialPlatformId: string | null;
  }>({ isOpen: false, initialMode: 'pick', initialPlatformId: null });
  const [inviteOthersOpen, setInviteOthersOpen] = useState(false);
  const [agentSettingsModalId, setAgentSettingsModalId] = useState<
    string | null
  >(null);
  const [agentCardModalAgentId, setAgentCardModalAgentId] = useState<
    string | null
  >(null);
  const [viewingMember, setViewingMember] = useState<Sender | null>(null);
  const [wakeModalAgentId, setWakeModalAgentId] = useState<string | null>(null);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [pendingMentionRequest, setPendingMentionRequest] = useState<{
    readonly name: string;
    readonly nonce: number;
  } | null>(null);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key === ','
      ) {
        event.preventDefault();
        setProfileModalOpen(false);
        setSettingsModalOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const activeGroup = useMemo(
    () => groups.find((group) => group.id === activeGroupId) ?? null,
    [groups, activeGroupId]
  );

  const activeKnowledgeFiles = useMemo(
    () => (activeGroupId ? (knowledgeFilesByGroup[activeGroupId] ?? []) : []),
    [activeGroupId, knowledgeFilesByGroup]
  );

  const activeAgents = useMemo(
    () => (activeGroup?.members ?? []).filter(isAgentSender),
    [activeGroup]
  );

  const activeHumans = useMemo(
    () =>
      (activeGroup?.members ?? []).filter((member) => member.kind === 'human'),
    [activeGroup]
  );

  const railAgents = useMemo(() => {
    const thinkingIds = new Set<string>();
    for (const group of groups) {
      for (const member of group.members) {
        if (member.kind === 'agent' && member.wakeState === 'thinking') {
          thinkingIds.add(member.id);
        }
      }
    }
    return availableAgents.map((agent) => ({
      ...agent,
      wakeState: thinkingIds.has(agent.id) ? 'thinking' : agent.wakeState,
    }));
  }, [availableAgents, groups]);

  const selectedRailAgent = useMemo(
    () =>
      selectedIdentityId === 'self'
        ? null
        : (railAgents.find((agent) => agent.id === selectedIdentityId) ?? null),
    [railAgents, selectedIdentityId]
  );

  const ownAgentsNotInGroup = useMemo(() => {
    if (!activeGroup) {
      return [];
    }
    const memberIds = new Set(activeGroup.members.map((member) => member.id));
    return availableAgents.filter((agent) => !memberIds.has(agent.id));
  }, [activeGroup, availableAgents]);

  const inviteCandidates = useMemo<readonly Sender[]>(() => {
    if (!activeGroup) {
      return [];
    }
    const memberIds = new Set(activeGroup.members.map((member) => member.id));
    const allCandidates: Sender[] = [...SEED_HUMAN_CONTACTS, ...availableAgents];
    return allCandidates.filter((candidate) => !memberIds.has(candidate.id));
  }, [activeGroup, availableAgents]);

  const agentSettingsAgent = useMemo(() => {
    if (!agentSettingsModalId) {
      return null;
    }
    return (
      railAgents.find((agent) => agent.id === agentSettingsModalId) ??
      activeAgents.find((agent) => agent.id === agentSettingsModalId) ??
      null
    );
  }, [agentSettingsModalId, railAgents, activeAgents]);

  const agentSettingsGroupCount = useMemo(() => {
    if (!agentSettingsAgent) {
      return 0;
    }
    return groups.filter((group) =>
      group.members.some((member) => member.id === agentSettingsAgent.id)
    ).length;
  }, [agentSettingsAgent, groups]);

  const wakeModalAgent = useMemo(() => {
    if (!wakeModalAgentId) {
      return null;
    }
    return (
      railAgents.find((agent) => agent.id === wakeModalAgentId) ??
      activeAgents.find((agent) => agent.id === wakeModalAgentId) ??
      null
    );
  }, [wakeModalAgentId, railAgents, activeAgents]);

  const agentCardModalAgent = useMemo(() => {
    if (!agentCardModalAgentId) {
      return null;
    }
    return (
      railAgents.find((agent) => agent.id === agentCardModalAgentId) ??
      activeAgents.find((agent) => agent.id === agentCardModalAgentId) ??
      null
    );
  }, [agentCardModalAgentId, railAgents, activeAgents]);

  const resolvedViewingMember = useMemo<Sender | null>(() => {
    if (!viewingMember) {
      return null;
    }
    if (
      viewingMember.kind === 'human' &&
      currentUser &&
      (viewingMember.id === currentUser.id || Boolean(viewingMember.isSelf))
    ) {
      return currentUser;
    }
    if (viewingMember.kind === 'agent') {
      return (
        railAgents.find((agent) => agent.id === viewingMember.id) ??
        activeAgents.find((agent) => agent.id === viewingMember.id) ??
        viewingMember
      );
    }
    for (const group of groups) {
      const match = group.members.find(
        (member) => member.id === viewingMember.id
      );
      if (match) {
        return match;
      }
    }
    return viewingMember;
  }, [viewingMember, currentUser, railAgents, activeAgents, groups]);

  const viewingMemberIsOwnAgent = useMemo(
    () =>
      Boolean(
        resolvedViewingMember &&
          resolvedViewingMember.kind === 'agent' &&
          availableAgents.some(
            (agent) => agent.id === resolvedViewingMember.id
          )
      ),
    [resolvedViewingMember, availableAgents]
  );

  const openPairingPick = useCallback(() => {
    setPairingModal({
      isOpen: true,
      initialMode: 'pick',
      initialPlatformId: null,
    });
  }, []);

  const openPairingOwnList = useCallback(() => {
    setPairingModal({
      isOpen: true,
      initialMode: 'own-list',
      initialPlatformId: null,
    });
  }, []);

  const openPairingForAgent = useCallback((agent: AgentSender) => {
    setPairingModal({
      isOpen: true,
      initialMode: 'pick',
      initialPlatformId: agent.platform,
    });
  }, []);

  const handleAddMemberToActiveGroup = useCallback(
    async (member: Sender) => {
      if (!activeGroup) {
        return;
      }
      await addMemberToGroup(activeGroup.id, member);
    },
    [activeGroup, addMemberToGroup]
  );

  const handleSelectIdentity = useCallback(
    (id: 'self' | string) => {
      setActiveView('chats');
      setSelectedIdentityId(id);
      if (id === 'self') {
        return;
      }
      const currentHasAgent = activeGroup?.members.some(
        (member) => member.id === id
      );
      if (!currentHasAgent) {
        const match = groups.find((group) =>
          group.members.some((member) => member.id === id)
        );
        if (match) {
          void selectGroup(match.id);
        }
      }
    },
    [activeGroup, groups, selectGroup]
  );

  const handleStartMatchGroup = useCallback(
    async (match: FindMatchCard, selectedAgent: AgentSender) => {
      const agentIds = Array.from(new Set([selectedAgent.id, match.agent.id]));
      await createGroup({
        name: match.suggestedGroupName,
        topic: `${match.personName} · ${match.summary}`,
        agentIds,
      });
      setSelectedIdentityId('self');
      setActivePaneTab('messages');
      setMembersDrawerOpen(false);
      setActiveView('chats');
    },
    [createGroup]
  );

  const handleSelectGroup = useCallback(
    (groupId: string) => {
      setActivePaneTab('messages');
      void selectGroup(groupId);
    },
    [selectGroup]
  );

  const handleCreateGroup = useCallback(
    async (input: CreateGroupInput) => {
      await createGroup(input);
      setSelectedIdentityId('self');
      setActivePaneTab('messages');
    },
    [createGroup]
  );

  const handleMentionAgent = useCallback((agent: AgentSender) => {
    setActivePaneTab('messages');
    setMembersDrawerOpen(false);
    setPendingMentionRequest({ name: agent.name, nonce: Date.now() });
  }, []);

  const handleAddFriend = useCallback(() => {
    setInviteOthersOpen(true);
  }, []);

  const handleRespondGroupInvitation = useCallback(
    async (invitationId: string, action: 'accept' | 'ignore') => {
      await respondGroupInvitation(invitationId, action);
      if (action === 'accept') {
        setSelectedIdentityId('self');
        setActivePaneTab('messages');
        setActiveView('chats');
      }
    },
    [respondGroupInvitation]
  );

  const handleConsumeMentionRequest = useCallback(() => {
    setPendingMentionRequest(null);
  }, []);

  const handleSelectSender = useCallback((sender: Sender) => {
    setViewingMember(sender);
  }, []);

  const handleMessageSender = useCallback(
    async (sender: Sender) => {
      setViewingMember(null);
      setMembersDrawerOpen(false);
      setSelectedIdentityId('self');
      setActivePaneTab('messages');
      setActiveView('chats');
      await openDirectChatWith(sender);
    },
    [openDirectChatWith]
  );

  const bannerClaudeAgent = useMemo(
    () =>
      availableAgents.find((agent) => agent.id === 'agent-claude') ??
      BANNER_FALLBACK_CLAUDE,
    [availableAgents]
  );

  const onboardingBanner =
    !bannerDismissed && activeGroup ? (
      <div className="flex items-center justify-between gap-3 rounded-[18px] bg-[linear-gradient(135deg,#fff1e8_0%,#f6e9fa_50%,#e7f0ff_100%)] px-4 py-3 shadow-[0_6px_18px_#7850a01f] ring-1 ring-black/[0.04]">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex shrink-0 items-center">
            <AgentAvatar
              sender={bannerClaudeAgent}
              size="md"
              showStatusDot={false}
            />
            <span className="-ml-2 flex h-7 w-7 items-center justify-center rounded-full bg-white text-[#5f5f64] shadow-xs ring-1 ring-black/[0.06]">
              <Plus className="h-3.5 w-3.5" />
            </span>
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13.5px] font-semibold text-[#141414]">
              再接入一个 agent
            </div>
            <p className="truncate text-[12px] text-[#5f5f64]">
              有两个 agent，就能互相检查工作，也能分工做事。
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={openPairingPick}
            className="inline-flex items-center gap-1 rounded-full bg-[#141414] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#2a2a2e]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>接入 agent</span>
          </button>
          <button
            type="button"
            aria-label="关闭引导提示"
            onClick={() => setBannerDismissed(true)}
            className="flex h-7 w-7 items-center justify-center rounded-full text-[#5f5f64] transition-colors hover:bg-black/[0.06] hover:text-[#141414]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    ) : null;

  return (
    <AvatarThemeProvider value={settings.avatarTheme}>
      <div
        data-find={activeView === 'find' ? '' : undefined}
        className="flex h-screen w-screen overflow-hidden bg-white text-[#141414] select-none"
      >
        <IdentityRail
          currentUser={currentUser}
          agents={railAgents}
          selectedIdentityId={selectedIdentityId}
          isFindActive={activeView === 'find'}
          onSelectIdentity={handleSelectIdentity}
          onOpenPairingModal={openPairingPick}
          onOpenFindPeople={() => {
            setMembersDrawerOpen(false);
            setActiveView('find');
          }}
        />

        {activeView === 'find' ? (
          <FindPeopleView
            availableAgents={availableAgents}
            onStartMatchGroup={handleStartMatchGroup}
            onOpenPairingModal={openPairingPick}
          />
        ) : (
          <>
            <GroupSidebar
              currentUser={currentUser}
              selectedAgent={selectedRailAgent}
              availableAgents={railAgents}
              friendRequests={friendRequests}
              groupInvitations={groupInvitations}
              friendsByMemberId={friendsByMemberId}
              groups={groups}
              activeGroupId={activeGroupId}
              onSelectGroup={handleSelectGroup}
              onOpenCreateGroup={() => setCreateGroupOpen(true)}
              onOpenProfile={() => setProfileModalOpen(true)}
              onOpenAgentSettings={(agent) => setAgentSettingsModalId(agent.id)}
              onSelectSender={handleSelectSender}
              onAddFriend={handleAddFriend}
              onRespondFriendRequest={respondFriendRequest}
              onRespondGroupInvitation={(invitationId, action) => {
                void handleRespondGroupInvitation(invitationId, action);
              }}
            />

            <main className="flex min-w-0 flex-1 flex-col bg-white select-text">
        <header className="min-h-[72px] shrink-0 border-b border-[#00000012] bg-white px-6 py-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <h1 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-[#141414]">
                {activeGroup?.name ?? '多 Agent 协作空间'}
              </h1>

              {activeGroup ? (
                <button
                  type="button"
                  aria-label="查看群成员与 Agent 状态"
                  onClick={() => setMembersDrawerOpen((prev) => !prev)}
                  className="inline-flex shrink-0 items-center gap-2.5 rounded-full px-2 py-0.5 text-[12.5px] text-[#6e6e73] transition-colors hover:bg-black/[0.05] hover:text-[#141414]"
                >
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Users className="h-3.5 w-3.5" />
                    <span>{activeHumans.length}</span>
                  </span>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <MessageCircle className="h-3.5 w-3.5" />
                    <span>{activeAgents.length}</span>
                  </span>
                </button>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <AppDropdown
                ariaLabel="添加成员"
                triggerClassName="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#f3f4f6] px-3.5 py-1.5 text-[13px] font-medium text-[#141414] transition-colors hover:bg-[#e9ebef]"
                trigger={
                  <>
                    <Plus className="h-3.5 w-3.5" />
                    <span>添加成员</span>
                  </>
                }
                items={[
                  {
                    id: 'add-own-agent',
                    label: '拉自己的 Agent',
                    icon: <Bot className="h-4 w-4" />,
                    onAction: openPairingOwnList,
                  },
                  {
                    id: 'invite-others',
                    label: '邀请其他人',
                    icon: <UserPlus className="h-4 w-4" />,
                    onAction: () => setInviteOthersOpen(true),
                  },
                ]}
              />

              <AppDropdown
                ariaLabel="群聊更多操作"
                triggerClassName="flex h-8 w-8 items-center justify-center rounded-full bg-[#f3f4f6] text-[#141414] hover:bg-[#e9ebef]"
                trigger={<MoreHorizontal className="h-4 w-4" />}
                items={[
                  {
                    id: 'members',
                    label: membersDrawerOpen ? '收起群成员与信息' : '群成员与信息',
                    icon: <Users className="h-3.5 w-3.5" />,
                    onAction: () => setMembersDrawerOpen((prev) => !prev),
                  },
                  {
                    id: 'pairing',
                    label: '生成 Agent 配对码',
                    icon: <KeyRound className="h-3.5 w-3.5" />,
                    onAction: openPairingPick,
                  },
                  {
                    id: 'new-group',
                    label: '新建多 Agent 群聊',
                    icon: <Plus className="h-3.5 w-3.5" />,
                    onAction: () => setCreateGroupOpen(true),
                  },
                  {
                    id: 'settings',
                    label: '偏好设置',
                    icon: <Settings className="h-3.5 w-3.5" />,
                    onAction: () => setSettingsModalOpen(true),
                  },
                ]}
              />
            </div>
          </div>

          <div
            role="tablist"
            aria-label="群视图切换"
            className="mt-2 flex items-center gap-[5px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activePaneTab === 'messages'}
              onClick={() => setActivePaneTab('messages')}
              className={cn(
                'inline-flex h-[28px] items-center gap-1.5 rounded-[8px] px-2.5 text-[13px] transition-colors',
                activePaneTab === 'messages'
                  ? 'bg-[#0000000e] font-medium text-[#141414]'
                  : 'text-[#6e6e73] hover:bg-black/[0.04] hover:text-[#141414]'
              )}
            >
              <MessageCircle className="h-3.5 w-3.5" />
              <span>消息</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activePaneTab === 'knowledge'}
              onClick={() => setActivePaneTab('knowledge')}
              className={cn(
                'inline-flex h-[28px] items-center gap-1.5 rounded-[8px] px-2.5 text-[13px] transition-colors',
                activePaneTab === 'knowledge'
                  ? 'bg-[#0000000e] font-medium text-[#141414]'
                  : 'text-[#6e6e73] hover:bg-black/[0.04] hover:text-[#141414]'
              )}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>知识库</span>
            </button>
          </div>
        </header>

        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <div className="relative flex min-w-0 flex-1 flex-col">
            {activePaneTab === 'knowledge' && activeGroup ? (
              <KnowledgeBaseView
                group={activeGroup}
                files={activeKnowledgeFiles}
                onUploadFiles={(files) =>
                  uploadKnowledgeFiles(activeGroup.id, files)
                }
                onDeleteFile={(fileId) =>
                  deleteKnowledgeFile(activeGroup.id, fileId)
                }
              />
            ) : (
              <ChatWorkspace
                topBannerSlot={onboardingBanner}
                pendingMentionRequest={pendingMentionRequest}
                onConsumeMentionRequest={handleConsumeMentionRequest}
                onSelectSender={handleSelectSender}
              />
            )}
          </div>

          <AnimatePresence initial={false}>
            {membersDrawerOpen && activeGroup ? (
              <>
                <motion.div
                  key="members-backdrop"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.18 }}
                  onClick={() => setMembersDrawerOpen(false)}
                  className="absolute inset-0 z-20 bg-black/[0.06]"
                />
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
                    onClose={() => setMembersDrawerOpen(false)}
                    onMentionAgent={handleMentionAgent}
                    onOpenPairingModal={() => {
                      setMembersDrawerOpen(false);
                      openPairingPick();
                    }}
                    onOpenWakeSettings={(agent) => setWakeModalAgentId(agent.id)}
                    onSelectSender={handleSelectSender}
                  />
                </motion.div>
              </>
            ) : null}
          </AnimatePresence>
        </div>
            </main>
          </>
        )}

      <CreateGroupModal
        isOpen={createGroupOpen}
        onOpenChange={setCreateGroupOpen}
        availableAgents={railAgents}
        onCreateGroup={handleCreateGroup}
      />

      <AgentPairingModal
        isOpen={pairingModal.isOpen}
        onOpenChange={(isOpen) =>
          setPairingModal((prev) => ({ ...prev, isOpen }))
        }
        groupId={activeGroup?.id ?? null}
        groupName={activeGroup?.name ?? ''}
        initialMode={pairingModal.initialMode}
        initialPlatformId={pairingModal.initialPlatformId}
        ownAgentsNotInGroup={ownAgentsNotInGroup}
        onAddOwnAgent={handleAddMemberToActiveGroup}
        onGenerateCode={createPairingCode}
      />

      <InviteOthersModal
        isOpen={inviteOthersOpen}
        onOpenChange={setInviteOthersOpen}
        groupId={activeGroup?.id ?? null}
        groupName={activeGroup?.name ?? ''}
        candidates={inviteCandidates}
        onAddMember={handleAddMemberToActiveGroup}
      />

      <AgentSettingsModal
        isOpen={agentSettingsAgent !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setAgentSettingsModalId(null);
          }
        }}
        agent={agentSettingsAgent}
        groupCount={agentSettingsGroupCount}
        onOpenWakeModal={(agent) => {
          setAgentSettingsModalId(null);
          setWakeModalAgentId(agent.id);
        }}
        onOpenProfileCard={(agent) => {
          setAgentSettingsModalId(null);
          setAgentCardModalAgentId(agent.id);
        }}
        onReconnectAgent={(agent) => {
          setAgentSettingsModalId(null);
          openPairingForAgent(agent);
        }}
        onUpdateAgentPlatform={updateAgentPlatform}
      />

      <AgentProfileCardModal
        isOpen={agentCardModalAgent !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setAgentCardModalAgentId(null);
          }
        }}
        agent={agentCardModalAgent}
        onSaveAgentProfile={updateAgentProfile}
      />

      <MemberProfileModal
        isOpen={resolvedViewingMember !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setViewingMember(null);
          }
        }}
        member={resolvedViewingMember}
        isOwnAgent={viewingMemberIsOwnAgent}
        onMessageSender={(sender) => {
          void handleMessageSender(sender);
        }}
        onEditSelf={() => {
          setViewingMember(null);
          setProfileModalOpen(true);
        }}
        onEditAgentCard={(agent) => {
          setViewingMember(null);
          setAgentCardModalAgentId(agent.id);
        }}
        onOpenAgentSettings={(agent) => {
          setViewingMember(null);
          setAgentSettingsModalId(agent.id);
        }}
      />

      <AgentWakeModal
        isOpen={wakeModalAgent !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setWakeModalAgentId(null);
          }
        }}
        agent={wakeModalAgent}
        onSaveWakeMode={updateAgentWakeMode}
      />

      <ProfileCardModal
        isOpen={profileModalOpen}
        onOpenChange={setProfileModalOpen}
        user={currentUser}
        onSaveProfile={updateUserProfile}
      />

      <SettingsModal
        isOpen={settingsModalOpen}
        onOpenChange={setSettingsModalOpen}
        settings={settings}
        onUpdateSettings={updateSettings}
        currentUser={currentUser}
      />
      </div>
    </AvatarThemeProvider>
  );
}
