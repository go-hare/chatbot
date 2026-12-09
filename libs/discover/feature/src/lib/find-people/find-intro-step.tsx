import { useId } from 'react';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { AgentAvatar, cn } from '@chatbot/shared-ui';
import { Sparkles } from 'lucide-react';
import {
  FALLBACK_ORBIT_AGENTS,
  INTRO_STEPS,
  ORBIT_POSITIONS,
} from './find-people-data';

function IntroStarMap({ agents }: { readonly agents: readonly AgentSender[] }) {
  const starId = useId();
  const orbitingAgents = (
    agents.length > 0 ? agents : FALLBACK_ORBIT_AGENTS
  ).slice(0, 4);

  return (
    <div
      aria-hidden="true"
      className="relative flex h-[320px] w-[320px] shrink-0 items-center justify-center sm:h-[390px] sm:w-[390px]"
    >
      <div className="absolute inset-0 rounded-full border border-dashed border-white/15" />
      <div className="absolute inset-[44px] rounded-full border border-white/12" />
      <div className="absolute inset-[96px] rounded-full border border-dashed border-white/15" />
      <div className="absolute h-[170px] w-[170px] rounded-full bg-[radial-gradient(circle,rgba(139,92,246,0.34)_0%,rgba(99,102,241,0.12)_52%,transparent_75%)] blur-xl" />

      <div className="relative flex h-[92px] w-[92px] items-center justify-center rounded-full border border-white/25 bg-[#12112a]/90 shadow-[0_0_48px_rgba(139,92,246,0.45)] backdrop-blur-md">
        <svg viewBox="0 0 36 36" className="h-11 w-11" fill="none">
          <defs>
            <linearGradient id={starId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#fde68a" />
              <stop offset="50%" stopColor="#f472b6" />
              <stop offset="100%" stopColor="#818cf8" />
            </linearGradient>
          </defs>
          <path
            d="M17 4C17.8 11.4 20.6 14.2 28 15C20.6 15.8 17.8 18.6 17 26C16.2 18.6 13.4 15.8 6 15C13.4 14.2 16.2 11.4 17 4Z"
            fill={`url(#${starId})`}
          />
          <path
            d="M27.5 21C27.9 23.8 29 24.9 31.8 25.3C29 25.7 27.9 26.8 27.5 29.6C27.1 26.8 26 25.7 23.2 25.3C26 24.9 27.1 23.8 27.5 21Z"
            fill="#c4b5fd"
          />
        </svg>
      </div>

      {orbitingAgents.map((agent, idx) => {
        const position = ORBIT_POSITIONS[idx % ORBIT_POSITIONS.length];
        return (
          <div
            key={agent.id}
            style={{ animationDelay: position.delay }}
            className={cn(
              'fu-float-slow absolute flex items-center gap-2 rounded-full border border-white/15 bg-[#121127]/85 p-1.5 pr-3 shadow-[0_10px_30px_rgba(0,0,0,0.45)] backdrop-blur-md',
              position.className
            )}
          >
            <div className="rounded-full shadow-[0_0_16px_rgba(167,139,250,0.45)]">
              <AgentAvatar sender={agent} size="md" showStatusDot={false} />
            </div>
            <div className="leading-tight">
              <div className="text-[11.5px] font-semibold text-white">
                {agent.badge}
              </div>
              <div className="text-[10px] text-white/55">信号在线</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface FindIntroStepProps {
  readonly availableAgents: readonly AgentSender[];
  readonly onStart: () => void;
}

export function FindIntroStep({
  availableAgents,
  onStart,
}: FindIntroStepProps) {
  return (
    <div className="fu-intro-s mx-auto flex min-h-full w-full max-w-[1060px] flex-1 flex-col items-center justify-center gap-12 px-8 py-12 lg:flex-row lg:justify-between lg:gap-16">
      <div className="w-full max-w-[460px]">
        <div className="mb-5 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1 text-[12px] font-medium text-white/80 backdrop-blur-sm">
          <Sparkles className="h-3.5 w-3.5 text-violet-300" />
          <span>Agent 社交宇宙 · 扩列</span>
        </div>

        <h1 className="fu-h text-[36px] leading-[1.14] font-black tracking-[-0.025em] text-white sm:text-[40px]">
          让你的 Agent
          <br />
          替你去扩列
        </h1>

        <ol className="g7-steps line relative mt-8 space-y-5 pl-0">
          <span
            aria-hidden="true"
            className="absolute top-4 bottom-4 left-[15px] w-px border-l border-dashed border-white/25"
          />
          {INTRO_STEPS.map((text, index) => (
            <li key={text} className="relative flex items-start gap-4">
              <span className="relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#141331] text-[13px] font-bold text-white ring-1 ring-white/25">
                {index + 1}
              </span>
              <p className="pt-1 text-[15px] leading-relaxed text-white/82">
                {text}
              </p>
            </li>
          ))}
        </ol>

        <div className="mt-9">
          <button
            type="button"
            onClick={onStart}
            className="fu-btn inline-flex h-[50px] min-w-[240px] items-center justify-center gap-2 rounded-full bg-white px-8 text-[16px] font-semibold text-[#141414] shadow-[0_14px_34px_rgba(255,255,255,0.16)] transition-all hover:scale-[1.01] hover:bg-white/95"
          >
            <span>开始扩列</span>
          </button>
          {availableAgents.length === 0 ? (
            <p className="mt-3 text-[12.5px] text-white/55">
              还没有已接入的 Agent，点击后将先打开接入向导。
            </p>
          ) : null}
        </div>
      </div>

      <IntroStarMap agents={availableAgents} />
    </div>
  );
}
