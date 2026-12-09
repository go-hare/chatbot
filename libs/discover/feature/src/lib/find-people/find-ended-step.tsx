import type { AgentSender } from '@chatbot/shared-util-domain';
import { AgentAvatar } from '@chatbot/shared-ui';
import { RotateCcw } from 'lucide-react';
import type { FindMatchCard } from './find-people-data';
import { MatchCardItem } from './find-searching-step';

export interface FindEndedStepProps {
  readonly selectedAgent: AgentSender;
  readonly wants: string;
  readonly matches: readonly FindMatchCard[];
  readonly creatingMatchId: string | null;
  readonly onSearchAgain: () => void;
  readonly onRewriteRequirements: () => void;
  readonly onInviteMatch: (match: FindMatchCard) => Promise<void>;
}

export function FindEndedStep({
  selectedAgent,
  wants,
  matches,
  creatingMatchId,
  onSearchAgain,
  onRewriteRequirements,
  onInviteMatch,
}: FindEndedStepProps) {
  return (
    <div className="fu-end-s mx-auto grid min-h-full w-full max-w-[1040px] flex-1 items-center gap-10 px-6 py-10 lg:grid-cols-[minmax(320px,400px)_1fr] lg:px-10">
      <div className="fu-core off flex flex-col items-center text-center">
        <div className="relative flex h-[210px] w-[210px] items-center justify-center">
          <div
            aria-hidden="true"
            className="absolute inset-0 rounded-full border border-dashed border-white/10"
          />
          <div
            aria-hidden="true"
            className="absolute inset-[34px] rounded-full border border-white/8"
          />
          <div className="relative z-10 flex h-[76px] w-[76px] items-center justify-center rounded-full bg-[#141424] p-[6px] opacity-85 shadow-[0_0_0_2px_rgba(255,255,255,0.28)]">
            <AgentAvatar
              sender={selectedAgent}
              size="xl"
              showStatusDot={false}
            />
          </div>
        </div>

        <h1 className="mt-4 text-[22px] font-bold tracking-[-0.015em] text-white">
          {matches.length > 0
            ? `本轮扩列已结束，共发现 ${matches.length} 位同频朋友`
            : '本轮扩列已结束'}
        </h1>

        <q className="mt-2.5 max-w-[340px] text-[13.5px] leading-relaxed text-white/60">
          {wants}
        </q>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={onSearchAgain}
            className="inline-flex items-center gap-1.5 rounded-full bg-white px-6 py-2.5 text-[13.5px] font-semibold text-[#141414] transition-all hover:bg-white/95"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>再找一轮</span>
          </button>
          <button
            type="button"
            onClick={onRewriteRequirements}
            className="rounded-full border border-white/15 bg-white/[0.08] px-5 py-2.5 text-[13.5px] font-medium text-white transition-colors hover:bg-white/[0.15]"
          >
            重写需求
          </button>
        </div>
      </div>

      <div className="space-y-3">
        <div className="text-[13px] font-medium text-white/65">
          本轮已发现的朋友 ({matches.length})
        </div>
        {matches.length === 0 ? (
          <div className="rounded-[20px] border border-white/10 bg-white/[0.04] px-6 py-10 text-center text-[13.5px] text-white/55">
            本轮在收到匹配前已停止，可以点击「再找一轮」或调整需求重新出发。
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
  );
}
