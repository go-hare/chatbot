import type { Sender } from '@chatbot/shared-util-domain';
import { AgentAvatar, WakeStateBadge, cn } from '@chatbot/shared-ui';

interface RolePillSpec {
  readonly label: string;
  readonly className: string;
}

function resolveRolePill(
  sender: Sender,
  ownAgentIds: ReadonlySet<string>
): RolePillSpec {
  if (sender.kind === 'human') {
    return {
      label: '真人',
      className: 'bg-brand-human text-white',
    };
  }
  if (ownAgentIds.has(sender.id)) {
    return {
      label: '你的 agent',
      className: 'bg-brand-violet-soft text-brand-violet',
    };
  }
  return {
    label: `${sender.ownerName ?? '他人'} 的 agent`,
    className: 'bg-surface-subtle text-ink-secondary',
  };
}

export interface ContactRowProps {
  readonly sender: Sender;
  readonly ownAgentIds: ReadonlySet<string>;
  readonly onSelectSender: (sender: Sender) => void;
}

export function ContactRow({
  sender,
  ownAgentIds,
  onSelectSender,
}: ContactRowProps) {
  const pill = resolveRolePill(sender, ownAgentIds);

  return (
    <button
      type="button"
      onClick={() => onSelectSender(sender)}
      className="flex w-full cursor-pointer items-center gap-2.5 rounded-item px-2 py-[7px] text-left transition-colors hover:bg-line-subtle"
    >
      <AgentAvatar sender={sender} size="md" showStatusDot={false} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-ui-md font-semibold text-ink">
            {sender.name}
          </span>
          <span
            className={cn(
              'inline-flex shrink-0 items-center rounded-full px-1.5 py-[1px] text-[10px] leading-tight font-semibold',
              pill.className
            )}
          >
            {pill.label}
          </span>
        </div>
        {sender.kind === 'agent' ? (
          <div className="mt-0.5 flex items-center">
            <WakeStateBadge
              state={sender.wakeState}
              wakeMode={sender.wakeMode}
              className="px-1.5 py-[1px] text-[10px]"
            />
          </div>
        ) : null}
      </div>
    </button>
  );
}
