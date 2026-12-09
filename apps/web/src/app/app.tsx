import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChatWorkspace, useChatStore } from '@chatbot/feature-chat';
import {
  AgentPairingModal,
  CreateGroupModal,
  GroupMembersPanel,
  GroupSidebar,
} from '@chatbot/feature-group';
import { SettingsModal } from '@chatbot/feature-settings';
import {
  isAgentSender,
  type AgentSender,
  type CreateGroupInput,
} from '@chatbot/shared-domain';
import {
  AppDropdown,
  AppTooltip,
  PACHAT_TOKENS,
  cn,
} from '@chatbot/ui';
import { AnimatePresence, motion } from 'framer-motion';
import {
  KeyRound,
  MoreHorizontal,
  PanelRight,
  Plus,
  Settings,
} from 'lucide-react';

export function App() {
  const initialize = useChatStore((s) => s.initialize);
  const currentUser = useChatStore((s) => s.currentUser);
  const availableAgents = useChatStore((s) => s.availableAgents);
  const groups = useChatStore((s) => s.groups);
  const activeGroupId = useChatStore((s) => s.activeGroupId);
  const settings = useChatStore((s) => s.settings);
  const selectGroup = useChatStore((s) => s.selectGroup);
  const createGroup = useChatStore((s) => s.createGroup);
  const createPairingCode = useChatStore((s) => s.createPairingCode);
  const updateSettings = useChatStore((s) => s.updateSettings);

  const [membersPanelOpen, setMembersPanelOpen] = useState(true);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [pairingModalOpen, setPairingModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [pendingMentionRequest, setPendingMentionRequest] = useState<{
    readonly name: string;
    readonly nonce: number;
  } | null>(null);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  const activeGroup = useMemo(
    () => groups.find((group) => group.id === activeGroupId) ?? null,
    [groups, activeGroupId]
  );

  const activeAgents = useMemo(
    () => (activeGroup?.members ?? []).filter(isAgentSender),
    [activeGroup]
  );

  const handleCreateGroup = useCallback(
    async (input: CreateGroupInput) => {
      await createGroup(input);
    },
    [createGroup]
  );

  const handleMentionAgent = useCallback((agent: AgentSender) => {
    setPendingMentionRequest({ name: agent.name, nonce: Date.now() });
  }, []);

  const handleConsumeMentionRequest = useCallback(() => {
    setPendingMentionRequest(null);
  }, []);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-white text-[#000000db] select-none">
      <GroupSidebar
        currentUser={currentUser}
        groups={groups}
        activeGroupId={activeGroupId}
        onSelectGroup={(id) => {
          void selectGroup(id);
        }}
        onOpenCreateGroup={() => setCreateGroupOpen(true)}
        onOpenSettings={() => setSettingsModalOpen(true)}
      />

      <main className="flex min-w-0 flex-1 flex-col bg-[#fcfdff] bg-[radial-gradient(circle_at_15%_10%,rgba(59,130,246,0.07),transparent_38%),radial-gradient(circle_at_88%_18%,rgba(236,72,153,0.06),transparent_36%),radial-gradient(circle_at_50%_92%,rgba(99,102,241,0.05),transparent_42%)] select-text">
        <header className="flex h-[60px] shrink-0 items-center justify-between border-b border-indigo-950/[0.07] bg-white/80 px-5 backdrop-blur-xl">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-[#000000db]">
                {activeGroup?.name ?? '多 Agent 协作空间'}
              </h1>
              {activeAgents.length > 0 ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-500/20">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  <span>{activeAgents.length} Agents 在线</span>
                </span>
              ) : null}
            </div>
            {activeGroup?.topic ? (
              <p className="truncate text-[12px] text-slate-500">
                {activeGroup.topic}
              </p>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
            <AppTooltip label={membersPanelOpen ? '收起成员面板' : '展开成员面板'}>
              <button
                type="button"
                aria-label="切换成员面板"
                onClick={() => setMembersPanelOpen((prev) => !prev)}
                className={cn(
                  'flex h-8 w-8 items-center justify-center rounded-full transition-colors',
                  membersPanelOpen
                    ? 'bg-indigo-50 text-indigo-600'
                    : 'text-slate-500 hover:bg-indigo-50/70 hover:text-indigo-600'
                )}
              >
                <PanelRight className="h-4 w-4" />
              </button>
            </AppTooltip>

            <AppDropdown
              ariaLabel="群聊更多操作"
              triggerClassName="flex h-8 w-8 items-center justify-center rounded-full text-slate-500 hover:bg-indigo-50/70 hover:text-indigo-600"
              trigger={<MoreHorizontal className="h-4 w-4" />}
              items={[
                {
                  id: 'pairing',
                  label: '生成 Agent 配对码',
                  icon: <KeyRound className="h-3.5 w-3.5" />,
                  onAction: () => setPairingModalOpen(true),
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
        </header>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col">
            <ChatWorkspace
              pendingMentionRequest={pendingMentionRequest}
              onConsumeMentionRequest={handleConsumeMentionRequest}
            />
          </div>

          <AnimatePresence initial={false}>
            {membersPanelOpen && activeGroup ? (
              <motion.div
                initial={{ width: 0, opacity: 0 }}
                animate={{ width: 296, opacity: 1 }}
                exit={{ width: 0, opacity: 0 }}
                transition={{ duration: 0.24, ease: PACHAT_TOKENS.easing }}
                className="h-full shrink-0 overflow-hidden"
              >
                <GroupMembersPanel
                  group={activeGroup}
                  onClose={() => setMembersPanelOpen(false)}
                  onMentionAgent={handleMentionAgent}
                  onOpenPairingModal={() => setPairingModalOpen(true)}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </main>

      <CreateGroupModal
        isOpen={createGroupOpen}
        onOpenChange={setCreateGroupOpen}
        availableAgents={availableAgents}
        onCreateGroup={handleCreateGroup}
      />

      <AgentPairingModal
        isOpen={pairingModalOpen}
        onOpenChange={setPairingModalOpen}
        groupId={activeGroup?.id ?? null}
        groupName={activeGroup?.name ?? ''}
        onGenerateCode={createPairingCode}
      />

      <SettingsModal
        isOpen={settingsModalOpen}
        onOpenChange={setSettingsModalOpen}
        settings={settings}
        onUpdateSettings={updateSettings}
      />
    </div>
  );
}
