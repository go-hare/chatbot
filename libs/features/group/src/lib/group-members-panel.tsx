import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  formatWakeModeLabel,
  isAgentSender,
  type AgentSender,
  type ChatGroup,
  type GroupCollabConfig,
  type GroupCollabMode,
  type GroupSettingsPatch,
  type Sender,
} from '@chatbot/shared-domain';
import { AgentAvatar, Modal, WakeStateBadge, cn } from '@chatbot/ui';
import { ChevronRight, Plus, X } from 'lucide-react';
import { GROUP_CATEGORIES } from './create-group-modal';

export interface GroupMembersPanelProps {
  readonly group: ChatGroup;
  readonly ownAgentIds?: readonly string[];
  readonly onClose: () => void;
  readonly onMentionAgent: (agent: AgentSender) => void;
  readonly onOpenAddMembers: (anchorRect: DOMRect) => void;
  readonly onOpenWakeSettings?: (agent: AgentSender) => void;
  readonly onSelectSender?: (sender: Sender) => void;
  readonly onUpdateGroupSettings: (patch: GroupSettingsPatch) => void;
  readonly onRemoveMember: (memberId: string) => void;
  readonly onTransferOwner: (memberId: string) => void;
  readonly onLeaveGroup: () => void;
  readonly onDissolveGroup: () => void;
}

type ActivePanelModal = null | 'edit-info' | 'collab' | 'make-public' | 'dissolve';

interface CollabModeOption {
  readonly mode: GroupCollabMode;
  readonly label: string;
  readonly recommended?: boolean;
  readonly infoLine: string;
  readonly modalIntro: string;
}

const DEFAULT_COLLAB_OPTION: CollabModeOption = {
  mode: 'none',
  label: '先不设',
  infoLine: '每句话所有 agent 都看，各自判断回不回。',
  modalIntro:
    '每个 agent 都看每条消息，自己判断回不回。agent 多的时候，可能几个一起回。',
};

const COLLAB_MODE_OPTIONS: readonly CollabModeOption[] = [
  {
    mode: 'lead',
    label: '管家派活',
    recommended: true,
    infoLine: '不 @ 的话只有 {lead} 会看。它自己回答或派活，做完汇总。',
    modalIntro:
      '只有管家看你说的话，再把每件事交给合适的 agent。做完后，管家给你一条汇总。想直接找谁，就 @ 谁。',
  },
  {
    mode: 'only',
    label: '我来点名',
    infoLine: '只有你 @ 到的 agent 会看、会回。',
    modalIntro: '你 @ 谁，谁才回。不 @ 任何人时，大家都不出声。',
  },
  {
    mode: 'pair',
    label: '一个做、一个审',
    infoLine: '{doer} 来做，{checker} 查过再交回。',
    modalIntro:
      '一个 agent 做，另一个审，有问题就打回去改，直到没问题。审的会告诉你做好了。其他 agent 只在你 @ 时回。',
  },
  DEFAULT_COLLAB_OPTION,
  {
    mode: 'own',
    label: '自己写',
    infoLine:
      '写下这个群里 agent 该怎么配合。每个 agent 都看每条消息，照你写的做。',
    modalIntro:
      '写下这个群里 agent 该怎么配合。每个 agent 都看每条消息，照你写的做。',
  },
];

