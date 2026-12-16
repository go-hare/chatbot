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
  type ToolCallMessagePartProps,
} from '@assistant-ui/react';
import type { MessageContentPart } from '@chatbot/shared-util-domain';
import { AgentAvatar, CHATBOT_TOKENS, cn } from '@chatbot/shared-ui';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bot,
  CheckCircle2,
  ChevronRight,
  Loader2,
  Lock,
  MessageSquareText,
  PanelRightOpen,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { parseMessageCustomMetadata } from '../message-metadata';
import { usePreview } from '../preview/preview-context';
import {
  MAX_PRETTY_PRINT_PAYLOAD_CHARS,
  clipPayloadForDisplay,
  extractToolSummaryHint,
  formatStructuredPayload,
} from '../tool-call-card';
import { useChatMessageContext } from './message-context';

const SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set([
  'task',
  'agent',
  'invoke_subagent',
  'subagent',
  'spawn_agent',
  'delegate',
]);

const MAX_TITLE_FROM_PROMPT_LENGTH = 56;
const MAX_INLINE_RESULT_LENGTH = 260;

export function isSubagentToolName(toolName?: string): boolean {
  const normalized = typeof toolName === 'string' ? toolName.trim().toLowerCase() : '';
  if (!normalized) {
    return false;
  }
  if (SUBAGENT_TOOL_NAMES.has(normalized)) {
    return true;
  }
  const segments = normalized.split(/(?:__|[:./])/).filter(Boolean);
  const lastSegment = segments[segments.length - 1];
  return lastSegment ? SUBAGENT_TOOL_NAMES.has(lastSegment) : false;
}

