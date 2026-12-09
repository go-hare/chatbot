import { useState } from 'react';
import {
  useAuiState,
  type ToolCallMessagePartProps,
} from '@assistant-ui/react';
import { PACHAT_TOKENS, cn } from '@chatbot/shared-ui';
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

function formatStructuredPayload(value: unknown, fallbackText?: string): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return '';
    }
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return trimmed;
    }
  }
  if (value !== undefined && value !== null) {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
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

  const isRunning =
    status.type === 'running' || (result === undefined && !isError);
  const formattedArgs = isRestrictedToOwner
    ? ''
    : formatStructuredPayload(argsText || args);
  const formattedResult = isRestrictedToOwner
    ? ''
    : formatStructuredPayload(result);

  const statusBadge = isRunning ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 text-2xs font-medium text-ink-muted">
      <Loader2 className="h-3 w-3 animate-spin text-brand-violet" />
      <span>执行中</span>
    </span>
  ) : isError ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-2xs font-medium text-danger">
      <XCircle className="h-3 w-3" />
      <span>失败</span>
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-status-online-bg px-2 py-0.5 text-2xs font-medium text-status-online-ink">
      <CheckCircle2 className="h-3 w-3 text-status-online" />
      <span>已完成</span>
    </span>
  );

  if (isRestrictedToOwner) {
    return (
      <div
        data-testid="tool-call-card-restricted"
        className="mb-2.5 flex items-center gap-2 rounded-item border border-line bg-surface px-3 py-2 text-ui-xs text-ink-muted"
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
      className="mb-2.5 overflow-hidden rounded-item border border-line bg-surface"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-ui-xs text-ink-muted transition-colors hover:bg-surface-muted"
      >
        <Wrench className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
        <span className="truncate font-mono font-medium text-ink">
          {toolName}
        </span>
        {statusBadge}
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
            transition={{ duration: 0.2, ease: PACHAT_TOKENS.easing }}
            className="overflow-hidden"
          >
            <div className="space-y-2 border-t border-line-subtle bg-surface-tint px-3 py-2.5 text-ui-xs">
              {formattedArgs ? (
                <div>
                  <div className="mb-1 font-medium text-ink-muted">
                    输入参数
                  </div>
                  <pre className="max-h-44 overflow-auto rounded-chip border border-line-subtle bg-surface-muted p-2 font-mono text-2xs leading-relaxed text-ink">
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
                        : 'border-line-subtle bg-surface-muted text-ink'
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
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
