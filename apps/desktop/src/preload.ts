import {
  isSafeExternalHttpUrl,
  type AppUpdateState,
  type ConfigureDaemonOptions,
  type CuaDriverPermissionKind,
  type CuaDriverStatus,
  type DesktopBridge,
  type DesktopCapabilities,
  type DesktopCuaDriverBridge,
  type DesktopDaemonBridge,
  type DesktopLocalFileResult,
  type DesktopNotificationPayload,
  type DesktopPlatform,
  type DesktopUpdaterBridge,
  type DesktopWebViewAgentActionRequest,
  type DesktopWebViewAgentActionResult,
  type DesktopWebViewAgentState,
  type DesktopWebViewAgentTabOpenedEvent,
  type DesktopWebViewBounds,
  type DesktopWebViewBridge,
  type DesktopWebViewCaptureResult,
  type DesktopWebViewContextMenuAction,
  type DesktopWebViewDeviceChooserEvent,
  type DesktopWebViewDeviceChooserResponse,
  type DesktopWebViewDialogRequest,
  type DesktopWebViewDialogResponse,
  type DesktopWebViewDownloadItemState,
  type DesktopWebViewDownloadResponse,
  type DesktopWebViewFindResult,
  type DesktopWebViewShortcutAction,
  type DesktopWebViewState,
  type DesktopWebViewUploadNotice,
  type DesktopWebViewWebMcpCallResult,
  type DesktopWebViewWebMcpListResult,
  type DesktopWindowState,
  type LocalAgentConsentResult,
  type ManagedDaemonStatus,
  type SelectDaemonWorkdirResult,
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

declare const __CHATBOT_DEFAULT_BACKEND_ORIGIN__: string | undefined;

function resolveInitialBackendOrigin(): string | undefined {
  const raw =
    typeof __CHATBOT_DEFAULT_BACKEND_ORIGIN__ === 'string'
      ? __CHATBOT_DEFAULT_BACKEND_ORIGIN__.trim().replace(/\/+$/, '')
      : '';
  return raw && isSafeExternalHttpUrl(raw) ? raw : undefined;
}

const currentPlatform = resolveDesktopPlatform(process.platform);
let isFullscreen = false;
let backendOrigin: string | undefined = resolveInitialBackendOrigin();

void ipcRenderer
  .invoke(IPC_CHANNELS.GET_CAPABILITIES)
  .then((caps: DesktopCapabilities | undefined) => {
    if (!caps) {
      return;
    }
    if (typeof caps.isFullscreen === 'boolean') {
      isFullscreen = caps.isFullscreen;
    }
    if (
      typeof caps.backendOrigin === 'string' &&
      caps.backendOrigin.trim().length > 0 &&
      isSafeExternalHttpUrl(caps.backendOrigin)
    ) {
      backendOrigin = caps.backendOrigin.trim().replace(/\/+$/, '');
    }
  })
  .catch(() => undefined);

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
  setOverlayActive(options: {
    readonly tabKey: string;
    readonly overlayActive: boolean;
  }): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_SET_OVERLAY_ACTIVE, options);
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
  respondToDialog(response: DesktopWebViewDialogResponse): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_DIALOG_RESPOND, response);
  },
  respondToDeviceChooser(
    response: DesktopWebViewDeviceChooserResponse
  ): Promise<void> {
    return ipcRenderer.invoke(
      IPC_CHANNELS.WEBVIEW_DEVICE_CHOOSER_RESPOND,
      response
    );
  },
  getDownloadDir(): Promise<string> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_DOWNLOAD_GET_DIR);
  },
  chooseDownloadDir(): Promise<string | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_DOWNLOAD_CHOOSE_DIR);
  },
  respondToDownload(response: DesktopWebViewDownloadResponse): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_DOWNLOAD_RESPOND, response);
  },
  showDownloadedItem(savePath: string): Promise<boolean> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_DOWNLOAD_SHOW_ITEM, savePath);
  },
  agentExecute(
    request: DesktopWebViewAgentActionRequest
  ): Promise<DesktopWebViewAgentActionResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_AGENT_EXECUTE, request);
  },
  takeOverFromAgent(tabKey: string): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_AGENT_TAKEOVER, tabKey);
  },
  releaseAgentControl(options: {
    readonly tabKey: string;
    readonly agentId?: string;
  }): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_AGENT_RELEASE, options);
  },
  listWebMcpTools(options: {
    readonly tabKey: string;
  }): Promise<DesktopWebViewWebMcpListResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_WEBMCP_LIST, options);
  },
  callWebMcpTool(options: {
    readonly tabKey: string;
    readonly name: string;
    readonly argsJson: string;
    readonly timeoutMs?: number;
    readonly agentId?: string;
    readonly agentName?: string;
  }): Promise<DesktopWebViewWebMcpCallResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.WEBVIEW_WEBMCP_CALL, options);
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
  onDialogRequest(
    listener: (request: DesktopWebViewDialogRequest) => void
  ): () => void {
    return subscribeChannel<DesktopWebViewDialogRequest>(
      IPC_CHANNELS.WEBVIEW_DIALOG_REQUEST,
      listener
    );
  },
  onDeviceChooserEvent(
    listener: (event: DesktopWebViewDeviceChooserEvent) => void
  ): () => void {
    return subscribeChannel<DesktopWebViewDeviceChooserEvent>(
      IPC_CHANNELS.WEBVIEW_DEVICE_CHOOSER_EVENT,
      listener
    );
  },
  onDownloadStateChange(
    listener: (item: DesktopWebViewDownloadItemState) => void
  ): () => void {
    return subscribeChannel<DesktopWebViewDownloadItemState>(
      IPC_CHANNELS.WEBVIEW_DOWNLOAD_STATE,
      listener
    );
  },
  onUploadNotice(
    listener: (notice: DesktopWebViewUploadNotice) => void
  ): () => void {
    return subscribeChannel<DesktopWebViewUploadNotice>(
      IPC_CHANNELS.WEBVIEW_UPLOAD_NOTICE,
      listener
    );
  },
  onAgentStateChange(
    listener: (state: DesktopWebViewAgentState) => void
  ): () => void {
    return subscribeChannel<DesktopWebViewAgentState>(
      IPC_CHANNELS.WEBVIEW_AGENT_STATE,
      listener
    );
  },
  onAgentTabOpened(
    listener: (event: DesktopWebViewAgentTabOpenedEvent) => void
  ): () => void {
    return subscribeChannel<DesktopWebViewAgentTabOpenedEvent>(
      IPC_CHANNELS.WEBVIEW_AGENT_TAB_OPENED,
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
  syncAccount(userId: string | null): Promise<ManagedDaemonStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.DAEMON_SYNC_ACCOUNT, userId);
  },
  selectWorkdir(): Promise<SelectDaemonWorkdirResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.DAEMON_SELECT_WORKDIR);
  },
  pickWorkdir(defaultPath?: string): Promise<SelectDaemonWorkdirResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.DAEMON_PICK_WORKDIR, defaultPath);
  },
  onStatusChange(listener: (status: ManagedDaemonStatus) => void): () => void {
    return subscribeChannel<ManagedDaemonStatus>(
      IPC_CHANNELS.DAEMON_STATUS_CHANGED,
      listener
    );
  },
};

