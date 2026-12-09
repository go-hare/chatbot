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
}

export function SystemMessageRow({ text, createdAt }: SystemMessageRowProps) {
  return (
    <MessagePrimitive.Root className="mx-auto my-2 flex w-full max-w-[820px] flex-wrap items-baseline justify-center gap-x-2 gap-y-0.5 px-6 text-center text-[13px] text-[#5f5f64]">
      <span>{text}</span>
      <time className="text-[12.5px] text-[#8e8e93] tabular-nums">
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
      <span className="rounded-full bg-black/[0.04] px-3 py-1 text-[12px] text-[#00000066]">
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
      className="my-4 flex items-center gap-3 text-[12.5px] font-bold text-[#2457d6]"
    >
      <div className="h-px flex-1 bg-[#2457d647]" />
      <span className="shrink-0">{label}</span>
      <div className="h-px flex-1 bg-[#2457d647]" />
    </div>
  );
}
