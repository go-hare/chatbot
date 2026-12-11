import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { AgentSender, HumanSender } from '@chatbot/shared-util-domain';
import {
  AgentAvatar,
  ContextMenu,
  cn,
  type ContextMenuItem,
} from '@chatbot/shared-ui';
import {
  Building2,
  Kanban,
  LogOut,
  MessageSquare,
  Plus,
  Settings,
  SlidersHorizontal,
  User,
} from 'lucide-react';

export interface IdentityRailProps {
  readonly currentUser: HumanSender | null;
  readonly agents: readonly AgentSender[];
  readonly selectedIdentityId: 'self' | string;
  readonly isFindActive?: boolean;
  readonly isIssuesActive?: boolean;
  readonly isWorkspaceActive?: boolean;
  readonly activeWorkspaceName?: string;
  readonly openIssuesCount?: number;
  readonly topInsetForTrafficLights?: boolean;
  readonly onSelectIdentity: (id: 'self' | string) => void;
  readonly onOpenPairingModal: () => void;
  readonly onOpenIssues?: () => void;
  readonly onOpenWorkspace?: () => void;
  readonly onOpenFindPeople: () => void;
  readonly onOpenProfile?: () => void;
  readonly onOpenSettings?: () => void;
  readonly onLogout?: () => void | Promise<void>;
  readonly onStartDirectChat?: (agent: AgentSender) => void;
  readonly onOpenAgentSettings?: (agent: AgentSender) => void;
}

interface AgentContextMenuState {
  readonly agentId: string;
  readonly x: number;
  readonly y: number;
}

const AGENT_CONTEXT_MENU_ESTIMATED_WIDTH = 176;
const AGENT_CONTEXT_MENU_ESTIMATED_HEIGHT = 96;
const AGENT_CONTEXT_MENU_EDGE_PADDING = 8;

function clampAgentContextMenuPosition(
  clientX: number,
  clientY: number
): { readonly x: number; readonly y: number } {
  if (typeof window === 'undefined') {
    return { x: clientX, y: clientY };
  }
  const maxX =
    window.innerWidth >
    AGENT_CONTEXT_MENU_ESTIMATED_WIDTH + AGENT_CONTEXT_MENU_EDGE_PADDING
      ? window.innerWidth -
        AGENT_CONTEXT_MENU_ESTIMATED_WIDTH -
        AGENT_CONTEXT_MENU_EDGE_PADDING
      : clientX;
  const maxY =
    window.innerHeight >
    AGENT_CONTEXT_MENU_ESTIMATED_HEIGHT + AGENT_CONTEXT_MENU_EDGE_PADDING
      ? window.innerHeight -
        AGENT_CONTEXT_MENU_ESTIMATED_HEIGHT -
        AGENT_CONTEXT_MENU_EDGE_PADDING
      : clientY;
  return {
    x: Math.max(AGENT_CONTEXT_MENU_EDGE_PADDING, Math.min(clientX, maxX)),
    y: Math.max(AGENT_CONTEXT_MENU_EDGE_PADDING, Math.min(clientY, maxY)),
  };
}

function wakePillConfig(agent: AgentSender): {
  readonly label: string;
  readonly dotClass: string;
  readonly pillClass: string;
} {
  if (agent.wakeState === 'thinking') {
    return {
      label: '思考中',
      dotClass: 'bg-sky-500 animate-pulse',
      pillClass: 'bg-sky-100 text-sky-700',
    };
  }
  if (agent.wakeMode?.kind === 'paused' || agent.wakeState === 'offline') {
    return {
      label: agent.wakeMode?.kind === 'paused' ? '已暂停' : '离线',
      dotClass: 'bg-ink-subtle',
      pillClass: 'bg-surface-subtle text-ink-muted',
    };
  }
  if (agent.wakeMode?.kind === 'checkin' || agent.wakeState === 'fallback') {
    return {
      label: '定时巡检',
      dotClass: 'bg-status-warn',
      pillClass: 'bg-status-warn-bg text-status-warn-ink',
    };
  }
  return {
    label: '随时待命',
    dotClass: 'bg-status-online',
    pillClass: 'bg-status-online-bg text-status-online-ink',
  };
}

