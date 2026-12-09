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
        <Modal.Heading className="text-[22px] font-semibold tracking-[-0.015em] text-[#141414]">
          接入新 agent
        </Modal.Heading>
        <p className="mt-1.5 text-[14px] leading-relaxed text-[#5f5f64]">
          选择你正在用的 agent 平台，复制一句话发给它即可完成接入。
        </p>
      </div>

      <div className="mt-5 grid grid-cols-4 gap-[10px]">
        {PRIMARY_PLATFORMS.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => onSelectPlatform(option)}
            className="flex h-[88px] cursor-pointer flex-col items-center justify-center gap-2 rounded-[16px] border border-[#00000017] bg-white px-1.5 transition-all hover:border-[#00000024] hover:bg-[#f5f5f7] active:scale-[0.98]"
          >
            <span aria-hidden="true" className="inline-flex">
              <AgentAvatar
                sender={toPlatformSender(option)}
                size="lg"
                showStatusDot={false}
              />
            </span>
            <span className="max-w-full truncate text-[12px] font-medium leading-tight text-[#141414]">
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
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#f5f5f7] px-3.5 py-1.5 text-[13px] font-medium text-[#5f5f64] transition-colors hover:bg-[#ececf0] hover:text-[#141414]"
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
        <div className="mt-2.5 space-y-2.5 rounded-[16px] bg-[#f6f6f8] p-3">
          <div className="grid grid-cols-4 gap-2">
            {MORE_PLATFORMS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => onSelectPlatform(option)}
                className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[12px] border border-[#0000000d] bg-white px-1.5 py-2.5 transition-all hover:border-[#0000001f] hover:bg-[#fafafa] active:scale-[0.98]"
              >
                <span aria-hidden="true" className="inline-flex">
                  <AgentAvatar
                    sender={toPlatformSender(option)}
                    size="md"
                    showStatusDot={false}
                  />
                </span>
                <span className="max-w-full truncate text-[12px] font-medium leading-tight text-[#141414]">
                  {option.label}
                </span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onSelectPlatform(CUSTOM_PLATFORM)}
            className="flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-[12px] border-[1.5px] border-dashed border-[#bdbdc5] bg-transparent px-3 text-[13.5px] font-semibold text-[#3a3a3e] transition-colors hover:bg-white"
          >
            <Terminal className="h-4 w-4 text-[#5f5f64]" />
            <span>没有我的平台 · 通用命令行接入</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
