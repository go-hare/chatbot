import { useMemo, useState, type ReactNode } from 'react';
import {
  doesMessageMentionAgent,
  doesMessageMentionHuman,
  isAgentSender,
  resolveAgentPlatformMeta,
  type AgentSender,
  type ChatGroup,
  type HumanSender,
  type Workspace,
  type WorkspaceMember,
} from '@chatbot/shared-util-domain';
import {
  AgentAvatar,
  AppTooltip,
  GroupMosaicAvatar,
  UnreadBadge,
  cn,
} from '@chatbot/shared-ui';
import { Plus, Settings } from 'lucide-react';
import { WorkspaceSwitcher } from './workspace-switcher';

export interface GroupSidebarProps {
  readonly currentUser: HumanSender | null;
  readonly selectedAgent?: AgentSender | null;
  readonly groups: readonly ChatGroup[];
  readonly activeGroupId: string | null;
  readonly contactsSlot?: ReactNode;
  readonly pendingContactsCount?: number;
  readonly workspaces?: readonly Workspace[];
  readonly activeWorkspaceId?: string;
  readonly workspaceMembers?: readonly WorkspaceMember[];
  readonly organizationAgents?: readonly AgentSender[];
  readonly onSwitchWorkspace?: (workspaceId: string) => void | Promise<void>;
  readonly onCreateWorkspace?: (
    name: string,
    issuePrefix?: string
  ) => void | Promise<void>;
  readonly onSelectGroup: (groupId: string) => void;
  readonly onOpenCreateGroup: () => void;
  readonly onOpenProfile: () => void;
  readonly onOpenAgentSettings?: (agent: AgentSender) => void;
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
  groups,
  activeGroupId,
  contactsSlot,
  pendingContactsCount = 0,
  workspaces,
  activeWorkspaceId,
  workspaceMembers,
  organizationAgents,
  onSwitchWorkspace,
  onCreateWorkspace,
  onSelectGroup,
  onOpenCreateGroup,
  onOpenProfile,
  onOpenAgentSettings,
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
                'rounded-none first:rounded-t-bubble last:rounded-b-bubble',
                isActive ? 'bg-brand-violet-soft' : 'hover:bg-brand-violet/5'
              )
            : cn(
                'rounded-card',
                isActive ? 'bg-surface-hover' : 'hover:bg-line-subtle'
              )
        )}
      >
        {isActive ? (
          <span
            aria-hidden="true"
            className="absolute top-3 bottom-3 left-0 w-[4px] rounded-r-full bg-surface-inverse"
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
              <span className="truncate text-ui-md font-semibold text-ink">
                {rowTitle}
              </span>
              {group.issueId ? (
                <span className="inline-flex shrink-0 items-center rounded-full bg-brand-violet-soft px-[7px] py-[1px] text-2xs font-semibold text-brand-violet">
                  任务
                </span>
              ) : group.isSample ? (
                <span className="inline-flex shrink-0 items-center rounded-full bg-status-warn-bg px-[7px] py-[1px] text-2xs font-semibold text-status-warn-ink">
                  示例
                </span>
              ) : null}
            </div>
            <span className="shrink-0 text-2xs text-ink-faint tabular-nums">
              {formatShortTime(group.updatedAt)}
            </span>
          </div>

          <div className="mt-0.5 flex items-center justify-between gap-2">
            <p className="truncate text-ui-xs text-ink-muted">{subtitleText}</p>
            <div className="flex shrink-0 items-center gap-1">
              {hasUnreadMention ? (
                <span
                  aria-label={
                    selectedAgent
                      ? `有人提及了 ${selectedAgent.name}`
                      : '有人提及了你'
                  }
                  className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full bg-status-warn-bg text-[10.5px] font-bold text-status-warn-ink"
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
    <aside className="ui-list-gradient flex h-full w-[280px] flex-none flex-col overflow-y-auto border-r border-line p-4 [scrollbar-gutter:stable]">
      <div className="ui-list-gradient sticky top-[-16px] z-[2] -mx-4 -mt-4 px-4 pt-4 pb-2">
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
              <div className="truncate text-ui-lg leading-tight font-bold tracking-[-0.015em] text-ink">
                {headerName}
              </div>
              <div className="mt-0.5 truncate text-ui-xs text-ink-muted">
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
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
            >
              <Settings className="h-4 w-4" />
            </button>
          </AppTooltip>
        </div>

        {!selectedAgent && workspaces && workspaces.length > 0 ? (
          <WorkspaceSwitcher
            workspaces={workspaces}
            activeWorkspaceId={activeWorkspaceId}
            members={workspaceMembers}
            agents={organizationAgents}
            onSwitchWorkspace={onSwitchWorkspace}
            onCreateWorkspace={onCreateWorkspace}
          />
        ) : null}

        <div
          role="tablist"
          aria-label="会话与通讯录切换"
          className="mb-3 flex gap-0.5 rounded-item bg-line p-[3px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'chats'}
            onClick={() => setActiveTab('chats')}
            className={cn(
              'h-[32px] flex-1 rounded-[9px] text-ui-md font-semibold transition-all',
              activeTab === 'chats'
                ? 'bg-surface text-ink shadow-card'
                : 'text-ink-muted hover:text-ink'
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
              'inline-flex h-[32px] flex-1 items-center justify-center gap-1.5 rounded-[9px] text-ui-md font-semibold transition-all',
              activeTab === 'contacts'
                ? 'bg-surface text-ink shadow-card'
                : 'text-ink-muted hover:text-ink'
            )}
          >
            <span>通讯录</span>
            {pendingContactsCount > 0 ? (
              <span
                data-testid="contacts-pending-badge"
                className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#ff3b30] px-[5px] text-[10.5px] leading-none font-bold text-white tabular-nums"
              >
                {pendingContactsCount > 99 ? '99+' : pendingContactsCount}
              </span>
            ) : null}
          </button>
        </div>

        {activeTab === 'chats' ? (
          <button
            type="button"
            onClick={onOpenCreateGroup}
            className="mb-1.5 flex h-[38px] w-full items-center justify-center gap-1.5 rounded-full border-[1.5px] border-line-ink bg-surface text-ui-md font-semibold text-ink transition-colors hover:bg-line-subtle"
          >
            <Plus className="h-4 w-4" />
            <span>建群</span>
          </button>
        ) : null}
      </div>

      {activeTab === 'chats' ? (
        <div className="flex flex-col gap-1 pb-4">
          {sortedGroups.length === 0 ? (
            <div className="px-3 py-10 text-center text-ui text-ink-faint">
              暂无相关群聊
            </div>
          ) : (
            <>
              {pinnedGroups.length > 0 ? (
                <div className="overflow-hidden rounded-bubble bg-brand-violet-soft/70">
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
        contactsSlot ?? null
      )}
    </aside>
  );
}
