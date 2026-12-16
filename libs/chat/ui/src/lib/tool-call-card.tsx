import { useMemo, useState } from 'react';
import {
  useAuiState,
  type ToolCallMessagePartProps,
} from '@assistant-ui/react';
import { CHATBOT_TOKENS, cn } from '@chatbot/shared-ui';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CheckCircle2,
  ChevronRight,
  Loader2,
  Lock,
  Wrench,
  XCircle,
} from 'lucide-react';
import { parseMessageCustomMetadata } from './message-metadata';
import { useChatMessageContext } from './message/message-context';
import { useIsInProcessTimeline } from './message/process-group';

const MAX_HINT_LENGTH = 48;
const MAX_DISPLAY_PAYLOAD_CHARS = 16_000;
export const MAX_PRETTY_PRINT_PAYLOAD_CHARS = 128 * 1024;

export function clipPayloadForDisplay(raw: string): string {
  if (raw.length <= MAX_DISPLAY_PAYLOAD_CHARS) {
    return raw;
  }
  return `${raw.slice(0, MAX_DISPLAY_PAYLOAD_CHARS)}\n… (已截断显示，共 ${raw.length} 字符)`;
}

function isEmptyJsonObjectString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '{}') {
    return true;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      Object.keys(parsed).length === 0
    );
  } catch {
    return false;
  }
}

function truncateHint(raw: string, maxLen = MAX_HINT_LENGTH): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return '';
  }
  return collapsed.length > maxLen
    ? `${collapsed.slice(0, maxLen - 1)}…`
    : collapsed;
}

function formatPathHint(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/[\\/]+$/, '');
  if (!cleaned) {
    return '';
  }
  if (cleaned.length <= MAX_HINT_LENGTH) {
    return cleaned;
  }
  const segments = cleaned.split(/[\\/]/).filter(Boolean);
  if (segments.length >= 2) {
    return truncateHint(segments.slice(-2).join('/'));
  }
  return truncateHint(segments[segments.length - 1] ?? cleaned);
}

function parseArgsRecord(
  args: Record<string, unknown> | undefined,
  argsText: string | undefined
): Record<string, unknown> | null {
  if (args && typeof args === 'object' && Object.keys(args).length > 0) {
    return args;
  }
  if (typeof argsText === 'string' && argsText.trim()) {
    const trimmed = argsText.trim();
    if (trimmed.length > MAX_PRETTY_PRINT_PAYLOAD_CHARS) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function pickFirstString(
  record: Record<string, unknown>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
  }
  return null;
}

export function extractToolSummaryHint(
  toolName: string,
  args: Record<string, unknown> | undefined,
  argsText: string | undefined
): string | null {
  const record = parseArgsRecord(args, argsText);
  if (!record) {
    return null;
  }

  const lower = (typeof toolName === 'string' ? toolName : '').toLowerCase();

  if (
    lower === 'bash' ||
    lower.includes('shell') ||
    lower.includes('exec') ||
    lower.includes('command')
  ) {
    const cmd = pickFirstString(record, ['command', 'cmd', 'script']);
    return cmd ? truncateHint(cmd) : null;
  }

  if (
    lower === 'read' ||
    lower === 'edit' ||
    lower === 'write' ||
    lower === 'multiedit' ||
    lower === 'notebookedit' ||
    lower === 'read_file' ||
    lower === 'write_file' ||
    lower === 'edit_file' ||
    lower === 'view_file'
  ) {
    const filePath = pickFirstString(record, [
      'file_path',
      'path',
      'filePath',
      'target_file',
      'filename',
    ]);
    return filePath ? formatPathHint(filePath) : null;
  }

  if (
    lower.startsWith('chatbot_browser') ||
    lower === 'webfetch' ||
    lower.includes('browser') ||
    lower.includes('fetch')
  ) {
    const url = pickFirstString(record, ['url', 'href', 'target_url']);
    if (url) {
      return truncateHint(url);
    }
    const target = pickFirstString(record, ['selector', 'text', 'query']);
    return target ? truncateHint(target) : null;
  }

  if (
    lower === 'grep' ||
    lower === 'glob' ||
    lower === 'websearch' ||
    lower.includes('search') ||
    lower.includes('find')
  ) {
    const pattern = pickFirstString(record, [
      'pattern',
      'query',
      'q',
      'regex',
      'glob',
    ]);
    return pattern ? truncateHint(pattern) : null;
  }

  const fallbackPath = pickFirstString(record, [
    'file_path',
    'path',
    'filePath',
  ]);
  if (fallbackPath) {
    return formatPathHint(fallbackPath);
  }

  const fallback = pickFirstString(record, [
    'command',
    'url',
    'pattern',
    'query',
    'title',
    'name',
  ]);
  return fallback ? truncateHint(fallback) : null;
}

export function formatStructuredPayload(
  value: unknown,
  fallbackText?: string
): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return '';
    }
    if (trimmed.length > MAX_PRETTY_PRINT_PAYLOAD_CHARS) {
      return clipPayloadForDisplay(trimmed);
    }
    try {
      return clipPayloadForDisplay(JSON.stringify(JSON.parse(trimmed), null, 2));
    } catch {
      return clipPayloadForDisplay(trimmed);
    }
  }
  if (value !== undefined && value !== null) {
    try {
      return clipPayloadForDisplay(JSON.stringify(value, null, 2));
    } catch {
      return clipPayloadForDisplay(String(value));
    }
  }
  if (fallbackText) {
    return formatStructuredPayload(fallbackText);
  }
  return '';
}