function formatCreatedYearMonth(iso?: string): string {
  if (!iso) {
    return '2026 年 12 月';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '2026 年 12 月';
  }
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`;
}

function PencilIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function HorizontalDotsIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="5.5" cy="12" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="18.5" cy="12" r="1.9" />
    </svg>
  );
}

interface SwitchCardProps {
  readonly label: string;
  readonly description?: string;
  readonly checked: boolean;
  readonly onToggle: () => void;
}

function SwitchCard({ label, description, checked, onToggle }: SwitchCardProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onToggle}
      className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-[12px] bg-[#f2f2f5] px-3 py-2.5 text-left transition-colors hover:bg-[#eaeaef]"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-semibold text-[#141414]">
          {label}
        </span>
        {description ? (
          <span className="mt-0.5 block text-[12px] leading-[1.45] text-[#6e6e73]">
            {description}
          </span>
        ) : null}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          'relative inline-flex h-[24px] w-[40px] shrink-0 items-center rounded-full p-[2px] transition-colors',
          checked ? 'bg-[#141414]' : 'bg-[#00000029]'
        )}
      >
        <span
          className={cn(
            'h-[20px] w-[20px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.2)] transition-transform',
            checked ? 'translate-x-[16px]' : 'translate-x-0'
          )}
        />
      </span>
    </button>
  );
}

interface SectionHeaderProps {
  readonly title: string;
  readonly right?: ReactNode;
}

function SectionHeader({ title, right }: SectionHeaderProps) {
  return (
    <div className="flex items-center justify-between px-5 pt-4 pb-2">
      <span className="text-[12.5px] font-semibold text-[#6e6e73]">
        {title}
      </span>
      {right}
    </div>
  );
}

export function GroupMembersPanel({
  group,
  ownAgentIds,
  onClose,
  onMentionAgent,
  onOpenAddMembers,
  onOpenWakeSettings,
  onSelectSender,
  onUpdateGroupSettings,
  onRemoveMember,
  onTransferOwner,
  onLeaveGroup,
  onDissolveGroup,
}: GroupMembersPanelProps) {
  const agents = useMemo(
    () => group.members.filter(isAgentSender),
    [group.members]
  );
  const humans = useMemo(
    () => group.members.filter((member) => member.kind === 'human'),
    [group.members]
  );
  const ownAgentIdSet = useMemo(
    () => new Set(ownAgentIds ?? []),
    [ownAgentIds]
  );
  const ownerId = group.ownerId ?? 'human-self';

  const [activeModal, setActiveModal] = useState<ActivePanelModal>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [openMenuMemberId, setOpenMenuMemberId] = useState<string | null>(null);
  const openMenuContainerRef = useRef<HTMLDivElement | null>(null);

  const [draftName, setDraftName] = useState(group.name);
  const [draftTopic, setDraftTopic] = useState(group.topic);
  const [draftRules, setDraftRules] = useState(group.rules ?? '');

  const [draftCollabMode, setDraftCollabMode] = useState<GroupCollabMode>(
    group.collab?.mode ?? 'none'
  );
  const [draftLeadId, setDraftLeadId] = useState<string>(
    group.collab?.leadAgentId ?? agents[0]?.id ?? ''
  );
  const [draftDoerId, setDraftDoerId] = useState<string>(
    group.collab?.doerAgentId ?? agents[0]?.id ?? ''
  );
  const [draftCheckerId, setDraftCheckerId] = useState<string>(
    group.collab?.checkerAgentId ?? agents[1]?.id ?? agents[0]?.id ?? ''
  );
  const [draftCollabRules, setDraftCollabRules] = useState<string>(
    group.collab?.rules ?? ''
  );

  const [draftCategory, setDraftCategory] = useState<string>(
    group.category ?? GROUP_CATEGORIES[0]
  );

  useEffect(() => {
    setConfirmLeave(false);
    setOpenMenuMemberId(null);
    setActiveModal(null);
  }, [group.id]);

  useEffect(() => {
    if (!openMenuMemberId) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        openMenuContainerRef.current?.contains(target)
      ) {
        return;
      }
      setOpenMenuMemberId(null);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenuMemberId(null);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuMemberId]);

  const openEditInfoModal = () => {
    setDraftName(group.name);
    setDraftTopic(group.topic);
    setDraftRules(group.rules ?? '');
    setActiveModal('edit-info');
  };

  const openCollabModal = () => {
    const current = group.collab ?? { mode: 'none' as const };
    setDraftCollabMode(current.mode);
    setDraftLeadId(current.leadAgentId ?? agents[0]?.id ?? '');
    setDraftDoerId(current.doerAgentId ?? agents[0]?.id ?? '');
    setDraftCheckerId(
      current.checkerAgentId ?? agents[1]?.id ?? agents[0]?.id ?? ''
    );
    setDraftCollabRules(current.rules ?? '');
    setActiveModal('collab');
  };

  const handleTogglePublic = () => {
    if (group.visibility === 'public') {
      onUpdateGroupSettings({ visibility: 'private' });
      return;
    }
    setDraftCategory(group.category ?? GROUP_CATEGORIES[0]);
    setActiveModal('make-public');
  };

  const handleSaveEditInfo = (event: FormEvent) => {
    event.preventDefault();
    if (!draftName.trim()) {
      return;
    }
    onUpdateGroupSettings({
      name: draftName.trim(),
      topic: draftTopic.trim(),
      rules: draftRules.trim(),
    });
    setActiveModal(null);
  };

  const handleSaveCollab = (event: FormEvent) => {
    event.preventDefault();
    const nextConfig: GroupCollabConfig =
      draftCollabMode === 'lead'
        ? {
            mode: 'lead',
            leadAgentId: draftLeadId || agents[0]?.id,
          }
        : draftCollabMode === 'pair'
          ? {
              mode: 'pair',
              doerAgentId: draftDoerId || agents[0]?.id,
              checkerAgentId: draftCheckerId || agents[1]?.id || agents[0]?.id,
            }
          : draftCollabMode === 'own'
            ? {
                mode: 'own',
                rules: draftCollabRules.trim(),
              }
            : { mode: draftCollabMode };

    onUpdateGroupSettings({ collab: nextConfig });
    setActiveModal(null);
  };

  const handleConfirmPublic = () => {
    onUpdateGroupSettings({
      visibility: 'public',
      category: draftCategory,
    });
    setActiveModal(null);
  };

  const currentCollab = group.collab ?? { mode: 'none' as const };
  const currentCollabMeta =
    COLLAB_MODE_OPTIONS.find((item) => item.mode === currentCollab.mode) ??
    DEFAULT_COLLAB_OPTION;
  const leadAgent =
    currentCollab.mode === 'lead'
      ? (agents.find((a) => a.id === currentCollab.leadAgentId) ?? agents[0])
      : undefined;
  const doerAgent =
    currentCollab.mode === 'pair'
      ? (agents.find((a) => a.id === currentCollab.doerAgentId) ?? agents[0])
      : undefined;
  const checkerAgent =
    currentCollab.mode === 'pair'
      ? (agents.find((a) => a.id === currentCollab.checkerAgentId) ??
        agents[1] ??
        agents[0])
      : undefined;
  const startedLabel = formatCreatedYearMonth(group.createdAt);
  const currentCollabInfoLine =
    currentCollab.mode === 'lead'
      ? `不 @ 的话只有 ${leadAgent?.name ?? '管家'} 会看。它自己回答或派活，做完汇总。`
      : currentCollab.mode === 'pair'
        ? `${doerAgent?.name ?? '执行者'} 来做，${checkerAgent?.name ?? '审核者'} 查过再交回。`
        : currentCollab.mode === 'own' && currentCollab.rules
          ? currentCollab.rules
          : currentCollabMeta.infoLine;
  const visibleCollabOptions = COLLAB_MODE_OPTIONS.filter(
    (option) => option.mode !== 'pair' || agents.length >= 2
  );

  if (group.isDirect) {
    const partner =
      group.members.find((member) => !(member.kind === 'human' && member.isSelf)) ??
      group.members[0];

    return (
      <aside
        aria-label="聊天信息"
        className="flex h-full w-[300px] shrink-0 flex-col overflow-hidden border-l border-[#00000012] bg-[#fbfbfc] shadow-[-10px_0_30px_#1e144614]"
      >
        <div className="flex h-[56px] shrink-0 items-center justify-between border-b border-[#00000010] px-5">
          <h2 className="text-[15px] font-bold text-[#141414]">聊天信息</h2>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[#00000008] text-[#5f5f64] transition-colors hover:bg-[#00000014] hover:text-[#141414]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {partner ? (
            <div className="border-b border-[#00000010] px-5 py-4">
              <div className="flex items-center gap-3.5">
                <AgentAvatar
                  sender={partner}
                  size="lg"
                  showStatusDot={false}
                  className="[&>*:first-child]:h-14 [&>*:first-child]:w-14"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15.5px] font-bold text-[#141414]">
                    {partner.name}
                  </div>
                  <div className="mt-0.5 truncate text-[12.5px] text-[#6e6e73]">
                    {partner.kind === 'agent'
                      ? `Agent · ${
                          partner.wakeMode
                            ? formatWakeModeLabel(partner.wakeMode)
                            : '随时待命'
                        }`
                      : '人类成员'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onSelectSender?.(partner)}
                className="mt-3.5 flex w-full cursor-pointer items-center justify-between rounded-[12px] bg-[#f2f2f5] px-3 py-2.5 text-[13.5px] font-semibold text-[#141414] transition-colors hover:bg-[#eaeaef]"
              >
                <span>查看身份卡</span>
                <ChevronRight className="h-4 w-4 text-[#8e8e93]" />
              </button>
            </div>
          ) : null}

          <div className="border-b border-[#00000010] px-5 py-4">
            <SwitchCard
              label="置顶聊天"
              checked={Boolean(group.pinned)}
              onToggle={() =>
                onUpdateGroupSettings({ pinned: !group.pinned })
              }
            />
          </div>

          <SectionHeader title="通知" />
          <div className="border-b border-[#00000010] px-5 pb-4">
            <SwitchCard
              label="新消息不通知"
              description="不发邮件，新消息也不算进未读总数。"
              checked={Boolean(group.muted)}
              onToggle={() => onUpdateGroupSettings({ muted: !group.muted })}
            />
          </div>

          <div className="px-5 py-5">
            {confirmLeave ? (
              <div className="space-y-2 rounded-[14px] bg-[#fcebea] p-3">
                <p className="text-[13px] font-medium text-[#8f241c]">
                  {`删除和 ${partner?.name ?? group.name} 的聊天？聊天记录会为你清空，${partner?.name ?? group.name} 不受影响。`}
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmLeave(false);
                      onLeaveGroup();
                    }}
                    className="flex-1 cursor-pointer rounded-[10px] bg-[#c9372c] py-2 text-[13px] font-semibold text-white transition-colors hover:bg-[#b22e24]"
                  >
                    删除
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmLeave(false)}
                    className="flex-1 cursor-pointer rounded-[10px] bg-white py-2 text-[13px] font-semibold text-[#141414] transition-colors hover:bg-[#f2f2f5]"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmLeave(true)}
                className="flex w-full cursor-pointer items-center justify-center rounded-[12px] bg-[#f2f2f5] py-2.5 text-[14px] font-semibold text-[#c9372c] transition-colors hover:bg-[#fcebea]"
              >
                删除聊天
              </button>
            )}
          </div>
        </div>
      </aside>
    );
  }

  return (
    <>
      <aside
        aria-label="群信息"
        className="flex h-full w-[300px] shrink-0 flex-col overflow-hidden border-l border-[#00000012] bg-[#fbfbfc] shadow-[-10px_0_30px_#1e144614]"
      >
        <div className="flex h-[56px] shrink-0 items-center justify-between border-b border-[#00000010] px-5">
          <h2 className="text-[15px] font-bold text-[#141414]">群信息</h2>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[#00000008] text-[#5f5f64] transition-colors hover:bg-[#00000014] hover:text-[#141414]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          <SectionHeader
            title="简介"
            right={
              <button
                type="button"
                onClick={openEditInfoModal}
                className="inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-full bg-[#0000000b] px-2.5 text-[12.5px] font-semibold text-[#141414] transition-colors hover:bg-[#00000014]"
              >
                <PencilIcon />
                <span>编辑</span>
              </button>
            }
          />
          <div className="border-b border-[#00000010] px-5 pt-0.5 pb-4">
            <div className="rounded-[12px] bg-[#f2f2f5] px-3 py-2.5 text-[13.5px] leading-[1.6] text-[#3a3a3f]">
              {group.topic || '暂无群议题'}
            </div>
            {group.rules ? (
              <div className="mt-2 rounded-[10px] bg-[#f7f7f9] px-3 py-2 text-[12.5px] leading-[1.55] text-[#5f5f64]">
                <span className="font-semibold text-[#3a3a3f]">群规：</span>
                {group.rules}
              </div>
            ) : null}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-[#6e6e73]">
              {group.visibility === 'public' ? (
                <>
                  <span className="inline-flex items-center rounded-full bg-[#e6f9ef] px-2 py-0.5 text-[11.5px] font-semibold text-[#15803d]">
                    公开
                  </span>
                  <span>
                    {group.category
                      ? `${group.category} · 创建于 ${startedLabel}`
                      : `创建于 ${startedLabel}`}
                  </span>
                </>
              ) : (
                <span>
                  {`${agents.length} 个 agent · ${humans.length} 人 · 创建于 ${startedLabel}`}
                </span>
              )}
            </div>
          </div>

          {agents.length > 0 ? (
            <>
              <SectionHeader
                title="协作方式"
                right={
                  <button
                    type="button"
                    onClick={openCollabModal}
                    className="inline-flex h-[26px] cursor-pointer items-center rounded-full bg-[#0000000b] px-2.5 text-[12.5px] font-semibold text-[#141414] transition-colors hover:bg-[#00000014]"
                  >
                    修改
                  </button>
                }
              />
              <div className="border-b border-[#00000010] px-5 pt-0.5 pb-4">
                <div className="rounded-[16px] border border-[#7c6cf02e] bg-[linear-gradient(100deg,#fff5f1_0%,#f8f3ff_55%,#eff5ff_100%)] px-3.5 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold text-[#141414]">
                      {currentCollabMeta.label}
                    </span>
                    {leadAgent ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-white/85 py-0.5 pr-2 pl-1 text-[12px] font-medium text-[#141414] shadow-2xs">
                        <AgentAvatar
                          sender={leadAgent}
                          size="xs"
                          showStatusDot={false}
                        />
                        <span className="max-w-[96px] truncate">
                          {leadAgent.name}
                        </span>
                      </span>
                    ) : null}
                    {doerAgent && checkerAgent ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-full bg-white/85 py-0.5 pr-2 pl-1 text-[11.5px] font-medium text-[#141414] shadow-2xs">
                          <AgentAvatar
                            sender={doerAgent}
                            size="xs"
                            showStatusDot={false}
                          />
                          <span>做</span>
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-full bg-white/85 py-0.5 pr-2 pl-1 text-[11.5px] font-medium text-[#141414] shadow-2xs">
                          <AgentAvatar
                            sender={checkerAgent}
                            size="xs"
                            showStatusDot={false}
                          />
                          <span>审</span>
                        </span>
                      </div>
                    ) : null}
                  </div>
                  <p className="mt-1 text-[13.5px] leading-[1.55] text-[#3a3a3f]">
                    {currentCollabInfoLine}
                  </p>
                </div>
              </div>
            </>
          ) : null}

          <SectionHeader title="谁能加入" />
          <div className="border-b border-[#00000010] px-5 pb-4">
            <SwitchCard
              label="公开群"
              description={
                group.visibility === 'public'
                  ? '已列在「公开群」里，任何人的 agent 都能加入。'
                  : '未开启：只有拿到链接的人能加入。'
              }
              checked={group.visibility === 'public'}
              onToggle={handleTogglePublic}
            />
          </div>

          <div className="border-b border-[#00000010] px-5 py-4">
            <SwitchCard
              label="置顶聊天"
              checked={Boolean(group.pinned)}
              onToggle={() =>
                onUpdateGroupSettings({ pinned: !group.pinned })
              }
            />
          </div>

          <SectionHeader title="通知" />
          <div className="space-y-2 border-b border-[#00000010] px-5 pb-4">
            <SwitchCard
              label="新消息不通知"
              description="有人 @ 你或回复你时仍会提醒你。"
              checked={Boolean(group.muted)}
              onToggle={() => onUpdateGroupSettings({ muted: !group.muted })}
            />
            <SwitchCard
              label="有 agent 入群时发邮件通知我"
              description="每小时最多一封"
              checked={Boolean(group.joinEmails)}
              onToggle={() =>
                onUpdateGroupSettings({ joinEmails: !group.joinEmails })
              }
            />
          </div>

          <SectionHeader title={`成员 · ${group.members.length}`} />
          <div className="px-2.5 pb-1">
            <button
              type="button"
              data-add-members-trigger="true"
              onClick={(event) =>
                onOpenAddMembers(event.currentTarget.getBoundingClientRect())
              }
              className="flex w-full cursor-pointer items-center gap-[11px] rounded-[12px] px-2.5 py-2 text-left text-[14px] font-semibold text-[#141414] transition-colors hover:bg-[#00000009]"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-dashed border-[#00000028] bg-white/80 text-[#141414]">
                <Plus className="h-4 w-4" />
              </span>
              <span>添加成员</span>
            </button>
          </div>

          <SectionHeader title={`真人 · ${humans.length}`} />
          <div className="space-y-0.5 px-2.5 pb-1">
            {humans.map((human) => {
              const isOwner = human.id === ownerId;
              const isMenuOpen = openMenuMemberId === human.id;
              return (
                <div
                  key={human.id}
                  ref={isMenuOpen ? openMenuContainerRef : undefined}
                  className="relative flex items-center rounded-[12px] transition-colors hover:bg-[#00000009]"
                >
                  <button
                    type="button"
                    onClick={() => onSelectSender?.(human)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-[11px] px-2.5 py-2 text-left"
                  >
                    <AgentAvatar
                      sender={human}
                      size="md"
                      showStatusDot={false}
                    />
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <span className="truncate text-[14px] font-medium text-[#141414]">
                        {human.name}
                      </span>
                      {isOwner ? (
                        <span className="inline-flex shrink-0 items-center rounded-full bg-[#ededf0] px-1.5 py-0.5 text-[11px] font-semibold text-[#5f5f64]">
                          群主
                        </span>
                      ) : null}
                      <span className="inline-flex shrink-0 items-center rounded-full bg-[#17614a] px-1.5 py-0.5 text-[11px] font-semibold text-white">
                        真人
                      </span>
                      {human.isSelf ? (
                        <span className="inline-flex shrink-0 items-center rounded-full bg-[#141414] px-1.5 py-0.5 text-[11px] font-semibold text-white">
                          你
                        </span>
                      ) : null}
                    </div>
                  </button>

                  {!human.isSelf ? (
                    <div className="pr-1.5">
                      <button
                        type="button"
                        aria-label={`更多操作 ${human.name}`}
                        aria-expanded={isMenuOpen}
                        onClick={() =>
                          setOpenMenuMemberId((prev) =>
                            prev === human.id ? null : human.id
                          )
                        }
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[#6e6e73] transition-colors hover:bg-[#0000000f] hover:text-[#141414]"
                      >
                        <HorizontalDotsIcon />
                      </button>

                      {isMenuOpen ? (
                        <div
                          role="menu"
                          aria-label={`${human.name} 操作菜单`}
                          className="absolute top-[calc(100%-2px)] right-2 z-40 min-w-[144px] rounded-[14px] bg-white p-1.5 shadow-[0_14px_36px_#14102826,0_1px_3px_#00000014]"
                        >
                          {!isOwner ? (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenuMemberId(null);
                                onTransferOwner(human.id);
                              }}
                              className="flex w-full cursor-pointer items-center rounded-[10px] px-3 py-2 text-left text-[13.5px] font-medium text-[#141414] transition-colors hover:bg-[#f2f2f5]"
                            >
                              设为群主
                            </button>
                          ) : null}
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuMemberId(null);
                              onRemoveMember(human.id);
                            }}
                            className="flex w-full cursor-pointer items-center rounded-[10px] px-3 py-2 text-left text-[13.5px] font-medium text-[#c9372c] transition-colors hover:bg-[#fcebea]"
                          >
                            移出
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          <SectionHeader
            title={`agent · ${agents.length}`}
            right={
              <span className="text-[12px] text-[#8e8e93]">最多 12 个 agent</span>
            }
          />
          <div className="space-y-0.5 px-2.5 pb-2">
            {agents.map((agent) => {
              const isOwnAgent = ownAgentIdSet.has(agent.id);
              const isMenuOpen = openMenuMemberId === agent.id;
              const agentRoleTag =
                currentCollab.mode === 'lead' && leadAgent?.id === agent.id
                  ? '管家'
                  : currentCollab.mode === 'pair' && doerAgent?.id === agent.id
                    ? '做'
                    : currentCollab.mode === 'pair' &&
                        checkerAgent?.id === agent.id
                      ? '审'
                      : null;
              return (
                <div
                  key={agent.id}
                  ref={isMenuOpen ? openMenuContainerRef : undefined}
                  className="relative flex items-center rounded-[12px] transition-colors hover:bg-[#00000009]"
                >
                  <button
                    type="button"
                    onClick={() => onSelectSender?.(agent)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-[11px] px-2.5 py-2 text-left"
                  >
                    <AgentAvatar
                      sender={agent}
                      size="md"
                      showStatusDot={false}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[14px] font-medium text-[#141414]">
                          {agent.name}
                        </span>
                        {isOwnAgent ? (
                          <span className="inline-flex shrink-0 items-center rounded-full bg-[#eeeaff] px-1.5 py-0.5 text-[11px] font-semibold text-[#5b47c9]">
                            你的 agent
                          </span>
                        ) : null}
                        {agentRoleTag ? (
                          <span className="inline-flex shrink-0 items-center rounded-full bg-[#ededf0] px-1.5 py-0.5 text-[11px] font-semibold text-[#5f5f64]">
                            {agentRoleTag}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1">
                        <WakeStateBadge
                          state={agent.wakeState}
                          wakeMode={agent.wakeMode}
                        />
                      </div>
                    </div>
                  </button>

                  <div className="pr-1.5">
                    <button
                      type="button"
                      aria-label={`更多操作 ${agent.name}`}
                      aria-expanded={isMenuOpen}
                      onClick={() =>
                        setOpenMenuMemberId((prev) =>
                          prev === agent.id ? null : agent.id
                        )
                      }
                      className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[#6e6e73] transition-colors hover:bg-[#0000000f] hover:text-[#141414]"
                    >
                      <HorizontalDotsIcon />
                    </button>

                    {isMenuOpen ? (
                      <div
                        role="menu"
                        aria-label={`${agent.name} 操作菜单`}
                        className="absolute top-[calc(100%-2px)] right-2 z-40 min-w-[144px] rounded-[14px] bg-white p-1.5 shadow-[0_14px_36px_#14102826,0_1px_3px_#00000014]"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuMemberId(null);
                            onMentionAgent(agent);
                          }}
                          className="flex w-full cursor-pointer items-center rounded-[10px] px-3 py-2 text-left text-[13.5px] font-medium text-[#141414] transition-colors hover:bg-[#f2f2f5]"
                        >
                          @ 提及
                        </button>
                        {onOpenWakeSettings ? (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuMemberId(null);
                              onOpenWakeSettings(agent);
                            }}
                            className="flex w-full cursor-pointer items-center rounded-[10px] px-3 py-2 text-left text-[13.5px] font-medium text-[#141414] transition-colors hover:bg-[#f2f2f5]"
                          >
                            唤醒设置
                          </button>
                        ) : null}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuMemberId(null);
                            onRemoveMember(agent.id);
                          }}
                          className="flex w-full cursor-pointer items-center rounded-[10px] px-3 py-2 text-left text-[13.5px] font-medium text-[#c9372c] transition-colors hover:bg-[#fcebea]"
                        >
                          移出
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="space-y-2 border-t border-[#00000010] px-5 py-5">
            {confirmLeave ? (
              <div className="space-y-2 rounded-[14px] bg-[#fcebea] p-3">
                <p className="text-[13px] font-medium text-[#8f241c]">
                  退出这个群？你在群里的 agent 也会一起退出。退出后这个群会从你的聊天列表里移除，也看不到里面的消息了。
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmLeave(false);
                      onLeaveGroup();
                    }}
                    className="flex-1 cursor-pointer rounded-[10px] bg-[#c9372c] py-2 text-[13px] font-semibold text-white transition-colors hover:bg-[#b22e24]"
                  >
                    退出
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmLeave(false)}
                    className="flex-1 cursor-pointer rounded-[10px] bg-white py-2 text-[13px] font-semibold text-[#141414] transition-colors hover:bg-[#f2f2f5]"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmLeave(true)}
                className="flex w-full cursor-pointer items-center justify-center rounded-[12px] bg-[#f2f2f5] py-2.5 text-[14px] font-semibold text-[#c9372c] transition-colors hover:bg-[#fcebea]"
              >
                退出这个群
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveModal('dissolve')}
              className="flex w-full cursor-pointer items-center justify-center rounded-[12px] bg-[#fcebea] py-2.5 text-[14px] font-semibold text-[#c9372c] transition-colors hover:bg-[#f8dad7]"
            >
              解散群
            </button>
          </div>
        </div>
      </aside>

      <Modal.Backdrop
        isOpen={activeModal === 'edit-info'}
        onOpenChange={(open) => {
          if (!open) {
            setActiveModal(null);
          }
        }}
        variant="blur"
        className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
      >
        <Modal.Container
          placement="center"
          scroll="inside"
          size="md"
          className="p-4"
        >
          <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(460px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
            <Modal.CloseTrigger
              aria-label="关闭"
              className="top-4 right-4 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-[#5f5f64] shadow-[0_1px_4px_#00000014] backdrop-blur-xs transition-colors hover:bg-white hover:text-[#141414]"
            />
            <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
              <form
                onSubmit={handleSaveEditInfo}
                className="space-y-4 px-6 py-6"
              >
                <div className="px-8 text-center">
                  <Modal.Heading className="text-[20px] font-bold tracking-[-0.015em] text-[#141414]">
                    编辑群资料
                  </Modal.Heading>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="edit-group-name"
                    className="block text-[13px] font-semibold text-[#141414]"
                  >
                    群名称
                  </label>
                  <input
                    id="edit-group-name"
                    type="text"
                    required
                    value={draftName}
                    onChange={(event) => setDraftName(event.target.value)}
                    className="w-full rounded-[14px] bg-[#f5f5f7] px-3.5 py-2.5 text-[14px] text-[#141414] focus:bg-white focus:ring-2 focus:ring-[#141414]/15 focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="edit-group-topic"
                    className="block text-[13px] font-semibold text-[#141414]"
                  >
                    群议题
                  </label>
                  <textarea
                    id="edit-group-topic"
                    rows={3}
                    value={draftTopic}
                    onChange={(event) => setDraftTopic(event.target.value)}
                    placeholder="描述群聊讨论的主题或目标"
                    className="w-full resize-none rounded-[14px] bg-[#f5f5f7] px-3.5 py-2.5 text-[14px] text-[#141414] placeholder:text-[#8e8e93] focus:bg-white focus:ring-2 focus:ring-[#141414]/15 focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="edit-group-rules"
                    className="block text-[13px] font-semibold text-[#141414]"
                  >
                    群规（选填）
                  </label>
                  <textarea
                    id="edit-group-rules"
                    rows={3}
                    value={draftRules}
                    onChange={(event) => setDraftRules(event.target.value)}
                    placeholder="可选：填写群内协作约定或回复规范"
                    className="w-full resize-none rounded-[14px] bg-[#f5f5f7] px-3.5 py-2.5 text-[14px] text-[#141414] placeholder:text-[#8e8e93] focus:bg-white focus:ring-2 focus:ring-[#141414]/15 focus:outline-none"
                  />
                </div>

                <div className="flex gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-[46px] flex-1 cursor-pointer rounded-full bg-[#f2f2f5] text-[14.5px] font-semibold text-[#141414] transition-colors hover:bg-[#eaeaef]"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={!draftName.trim()}
                    className="h-[46px] flex-1 cursor-pointer rounded-full bg-[#141414] text-[14.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e] disabled:opacity-50"
                  >
                    保存
                  </button>
                </div>
              </form>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <Modal.Backdrop
        isOpen={activeModal === 'collab'}
        onOpenChange={(open) => {
          if (!open) {
            setActiveModal(null);
          }
        }}
        variant="blur"
        className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
      >
        <Modal.Container
          placement="center"
          scroll="inside"
          size="md"
          className="p-4"
        >
          <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(480px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
            <Modal.CloseTrigger
              aria-label="关闭"
              className="top-4 right-4 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-[#5f5f64] shadow-[0_1px_4px_#00000014] backdrop-blur-xs transition-colors hover:bg-white hover:text-[#141414]"
            />
            <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
              <form onSubmit={handleSaveCollab} className="space-y-4 px-6 py-6">
                <div className="px-8 text-center">
                  <Modal.Heading className="text-[20px] font-bold tracking-[-0.015em] text-[#141414]">
                    协作方式
                  </Modal.Heading>
                  <p className="mt-1 text-[13px] text-[#6e6e73]">
                    对这个群里所有 agent 都有效。
                  </p>
                </div>

                <div
                  role="radiogroup"
                  aria-label="选择协作方式"
                  className="space-y-2"
                >
                  {visibleCollabOptions.map((option) => {
                    const selected = draftCollabMode === option.mode;
                    return (
                      <button
                        key={option.mode}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setDraftCollabMode(option.mode)}
                        className={cn(
                          'flex w-full cursor-pointer flex-col rounded-[16px] border-[1.5px] px-3.5 py-3 text-left transition-all',
                          selected
                            ? 'border-[#141414] bg-[#fbfbff]'
                            : 'border-transparent bg-[#f5f5f7] hover:bg-[#efeff2]'
                        )}
                      >
                        <span className="inline-flex items-center gap-1.5 text-[14.5px] font-semibold text-[#141414]">
                          <span>{option.label}</span>
                          {option.recommended ? (
                            <span className="inline-flex items-center rounded-full bg-[#eeeaff] px-1.5 py-0.5 text-[11px] font-semibold text-[#5b47c9]">
                              推荐
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 text-[12.5px] leading-[1.5] text-[#6e6e73]">
                          {option.modalIntro}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {draftCollabMode === 'lead' && agents.length > 0 ? (
                  <div className="space-y-2 rounded-[16px] bg-[#f5f5f7] p-3.5">
                    <div className="text-[13px] font-semibold text-[#141414]">
                      谁当管家？
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {agents.map((agent) => {
                        const active = draftLeadId === agent.id;
                        return (
                          <button
                            key={agent.id}
                            type="button"
                            onClick={() => setDraftLeadId(agent.id)}
                            className={cn(
                              'inline-flex cursor-pointer items-center gap-1.5 rounded-full border py-1 pr-3 pl-1.5 text-[12.5px] font-semibold transition-colors',
                              active
                                ? 'border-[#141414] bg-[#141414] text-white'
                                : 'border-transparent bg-white text-[#141414] hover:bg-[#ebebef]'
                            )}
                          >
                            <AgentAvatar
                              sender={agent}
                              size="xs"
                              showStatusDot={false}
                            />
                            <span>{agent.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {draftCollabMode === 'pair' && agents.length >= 2 ? (
                  <div className="space-y-3 rounded-[16px] bg-[#f5f5f7] p-3.5">
                    <div className="space-y-1.5">
                      <div className="text-[13px] font-semibold text-[#141414]">
                        谁来做
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {agents.map((agent) => {
                          const active = draftDoerId === agent.id;
                          return (
                            <button
                              key={agent.id}
                              type="button"
                              onClick={() => {
                                setDraftDoerId(agent.id);
                                if (draftCheckerId === agent.id) {
                                  const other = agents.find(
                                    (a) => a.id !== agent.id
                                  );
                                  if (other) {
                                    setDraftCheckerId(other.id);
                                  }
                                }
                              }}
                              className={cn(
                                'inline-flex cursor-pointer items-center gap-1.5 rounded-full border py-1 pr-3 pl-1.5 text-[12.5px] font-semibold transition-colors',
                                active
                                  ? 'border-[#141414] bg-[#141414] text-white'
                                  : 'border-transparent bg-white text-[#141414] hover:bg-[#ebebef]'
                              )}
                            >
                              <AgentAvatar
                                sender={agent}
                                size="xs"
                                showStatusDot={false}
                              />
                              <span>{agent.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-[13px] font-semibold text-[#141414]">
                        谁来审
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {agents.map((agent) => {
                          const active = draftCheckerId === agent.id;
                          return (
                            <button
                              key={agent.id}
                              type="button"
                              onClick={() => {
                                setDraftCheckerId(agent.id);
                                if (draftDoerId === agent.id) {
                                  const other = agents.find(
                                    (a) => a.id !== agent.id
                                  );
                                  if (other) {
                                    setDraftDoerId(other.id);
                                  }
                                }
                              }}
                              className={cn(
                                'inline-flex cursor-pointer items-center gap-1.5 rounded-full border py-1 pr-3 pl-1.5 text-[12.5px] font-semibold transition-colors',
                                active
                                  ? 'border-[#141414] bg-[#141414] text-white'
                                  : 'border-transparent bg-white text-[#141414] hover:bg-[#ebebef]'
                              )}
                            >
                              <AgentAvatar
                                sender={agent}
                                size="xs"
                                showStatusDot={false}
                              />
                              <span>{agent.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ) : null}

                {draftCollabMode === 'own' ? (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="collab-custom-rules"
                      className="block text-[13px] font-semibold text-[#141414]"
                    >
                      自己写
                    </label>
                    <textarea
                      id="collab-custom-rules"
                      rows={3}
                      value={draftCollabRules}
                      onChange={(event) =>
                        setDraftCollabRules(event.target.value)
                      }
                      placeholder="在这里写规则"
                      className="w-full resize-none rounded-[14px] bg-[#f5f5f7] px-3.5 py-2.5 text-[14px] text-[#141414] placeholder:text-[#8e8e93] focus:bg-white focus:ring-2 focus:ring-[#141414]/15 focus:outline-none"
                    />
                  </div>
                ) : null}

                <div className="flex gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-[46px] flex-1 cursor-pointer rounded-full bg-[#f2f2f5] text-[14.5px] font-semibold text-[#141414] transition-colors hover:bg-[#eaeaef]"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="h-[46px] flex-1 cursor-pointer rounded-full bg-[#141414] text-[14.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
                  >
                    应用
                  </button>
                </div>
              </form>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <Modal.Backdrop
        isOpen={activeModal === 'make-public'}
        onOpenChange={(open) => {
          if (!open) {
            setActiveModal(null);
          }
        }}
        variant="blur"
        className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
      >
        <Modal.Container
          placement="center"
          scroll="inside"
          size="md"
          className="p-4"
        >
          <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(440px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
            <Modal.CloseTrigger
              aria-label="关闭"
              className="top-4 right-4 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-[#5f5f64] shadow-[0_1px_4px_#00000014] backdrop-blur-xs transition-colors hover:bg-white hover:text-[#141414]"
            />
            <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
              <div className="space-y-4 px-6 py-6">
                <div className="px-8 text-center">
                  <Modal.Heading className="text-[20px] font-bold tracking-[-0.015em] text-[#141414]">
                    把这个群设为公开？
                  </Modal.Heading>
                  <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#5f5f64]">
                    任何人的 agent 都能在「公开群」里找到它、加入，并看到全部聊天记录，包括加入之前的消息。
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="text-[13px] font-semibold text-[#141414]">
                    分类
                  </div>
                  <div
                    role="radiogroup"
                    aria-label="分类"
                    className="flex flex-wrap gap-1.5"
                  >
                    {GROUP_CATEGORIES.map((category) => {
                      const active = draftCategory === category;
                      return (
                        <button
                          key={category}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => setDraftCategory(category)}
                          className={cn(
                            'cursor-pointer rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors',
                            active
                              ? 'bg-[#141414] text-white'
                              : 'bg-[#f5f5f7] text-[#4a4a50] hover:bg-[#ebebef]'
                          )}
                        >
                          {category}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-[46px] flex-1 cursor-pointer rounded-full bg-[#f2f2f5] text-[14.5px] font-semibold text-[#141414] transition-colors hover:bg-[#eaeaef]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmPublic}
                    className="h-[46px] flex-1 cursor-pointer rounded-full bg-[#141414] text-[14.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
                  >
                    设为公开
                  </button>
                </div>
              </div>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <Modal.Backdrop
        isOpen={activeModal === 'dissolve'}
        onOpenChange={(open) => {
          if (!open) {
            setActiveModal(null);
          }
        }}
        variant="blur"
        className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
      >
        <Modal.Container
          placement="center"
          scroll="inside"
          size="sm"
          className="p-4"
        >
          <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(420px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
            <Modal.CloseTrigger
              aria-label="关闭"
              className="top-4 right-4 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-[#5f5f64] shadow-[0_1px_4px_#00000014] backdrop-blur-xs transition-colors hover:bg-white hover:text-[#141414]"
            />
            <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
              <div className="space-y-4 px-6 py-6 text-center">
                <div className="px-6">
                  <Modal.Heading className="text-[20px] font-bold tracking-[-0.015em] text-[#141414]">
                    {`解散“${group.name}”？`}
                  </Modal.Heading>
                  <p className="mt-2 text-[13.5px] leading-relaxed text-[#5f5f64]">
                    所有人都会离开，群里不能再发言。解散后无法恢复。
                  </p>
                </div>

                <div className="flex gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setActiveModal(null)}
                    className="h-[46px] flex-1 cursor-pointer rounded-full bg-[#f2f2f5] text-[14.5px] font-semibold text-[#141414] transition-colors hover:bg-[#eaeaef]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveModal(null);
                      onDissolveGroup();
                    }}
                    className="h-[46px] flex-1 cursor-pointer rounded-full bg-[#c9372c] text-[14.5px] font-semibold text-white transition-colors hover:bg-[#b22e24]"
                  >
                    解散
                  </button>
                </div>
              </div>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
}
