import { useCallback, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import {
  doesMessageMentionAgent,
  doesMessageMentionHuman,
  isAgentSender,
  resolveAgentPlatformMeta,
  type AgentSender,
  type ChatGroup,
  type HumanSender,
} from '@chatbot/shared-util-domain';
import {
  AgentAvatar,
  AppTooltip,
  ContextMenu,
  GroupMosaicAvatar,
  ScrollArea,
  UnreadBadge,
  cn,
  type ContextMenuItem,
} from '@chatbot/shared-ui';
import {
  Bell,
  BellOff,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleDot,
  EyeOff,
  LogOut,
  Pin,
  PinOff,
  Plus,
  Settings,
  Trash2,
} from 'lucide-react';

export interface GroupSidebarProps {
  readonly currentUser: HumanSender | null;
  readonly selectedAgent?: AgentSender | null;
  readonly groups: readonly ChatGroup[];
  readonly activeGroupId: string | null;
  readonly workspaceNamesById?: Readonly<Record<string, string>>;
  readonly contactsSlot?: ReactNode;
  readonly pendingContactsCount?: number;
  readonly hiddenGroupIds?: readonly string[];
  readonly manualUnreadGroupIds?: readonly string[];
  readonly onSelectGroup: (groupId: string) => void;
  readonly onOpenCreateGroup: () => void;
  readonly onOpenProfile: () => void;
  readonly onOpenAgentSettings?: (agent: AgentSender) => void;
  readonly onTogglePinGroup?: (group: ChatGroup) => void;
  readonly onToggleMuteGroup?: (group: ChatGroup) => void;
  readonly onMarkGroupRead?: (group: ChatGroup) => void;
  readonly onMarkGroupUnread?: (group: ChatGroup) => void;
  readonly onHideGroup?: (group: ChatGroup) => void;
  readonly onUnhideGroup?: (groupId: string) => void;
  readonly onRemoveGroup?: (group: ChatGroup) => void;
}

type SidebarTab = 'chats' | 'contacts';

interface GroupContextMenuState {
  readonly groupId: string;
  readonly x: number;
  readonly y: number;
}

const CONTEXT_MENU_ESTIMATED_WIDTH = 184;
const CONTEXT_MENU_ESTIMATED_HEIGHT = 230;
const CONTEXT_MENU_EDGE_PADDING = 8;

const THINKING_MATRIX_DELAYS = ['0ms', '300ms', '900ms', '600ms'] as const;

function ThinkingMatrixIndicator({
  thinkingAgents,
}: {
  readonly thinkingAgents: readonly AgentSender[];
}) {
  const count = thinkingAgents.length;
  const label =
    count === 1
      ? `${thinkingAgents[0].name} 正在思考…`
      : `${thinkingAgents.map((agent) => agent.name).join('、')} 正在思考…`;

  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      data-slot="group-thinking-indicator"
      className="inline-flex shrink-0 items-center gap-1"
    >
      <span
        aria-hidden="true"
        className="grid grid-cols-2 gap-[2.5px] p-[1px]"
      >
        {THINKING_MATRIX_DELAYS.map((delay, index) => (
          <span
            key={index}
            style={{ animationDelay: delay }}
            className="thinking-matrix-dot h-[4px] w-[4px] rounded-full bg-ink-strong"
          />
        ))}
      </span>
      {count > 1 ? (
        <span className="text-[10px] leading-none font-semibold text-ink-secondary tabular-nums">
          {count}
        </span>
      ) : null}
    </span>
  );
}

function isDirectChatGroup(group: ChatGroup): boolean {
  const agents = group.members.filter(isAgentSender);
  return (
    Boolean(group.isDirect) ||
    (group.isDirect !== false &&
      group.collab === undefined &&
      group.members.length === 2 &&
      agents.length === 1)
  );
}

function resolveRemoveAction(
  group: ChatGroup,
  currentUser: HumanSender | null
): { readonly id: string; readonly label: string; readonly isLeave: boolean } {
  if (isDirectChatGroup(group)) {
    return { id: 'delete-chat', label: '删除聊天', isLeave: false };
  }
  const isOwner = Boolean(
    currentUser && group.ownerId && group.ownerId === currentUser.id
  );
  if (isOwner) {
    return { id: 'dissolve-group', label: '解散群聊', isLeave: false };
  }
  return { id: 'leave-group', label: '退出群聊', isLeave: true };
}

