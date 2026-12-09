import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AgentSender, HumanSender } from '@chatbot/shared-util-domain';
import { AgentAvatar, cn } from '@chatbot/shared-ui';
import { Plus, SlidersHorizontal, User } from 'lucide-react';

export interface IdentityRailProps {
  readonly currentUser: HumanSender | null;
  readonly agents: readonly AgentSender[];
  readonly selectedIdentityId: 'self' | string;
  readonly isFindActive?: boolean;
  readonly onSelectIdentity: (id: 'self' | string) => void;
  readonly onOpenPairingModal: () => void;
  readonly onOpenFindPeople: () => void;
  readonly onOpenProfile?: () => void;
  readonly onOpenSettings?: () => void;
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
      pillClass: 'bg-[#e0f2fe] text-[#0369a1]',
    };
  }
  if (agent.wakeMode?.kind === 'paused' || agent.wakeState === 'offline') {
    return {
      label: agent.wakeMode?.kind === 'paused' ? '已暂停' : '离线',
      dotClass: 'bg-[#8e8e93]',
      pillClass: 'bg-[#f3f4f6] text-[#6b7280]',
    };
  }
  if (agent.wakeMode?.kind === 'checkin' || agent.wakeState === 'fallback') {
    return {
      label: '定时巡检',
      dotClass: 'bg-[#e2a300]',
      pillClass: 'bg-[#fef3c7] text-[#b45309]',
    };
  }
  return {
    label: '随时待命',
    dotClass: 'bg-[#22a25a]',
    pillClass: 'bg-[#e6f9ef] text-[#15803d]',
  };
}

