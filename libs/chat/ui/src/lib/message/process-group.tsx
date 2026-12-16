import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  useAuiState,
  type MessagePrimitive,
  type PartState,
} from '@assistant-ui/react';
import { CHATBOT_TOKENS, cn } from '@chatbot/shared-ui';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2, ChevronRight, Loader2, XCircle } from 'lucide-react';

export const ProcessTimelineContext = createContext(false);

export function useIsInProcessTimeline(): boolean {
  return useContext(ProcessTimelineContext);
}

export type ProcessGroupPart =
  MessagePrimitive.GroupedParts.GroupPart<'group-process'>;

export interface ProcessGroupCategory {
  readonly label: string;
  readonly count: number;
}

export interface ProcessGroupSummary {
  readonly totalSteps: number;
  readonly completedSteps: number;
  readonly isRunning: boolean;
  readonly hasError: boolean;
  readonly activeLabel: string | null;
  readonly categories: readonly ProcessGroupCategory[];
  readonly extraCategoryCount: number;
}

const MAX_VISIBLE_CATEGORIES = 3;

export function summarizeProcessGroup(
  parts: readonly PartState[],
  groupPart: ProcessGroupPart
): ProcessGroupSummary {
  const categoryCounts = new Map<string, number>();
  let totalSteps = 0;
  let completedSteps = 0;
  let anyPartRunning = false;
  let hasError = false;
  let activeLabel: string | null = null;

  for (const index of groupPart.indices) {
    const item = parts[index];
    if (!item) {
      continue;
    }

    if (item.type === 'tool-call') {
      totalSteps += 1;
      const label = item.toolName || 'Tool';
      categoryCounts.set(label, (categoryCounts.get(label) ?? 0) + 1);

      const isStepError = item.isError === true;
      const isStepRunning =
        item.status.type === 'running' ||
        (item.result === undefined && !isStepError);

      if (isStepError) {
        hasError = true;
      }
      if (isStepRunning) {
        anyPartRunning = true;
        activeLabel = label;
      } else {
        completedSteps += 1;
      }
    } else if (item.type === 'reasoning') {
      totalSteps += 1;
      const label = '思考';
      categoryCounts.set(label, (categoryCounts.get(label) ?? 0) + 1);

      const isStepRunning = item.status.type === 'running';
      if (isStepRunning) {
        anyPartRunning = true;
        activeLabel = '思考推演';
      } else {
        completedSteps += 1;
      }
    }
  }

  const effectiveTotal = totalSteps > 0 ? totalSteps : groupPart.indices.length;
  const sortedCategories: ProcessGroupCategory[] = Array.from(
    categoryCounts.entries()
  )
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);

  const categories = sortedCategories.slice(0, MAX_VISIBLE_CATEGORIES);
  const extraCategoryCount = Math.max(
    0,
    sortedCategories.length - MAX_VISIBLE_CATEGORIES
  );

  return {
    totalSteps: effectiveTotal,
    completedSteps,
    isRunning: groupPart.status.type === 'running' || anyPartRunning,
    hasError,
    activeLabel,
    categories,
    extraCategoryCount,
  };
}

export interface ProcessGroupProps {
  readonly part: ProcessGroupPart;
  readonly children: ReactNode;
}

export function ProcessGroup({ part, children }: ProcessGroupProps) {
  const [expanded, setExpanded] = useState(false);
  const messageParts = useAuiState((s) => s.message.parts);
  const messageStatus = useAuiState((s) => s.message.status);

  const summary = useMemo(
    () => summarizeProcessGroup(messageParts, part),
    [messageParts, part]
  );

  const isCancelledMessage =
    messageStatus?.type === 'incomplete' &&
    messageStatus.reason === 'cancelled';

  const titleText = summary.isRunning
    ? `${summary.activeLabel ? `正在执行 ${summary.activeLabel}` : '正在执行中'} · ${summary.completedSteps}/${summary.totalSteps} 步`
    : summary.hasError
      ? isCancelledMessage
        ? `执行过程 · ${summary.totalSteps} 步（已中断）`
        : `执行过程 · ${summary.totalSteps} 步（含失败）`
      : `已完成 ${summary.totalSteps} 步操作`;

  return (
    <div
      data-testid="process-group"
      data-slot="process-group"
      className="mb-2.5 overflow-hidden rounded-item border border-line bg-surface/50"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-ui-xs text-ink-muted transition-colors hover:bg-ink/[0.04]"
      >
        {summary.isRunning ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-violet" />
        ) : summary.hasError ? (
          <XCircle className="h-3.5 w-3.5 shrink-0 text-danger" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-status-online" />
        )}

        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate font-medium text-ink">{titleText}</span>

          {summary.categories.length > 0 ? (
            <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
              {summary.categories.map((cat) => (
                <span
                  key={cat.label}
                  className="inline-flex max-w-full items-center truncate rounded-chip bg-ink/[0.045] px-1.5 py-0.5 font-mono text-2xs text-ink-secondary"
                >
                  {cat.label} ×{cat.count}
                </span>
              ))}
              {summary.extraCategoryCount > 0 ? (
                <span className="inline-flex items-center rounded-chip bg-ink/[0.045] px-1.5 py-0.5 font-mono text-2xs text-ink-subtle">
                  +{summary.extraCategoryCount}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>

        <ChevronRight
          className={cn(
            'ml-auto h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-200',
            expanded && 'rotate-90'
          )}
        />
      </button>

      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: CHATBOT_TOKENS.easing }}
            className="overflow-hidden"
          >
            <div
              data-slot="process-timeline"
              className="max-h-72 overflow-y-auto border-t border-line-subtle bg-surface/35 px-3 py-2.5"
            >
              <ProcessTimelineContext.Provider value={true}>
                {children}
              </ProcessTimelineContext.Provider>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
