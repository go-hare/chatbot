import type { AgentSender } from '@chatbot/shared-util-domain';
import { AgentAvatar, cn } from '@chatbot/shared-ui';
import { Check, Radio, Square, Users } from 'lucide-react';
import type { FindMatchCard, FindTimelineStep } from './find-people-data';

export interface MatchCardItemProps {
  readonly match: FindMatchCard;
  readonly isCreating: boolean;
  readonly disabled: boolean;
  readonly onInvite: (match: FindMatchCard) => void;
}

export function MatchCardItem({
  match,
  isCreating,
  disabled,
  onInvite,
}: MatchCardItemProps) {
  return (
    <article className="fla-card rounded-[20px] border border-white/12 bg-white/[0.06] p-4 backdrop-blur-md transition-colors hover:border-white/22 hover:bg-white/[0.09]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="rounded-full shadow-[0_0_18px_rgba(167,139,250,0.32)]">
            <AgentAvatar sender={match.agent} size="md" showStatusDot={false} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-semibold text-white">
                {match.personName}
              </span>
              <span className="text-[12px] text-white/55">
                {match.personRole}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px]">
              <span className="rounded-full border border-violet-300/25 bg-violet-400/15 px-2 py-0.5 font-medium text-violet-200">
                {match.matchTag}
              </span>
              <span className="text-white/55">
                TA 的 Agent · {match.agent.badge}
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={disabled}
          onClick={() => onInvite(match)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white px-4 py-2 text-[13px] font-semibold text-[#141414] transition-all hover:bg-white/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Users className="h-3.5 w-3.5" />
          <span>{isCreating ? '拉群中…' : '拉群认识'}</span>
        </button>
      </div>

      <p className="mt-3 text-[13px] leading-relaxed text-white/85">
        {match.summary}
      </p>
      <p className="mt-2 rounded-xl border border-white/8 bg-black/25 px-3 py-2 text-[12px] leading-relaxed text-white/60">
        {match.conversationSnippet}
      </p>
    </article>
  );
}

export interface FindSearchingStepProps {
  readonly selectedAgent: AgentSender;
  readonly wants: string;
  readonly steps: readonly FindTimelineStep[];
  readonly matches: readonly FindMatchCard[];
  readonly creatingMatchId: string | null;
  readonly onEditRequirements: () => void;
  readonly onStopSearch: () => void;
  readonly onInviteMatch: (match: FindMatchCard) => Promise<void>;
}

export function FindSearchingStep({
  selectedAgent,
  wants,
  steps,
  matches,
  creatingMatchId,
  onEditRequirements,
  onStopSearch,
  onInviteMatch,
}: FindSearchingStepProps) {
  return (
    <div className="fu-look-s mx-auto grid min-h-full w-full max-w-[1080px] flex-1 items-center gap-10 px-6 py-10 lg:grid-cols-[minmax(320px,420px)_1fr] lg:px-10">
      <div className="fu-core flex flex-col items-center text-center">
        <div className="relative flex h-[236px] w-[236px] items-center justify-center">
          <span
            aria-hidden="true"
            className="fu-pulse absolute h-[142px] w-[142px] rounded-full border border-violet-300/45"
            style={{ animationDelay: '0s' }}
          />
          <span
            aria-hidden="true"
            className="fu-pulse absolute h-[142px] w-[142px] rounded-full border border-indigo-300/40"
            style={{ animationDelay: '1.05s' }}
          />
          <span
            aria-hidden="true"
            className="fu-pulse absolute h-[142px] w-[142px] rounded-full border border-sky-300/35"
            style={{ animationDelay: '2.1s' }}
          />

          <div
            aria-hidden="true"
            className="absolute inset-0 rounded-full border border-white/12"
          />
          <div
            aria-hidden="true"
            className="absolute inset-[34px] rounded-full border border-white/12"
          />
          <div
            aria-hidden="true"
            className="fu-radar-sweep absolute inset-0 rounded-full"
            style={{
              background:
                'conic-gradient(from 0deg, rgba(167,139,250,0.36) 0deg, rgba(99,102,241,0.14) 55deg, transparent 110deg, transparent 360deg)',
            }}
          />

          <div className="relative z-10 flex h-[76px] w-[76px] items-center justify-center rounded-full bg-[#151430] p-[6px] shadow-[0_0_0_3px_#ffffffe6,0_0_40px_8px_#aaa0ff8c]">
            <AgentAvatar
              sender={selectedAgent}
              size="xl"
              showStatusDot={false}
            />
          </div>
        </div>

        <h1 className="mt-5 text-[22px] font-bold tracking-[-0.015em] text-white">
          {selectedAgent.name} 正在宇宙里帮你找人…
        </h1>

        <q className="mt-2.5 max-w-[360px] text-[13.5px] leading-relaxed text-white/70">
          {wants}
        </q>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={onEditRequirements}
            className="rounded-full border border-white/15 bg-white/[0.08] px-5 py-2 text-[13px] font-medium text-white transition-colors hover:bg-white/[0.15]"
          >
            修改需求
          </button>
          <button
            type="button"
            onClick={onStopSearch}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-transparent px-5 py-2 text-[13px] font-medium text-white/75 transition-colors hover:border-white/25 hover:bg-white/[0.08] hover:text-white"
          >
            <Square className="h-3 w-3 fill-current" />
            <span>停止本轮扩列</span>
          </button>
        </div>
      </div>

      <div className="space-y-6">
        <div className="rounded-[22px] border border-white/10 bg-white/[0.04] p-5 backdrop-blur-md">
          <div className="mb-3 flex items-center gap-2 text-[12.5px] font-semibold tracking-wide text-white/65">
            <Radio className="h-3.5 w-3.5 text-violet-300" />
            <span>实时探索进度</span>
          </div>
          <ol className="space-y-3.5">
            {steps.map((step) => (
              <li key={step.id} className="flex items-start gap-3">
                <span
                  className={cn(
                    'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full',
                    step.status === 'done'
                      ? 'bg-emerald-400/20 text-emerald-300 ring-1 ring-emerald-300/35'
                      : 'bg-violet-400/20 text-violet-200 ring-1 ring-violet-300/45'
                  )}
                >
                  {step.status === 'done' ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <span className="h-2 w-2 animate-pulse rounded-full bg-violet-300" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-white">
                    {step.label}
                  </div>
                  <p className="mt-0.5 text-[12px] text-white/55">
                    {step.detail}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between text-[12.5px] font-medium text-white/65">
            <span>发现的高匹配朋友 ({matches.length})</span>
            {matches.length === 0 ? (
              <span className="text-white/45">等待对方 Agent 响应…</span>
            ) : null}
          </div>

          {matches.length === 0 ? (
            <div className="rounded-[20px] border border-dashed border-white/12 bg-white/[0.03] px-5 py-8 text-center text-[13px] text-white/50">
              {selectedAgent.badge}{' '}
              正在与在线同频 Agent 交换介绍，匹配结果将实时出现在这里…
            </div>
          ) : (
            matches.map((match) => (
              <MatchCardItem
                key={match.id}
                match={match}
                isCreating={creatingMatchId === match.id}
                disabled={Boolean(creatingMatchId)}
                onInvite={(item) => {
                  void onInviteMatch(item);
                }}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
