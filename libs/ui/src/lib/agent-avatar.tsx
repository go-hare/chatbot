import type { Sender } from '@chatbot/shared-domain';
import { Avatar, cn } from '@heroui/react';
import { Bot } from 'lucide-react';
import { WAKE_STATE_META, pickSenderAvatarTone } from './tokens';

export interface AgentAvatarProps {
  readonly sender: Sender;
  readonly size?: 'xs' | 'sm' | 'md' | 'lg';
  readonly showStatusDot?: boolean;
  readonly className?: string;
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md' | 'lg', string> = {
  xs: 'h-5 w-5 text-[9.5px]',
  sm: 'h-7 w-7 text-[11px]',
  md: 'h-9 w-9 text-[13px]',
  lg: 'h-11 w-11 text-[15px]',
};

const HEROUI_SIZE_MAP: Record<'xs' | 'sm' | 'md' | 'lg', 'sm' | 'md' | 'lg'> = {
  xs: 'sm',
  sm: 'sm',
  md: 'md',
  lg: 'lg',
};

function initialsForName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return '?';
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function AgentAvatar({
  sender,
  size = 'md',
  showStatusDot = true,
  className,
}: AgentAvatarProps) {
  const tone = pickSenderAvatarTone(sender);

  const wakeMeta =
    sender.kind === 'agent' ? WAKE_STATE_META[sender.wakeState] : null;

  return (
    <div className={cn('relative inline-flex shrink-0', className)}>
      <Avatar
        size={HEROUI_SIZE_MAP[size]}
        className={cn(
          'rounded-full border border-white/70 font-medium shadow-[0_2px_8px_-3px_rgba(0,0,0,0.18)]',
          SIZE_CLASSES[size],
          tone
        )}
      >
        {sender.avatar ? (
          <Avatar.Image src={sender.avatar} alt={sender.name} />
        ) : null}
        <Avatar.Fallback className={cn('font-medium tracking-tight', tone)}>
          {sender.kind === 'agent' ? (
            <span className="flex items-center justify-center">
              <Bot
                className={
                  size === 'xs'
                    ? 'h-3 w-3'
                    : size === 'sm'
                      ? 'h-3.5 w-3.5'
                      : 'h-4 w-4'
                }
              />
            </span>
          ) : (
            initialsForName(sender.name)
          )}
        </Avatar.Fallback>
      </Avatar>

      {showStatusDot && wakeMeta ? (
        <span
          title={wakeMeta.label}
          className={cn(
            'absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white',
            wakeMeta.dotClass
          )}
        />
      ) : null}
    </div>
  );
}
