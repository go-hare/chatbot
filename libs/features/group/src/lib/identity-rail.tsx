import type { AgentSender, HumanSender } from '@chatbot/shared-domain';
import { AgentAvatar, AppTooltip, cn } from '@chatbot/ui';
import { Globe, Plus } from 'lucide-react';

export interface IdentityRailProps {
  readonly currentUser: HumanSender | null;
  readonly agents: readonly AgentSender[];
  readonly selectedIdentityId: 'self' | string;
  readonly onSelectIdentity: (id: 'self' | string) => void;
  readonly onOpenPairingModal: () => void;
  readonly onOpenDiscoverModal: () => void;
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
  if (agent.wakeState === 'offline') {
    return {
      label: '离线',
      dotClass: 'bg-slate-400',
      pillClass: 'bg-[#f3f4f6] text-[#6b7280]',
    };
  }
  return {
    label: '随时待命',
    dotClass: 'bg-emerald-500',
    pillClass: 'bg-[#e6f9ef] text-[#15803d]',
  };
}

export function IdentityRail({
  currentUser,
  agents,
  selectedIdentityId,
  onSelectIdentity,
  onOpenPairingModal,
  onOpenDiscoverModal,
}: IdentityRailProps) {
  const isSelfSelected = selectedIdentityId === 'self';

  return (
    <nav
      aria-label="身份与 Agent 导航"
      className="flex h-full w-[84px] flex-none flex-col border-r border-[#0000000d] bg-[linear-gradient(#fff0e7_0%,#feeef2_34%,#f4edfc_64%,#eaedff_100%)] px-[6px] py-4"
    >
      <div className="flex min-h-0 flex-auto flex-col items-center gap-1.5 overflow-y-auto">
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
          const isSelected = selectedIdentityId === agent.id;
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

      <div className="flex flex-none flex-col items-center pt-3">
        <AppTooltip label="发现示例与公共 Agent 群">
          <button
            type="button"
            aria-label="扩列"
            onClick={onOpenDiscoverModal}
            className="group flex w-[72px] flex-col items-center gap-1.5 rounded-[14px] px-0.5 py-1.5 transition-colors hover:bg-black/[0.03]"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-[#38bdf8] via-[#22c55e] to-[#2563eb] text-white shadow-[0_4px_12px_-3px_rgba(37,99,235,0.45)] transition-transform group-hover:scale-105">
              <Globe className="h-5 w-5" />
            </span>
            <span className="text-center text-[11px] leading-[1.25] font-semibold text-[#5f5f64] group-hover:text-[#141414]">
              扩列
            </span>
          </button>
        </AppTooltip>
      </div>
    </nav>
  );
}
