import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  ChatGroup,
  IssueStatusEntry,
  Sender,
  TeamIssue,
} from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import {
  BookOpen,
  Check,
  ChevronDown,
  Clock,
  Kanban,
  MessageCircle,
  PanelRight,
  Plus,
} from 'lucide-react';

export type MainPaneTab = 'messages' | 'knowledge' | 'schedules';

export interface ChatHeaderProps {
  readonly activeGroup: ChatGroup | null;
  readonly title: string;
  readonly directPartner: Sender | null;
  readonly humansCount: number;
  readonly agentsCount: number;
  readonly activePaneTab: MainPaneTab;
  readonly enabledScheduleCount?: number;
  readonly addMembersOpen: boolean;
  readonly membersDrawerOpen: boolean;
  readonly webViewOpen?: boolean;
  readonly previewTabCount?: number;
  readonly boundIssue?: TeamIssue | null;
  readonly issueStatuses?: readonly IssueStatusEntry[];
  readonly onUpdateIssueStatus?: (
    issueId: string,
    statusKey: string
  ) => void | Promise<void>;
  readonly onOpenIssuesBoard?: () => void;
  readonly onToggleWebView?: () => void;
  readonly onSelectDirectPartner: (partner: Sender) => void;
  readonly onToggleMembersDrawer: () => void;
  readonly onToggleAddMembers: (anchorRect: DOMRect) => void;
  readonly onSelectPaneTab: (tab: MainPaneTab) => void;
  readonly updateSlot?: ReactNode;
}

