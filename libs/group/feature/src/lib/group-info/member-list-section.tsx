import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentSender, HumanSender, Sender } from '@chatbot/shared-util-domain';
import { AgentAvatar, WakeStateBadge } from '@chatbot/shared-ui';
import { Plus } from 'lucide-react';
import {
  MAX_GROUP_AGENTS,
  resolveAgentRoleTag,
  type ResolvedCollabSummary,
} from './group-info-helpers';
import { SectionHeader } from './section-header';

export interface MemberListSectionProps {
  readonly groupId: string;
  readonly membersCount: number;
  readonly humans: readonly HumanSender[];
  readonly agents: readonly AgentSender[];
  readonly ownerId: string;
  readonly ownAgentIdSet: ReadonlySet<string>;
  readonly collabSummary: ResolvedCollabSummary;
  readonly onOpenAddMembers: (anchorRect: DOMRect) => void;
  readonly onSelectSender?: (sender: Sender) => void;
  readonly onMentionAgent: (agent: AgentSender) => void;
  readonly onOpenWakeSettings?: (agent: AgentSender) => void;
  readonly onRemoveMember: (memberId: string) => void;
  readonly onTransferOwner: (memberId: string) => void;
}

const MENU_ITEM_CLS =
  'flex w-full cursor-pointer items-center rounded-[10px] px-3 py-2 text-left text-[13.5px] font-medium text-[#141414] transition-colors hover:bg-[#f2f2f5]';
const DANGER_ITEM_CLS =
  'flex w-full cursor-pointer items-center rounded-[10px] px-3 py-2 text-left text-[13.5px] font-medium text-[#c9372c] transition-colors hover:bg-[#fcebea]';

function TagPill({ className, label }: { readonly className: string; readonly label: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${className}`}>
      {label}
    </span>
  );
}

function MemberActionMenu({
  memberName,
  isOpen,
  onToggle,
  children,
}: {
  readonly memberName: string;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  return (
    <div className="pr-1.5">
      <button
        type="button"
        aria-label={`更多操作 ${memberName}`}
        aria-expanded={isOpen}
        onClick={onToggle}
        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[#6e6e73] transition-colors hover:bg-[#0000000f] hover:text-[#141414]"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5.5" cy="12" r="1.9" />
          <circle cx="12" cy="12" r="1.9" />
          <circle cx="18.5" cy="12" r="1.9" />
        </svg>
      </button>
      {isOpen ? (
        <div
          role="menu"
          aria-label={`${memberName} 操作菜单`}
          className="absolute top-[calc(100%-2px)] right-2 z-40 min-w-[144px] rounded-[14px] bg-white p-1.5 shadow-[0_14px_36px_#14102826,0_1px_3px_#00000014]"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

export function MemberListSection({
  groupId,
  membersCount,
  humans,
  agents,
  ownerId,
  ownAgentIdSet,
  collabSummary,
  onOpenAddMembers,
  onSelectSender,
  onMentionAgent,
  onOpenWakeSettings,
  onRemoveMember,
  onTransferOwner,
}: MemberListSectionProps) {
  const [openMenuMemberId, setOpenMenuMemberId] = useState<string | null>(null);
  const openMenuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setOpenMenuMemberId(null);
  }, [groupId]);

  useEffect(() => {
    if (!openMenuMemberId) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && openMenuContainerRef.current?.contains(event.target)) {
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

  const toggleMenu = (memberId: string) =>
    setOpenMenuMemberId((prev) => (prev === memberId ? null : memberId));

  const runAction = (action: () => void) => {
    setOpenMenuMemberId(null);
    action();
  };

  return (
    <>
      <SectionHeader title={`成员 · ${membersCount}`} />
      <div className="px-2.5 pb-1">
        <button
          type="button"
          data-add-members-trigger="true"
          onClick={(event) => onOpenAddMembers(event.currentTarget.getBoundingClientRect())}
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
                <AgentAvatar sender={human} size="md" showStatusDot={false} />
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  <span className="truncate text-[14px] font-medium text-[#141414]">{human.name}</span>
                  {isOwner ? <TagPill className="bg-[#ededf0] text-[#5f5f64]" label="群主" /> : null}
                  <TagPill className="bg-[#17614a] text-white" label="真人" />
                  {human.isSelf ? <TagPill className="bg-[#141414] text-white" label="你" /> : null}
                </div>
              </button>
              {!human.isSelf ? (
                <MemberActionMenu memberName={human.name} isOpen={isMenuOpen} onToggle={() => toggleMenu(human.id)}>
                  {!isOwner ? (
                    <button type="button" role="menuitem" onClick={() => runAction(() => onTransferOwner(human.id))} className={MENU_ITEM_CLS}>
                      设为群主
                    </button>
                  ) : null}
                  <button type="button" role="menuitem" onClick={() => runAction(() => onRemoveMember(human.id))} className={DANGER_ITEM_CLS}>
                    移出
                  </button>
                </MemberActionMenu>
              ) : null}
            </div>
          );
        })}
      </div>

      <SectionHeader
        title={`agent · ${agents.length}`}
        right={<span className="text-[12px] text-[#8e8e93]">{`最多 ${MAX_GROUP_AGENTS} 个 agent`}</span>}
      />
      <div className="space-y-0.5 px-2.5 pb-2">
        {agents.map((agent) => {
          const isOwnAgent = ownAgentIdSet.has(agent.id);
          const isMenuOpen = openMenuMemberId === agent.id;
          const roleTag = resolveAgentRoleTag(collabSummary, agent.id);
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
                <AgentAvatar sender={agent} size="md" showStatusDot={false} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[14px] font-medium text-[#141414]">{agent.name}</span>
                    {isOwnAgent ? <TagPill className="bg-[#eeeaff] text-[#5b47c9]" label="你的 agent" /> : null}
                    {roleTag ? <TagPill className="bg-[#ededf0] text-[#5f5f64]" label={roleTag} /> : null}
                  </div>
                  <div className="mt-1">
                    <WakeStateBadge state={agent.wakeState} wakeMode={agent.wakeMode} />
                  </div>
                </div>
              </button>
              <MemberActionMenu memberName={agent.name} isOpen={isMenuOpen} onToggle={() => toggleMenu(agent.id)}>
                <button type="button" role="menuitem" onClick={() => runAction(() => onMentionAgent(agent))} className={MENU_ITEM_CLS}>
                  @ 提及
                </button>
                {onOpenWakeSettings ? (
                  <button type="button" role="menuitem" onClick={() => runAction(() => onOpenWakeSettings(agent))} className={MENU_ITEM_CLS}>
                    唤醒设置
                  </button>
                ) : null}
                <button type="button" role="menuitem" onClick={() => runAction(() => onRemoveMember(agent.id))} className={DANGER_ITEM_CLS}>
                  移出
                </button>
              </MemberActionMenu>
            </div>
          );
        })}
      </div>
    </>
  );
}
