import { useState } from 'react';
import type { ReasoningMessagePartProps } from '@assistant-ui/react';
import { PACHAT_TOKENS, cn } from '@chatbot/shared-ui';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronRight, Sparkles } from 'lucide-react';

export function ReasoningBlock({ text, status }: ReasoningMessagePartProps) {
  const isStreaming = status.type === 'running';
  const [expanded, setExpanded] = useState(isStreaming);

  if (!text.trim() && !isStreaming) {
    return null;
  }

  return (
    <div className="mb-2.5 overflow-hidden rounded-xl border border-line bg-surface/75">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-ui-xs text-ink-muted transition-colors hover:bg-line-subtle"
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
            transition={{ duration: 0.2, ease: PACHAT_TOKENS.easing }}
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
