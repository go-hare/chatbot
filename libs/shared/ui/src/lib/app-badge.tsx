import {
  formatWakeModeLabel,
  type AgentWakeState,
  type WakeMode,
} from '@chatbot/shared-util-domain';
import { Chip } from '@heroui/react';
import { cn } from './cn';
import { WAKE_STATE_META, pickPlatformBadgeTone } from './tokens';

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
        'h-5 rounded-full border px-2 text-2xs font-medium tracking-tight',
        pickPlatformBadgeTone(label),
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
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#ff3b30] px-[5px] text-[10.5px] font-bold text-white tabular-nums',
        className
      )}
    >
      {label}
    </span>
  );
}

export interface WakeStateBadgeProps {
  readonly state: AgentWakeState;
  readonly wakeMode?: WakeMode;
  readonly className?: string;
}

export function WakeStateBadge({
  state,
  wakeMode,
  className,
}: WakeStateBadgeProps) {
  const meta = WAKE_STATE_META[state];
  const displayLabel =
    state !== 'thinking' && wakeMode ? formatWakeModeLabel(wakeMode) : meta.label;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-2xs font-medium',
        meta.pillClass,
        className
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotClass)} />
      <span>{displayLabel}</span>
    </span>
  );
}
