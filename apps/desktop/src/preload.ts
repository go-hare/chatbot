import type {
  ConfigureDaemonOptions,
  DesktopBridge,
  DesktopCapabilities,
  DesktopDaemonBridge,
  DesktopNotificationPayload,
  DesktopPlatform,
  DesktopWebViewBounds,
  DesktopWebViewBridge,
  DesktopWebViewCaptureResult,
  DesktopWebViewContextMenuAction,
  DesktopWebViewFindResult,
  DesktopWebViewShortcutAction,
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
    readonly tabKey: string;
    readonly url: string;
    readonly bounds: DesktopWebViewBounds;
  }): Promise<DesktopWebViewState> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_SHOW, options);
  },
  setBounds(options: {
    readonly tabKey: string;
    readonly bounds: DesktopWebViewBounds;
  }): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_SET_BOUNDS, options);
  },
  setVisible(options: {
    readonly tabKey: string;
    readonly visible: boolean;
  }): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_SET_VISIBLE, options);
  },
  hideAll(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_HIDE_ALL);
  },
  navigate(options: {
    readonly tabKey: string;
    readonly url: string;
  }): Promise<DesktopWebViewState> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_NAVIGATE, options);
  },
  goBack(tabKey: string): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_GO_BACK, tabKey);
  },
  goForward(tabKey: string): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_GO_FORWARD, tabKey);
  },
  reload(tabKey: string): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_RELOAD, tabKey);
  },
  destroy(tabKey: string): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_DESTROY, tabKey);
  },
  destroyScope(scopeId: string): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_DESTROY_SCOPE, scopeId);
  },
  findInPage(options: {
    readonly tabKey: string;
    readonly text: string;
    readonly forward?: boolean;
    readonly findNext?: boolean;
  }): Promise<number> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_FIND_IN_PAGE, options);
  },
  stopFindInPage(tabKey: string): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_STOP_FIND_IN_PAGE, tabKey);
  },
  capturePage(tabKey: string): Promise<DesktopWebViewCaptureResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_CAPTURE_PAGE, tabKey);
  },
  onStateChange(listener: (state: DesktopWebViewState) => void): () => void {
    return subscribeChannel<DesktopWebViewState>(
      IPC_CHANNELS.WEBVIEW_STATE_CHANGED,
      listener
    );
  },
  onFoundInPage(
    listener: (result: DesktopWebViewFindResult) => void
  ): () => void {
    return subscribeChannel<DesktopWebViewFindResult>(
      IPC_CHANNELS.WEBVIEW_FOUND_IN_PAGE,
      listener
    );
  },
  onContextMenuAction(
    listener: (action: DesktopWebViewContextMenuAction) => void
  ): () => void {
    return subscribeChannel<DesktopWebViewContextMenuAction>(
      IPC_CHANNELS.WEBVIEW_CONTEXT_MENU_ACTION,
      listener
    );
  },
  onShortcutAction(
    listener: (action: DesktopWebViewShortcutAction) => void
  ): () => void {
    return subscribeChannel<DesktopWebViewShortcutAction>(
      IPC_CHANNELS.WEBVIEW_SHORTCUT_ACTION,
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
