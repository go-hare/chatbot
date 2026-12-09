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
      className="mt-4 rounded-bubble border border-line bg-surface px-4 py-3.5"
    >
      <div className="flex items-center gap-4">
        <span className="shrink-0 text-[14.5px] font-bold text-ink">
          平台
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui-md text-ink-secondary">
            {platformMeta.displayName}
          </div>
          <div className="mt-0.5 truncate text-ui-base font-semibold text-ink">
            {platformMeta.localizedName}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={onToggleOpen}
          className="h-[34px] shrink-0 cursor-pointer rounded-full border border-line-strong bg-surface px-4 text-ui-md font-semibold text-ink transition-colors hover:bg-surface-muted"
        >
          {isOpen ? '收起' : '修改'}
        </button>
      </div>

      {isOpen ? (
        <div
          role="group"
          aria-label="选择 Agent 平台"
          className="mt-3 space-y-2.5 border-t border-line pt-3"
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
                    'flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-item border px-1.5 py-2 transition-colors',
                    isActive
                      ? 'border-line-ink bg-surface-muted font-semibold text-ink'
                      : 'border-line bg-surface text-ink-secondary hover:border-line-strong hover:bg-surface-tint hover:text-ink'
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
              className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-surface-muted px-3 py-1 text-ui-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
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
            <div className="ui-card-muted space-y-2 p-2.5">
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
                        'flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-item border px-1.5 py-2 transition-colors',
                        isActive
                          ? 'border-line-ink bg-surface font-semibold text-ink shadow-card'
                          : 'border-line bg-surface text-ink-secondary hover:border-line-strong hover:text-ink'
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
                  'flex min-h-[38px] w-full cursor-pointer items-center justify-center rounded-item border-[1.5px] border-dashed px-3 text-ui-sm font-semibold transition-colors',
                  OTHER_PLATFORM_OPTION.id === platformMeta.id
                    ? 'border-line-ink bg-surface text-ink'
                    : 'border-line-strong bg-transparent text-ink-strong hover:bg-surface'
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
              className="ui-btn-secondary h-[30px] cursor-pointer rounded-full px-3.5 text-ui-sm font-semibold"
            >
              取消
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
