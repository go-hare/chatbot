import { useEffect, useRef, useState } from 'react';
import type { ReasoningMessagePartProps } from '@assistant-ui/react';
import { CHATBOT_TOKENS, cn } from '@chatbot/shared-ui';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronRight, Sparkles } from 'lucide-react';
import { useIsInProcessTimeline } from './message/process-group';

function buildReasoningSnippet(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return '';
  }
  return collapsed.length > 48 ? `${collapsed.slice(0, 47)}…` : collapsed;
}

export function ReasoningBlock({ text, status }: ReasoningMessagePartProps) {
  const isStreaming = status.type === 'running';
  const [expanded, setExpanded] = useState(isStreaming);
  const userToggledRef = useRef(false);
  const prevStatusTypeRef = useRef(status.type);
  const inTimeline = useIsInProcessTimeline();

  useEffect(() => {
    const prevType = prevStatusTypeRef.current;
    prevStatusTypeRef.current = status.type;
    if (
      prevType === 'running' &&
      status.type === 'complete' &&
      !userToggledRef.current
    ) {
      setExpanded(false);
    }
  }, [status.type]);

  const handleToggle = () => {
    userToggledRef.current = true;
    setExpanded((prev) => !prev);
  };

  if (!text.trim() && !isStreaming) {
    return null;
  }

  if (inTimeline) {
    const snippet = !expanded ? buildReasoningSnippet(text) : '';
    return (
      <div
        data-slot="reasoning-block"
        data-timeline-step="reasoning"
        className="relative pb-2.5 pl-5 last:pb-0 before:absolute before:top-[19px] before:-bottom-[4px] before:left-[7px] before:w-px before:bg-line last:before:hidden"
      >
        <span
          aria-hidden="true"
          className="absolute top-[5px] left-0 flex h-[15px] w-[15px] items-center justify-center rounded-full bg-surface/70"
        >
          <Sparkles
            className={cn(
              'h-3.5 w-3.5 text-brand-violet',
              isStreaming && 'animate-pulse'
            )}
          />
        </span>

        <button
          type="button"
          aria-expanded={expanded}
          onClick={handleToggle}
          className="flex w-full cursor-pointer items-center gap-1.5 rounded-chip px-1.5 py-0.5 text-left text-ui-xs text-ink-muted transition-colors hover:bg-ink/[0.04]"
        >
          <span className="shrink-0 font-medium text-ink/85">
            {isStreaming ? '正在思考推演…' : '思考过程'}
          </span>
          {snippet ? (
            <span className="min-w-0 flex-1 truncate text-2xs text-ink-subtle">
              {snippet}
            </span>
          ) : null}
          <ChevronRight
            className={cn(
              'h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-200',
              !snippet && 'ml-auto',
              expanded && 'rotate-90'
            )}
          />
        </button>

        <AnimatePresence initial={false}>
          {expanded ? (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2, ease: CHATBOT_TOKENS.easing }}
              className="overflow-hidden"
            >
              <div className="mt-1.5 rounded-chip border border-line-subtle bg-surface/55 px-2.5 py-2 text-ui-sm leading-relaxed whitespace-pre-wrap text-ink-muted">
                {text}
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    );
  }

  return (
    <div
      data-slot="reasoning-block"
      className="mb-2.5 overflow-hidden rounded-xl border border-line bg-surface/50"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={handleToggle}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-ui-xs text-ink-muted transition-colors hover:bg-ink/[0.04]"
      >
        <Sparkles
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-brand-violet',
            isStreaming && 'animate-pulse'
          )}
        />
        <span className="font-medium text-ink/85">
          {isStreaming ? '正在思考推演…' : '思考过程'}
        </span>
        <ChevronRight
          className={cn(
            'ml-auto h-3.5 w-3.5 text-ink-faint transition-transform duration-200',
            expanded && 'rotate-90'
          )}
        />
      </button>

      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: CHATBOT_TOKENS.easing }}
            className="overflow-hidden"
          >
            <div className="border-t border-line-subtle px-3 py-2 text-ui-sm leading-relaxed whitespace-pre-wrap text-ink-muted">
              {text}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