export function ToolCallCard({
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
  const inTimeline = useIsInProcessTimeline();

  const parsed = parseMessageCustomMetadata(
    messageState.metadata?.custom as Record<string, unknown> | undefined
  );
  const sender = parsed?.chatMessage.sender;

  const isRestrictedToOwner = Boolean(
    sender &&
      sender.kind === 'agent' &&
      sender.toolDetailsVisibility === 'restricted' &&
      sender.ownerId &&
      sender.ownerId !== ctx?.currentUser?.id &&
      ctx?.viewingAgent?.id !== sender.id
  );

  const safeToolName =
    typeof toolName === 'string' && toolName.trim() ? toolName : 'Tool';
  const isRunning =
    status.type === 'running' || (result === undefined && !isError);
  const summaryHint = useMemo(() => {
    if (isRestrictedToOwner) {
      return null;
    }
    const argHint = extractToolSummaryHint(safeToolName, args, argsText);
    if (argHint) {
      return argHint;
    }
    if (typeof result === 'string' && result.trim()) {
      return truncateHint(result);
    }
    return null;
  }, [isRestrictedToOwner, safeToolName, args, argsText, result]);
  const formattedArgs = useMemo(() => {
    if (!expanded || isRestrictedToOwner) {
      return '';
    }
    const formatted = formatStructuredPayload(argsText || args);
    if (!formatted || isEmptyJsonObjectString(formatted)) {
      return '';
    }
    return clipPayloadForDisplay(formatted);
  }, [expanded, isRestrictedToOwner, argsText, args]);
  const formattedResult = useMemo(() => {
    if (!expanded || isRestrictedToOwner) {
      return '';
    }
    const formatted = formatStructuredPayload(result);
    return formatted ? clipPayloadForDisplay(formatted) : '';
  }, [expanded, isRestrictedToOwner, result]);

  const isMessageCancelled = parsed?.chatMessage.status === 'cancelled';
  const isInterruptedTool =
    Boolean(isError) &&
    (result === '已中断' ||
      result === '已取消' ||
      result === '执行中断' ||
      result === '未完成');
  const errorBadgeLabel = isInterruptedTool
    ? isMessageCancelled
      ? '已中断'
      : '执行中断'
    : '失败';

  const statusBadge = isRunning ? (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-ink/[0.05] px-2 py-0.5 text-2xs font-medium text-ink-muted">
      <Loader2 className="h-3 w-3 animate-spin text-brand-violet" />
      <span>执行中</span>
    </span>
  ) : isError ? (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-2xs font-medium text-danger">
      <XCircle className="h-3 w-3" />
      <span>{errorBadgeLabel}</span>
    </span>
  ) : (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-status-online-bg px-2 py-0.5 text-2xs font-medium text-status-online-ink">
      <CheckCircle2 className="h-3 w-3 text-status-online" />
      <span>已完成</span>
    </span>
  );

  const timelineNodeIcon = (
    <span
      aria-hidden="true"
      className="absolute top-[5px] left-0 flex h-[15px] w-[15px] items-center justify-center rounded-full bg-surface/70"
    >
      {isRunning ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-violet" />
      ) : isError ? (
        <XCircle className="h-3.5 w-3.5 text-danger" />
      ) : (
        <CheckCircle2 className="h-3.5 w-3.5 text-status-online" />
      )}
    </span>
  );

  const detailsContent = (
    <>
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
          {isRunning ? '正在等待工具返回结果…' : '无附加参数或输出'}
        </div>
      ) : null}
    </>
  );

  if (inTimeline) {
    if (isRestrictedToOwner) {
      return (
        <div
          data-testid="tool-call-card-restricted"
          data-timeline-step="tool-call"
          className="relative pb-2.5 pl-5 last:pb-0 before:absolute before:top-[19px] before:-bottom-[4px] before:left-[7px] before:w-px before:bg-line last:before:hidden"
        >
          {timelineNodeIcon}
          <div className="flex items-center gap-1.5 px-1.5 py-0.5 text-ui-xs text-ink-muted">
            <span className="truncate font-mono font-medium text-ink">
              {toolName}
            </span>
            {statusBadge}
            <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-2xs text-ink-subtle">
              <Lock className="h-3 w-3" />
              <span>工具明细仅归属人可见</span>
            </span>
          </div>
        </div>
      );
    }

    return (
      <div
        data-testid="tool-call-card"
        data-timeline-step="tool-call"
        className="relative pb-2.5 pl-5 last:pb-0 before:absolute before:top-[19px] before:-bottom-[4px] before:left-[7px] before:w-px before:bg-line last:before:hidden"
      >
        {timelineNodeIcon}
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
            {toolName}
          </span>
          {summaryHint ? (
            <span
              data-slot="tool-summary-hint"
              className="min-w-0 flex-1 truncate font-mono text-2xs text-ink-subtle"
            >
              {summaryHint}
            </span>
          ) : null}
          {statusBadge}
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
                {detailsContent}
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    );
  }

  if (isRestrictedToOwner) {
    return (
      <div
        data-testid="tool-call-card-restricted"
        className="mb-2.5 flex items-center gap-2 rounded-item border border-line bg-surface/50 px-3 py-2 text-ui-xs text-ink-muted"
      >
        <Wrench className="h-3.5 w-3.5 shrink-0 text-ink-subtle" />
        <span className="truncate font-mono font-medium text-ink">
          {toolName}
        </span>
        {statusBadge}
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-2xs text-ink-subtle">
          <Lock className="h-3 w-3" />
          <span>工具明细仅归属人可见</span>
        </span>
      </div>
    );
  }

  return (
    <div
      data-testid="tool-call-card"
      className="mb-2.5 overflow-hidden rounded-item border border-line bg-surface/50"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-ui-xs text-ink-muted transition-colors hover:bg-ink/[0.04]"
      >
        <Wrench className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
        <span
          className={cn(
            'font-mono font-medium text-ink',
            summaryHint ? 'max-w-[45%] shrink-0 truncate' : 'truncate'
          )}
        >
          {toolName}
        </span>
        {summaryHint ? (
          <span
            data-slot="tool-summary-hint"
            className="min-w-0 flex-1 truncate font-mono text-2xs text-ink-subtle"
          >
            {summaryHint}
          </span>
        ) : null}
        {statusBadge}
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
            <div className="space-y-2 border-t border-line-subtle bg-surface/35 px-3 py-2.5 text-ui-xs">
              {detailsContent}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
