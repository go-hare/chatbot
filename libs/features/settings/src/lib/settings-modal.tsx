import { useState } from 'react';
import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import type {
  AvatarTheme,
  DensityPreference,
  ThemePreference,
  UserSettings,
} from '@chatbot/shared-domain';
import {
  AppModal,
  AppSwitch,
  Button,
  PRIMARY_ACTION_BUTTON_CLASS,
  Tabs,
  cn,
} from '@chatbot/ui';
import { Laptop, ShieldCheck } from 'lucide-react';

export interface SettingsModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly settings: UserSettings;
  readonly onUpdateSettings: (partial: Partial<UserSettings>) => void;
}

const DENSITY_OPTIONS: ReadonlyArray<{
  readonly value: DensityPreference;
  readonly label: string;
  readonly detail: string;
}> = [
  { value: 'comfortable', label: '舒适留白', detail: '更宽松的气泡间距，适合深度长文阅读' },
  { value: 'compact', label: '紧凑信息流', detail: '单屏显示更多多 Agent 协作对话' },
];

const THEME_OPTIONS: ReadonlyArray<{
  readonly value: ThemePreference;
  readonly label: string;
}> = [
  { value: 'light', label: '极简浅色' },
  { value: 'system', label: '跟随系统' },
];

const AVATAR_THEME_OPTIONS: ReadonlyArray<{
  readonly value: AvatarTheme;
  readonly label: string;
  readonly detail: string;
}> = [
  {
    value: 'crosspet',
    label: 'CrossPet 立绘',
    detail: 'Q 版二次元角色头像与思考动态立绘',
  },
  {
    value: 'minimal',
    label: '极简图标',
    detail: '克制扁平的平台矢量图标风格',
  },
];

