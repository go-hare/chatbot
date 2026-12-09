import {
  MORE_PLATFORM_OPTIONS,
  OTHER_PLATFORM_OPTION,
  PLATFORM_PICKER_OPTIONS,
  type AgentPlatformMeta,
  type AgentSender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, cn } from '@chatbot/shared-ui';
import { ChevronDown } from 'lucide-react';

function toPickerPreviewSender(option: AgentPlatformMeta): AgentSender {
  return {
    kind: 'agent',
    id: `platform-preview-${option.id}`,
    name: option.displayName,
    platform: option.platform,
    badge: option.badge,
    wakeState: 'online',
  };
}

export interface AgentPlatformPickerSectionProps {
  readonly platformMeta: AgentPlatformMeta;
  readonly isOpen: boolean;
  readonly morePlatformsOpen: boolean;
  readonly onToggleOpen: () => void;
  readonly onToggleMore: () => void;
  readonly onSelectPlatform: (option: AgentPlatformMeta) => void;
  readonly onCancel: () => void;
}

export function AgentPlatformPickerSection({
  platformMeta,
  isOpen,
  morePlatformsOpen,
  onToggleOpen,
  onToggleMore,
  onSelectPlatform,
  onCancel,
}: AgentPlatformPickerSectionProps) {
  return (
    <section
      aria-label="平台设置"
      className="mt-4 rounded-[18px] border border-[#00000012] bg-white px-4 py-3.5"
    >
      <div className="flex items-center gap-4">
        <span className="shrink-0 text-[14.5px] font-bold text-[#141414]">
          平台
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] text-[#5f5f64]">
            {platformMeta.displayName}
          </div>
          <div className="mt-0.5 truncate text-[14px] font-semibold text-[#141414]">
            {platformMeta.localizedName}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={onToggleOpen}
          className="h-[34px] shrink-0 cursor-pointer rounded-full border border-[#0000001c] bg-white px-4 text-[13.5px] font-semibold text-[#141414] transition-colors hover:bg-[#f5f5f7]"
        >
          {isOpen ? '收起' : '修改'}
        </button>
      </div>

      {isOpen ? (
        <div
          role="group"
          aria-label="选择 Agent 平台"
          className="mt-3 space-y-2.5 border-t border-[#0000000e] pt-3"
        >
          <div className="grid grid-cols-4 gap-2">
            {PLATFORM_PICKER_OPTIONS.map((option) => {
              const isActive = option.id === platformMeta.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => onSelectPlatform(option)}
                  className={cn(
                    'flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[12px] border px-1.5 py-2 transition-colors',
                    isActive
                      ? 'border-[#141414] bg-[#f5f5f7] font-semibold text-[#141414]'
                      : 'border-[#00000012] bg-white text-[#5f5f64] hover:border-[#00000024] hover:bg-[#fafafa] hover:text-[#141414]'
                  )}
                >
                  <span aria-hidden="true" className="inline-flex">
                    <AgentAvatar
                      sender={toPickerPreviewSender(option)}
                      size="sm"
                      showStatusDot={false}
                    />
                  </span>
                  <span className="max-w-full truncate text-[11.5px] leading-tight">
                    {option.displayName}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex justify-center">
            <button
              type="button"
              aria-expanded={morePlatformsOpen}
              onClick={onToggleMore}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[#f5f5f7] px-3 py-1 text-[12px] font-medium text-[#5f5f64] transition-colors hover:bg-[#ececf0] hover:text-[#141414]"
            >
              <span>更多平台</span>
              <ChevronDown
                className={cn(
                  'h-3.5 w-3.5 transition-transform duration-200',
                  morePlatformsOpen && 'rotate-180'
                )}
              />
            </button>
          </div>

          {morePlatformsOpen ? (
            <div className="space-y-2 rounded-[16px] bg-[#f6f6f8] p-2.5">
              <div className="grid grid-cols-4 gap-2">
                {MORE_PLATFORM_OPTIONS.map((option) => {
                  const isActive = option.id === platformMeta.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => onSelectPlatform(option)}
                      className={cn(
                        'flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[12px] border px-1.5 py-2 transition-colors',
                        isActive
                          ? 'border-[#141414] bg-white font-semibold text-[#141414] shadow-[0_1px_3px_rgba(0,0,0,0.06)]'
                          : 'border-[#0000000f] bg-white text-[#5f5f64] hover:border-[#00000024] hover:text-[#141414]'
                      )}
                    >
                      <span aria-hidden="true" className="inline-flex">
                        <AgentAvatar
                          sender={toPickerPreviewSender(option)}
                          size="sm"
                          showStatusDot={false}
                        />
                      </span>
                      <span className="max-w-full truncate text-[11.5px] leading-tight">
                        {option.displayName}
                      </span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                aria-pressed={OTHER_PLATFORM_OPTION.id === platformMeta.id}
                onClick={() => onSelectPlatform(OTHER_PLATFORM_OPTION)}
                className={cn(
                  'flex min-h-[38px] w-full cursor-pointer items-center justify-center rounded-[12px] border-[1.5px] border-dashed px-3 text-[12.5px] font-semibold transition-colors',
                  OTHER_PLATFORM_OPTION.id === platformMeta.id
                    ? 'border-[#141414] bg-white text-[#141414]'
                    : 'border-[#bdbdc5] bg-transparent text-[#3a3a3e] hover:bg-white'
                )}
              >
                未列出 / 其他平台
              </button>
            </div>
          ) : null}

          <div className="flex justify-end pt-0.5">
            <button
              type="button"
              onClick={onCancel}
              className="h-[30px] cursor-pointer rounded-full bg-[#0000000d] px-3.5 text-[12.5px] font-semibold text-[#141414] transition-colors hover:bg-[#00000014]"
            >
              取消
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
