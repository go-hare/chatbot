import type { Sender } from '@chatbot/shared-domain';
import { cn } from '@heroui/react';
import { Bot } from 'lucide-react';
import { AgentAvatar } from './agent-avatar';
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
      {ordered.map((member, index) => {
        const tone = pickSenderAvatarTone(member);
        const isTopCenteredOfThree = count === 3 && index === 0;
        return (
          <span
            key={member.id}
            className={cn(
              'flex aspect-square items-center justify-center rounded-full font-semibold ring-1 ring-white/80',
              isTopCenteredOfThree
                ? 'col-span-2 w-[calc(50%-1px)] justify-self-center text-[8px]'
                : 'h-full w-full text-[8px]',
              tone
            )}
          >
            {member.kind === 'agent' ? (
              <Bot className="h-2.5 w-2.5" />
            ) : (
              shortGlyph(member)
            )}
          </span>
        );
      })}
    </div>
  );
}