export function SettingsModal({
  isOpen,
  onOpenChange,
  settings,
  onUpdateSettings,
}: SettingsModalProps) {
  const bridge = getDesktopBridge();
  const capabilities = bridge.getCapabilities();
  const [consentPreview, setConsentPreview] = useState<string | null>(null);

  const handleTestConsent = async () => {
    const result = await bridge.requestLocalAgentConsent('agent-deepseek');
    setConsentPreview(
      result.granted
        ? '已获得本地桌面 Agent 唤起授权。'
        : (result.reason ?? '当前环境未授权。')
    );
  };

  return (
    <AppModal
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title="偏好设置"
      description="配置通知、语音听写、排版密度与桌面端本地 Agent 授权策略。"
      size="lg"
      footer={
        <Button
          variant="primary"
          onPress={() => onOpenChange(false)}
          className={cn(
            'rounded-full px-5 text-[13px]',
            PRIMARY_ACTION_BUTTON_CLASS
          )}
        >
          完成
        </Button>
      }
    >
      <Tabs defaultSelectedKey="general" className="w-full">
        <Tabs.ListContainer>
          <Tabs.List
            aria-label="设置分类"
            className="mb-4 inline-flex rounded-2xl bg-indigo-50/70 p-1"
          >
            <Tabs.Tab
              id="general"
              className="rounded-xl px-3.5 py-1.5 text-[13px] font-medium text-[#00000080] data-[selected=true]:text-[#000000db]"
            >
              通知与语音
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab
              id="appearance"
              className="rounded-xl px-3.5 py-1.5 text-[13px] font-medium text-[#00000080] data-[selected=true]:text-[#000000db]"
            >
              外观与密度
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab
              id="desktop"
              className="rounded-xl px-3.5 py-1.5 text-[13px] font-medium text-[#00000080] data-[selected=true]:text-[#000000db]"
            >
              桌面端与本地 Agent
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>

        <Tabs.Panel id="general" className="space-y-3 outline-none">
          <AppSwitch
            label="后台群聊消息通知"
            description="当非当前会话收到其他成员或 Agent 回复时触发系统通知。"
            isSelected={settings.notificationsEnabled}
            onChange={(value) =>
              onUpdateSettings({ notificationsEnabled: value })
            }
          />
          <AppSwitch
            label="轻提示音"
            description="在收到新的 @ 提及或流式完成时播放低音量提示。"
            isSelected={settings.soundEnabled}
            onChange={(value) => onUpdateSettings({ soundEnabled: value })}
          />
          <AppSwitch
            label="语音听写入口"
            description="在输入框工具栏保留语音听写按钮，支持口述快速转文字。"
            isSelected={settings.voiceDictationEnabled}
            onChange={(value) =>
              onUpdateSettings({ voiceDictationEnabled: value })
            }
          />
        </Tabs.Panel>

        <Tabs.Panel id="appearance" className="space-y-4 outline-none">
          <div className="space-y-2">
            <div className="text-[13px] font-medium text-[#000000c2]">
              对话密度
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {DENSITY_OPTIONS.map((option) => {
                const active = settings.density === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => onUpdateSettings({ density: option.value })}
                    className={cn(
                      'rounded-2xl border p-3.5 text-left transition-all',
                      active
                        ? 'border-blue-400/60 bg-blue-50/60 shadow-2xs'
                        : 'border-indigo-950/[0.08] bg-white hover:bg-[#f6f8ff]/70'
                    )}
                  >
                    <div className="text-[13.5px] font-medium text-[#000000db]">
                      {option.label}
                    </div>
                    <div className="mt-1 text-[12px] text-[#0000006e]">
                      {option.detail}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[13px] font-medium text-[#000000c2]">
              形象风格（Avatar Theme）
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {AVATAR_THEME_OPTIONS.map((option) => {
                const active = settings.avatarTheme === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() =>
                      onUpdateSettings({ avatarTheme: option.value })
                    }
                    className={cn(
                      'rounded-2xl border p-3.5 text-left transition-all',
                      active
                        ? 'border-blue-400/60 bg-blue-50/60 shadow-2xs'
                        : 'border-indigo-950/[0.08] bg-white hover:bg-[#f6f8ff]/70'
                    )}
                  >
                    <div className="text-[13.5px] font-medium text-[#000000db]">
                      {option.label}
                    </div>
                    <div className="mt-1 text-[12px] text-[#0000006e]">
                      {option.detail}
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="px-0.5 text-[11.5px] leading-relaxed text-[#00000066]">
              CrossPet 立绘素材遵循 CC BY-NC-SA 4.0（仅限非商业使用，来源
              lokicorvus/crosspet）
            </p>
          </div>

          <div className="space-y-2">
            <div className="text-[13px] font-medium text-[#000000c2]">
              主题外观
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {THEME_OPTIONS.map((option) => {
                const active = settings.theme === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => onUpdateSettings({ theme: option.value })}
                    className={cn(
                      'rounded-2xl border px-4 py-3 text-left text-[13.5px] font-medium transition-all',
                      active
                        ? 'border-blue-400/60 bg-blue-50/60 text-blue-700'
                        : 'border-indigo-950/[0.08] bg-white text-slate-600 hover:bg-[#f6f8ff]/70'
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
        </Tabs.Panel>

        <Tabs.Panel id="desktop" className="space-y-3.5 outline-none">
          <div className="rounded-2xl border border-[#00000010] bg-[#f5f5f7]/80 p-4">
            <div className="flex items-center gap-2 text-[13.5px] font-medium text-[#000000db]">
              <Laptop className="h-4 w-4 text-[#00000080]" />
              <span>运行宿主能力探测（window.chatbotDesktop）</span>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
              <div className="rounded-xl bg-white px-3 py-2">
                <dt className="text-[#00000060]">当前平台</dt>
                <dd className="mt-0.5 font-mono font-medium text-[#000000db]">
                  {capabilities.platform}
                </dd>
              </div>
              <div className="rounded-xl bg-white px-3 py-2">
                <dt className="text-[#00000060]">桌面端原生桥接</dt>
                <dd className="mt-0.5 font-medium text-[#000000db]">
                  {capabilities.isDesktop ? '已连接 Electron' : 'Web 安全降级'}
                </dd>
              </div>
            </dl>
          </div>

          <AppSwitch
            label="允许本地桌面 Agent 降级唤起"
            description="当云端 Agent 离线或让权时，经桌面端显式授权后可回落至本机 Agent 节点。"
            isSelected={settings.localAgentFallbackConsent}
            onChange={(value) =>
              onUpdateSettings({ localAgentFallbackConsent: value })
            }
          />

          <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#00000010] bg-white px-4 py-3">
            <div className="flex items-center gap-2 text-[12.5px] text-[#00000080]">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#00000070]" />
              <span>
                {consentPreview ??
                  '可点击右侧按钮预览桌面端授权契约在当前环境的返回结果。'}
              </span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                void handleTestConsent();
              }}
              className="shrink-0 rounded-full px-3.5 text-[12px]"
            >
              测试授权预览
            </Button>
          </div>
        </Tabs.Panel>
      </Tabs>
    </AppModal>
  );
}