export interface SubagentMeta {
  readonly role: string;
  readonly title: string;
  readonly prompt: string;
  readonly model?: string;
  readonly background?: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseArgsObject(
  args: unknown,
  argsText?: string
): Record<string, unknown> | null {
  if (isPlainRecord(args) && Object.keys(args).length > 0) {
    return args;
  }
  const trimmed = typeof argsText === 'string' ? argsText.trim() : '';
  if (!trimmed || trimmed.length > MAX_PRETTY_PRINT_PAYLOAD_CHARS) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function pickTrimmedString(
  record: Record<string, unknown> | null,
  keys: readonly string[]
): string | undefined {
  if (!record) {
    return undefined;
  }
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function firstNonEmptyLine(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 1)}…`;
}

export function parseSubagentMeta(
  _toolName: string,
  args: unknown,
  argsText: string
): SubagentMeta {
  const record = parseArgsObject(args, argsText);

  const role =
    pickTrimmedString(record, [
      'subagent_type',
      'TypeName',
      'role',
      'Role',
      'agent_type',
    ]) ?? 'Subagent';

  const prompt =
    pickTrimmedString(record, ['prompt', 'Prompt', 'task', 'instructions']) ??
    '';

  const explicitTitle = pickTrimmedString(record, [
    'description',
    'Role',
    'title',
    'name',
  ]);
  const promptFirstLine = prompt ? firstNonEmptyLine(prompt) : undefined;
  const title =
    explicitTitle ??
    (promptFirstLine
      ? truncateText(promptFirstLine, MAX_TITLE_FROM_PROMPT_LENGTH)
      : '子代理任务');

  const model = pickTrimmedString(record, ['model', 'Model']);
  const background =
    record?.['run_in_background'] === true || record?.['background'] === true
      ? true
      : undefined;

  return {
    role,
    title,
    prompt,
    ...(model ? { model } : {}),
    ...(background ? { background } : {}),
  };
}

export function extractSubagentChildParts(
  allParts: readonly MessageContentPart[] | undefined,
  parentCallId: string
): readonly MessageContentPart[] {
  if (!allParts || allParts.length === 0 || !parentCallId) {
    return [];
  }
  return allParts.filter((part) => part.parentCallId === parentCallId);
}

export interface SubagentStepCategory {
  readonly label: string;
  readonly count: number;
}

export interface SubagentStepsSummary {
  readonly totalSteps: number;
  readonly toolCount: number;
  readonly reasoningCount: number;
  readonly activeStepLabel: string | null;
  readonly categories: readonly SubagentStepCategory[];
}

export function summarizeSubagentSteps(
  steps: readonly MessageContentPart[]
): SubagentStepsSummary {
  const categoryCounts = new Map<string, number>();
  let totalSteps = 0;
  let toolCount = 0;
  let reasoningCount = 0;
  let activeStepLabel: string | null = null;

  for (const step of steps) {
    if (step.type === 'tool-call') {
      totalSteps += 1;
      toolCount += 1;
      const label = step.toolName || 'Tool';
      categoryCounts.set(label, (categoryCounts.get(label) ?? 0) + 1);
      if (step.result === undefined && !step.isError) {
        activeStepLabel = label;
      }
    } else if (step.type === 'reasoning') {
      if (step.text.trim().length > 0) {
        totalSteps += 1;
        reasoningCount += 1;
        categoryCounts.set('思考', (categoryCounts.get('思考') ?? 0) + 1);
      }
    } else if (step.type === 'text') {
      if (step.text.trim().length > 0) {
        totalSteps += 1;
      }
    }
  }

  const categories: SubagentStepCategory[] = Array.from(
    categoryCounts.entries()
  )
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);

  return {
    totalSteps,
    toolCount,
    reasoningCount,
    activeStepLabel,
    categories,
  };
}

function extractTextFromContentBlocks(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  const texts: string[] = [];
  let matchedBlock = false;
  for (const entry of value) {
    if (
      isPlainRecord(entry) &&
      entry['type'] === 'text' &&
      typeof entry['text'] === 'string'
    ) {
      matchedBlock = true;
      const trimmed = entry['text'].trim();
      if (trimmed.length > 0) {
        texts.push(trimmed);
      }
    }
  }
  if (!matchedBlock) {
    return null;
  }
  return texts.join('\n\n');
}

export function formatSubagentResultText(result: unknown): string {
  if (result === undefined || result === null) {
    return '';
  }

  if (typeof result === 'string') {
    const trimmed = result.trim();
    if (!trimmed) {
      return '';
    }
    if (trimmed.length > MAX_PRETTY_PRINT_PAYLOAD_CHARS) {
      return clipPayloadForDisplay(trimmed);
    }
    if (
      trimmed.startsWith('[') ||
      trimmed.startsWith('"') ||
      trimmed.startsWith('{')
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed === 'string') {
          return parsed.trim();
        }
        const blocksText = extractTextFromContentBlocks(parsed);
        if (blocksText !== null) {
          return blocksText;
        }
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }

  const blocksText = extractTextFromContentBlocks(result);
  if (blocksText !== null) {
    return blocksText;
  }

  if (typeof result === 'object') {
    try {
      return JSON.stringify(result, null, 2);
    } catch {
      return String(result);
    }
  }

  return String(result);
}

const ASYNC_SUBAGENT_LAUNCH_PREFIX = /^async agent launched successfully\b/i;

function findLastNonEmptyStepText(
  steps: readonly MessageContentPart[]
): string {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (step.type === 'text') {
      const trimmed = step.text.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return '';
}

export function resolveSubagentFinalReport(
  steps: readonly MessageContentPart[],
  rawResult: unknown
): string {
  const formatted = formatSubagentResultText(rawResult);
  const lastStepText = findLastNonEmptyStepText(steps);
  if (!formatted) {
    return lastStepText;
  }
  if (ASYNC_SUBAGENT_LAUNCH_PREFIX.test(formatted) && lastStepText) {
    return lastStepText;
  }
  return formatted;
}

function buildOneLineSnippet(text: string, maxLength = 56): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return '';
  }
  return truncateText(collapsed, maxLength);
}

interface TimelineToolRowProps {
  readonly part: Extract<MessageContentPart, { readonly type: 'tool-call' }>;
  readonly parentRunning: boolean;
  readonly parentAborted?: boolean;
  readonly parentCancelled?: boolean;
}

function TimelineToolRow({
  part,
  parentRunning,
  parentAborted = false,
  parentCancelled = false,
}: TimelineToolRowProps) {
  const [expanded, setExpanded] = useState(false);

  const isAbortedUnfinished =
    part.result === undefined && !part.isError && !parentRunning && parentAborted;
  const isError = part.isError === true || isAbortedUnfinished;
  const isStepRunning = part.result === undefined && !isError && parentRunning;
  const summaryHint = useMemo(
    () => extractToolSummaryHint(part.toolName, undefined, part.argsText),
    [part.toolName, part.argsText]
  );
  const formattedArgs = useMemo(
    () => (expanded ? formatStructuredPayload(part.argsText) : ''),
    [expanded, part.argsText]
  );
  const formattedResult = useMemo(
    () =>
      expanded
        ? isAbortedUnfinished
          ? parentCancelled
            ? '已中断'
            : '执行中断'
          : formatStructuredPayload(part.result)
        : '',
    [expanded, isAbortedUnfinished, parentCancelled, part.result]
  );

  return (
    <div
      data-timeline-step="tool-call"
      className="relative pb-2.5 pl-5 last:pb-0 before:absolute before:top-[19px] before:-bottom-[4px] before:left-[7px] before:w-px before:bg-line last:before:hidden"
    >
      <span
        aria-hidden="true"
        className="absolute top-[5px] left-0 flex h-[15px] w-[15px] items-center justify-center rounded-full bg-surface/70"
      >
        {isStepRunning ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-violet" />
        ) : isError ? (
          <XCircle className="h-3.5 w-3.5 text-danger" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 text-status-online" />
        )}
      </span>

      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded-chip px-1.5 py-0.5 text-left text-ui-xs text-ink-muted transition-colors hover:bg-ink/[0.04]"
      >
        <span
          className={cn(
            'font-mono font-medium text-ink',
            summaryHint ? 'max-w-[45%] shrink-0 truncate' : 'truncate'
          )}
        >
          {part.toolName}
        </span>
        {summaryHint ? (
          <span
            data-slot="tool-summary-hint"
            className="min-w-0 flex-1 truncate font-mono text-2xs text-ink-subtle"
          >
            {summaryHint}
          </span>
        ) : null}
        <ChevronRight
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-200',
            !summaryHint && 'ml-auto',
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
            <div className="mt-1.5 space-y-2 rounded-chip border border-line-subtle bg-surface/55 px-2.5 py-2 text-ui-xs">
              {formattedArgs ? (
                <div>
                  <div className="mb-1 font-medium text-ink-muted">输入参数</div>
                  <pre className="max-h-44 overflow-auto rounded-chip border border-line-subtle bg-ink/[0.035] p-2 font-mono text-2xs leading-relaxed text-ink">
                    {formattedArgs}
                  </pre>
                </div>
              ) : null}

              {formattedResult ? (
                <div>
                  <div
                    className={cn(
                      'mb-1 font-medium',
                      isError ? 'text-danger' : 'text-ink-muted'
                    )}
                  >
                    {isError ? '错误输出' : '执行结果'}
                  </div>
                  <pre
                    className={cn(
                      'max-h-48 overflow-auto rounded-chip border p-2 font-mono text-2xs leading-relaxed',
                      isError
                        ? 'border-danger/20 bg-danger-bg text-danger'
                        : 'border-line-subtle bg-ink/[0.035] text-ink'
                    )}
                  >
                    {formattedResult}
                  </pre>
                </div>
              ) : null}

              {!formattedArgs && !formattedResult ? (
                <div className="text-2xs text-ink-subtle">
                  {isStepRunning ? '正在等待工具返回结果…' : '无附加参数或输出'}
                </div>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

interface TimelineTextRowProps {
  readonly kind: 'reasoning' | 'text';
  readonly text: string;
}

function TimelineTextRow({ kind, text }: TimelineTextRowProps) {
  const [expanded, setExpanded] = useState(false);
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  const snippet = !expanded ? buildOneLineSnippet(trimmed) : '';
  const isReasoning = kind === 'reasoning';

  return (
    <div
      data-timeline-step={kind}
      className="relative pb-2.5 pl-5 last:pb-0 before:absolute before:top-[19px] before:-bottom-[4px] before:left-[7px] before:w-px before:bg-line last:before:hidden"
    >
      <span
        aria-hidden="true"
        className="absolute top-[5px] left-0 flex h-[15px] w-[15px] items-center justify-center rounded-full bg-surface/70"
      >
        {isReasoning ? (
          <Sparkles className="h-3.5 w-3.5 text-brand-violet" />
        ) : (
          <MessageSquareText className="h-3 w-3 text-ink-subtle" />
        )}
      </span>

      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded-chip px-1.5 py-0.5 text-left text-ui-xs text-ink-muted transition-colors hover:bg-ink/[0.04]"
      >
        <span className="shrink-0 font-medium text-ink/85">
          {isReasoning ? '思考过程' : '过程输出'}
        </span>
        {snippet ? (
          <span className="min-w-0 flex-1 truncate text-2xs text-ink-subtle">
            {snippet}
          </span>
        ) : null}
        <ChevronRight
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-200',
            !snippet && 'ml-auto',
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
            <div className="mt-1.5 rounded-chip border border-line-subtle bg-surface/55 px-2.5 py-2 text-ui-xs leading-relaxed whitespace-pre-wrap text-ink-secondary">
              {trimmed}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export interface SubagentStepTimelineProps {
  readonly steps: readonly MessageContentPart[];
  readonly compact?: boolean;
  readonly isRunning?: boolean;
  readonly isAborted?: boolean;
  readonly isCancelled?: boolean;
  readonly className?: string;
}

export function SubagentStepTimeline({
  steps,
  compact = false,
  isRunning = false,
  isAborted = false,
  isCancelled = false,
  className,
}: SubagentStepTimelineProps) {
  const visibleSteps = useMemo(
    () =>
      steps.filter(
        (step) => step.type === 'tool-call' || step.text.trim().length > 0
      ),
    [steps]
  );

  return (
    <div
      data-slot="subagent-timeline"
      className={cn(compact && 'max-h-64 overflow-y-auto', className)}
    >
      {visibleSteps.length === 0 ? (
        <div className="py-1 text-2xs text-ink-subtle">
          {isRunning ? '子代理正在启动，等待执行步骤…' : '暂无子步骤记录'}
        </div>
      ) : (
        visibleSteps.map((step, index) => {
          if (step.type === 'tool-call') {
            return (
              <TimelineToolRow
                key={`${step.toolCallId}-${index}`}
                part={step}
                parentRunning={isRunning}
                parentAborted={isAborted}
                parentCancelled={isCancelled}
              />
            );
          }
          return (
            <TimelineTextRow
              key={`${step.type}-${index}`}
              kind={step.type}
              text={step.text}
            />
          );
        })
      )}
    </div>
  );
}

const SubagentParallelGroupContext = createContext(false);

function useIsInSubagentParallelGroup(): boolean {
  return useContext(SubagentParallelGroupContext);
}

export function SubagentCard({
  toolCallId,
  toolName,
  args,
  argsText,
  result,
  isError,
  status,
}: ToolCallMessagePartProps<Record<string, unknown>, unknown>) {
  const [expanded, setExpanded] = useState(false);
  const messageState = useAuiState((s) => s.message);
  const ctx = useChatMessageContext();
  const { openPreview } = usePreview();
  const inParallelGroup = useIsInSubagentParallelGroup();

  const parsed = parseMessageCustomMetadata(
    messageState.metadata?.custom as Record<string, unknown> | undefined
  );
  const chatMessage = parsed?.chatMessage;
  const sender = chatMessage?.sender;

  const isRestrictedToOwner = Boolean(
    sender &&
      sender.kind === 'agent' &&
      sender.toolDetailsVisibility === 'restricted' &&
      sender.ownerId &&
      sender.ownerId !== ctx?.currentUser?.id &&
      ctx?.viewingAgent?.id !== sender.id
  );

  const isErrorState = Boolean(isError);
  const isRunning =
    status.type === 'running' || (result === undefined && !isErrorState);
  const subagentStatus: 'running' | 'completed' | 'error' = isRunning
    ? 'running'
    : isErrorState
      ? 'error'
      : 'completed';

  const meta = useMemo(
    () => parseSubagentMeta(toolName, args, argsText),
    [toolName, args, argsText]
  );

  const childSteps = useMemo(
    () =>
      isRestrictedToOwner
        ? []
        : extractSubagentChildParts(chatMessage?.parts, toolCallId),
    [chatMessage?.parts, toolCallId, isRestrictedToOwner]
  );

  const stepsSummary = useMemo(
    () => summarizeSubagentSteps(childSteps),
    [childSteps]
  );

  const resultText = useMemo(
    () =>
      isRestrictedToOwner
        ? ''
        : resolveSubagentFinalReport(childSteps, result),
    [childSteps, result, isRestrictedToOwner]
  );

  const statusIcon = isRunning ? (
    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-violet" />
  ) : isErrorState ? (
    <XCircle className="h-3.5 w-3.5 shrink-0 text-danger" />
  ) : (
    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-status-online" />
  );

  const parentAgent = sender?.kind === 'agent' ? sender : undefined;

  const roleBadgeIcon = parentAgent ? (
    <AgentAvatar
      sender={parentAgent}
      size="2xs"
      showStatusDot={false}
      data-testid="subagent-parent-avatar"
    />
  ) : (
    <Bot className="h-3 w-3 shrink-0" aria-hidden="true" />
  );

  if (isRestrictedToOwner) {
    return (
      <div
        data-testid="subagent-card-restricted"
        className={cn(
          'flex items-center gap-2 rounded-item border border-line bg-surface/50 px-3 py-2 text-ui-xs text-ink-muted',
          !inParallelGroup && 'mb-2.5'
        )}
      >
        {statusIcon}
        <span className="inline-flex shrink-0 items-center gap-1 rounded-chip bg-brand-violet-soft px-1.5 py-0.5 text-2xs font-medium text-brand-violet">
          {roleBadgeIcon}
          <span>{meta.role}</span>
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-ink">
          {meta.title}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-ink-subtle">
          <Lock className="h-3 w-3" aria-hidden="true" />
          <span>子代理明细仅归属人可见</span>
        </span>
      </div>
    );
  }

  const isMessageCancelled = chatMessage?.status === 'cancelled';
  const isMessageAborted =
    isMessageCancelled || chatMessage?.status === 'error';
  const isInterruptedSubagent =
    isErrorState &&
    (result === '已中断' ||
      result === '已取消' ||
      result === '执行中断' ||
      result === '未完成');
  const errorLabel = isInterruptedSubagent
    ? isMessageCancelled
      ? '已中断'
      : '执行中断'
    : '失败';

  const activityLabel = isRunning
    ? stepsSummary.activeStepLabel
      ? `正在执行 ${stepsSummary.activeStepLabel} · 第 ${stepsSummary.totalSteps} 步`
      : stepsSummary.totalSteps > 0
        ? `运行中 · ${stepsSummary.totalSteps} 步`
        : '执行中'
    : stepsSummary.totalSteps > 0
      ? isErrorState
        ? `${stepsSummary.totalSteps} 步 · ${errorLabel}`
        : `${stepsSummary.totalSteps} 步`
      : isErrorState
        ? errorLabel
        : '已完成';

  const handleOpenSidebar = () => {
    const messageId = chatMessage?.id ?? messageState.id;
    const groupId = chatMessage?.groupId ?? '';
    openPreview(
      {
        kind: 'subagent',
        id: `subagent-${messageId}-${toolCallId}`,
        title: meta.title,
        messageId,
        groupId,
        toolCallId,
        role: meta.role,
        ...(parentAgent ? { agent: parentAgent } : {}),
        ...(meta.model ? { model: meta.model } : {}),
        ...(meta.prompt ? { prompt: meta.prompt } : {}),
        status: subagentStatus,
        steps: childSteps,
        ...(resultText ? { result: resultText } : {}),
      },
      { preview: false }
    );
  };

  const isLongResult = resultText.length > MAX_INLINE_RESULT_LENGTH;
  const resultExcerpt = isLongResult
    ? truncateText(resultText, MAX_INLINE_RESULT_LENGTH)
    : resultText;

  return (
    <div
      data-testid="subagent-card"
      data-subagent-status={subagentStatus}
      className={cn(
        'overflow-hidden rounded-item border border-line bg-surface/50',
        !inParallelGroup && 'mb-2.5'
      )}
    >
      <div className="flex items-center gap-1.5 px-3 py-2 transition-colors hover:bg-ink/[0.04]">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-ui-xs text-ink-muted"
        >
          {statusIcon}

          <span className="inline-flex shrink-0 items-center gap-1 rounded-chip bg-brand-violet-soft px-1.5 py-0.5 text-2xs font-medium text-brand-violet">
            {roleBadgeIcon}
            <span>{meta.role}</span>
          </span>

          <span className="min-w-0 flex-1 truncate font-medium text-ink">
            {meta.title}
          </span>

          {meta.model ? (
            <span className="hidden shrink-0 rounded-chip bg-ink/[0.045] px-1.5 py-0.5 font-mono text-2xs text-ink-secondary sm:inline-flex">
              {meta.model}
            </span>
          ) : null}

          <span
            data-slot="subagent-activity"
            className={cn(
              'shrink-0 text-2xs tabular-nums',
              isErrorState ? 'text-danger' : 'text-ink-subtle'
            )}
          >
            {activityLabel}
          </span>

          <ChevronRight
            className={cn(
              'h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-200',
              expanded && 'rotate-90'
            )}
          />
        </button>

        <button
          type="button"
          aria-label="侧栏展开子代理"
          onClick={handleOpenSidebar}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-line bg-surface/65 px-2 font-sans text-2xs font-medium text-ink transition-colors hover:bg-surface"
        >
          <PanelRightOpen className="h-3 w-3" aria-hidden="true" />
          <span>侧栏展开</span>
        </button>
      </div>

      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: CHATBOT_TOKENS.easing }}
            className="overflow-hidden"
          >
            <div className="border-t border-line-subtle bg-surface/35 px-3 py-2.5">
              <SubagentStepTimeline
                steps={childSteps}
                compact
                isRunning={isRunning}
                isAborted={isMessageAborted || isErrorState}
                isCancelled={isMessageCancelled}
              />
            </div>

            {!isRunning && resultExcerpt ? (
              <div
                data-slot="subagent-result-summary"
                className="border-t border-line-subtle px-3 py-2 text-ui-xs"
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span
                    className={cn(
                      'font-medium',
                      isErrorState ? 'text-danger' : 'text-ink-muted'
                    )}
                  >
                    {isErrorState ? '错误摘要' : '返回摘要'}
                  </span>
                  {isLongResult ? (
                    <button
                      type="button"
                      onClick={handleOpenSidebar}
                      className="cursor-pointer text-2xs font-medium text-brand-violet transition-opacity hover:opacity-80"
                    >
                      在侧栏查看完整汇报
                    </button>
                  ) : null}
                </div>
                <p
                  className={cn(
                    'leading-relaxed whitespace-pre-wrap',
                    isErrorState ? 'text-danger' : 'text-ink-secondary'
                  )}
                >
                  {resultExcerpt}
                </p>
              </div>
            ) : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export type SubagentGroupPart =
  MessagePrimitive.GroupedParts.GroupPart<'group-subagent'>;

export interface SubagentParallelGroupProps {
  readonly part: SubagentGroupPart;
  readonly children: ReactNode;
}

export function SubagentParallelGroup({
  part,
  children,
}: SubagentParallelGroupProps) {
  const [expanded, setExpanded] = useState(true);
  const messageParts = useAuiState((s) => s.message.parts);

  const counts = useMemo(() => {
    let total = 0;
    let completed = 0;
    let running = 0;
    let errored = 0;

    for (const index of part.indices) {
      const item = messageParts[index];
      if (!item || item.type !== 'tool-call') {
        continue;
      }
      total += 1;
      const isErr = item.isError === true;
      const isRun =
        item.status.type === 'running' ||
        (item.result === undefined && !isErr);
      if (isErr) {
        errored += 1;
      }
      if (isRun) {
        running += 1;
      } else {
        completed += 1;
      }
    }

    const effectiveTotal = total > 0 ? total : part.indices.length;
    return {
      total: effectiveTotal,
      completed,
      running,
      errored,
    };
  }, [messageParts, part.indices]);

  const headerTitle =
    counts.running > 0 && counts.completed === 0
      ? `并行子代理 · 正在运行 ${counts.running}/${counts.total}`
      : counts.errored > 0 && counts.running === 0
        ? `并行子代理 · 已完成 ${counts.completed}/${counts.total}（含失败）`
        : `并行子代理 · 已完成 ${counts.completed}/${counts.total}`;

  return (
    <div
      data-testid="subagent-parallel-group"
      data-slot="subagent-parallel-group"
      className="mb-2.5 overflow-hidden rounded-item border border-line bg-surface/40"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full cursor-pointer items-center gap-2 bg-ink/[0.02] px-3 py-2 text-left text-ui-xs text-ink-muted transition-colors hover:bg-ink/[0.04]"
      >
        {counts.running > 0 ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-violet" />
        ) : counts.errored > 0 ? (
          <XCircle className="h-3.5 w-3.5 shrink-0 text-danger" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-status-online" />
        )}

        <span className="truncate font-medium text-ink tabular-nums">
          {headerTitle}
        </span>

        {counts.running > 0 && counts.completed > 0 ? (
          <span className="inline-flex shrink-0 items-center rounded-full bg-brand-violet-soft px-2 py-0.5 text-2xs font-medium text-brand-violet tabular-nums">
            正在运行 {counts.running}/{counts.total}
          </span>
        ) : null}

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
            <div className="space-y-1.5 border-t border-line-subtle p-2">
              <SubagentParallelGroupContext.Provider value={true}>
                {children}
              </SubagentParallelGroupContext.Provider>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
