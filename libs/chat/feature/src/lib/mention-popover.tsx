import { useEffect, useMemo, useRef, useState } from 'react';
import { useAui } from '@assistant-ui/react';
import type { AgentSender, Sender } from '@chatbot/shared-util-domain';
import {
  AgentAvatar,
  CHATBOT_TOKENS,
  PlatformBadge,
  WakeStateBadge,
  cn,
} from '@chatbot/shared-ui';
import { AnimatePresence, motion } from 'framer-motion';

export function filterMentionCandidates(
  candidates: readonly Sender[],
  query: string
): readonly Sender[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return candidates;
  }
  return candidates.filter((candidate) => {
    if (candidate.name.toLowerCase().includes(normalizedQuery)) {
      return true;
    }
    if (candidate.kind === 'agent') {
      return (
        candidate.badge.toLowerCase().includes(normalizedQuery) ||
        candidate.platform.toLowerCase().includes(normalizedQuery)
      );
    }
    return Boolean(candidate.intro?.toLowerCase().includes(normalizedQuery));
  });
}

export function insertMentionText(currentText: string, name: string): string {
  const replaced = currentText.replace(/@[^\s@]*$/, `@${name} `);
  return replaced === currentText
    ? `${currentText}${currentText && !currentText.endsWith(' ') ? ' ' : ''}@${name} `
    : replaced;
}

export interface MentionPopoverProps {
  readonly open: boolean;
  readonly query: string;
  readonly candidates?: readonly Sender[];
  readonly agents?: readonly AgentSender[];
  readonly activeIndex?: number;
  readonly onActiveIndexChange?: (index: number) => void;
  readonly onSelectCandidate?: (candidate: Sender) => void;
  readonly onClose: () => void;
}

export function MentionPopover({
  open,
  query,
  candidates,
  agents,
  activeIndex,
  onActiveIndexChange,
  onSelectCandidate,
  onClose,
}: MentionPopoverProps) {
  const aui = useAui();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [internalActiveIndex, setInternalActiveIndex] = useState(0);

  const sourceCandidates = useMemo<readonly Sender[]>(
    () => candidates ?? agents ?? [],
    [candidates, agents]
  );

  const filtered = useMemo(
    () => filterMentionCandidates(sourceCandidates, query),
    [sourceCandidates, query]
  );

  const isVisible = open && filtered.length > 0;
  const rawActiveIndex = activeIndex ?? internalActiveIndex;
  const clampedActiveIndex =
    filtered.length === 0
      ? 0
      : Math.min(Math.max(rawActiveIndex, 0), filtered.length - 1);

  const updateActiveIndex = (nextIndex: number) => {
    if (onActiveIndexChange) {
      onActiveIndexChange(nextIndex);
    } else {
      setInternalActiveIndex(nextIndex);
    }
  };

  useEffect(() => {
    if (!isVisible) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) {
        return;
      }
      if (
        popoverRef.current?.contains(target) ||
        target.closest('[data-mention-trigger="true"]')
      ) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isVisible, onClose]);

  useEffect(() => {
    if (!isVisible) {
      return;
    }
    const activeOption = optionRefs.current[clampedActiveIndex];
    if (activeOption && typeof activeOption.scrollIntoView === 'function') {
      activeOption.scrollIntoView({ block: 'nearest' });
    }
  }, [isVisible, clampedActiveIndex]);

  const handleSelectCandidate = (candidate: Sender) => {
    if (onSelectCandidate) {
      onSelectCandidate(candidate);
      return;
    }
    const currentText = aui.composer().getState().text;
    aui.composer().setText(insertMentionText(currentText, candidate.name));
    onClose();
  };

  return (
    <AnimatePresence>
      {isVisible ? (
        <motion.div
          ref={popoverRef}
          role="listbox"
          data-native-overlay="true"
          aria-label="提及成员"
          initial={{ opacity: 0, y: 8, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 6, scale: 0.98 }}
          transition={{ duration: 0.18, ease: CHATBOT_TOKENS.easing }}
          className="absolute bottom-[calc(100%+8px)] left-0 z-30 w-full max-w-[340px] rounded-2xl border border-line bg-surface/95 p-1.5 shadow-popover backdrop-blur-xl"
        >
          <div className="px-2.5 py-1.5 text-2xs font-medium tracking-wide text-indigo-600/75">
            选择要 @ 提及的成员
          </div>
          <div className="max-h-56 space-y-0.5 overflow-y-auto">
            {filtered.map((candidate, index) => {
              const isSelected = index === clampedActiveIndex;
              return (
                <button
                  key={candidate.id}
                  ref={(node) => {
                    optionRefs.current[index] = node;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => updateActiveIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => handleSelectCandidate(candidate)}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors',
                    isSelected ? 'bg-indigo-50/90' : 'hover:bg-indigo-50/70'
                  )}
                >
                  <AgentAvatar
                    sender={candidate}
                    size="sm"
                    showStatusDot={candidate.kind === 'agent'}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-ui font-medium text-ink">
                        {candidate.name}
                      </span>
                      {candidate.kind === 'agent' ? (
                        <PlatformBadge label={candidate.badge} />
                      ) : (
                        <span className="inline-flex shrink-0 items-center rounded-full bg-brand-human px-1.5 py-[1px] text-2xs font-semibold text-white">
                          真人
                        </span>
                      )}
                    </div>
                    <div className="truncate text-2xs text-ink-faint">
                      {candidate.kind === 'agent'
                        ? candidate.platform
                        : candidate.intro || '群成员'}
                    </div>
                  </div>
                  {candidate.kind === 'agent' ? (
                    <WakeStateBadge state={candidate.wakeState} />
                  ) : null}
                </button>
              );
            })}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
