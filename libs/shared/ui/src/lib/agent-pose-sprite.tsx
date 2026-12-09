import { useState } from 'react';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { cn } from '@heroui/react';
import { getCrossPetPoseUrl, resolveCrossPetArt } from './agent-character-art';
import {
  AgentPlatformIcon,
  pickAgentAvatarSurface,
  resolveAgentPlatformKey,
} from './agent-platform-icon';
import { useAvatarTheme } from './avatar-theme-context';

export interface AgentPoseSpriteProps {
  readonly agent: Pick<
    AgentSender,
    'id' | 'name' | 'platform' | 'badge' | 'wakeState'
  >;
  readonly forcePose?: 'idle' | 'thinking';
  readonly className?: string;
}

export function AgentPoseSprite({
  agent,
  forcePose,
  className,
}: AgentPoseSpriteProps) {
  const avatarTheme = useAvatarTheme();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const effectiveWakeState =
    forcePose === 'thinking'
      ? 'thinking'
      : forcePose === 'idle'
        ? 'online'
        : agent.wakeState;
  const isThinking = effectiveWakeState === 'thinking';

  const art =
    avatarTheme === 'crosspet'
      ? resolveCrossPetArt(agent.platform, agent.badge, agent.id)
      : null;
  const poseUrl = art
    ? getCrossPetPoseUrl(
        agent.platform,
        effectiveWakeState,
        agent.badge,
        agent.id
      )
    : null;

  if (avatarTheme === 'crosspet' && art && poseUrl && failedSrc !== poseUrl) {
    return (
      <span
        className={cn(
          'relative inline-flex shrink-0 items-end justify-center select-none',
          className ?? 'h-11 w-11'
        )}
      >
        <img
          src={poseUrl}
          alt={agent.name}
          data-crosspet-character={art.characterId}
          data-crosspet-pose={isThinking ? 'thinking' : 'idle'}
          onError={() => setFailedSrc(poseUrl)}
          className={cn(
            'h-full w-full object-contain object-bottom drop-shadow-[0_2px_4px_rgba(0,0,0,0.08)]',
            isThinking && 'animate-crosspet-float'
          )}
        />
      </span>
    );
  }

  const resolvedPlatform = resolveAgentPlatformKey(
    agent.platform,
    agent.badge,
    agent.id
  );

  return (
    <span
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center rounded-full shadow-[0_1px_4px_rgba(0,0,0,0.06)]',
        pickAgentAvatarSurface(resolvedPlatform),
        isThinking && 'animate-crosspet-float',
        className ?? 'h-11 w-11'
      )}
    >
      <AgentPlatformIcon
        platform={resolvedPlatform}
        className="h-[64%] w-[64%]"
      />
    </span>
  );
}
