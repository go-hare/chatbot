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
    dotClass: 'bg-status-online',
    pillClass: 'bg-status-online-bg text-status-online-ink',
  },
  checkin: {
    label: '定时巡检',
    dotClass: 'bg-status-warn',
    pillClass: 'bg-status-warn-bg text-status-warn-ink',
  },
  paused: {
    label: '已暂停',
    dotClass: 'bg-ink-subtle',
    pillClass: 'bg-surface-subtle text-ink-muted',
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
      className="flex w-full cursor-pointer items-center gap-3.5 bg-surface px-4 py-3.5 text-left transition-colors hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-line-ink/20 focus-visible:outline-none focus-visible:ring-inset"
    >
      <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-surface-subtle text-ink">
        <Radio className="h-[18px] w-[18px]" />
      </span>

      <div className="min-w-0 flex-1">
        <div className="text-ui-lg font-bold text-ink">状态</div>
        <div className="mt-1">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-ui-xs font-semibold',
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
            'mt-1 text-ui-sm',
            wakeTestState.kind === 'success'
              ? 'font-medium text-status-online-ink'
              : 'text-ink-muted'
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
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-surface-subtle px-3.5 py-1.5 text-ui font-semibold text-ink transition-colors hover:bg-surface-active disabled:cursor-wait disabled:opacity-75"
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
        <ChevronRight className="h-4 w-4 text-ink-subtle" />
      </div>
    </div>
  );
}