export function ChatHeader({
  activeGroup,
  title,
  directPartner,
  humansCount,
  agentsCount,
  activePaneTab,
  enabledScheduleCount = 0,
  addMembersOpen,
  membersDrawerOpen,
  webViewOpen = false,
  previewTabCount = 0,
  boundIssue = null,
  issueStatuses = [],
  onUpdateIssueStatus,
  onOpenIssuesBoard,
  onToggleWebView,
  onSelectDirectPartner,
  onToggleMembersDrawer,
  onToggleAddMembers,
  onSelectPaneTab,
  updateSlot,
}: ChatHeaderProps) {
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const statusMenuRef = useRef<HTMLDivElement | null>(null);

  const activeIssueStatuses = useMemo(
    () =>
      issueStatuses
        .filter((st) => !st.archivedAt)
        .sort((a, b) => a.position - b.position),
    [issueStatuses]
  );

  const currentIssueStatus = useMemo(
    () =>
      boundIssue
        ? (activeIssueStatuses.find((st) => st.key === boundIssue.status) ??
          issueStatuses.find((st) => st.key === boundIssue.status) ??
          null)
        : null,
    [boundIssue, activeIssueStatuses, issueStatuses]
  );

  useEffect(() => {
    setStatusMenuOpen(false);
  }, [activeGroup?.id, boundIssue?.id]);

  useEffect(() => {
    if (!statusMenuOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setStatusMenuOpen(false);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (statusMenuRef.current?.contains(target)) {
        return;
      }
      setStatusMenuOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [statusMenuOpen]);

  const showIssueBadge = Boolean(activeGroup && boundIssue);
  return (
    <header className="desktop-drag-region ui-header-gradient @container relative z-10 flex h-[56px] shrink-0 items-center justify-between gap-2.5 border-b border-line px-5 @max-[560px]:px-3.5 @max-[480px]:gap-1.5 @max-[480px]:px-3">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <h1 className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.015em] text-ink">
          {activeGroup ? (
            <button
              type="button"
              onClick={() => {
                if (activeGroup.isDirect && directPartner) {
                  onSelectDirectPartner(directPartner);
                } else {
                  onToggleMembersDrawer();
                }
              }}
              className="desktop-no-drag block max-w-full cursor-pointer truncate text-left transition-opacity hover:opacity-75"
            >
              {title}
            </button>
          ) : (
            '多 Agent 协作空间'
          )}
        </h1>

        {activeGroup && !activeGroup.isDirect ? (
          <button
            type="button"
            aria-label="查看群成员与 Agent 状态"
            onClick={onToggleMembersDrawer}
            className="desktop-no-drag inline-flex shrink-0 cursor-pointer items-center rounded-full px-1.5 py-0.5 text-ui-xs font-medium text-ink-muted tabular-nums transition-colors hover:bg-line-subtle hover:text-ink @max-[540px]:hidden"
          >
            <span className="inline-flex items-center gap-1" title={`${humansCount} 人`}>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="text-ink-subtle"
              >
                <circle cx="9" cy="8" r="3.2" />
                <path d="M3 17.6c.5-3 2.9-4.6 6-4.6s5.5 1.6 6 4.6" />
                <path d="M15.6 4.9a3.2 3.2 0 0 1 0 6.1" />
                <path d="M18 13.4c1.6.7 2.6 2.1 3 4.2" />
              </svg>
              {humansCount}
              <span className="sr-only">{humansCount} 人</span>
            </span>
            <span aria-hidden="true" className="mx-1.5 h-[11px] w-px flex-none bg-line-strong" />
            <span className="inline-flex items-center gap-1" title={`${agentsCount} 个 agent`}>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="text-ink-subtle"
              >
                <rect x="4.5" y="7.8" width="15" height="9.8" rx="3.2" />
                <path d="M12 7.8V5.6" />
                <circle cx="12" cy="4.6" r="1.1" fill="currentColor" stroke="none" />
                <path d="M9.4 11.9v1.6M14.6 11.9v1.6" />
              </svg>
              {agentsCount}
              <span className="sr-only">{agentsCount} 个 agent</span>
            </span>
          </button>
        ) : null}

        <span aria-hidden="true" className="h-4 w-px shrink-0 bg-line @max-[480px]:hidden" />

        <div
          role="tablist"
          aria-label="群视图切换"
          className="desktop-no-drag inline-flex shrink-0 items-center gap-0.5 rounded-[9px] bg-surface-subtle p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activePaneTab === 'messages'}
            onClick={() => onSelectPaneTab('messages')}
            className={cn(
              'inline-flex h-[26px] cursor-pointer items-center gap-1 whitespace-nowrap rounded-[7px] px-2 text-ui-xs transition-colors',
              activePaneTab === 'messages'
                ? 'bg-surface font-medium text-ink shadow-card'
                : 'text-ink-muted hover:text-ink'
            )}
          >
            <MessageCircle className="h-3.5 w-3.5 shrink-0 @max-[640px]:hidden" aria-hidden="true" />
            <span>消息</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activePaneTab === 'knowledge'}
            onClick={() => onSelectPaneTab('knowledge')}
            className={cn(
              'inline-flex h-[26px] cursor-pointer items-center gap-1 whitespace-nowrap rounded-[7px] px-2 text-ui-xs transition-colors',
              activePaneTab === 'knowledge'
                ? 'bg-surface font-medium text-ink shadow-card'
                : 'text-ink-muted hover:text-ink'
            )}
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0 @max-[640px]:hidden" aria-hidden="true" />
            <span>知识库</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activePaneTab === 'schedules'}
            onClick={() => onSelectPaneTab('schedules')}
            className={cn(
              'inline-flex h-[26px] cursor-pointer items-center gap-1 whitespace-nowrap rounded-[7px] px-2 text-ui-xs transition-colors',
              activePaneTab === 'schedules'
                ? 'bg-surface font-medium text-ink shadow-card'
                : 'text-ink-muted hover:text-ink'
            )}
          >
            <Clock className="h-3.5 w-3.5 shrink-0 @max-[640px]:hidden" aria-hidden="true" />
            <span>定时任务</span>
            {enabledScheduleCount > 0 ? (
              <span
                data-slot="schedule-count-badge"
                aria-hidden="true"
                className="inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-brand-violet-soft px-1 text-[10px] leading-none font-semibold text-brand-violet tabular-nums"
              >
                {enabledScheduleCount > 99 ? '99+' : enabledScheduleCount}
              </span>
            ) : null}
          </button>
        </div>
      </div>

      <div className="desktop-no-drag flex shrink-0 items-center gap-1.5 @max-[480px]:gap-1">
        {showIssueBadge && boundIssue ? (
          <>
            <div ref={statusMenuRef} className="relative">
              <button
                type="button"
                aria-label={`任务 ${boundIssue.identifier} 状态：${currentIssueStatus?.name ?? boundIssue.status}`}
                aria-haspopup="menu"
                aria-expanded={statusMenuOpen}
                onClick={() => setStatusMenuOpen((prev) => !prev)}
                className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface-muted px-2.5 text-ui-xs font-medium whitespace-nowrap text-ink transition-colors hover:border-line-strong hover:bg-surface-hover"
              >
                <span className="font-mono text-2xs font-semibold text-ink-muted @max-[600px]:hidden">
                  {boundIssue.identifier}
                </span>
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor:
                      currentIssueStatus?.color ?? 'var(--ui-brand-violet)',
                  }}
                />
                <span>{currentIssueStatus?.name ?? boundIssue.status}</span>
                <ChevronDown className="h-3 w-3 shrink-0 text-ink-muted" aria-hidden="true" />
              </button>

              {statusMenuOpen && activeIssueStatuses.length > 0 ? (
                <div
                  role="menu"
                  aria-label="切换任务状态"
                  className="absolute top-[calc(100%+6px)] right-0 z-40 min-w-[168px] rounded-card border border-line bg-surface p-1.5 shadow-popover"
                >
                  {activeIssueStatuses.map((st) => {
                    const isCurrent = st.key === boundIssue.status;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setStatusMenuOpen(false);
                          if (!isCurrent) {
                            void onUpdateIssueStatus?.(boundIssue.id, st.key);
                          }
                        }}
                        className={cn(
                          'flex w-full cursor-pointer items-center justify-between gap-2 rounded-chip px-2.5 py-1.5 text-left text-ui-xs font-medium transition-colors',
                          isCurrent
                            ? 'bg-brand-violet-soft text-brand-violet'
                            : 'text-ink hover:bg-surface-muted'
                        )}
                      >
                        <span className="flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: st.color }}
                          />
                          <span>{st.name}</span>
                        </span>
                        {isCurrent ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-brand-violet" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {onOpenIssuesBoard ? (
              <button
                type="button"
                aria-label="打开任务看板"
                title="打开任务看板"
                onClick={onOpenIssuesBoard}
                className="inline-flex h-[30px] cursor-pointer items-center justify-center gap-1 rounded-full bg-brand-violet-soft px-2.5 text-ui-xs font-semibold whitespace-nowrap text-brand-violet transition-opacity hover:opacity-85 @max-[600px]:w-[30px] @max-[600px]:px-0"
              >
                <Kanban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="@max-[600px]:hidden">看板</span>
              </button>
            ) : null}

            <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-line @max-[480px]:hidden" />
          </>
        ) : null}

        {updateSlot ?? null}

        {activeGroup && !activeGroup.isDirect ? (
          <button
            type="button"
            data-add-members-trigger="true"
            aria-haspopup="menu"
            aria-expanded={addMembersOpen}
            aria-label="添加成员"
            title="添加成员"
            onClick={(event) => onToggleAddMembers(event.currentTarget.getBoundingClientRect())}
            className="inline-flex h-[32px] cursor-pointer items-center gap-1.5 rounded-full bg-surface-subtle px-3 text-ui-sm font-semibold whitespace-nowrap text-ink transition-colors hover:bg-surface-hover active:scale-[0.97] @max-[680px]:w-[32px] @max-[680px]:justify-center @max-[680px]:px-0"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="@max-[680px]:hidden">添加成员</span>
          </button>
        ) : null}

        {onToggleWebView ? (
          <button
            type="button"
            aria-label="切换侧边栏"
            aria-pressed={webViewOpen}
            title={
              webViewOpen
                ? '收起侧边栏 (⇧⌘B)'
                : previewTabCount > 0
                  ? '展开侧边栏 (⇧⌘B)'
                  : '打开侧边栏 (⇧⌘B)'
            }
            onClick={onToggleWebView}
            className={cn(
              'relative inline-flex h-[32px] w-[32px] flex-none cursor-pointer items-center justify-center rounded-full transition-colors active:scale-[0.97]',
              webViewOpen
                ? 'bg-brand-violet-soft text-brand-violet hover:opacity-90'
                : 'bg-surface-subtle text-ink hover:bg-surface-hover'
            )}
          >
            <PanelRight className="h-[16px] w-[16px]" aria-hidden="true" />
            {!webViewOpen && previewTabCount > 0 ? (
              <span
                data-slot="preview-tab-count-badge"
                aria-hidden="true"
                className="pointer-events-none absolute -top-1 -right-1 inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-brand-violet px-1 text-[10px] leading-none font-semibold text-surface tabular-nums ring-2 ring-surface"
              >
                {previewTabCount > 9 ? '9+' : previewTabCount}
              </span>
            ) : null}
          </button>
        ) : null}

        {activeGroup ? (
          <button
            type="button"
            aria-label={activeGroup.isDirect ? '聊天信息' : '群信息'}
            aria-expanded={membersDrawerOpen}
            onClick={onToggleMembersDrawer}
            className="inline-flex h-[32px] w-[32px] flex-none cursor-pointer items-center justify-center rounded-full bg-surface-subtle text-ink transition-colors hover:bg-surface-hover aria-expanded:bg-surface-hover"
          >
            {activeGroup.isDirect ? (
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9.5" />
                <path d="M12 16v-4.5" />
                <circle cx="12" cy="8.2" r="0.8" fill="currentColor" stroke="none" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5.5" cy="12" r="1.9" />
                <circle cx="12" cy="12" r="1.9" />
                <circle cx="18.5" cy="12" r="1.9" />
              </svg>
            )}
          </button>
        ) : null}
      </div>
    </header>
  );
}
