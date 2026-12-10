export type DesktopPlatform =
  | 'web'
  | 'electron-mac'
  | 'electron-win'
  | 'electron-linux';

export interface DesktopCapabilities {
  readonly isDesktop: boolean;
  readonly platform: DesktopPlatform;
  readonly supportsNativeNotifications: boolean;
  readonly supportsLocalAgentFallback: boolean;
  readonly supportsGlobalShortcut: boolean;
  readonly supportsNativeWebView: boolean;
  readonly supportsDaemonManager: boolean;
  readonly supportsTrafficLightInset: boolean;
  readonly isFullscreen?: boolean;
}

export interface DesktopWindowState {
  readonly isFullscreen: boolean;
  readonly isFocused: boolean;
  readonly platform: DesktopPlatform;
}

export interface DesktopNotificationPayload {
  readonly title: string;
  readonly body: string;
  readonly groupId?: string;
}

export interface LocalAgentConsentResult {
  readonly granted: boolean;
  readonly reason?: string;
}

export interface DesktopWebViewBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DesktopWebViewState {
  readonly url: string;
  readonly title: string;
  readonly isLoading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly error?: string | null;
}

export interface DesktopWebViewBridge {
  show(options: {
    readonly url: string;
    readonly bounds: DesktopWebViewBounds;
  }): Promise<DesktopWebViewState>;
  setBounds(bounds: DesktopWebViewBounds): Promise<void>;
  setVisible(visible: boolean): Promise<void>;
  navigate(url: string): Promise<DesktopWebViewState>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  reload(): Promise<void>;
  destroy(): Promise<void>;
  onStateChange(listener: (state: DesktopWebViewState) => void): () => void;
}

export type ManagedDaemonRunState =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'error'
  | 'not_configured'
  | 'external';

export interface ManagedDaemonStatus {
  readonly state: ManagedDaemonRunState;
  readonly binaryPath: string | null;
  readonly binaryFound: boolean;
  readonly configPath: string;
  readonly configured: boolean;
  readonly serverUrl: string | null;
  readonly pid: number | null;
  readonly workdir: string;
  readonly lastError: string | null;
  readonly recentLogs: readonly string[];
  readonly detectedClis: readonly string[];
}

export interface ConfigureDaemonOptions {
  readonly serverUrl: string;
  readonly token: string;
  readonly workdir?: string;
}

export interface DesktopDaemonBridge {
  getStatus(): Promise<ManagedDaemonStatus>;
  configureAndStart(
    options: ConfigureDaemonOptions
  ): Promise<ManagedDaemonStatus>;
  start(options?: { readonly workdir?: string }): Promise<ManagedDaemonStatus>;
  stop(): Promise<ManagedDaemonStatus>;
  restart(): Promise<ManagedDaemonStatus>;
  probe(): Promise<readonly string[]>;
  onStatusChange(
    listener: (status: ManagedDaemonStatus) => void
  ): () => void;
}

export interface DesktopBridge {
  getCapabilities(): DesktopCapabilities;
  showNotification(payload: DesktopNotificationPayload): Promise<void>;
  setBadgeCount(count: number): Promise<void>;
  copyText(text: string): Promise<boolean>;
  requestLocalAgentConsent(agentId: string): Promise<LocalAgentConsentResult>;
  openExternal(url: string): Promise<boolean>;
  onWindowStateChange?(
    listener: (state: DesktopWindowState) => void
  ): () => void;
  onNotificationClick?(listener: (groupId: string) => void): () => void;
  readonly webView?: DesktopWebViewBridge;
  readonly daemon?: DesktopDaemonBridge;
}

declare global {
  interface Window {
    chatbotDesktop?: DesktopBridge;
  }
}

export function isSafeExternalHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const WEB_CAPABILITIES: DesktopCapabilities = {
  isDesktop: false,
  platform: 'web',
  supportsNativeNotifications: false,
  supportsLocalAgentFallback: false,
  supportsGlobalShortcut: false,
  supportsNativeWebView: false,
  supportsDaemonManager: false,
  supportsTrafficLightInset: false,
  isFullscreen: false,
};

const browserFallbackBridge: DesktopBridge = {
  getCapabilities(): DesktopCapabilities {
    const supportsNativeNotifications =
      typeof globalThis !== 'undefined' && 'Notification' in globalThis;
    return {
      ...WEB_CAPABILITIES,
      supportsNativeNotifications,
    };
  },

  async showNotification(payload: DesktopNotificationPayload): Promise<void> {
    if (
      typeof globalThis !== 'undefined' &&
      'Notification' in globalThis &&
      globalThis.Notification.permission === 'granted'
    ) {
      new globalThis.Notification(payload.title, { body: payload.body });
    }
  },

  async setBadgeCount(count: number): Promise<void> {
    if (typeof document !== 'undefined') {
      const baseTitle = document.title.replace(/^\(\d+\)\s*/, '');
      document.title = count > 0 ? `(${count}) ${baseTitle}` : baseTitle;
    }
  },

  async copyText(text: string): Promise<boolean> {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  },

  async requestLocalAgentConsent(
    agentId: string
  ): Promise<LocalAgentConsentResult> {
    return {
      granted: false,
      reason: `浏览器环境不支持唤起本地桌面 Agent（${agentId}），请在桌面端开启。`,
    };
  },

  async openExternal(url: string): Promise<boolean> {
    if (!isSafeExternalHttpUrl(url)) {
      return false;
    }
    if (typeof window === 'undefined' || typeof window.open !== 'function') {
      return false;
    }
    try {
      window.open(url.trim(), '_blank', 'noopener,noreferrer');
      return true;
    } catch {
      return false;
    }
  },
};

export function getDesktopBridge(): DesktopBridge {
  if (typeof window !== 'undefined' && window.chatbotDesktop) {
    return window.chatbotDesktop;
  }
  return browserFallbackBridge;
}
