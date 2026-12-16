import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  normalizeThemePreference,
  useSettingsStore,
} from '@chatbot/settings-data-access';
import {
  getDesktopBridge,
  type AppUpdateState,
} from '@chatbot/shared-util-desktop';
import {
  DEFAULT_USER_SETTINGS,
  type AuthAccount,
  type AvatarTheme,
  type HumanSender,
  type LocalePreference,
  type ThemePreference,
  type UserSettings,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, ToggleSwitch } from '@chatbot/shared-ui';
import {
  ArrowLeft,
  ArrowUpCircle,
  Bell,
  Check,
  ChevronRight,
  Cpu,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Palette,
  SunMoon,
} from 'lucide-react';
import { SettingsPasswordPage } from './settings-password-page';
import { SettingsRuntimesPage } from './settings-runtimes-page';
import { SettingsTokensPage } from './settings-tokens-page';

export type SettingsPage =
  | 'main'
  | 'languages'
  | 'appearance'
  | 'avatarTheme'
  | 'runtimes'
  | 'tokens'
  | 'password';

export interface SettingsModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly initialPage?: SettingsPage;
  readonly settings?: UserSettings;
  readonly onUpdateSettings?: (partial: Partial<UserSettings>) => void;
  readonly currentUser?: HumanSender | null;
  readonly authAccount?: AuthAccount | null;
  readonly onLogout?: () => Promise<void> | void;
  readonly updateState?: AppUpdateState | null;
  readonly onCheckForUpdates?: () => Promise<void> | void;
  readonly onDownloadUpdate?: () => Promise<void> | void;
  readonly onInstallUpdate?: () => Promise<void> | void;
}

const PAGE_TITLES: Record<SettingsPage, string> = {
  main: '偏好设置',
  languages: '语言',
  appearance: '外观主题',
  avatarTheme: '形象风格',
  runtimes: '运行时',
  tokens: '访问令牌（Daemon PAT）',
  password: '修改密码',
};

const LOCALE_OPTIONS: ReadonlyArray<{
  readonly value: LocalePreference;
  readonly label: string;
  readonly disabled?: boolean;
}> = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en', label: 'English', disabled: true },
  { value: 'ja', label: '日本語', disabled: true },
];

const APPEARANCE_THEME_OPTIONS: ReadonlyArray<{
  readonly value: ThemePreference;
  readonly label: string;
  readonly subtitle: string;
  readonly previewStyle: CSSProperties;
}> = [
  {
    value: 'light',
    label: '默认',
    subtitle: '柔雾桃粉至浅蓝竖向渐变',
    previewStyle: {
      background:
        'linear-gradient(180deg, #fff0e7 0%, #feeef2 34%, #f4edfc 64%, #eaedff 100%)',
    },
  },
  {
    value: 'pure-white',
    label: '纯白',
    subtitle: '纯净极简白底与淡灰侧栏',
    previewStyle: {
      background:
        'linear-gradient(90deg, #f3f3f6 0%, #f3f3f6 34%, #ffffff 34%, #ffffff 100%)',
    },
  },
  {
    value: 'system',
    label: '跟随系统',
    subtitle: '自动跟随系统浅色或暗黑外观',
    previewStyle: {
      background:
        'linear-gradient(135deg, #fff0e7 0%, #f4edfc 49%, #1c1822 51%, #141826 100%)',
    },
  },
  {
    value: 'dark',
    label: '暗黑',
    subtitle: '深邃低眩光暗色外观',
    previewStyle: {
      background:
        'linear-gradient(180deg, #1e1c27 0%, #171720 55%, #12141c 100%)',
    },
  },
];

const AVATAR_THEME_OPTIONS: ReadonlyArray<{
  readonly value: AvatarTheme;
  readonly label: string;
  readonly subtitle: string;
}> = [
  {
    value: 'crosspet',
    label: 'Q 版形象',
    subtitle: 'Q 版二次元角色头像与思考动态立绘',
  },
  {
    value: 'minimal',
    label: '极简图标',
    subtitle: '克制扁平的平台矢量图标',
  },
];

const ROW_BASE_CLASS =
  'ui-card-muted flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-3 text-left transition-colors hover:bg-surface-hover';

interface TestNotificationFeedback {
  readonly tone: 'info' | 'error';
  readonly message: string;
}