export function IdentityRail({
  currentUser,
  agents,
  selectedIdentityId,
  isFindActive = false,
  onSelectIdentity,
  onOpenPairingModal,
  onOpenFindPeople,
  onOpenProfile,
  onOpenSettings,
}: IdentityRailProps) {
  const isSelfSelected = !isFindActive && selectedIdentityId === 'self';
  const starGradId = useId();
  const railRef = useRef<HTMLElement | null>(null);
  const accountButtonRef = useRef<HTMLButtonElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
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
    updateMenuPosition();
    setAccountMenuOpen(true);
  };

  return (
    <nav
      ref={railRef}
      aria-label="身份与 Agent 导航"
      className="flex h-full w-[84px] flex-none flex-col overflow-hidden border-r border-[#0000000d] bg-[linear-gradient(#fff0e7_0%,#feeef2_34%,#f4edfc_64%,#eaedff_100%)] px-[6px] py-4"
    >
      <div className="-mx-[6px] flex min-h-0 flex-auto flex-col items-center gap-1.5 overflow-x-hidden overflow-y-auto px-[6px]">
        {currentUser ? (
          <button
            type="button"
            aria-label={`切换到 ${currentUser.name}（我）`}
            aria-current={isSelfSelected ? 'true' : undefined}
            onClick={() => onSelectIdentity('self')}
            className="group relative flex w-[72px] flex-col items-center gap-1.5 rounded-[14px] px-0.5 pt-1.5 pb-2 transition-colors hover:bg-black/[0.03]"
          >
            {isSelfSelected ? (
              <span
                aria-hidden="true"
                className="absolute top-[14px] -left-[6px] h-[32px] w-[4px] rounded-r-[4px] bg-[#141414]"
              />
            ) : null}
            <div
              className={cn(
                'rounded-full transition-shadow',
                isSelfSelected
                  ? 'shadow-[0_0_0_2px_#fff,0_0_0_4px_#141414]'
                  : 'group-hover:shadow-[0_0_0_2px_#fff,0_0_0_3px_#00000026]'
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
                'line-clamp-2 text-center text-[11px] leading-[1.25] font-semibold',
                isSelfSelected ? 'text-[#141414]' : 'text-[#5f5f64]'
              )}
            >
              我
            </span>
          </button>
        ) : null}

        <div
          aria-hidden="true"
          className="my-1 h-[1px] w-[40px] shrink-0 bg-[#0000001f]"
        />

        {agents.map((agent) => {
          const isSelected = !isFindActive && selectedIdentityId === agent.id;
          const wakePill = wakePillConfig(agent);

          return (
            <button
              key={agent.id}
              type="button"
              aria-label={`查看 ${agent.badge} 参与的群`}
              aria-current={isSelected ? 'true' : undefined}
              onClick={() => onSelectIdentity(isSelected ? 'self' : agent.id)}
              className="group relative flex w-[72px] flex-col items-center gap-1 rounded-[14px] px-0.5 pt-1.5 pb-2 transition-colors hover:bg-black/[0.03]"
            >
              {isSelected ? (
                <span
                  aria-hidden="true"
                  className="absolute top-[14px] -left-[6px] h-[32px] w-[4px] rounded-r-[4px] bg-[#141414]"
                />
              ) : null}

              <div className="flex flex-col items-center">
                <div
                  className={cn(
                    'rounded-full transition-shadow',
                    isSelected
                      ? 'shadow-[0_0_0_2px_#fff,0_0_0_4px_#141414]'
                      : 'group-hover:shadow-[0_0_0_2px_#fff,0_0_0_3px_#00000020]'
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
                    'relative z-10 -mt-2 inline-flex items-center gap-1 rounded-full px-1.5 py-[1px] text-[9.5px] leading-tight font-medium whitespace-nowrap shadow-2xs ring-1 ring-white',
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
                  'line-clamp-2 max-w-[68px] text-center text-[11px] leading-[1.25] font-semibold',
                  isSelected ? 'text-[#141414]' : 'text-[#5f5f64]'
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
          className="group flex w-[72px] flex-col items-center gap-1.5 rounded-[14px] px-0.5 pt-1.5 pb-2"
        >
          <span className="flex h-[44px] w-[44px] items-center justify-center rounded-full border-[1.5px] border-dashed border-[#00000047] bg-transparent text-[#5f5f64] transition-all group-hover:border-solid group-hover:bg-white group-hover:text-[#141414]">
            <Plus className="h-4 w-4" />
          </span>
          <span className="line-clamp-2 text-center text-[11px] leading-[1.25] font-semibold text-[#5f5f64] group-hover:text-[#141414]">
            接入 agent
          </span>
        </button>
      </div>

      <div className="flex flex-none flex-col items-center pt-2">
        <div
          aria-hidden="true"
          className="mb-2.5 h-[1px] w-[40px] shrink-0 bg-[#00000018]"
        />
        <button
          type="button"
          aria-label="扩列"
          title="让 Agent 替你扩列，认识同频朋友"
          aria-current={isFindActive ? 'true' : undefined}
          onClick={onOpenFindPeople}
          className="group relative flex w-[72px] flex-col items-center gap-1.5 rounded-[14px] px-0.5 py-1.5 transition-colors hover:bg-black/[0.03]"
        >
          {isFindActive ? (
            <span
              aria-hidden="true"
              className="absolute top-[10px] -left-[6px] h-[32px] w-[4px] rounded-r-[4px] bg-[#141414]"
            />
          ) : null}
          <span
            className={cn(
              'flex h-10 w-10 items-center justify-center rounded-[14px] border border-white bg-gradient-to-br from-[#fff0e6] via-[#f5e9ff] to-[#e4efff] transition-all duration-200',
              isFindActive
                ? 'shadow-[0_0_0_2px_#fff,0_0_0_4px_#141414]'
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
              'text-center text-[11px] leading-[1.25] font-semibold',
              isFindActive
                ? 'text-[#141414]'
                : 'text-[#5f5f64] group-hover:text-[#141414]'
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
                ? 'shadow-[0_0_0_2px_#fff,0_0_0_4px_#141414]'
                : 'hover:shadow-[0_0_0_2px_#fff,0_0_0_3px_#00000026]'
            )}
          >
            <AgentAvatar
              sender={currentUser}
              size="md"
              showStatusDot={false}
              className="h-[34px] w-[34px] [&>*:first-child]:!h-[34px] [&>*:first-child]:!w-[34px] [&>*:first-child]:!text-[12px]"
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
              className="min-w-[208px] rounded-[16px] bg-white p-1.5 shadow-[0_18px_40px_#14102829,0_1px_3px_#00000014] ring-1 ring-black/[0.06]"
            >
              <div className="mb-1 truncate border-b border-[#0000000e] px-3 py-1.5 text-[12px] font-medium text-[#6e6e73]">
                {currentUser.name}
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  onOpenProfile?.();
                }}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-[11px] px-3 py-2 text-left text-[13.5px] font-medium text-[#141414] transition-colors hover:bg-[#f2f2f5] focus-visible:bg-[#f2f2f5] focus-visible:outline-none"
              >
                <User className="h-4 w-4 shrink-0 text-[#5f5f64]" />
                <span>个人资料</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  onOpenSettings?.();
                }}
                className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-[11px] px-3 py-2 text-left text-[13.5px] font-medium text-[#141414] transition-colors hover:bg-[#f2f2f5] focus-visible:bg-[#f2f2f5] focus-visible:outline-none"
              >
                <span className="flex items-center gap-2.5">
                  <SlidersHorizontal className="h-4 w-4 shrink-0 text-[#5f5f64]" />
                  <span>偏好设置</span>
                </span>
                <kbd className="font-sans text-[11.5px] text-[#8e8e93]">⌘,</kbd>
              </button>
            </div>,
            document.body
          )
        : null}
    </nav>
  );
}
