import { useMemo, useState } from 'react';
import {
  doesMessageMentionHuman,
  isAgentSender,
  type AgentSender,
  type ChatGroup,
  type HumanSender,
  type Sender,
} from '@chatbot/shared-domain';
import {
  AgentAvatar,
  AppTooltip,
  GroupMosaicAvatar,
  UnreadBadge,
  WakeStateBadge,
  cn,
} from '@chatbot/ui';
import { AtSign, Plus, Settings } from 'lucide-react';

export interface GroupSidebarProps {
  readonly currentUser: HumanSender | null;
  readonly selectedAgent?: AgentSender | null;
  readonly availableAgents?: readonly AgentSender[];
  readonly extraHumanContacts?: readonly HumanSender[];
  readonly groups: readonly ChatGroup[];
  readonly activeGroupId: string | null;
  readonly onSelectGroup: (groupId: string) => void;
  readonly onOpenCreateGroup: () => void;
  readonly onOpenProfile: () => void;
  readonly onOpenAgentSettings?: (agent: AgentSender) => void;
  readonly onContactAgent?: (agent: AgentSender) => void;
  readonly onSelectSender?: (sender: Sender) => void;
}

type SidebarTab = 'chats' | 'contacts';

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function GroupSidebar({
  currentUser,
  selectedAgent = null,
  availableAgents = [],
  extraHumanContacts = [],
  groups,
  activeGroupId,
  onSelectGroup,
  onOpenCreateGroup,
  onOpenProfile,
  onOpenAgentSettings,
  onContactAgent,
  onSelectSender,
}: GroupSidebarProps) {
  const [activeTab, setActiveTab] = useState<SidebarTab>('chats');

  const sortedGroups = useMemo(() => {
    const visible = selectedAgent
      ? groups.filter((group) =>
          group.members.some((member) => member.id === selectedAgent.id)
        )
      : groups;

    return [...visible].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [groups, selectedAgent]);

  const pinnedGroups = useMemo(
    () => sortedGroups.filter((group) => Boolean(group.pinned)),
    [sortedGroups]
  );

  const regularGroups = useMemo(
    () => sortedGroups.filter((group) => !group.pinned),
    [sortedGroups]
  );

  const humanContacts = useMemo(() => {
    const map = new Map<string, HumanSender>();
    if (currentUser) {
      map.set(currentUser.id, currentUser);
    }
    for (const group of groups) {
      for (const member of group.members) {
        if (member.kind === 'human' && !map.has(member.id)) {
          map.set(member.id, member);
        }
      }
    }
    for (const human of extraHumanContacts) {
      if (!map.has(human.id)) {
        map.set(human.id, human);
      }
    }
    return Array.from(map.values());
  }, [currentUser, groups, extraHumanContacts]);

  const contactAgents = useMemo(() => {
    if (availableAgents.length > 0) {
      return availableAgents;
    }
    const map = new Map<string, AgentSender>();
    for (const group of groups) {
      for (const member of group.members) {
        if (member.kind === 'agent' && !map.has(member.id)) {
          map.set(member.id, member);
        }
      }
    }
    return Array.from(map.values());
  }, [availableAgents, groups]);

  const headerName = selectedAgent
    ? selectedAgent.name
    : (currentUser?.name ?? '我的群聊');
  const headerSubtitle = selectedAgent
    ? `${selectedAgent.badge} · 在 ${sortedGroups.length} 个群中`
    : '你的全部群';

  const renderGroupRow = (group: ChatGroup, isPinnedSection: boolean) => {
    const isActive = group.id === activeGroupId;
    const agents = group.members.filter(isAgentSender);
    const thinkingCount = agents.filter(
      (agent) => agent.wakeState === 'thinking'
    ).length;
    const isDirectAgentChat = group.members.length <= 2 && agents.length === 1;
    const subtitleText =
      thinkingCount > 0
        ? `${thinkingCount} 位 Agent 正在思考…`
        : (group.lastMessagePreview ?? group.topic);
    const hasUnreadMention =
      group.unreadCount > 0 &&
      doesMessageMentionHuman(group.lastMessagePreview ?? '', currentUser);

    return (
      <button
        key={group.id}
        type="button"
        onClick={() => onSelectGroup(group.id)}
        className={cn(
          'group relative flex w-full items-start gap-3 rounded-[16px] p-[10px] text-left transition-colors',
          isPinnedSection
            ? isActive
              ? 'bg-[#e9e4f8]'
              : 'hover:bg-[#ebe5fa]/70'
            : isActive
              ? 'bg-[#efeff3]'
              : 'hover:bg-black/[0.035]'
        )}
      >
        {isActive ? (
          <span
            aria-hidden="true"
            className="absolute top-3 bottom-3 left-0 w-[4px] rounded-r-full bg-[#141414]"
          />
        ) : null}

        <GroupMosaicAvatar
          members={group.members}
          isDirectAgentChat={isDirectAgentChat}
        />

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[13.5px] font-semibold text-[#141414]">
                {group.name}
              </span>
              {group.isSample ? (
                <span className="inline-flex shrink-0 items-center rounded-full bg-[#fff1c2] px-[7px] py-[1px] text-[11px] font-semibold text-[#6e5100]">
                  示例
                </span>
              ) : null}
            </div>
            <span className="shrink-0 text-[11px] text-[#0000004d] tabular-nums">
              {formatShortTime(group.updatedAt)}
            </span>
          </div>

          <div className="mt-0.5 flex items-center justify-between gap-2">
            <p className="truncate text-[12px] text-[#6e6e73]">{subtitleText}</p>
            <div className="flex shrink-0 items-center gap-1">
              {hasUnreadMention ? (
                <span
                  aria-label="有人提及了你"
                  className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[#fff4d6] text-[10.5px] font-bold text-[#7a4f00]"
                >
                  @
                </span>
              ) : null}
              <UnreadBadge count={group.unreadCount} />
            </div>
          </div>
        </div>
      </button>
    );
  };

  return (
    <aside className="flex h-full w-[280px] flex-none flex-col overflow-y-auto border-r border-[#0000000f] bg-[linear-gradient(#fff7f1_0,#fcfafb_150px,#fafafb_100%)] p-4 [scrollbar-gutter:stable]">
      <div className="sticky top-[-16px] z-[2] -mx-4 -mt-4 bg-[linear-gradient(#fff7f1_0,#fcfafb_150px)] px-4 pt-4 pb-2">
        <div className="mx-0.5 mt-0.5 mb-3.5 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-[10px]">
            {selectedAgent ? (
              <AgentAvatar
                sender={selectedAgent}
                size="sm"
                showStatusDot={false}
              />
            ) : currentUser ? (
              <button
                type="button"
                aria-label="打开你的资料"
                onClick={onOpenProfile}
                className="shrink-0 cursor-pointer rounded-full transition-opacity hover:opacity-85"
              >
                <AgentAvatar
                  sender={currentUser}
                  size="sm"
                  showStatusDot={false}
                />
              </button>
            ) : null}
            <div className="min-w-0">
              <div className="truncate text-[15px] leading-tight font-bold tracking-[-0.015em] text-[#141414]">
                {headerName}
              </div>
              <div className="mt-0.5 truncate text-[12px] text-[#6e6e73]">
                {headerSubtitle}
              </div>
            </div>
          </div>

          <AppTooltip
            label={selectedAgent ? `${selectedAgent.name} 设置` : '你的资料'}
          >
            <button
              type="button"
              aria-label={
                selectedAgent ? `打开 ${selectedAgent.name} 设置` : '你的资料'
              }
              onClick={
                selectedAgent
                  ? () => onOpenAgentSettings?.(selectedAgent)
                  : onOpenProfile
              }
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#6e6e73] transition-colors hover:bg-black/[0.06] hover:text-[#141414]"
            >
              <Settings className="h-4 w-4" />
            </button>
          </AppTooltip>
        </div>

        <div
          role="tablist"
          aria-label="会话与通讯录切换"
          className="mb-3 flex gap-0.5 rounded-[12px] bg-[#0000000d] p-[3px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'chats'}
            onClick={() => setActiveTab('chats')}
            className={cn(
              'h-[32px] flex-1 rounded-[9px] text-[13.5px] font-semibold transition-all',
              activeTab === 'chats'
                ? 'bg-white text-[#141414] shadow-[0_1px_3px_#00000014]'
                : 'text-[#6e6e73] hover:text-[#141414]'
            )}
          >
            聊天
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'contacts'}
            onClick={() => setActiveTab('contacts')}
            className={cn(
              'h-[32px] flex-1 rounded-[9px] text-[13.5px] font-semibold transition-all',
              activeTab === 'contacts'
                ? 'bg-white text-[#141414] shadow-[0_1px_3px_#00000014]'
                : 'text-[#6e6e73] hover:text-[#141414]'
            )}
          >
            通讯录
          </button>
        </div>

        {activeTab === 'chats' ? (
          <button
            type="button"
            onClick={onOpenCreateGroup}
            className="mb-1.5 flex h-[38px] w-full items-center justify-center gap-1.5 rounded-full border-[1.5px] border-[#141414] bg-white text-[13.5px] font-semibold text-[#141414] transition-colors hover:bg-[#0000000a]"
          >
            <Plus className="h-4 w-4" />
            <span>建群</span>
          </button>
        ) : null}
      </div>

      {activeTab === 'chats' ? (
        <div className="flex flex-col gap-1 pb-4">
          {sortedGroups.length === 0 ? (
            <div className="px-3 py-10 text-center text-[13px] text-[#00000059]">
              暂无相关群聊
            </div>
          ) : (
            <>
              {pinnedGroups.length > 0 ? (
                <div className="space-y-0.5 rounded-[18px] bg-[#f3effd] p-1">
                  {pinnedGroups.map((group) => renderGroupRow(group, true))}
                </div>
              ) : null}

              <div className="space-y-1">
                {regularGroups.map((group) => renderGroupRow(group, false))}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-4 pb-4">
          <div className="space-y-1">
            <div className="px-1 text-[11.5px] font-semibold text-[#6e6e73]">
              我的 AI Agents ({contactAgents.length})
            </div>
            {contactAgents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                onClick={() => {
                  if (onSelectSender) {
                    onSelectSender(agent);
                  } else {
                    onContactAgent?.(agent);
                  }
                }}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-[14px] px-2.5 py-2 text-left transition-colors hover:bg-black/[0.04]"
              >
                <AgentAvatar sender={agent} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-semibold text-[#141414]">
                    {agent.name}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <WakeStateBadge
                      state={agent.wakeState}
                      wakeMode={agent.wakeMode}
                    />
                  </div>
                </div>
                <AtSign className="h-3.5 w-3.5 shrink-0 text-[#0000004d]" />
              </button>
            ))}
          </div>

          <div className="space-y-1">
            <div className="px-1 text-[11.5px] font-semibold text-[#6e6e73]">
              人类协作者 ({humanContacts.length})
            </div>
            {humanContacts.map((human) => (
              <button
                key={human.id}
                type="button"
                onClick={() => onSelectSender?.(human)}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-[14px] px-2.5 py-2 text-left transition-colors hover:bg-black/[0.04]"
              >
                <AgentAvatar sender={human} size="sm" showStatusDot={false} />
                <span className="truncate text-[13px] font-semibold text-[#141414]">
                  {human.name}
                </span>
                {human.isSelf ? (
                  <span className="ml-auto rounded-full bg-[#141414] px-2 py-[1px] text-[10.5px] font-semibold text-white">
                    我
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}
