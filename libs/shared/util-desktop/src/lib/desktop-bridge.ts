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

export interface DesktopBridge {
  getCapabilities(): DesktopCapabilities;
  showNotification(payload: DesktopNotificationPayload): Promise<void>;
  setBadgeCount(count: number): Promise<void>;
  copyText(text: string): Promise<boolean>;
  requestLocalAgentConsent(agentId: string): Promise<LocalAgentConsentResult>;
}

declare global {
  interface Window {
    chatbotDesktop?: DesktopBridge;
  }
}

const WEB_CAPABILITIES: DesktopCapabilities = {
  isDesktop: false,
  platform: 'web',
  supportsNativeNotifications: false,
  supportsLocalAgentFallback: false,
  supportsGlobalShortcut: false,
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
};

export function getDesktopBridge(): DesktopBridge {
  if (typeof window !== 'undefined' && window.chatbotDesktop) {
    return window.chatbotDesktop;
  }
  return browserFallbackBridge;
}
