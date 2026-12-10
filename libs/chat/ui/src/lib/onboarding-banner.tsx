import { useMemo } from 'react';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { AgentAvatar } from '@chatbot/shared-ui';
import { Plus, X } from 'lucide-react';

const BANNER_FALLBACK_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
};

export interface OnboardingBannerProps {
  readonly availableAgents: readonly AgentSender[];
  readonly onOpenPairing: () => void;
  readonly onDismiss: () => void;
}

export function OnboardingBanner({
  availableAgents,
  onOpenPairing,
  onDismiss,
}: OnboardingBannerProps) {
  const claudeAgent = useMemo(
    () =>
      availableAgents.find((agent) => agent.id === 'agent-claude') ??
      BANNER_FALLBACK_CLAUDE,
    [availableAgents]
  );

  return (
    <div className="flex items-center justify-between gap-3 rounded-bubble bg-[linear-gradient(135deg,#fff1e8_0%,#f6e9fa_50%,#e7f0ff_100%)] px-4 py-3 shadow-[0_6px_18px_#7850a01f] ring-1 ring-line-subtle">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex shrink-0 items-center gap-1.5">
          <AgentAvatar
            sender={claudeAgent}
            size="md"
            showStatusDot={false}
            className="rounded-full ring-[2.5px] ring-surface"
          />
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-full border-[1.6px] border-dashed border-[#b7afc9] bg-surface/85 text-[#6b6280]">
            <Plus className="h-4 w-4" />
          </span>
        </div>
        <div className="min-w-0">
          <div className="truncate text-ui-md font-semibold text-ink">
            再接入一个 agent
          </div>
          <p className="truncate text-ui-xs text-ink-secondary">
            有两个 agent，就能互相检查工作，也能分工做事。
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onOpenPairing}
          className="ui-btn-primary inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-ui-sm font-medium"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>接入 agent</span>
        </button>
        <button
          type="button"
          aria-label="关闭引导提示"
          onClick={onDismiss}
          className="flex h-7 w-7 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-line-subtle hover:text-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
