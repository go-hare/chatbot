import type { MessageReaction } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';

export interface ReactionEntry {
  readonly emoji: string;
  readonly count: number;
  readonly mine: boolean;
}

export function toReactionEntries(
  reactions: readonly MessageReaction[] | undefined,
  selfId: string
): readonly ReactionEntry[] {
  if (!reactions || reactions.length === 0) {
    return [];
  }
  return reactions
    .filter((item) => item.memberIds.length > 0)
    .map((item) => ({
      emoji: item.emoji,
      count: item.memberIds.length,
      mine: selfId.length > 0 && item.memberIds.includes(selfId),
    }));
}

export function toggleReactionEntry(
  prev: readonly ReactionEntry[],
  emoji: string
): readonly ReactionEntry[] {
  const existing = prev.find((item) => item.emoji === emoji);
  if (!existing) {
    return [...prev, { emoji, count: 1, mine: true }];
  }
  if (existing.mine) {
    return existing.count <= 1
      ? prev.filter((item) => item.emoji !== emoji)
      : prev.map((item) =>
          item.emoji === emoji
            ? { ...item, count: item.count - 1, mine: false }
            : item
        );
  }
  return prev.map((item) =>
    item.emoji === emoji
      ? { ...item, count: item.count + 1, mine: true }
      : item
  );
}

export interface MessageReactionsProps {
  readonly reactions: readonly ReactionEntry[];
  readonly isRightAligned: boolean;
  readonly disabled?: boolean;
  readonly onToggle: (emoji: string) => void;
  readonly className?: string;
}

export function MessageReactions({
  reactions,
  isRightAligned,
  disabled = false,
  onToggle,
  className,
}: MessageReactionsProps) {
  if (reactions.length === 0) {
    return null;
  }

  return (
    <div
      className={cn(
        'mt-2 flex flex-wrap gap-1.5',
        isRightAligned && 'justify-end',
        className
      )}
    >
      {reactions.map((item) => (
        <button
          key={item.emoji}
          type="button"
          disabled={disabled}
          onClick={() => onToggle(item.emoji)}
          className={cn(
            'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-ui font-medium transition-colors disabled:cursor-default',
            item.mine
              ? 'bg-brand-violet-soft text-brand-violet hover:bg-brand-violet-soft/80 disabled:hover:bg-brand-violet-soft'
              : 'bg-line text-ink-strong hover:bg-line-strong disabled:hover:bg-line'
          )}
        >
          <span>{item.emoji}</span>
          <span>{item.count}</span>
        </button>
      ))}
    </div>
  );
}
