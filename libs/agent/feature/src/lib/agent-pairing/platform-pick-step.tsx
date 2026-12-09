import { AgentAvatar, Modal, cn } from '@chatbot/shared-ui';
import { ChevronDown, Terminal } from 'lucide-react';
import {
  CUSTOM_PLATFORM,
  MORE_PLATFORMS,
  PRIMARY_PLATFORMS,
  toPlatformSender,
  type AgentPlatformOption,
} from './platforms';

export interface PlatformPickStepProps {
  readonly moreExpanded: boolean;
  readonly onToggleMore: () => void;
  readonly onSelectPlatform: (platform: AgentPlatformOption) => void;
}

export function PlatformPickStep({
  moreExpanded,
  onToggleMore,
  onSelectPlatform,
}: PlatformPickStepProps) {
  return (
    <div className="pt-1">
      <div className="px-9 text-center">
        <Modal.Heading className="text-[22px] font-semibold tracking-[-0.015em] text-ink">
          接入新 agent
        </Modal.Heading>
        <p className="mt-1.5 text-ui-base leading-relaxed text-ink-secondary">
          选择你正在用的 agent 平台，复制一句话发给它即可完成接入。
        </p>
      </div>

      <div className="mt-5 grid grid-cols-4 gap-[10px]">
        {PRIMARY_PLATFORMS.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => onSelectPlatform(option)}
            className="flex h-[88px] cursor-pointer flex-col items-center justify-center gap-2 rounded-card border border-line bg-surface px-1.5 transition-all hover:border-line-strong hover:bg-surface-muted active:scale-[0.98]"
          >
            <span aria-hidden="true" className="inline-flex">
              <AgentAvatar
                sender={toPlatformSender(option)}
                size="lg"
                showStatusDot={false}
              />
            </span>
            <span className="max-w-full truncate text-ui-xs font-medium leading-tight text-ink">
              {option.label}
            </span>
          </button>
        ))}
      </div>

      <div className="mt-4 flex justify-center">
        <button
          type="button"
          aria-expanded={moreExpanded}
          onClick={onToggleMore}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-surface-muted px-3.5 py-1.5 text-ui font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
        >
          <span>更多平台</span>
          <ChevronDown
            className={cn(
              'h-3.5 w-3.5 transition-transform duration-200',
              moreExpanded && 'rotate-180'
            )}
          />
        </button>
      </div>

      {moreExpanded ? (
        <div className="ui-card-muted mt-2.5 space-y-2.5 p-3">
          <div className="grid grid-cols-4 gap-2">
            {MORE_PLATFORMS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => onSelectPlatform(option)}
                className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-item border border-line bg-surface px-1.5 py-2.5 transition-all hover:border-line-strong hover:bg-surface-tint active:scale-[0.98]"
              >
                <span aria-hidden="true" className="inline-flex">
                  <AgentAvatar
                    sender={toPlatformSender(option)}
                    size="md"
                    showStatusDot={false}
                  />
                </span>
                <span className="max-w-full truncate text-ui-xs font-medium leading-tight text-ink">
                  {option.label}
                </span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onSelectPlatform(CUSTOM_PLATFORM)}
            className="flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-item border-[1.5px] border-dashed border-line-strong bg-transparent px-3 text-ui-md font-semibold text-ink-strong transition-colors hover:bg-surface"
          >
            <Terminal className="h-4 w-4 text-ink-secondary" />
            <span>没有我的平台 · 通用命令行接入</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
