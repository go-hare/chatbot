import { useState } from 'react';
import type { ReasoningMessagePartProps } from '@assistant-ui/react';
import { PACHAT_TOKENS, cn } from '@chatbot/ui';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronRight, Sparkles } from 'lucide-react';

export function ReasoningBlock({ text, status }: ReasoningMessagePartProps) {
  const isStreaming = status.type === 'running';
  const [expanded, setExpanded] = useState(isStreaming);

  if (!text.trim() && !isStreaming) {
    return null;
  }

  return (
    <div className="mb-2.5 overflow-hidden rounded-2xl border border-indigo-200/70 bg-gradient-to-r from-indigo-50/90 via-sky-50/80 to-violet-50/80">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-indigo-700/80 transition-colors hover:bg-indigo-500/[0.05]"
      >
        <Sparkles
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-indigo-500',
            isStreaming && 'animate-pulse'
          )}
        />
        <span className="font-medium text-indigo-950/80">
          {isStreaming ? '正在思考推演…' : '思考过程'}
        </span>
        <ChevronRight
          className={cn(
            'ml-auto h-3.5 w-3.5 text-indigo-400 transition-transform duration-200',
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
            <div className="border-t border-indigo-200/50 px-3.5 py-2.5 text-[12.5px] leading-relaxed whitespace-pre-wrap text-slate-600">
              {text}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