export function IdentityRail({
  currentUser,
  agents,
  selectedIdentityId,
  isFindActive = false,
  isIssuesActive = false,
  isWorkspaceActive = false,
  activeWorkspaceName,
  openIssuesCount = 0,
  topInsetForTrafficLights = false,
  onSelectIdentity,
  onOpenPairingModal,
  onOpenIssues,
  onOpenWorkspace,
  onOpenFindPeople,
  onOpenProfile,
  onOpenSettings,
  onLogout,
  onStartDirectChat,
  onOpenAgentSettings,
}: IdentityRailProps) {
  const isSelfSelected =
    !isFindActive &&
    !isIssuesActive &&
    !isWorkspaceActive &&
    selectedIdentityId === 'self';
  const starGradId = useId();
  const railRef = useRef<HTMLElement | null>(null);
  const accountButtonRef = useRef<HTMLButtonElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [agentContextMenu, setAgentContextMenu] =
    useState<AgentContextMenuState | null>(null);
  const [menuPosition, setMenuPosition] = useState<{
    readonly left: number;
    readonly bottom: number;
  }>({ left: 92, bottom: 16 });

  const updateMenuPosition = useCallback(() => {
    const railRect = railRef.current?.getBoundingClientRect();
    const btnRect = accountButtonRef.current?.getBoundingClientRect();
    const left = railRect ? railRect.right + 8 : 92;
    const bottom =
      btnRect && typeof window !== 'undefined'
        ? Math.max(8, window.innerHeight - btnRect.bottom)
        : 16;
    setMenuPosition({ left, bottom });
  }, []);

  useEffect(() => {
    if (!currentUser) {
      setAccountMenuOpen(false);
    }
  }, [currentUser]);

  useEffect(() => {
    if (!accountMenuOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setAccountMenuOpen(false);
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (
        accountMenuRef.current?.contains(target) ||
        accountButtonRef.current?.contains(target)
      ) {
        return;
      }
      setAccountMenuOpen(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', updateMenuPosition);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', updateMenuPosition);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [accountMenuOpen, updateMenuPosition]);

  const handleToggleAccountMenu = () => {
    if (accountMenuOpen) {
      setAccountMenuOpen(false);
      return;
    }
    setAgentContextMenu(null);
    updateMenuPosition();
    setAccountMenuOpen(true);
  };

  const hasAgentContextMenuActions = Boolean(
    onStartDirectChat || onOpenAgentSettings
  );

  const handleAgentContextMenu = useCallback(
    (agentId: string, event: MouseEvent<HTMLButtonElement>) => {
      if (!hasAgentContextMenuActions) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setAccountMenuOpen(false);
      const { x, y } = clampAgentContextMenuPosition(
        event.clientX,
        event.clientY
      );
      setAgentContextMenu({ agentId, x, y });
    },
    [hasAgentContextMenuActions]
  );

  const agentContextMenuItems = useMemo<readonly ContextMenuItem[]>(() => {
    if (!agentContextMenu) {
      return [];
    }
    const targetAgent = agents.find(
      (agent) => agent.id === agentContextMenu.agentId
    );
    if (!targetAgent) {
      return [];
    }

    const items: ContextMenuItem[] = [];
    if (onStartDirectChat) {
      items.push({
        id: 'start-direct-chat',
        label: '发起单聊',
        icon: <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />,
        onSelect: () => onStartDirectChat(targetAgent),
      });
    }
    if (onOpenAgentSettings) {
      items.push({
        id: 'open-agent-settings',
        label: 'Agent 设置',
        icon: <Settings className="h-3.5 w-3.5" aria-hidden="true" />,
        onSelect: () => onOpenAgentSettings(targetAgent),
      });
    }
    return items;
  }, [agentContextMenu, agents, onStartDirectChat, onOpenAgentSettings]);

  const agentContextMenuOpen = Boolean(
    agentContextMenu && agentContextMenuItems.length > 0
  );

  return (
    <nav
      ref={railRef}
      aria-label="身份与 Agent 导航"
      data-traffic-light-inset={topInsetForTrafficLights ? 'true' : undefined}
      className={cn(
        'ui-rail-gradient relative flex h-full w-[84px] flex-none flex-col overflow-hidden border-r border-line px-[6px]',
        topInsetForTrafficLights ? 'pt-[42px] pb-4' : 'py-4'
      )}
    >
      {topInsetForTrafficLights ? (
        <div
          aria-hidden="true"
          data-slot="identity-rail-drag-strip"
          className="desktop-drag-region absolute inset-x-0 top-0 h-[42px]"
        />
      ) : null}
      <div className="desktop-no-drag flex flex-none flex-col items-center pb-2">
        {currentUser ? (
          <button
            type="button"
            aria-label={`切换到 ${currentUser.name}（我）`}
            aria-current={isSelfSelected ? 'true' : undefined}
            onClick={() => onSelectIdentity('self')}
            className="group relative flex w-[72px] flex-col items-center gap-1.5 rounded-control px-0.5 pt-1.5 pb-2 transition-colors hover:bg-line-subtle"
          >
            {isSelfSelected ? (
              <span
                aria-hidden="true"
                className="absolute top-[14px] -left-[6px] h-[32px] w-[4px] rounded-r-[4px] bg-surface-inverse"
              />
            ) : null}
            <div
              className={cn(
                'rounded-full transition-shadow',
                isSelfSelected
                  ? 'ring-2 ring-line-ink ring-offset-2 ring-offset-surface'
                  : 'group-hover:ring-1 group-hover:ring-line-strong group-hover:ring-offset-2 group-hover:ring-offset-surface'
              )}
            >
              <AgentAvatar
                sender={currentUser}
                size="lg"
                showStatusDot={false}
              />
            </div>
            <span
              className={cn(
                'line-clamp-2 text-center text-2xs leading-[1.25] font-semibold',
                isSelfSelected ? 'text-ink' : 'text-ink-secondary'
              )}
            >
              我
            </span>
          </button>
        ) : null}

        <div
          aria-hidden="true"
          className="mt-2.5 h-[1px] w-[40px] shrink-0 bg-line-strong"
        />
      </div>

      <div
        data-slot="identity-rail-agents-scroll"
        className="desktop-no-drag -mx-[6px] flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-x-hidden overflow-y-auto px-[6px] py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {agents.map((agent) => {
          const isSelected =
            !isFindActive &&
            !isIssuesActive &&
            !isWorkspaceActive &&
            selectedIdentityId === agent.id;
          const wakePill = wakePillConfig(agent);

          return (
            <button
              key={agent.id}
              type="button"
              aria-label={`查看 ${agent.badge} 参与的群`}
              aria-current={isSelected ? 'true' : undefined}
              onClick={() => onSelectIdentity(isSelected ? 'self' : agent.id)}
              onContextMenu={(event) => handleAgentContextMenu(agent.id, event)}
              className="group relative flex w-[72px] flex-col items-center gap-1 rounded-control px-0.5 pt-1.5 pb-2 transition-colors hover:bg-line-subtle"
            >
              {isSelected ? (
                <span
                  aria-hidden="true"
                  className="absolute top-[14px] -left-[6px] h-[32px] w-[4px] rounded-r-[4px] bg-surface-inverse"
                />
              ) : null}

              <div className="flex flex-col items-center">
                <div
                  className={cn(
                    'rounded-full transition-shadow',
                    isSelected
                      ? 'ring-2 ring-line-ink ring-offset-2 ring-offset-surface'
                      : 'group-hover:ring-1 group-hover:ring-line-strong group-hover:ring-offset-2 group-hover:ring-offset-surface'
                  )}
                >
                  <AgentAvatar
                    sender={agent}
                    size="lg"
                    showStatusDot={false}
                  />
                </div>

                <span
                  className={cn(
                    'relative z-10 -mt-2 inline-flex items-center gap-1 rounded-full px-1.5 py-[1px] text-[9.5px] leading-tight font-medium whitespace-nowrap shadow-2xs ring-1 ring-surface',
                    wakePill.pillClass
                  )}
                >
                  <span
                    className={cn('h-1.5 w-1.5 rounded-full', wakePill.dotClass)}
                  />
                  <span>{wakePill.label}</span>
                </span>
              </div>

              <span
                className={cn(
                  'line-clamp-2 max-w-[68px] text-center text-2xs leading-[1.25] font-semibold',
                  isSelected ? 'text-ink' : 'text-ink-secondary'
                )}
              >
                {agent.badge}
              </span>
            </button>
          );
        })}

        <button
          type="button"
          aria-label="接入 agent"
          onClick={onOpenPairingModal}
          className="group flex w-[72px] flex-col items-center gap-1.5 rounded-control px-0.5 pt-1.5 pb-2"
        >
          <span className="flex h-[44px] w-[44px] items-center justify-center rounded-full border-[1.5px] border-dashed border-ink-faint bg-transparent text-ink-secondary transition-all group-hover:border-solid group-hover:bg-surface group-hover:text-ink">
            <Plus className="h-4 w-4" />
          </span>
          <span className="line-clamp-2 text-center text-2xs leading-[1.25] font-semibold text-ink-secondary group-hover:text-ink">
            接入 agent
          </span>
        </button>
      </div>

      <div className="flex flex-none flex-col items-center pt-2">
        <div
          aria-hidden="true"
          className="mb-2.5 h-[1px] w-[40px] shrink-0 bg-line-strong"
        />

        <button
          type="button"
          aria-label="看板"
          title="团队任务看板"
          aria-current={isIssuesActive ? 'true' : undefined}
          onClick={() => onOpenIssues?.()}
          className="group relative flex w-[72px] flex-col items-center gap-1.5 rounded-control px-0.5 py-1.5 transition-colors hover:bg-line-subtle"
        >
          {isIssuesActive ? (
            <span
              aria-hidden="true"
              className="absolute top-[10px] -left-[6px] h-[32px] w-[4px] rounded-r-[4px] bg-surface-inverse"
            />
          ) : null}
          <span
            className={cn(
              'relative flex h-[42px] w-[42px] items-center justify-center rounded-control border transition-all duration-200',
              isIssuesActive
                ? 'border-brand-violet/25 bg-brand-violet-soft text-brand-violet ring-2 ring-line-ink ring-offset-2 ring-offset-surface'
                : 'border-line bg-surface text-ink-secondary shadow-card group-hover:-translate-y-0.5 group-hover:text-ink'
            )}
          >
            <Kanban className="h-5 w-5" />
            {openIssuesCount > 0 ? (
              <span
                data-testid="rail-issues-count"
                aria-label={`${openIssuesCount} 项进行中任务`}
                className="absolute -top-1 -right-1 inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-brand-violet px-1 text-[9.5px] leading-none font-bold text-surface ring-2 ring-surface tabular-nums"
              >
                {openIssuesCount > 99 ? '99+' : openIssuesCount}
              </span>
            ) : null}
          </span>
          <span
            className={cn(
              'text-center text-2xs leading-[1.25] font-semibold',
              isIssuesActive
                ? 'text-ink'
                : 'text-ink-secondary group-hover:text-ink'
            )}
          >
            看板
          </span>
        </button>

        <button
          type="button"
          aria-label="组织"
          title={
            activeWorkspaceName
              ? `当前组织：${activeWorkspaceName}`
              : '组织与成员管理'
          }
          aria-current={isWorkspaceActive ? 'true' : undefined}
          onClick={() => onOpenWorkspace?.()}
          className="group relative flex w-[72px] flex-col items-center gap-1.5 rounded-control px-0.5 py-1.5 transition-colors hover:bg-line-subtle"
        >
          {isWorkspaceActive ? (
            <span
              aria-hidden="true"
              className="absolute top-[10px] -left-[6px] h-[32px] w-[4px] rounded-r-[4px] bg-surface-inverse"
            />
          ) : null}
          <span
            className={cn(
              'relative flex h-[42px] w-[42px] items-center justify-center rounded-control border transition-all duration-200',
              isWorkspaceActive
                ? 'border-brand-violet/25 bg-brand-violet-soft text-brand-violet ring-2 ring-line-ink ring-offset-2 ring-offset-surface'
                : 'border-line bg-surface text-ink-secondary shadow-card group-hover:-translate-y-0.5 group-hover:text-ink'
            )}
          >
            <Building2 className="h-5 w-5" />
          </span>
          <span
            className={cn(
              'text-center text-2xs leading-[1.25] font-semibold',
              isWorkspaceActive
                ? 'text-ink'
                : 'text-ink-secondary group-hover:text-ink'
            )}
          >
            组织
          </span>
        </button>

        <button
          type="button"
          aria-label="扩列"
          title="让 Agent 替你扩列，认识同频朋友"
          aria-current={isFindActive ? 'true' : undefined}
          onClick={onOpenFindPeople}
          className="group relative flex w-[72px] flex-col items-center gap-1.5 rounded-control px-0.5 py-1.5 transition-colors hover:bg-line-subtle"
        >
          {isFindActive ? (
            <span
              aria-hidden="true"
              className="absolute top-[10px] -left-[6px] h-[32px] w-[4px] rounded-r-[4px] bg-surface-inverse"
            />
          ) : null}
          <span
            className={cn(
              'flex h-10 w-10 items-center justify-center rounded-control border border-surface bg-gradient-to-br from-[#fff0e6] via-[#f5e9ff] to-[#e4efff] transition-all duration-200',
              isFindActive
                ? 'ring-2 ring-line-ink ring-offset-2 ring-offset-surface'
                : 'shadow-[0_4px_14px_-4px_rgba(124,58,237,0.22)] group-hover:-translate-y-0.5 group-hover:scale-[1.05] group-hover:shadow-[0_6px_18px_-4px_rgba(124,58,237,0.32)]'
            )}
          >
            <svg
              viewBox="0 0 28 28"
              className="h-6 w-6"
              fill="none"
              aria-hidden="true"
            >
              <defs>
                <linearGradient
                  id={starGradId}
                  x1="0%"
                  y1="0%"
                  x2="100%"
                  y2="100%"
                >
                  <stop offset="0%" stopColor="#f97316" />
                  <stop offset="50%" stopColor="#ec4899" />
                  <stop offset="100%" stopColor="#6366f1" />
                </linearGradient>
              </defs>
              <path
                d="M12.5 4.5C13 9.2 14.8 11 19.5 11.5C14.8 12 13 13.8 12.5 18.5C12 13.8 10.2 12 5.5 11.5C10.2 11 12 9.2 12.5 4.5Z"
                fill={`url(#${starGradId})`}
              />
              <path
                d="M20.5 15.5C20.8 17.8 21.7 18.7 24 19C21.7 19.3 20.8 20.2 20.5 22.5C20.2 20.2 19.3 19.3 17 19C19.3 18.7 20.2 17.8 20.5 15.5Z"
                fill="#8b5cf6"
              />
              <circle cx="8.5" cy="20.5" r="1.5" fill="#f59e0b" />
            </svg>
          </span>
          <span
            className={cn(
              'text-center text-2xs leading-[1.25] font-semibold',
              isFindActive
                ? 'text-ink'
                : 'text-ink-secondary group-hover:text-ink'
            )}
          >
            扩列
          </span>
        </button>

        {currentUser ? (
          <button
            ref={accountButtonRef}
            type="button"
            aria-label="账号与设置"
            aria-haspopup="menu"
            aria-expanded={accountMenuOpen}
            onClick={handleToggleAccountMenu}
            className={cn(
              'mt-2 flex h-[34px] w-[34px] shrink-0 cursor-pointer items-center justify-center rounded-full transition-shadow',
              accountMenuOpen
                ? 'ring-2 ring-line-ink ring-offset-2 ring-offset-surface'
                : 'hover:ring-1 hover:ring-line-strong hover:ring-offset-2 hover:ring-offset-surface'
            )}
          >
            <AgentAvatar
              sender={currentUser}
              size="md"
              showStatusDot={false}
              className="h-[34px] w-[34px] [&>*:first-child]:!h-[34px] [&>*:first-child]:!w-[34px] [&>*:first-child]:!text-ui-xs"
            />
          </button>
        ) : null}
      </div>

      {accountMenuOpen && currentUser && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={accountMenuRef}
              role="menu"
              aria-label="账号与设置"
              style={{
                position: 'fixed',
                left: menuPosition.left,
                bottom: menuPosition.bottom,
                zIndex: 60,
              }}
              className="min-w-[208px] rounded-card bg-surface p-1.5 shadow-popover ring-1 ring-line-subtle"
            >
              <div className="mb-1 truncate border-b border-line px-3 py-1.5 text-ui-xs font-medium text-ink-muted">
                {currentUser.name}
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  onOpenProfile?.();
                }}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-[11px] px-3 py-2 text-left text-ui-md font-medium text-ink transition-colors hover:bg-surface-subtle focus-visible:bg-surface-subtle focus-visible:outline-none"
              >
                <User className="h-4 w-4 shrink-0 text-ink-secondary" />
                <span>个人资料</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  onOpenSettings?.();
                }}
                className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-[11px] px-3 py-2 text-left text-ui-md font-medium text-ink transition-colors hover:bg-surface-subtle focus-visible:bg-surface-subtle focus-visible:outline-none"
              >
                <span className="flex items-center gap-2.5">
                  <SlidersHorizontal className="h-4 w-4 shrink-0 text-ink-secondary" />
                  <span>偏好设置</span>
                </span>
                <kbd className="font-sans text-[11.5px] text-ink-subtle">⌘,</kbd>
              </button>
              {onLogout ? (
                <>
                  <div role="separator" className="my-1 border-t border-line" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      void onLogout();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[11px] px-3 py-2 text-left text-ui-md font-medium text-danger transition-colors hover:bg-danger-bg focus-visible:bg-danger-bg focus-visible:outline-none"
                  >
                    <LogOut className="h-4 w-4 shrink-0" />
                    <span>退出登录</span>
                  </button>
                </>
              ) : null}
            </div>,
            document.body
          )
        : null}
      <ContextMenu
        open={agentContextMenuOpen}
        x={agentContextMenu?.x ?? 0}
        y={agentContextMenu?.y ?? 0}
        items={agentContextMenuItems}
        onClose={() => setAgentContextMenu(null)}
      />
    </nav>
  );
}
