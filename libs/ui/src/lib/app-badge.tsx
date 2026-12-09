import type { AgentWakeState } from '@chatbot/shared-domain';
import { Chip, cn } from '@heroui/react';
import { WAKE_STATE_META } from './tokens';

export interface PlatformBadgeProps {
  readonly label: string;
  readonly className?: string;
}

export function PlatformBadge({ label, className }: PlatformBadgeProps) {
  return (
    <Chip
      size="sm"
      variant="soft"
      className={cn(
        'h-5 rounded-full border border-[#00000010] bg-black/[0.04] px-2 text-[11px] font-medium tracking-tight text-[#0000008c]',
        className
      )}
    >
      <Chip.Label>{label}</Chip.Label>
    </Chip>
  );
}

export interface UnreadBadgeProps {
  readonly count: number;
  readonly className?: string;
}

export function UnreadBadge({ count, className }: UnreadBadgeProps) {
  if (count <= 0) {
    return null;
  }
  const label = count > 99 ? '99+' : String(count);
  return (
    <span
      aria-label={`${count} 条未读消息`}
      className={cn(
        'inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#1d1d1f] px-1.5 text-[11px] font-medium text-white tabular-nums',
        className
      )}
    >
      {label}
    </span>
  );
}

export interface WakeStateBadgeProps {
  readonly state: AgentWakeState;
  readonly className?: string;
}

export function WakeStateBadge({ state, className }: WakeStateBadgeProps) {
  const meta = WAKE_STATE_META[state];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium',
        meta.pillClass,
        className
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotClass)} />
      <span>{meta.label}</span>
    </span>
  );
}
