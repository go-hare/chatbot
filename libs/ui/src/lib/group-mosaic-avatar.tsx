import { useState } from 'react';
import type { Sender } from '@chatbot/shared-domain';
import { cn } from '@heroui/react';
import { AgentAvatar } from './agent-avatar';
import { resolveCrossPetArt } from './agent-character-art';
import {
  AgentPlatformIcon,
  pickAgentAvatarSurface,
  resolveAgentPlatformKey,
} from './agent-platform-icon';
import { useAvatarTheme } from './avatar-theme-context';
import { pickSenderAvatarTone } from './tokens';

export interface GroupMosaicAvatarProps {
  readonly members: readonly Sender[];
  readonly isDirectAgentChat?: boolean;
  readonly className?: string;
}

function shortGlyph(sender: Sender): string {
  const trimmed = sender.name.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : '?';
}

function MosaicMemberTile({
  member,
  isTopCenteredOfThree,
}: {
  readonly member: Sender;
  readonly isTopCenteredOfThree: boolean;
}) {
  const avatarTheme = useAvatarTheme();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const isAgent = member.kind === 'agent';
  const resolvedPlatform = isAgent
    ? resolveAgentPlatformKey(member.platform, member.badge, member.id)
    : null;
  const crossPetArt =
    isAgent && avatarTheme === 'crosspet'
      ? resolveCrossPetArt(member.platform, member.badge, member.id)
      : null;
  const showCrossPet = Boolean(
    crossPetArt && failedSrc !== crossPetArt.avatarUrl
  );
  const surface =
    showCrossPet && crossPetArt
      ? crossPetArt.surfaceClass
      : resolvedPlatform
        ? pickAgentAvatarSurface(resolvedPlatform)
        : pickSenderAvatarTone(member);

  return (
    <span
      className={cn(
        'flex aspect-square items-center justify-center overflow-hidden rounded-full font-semibold',
        isTopCenteredOfThree
          ? 'col-span-2 w-[calc(50%-1px)] justify-self-center text-[8px]'
          : 'h-full w-full text-[8px]',
        surface,
        'ring-1 ring-white/80'
      )}
    >
      {showCrossPet && crossPetArt ? (
        <img
          src={crossPetArt.avatarUrl}
          alt={member.name}
          data-crosspet-character={crossPetArt.characterId}
          onError={() => setFailedSrc(crossPetArt.avatarUrl)}
          className="h-full w-full scale-[1.08] object-cover object-bottom select-none"
        />
      ) : isAgent && resolvedPlatform ? (
        <AgentPlatformIcon
          platform={resolvedPlatform}
          className="h-[13px] w-[13px]"
        />
      ) : (
        shortGlyph(member)
      )}
    </span>
  );
}

export function GroupMosaicAvatar({
  members,
  isDirectAgentChat = false,
  className,
}: GroupMosaicAvatarProps) {
  const agents = members.filter((member) => member.kind === 'agent');
  if (isDirectAgentChat && agents.length === 1) {
    return (
      <AgentAvatar
        sender={agents[0]}
        size="md"
        showStatusDot={false}
        className={className}
      />
    );
  }

  if (members.length === 1) {
    return (
      <AgentAvatar
        sender={members[0]}
        size="md"
        showStatusDot={false}
        className={className}
      />
    );
  }

  const ordered = [
    ...agents,
    ...members.filter((member) => member.kind === 'human'),
  ].slice(0, 4);

  const count = ordered.length;

  return (
    <div
      aria-hidden="true"
      className={cn(
        'grid h-10 w-10 shrink-0 grid-cols-2 place-items-center gap-[2px] overflow-hidden rounded-full bg-[#efeff2] p-[2px] shadow-[0_0_0_1px_#0000000f,0_1px_2px_#0000000a]',
        count === 2 && 'content-center',
        className
      )}
    >
      {ordered.map((member, index) => (
        <MosaicMemberTile
          key={member.id}
          member={member}
          isTopCenteredOfThree={count === 3 && index === 0}
        />
      ))}
    </div>
  );
}
