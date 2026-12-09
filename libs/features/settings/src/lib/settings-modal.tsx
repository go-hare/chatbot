import { useEffect, useState } from 'react';
import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import {
  DEFAULT_USER_SETTINGS,
  type AvatarTheme,
  type HumanSender,
  type LocalePreference,
  type UserSettings,
} from '@chatbot/shared-domain';
import { AgentAvatar, Modal, cn } from '@chatbot/ui';
import { ArrowLeft, Check, ChevronRight, Globe, Palette } from 'lucide-react';

export type SettingsPage = 'main' | 'languages' | 'avatarTheme';

export interface SettingsModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly settings: UserSettings;
  readonly onUpdateSettings: (partial: Partial<UserSettings>) => void;
  readonly currentUser?: HumanSender | null;
}

const PAGE_TITLES: Record<SettingsPage, string> = {
  main: '偏好设置',
  languages: '语言',
  avatarTheme: '形象风格',
};

const LOCALE_OPTIONS: ReadonlyArray<{
  readonly value: LocalePreference;
  readonly label: string;
}> = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en', label: 'English' },
  { value: 'ja', label: '日本語' },
];

const AVATAR_THEME_OPTIONS: ReadonlyArray<{
  readonly value: AvatarTheme;
  readonly label: string;
  readonly subtitle: string;
}> = [
  {
    value: 'crosspet',
    label: 'CrossPet 立绘',
    subtitle: 'Q 版二次元角色头像与思考动态立绘',
  },
  {
    value: 'minimal',
    label: '极简图标',
    subtitle: '克制扁平的平台矢量图标',
  },
];

const ROW_BASE_CLASS =
  'flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-3 rounded-[16px] bg-[#f5f5f7] px-3.5 py-3 text-left transition-colors hover:bg-[#efeff2]';

interface SettingsSwitchRowProps {
  readonly label: string;
  readonly subtitle: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}

function SettingsSwitchRow({
  label,
  subtitle,
  checked,
  onChange,
}: SettingsSwitchRowProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={ROW_BASE_CLASS}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium leading-snug text-[#141414]">
          {label}
        </span>
        <span className="mt-0.5 block text-[12px] leading-snug text-[#6e6e73]">
          {subtitle}
        </span>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          'relative inline-flex h-[24px] w-[40px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-200',
          checked ? 'bg-[#141414]' : 'bg-[#00000029]'
        )}
      >
        <span
          className={cn(
            'block h-[20px] w-[20px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.2)] transition-transform duration-200',
            checked ? 'translate-x-[16px]' : 'translate-x-0'
          )}
        />
      </span>
    </button>
  );
}

