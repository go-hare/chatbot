import { useMemo, useState } from 'react';
import {
  doesMessageMentionAgent,
  doesMessageMentionHuman,
  isAgentSender,
  type AgentSender,
  type ChatGroup,
  type FriendRequest,
  type GroupInvitation,
  type HumanSender,
  type Sender,
} from '@chatbot/shared-domain';
import {
  AgentAvatar,
  AppTooltip,
  GroupMosaicAvatar,
  UnreadBadge,
  cn,
} from '@chatbot/ui';
import { Plus, Settings } from 'lucide-react';
import { resolveAgentPlatformMeta } from './agent-platform-catalog';
import { ContactsPanel } from './contacts-panel';

export interface GroupSidebarProps {
  readonly currentUser: HumanSender | null;
  readonly selectedAgent?: AgentSender | null;
  readonly availableAgents?: readonly AgentSender[];
  readonly friendRequests?: readonly FriendRequest[];
  readonly groupInvitations?: readonly GroupInvitation[];
  readonly friendsByMemberId?: Readonly<Record<string, readonly Sender[]>>;
  readonly groups: readonly ChatGroup[];
  readonly activeGroupId: string | null;
  readonly onSelectGroup: (groupId: string) => void;
  readonly onOpenCreateGroup: () => void;
  readonly onOpenProfile: () => void;
  readonly onOpenAgentSettings?: (agent: AgentSender) => void;
  readonly onSelectSender?: (sender: Sender) => void;
  readonly onAddFriend?: (forMember: Sender) => void;
  readonly onRespondFriendRequest?: (
    requestId: string,
    action: 'accept' | 'ignore'
  ) => void;
  readonly onRespondGroupInvitation?: (
    invitationId: string,
    action: 'accept' | 'ignore'
  ) => void;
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
  friendRequests = [],
  groupInvitations = [],
  friendsByMemberId = {},
  groups,
  activeGroupId,
  onSelectGroup,
  onOpenCreateGroup,
  onOpenProfile,
  onOpenAgentSettings,
  onSelectSender,
  onAddFriend,
  onRespondFriendRequest,
  onRespondGroupInvitation,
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

  const totalPendingRequests = friendRequests.length + groupInvitations.length;

  const selectedAgentPlatformLabel = useMemo(() => {
    if (!selectedAgent) {
      return '';
    }
    const meta = resolveAgentPlatformMeta(selectedAgent);
    return meta.id === 'other'
      ? selectedAgent.badge || meta.displayName
      : meta.displayName;
  }, [selectedAgent]);

  const headerName = selectedAgent
    ? selectedAgent.name
    : (currentUser?.name ?? '我的群聊');
  const headerSubtitle = selectedAgent
    ? sortedGroups.length > 0
      ? `${selectedAgentPlatformLabel} · 在 ${sortedGroups.length} 个群里`
      : `${selectedAgentPlatformLabel} · 还没加入群`
    : '你的全部群';

  const renderGroupRow = (group: ChatGroup, isPinnedSection: boolean) => {
    const isActive = group.id === activeGroupId;
    const agents = group.members.filter(isAgentSender);
    const thinkingCount = agents.filter(
      (agent) => agent.wakeState === 'thinking'
    ).length;
    const isDirectAgentChat = group.members.length <= 2 && agents.length === 1;
    const isDirectChat =
      Boolean(group.isDirect) ||
      (group.isDirect !== false &&
        group.collab === undefined &&
        group.members.length === 2 &&
        agents.length === 1);
    const directPeerForAgent =
      selectedAgent && isDirectChat
        ? (group.members.find((member) => member.id !== selectedAgent.id) ??
          null)
        : null;
    const isDirectWithSelf = Boolean(
      selectedAgent &&
        currentUser &&
        directPeerForAgent &&
        directPeerForAgent.kind === 'human' &&
        (directPeerForAgent.id === currentUser.id ||
          Boolean(directPeerForAgent.isSelf))
    );
    const rowTitle = isDirectWithSelf
      ? '你'
      : (directPeerForAgent?.name ?? group.name);
    const subtitleText =
      thinkingCount > 0
        ? `${thinkingCount} 位 Agent 正在思考…`
        : (group.lastMessagePreview ?? group.topic);
    const hasUnreadMention =
      group.unreadCount > 0 &&
      (selectedAgent
        ? doesMessageMentionAgent(group.lastMessagePreview ?? '', selectedAgent)
        : doesMessageMentionHuman(group.lastMessagePreview ?? '', currentUser));

    return (
      <button
        key={group.id}
        type="button"
        onClick={() => onSelectGroup(group.id)}
        className={cn(
          'group relative flex w-full items-start gap-3 p-[10px] text-left transition-colors',
          isPinnedSection
            ? cn(
                'rounded-none first:rounded-t-[18px] last:rounded-b-[18px]',
                isActive ? 'bg-[#e9e4f8]' : 'hover:bg-[#3c1e8c0a]'
              )
            : cn(
                'rounded-[16px]',
                isActive ? 'bg-[#efeff3]' : 'hover:bg-black/[0.035]'
              )
        )}
      >
        {isActive ? (
          <span
            aria-hidden="true"
            className="absolute top-3 bottom-3 left-0 w-[4px] rounded-r-full bg-[#141414]"
          />
        ) : null}

        {isDirectWithSelf && currentUser ? (
          <AgentAvatar
            sender={currentUser}
            size="md"
            showStatusDot={false}
          />
        ) : directPeerForAgent ? (
          <AgentAvatar
            sender={directPeerForAgent}
            size="md"
            showStatusDot={false}
          />
        ) : (
          <GroupMosaicAvatar
            members={group.members}
            isDirectAgentChat={isDirectAgentChat}
          />
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[13.5px] font-semibold text-[#141414]">
                {rowTitle}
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
                  aria-label={
                    selectedAgent
                      ? `有人提及了 ${selectedAgent.name}`
                      : '有人提及了你'
                  }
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
              'inline-flex h-[32px] flex-1 items-center justify-center gap-1.5 rounded-[9px] text-[13.5px] font-semibold transition-all',
              activeTab === 'contacts'
                ? 'bg-white text-[#141414] shadow-[0_1px_3px_#00000014]'
                : 'text-[#6e6e73] hover:text-[#141414]'
            )}
          >
            <span>通讯录</span>
            {totalPendingRequests > 0 ? (
              <span
                data-testid="contacts-pending-badge"
                className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#ff3b30] px-[5px] text-[10.5px] leading-none font-bold text-white tabular-nums"
              >
                {totalPendingRequests > 99 ? '99+' : totalPendingRequests}
              </span>
            ) : null}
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
                <div className="overflow-hidden rounded-[18px] bg-[#f3effd]">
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
        <ContactsPanel
          currentUser={currentUser}
          selectedAgent={selectedAgent}
          ownAgents={contactAgents}
          friendRequests={friendRequests}
          groupInvitations={groupInvitations}
          friendsByMemberId={friendsByMemberId}
          onAddFriend={(member) => onAddFriend?.(member)}
          onRespondFriendRequest={(requestId, action) =>
            onRespondFriendRequest?.(requestId, action)
          }
          onRespondGroupInvitation={(invitationId, action) =>
            onRespondGroupInvitation?.(invitationId, action)
          }
          onSelectSender={(sender) => onSelectSender?.(sender)}
        />
      )}
    </aside>
  );
}
