import { useAui } from '@assistant-ui/react';
import type { AgentSender } from '@chatbot/shared-util-domain';
import {
  AgentAvatar,
  PACHAT_TOKENS,
  PlatformBadge,
  WakeStateBadge,
} from '@chatbot/shared-ui';
import { AnimatePresence, motion } from 'framer-motion';

export interface MentionPopoverProps {
  readonly open: boolean;
  readonly query: string;
  readonly agents: readonly AgentSender[];
  readonly onClose: () => void;
}

export function MentionPopover({
  open,
  query,
  agents,
  onClose,
}: MentionPopoverProps) {
  const aui = useAui();
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = agents.filter((agent) => {
    if (!normalizedQuery) {
      return true;
    }
    return (
      agent.name.toLowerCase().includes(normalizedQuery) ||
      agent.badge.toLowerCase().includes(normalizedQuery) ||
      agent.platform.toLowerCase().includes(normalizedQuery)
    );
  });

  const handleSelectAgent = (agent: AgentSender) => {
    const currentText = aui.composer().getState().text;
    const replaced = currentText.replace(/@[^\s@]*$/, `@${agent.name} `);
    const nextText =
      replaced === currentText
        ? `${currentText}${currentText && !currentText.endsWith(' ') ? ' ' : ''}@${agent.name} `
        : replaced;
    aui.composer().setText(nextText);
    onClose();
  };

  return (
    <AnimatePresence>
      {open && filtered.length > 0 ? (
        <motion.div
          role="listbox"
          aria-label="提及 Agent"
          initial={{ opacity: 0, y: 8, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 6, scale: 0.98 }}
          transition={{ duration: 0.18, ease: PACHAT_TOKENS.easing }}
          className="absolute bottom-[calc(100%+8px)] left-0 z-30 w-full max-w-[340px] rounded-2xl border border-black/[0.08] bg-white/95 p-1.5 shadow-[0_18px_42px_-12px_rgba(0,0,0,0.16)] backdrop-blur-xl"
        >
          <div className="px-2.5 py-1.5 text-[11px] font-medium tracking-wide text-indigo-600/75">
            选择要 @ 提及的 Agent
          </div>
          <div className="space-y-0.5">
            {filtered.map((agent) => (
              <button
                key={agent.id}
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => handleSelectAgent(agent)}
                className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-indigo-50/70"
              >
                <AgentAvatar sender={agent} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium text-[#000000db]">
                      {agent.name}
                    </span>
                    <PlatformBadge label={agent.badge} />
                  </div>
                  <div className="text-[11px] text-[#00000066]">
                    {agent.platform}
                  </div>
                </div>
                <WakeStateBadge state={agent.wakeState} />
              </button>
            ))}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