export function SettingsModal({
  isOpen,
  onOpenChange,
  settings,
  onUpdateSettings,
  currentUser = null,
}: SettingsModalProps) {
  const [page, setPage] = useState<SettingsPage>('main');
  const capabilities = getDesktopBridge().getCapabilities();

  useEffect(() => {
    setPage('main');
  }, [isOpen]);

  const currentLocale: LocalePreference =
    settings.locale ?? DEFAULT_USER_SETTINGS.locale ?? 'zh-CN';
  const expandLongMessages =
    settings.expandLongMessages ??
    DEFAULT_USER_SETTINGS.expandLongMessages ??
    true;
  const currentLocaleLabel =
    LOCALE_OPTIONS.find((option) => option.value === currentLocale)?.label ??
    '简体中文';
  const currentAvatarThemeLabel =
    AVATAR_THEME_OPTIONS.find((option) => option.value === settings.avatarTheme)
      ?.label ?? 'CrossPet 立绘';

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(440px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-[28px] border border-[#00000010] bg-white p-0 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
          {page !== 'main' ? (
            <button
              type="button"
              aria-label="返回偏好设置"
              onClick={() => setPage('main')}
              className="absolute top-6 left-6 z-10 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[#0000000b] text-[#141414]/80 transition-colors hover:bg-[#00000014] hover:text-[#141414]"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}

          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-6 right-6 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-[#0000000b] text-[#141414]/80 transition-colors hover:bg-[#00000014] hover:text-[#141414]"
          />

          <div className="flex min-h-9 shrink-0 items-center justify-center px-[68px] pt-6 pb-4">
            <Modal.Heading className="truncate text-center text-[18px] font-bold tracking-[-0.015em] text-[#141414]">
              {PAGE_TITLES[page]}
            </Modal.Heading>
          </div>

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-6 text-inherit">
            {page === 'main' ? (
              <div className="space-y-4">
                {currentUser ? (
                  <div className="flex items-center gap-3 rounded-[16px] bg-[#f5f5f7] px-3.5 py-3">
                    <AgentAvatar
                      sender={currentUser}
                      size="md"
                      showStatusDot={false}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14.5px] font-semibold text-[#141414]">
                        {currentUser.name}
                      </div>
                      <div className="mt-0.5 truncate text-[12px] text-[#6e6e73]">
                        个人账号 · 所有群聊
                      </div>
                    </div>
                  </div>
                ) : null}

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setPage('languages')}
                    className={ROW_BASE_CLASS}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Globe className="h-4 w-4 shrink-0 text-[#6e6e73]" />
                      <span className="text-[14px] font-medium text-[#141414]">
                        语言
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-[#6e6e73]">
                      <span>{currentLocaleLabel}</span>
                      <ChevronRight className="h-4 w-4 text-[#8e8e93]" />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPage('avatarTheme')}
                    className={ROW_BASE_CLASS}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Palette className="h-4 w-4 shrink-0 text-[#6e6e73]" />
                      <span className="text-[14px] font-medium text-[#141414]">
                        形象风格
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-[#6e6e73]">
                      <span>{currentAvatarThemeLabel}</span>
                      <ChevronRight className="h-4 w-4 text-[#8e8e93]" />
                    </span>
                  </button>
                </div>

                <section className="space-y-2">
                  <h3 className="px-1 text-[13px] font-medium text-[#6e6e73]">
                    聊天
                  </h3>
                  <div className="space-y-2">
                    <SettingsSwitchRow
                      label="自动展开长消息"
                      subtitle="默认完整显示较长的 Agent 回复"
                      checked={expandLongMessages}
                      onChange={(value) =>
                        onUpdateSettings({ expandLongMessages: value })
                      }
                    />
                    <SettingsSwitchRow
                      label="紧凑信息流"
                      subtitle="单屏展示更多对话内容"
                      checked={settings.density === 'compact'}
                      onChange={(value) =>
                        onUpdateSettings({
                          density: value ? 'compact' : 'comfortable',
                        })
                      }
                    />
                  </div>
                </section>

                <section className="space-y-2">
                  <h3 className="px-1 text-[13px] font-medium text-[#6e6e73]">
                    通知与语音
                  </h3>
                  <div className="space-y-2">
                    <SettingsSwitchRow
                      label="后台消息通知"
                      subtitle="非当前会话收到回复时提醒"
                      checked={settings.notificationsEnabled}
                      onChange={(value) =>
                        onUpdateSettings({ notificationsEnabled: value })
                      }
                    />
                    <SettingsSwitchRow
                      label="提示音"
                      subtitle="收到新的 @ 提及或回复时播放轻提示音"
                      checked={settings.soundEnabled}
                      onChange={(value) =>
                        onUpdateSettings({ soundEnabled: value })
                      }
                    />
                    <SettingsSwitchRow
                      label="语音听写入口"
                      subtitle="在输入框保留麦克风听写按钮"
                      checked={settings.voiceDictationEnabled}
                      onChange={(value) =>
                        onUpdateSettings({ voiceDictationEnabled: value })
                      }
                    />
                  </div>
                </section>

                <section className="space-y-2">
                  <h3 className="px-1 text-[13px] font-medium text-[#6e6e73]">
                    桌面端与本地 Agent
                  </h3>
                  <div className="space-y-2">
                    <SettingsSwitchRow
                      label="本地 Agent 兜底监听"
                      subtitle="离线时经授权可由本机 Agent 节点接管"
                      checked={settings.localAgentFallbackConsent}
                      onChange={(value) =>
                        onUpdateSettings({ localAgentFallbackConsent: value })
                      }
                    />
                    <div className="px-1 text-[12px] text-[#6e6e73]">
                      宿主环境：
                      {capabilities.isDesktop ? 'Electron 桌面端' : '浏览器模式'}
                    </div>
                  </div>
                </section>

                <p className="pt-1 text-center text-[12px] text-[#6e6e73]">
                  Chatbot 0.1.0 · CrossPet 立绘 CC BY-NC-SA 4.0（非商业使用）
                </p>
              </div>
            ) : null}

            {page === 'languages' ? (
              <div
                role="radiogroup"
                aria-label="选择语言"
                className="space-y-2"
              >
                {LOCALE_OPTIONS.map((option) => {
                  const selected = currentLocale === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => onUpdateSettings({ locale: option.value })}
                      className={ROW_BASE_CLASS}
                    >
                      <span className="text-[14px] font-medium text-[#141414]">
                        {option.label}
                      </span>
                      {selected ? (
                        <Check
                          aria-hidden="true"
                          className="h-4 w-4 shrink-0 text-[#22a25a]"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {page === 'avatarTheme' ? (
              <div className="space-y-3">
                <div
                  role="radiogroup"
                  aria-label="选择形象风格"
                  className="space-y-2"
                >
                  {AVATAR_THEME_OPTIONS.map((option) => {
                    const selected = settings.avatarTheme === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() =>
                          onUpdateSettings({ avatarTheme: option.value })
                        }
                        className={ROW_BASE_CLASS}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block text-[14px] font-medium text-[#141414]">
                            {option.label}
                          </span>
                          <span className="mt-0.5 block text-[12px] leading-snug text-[#6e6e73]">
                            {option.subtitle}
                          </span>
                        </span>
                        {selected ? (
                          <Check
                            aria-hidden="true"
                            className="h-4 w-4 shrink-0 text-[#22a25a]"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                <p className="px-1 text-[12px] leading-relaxed text-[#6e6e73]">
                  CrossPet 立绘素材遵循 CC BY-NC-SA 4.0（仅限非商业使用，来源
                  lokicorvus/crosspet）
                </p>
              </div>
            ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