const updaterBridge: DesktopUpdaterBridge = {
  getState(): Promise<AppUpdateState> {
    return ipcRenderer.invoke(IPC_CHANNELS.UPDATER_GET_STATE);
  },
  checkForUpdates(): Promise<AppUpdateState> {
    return ipcRenderer.invoke(IPC_CHANNELS.UPDATER_CHECK);
  },
  downloadUpdate(): Promise<AppUpdateState> {
    return ipcRenderer.invoke(IPC_CHANNELS.UPDATER_DOWNLOAD);
  },
  installUpdate(): Promise<boolean> {
    return ipcRenderer.invoke(IPC_CHANNELS.UPDATER_INSTALL);
  },
  onStateChange(listener: (state: AppUpdateState) => void): () => void {
    return subscribeChannel<AppUpdateState>(
      IPC_CHANNELS.UPDATER_STATE_CHANGED,
      listener
    );
  },
};

const cuaDriverBridge: DesktopCuaDriverBridge = {
  getStatus(): Promise<CuaDriverStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.CUA_DRIVER_GET_STATUS);
  },

  setEnabled(enabled: boolean): Promise<CuaDriverStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.CUA_DRIVER_SET_ENABLED, enabled);
  },

  openPermissions(kind: CuaDriverPermissionKind): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.CUA_DRIVER_OPEN_PERMISSIONS, kind);
  },

  refreshPermissions(): Promise<CuaDriverStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.CUA_DRIVER_REFRESH_PERMISSIONS);
  },

  onStatusChange(listener: (status: CuaDriverStatus) => void): () => void {
    return subscribeChannel<CuaDriverStatus>(
      IPC_CHANNELS.CUA_DRIVER_STATUS_CHANGED,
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
      ...(backendOrigin ? { backendOrigin } : {}),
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

  clipboard: {
    writeText(text: string): Promise<boolean> {
      return ipcRenderer.invoke(IPC_CHANNELS.COPY_TEXT, String(text ?? ''));
    },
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

  readLocalFile(filePath: string): Promise<DesktopLocalFileResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.READ_LOCAL_FILE, filePath);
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

  consumePendingDeepLink(): Promise<string | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.DEEP_LINK_CONSUME_PENDING);
  },

  onDeepLink(listener: (url: string) => void): () => void {
    return subscribeChannel<unknown>(
      IPC_CHANNELS.DEEP_LINK_RECEIVED,
      (url) => {
        if (typeof url === 'string') {
          listener(url);
        }
      }
    );
  },

  webView: webViewBridge,
  daemon: daemonBridge,
  updater: updaterBridge,
  cuaDriver: cuaDriverBridge,
};

contextBridge.exposeInMainWorld('chatbotDesktop', desktopBridge);
