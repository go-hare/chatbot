import type {
  ConfigureDaemonOptions,
  DesktopBridge,
  DesktopCapabilities,
  DesktopDaemonBridge,
  DesktopNotificationPayload,
  DesktopPlatform,
  DesktopWebViewBounds,
  DesktopWebViewBridge,
  DesktopWebViewState,
  DesktopWindowState,
  LocalAgentConsentResult,
  ManagedDaemonStatus,
} from '@chatbot/shared-util-desktop';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC_CHANNELS } from './ipc-channels';

function resolveDesktopPlatform(platform: NodeJS.Platform): DesktopPlatform {
  switch (platform) {
    case 'darwin':
      return 'electron-mac';
    case 'win32':
      return 'electron-win';
    default:
      return 'electron-linux';
  }
}

const currentPlatform = resolveDesktopPlatform(process.platform);
let isFullscreen = false;

ipcRenderer.on(
  IPC_CHANNELS.WINDOW_STATE_CHANGED,
  (_event: IpcRendererEvent, state: DesktopWindowState) => {
    if (state && typeof state.isFullscreen === 'boolean') {
      isFullscreen = state.isFullscreen;
    }
  }
);

function subscribeChannel<T>(
  channel: string,
  listener: (payload: T) => void
): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: T): void => {
    listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const webViewBridge: DesktopWebViewBridge = {
  show(options: {
    readonly url: string;
    readonly bounds: DesktopWebViewBounds;
  }): Promise<DesktopWebViewState> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_SHOW, options);
  },
  setBounds(bounds: DesktopWebViewBounds): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_SET_BOUNDS, bounds);
  },
  setVisible(visible: boolean): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_SET_VISIBLE, visible);
  },
  navigate(url: string): Promise<DesktopWebViewState> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_NAVIGATE, url);
  },
  goBack(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_GO_BACK);
  },
  goForward(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_GO_FORWARD);
  },
  reload(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_RELOAD);
  },
  destroy(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_DESTROY);
  },
  onStateChange(listener: (state: DesktopWebViewState) => void): () => void {
    return subscribeChannel<DesktopWebViewState>(
      IPC_CHANNELS.WEBVIEW_STATE_CHANGED,
      listener
    );
  },
};

const daemonBridge: DesktopDaemonBridge = {
  getStatus(): Promise<ManagedDaemonStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.DAEMON_GET_STATUS);
  },
  configureAndStart(
    options: ConfigureDaemonOptions
  ): Promise<ManagedDaemonStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.DAEMON_CONFIGURE_AND_START, options);
  },
  start(options?: {
    readonly workdir?: string;
  }): Promise<ManagedDaemonStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.DAEMON_START, options);
  },
  stop(): Promise<ManagedDaemonStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.DAEMON_STOP);
  },
  restart(): Promise<ManagedDaemonStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.DAEMON_RESTART);
  },
  probe(): Promise<readonly string[]> {
    return ipcRenderer.invoke(IPC_CHANNELS.DAEMON_PROBE);
  },
  onStatusChange(listener: (status: ManagedDaemonStatus) => void): () => void {
    return subscribeChannel<ManagedDaemonStatus>(
      IPC_CHANNELS.DAEMON_STATUS_CHANGED,
      listener
    );
  },
};

const desktopBridge: DesktopBridge = {
  getCapabilities(): DesktopCapabilities {
    return {
      isDesktop: true,
      platform: currentPlatform,
      supportsNativeNotifications: true,
      supportsLocalAgentFallback: true,
      supportsGlobalShortcut: false,
      supportsNativeWebView: true,
      supportsDaemonManager: true,
      supportsTrafficLightInset: process.platform === 'darwin',
      isFullscreen,
    };
  },

  showNotification(payload: DesktopNotificationPayload): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.SHOW_NOTIFICATION, payload);
  },

  setBadgeCount(count: number): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.SET_BADGE_COUNT, count);
  },

  copyText(text: string): Promise<boolean> {
    return ipcRenderer.invoke(IPC_CHANNELS.COPY_TEXT, text);
  },

  requestLocalAgentConsent(agentId: string): Promise<LocalAgentConsentResult> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.REQUEST_LOCAL_AGENT_CONSENT,
      agentId
    );
  },

  openExternal(url: string): Promise<boolean> {
    return ipcRenderer.invoke(IPC_CHANNELS.OPEN_EXTERNAL, url);
  },

  onWindowStateChange(
    listener: (state: DesktopWindowState) => void
  ): () => void {
    return subscribeChannel<DesktopWindowState>(
      IPC_CHANNELS.WINDOW_STATE_CHANGED,
      listener
    );
  },

  onNotificationClick(listener: (groupId: string) => void): () => void {
    return subscribeChannel<string>(IPC_CHANNELS.NOTIFICATION_CLICK, listener);
  },

  webView: webViewBridge,
  daemon: daemonBridge,
};

contextBridge.exposeInMainWorld('chatbotDesktop', desktopBridge);
