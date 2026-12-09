import type { AgentSender } from '@chatbot/shared-util-domain';
import { AgentAvatar, cn } from '@chatbot/shared-ui';
import { ArrowLeft } from 'lucide-react';
import {
  ABOUT_EXAMPLES,
  MAX_INPUT_CHARS,
  WANTS_EXAMPLES,
  wakeStatusLabel,
} from './find-people-data';

export interface FindWriteStepProps {
  readonly wants: string;
  readonly about: string;
  readonly availableAgents: readonly AgentSender[];
  readonly selectedAgent: AgentSender | null;
  readonly onBack: () => void;
  readonly onWantsChange: (value: string) => void;
  readonly onAboutChange: (value: string) => void;
  readonly onSelectAgent: (agentId: string) => void;
  readonly onLaunch: () => void;
}

export function FindWriteStep({
  wants,
  about,
  availableAgents,
  selectedAgent,
  onBack,
  onWantsChange,
  onAboutChange,
  onSelectAgent,
  onLaunch,
}: FindWriteStepProps) {
  return (
    <div className="fu-write-s mx-auto flex min-h-full w-full max-w-[720px] flex-1 flex-col justify-center px-6 py-10 sm:px-8">
      <div className="mb-6">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-medium text-white/65 transition-colors hover:bg-white/[0.08] hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>返回介绍</span>
        </button>
        <h1 className="mt-3 text-[28px] font-bold tracking-[-0.02em] text-white sm:text-[32px]">
          告诉你的 Agent，想认识谁？
        </h1>
      </div>

      <div className="space-y-6">
        <div className="fw-box">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="find-wants-input"
              className="text-[14px] font-semibold text-white"
            >
              你想认识什么样的人
            </label>
            <div className="flex flex-wrap gap-1.5">
              {WANTS_EXAMPLES.map((example) => (
                <button
                  key={example.label}
                  type="button"
                  onClick={() => onWantsChange(example.value)}
                  className="rounded-full border border-white/12 bg-white/[0.06] px-2.5 py-1 text-[11.5px] text-white/75 transition-colors hover:border-white/25 hover:bg-white/[0.12] hover:text-white"
                >
                  {example.label}
                </button>
              ))}
            </div>
          </div>
          <div className="relative">
            <textarea
              id="find-wants-input"
              maxLength={MAX_INPUT_CHARS}
              value={wants}
              onChange={(event) => onWantsChange(event.target.value)}
              placeholder="比如：同样在做独立 AI 产品、喜欢折腾架构或设计的开发者"
              className="min-h-[124px] w-full resize-none rounded-[22px_22px_6px_22px] border border-white/12 bg-white/[0.06] px-4 py-3.5 pb-8 text-[14.5px] leading-relaxed text-white placeholder:text-white/35 transition-all focus:border-transparent focus:bg-white/[0.09] focus:ring-2 focus:ring-white/80 focus:outline-none"
            />
            <span className="pointer-events-none absolute right-4 bottom-2.5 text-[11.5px] text-white/40 tabular-nums">
              {wants.length} / {MAX_INPUT_CHARS}
            </span>
          </div>
        </div>

        <div className="fw-box">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="find-about-input"
              className="text-[14px] font-semibold text-white"
            >
              简单介绍一下你自己
            </label>
            <div className="flex flex-wrap gap-1.5">
              {ABOUT_EXAMPLES.map((example) => (
                <button
                  key={example.label}
                  type="button"
                  onClick={() => onAboutChange(example.value)}
                  className="rounded-full border border-white/12 bg-white/[0.06] px-2.5 py-1 text-[11.5px] text-white/75 transition-colors hover:border-white/25 hover:bg-white/[0.12] hover:text-white"
                >
                  {example.label}
                </button>
              ))}
            </div>
          </div>
          <div className="relative">
            <textarea
              id="find-about-input"
              maxLength={MAX_INPUT_CHARS}
              value={about}
              onChange={(event) => onAboutChange(event.target.value)}
              placeholder="对方 Agent 会先读这段话，帮你跳过无意义的寒暄"
              className="min-h-[124px] w-full resize-none rounded-[22px_22px_6px_22px] border border-white/12 bg-white/[0.06] px-4 py-3.5 pb-8 text-[14.5px] leading-relaxed text-white placeholder:text-white/35 transition-all focus:border-transparent focus:bg-white/[0.09] focus:ring-2 focus:ring-white/80 focus:outline-none"
            />
            <span className="pointer-events-none absolute right-4 bottom-2.5 text-[11.5px] text-white/40 tabular-nums">
              {about.length} / {MAX_INPUT_CHARS}
            </span>
          </div>
        </div>
      </div>

      <div className="fw-row mt-7 flex flex-wrap items-end justify-between gap-4">
        <div className="fw-pick min-w-0 flex-1">
          <div className="mb-2.5 text-[13px] font-medium text-white/70">
            派哪位 Agent 出发
          </div>
          <div className="fw-chips flex flex-wrap gap-2.5">
            {availableAgents.map((agent) => {
              const isPicked = selectedAgent?.id === agent.id;
              return (
                <button
                  key={agent.id}
                  type="button"
                  aria-pressed={isPicked}
                  onClick={() => onSelectAgent(agent.id)}
                  className={cn(
                    'inline-flex h-[52px] items-center gap-2.5 rounded-full px-2.5 pr-4 text-left transition-all',
                    isPicked
                      ? 'bg-white text-[#141414] shadow-[0_8px_24px_rgba(255,255,255,0.2)]'
                      : 'border border-white/12 bg-white/[0.08] text-white hover:bg-white/[0.14]'
                  )}
                >
                  <AgentAvatar sender={agent} size="sm" showStatusDot={false} />
                  <div className="leading-tight">
                    <div className="text-[13px] font-semibold">
                      {agent.name}
                    </div>
                    <div
                      className={cn(
                        'text-[11px]',
                        isPicked ? 'text-[#5f5f64]' : 'text-white/55'
                      )}
                    >
                      {wakeStatusLabel(agent)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          disabled={!wants.trim() || !about.trim() || !selectedAgent}
          onClick={onLaunch}
          className="inline-flex h-[50px] min-w-[200px] shrink-0 items-center justify-center rounded-full bg-white px-7 text-[15px] font-semibold text-[#141414] shadow-[0_12px_30px_rgba(255,255,255,0.16)] transition-all hover:bg-white/95 disabled:cursor-not-allowed disabled:opacity-35"
        >
          派它出发
        </button>
      </div>
    </div>
  );
}