function clampContextMenuPosition(
  clientX: number,
  clientY: number
): { readonly x: number; readonly y: number } {
  if (typeof window === 'undefined') {
    return { x: clientX, y: clientY };
  }
  const maxX =
    window.innerWidth > CONTEXT_MENU_ESTIMATED_WIDTH + CONTEXT_MENU_EDGE_PADDING
      ? window.innerWidth -
        CONTEXT_MENU_ESTIMATED_WIDTH -
        CONTEXT_MENU_EDGE_PADDING
      : clientX;
  const maxY =
    window.innerHeight >
    CONTEXT_MENU_ESTIMATED_HEIGHT + CONTEXT_MENU_EDGE_PADDING
      ? window.innerHeight -
        CONTEXT_MENU_ESTIMATED_HEIGHT -
        CONTEXT_MENU_EDGE_PADDING
      : clientY;
  return {
    x: Math.max(CONTEXT_MENU_EDGE_PADDING, Math.min(clientX, maxX)),
    y: Math.max(CONTEXT_MENU_EDGE_PADDING, Math.min(clientY, maxY)),
  };
}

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
  workspaceNamesById,
  contactsSlot,
  pendingContactsCount = 0,
  hiddenGroupIds,
  manualUnreadGroupIds,
  onSelectGroup,
  onOpenCreateGroup,
  onOpenProfile,
  onOpenAgentSettings,
  onTogglePinGroup,
  onToggleMuteGroup,
  onMarkGroupRead,
  onMarkGroupUnread,
  onHideGroup,
  onUnhideGroup,
  onRemoveGroup,
}: GroupSidebarProps) {
  const [activeTab, setActiveTab] = useState<SidebarTab>('chats');
  const [hiddenExpanded, setHiddenExpanded] = useState(false);
  const [contextMenu, setContextMenu] = useState<GroupContextMenuState | null>(
    null
  );

  const hiddenSet = useMemo(
    () => new Set(hiddenGroupIds ?? []),
    [hiddenGroupIds]
  );

  const manualUnreadSet = useMemo(
    () => new Set(manualUnreadGroupIds ?? []),
    [manualUnreadGroupIds]
  );

  const scopedGroups = useMemo(() => {
    return selectedAgent
      ? groups.filter((group) =>
          group.members.some((member) => member.id === selectedAgent.id)
        )
      : groups;
  }, [groups, selectedAgent]);

  const sortedGroups = useMemo(() => {
    const visible =
      hiddenSet.size > 0
        ? scopedGroups.filter((group) => !hiddenSet.has(group.id))
        : scopedGroups;

    return [...visible].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [scopedGroups, hiddenSet]);

  const hiddenGroups = useMemo(() => {
    if (hiddenSet.size === 0) {
      return [];
    }
    return scopedGroups
      .filter((group) => hiddenSet.has(group.id))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [scopedGroups, hiddenSet]);

  const pinnedGroups = useMemo(
    () => sortedGroups.filter((group) => Boolean(group.pinned)),
    [sortedGroups]
  );

  const regularGroups = useMemo(
    () => sortedGroups.filter((group) => !group.pinned),
    [sortedGroups]
  );

  const hasContextMenuActions = Boolean(
    onTogglePinGroup ||
      onToggleMuteGroup ||
      onMarkGroupRead ||
      onMarkGroupUnread ||
      onHideGroup ||
      onRemoveGroup
  );

  const handleGroupContextMenu = useCallback(
    (groupId: string, event: MouseEvent<HTMLButtonElement>) => {
      if (!hasContextMenuActions) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const { x, y } = clampContextMenuPosition(event.clientX, event.clientY);
      setContextMenu({ groupId, x, y });
    },
    [hasContextMenuActions]
  );

  const contextMenuItems = useMemo<readonly ContextMenuItem[]>(() => {
    if (!contextMenu) {
      return [];
    }
    const targetGroup = groups.find(
      (group) => group.id === contextMenu.groupId
    );
    if (!targetGroup) {
      return [];
    }

    const items: ContextMenuItem[] = [];
    const effectiveUnreadCount =
      targetGroup.unreadCount > 0
        ? targetGroup.unreadCount
        : manualUnreadSet.has(targetGroup.id)
          ? 1
          : 0;

    if (onTogglePinGroup) {
      items.push({
        id: targetGroup.pinned ? 'unpin-group' : 'pin-group',
        label: targetGroup.pinned ? '取消置顶' : '置顶聊天',
        icon: targetGroup.pinned ? (
          <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Pin className="h-3.5 w-3.5" aria-hidden="true" />
        ),
        onSelect: () => onTogglePinGroup(targetGroup),
      });
    }

    if (onToggleMuteGroup) {
      items.push({
        id: targetGroup.muted ? 'unmute-group' : 'mute-group',
        label: targetGroup.muted ? '取消免打扰' : '消息免打扰',
        icon: targetGroup.muted ? (
          <Bell className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
        ),
        onSelect: () => onToggleMuteGroup(targetGroup),
      });
    }

    if (effectiveUnreadCount > 0 && onMarkGroupRead) {
      items.push({
        id: 'mark-read',
        label: '标为已读',
        icon: <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />,
        onSelect: () => onMarkGroupRead(targetGroup),
      });
    } else if (effectiveUnreadCount === 0 && onMarkGroupUnread) {
      items.push({
        id: 'mark-unread',
        label: '标为未读',
        icon: <CircleDot className="h-3.5 w-3.5" aria-hidden="true" />,
        onSelect: () => onMarkGroupUnread(targetGroup),
      });
    }

    if (onHideGroup) {
      items.push({
        id: 'hide-group',
        label: '不显示该聊天',
        icon: <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />,
        onSelect: () => onHideGroup(targetGroup),
      });
    }

    if (onRemoveGroup) {
      const removeAction = resolveRemoveAction(targetGroup, currentUser);
      items.push({
        id: removeAction.id,
        label: removeAction.label,
        icon: removeAction.isLeave ? (
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        ),
        destructive: true,
        onSelect: () => onRemoveGroup(targetGroup),
      });
    }

    return items;
  }, [
    contextMenu,
    groups,
    currentUser,
    manualUnreadSet,
    onTogglePinGroup,
    onToggleMuteGroup,
    onMarkGroupRead,
    onMarkGroupUnread,
    onHideGroup,
    onRemoveGroup,
  ]);

  const contextMenuOpen = Boolean(contextMenu && contextMenuItems.length > 0);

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
    ? scopedGroups.length > 0
      ? `${selectedAgentPlatformLabel} · 在 ${scopedGroups.length} 个群里`
      : `${selectedAgentPlatformLabel} · 还没加入群`
    : '你的全部群';

  const resolveRowTitle = (group: ChatGroup): string => {
    const isDirectChat = isDirectChatGroup(group);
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
    return isDirectWithSelf
      ? '你'
      : (directPeerForAgent?.name ?? group.name);
  };

  const renderGroupRow = (group: ChatGroup, isPinnedSection: boolean) => {
    const isActive = group.id === activeGroupId;
    const agents = group.members.filter(isAgentSender);
    const thinkingAgents = agents.filter(
      (agent) => agent.wakeState === 'thinking'
    );
    const isThinking = thinkingAgents.length > 0;
    const isDirectAgentChat = group.members.length <= 2 && agents.length === 1;
    const isDirectChat = isDirectChatGroup(group);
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
    const rawPreview = (group.lastMessagePreview ?? group.topic ?? '').trim();
    const subtitleText =
      rawPreview.length > 0 ? rawPreview : isThinking ? '正在思考…' : '';
    const workspaceLabel =
      !isDirectChat && group.workspaceId
        ? workspaceNamesById?.[group.workspaceId]
        : undefined;
    const effectiveUnreadCount =
      group.unreadCount > 0
        ? group.unreadCount
        : manualUnreadSet.has(group.id)
          ? 1
          : 0;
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
        onContextMenu={(event) => handleGroupContextMenu(group.id, event)}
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
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              {workspaceLabel ? (
                <span
                  data-testid="group-workspace-pill"
                  title={workspaceLabel}
                  className="inline-flex max-w-[84px] shrink-0 items-center truncate rounded-chip bg-surface-muted px-1.5 py-[1px] text-[10px] font-medium text-ink-subtle"
                >
                  {workspaceLabel}
                </span>
              ) : null}
              <p
                className={cn(
                  'truncate text-ui-xs',
                  isThinking
                    ? 'thinking-shimmer-text font-medium'
                    : 'text-ink-muted'
                )}
              >
                {subtitleText}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {isThinking ? (
                <ThinkingMatrixIndicator thinkingAgents={thinkingAgents} />
              ) : null}
              {group.muted ? (
                <BellOff
                  aria-label="消息免打扰"
                  className="h-3 w-3 shrink-0 text-ink-faint"
                />
              ) : null}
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
              <UnreadBadge count={effectiveUnreadCount} />
            </div>
          </div>
        </div>
      </button>
    );
  };

  return (
    <aside className="ui-list-gradient flex h-full w-[280px] flex-none flex-col overflow-hidden border-r border-line">
      <div className="desktop-drag-region flex-none px-4 pt-4 pb-2">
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
                className="desktop-no-drag shrink-0 cursor-pointer rounded-full transition-opacity hover:opacity-85"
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
            placement="bottom"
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
              className="desktop-no-drag flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
            >
              <Settings className="h-4 w-4" />
            </button>
          </AppTooltip>
        </div>

        <div
          role="tablist"
          aria-label="会话与通讯录切换"
          className="desktop-no-drag mb-3 flex gap-0.5 rounded-item bg-line p-[3px]"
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
            className="desktop-no-drag mb-1.5 flex h-[38px] w-full items-center justify-center gap-1.5 rounded-full border-[1.5px] border-line-ink bg-surface text-ui-md font-semibold text-ink transition-colors hover:bg-line-subtle"
          >
            <Plus className="h-4 w-4" />
            <span>建群</span>
          </button>
        ) : null}
      </div>

      <ScrollArea
        hideScrollBar
        className="min-h-0 flex-1 px-4 pt-1 pb-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div data-slot="group-sidebar-scroll">
          {activeTab === 'chats' ? (
            <div className="flex flex-col gap-1">
              {sortedGroups.length === 0 ? (
                <div className="px-3 py-10 text-center text-ui text-ink-faint">
                  {hiddenGroups.length > 0 ? '全部会话已隐藏' : '暂无相关群聊'}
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

              {hiddenGroups.length > 0 ? (
                <div className="mt-2 border-t border-line pt-2">
                  <button
                    type="button"
                    aria-expanded={hiddenExpanded}
                    onClick={() => setHiddenExpanded((prev) => !prev)}
                    className="flex w-full cursor-pointer items-center justify-between rounded-item px-2.5 py-1.5 text-ui-xs font-medium text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
                  >
                    <span className="flex items-center gap-1.5">
                      <EyeOff
                        className="h-3.5 w-3.5 text-ink-faint"
                        aria-hidden="true"
                      />
                      <span>{`已隐藏 ${hiddenGroups.length} 个会话`}</span>
                    </span>
                    {hiddenExpanded ? (
                      <ChevronDown
                        className="h-3.5 w-3.5 text-ink-faint"
                        aria-hidden="true"
                      />
                    ) : (
                      <ChevronRight
                        className="h-3.5 w-3.5 text-ink-faint"
                        aria-hidden="true"
                      />
                    )}
                  </button>

                  {hiddenExpanded ? (
                    <div className="mt-1 space-y-0.5">
                      {hiddenGroups.map((group) => (
                        <button
                          key={group.id}
                          type="button"
                          onClick={() => {
                            onUnhideGroup?.(group.id);
                            onSelectGroup(group.id);
                          }}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-item px-2.5 py-1.5 text-left text-ui-xs text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
                        >
                          <span className="truncate font-medium">
                            {resolveRowTitle(group)}
                          </span>
                          <span className="shrink-0 text-2xs text-ink-faint">
                            恢复
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            contactsSlot ?? null
          )}
        </div>
      </ScrollArea>

      <ContextMenu
        open={contextMenuOpen}
        x={contextMenu?.x ?? 0}
        y={contextMenu?.y ?? 0}
        items={contextMenuItems}
        onClose={() => setContextMenu(null)}
      />
    </aside>
  );
}