function normalizeVersionText(version: string): string {
  const trimmed = version.trim().replace(/^[vV]+/, '');
  return trimmed || version.trim();
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function SettingsModal({
  isOpen,
  onOpenChange,
  initialPage = 'main',
  settings: settingsProp,
  onUpdateSettings: onUpdateSettingsProp,
  currentUser: currentUserProp,
  authAccount: authAccountProp,
  onLogout,
  updateState: updateStateProp,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallUpdate,
}: SettingsModalProps) {
  const storeSettings = useSettingsStore((s) => s.settings);
  const storeCurrentUser = useSettingsStore((s) => s.currentUser);
  const storeAuthAccount = useSettingsStore((s) => s.authAccount);
  const storeUpdateSettings = useSettingsStore((s) => s.updateSettings);
  const daemonRuntimes = useSettingsStore((s) => s.daemonRuntimes);
  const loadDaemonRuntimes = useSettingsStore((s) => s.loadDaemonRuntimes);

  const settings = settingsProp ?? storeSettings;
  const currentUser =
    currentUserProp !== undefined ? currentUserProp : storeCurrentUser;
  const authAccount =
    authAccountProp !== undefined ? authAccountProp : storeAuthAccount;
  const onUpdateSettings = onUpdateSettingsProp ?? storeUpdateSettings;

  const [page, setPage] = useState<SettingsPage>(initialPage);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isSendingTestNotification, setIsSendingTestNotification] =
    useState(false);
  const [testNotificationStatus, setTestNotificationStatus] =
    useState<TestNotificationFeedback | null>(null);
  const [bridgeUpdateState, setBridgeUpdateState] =
    useState<AppUpdateState | null>(null);
  const testNotifSeqRef = useRef(0);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const capabilities = getDesktopBridge().getCapabilities();
  const resolvedUpdateState =
    updateStateProp !== undefined ? updateStateProp : bridgeUpdateState;
  const onlineRuntimeCount = daemonRuntimes.filter(
    (runtime) => runtime.online
  ).length;

  useEffect(() => {
    if (!isOpen || updateStateProp !== undefined) {
      return;
    }
    const updater = getDesktopBridge().updater;
    if (!updater) {
      return;
    }
    let cancelled = false;
    const unsubscribe = updater.onStateChange((next) => {
      if (!cancelled) {
        setBridgeUpdateState(next);
      }
    });
    void updater
      .getState()
      .then((initial) => {
        if (!cancelled) {
          setBridgeUpdateState(initial);
        }
      })
      .catch(() => {
        // Ignore bridge read failures in fallback mode.
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isOpen, updateStateProp]);

  useEffect(() => {
    testNotifSeqRef.current += 1;
    setPage(isOpen ? initialPage : 'main');
    setIsLoggingOut(false);
    setIsSendingTestNotification(false);
    setTestNotificationStatus(null);
    if (isOpen) {
      void loadDaemonRuntimes();
    }
  }, [isOpen, initialPage, loadDaemonRuntimes]);

  const handleSendTestNotification = async () => {
    if (isSendingTestNotification) {
      return;
    }
    const seq = ++testNotifSeqRef.current;
    const isActiveRequest = () =>
      isOpenRef.current && testNotifSeqRef.current === seq;
    setIsSendingTestNotification(true);
    setTestNotificationStatus(null);
    const bridge = getDesktopBridge();
    const currentCapabilities = bridge.getCapabilities();
    try {
      if (!currentCapabilities.isDesktop) {
        if (typeof globalThis.Notification === 'undefined') {
          if (isActiveRequest()) {
            setTestNotificationStatus({
              tone: 'error',
              message: '当前浏览器不支持系统通知',
            });
          }
          return;
        }
        let permission = globalThis.Notification.permission;
        if (permission === 'default') {
          permission = await globalThis.Notification.requestPermission();
        }
        if (!isActiveRequest()) {
          return;
        }
        if (permission === 'denied') {
          setTestNotificationStatus({
            tone: 'error',
            message: '浏览器已拦截通知权限，请在站点设置中允许通知',
          });
          return;
        }
        if (permission !== 'granted') {
          setTestNotificationStatus({
            tone: 'error',
            message: '未授予通知权限，已取消发送',
          });
          return;
        }
      }

      await bridge.showNotification({
        title: 'ChatBot',
        subtitle: '系统提醒测试',
        body: currentCapabilities.isDesktop
          ? '桌面端系统通知已就绪，收到新消息时会在这里提醒你。'
          : '浏览器通知已就绪，收到新消息时会在这里提醒你。',
        silent: !settings.soundEnabled,
      });

      if (!isActiveRequest()) {
        return;
      }
      setTestNotificationStatus({
        tone: 'info',
        message: currentCapabilities.isDesktop
          ? '已发送测试通知；若未弹出，请在系统设置 → 通知中允许 ChatBot'
          : '已发送测试通知',
      });
    } catch (error: unknown) {
      if (!isActiveRequest()) {
        return;
      }
      if (
        error instanceof Error &&
        /UNErrorDomain|NotAllowed|permission|denied/i.test(error.message)
      ) {
        setTestNotificationStatus({
          tone: 'error',
          message: currentCapabilities.isDesktop
            ? '系统未允许 ChatBot 发送通知，请在「系统设置 → 通知 → ChatBot」中开启允许通知'
            : '浏览器未允许 ChatBot 发送通知，请在站点设置中开启通知权限',
        });
      } else {
        setTestNotificationStatus({
          tone: 'error',
          message: currentCapabilities.isDesktop
            ? '测试通知发送失败，请检查系统通知权限'
            : '测试通知发送失败，请检查浏览器通知权限',
        });
      }
    } finally {
      if (isActiveRequest()) {
        setIsSendingTestNotification(false);
      }
    }
  };

  const handleLogoutClick = async () => {
    setIsLoggingOut(true);
    try {
      onOpenChange(false);
      await onLogout?.();
    } finally {
      setIsLoggingOut(false);
    }
  };

  const handleCheckForUpdatesClick = async () => {
    if (onCheckForUpdates) {
      await onCheckForUpdates();
      return;
    }
    const next = await getDesktopBridge().updater?.checkForUpdates();
    if (next && updateStateProp === undefined) {
      setBridgeUpdateState(next);
    }
  };

  const handleDownloadUpdateClick = async () => {
    if (onDownloadUpdate) {
      await onDownloadUpdate();
      return;
    }
    const next = await getDesktopBridge().updater?.downloadUpdate();
    if (next && updateStateProp === undefined) {
      setBridgeUpdateState(next);
    }
  };

  const handleInstallUpdateClick = async () => {
    if (onInstallUpdate) {
      await onInstallUpdate();
      return;
    }
    await getDesktopBridge().updater?.installUpdate();
  };

  const updateStatus = resolvedUpdateState?.status ?? 'idle';
  const currentAppVersion = normalizeVersionText(
    resolvedUpdateState?.currentVersion ?? '0.0.1'
  );
  const availableVersion = resolvedUpdateState?.available?.version
    ? normalizeVersionText(resolvedUpdateState.available.version)
    : null;
  const updateProgressPercent = clampPercent(
    resolvedUpdateState?.progressPercent ?? 0
  );
  const hasDirectDownloadUrl = Boolean(
    resolvedUpdateState?.available?.downloadUrl
  );

  const currentLocale: LocalePreference =
    settings.locale ?? DEFAULT_USER_SETTINGS.locale ?? 'zh-CN';
  const expandLongMessages =
    settings.expandLongMessages ??
    DEFAULT_USER_SETTINGS.expandLongMessages ??
    true;
  const currentLocaleLabel =
    LOCALE_OPTIONS.find((option) => option.value === currentLocale)?.label ??
    '简体中文';
  const currentTheme = normalizeThemePreference(settings.theme);
  const currentThemeLabel =
    APPEARANCE_THEME_OPTIONS.find((option) => option.value === currentTheme)
      ?.label ?? '默认';
  const currentAvatarThemeLabel =
    AVATAR_THEME_OPTIONS.find((option) => option.value === settings.avatarTheme)
      ?.label ?? 'Q 版形象';

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container placement="center" scroll="inside" size="md" className="p-4">
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(440px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          {page !== 'main' ? (
            <button
              type="button"
              aria-label="返回偏好设置"
              onClick={() => setPage('main')}
              className="ui-modal-close absolute top-6 left-6 z-10 h-9 w-9 cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}

          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-6 right-6 z-10 h-9 w-9"
          />

          <div className="flex min-h-9 shrink-0 items-center justify-center px-[68px] pt-6 pb-4">
            <Modal.Heading className="truncate text-center text-[18px] font-bold tracking-[-0.015em] text-ink">
              {PAGE_TITLES[page]}
            </Modal.Heading>
          </div>

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-6 text-inherit">
            {page === 'main' ? (
              <div className="space-y-4">
                {currentUser ? (
                  <div className="ui-card-muted flex items-center gap-3 px-3.5 py-3">
                    <AgentAvatar
                      sender={currentUser}
                      size="md"
                      showStatusDot={false}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14.5px] font-semibold text-ink">
                        {currentUser.name}
                      </div>
                      <div className="mt-0.5 truncate text-ui-xs text-ink-muted">
                        {authAccount
                          ? `${authAccount.email} · @${authAccount.username}`
                          : '个人账号 · 所有群聊'}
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
                      <Globe className="h-4 w-4 shrink-0 text-ink-muted" />
                      <span className="text-ui-base font-medium text-ink">
                        语言
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-ui text-ink-muted">
                      <span>{currentLocaleLabel}</span>
                      <ChevronRight className="h-4 w-4 text-ink-subtle" />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPage('appearance')}
                    className={ROW_BASE_CLASS}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <SunMoon className="h-4 w-4 shrink-0 text-ink-muted" />
                      <span className="text-ui-base font-medium text-ink">
                        外观主题
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-ui text-ink-muted">
                      <span>{currentThemeLabel}</span>
                      <ChevronRight className="h-4 w-4 text-ink-subtle" />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPage('avatarTheme')}
                    className={ROW_BASE_CLASS}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Palette className="h-4 w-4 shrink-0 text-ink-muted" />
                      <span className="text-ui-base font-medium text-ink">
                        形象风格
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-ui text-ink-muted">
                      <span>{currentAvatarThemeLabel}</span>
                      <ChevronRight className="h-4 w-4 text-ink-subtle" />
                    </span>
                  </button>
                </div>

                <section className="space-y-2">
                  <h3 className="px-1 text-ui font-medium text-ink-muted">
                    聊天
                  </h3>
                  <div className="space-y-2">
                    <ToggleSwitch
                      title="自动展开长消息"
                      description="默认完整显示较长的 Agent 回复"
                      checked={expandLongMessages}
                      onChange={(value) =>
                        onUpdateSettings({ expandLongMessages: value })
                      }
                    />
                    <ToggleSwitch
                      title="紧凑信息流"
                      description="单屏展示更多对话内容"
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
                  <h3 className="px-1 text-ui font-medium text-ink-muted">
                    通知
                  </h3>
                  <div className="space-y-2">
                    <ToggleSwitch
                      title="后台消息通知"
                      description="窗口切到后台或非当前会话收到回复时弹出系统通知"
                      checked={settings.notificationsEnabled}
                      onChange={(value) =>
                        onUpdateSettings({ notificationsEnabled: value })
                      }
                    />
                    <ToggleSwitch
                      title="提示音"
                      description="弹出系统通知时播放系统提示音（关闭则静音横幅）"
                      checked={settings.soundEnabled}
                      onChange={(value) =>
                        onUpdateSettings({ soundEnabled: value })
                      }
                    />
                    <div className="space-y-1.5">
                      <button
                        type="button"
                        disabled={isSendingTestNotification}
                        onClick={() => void handleSendTestNotification()}
                        className={`${ROW_BASE_CLASS} disabled:cursor-not-allowed disabled:opacity-60`}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Bell className="h-4 w-4 shrink-0 text-ink-muted" />
                          <span className="min-w-0">
                            <span className="block text-ui-base font-medium text-ink">
                              发送测试通知
                            </span>
                            <span className="mt-0.5 block text-ui-xs leading-snug text-ink-muted">
                              立即触发一条系统提醒，验证横幅与提示音效果
                            </span>
                          </span>
                        </span>
                        <span className="shrink-0 text-ui text-ink-muted">
                          {isSendingTestNotification ? '发送中...' : '测试'}
                        </span>
                      </button>
                      {testNotificationStatus ? (
                        <p
                          role={
                            testNotificationStatus.tone === 'error'
                              ? 'alert'
                              : 'status'
                          }
                          className={
                            testNotificationStatus.tone === 'error'
                              ? 'px-1 text-ui-xs leading-relaxed text-danger'
                              : 'px-1 text-ui-xs leading-relaxed text-ink-muted'
                          }
                        >
                          {testNotificationStatus.message}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </section>

                <section className="space-y-2">
                  <h3 className="px-1 text-ui font-medium text-ink-muted">
                    桌面端与本地 Agent
                  </h3>
                  <div className="space-y-2">
                    <ToggleSwitch
                      title="本地 Agent 兜底监听"
                      description="离线时经授权可由本机 Agent 节点接管"
                      checked={settings.localAgentFallbackConsent}
                      onChange={(value) =>
                        onUpdateSettings({ localAgentFallbackConsent: value })
                      }
                    />
                    <div className="px-1 text-ui-xs text-ink-muted">
                      宿主环境：
                      {capabilities.isDesktop ? 'Electron 桌面端' : '浏览器模式'}
                    </div>
                  </div>
                </section>

                <section className="space-y-2">
                  <h3 className="px-1 text-ui font-medium text-ink-muted">
                    版本与更新
                  </h3>
                  <div className="ui-card-muted px-3.5 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {updateStatus === 'checking' ||
                        updateStatus === 'downloading' ? (
                          <Loader2
                            aria-hidden="true"
                            className="h-4 w-4 shrink-0 animate-spin text-brand-violet"
                          />
                        ) : (
                          <ArrowUpCircle
                            aria-hidden="true"
                            className={
                              updateStatus === 'ready'
                                ? 'h-4 w-4 shrink-0 text-status-online'
                                : updateStatus === 'available'
                                  ? 'h-4 w-4 shrink-0 text-brand-violet'
                                  : 'h-4 w-4 shrink-0 text-ink-muted'
                            }
                          />
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-ui-base font-medium text-ink tabular-nums">
                            ChatBot v{currentAppVersion}
                          </div>
                          {updateStatus !== 'error' ? (
                            <div className="mt-0.5 text-ui-xs leading-snug text-ink-muted tabular-nums">
                              {updateStatus === 'checking'
                                ? '正在检查更新...'
                                : updateStatus === 'available'
                                  ? availableVersion
                                    ? `发现新版本 v${availableVersion}`
                                    : '发现新版本'
                                  : updateStatus === 'downloading'
                                    ? `正在下载 ${updateProgressPercent}%`
                                    : updateStatus === 'ready'
                                      ? availableVersion
                                        ? `新版本 v${availableVersion} 已就绪`
                                        : '新版本已就绪'
                                      : '已是最新版本'}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      {updateStatus === 'available' ? (
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCheckForUpdatesClick()}
                            className="ui-btn-secondary inline-flex h-[32px] shrink-0 cursor-pointer items-center justify-center rounded-item px-2.5 text-ui-xs font-medium"
                          >
                            检查更新
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void (hasDirectDownloadUrl
                                ? handleDownloadUpdateClick()
                                : handleInstallUpdateClick())
                            }
                            className="ui-btn-primary inline-flex h-[32px] shrink-0 cursor-pointer items-center justify-center rounded-item px-3 text-ui-xs font-semibold"
                          >
                            {hasDirectDownloadUrl ? '下载更新' : '前往下载'}
                          </button>
                        </div>
                      ) : updateStatus === 'downloading' ? (
                        <button
                          type="button"
                          disabled={true}
                          className="ui-btn-secondary inline-flex h-[32px] shrink-0 cursor-not-allowed items-center justify-center rounded-item px-3 text-ui-xs font-medium tabular-nums opacity-60"
                        >
                          下载中 {updateProgressPercent}%
                        </button>
                      ) : updateStatus === 'ready' ? (
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCheckForUpdatesClick()}
                            className="ui-btn-secondary inline-flex h-[32px] shrink-0 cursor-pointer items-center justify-center rounded-item px-2.5 text-ui-xs font-medium"
                          >
                            检查更新
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleInstallUpdateClick()}
                            className="inline-flex h-[32px] shrink-0 cursor-pointer items-center justify-center rounded-item bg-status-online-bg px-3 text-ui-xs font-semibold text-status-online-ink transition-opacity hover:opacity-85"
                          >
                            安装新版
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={updateStatus === 'checking'}
                          onClick={() => void handleCheckForUpdatesClick()}
                          className="ui-btn-secondary inline-flex h-[32px] shrink-0 cursor-pointer items-center justify-center rounded-item px-3 text-ui-xs font-medium disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          检查更新
                        </button>
                      )}
                    </div>

                    {updateStatus === 'downloading' ? (
                      <div
                        role="progressbar"
                        aria-label="更新下载进度"
                        aria-valuenow={updateProgressPercent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle"
                      >
                        <div
                          className="h-full rounded-full bg-brand-violet transition-[width] duration-200"
                          style={{ width: `${updateProgressPercent}%` }}
                        />
                      </div>
                    ) : null}

                    {updateStatus === 'error' ? (
                      <p
                        role="alert"
                        className="mt-2 text-ui-xs leading-relaxed text-danger"
                      >
                        {resolvedUpdateState?.error || '检查更新失败，请稍后重试'}
                      </p>
                    ) : null}
                  </div>
                </section>

                <section className="space-y-2">
                  <h3 className="px-1 text-ui font-medium text-ink-muted">
                    账号与安全
                  </h3>
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setPage('runtimes')}
                      className={ROW_BASE_CLASS}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Cpu className="h-4 w-4 shrink-0 text-ink-muted" />
                        <span className="text-ui-base font-medium text-ink">
                          运行时
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-ui">
                        {onlineRuntimeCount > 0 ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-status-online-ink">
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 rounded-full bg-status-online"
                            />
                            <span>{onlineRuntimeCount} 个在线</span>
                          </span>
                        ) : (
                          <span className="text-ink-muted">未连接</span>
                        )}
                        <ChevronRight className="h-4 w-4 text-ink-subtle" />
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setPage('tokens')}
                      className={ROW_BASE_CLASS}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <KeyRound className="h-4 w-4 shrink-0 text-ink-muted" />
                        <span className="text-ui-base font-medium text-ink">
                          访问令牌（Daemon PAT）
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setPage('password')}
                      className={ROW_BASE_CLASS}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Lock className="h-4 w-4 shrink-0 text-ink-muted" />
                        <span className="text-ui-base font-medium text-ink">
                          修改密码
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-ink-subtle" />
                    </button>
                  </div>
                </section>

                <div className="pt-1">
                  <button
                    type="button"
                    disabled={isLoggingOut}
                    onClick={() => void handleLogoutClick()}
                    className="ui-btn-danger flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-card px-4 py-2.5 text-ui-base font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    <span>{isLoggingOut ? '正在退出...' : '退出登录'}</span>
                  </button>
                </div>

                <p className="pt-1 text-center text-ui-xs text-ink-muted">
                  ChatBot {currentAppVersion}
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
                  const isOptionDisabled = Boolean(option.disabled);
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-disabled={isOptionDisabled}
                      disabled={isOptionDisabled}
                      onClick={() => {
                        if (!isOptionDisabled) {
                          onUpdateSettings({ locale: option.value });
                        }
                      }}
                      className={
                        isOptionDisabled
                          ? `${ROW_BASE_CLASS} cursor-not-allowed opacity-55 hover:bg-transparent`
                          : ROW_BASE_CLASS
                      }
                    >
                      <span className="text-ui-base font-medium text-ink">
                        {option.label}
                        {isOptionDisabled ? (
                          <span className="ml-1.5 text-ui-xs font-normal text-ink-muted">
                            (敬请期待)
                          </span>
                        ) : null}
                      </span>
                      {selected ? (
                        <Check
                          aria-hidden="true"
                          className="h-4 w-4 shrink-0 text-status-online"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {page === 'appearance' ? (
              <div
                role="radiogroup"
                aria-label="选择外观主题"
                className="space-y-2"
              >
                {APPEARANCE_THEME_OPTIONS.map((option) => {
                  const selected = currentTheme === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => onUpdateSettings({ theme: option.value })}
                      className={ROW_BASE_CLASS}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-3">
                        <span
                          aria-hidden="true"
                          className="h-8 w-8 shrink-0 rounded-[10px] border border-line-strong"
                          style={option.previewStyle}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-ui-base font-medium text-ink">
                            {option.label}
                          </span>
                          <span className="mt-0.5 block text-ui-xs leading-snug text-ink-muted">
                            {option.subtitle}
                          </span>
                        </span>
                      </span>
                      {selected ? (
                        <Check
                          aria-hidden="true"
                          className="h-4 w-4 shrink-0 text-status-online"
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
                          <span className="block text-ui-base font-medium text-ink">
                            {option.label}
                          </span>
                          <span className="mt-0.5 block text-ui-xs leading-snug text-ink-muted">
                            {option.subtitle}
                          </span>
                        </span>
                        {selected ? (
                          <Check
                            aria-hidden="true"
                            className="h-4 w-4 shrink-0 text-status-online"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {page === 'runtimes' ? (
              <SettingsRuntimesPage onManageTokens={() => setPage('tokens')} />
            ) : null}

            {page === 'tokens' ? <SettingsTokensPage /> : null}

            {page === 'password' ? <SettingsPasswordPage /> : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
