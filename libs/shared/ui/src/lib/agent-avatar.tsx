import { useState } from 'react';
import type { Sender } from '@chatbot/shared-util-domain';
import { Avatar } from '@heroui/react';
import { cn } from './cn';
import { resolveCrossPetArt } from './agent-character-art';
import {
  AgentPlatformIcon,
  pickAgentAvatarSurface,
  resolveAgentPlatformKey,
} from './agent-platform-icon';
import { useAvatarTheme } from './avatar-theme-context';
import { WAKE_STATE_META, pickSenderAvatarTone } from './tokens';

export type AgentAvatarSize = '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export interface AgentAvatarProps {
  readonly sender: Sender;
  readonly size?: AgentAvatarSize;
  readonly showStatusDot?: boolean;
  readonly className?: string;
  readonly 'data-testid'?: string;
}

const SIZE_CLASSES: Record<AgentAvatarSize, string> = {
  '2xs': 'h-4 w-4 text-[9px]',
  xs: 'h-5 w-5 text-[10px]',
  sm: 'h-7 w-7 text-2xs',
  md: 'h-9 w-9 text-ui',
  lg: 'h-11 w-11 text-ui-lg',
  xl: 'h-16 w-16 text-[20px]',
};

const AGENT_ICON_SIZE_CLASSES: Record<AgentAvatarSize, string> = {
  '2xs': 'h-3 w-3',
  xs: 'h-3.5 w-3.5',
  sm: 'h-5 w-5',
  md: 'h-[26px] w-[26px]',
  lg: 'h-8 w-8',
  xl: 'h-10 w-10',
};

const HEROUI_SIZE_MAP: Record<AgentAvatarSize, 'sm' | 'md' | 'lg'> = {
  '2xs': 'sm',
  xs: 'sm',
  sm: 'sm',
  md: 'md',
  lg: 'lg',
  xl: 'lg',
};

function initialsForName(name: string, maxChars: number): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return '?';
  }
  return trimmed.slice(0, maxChars).toUpperCase();
}

export function AgentAvatar({
  sender,
  size = 'md',
  showStatusDot = true,
  className,
  'data-testid': testId,
}: AgentAvatarProps) {
  const avatarTheme = useAvatarTheme();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const isAgent = sender.kind === 'agent';
  const resolvedPlatform = isAgent
    ? resolveAgentPlatformKey(sender.platform, sender.badge, sender.id)
    : null;
  const crossPetArt =
    isAgent && avatarTheme === 'crosspet'
      ? resolveCrossPetArt(sender.platform, sender.badge, sender.id)
      : null;
  const showCrossPet = Boolean(
    crossPetArt && !sender.avatar && failedSrc !== crossPetArt.avatarUrl
  );
  const surfaceClass =
    showCrossPet && crossPetArt
      ? crossPetArt.surfaceClass
      : resolvedPlatform
        ? pickAgentAvatarSurface(resolvedPlatform)
        : pickSenderAvatarTone(sender);

  const wakeMeta = isAgent ? WAKE_STATE_META[sender.wakeState] : null;

  return (
    <div
      data-testid={testId}
      className={cn('relative inline-flex shrink-0', className)}
    >
      <Avatar
        size={HEROUI_SIZE_MAP[size]}
        className={cn(
          'overflow-hidden rounded-full font-medium',
          isAgent
            ? 'shadow-[0_1px_4px_rgba(0,0,0,0.06)]'
            : 'border border-white/70 shadow-[0_2px_8px_-3px_rgba(0,0,0,0.18)]',
          SIZE_CLASSES[size],
          surfaceClass
        )}
      >
        {sender.avatar ? (
          <Avatar.Image src={sender.avatar} alt={sender.name} />
        ) : null}
        <Avatar.Fallback
          className={cn(
            'h-full w-full overflow-hidden font-medium tracking-tight',
            isAgent ? cn(surfaceClass, 'ring-0') : surfaceClass
          )}
        >
          {showCrossPet && crossPetArt ? (
            <img
              src={crossPetArt.avatarUrl}
              alt={sender.name}
              data-crosspet-character={crossPetArt.characterId}
              onError={() => setFailedSrc(crossPetArt.avatarUrl)}
              className="h-full w-full object-cover object-center select-none"
            />
          ) : isAgent && resolvedPlatform ? (
            <span className="flex items-center justify-center">
              <AgentPlatformIcon
                platform={resolvedPlatform}
                className={AGENT_ICON_SIZE_CLASSES[size]}
              />
            </span>
          ) : (
            initialsForName(sender.name, size === '2xs' || size === 'xs' ? 1 : 2)
          )}
        </Avatar.Fallback>
      </Avatar>

      {showStatusDot && wakeMeta ? (
        <span
          title={wakeMeta.label}
          className={cn(
            'absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-surface',
            wakeMeta.dotClass
          )}
        />
      ) : null}
    </div>
  );
}
