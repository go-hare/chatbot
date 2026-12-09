import type { WakeMode } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { ChevronRight, Loader2, Radio } from 'lucide-react';

export const WAKE_MODE_STATUS_META: Record<
  WakeMode['kind'],
  {
    readonly label: string;
    readonly dotClass: string;
    readonly pillClass: string;
  }
> = {
  oncall: {
    label: '随时待命',
    dotClass: 'bg-[#22a25a]',
    pillClass: 'bg-[#e6f9ef] text-[#15803d]',
  },
  checkin: {
    label: '定时巡检',
    dotClass: 'bg-[#e2a300]',
    pillClass: 'bg-[#fef3c7] text-[#b45309]',
  },
  paused: {
    label: '已暂停',
    dotClass: 'bg-[#8e8e93]',
    pillClass: 'bg-[#f3f4f6] text-[#6b7280]',
  },
};

export type WakeTestState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'testing' }
  | { readonly kind: 'success'; readonly latencyMs: number };

export interface AgentStatusRowProps {
  readonly wakeModeKind: WakeMode['kind'];
  readonly wakeTestState: WakeTestState;
  readonly onOpenWakeModal: () => void;
  readonly onTestWake: () => void;
}

export function AgentStatusRow({
  wakeModeKind,
  wakeTestState,
  onOpenWakeModal,
  onTestWake,
}: AgentStatusRowProps) {
  const statusMeta = WAKE_MODE_STATUS_META[wakeModeKind];

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="状态"
      onClick={onOpenWakeModal}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) {
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpenWakeModal();
        }
      }}
      className="flex w-full cursor-pointer items-center gap-3.5 bg-white px-4 py-3.5 text-left transition-colors hover:bg-[#f5f5f7] focus-visible:ring-2 focus-visible:ring-[#141414]/20 focus-visible:outline-none focus-visible:ring-inset"
    >
      <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-[#f2f2f5] text-[#141414]">
        <Radio className="h-[18px] w-[18px]" />
      </span>

      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-bold text-[#141414]">状态</div>
        <div className="mt-1">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-semibold',
              statusMeta.pillClass
            )}
          >
            <span
              aria-hidden="true"
              className={cn('h-1.5 w-1.5 rounded-full', statusMeta.dotClass)}
            />
            <span>{statusMeta.label}</span>
          </span>
        </div>
        <div
          className={cn(
            'mt-1 text-[12.5px]',
            wakeTestState.kind === 'success'
              ? 'font-medium text-[#15803d]'
              : 'text-[#6e6e73]'
          )}
        >
          {wakeTestState.kind === 'testing'
            ? '正在发送叫醒信号…'
            : wakeTestState.kind === 'success'
              ? `测试叫醒成功 · ${wakeTestState.latencyMs}ms 响应`
              : '刚刚来过'}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          disabled={wakeTestState.kind === 'testing'}
          onClick={(event) => {
            event.stopPropagation();
            onTestWake();
          }}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#f0f0f4] px-3.5 py-1.5 text-[13px] font-semibold text-[#141414] transition-colors hover:bg-[#e5e5ea] disabled:cursor-wait disabled:opacity-75"
        >
          {wakeTestState.kind === 'testing' ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>叫醒中…</span>
            </>
          ) : (
            <span>测试叫醒</span>
          )}
        </button>
        <ChevronRight className="h-4 w-4 text-[#8e8e93]" />
      </div>
    </div>
  );
}
