import { MessagePrimitive } from '@assistant-ui/react';

export function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export interface SystemMessageRowProps {
  readonly text: string;
  readonly createdAt: string;
  readonly variant?: 'default' | 'context-reset';
}

export function SystemMessageRow({
  text,
  createdAt,
  variant = 'default',
}: SystemMessageRowProps) {
  if (variant === 'context-reset') {
    const timeLabel = formatMessageTime(createdAt);
    return (
      <MessagePrimitive.Root
        role="separator"
        aria-label={text}
        data-testid="context-reset-divider"
        className="mx-auto my-4 flex w-full max-w-[820px] items-center gap-3 px-6 text-ui-xs text-ink-muted"
      >
        <div className="h-px flex-1 bg-line" />
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-surface-subtle px-3 py-0.5 font-medium text-ink-secondary">
          <span>{text}</span>
          {timeLabel ? (
            <time className="text-2xs text-ink-subtle tabular-nums">
              {timeLabel}
            </time>
          ) : null}
        </span>
        <div className="h-px flex-1 bg-line" />
      </MessagePrimitive.Root>
    );
  }
  return (
    <MessagePrimitive.Root className="mx-auto my-2 flex w-full max-w-[820px] flex-wrap items-baseline justify-center gap-x-2 gap-y-0.5 px-6 text-center text-ui text-ink-secondary">
      <span>{text}</span>
      <time className="text-ui-sm text-ink-subtle tabular-nums">
        {formatMessageTime(createdAt)}
      </time>
    </MessagePrimitive.Root>
  );
}

export interface RecalledMessageRowProps {
  readonly senderName: string;
}

export function RecalledMessageRow({ senderName }: RecalledMessageRowProps) {
  return (
    <MessagePrimitive.Root className="mx-auto my-2 flex w-full max-w-[820px] justify-center px-6">
      <span className="rounded-full bg-line-subtle px-3 py-1 text-ui-xs text-ink-faint">
        {senderName} 撤回了一条消息
      </span>
    </MessagePrimitive.Root>
  );
}

export interface UnreadDividerProps {
  readonly label: string;
}

export function UnreadDivider({ label }: UnreadDividerProps) {
  return (
    <div
      role="separator"
      aria-label={label}
      className="my-4 flex items-center gap-3 text-ui-sm font-bold text-blue-600"
    >
      <div className="h-px flex-1 bg-blue-600/28" />
      <span className="shrink-0">{label}</span>
      <div className="h-px flex-1 bg-blue-600/28" />
    </div>
  );
}
