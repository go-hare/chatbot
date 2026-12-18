import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isSafeExternalHttpUrl,
  type ConfigureDaemonOptions,
  type CuaDriverPermissionKind,
  type DesktopCapabilities,
  type DesktopLocalFileResult,
  type DesktopNotificationPayload,
  type DesktopPlatform,
  type DesktopWebViewAgentActionRequest,
  type DesktopWebViewAgentTabOpenedEvent,
  type DesktopWebViewBounds,
  type DesktopWindowState,
  type LocalAgentConsentResult,
  type SelectDaemonWorkdirResult,
} from '@chatbot/shared-util-desktop';
import {
  BaseWindow,
  Menu,
  Notification,
  View,
  WebContentsView,
  app,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeImage,
  net,
  session,
  shell,
  systemPreferences,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import { CuaDriverManager } from './cua-driver-manager';
import { DaemonManager, validateSafeDaemonWorkdir } from './daemon-manager';
import {
  CHATBOT_PROTOCOL,
  DeepLinkCoordinator,
  extractDeepLinkFromArgv,
} from './deep-link';
import { DeviceChooserController } from './device-chooser';
import { GuestDialogController } from './guest-dialog-controller';
import { GuestFileChooserController } from './guest-file-chooser-controller';
import { GuestWebMcpController } from './guest-webmcp-controller';
import { IPC_CHANNELS } from './ipc-channels';
import { readSafeLocalFile } from './local-file-reader';
import { installMacDmgAndRelaunch } from './mac-dmg-installer';
import { installHubRendererRecovery } from './renderer-recovery';
import { applyLoginShellPath, installStdioErrorGuard } from './shell-env';
import {
  parseAgentActionRequest,
  startSidebarAgentBridgeServer,
  type SidebarAgentBridgeHandle,
} from './sidebar-agent-bridge-server';
import { SidebarBrowserAgentDriver } from './sidebar-browser-agent';
import {
  startLocalProxyServer,
  type LocalProxyServerHandle,
} from './static-server';
import { TabControlLockManager } from './tab-control-lock';
import { createDesktopTray, type DesktopTrayController } from './tray';
import {
  createAppUpdater,
  resolveUpdateEndpointUrl,
  type AppUpdaterController,
} from './updater';
import {
  OPAQUE_SURFACE_COLOR,
  WcvZOrderController,
} from './wcv-zorder-controller';
import { WEBVIEW_PARTITION, WebViewRegistry } from './webview-controller';
import { WebViewDownloadRouter } from './webview-download-routing';
import { isProtectedAutomationUrl } from './webview-upload-validation';

declare const __CHATBOT_DEFAULT_BACKEND_ORIGIN__: string | undefined;

// Guard broken stdout/stderr pipes before anything can log, and recover
// the user's login-shell PATH on macOS/Linux GUI launches before spawning
// chatbot-daemon or cua-driver.
installStdioErrorGuard();
applyLoginShellPath();

const DEFAULT_BACKEND_ORIGIN = 'http://127.0.0.1:7900';
const FOCUS_UPDATE_CHECK_THROTTLE_MS = 2 * 60 * 1000;

function resolveBackendOrigin(): string {
  const bakedOrigin =
    typeof __CHATBOT_DEFAULT_BACKEND_ORIGIN__ === 'string'
      ? __CHATBOT_DEFAULT_BACKEND_ORIGIN__.trim()
      : '';
  const candidate = (
    process.env.CHATBOT_BACKEND_URL?.trim() ||
    process.env.CHATBOT_API_ORIGIN?.trim() ||
    bakedOrigin ||
    DEFAULT_BACKEND_ORIGIN
  ).replace(/\/+$/, '');
  if (!isSafeExternalHttpUrl(candidate)) {
    return DEFAULT_BACKEND_ORIGIN;
  }
  return candidate;
}

function normalizeUrlOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

function resolveDesktopPlatform(): DesktopPlatform {
  switch (process.platform) {
    case 'darwin':
      return 'electron-mac';
    case 'win32':
      return 'electron-win';
    default:
      return 'electron-linux';
  }
}

function resolveWorkspaceRoot(): string {
  // Compiled bundle lives in apps/desktop/dist/main.cjs
  return path.resolve(__dirname, '../../..');
}

function resolveDevWorkspaceRoot(): string | undefined {
  if (app.isPackaged) {
    return undefined;
  }
  const packagedWebIndex = path.join(process.resourcesPath, 'web', 'index.html');
  if (fs.existsSync(packagedWebIndex)) {
    return undefined;
  }
  return resolveWorkspaceRoot();
}

function resolveWebDistDir(): string {
  const packagedDir = path.join(process.resourcesPath, 'web');
  if (fs.existsSync(path.join(packagedDir, 'index.html'))) {
    return packagedDir;
  }
  return path.resolve(resolveWorkspaceRoot(), 'apps/web/dist');
}

function buildCapabilities(isFullscreen: boolean): DesktopCapabilities {
  return {
    isDesktop: true,
    platform: resolveDesktopPlatform(),
    supportsNativeNotifications: true,
    supportsLocalAgentFallback: true,
    supportsGlobalShortcut: false,
    supportsNativeWebView: true,
    supportsDaemonManager: true,
    supportsTrafficLightInset: process.platform === 'darwin',
    isFullscreen,
    backendOrigin: resolveBackendOrigin(),
  };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseNonEmptyStringArg(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function parseBoundsArg(value: unknown): DesktopWebViewBounds {
  if (!isObjectRecord(value)) {
    throw new Error('Invalid WebView bounds payload');
  }
  const { x, y, width, height } = value;
  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y) ||
    typeof width !== 'number' ||
    !Number.isFinite(width) ||
    typeof height !== 'number' ||
    !Number.isFinite(height)
  ) {
    throw new Error('WebView bounds coordinates must be finite numbers');
  }
  return { x, y, width, height };
}

function parseNotificationArg(value: unknown): DesktopNotificationPayload {
  if (!isObjectRecord(value)) {
    return { title: 'ChatBot', body: '' };
  }
  const title = typeof value.title === 'string' ? value.title : 'ChatBot';
  const body = typeof value.body === 'string' ? value.body : '';
  const subtitle =
    typeof value.subtitle === 'string' && value.subtitle.trim().length > 0
      ? value.subtitle.trim()
      : undefined;
  const groupId =
    typeof value.groupId === 'string' && value.groupId.length > 0
      ? value.groupId
      : undefined;
  const silent =
    typeof value.silent === 'boolean' ? value.silent : undefined;
  return { title, body, subtitle, groupId, silent };
}

const MAX_DAEMON_USER_ID_LENGTH = 128;

function parseConfigureDaemonArg(value: unknown): ConfigureDaemonOptions {
  if (!isObjectRecord(value)) {
    throw new Error('Invalid daemon configuration payload');
  }
  const serverUrl = typeof value.serverUrl === 'string' ? value.serverUrl : '';
  const token = typeof value.token === 'string' ? value.token : '';
  const workdir =
    typeof value.workdir === 'string' && value.workdir.trim().length > 0
      ? value.workdir
      : undefined;
  let ownerUserId: string | undefined;
  if (value.ownerUserId !== undefined) {
    if (typeof value.ownerUserId !== 'string') {
      throw new Error('Daemon ownerUserId must be a string');
    }
    const trimmedOwner = value.ownerUserId.trim();
    if (
      trimmedOwner.length === 0 ||
      trimmedOwner.length > MAX_DAEMON_USER_ID_LENGTH
    ) {
      throw new Error(
        `Daemon ownerUserId must be between 1 and ${MAX_DAEMON_USER_ID_LENGTH} characters`
      );
    }
    ownerUserId = trimmedOwner;
  }
  return {
    serverUrl,
    token,
    workdir,
    ...(ownerUserId !== undefined ? { ownerUserId } : {}),
  };
}

function parseSyncAccountUserIdArg(value: unknown): string | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error('Daemon account userId must be a string or null');
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_DAEMON_USER_ID_LENGTH) {
    throw new Error(
      `Daemon account userId must be at most ${MAX_DAEMON_USER_ID_LENGTH} characters`
    );
  }
  return trimmed.length > 0 ? trimmed : null;
}

let isDesktopDevMode = false;

function setupApplicationMenu(isDevMode: boolean, onQuit: () => void): void {
  isDesktopDevMode = isDevMode;
  const isMac = process.platform === 'darwin';
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }
  const viewSubmenu: MenuItemConstructorOptions[] = [
    {
      label: '重新加载',
      accelerator: 'CommandOrControl+R',
      click: () => {
        if (hubView && !hubView.webContents.isDestroyed()) {
          hubView.webContents.reload();
        }
      },
    },
    {
      label: '强制重新加载',
      accelerator: 'CommandOrControl+Shift+R',
      click: () => {
        if (hubView && !hubView.webContents.isDestroyed()) {
          hubView.webContents.reloadIgnoringCache();
        }
      },
    },
    { type: 'separator' },
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];

  if (isDevMode || process.env.CHATBOT_DESKTOP_DEVTOOLS === '1') {
    viewSubmenu.push(
      { type: 'separator' },
      {
        label: '切换开发者工具',
        accelerator:
          process.platform === 'darwin'
            ? 'Alt+Command+I'
            : 'Control+Shift+I',
        click: () => {
          if (hubView && !hubView.webContents.isDestroyed()) {
            hubView.webContents.toggleDevTools();
          }
        },
      }
    );
  }

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              {
                label: '退出 ChatBot',
                accelerator: 'Command+Q',
                click: () => onQuit(),
              },
            ],
          },
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: viewSubmenu,
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? [{ type: 'separator' as const }, { role: 'front' as const }]
          : [{ role: 'close' as const }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.setName('ChatBot');

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
}

function parseAgentActionRequestArg(
  raw: unknown
): DesktopWebViewAgentActionRequest {
  return parseAgentActionRequest(raw);
}

let mainWindow: BaseWindow | null = null;
let hubView: WebContentsView | null = null;
let zOrderController: WcvZOrderController | null = null;
let webViewRegistry: WebViewRegistry | null = null;
let guestDialogController: GuestDialogController | null = null;
let deviceChooserController: DeviceChooserController | null = null;
let downloadRouter: WebViewDownloadRouter | null = null;
let cleanupGuestSessionHandlers: (() => void) | null = null;
let cleanupHubRendererRecovery: (() => void) | null = null;
let guestFileChooserController: GuestFileChooserController | null = null;
let tabControlLockManager: TabControlLockManager | null = null;
let guestWebMcpController: GuestWebMcpController | null = null;
let sidebarBrowserAgent: SidebarBrowserAgentDriver | null = null;
let sidebarAgentBridgeServer: SidebarAgentBridgeHandle | null = null;
let registeredGuestPreload = false;
let trayController: DesktopTrayController | null = null;
let appUpdater: AppUpdaterController | null = null;
let staticServer: LocalProxyServerHandle | null = null;
let resolvedStartUrl: string | null = null;
let isQuitting = false;
let cleanupStarted = false;
let currentBadgeCount = 0;
const activeNotifications = new Set<Notification>();

function assertHubSender(event: IpcMainInvokeEvent): void {
  if (
    !hubView ||
    hubView.webContents.isDestroyed() ||
    event.sender !== hubView.webContents ||
    (event.senderFrame &&
      event.senderFrame !== hubView.webContents.mainFrame)
  ) {
    throw new Error('Unauthorized IPC sender');
  }
}

const daemonManager = new DaemonManager({
  resourcesPath: process.resourcesPath,
  workspaceRoot: resolveDevWorkspaceRoot(),
});

let cuaDriverManager: CuaDriverManager | null = null;

function syncDaemonExtraEnv(): void {
  const extra: Record<string, string> = {};
  if (sidebarAgentBridgeServer) {
    extra['CHATBOT_SIDEBAR_BROWSER_URL'] = sidebarAgentBridgeServer.url;
    extra['CHATBOT_SIDEBAR_BROWSER_TOKEN'] = sidebarAgentBridgeServer.token;
  }
  if (cuaDriverManager) {
    Object.assign(extra, cuaDriverManager.getDaemonEnvVars());
  }
  daemonManager.syncExtraEnv(extra);
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    !hubView ||
    hubView.webContents.isDestroyed()
  ) {
    return;
  }
  hubView.webContents.send(channel, payload);
}

function registerDesktopProtocolClient(): void {
  try {
    if (process.defaultApp) {
      if (process.argv.length >= 2) {
        app.setAsDefaultProtocolClient(CHATBOT_PROTOCOL, process.execPath, [
          path.resolve(process.argv[1]),
        ]);
      }
    } else {
      app.setAsDefaultProtocolClient(CHATBOT_PROTOCOL);
    }
  } catch (error) {
    console.warn(
      `[desktop] Failed to register ${CHATBOT_PROTOCOL}:// protocol handler:`,
      error
    );
  }
}

const deepLinkCoordinator = new DeepLinkCoordinator({
  initialArgv: process.argv,
  canDeliver: () =>
    Boolean(
      mainWindow &&
        !mainWindow.isDestroyed() &&
        hubView &&
        !hubView.webContents.isDestroyed()
    ),
  deliver: (url) => {
    sendToRenderer(IPC_CHANNELS.DEEP_LINK_RECEIVED, url);
  },
});

function deliverDeepLink(rawUrl: string): void {
  const result = deepLinkCoordinator.receive(rawUrl);
  if (!result.accepted) {
    return;
  }
  if (app.isReady()) {
    void openOrRecreateMainWindow();
  }
}

function broadcastWindowState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  const state: DesktopWindowState = {
    isFullscreen: mainWindow.isFullScreen(),
    isFocused:
      mainWindow.isVisible() &&
      !mainWindow.isMinimized() &&
      mainWindow.isFocused(),
    platform: resolveDesktopPlatform(),
  };
  sendToRenderer(IPC_CHANNELS.WINDOW_STATE_CHANGED, state);
}

function showAndFocusWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
  trayController?.update({ windowVisible: true });
}

function toggleMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    webViewRegistry?.hideAll();
    mainWindow.hide();
    trayController?.update({ windowVisible: false });
    return;
  }
  showAndFocusWindow();
}

function requestAppQuit(): void {
  isQuitting = true;
  app.quit();
}

function resolveAppIconPath(): string | undefined {
  const distIcon = path.join(__dirname, 'icon.png');
  if (fs.existsSync(distIcon)) {
    return distIcon;
  }
  const assetsIcon = path.resolve(__dirname, '../assets/icon.png');
  return fs.existsSync(assetsIcon) ? assetsIcon : undefined;
}

function createMainWindow(): BaseWindow {
  const isMac = process.platform === 'darwin';
  const appIconPath = resolveAppIconPath();
  if (isMac && appIconPath && app.dock && typeof app.dock.setIcon === 'function') {
    const dockIcon = nativeImage.createFromPath(appIconPath);
    if (!dockIcon.isEmpty()) {
      app.dock.setIcon(dockIcon);
    }
  }
  const win = new BaseWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: OPAQUE_SURFACE_COLOR,
    title: 'ChatBot',
    ...(appIconPath ? { icon: appIconPath } : {}),
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 18 },
        }
      : {
          autoHideMenuBar: true,
        }),
  });
  if (!isMac) {
    win.setMenuBarVisibility(false);
    win.removeMenu();
  }

  const clipLayer = new View();
  clipLayer.setBackgroundColor(OPAQUE_SURFACE_COLOR);

  const primaryHubView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      transparent: true,
    },
  });
  primaryHubView.setBackgroundColor(OPAQUE_SURFACE_COLOR);

  if (!isMac) {
    primaryHubView.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat) {
        return;
      }
      const key = input.key.toLowerCase();
      const hasCtrlOnly = input.control && !input.alt && !input.meta;

      if (hasCtrlOnly && key === 'r') {
        event.preventDefault();
        if (input.shift) {
          primaryHubView.webContents.reloadIgnoringCache();
        } else {
          primaryHubView.webContents.reload();
        }
        return;
      }
      if (hasCtrlOnly && !input.shift && key === '0') {
        event.preventDefault();
        primaryHubView.webContents.setZoomLevel(0);
        return;
      }
      if (hasCtrlOnly && (key === '=' || key === '+')) {
        event.preventDefault();
        const nextZoom = Math.min(5, primaryHubView.webContents.getZoomLevel() + 0.5);
        primaryHubView.webContents.setZoomLevel(nextZoom);
        return;
      }
      if (hasCtrlOnly && !input.shift && key === '-') {
        event.preventDefault();
        const nextZoom = Math.max(-5, primaryHubView.webContents.getZoomLevel() - 0.5);
        primaryHubView.webContents.setZoomLevel(nextZoom);
        return;
      }
      if (!input.control && !input.alt && !input.meta && !input.shift && input.key === 'F11') {
        event.preventDefault();
        if (!win.isDestroyed()) {
          win.setFullScreen(!win.isFullScreen());
        }
        return;
      }
      const allowDevTools =
        isDesktopDevMode || process.env.CHATBOT_DESKTOP_DEVTOOLS === '1';
      if (
        allowDevTools &&
        ((hasCtrlOnly && input.shift && key === 'i') ||
          (!input.control && !input.alt && !input.meta && !input.shift && input.key === 'F12'))
      ) {
        event.preventDefault();
        primaryHubView.webContents.toggleDevTools();
      }
    });
  }

  win.contentView.addChildView(clipLayer);
  win.contentView.addChildView(primaryHubView);

  const syncHubLayerBounds = (): void => {
    if (win.isDestroyed() || primaryHubView.webContents.isDestroyed()) {
      return;
    }
    const [width, height] = win.getContentSize();
    if (width <= 0 || height <= 0) {
      return;
    }
    const rect = { x: 0, y: 0, width, height };
    clipLayer.setBounds(rect);
    primaryHubView.setBounds(rect);
  };
  syncHubLayerBounds();
  win.on('resize', syncHubLayerBounds);
  win.contentView.on('bounds-changed', syncHubLayerBounds);

  Object.defineProperty(win, 'webContents', {
    get: () => primaryHubView.webContents,
    configurable: true,
  });

  hubView = primaryHubView;

  primaryHubView.webContents.on('will-navigate', (event, targetUrl) => {
    const allowedOrigin = resolvedStartUrl
      ? normalizeUrlOrigin(resolvedStartUrl)
      : null;
    const targetOrigin = normalizeUrlOrigin(targetUrl);
    if (!allowedOrigin || !targetOrigin || targetOrigin !== allowedOrigin) {
      event.preventDefault();
    }
  });

  primaryHubView.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalHttpUrl(url)) {
      // Never launch the system browser for relative links accidentally resolved
      // against the desktop app's own loopback static server origin.
      const trimmed = url.trim();
      let isAppStaticOrigin = false;
      try {
        const currentOrigin = new URL(
          primaryHubView.webContents.getURL()
        ).origin;
        const targetOrigin = new URL(trimmed).origin;
        isAppStaticOrigin =
          currentOrigin.startsWith('http://127.0.0.1:') &&
          targetOrigin === currentOrigin;
      } catch {
        isAppStaticOrigin = false;
      }
      if (!isAppStaticOrigin) {
        void shell.openExternal(trimmed);
      }
    }
    return { action: 'deny' };
  });

  const guestSession = session.fromPartition(WEBVIEW_PARTITION);
  if (
    !registeredGuestPreload &&
    typeof guestSession.registerPreloadScript === 'function'
  ) {
    registeredGuestPreload = true;
    try {
      guestSession.registerPreloadScript({
        type: 'frame',
        filePath: path.join(__dirname, 'webview-prompt-preload.cjs'),
      });
    } catch (error) {
      console.warn('[desktop] Failed to register guest prompt preload:', error);
    }
  }

  zOrderController = new WcvZOrderController({
    parentWindow: win,
    hubView: primaryHubView,
    clipView: clipLayer,
    onZOrderChange: (tabKey, zOrder) => {
      webViewRegistry?.handleZOrderChange(tabKey, zOrder);
    },
  });

  const resolveGuestById = (webContentsId: number) =>
    webViewRegistry?.getGuestSummaryByWebContentsId(webContentsId) ?? null;

  guestDialogController = new GuestDialogController({
    resolveGuestByWebContentsId: resolveGuestById,
    sendDialogRequest: (request) => {
      sendToRenderer(IPC_CHANNELS.WEBVIEW_DIALOG_REQUEST, request);
    },
    onPromptOpenChange: (tabKey, open) => {
      zOrderController?.setPromptOpen(tabKey, 'dialog', open);
    },
  });

  deviceChooserController = new DeviceChooserController({
    resolveGuestByWebContentsId: resolveGuestById,
    sendDeviceChooserEvent: (event) => {
      sendToRenderer(IPC_CHANNELS.WEBVIEW_DEVICE_CHOOSER_EVENT, event);
    },
    onChooserOpenChange: (tabKey, open) => {
      zOrderController?.setPromptOpen(tabKey, 'device', open);
    },
  });
  const cleanupDeviceChooserSession =
    deviceChooserController.configureSession(guestSession);

  guestSession.setPermissionCheckHandler(
    (_wc, permission, requestingOrigin) => {
      if (
        permission === 'hid' ||
        permission === 'usb' ||
        permission === 'serial'
      ) {
        return (
          isSafeExternalHttpUrl(requestingOrigin) &&
          !isProtectedAutomationUrl(requestingOrigin)
        );
      }
      return true;
    }
  );

  guestSession.setDevicePermissionHandler((details) => {
    if (
      !isSafeExternalHttpUrl(details.origin) ||
      isProtectedAutomationUrl(details.origin)
    ) {
      return false;
    }
    const deviceId =
      'portId' in details.device
        ? details.device.portId
        : details.device.deviceId;
    return (
      deviceChooserController?.hasDevicePermission(
        details.deviceType,
        details.origin,
        deviceId
      ) ?? false
    );
  });

  let fallbackDownloadsDir: string | undefined;
  let downloadSettingsPath: string | undefined;
  try {
    fallbackDownloadsDir = app.getPath('downloads');
    downloadSettingsPath = path.join(
      app.getPath('userData'),
      'browser-download-settings.json'
    );
  } catch {
    fallbackDownloadsDir = undefined;
    downloadSettingsPath = undefined;
  }

  downloadRouter = new WebViewDownloadRouter({
    defaultDownloadDir: fallbackDownloadsDir,
    settingsFilePath: downloadSettingsPath,
    resolveGuestByWebContentsId: resolveGuestById,
    promptSavePath: async (defaultPath) => {
      const targetWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const result = targetWin
        ? await dialog.showSaveDialog(targetWin, { defaultPath })
        : await dialog.showSaveDialog({ defaultPath });
      return result.canceled ? null : (result.filePath ?? null);
    },
    promptDownloadDir: async (currentDir) => {
      const targetWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const opts = {
        defaultPath: currentDir,
        properties: ['openDirectory' as const, 'createDirectory' as const],
      };
      const result = targetWin
        ? await dialog.showOpenDialog(targetWin, opts)
        : await dialog.showOpenDialog(opts);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    showItemInFolder: (savePath) => {
      shell.showItemInFolder(savePath);
      return true;
    },
    onDownloadStateChange: (item) => {
      sendToRenderer(IPC_CHANNELS.WEBVIEW_DOWNLOAD_STATE, item);
    },
  });
  const cleanupDownloadSession = downloadRouter.configureSession(guestSession);

  cleanupGuestSessionHandlers?.();
  cleanupGuestSessionHandlers = () => {
    cleanupDeviceChooserSession();
    cleanupDownloadSession();
    guestSession.setPermissionCheckHandler(null);
    guestSession.setDevicePermissionHandler(null);
  };

  guestFileChooserController = new GuestFileChooserController({
    isSuppressed: (tabKey) => webViewRegistry?.isTabSuppressed(tabKey) ?? false,
    openFileDialog: async ({ multiple }) => {
      const targetWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const properties: ('openFile' | 'multiSelections')[] = multiple
        ? ['openFile', 'multiSelections']
        : ['openFile'];
      const result = targetWin
        ? await dialog.showOpenDialog(targetWin, { properties })
        : await dialog.showOpenDialog({ properties });
      return result.canceled ? null : result.filePaths;
    },
    onUploadNotice: (notice) => {
      sendToRenderer(IPC_CHANNELS.WEBVIEW_UPLOAD_NOTICE, notice);
    },
  });

  tabControlLockManager = new TabControlLockManager({
    onLeaseReleased: (tabKey) => {
      zOrderController?.setAgentControlled(tabKey, false);
      sendToRenderer(IPC_CHANNELS.WEBVIEW_AGENT_STATE, {
        tabKey,
        active: false,
      });
    },
  });

  webViewRegistry = new WebViewRegistry({
    mainWindow: win,
    createView: () =>
      new WebContentsView({
        webPreferences: {
          partition: WEBVIEW_PARTITION,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          enableBlinkFeatures: 'WebMCP',
        },
      }),
    openExternal: (url) => shell.openExternal(url),
    copyText: (text) => {
      clipboard.writeText(text);
    },
    showContextMenu: (template, targetWindow) => {
      if (targetWindow.isDestroyed()) {
        return;
      }
      Menu.buildFromTemplate(template).popup({ window: targetWindow });
    },
    onStateChange: (state) => {
      sendToRenderer(IPC_CHANNELS.WEBVIEW_STATE_CHANGED, state);
    },
    onFoundInPage: (result) => {
      sendToRenderer(IPC_CHANNELS.WEBVIEW_FOUND_IN_PAGE, result);
    },
    onContextMenuAction: (action) => {
      sendToRenderer(IPC_CHANNELS.WEBVIEW_CONTEXT_MENU_ACTION, action);
    },
    onShortcutAction: (action) => {
      sendToRenderer(IPC_CHANNELS.WEBVIEW_SHORTCUT_ACTION, action);
    },
    onTabDestroyed: (tabKey) => {
      tabControlLockManager?.forceRelease(tabKey);
    },
    zOrderController,
    guestDialogController,
    deviceChooserController,
    guestFileChooserController,
  });

  guestWebMcpController = new GuestWebMcpController({
    lockManager: tabControlLockManager,
    resolveTabKeyByWebContentsId: (webContentsId) =>
      webViewRegistry?.getGuestSummaryByWebContentsId(webContentsId)?.tabKey ??
      null,
    setAgentControlled: (tabKey, active) => {
      zOrderController?.setAgentControlled(tabKey, active);
    },
    onAgentStateChange: (state) => {
      sendToRenderer(IPC_CHANNELS.WEBVIEW_AGENT_STATE, state);
    },
  });
  sidebarBrowserAgent = new SidebarBrowserAgentDriver({
    getTargetByTabKey: (tabKey) =>
      webViewRegistry?.getAgentTargetByTabKey(tabKey) ?? null,
    navigateTab: async (tabKey, url) => {
      if (!webViewRegistry) {
        return;
      }
      await webViewRegistry.navigate({ tabKey, url });
    },
    setAgentControlled: (tabKey, active) => {
      zOrderController?.setAgentControlled(tabKey, active);
    },
    onAgentStateChange: (state) => {
      sendToRenderer(IPC_CHANNELS.WEBVIEW_AGENT_STATE, state);
    },
    webMcpController: guestWebMcpController,
    lockManager: tabControlLockManager,
  });

  win.on('close', (event) => {
    if (!isQuitting && process.env.CHATBOT_DESKTOP_QUIT_ON_CLOSE !== '1') {
      event.preventDefault();
      webViewRegistry?.hideAll();
      win.hide();
      trayController?.update({ windowVisible: false });
    }
  });

  win.on('closed', () => {
    cleanupHubRendererRecovery?.();
    cleanupHubRendererRecovery = null;
    cleanupGuestSessionHandlers?.();
    cleanupGuestSessionHandlers = null;
    sidebarBrowserAgent?.dispose();
    sidebarBrowserAgent = null;
    guestWebMcpController?.dispose();
    guestWebMcpController = null;
    tabControlLockManager?.dispose();
    tabControlLockManager = null;
    guestDialogController?.dispose();
    guestDialogController = null;
    deviceChooserController?.dispose();
    deviceChooserController = null;
    downloadRouter?.dispose();
    downloadRouter = null;
    guestFileChooserController = null;
    webViewRegistry?.destroyAll();
    webViewRegistry = null;
    zOrderController?.dispose();
    zOrderController = null;
    deepLinkCoordinator.markRendererUnready();
    hubView = null;
    mainWindow = null;
  });

  win.on('show', () => {
    trayController?.update({ windowVisible: true });
    broadcastWindowState();
  });

  win.on('hide', () => {
    trayController?.update({ windowVisible: false });
    broadcastWindowState();
  });

  win.on('minimize', () => broadcastWindowState());
  win.on('restore', () => broadcastWindowState());
  win.on('enter-full-screen', () => broadcastWindowState());
  win.on('leave-full-screen', () => broadcastWindowState());
  win.on('focus', () => {
    broadcastWindowState();
    if (appUpdater && appUpdater.getState().checkedAt !== null) {
      void appUpdater.checkForUpdatesIfStale(FOCUS_UPDATE_CHECK_THROTTLE_MS);
    }
    if (cuaDriverManager) {
      void cuaDriverManager.refreshPermissions();
    }
  });
  win.on('blur', () => broadcastWindowState());
  primaryHubView.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      deepLinkCoordinator.markRendererUnready();
    }
  });
  cleanupHubRendererRecovery?.();
  cleanupHubRendererRecovery = installHubRendererRecovery(
    primaryHubView.webContents,
    {
      isQuitting: () => isQuitting,
      onRendererGone: () => {
        deepLinkCoordinator.markRendererUnready();
      },
    }
  );
  primaryHubView.webContents.on('did-finish-load', () => broadcastWindowState());

  return win;
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.GET_CAPABILITIES, (event) => {
    assertHubSender(event);
    const isFullscreen =
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.isFullScreen()
        : false;
    return buildCapabilities(isFullscreen);
  });

  ipcMain.handle(IPC_CHANNELS.DEEP_LINK_CONSUME_PENDING, (event) => {
    assertHubSender(event);
    return deepLinkCoordinator.consumePending();
  });

  ipcMain.handle(
    IPC_CHANNELS.SHOW_NOTIFICATION,
    (event, rawPayload: unknown): Promise<void> => {
      assertHubSender(event);
      if (!Notification.isSupported()) {
        return Promise.resolve();
      }
      const payload = parseNotificationArg(rawPayload);
      const notification = new Notification({
        title: payload.title,
        body: payload.body,
        ...(payload.subtitle ? { subtitle: payload.subtitle } : {}),
        ...(payload.silent !== undefined ? { silent: payload.silent } : {}),
      });
      const releaseNotification = (): void => {
        activeNotifications.delete(notification);
        notification.off('close', releaseNotification);
        notification.off('failed', releaseNotification);
      };
      notification.once('close', releaseNotification);
      notification.once('failed', releaseNotification);
      notification.on('click', () => {
        releaseNotification();
        showAndFocusWindow();
        if (payload.groupId) {
          sendToRenderer(IPC_CHANNELS.NOTIFICATION_CLICK, payload.groupId);
        }
      });
      return new Promise<void>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onShow = (): void => {
          settle();
        };
        const onFailed = (_evt: unknown, error: string): void => {
          releaseNotification();
          settle(new Error(error || '系统通知发送失败'));
        };
        const settle = (err?: Error): void => {
          if (settled) {
            return;
          }
          settled = true;
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
          notification.off('show', onShow);
          notification.off('failed', onFailed);
          if (err) {
            reject(err);
            return;
          }
          resolve();
        };
        timer = setTimeout(() => {
          settle();
        }, 1500);
        notification.once('show', onShow);
        notification.once('failed', onFailed);
        activeNotifications.add(notification);
        try {
          notification.show();
        } catch (error) {
          releaseNotification();
          settle(
            error instanceof Error
              ? error
              : new Error(String(error || '系统通知发送失败'))
          );
        }
      });
    }
  );

  ipcMain.handle(IPC_CHANNELS.SET_BADGE_COUNT, (event, rawCount: unknown) => {
    assertHubSender(event);
    const count =
      typeof rawCount === 'number' && Number.isFinite(rawCount)
        ? Math.max(0, Math.floor(rawCount))
        : 0;
    currentBadgeCount = count;
    if (typeof app.setBadgeCount === 'function') {
      app.setBadgeCount(count);
    }
    trayController?.update({ badgeCount: count });
  });

  ipcMain.handle(IPC_CHANNELS.COPY_TEXT, (event, rawText: unknown): boolean => {
    assertHubSender(event);
    if (typeof rawText !== 'string') {
      return false;
    }
    try {
      clipboard.writeText(rawText);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.OPEN_EXTERNAL,
    async (event, rawUrl: unknown): Promise<boolean> => {
      assertHubSender(event);
      if (typeof rawUrl !== 'string' || !isSafeExternalHttpUrl(rawUrl)) {
        return false;
      }
      try {
        await shell.openExternal(rawUrl.trim());
        return true;
      } catch {
        return false;
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.READ_LOCAL_FILE,
    async (
      event,
      rawFilePath: unknown
    ): Promise<DesktopLocalFileResult> => {
      assertHubSender(event);
      if (typeof rawFilePath !== 'string') {
        return {
          ok: false,
          path: '',
          name: '',
          mimeType: '',
          size: 0,
          error: '无效的本地文件路径',
        };
      }
      return readSafeLocalFile(rawFilePath);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.REQUEST_LOCAL_AGENT_CONSENT,
    async (event, rawAgentId: unknown): Promise<LocalAgentConsentResult> => {
      assertHubSender(event);
      const agentId =
        typeof rawAgentId === 'string' && rawAgentId.trim().length > 0
          ? rawAgentId.trim()
          : 'local-agent';
      const parentWin =
        mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const dialogOptions = {
        type: 'question' as const,
        buttons: ['允许', '拒绝'],
        defaultId: 0,
        cancelId: 1,
        title: '本地 Agent 授权确认',
        message: `允许 ChatBot 唤起本地 Agent（${agentId}）执行任务？`,
        detail: '该操作将通过本机 chatbot-daemon 在工作目录中执行本地代理命令。',
      };
      const result = parentWin
        ? await dialog.showMessageBox(parentWin, dialogOptions)
        : await dialog.showMessageBox(dialogOptions);
      if (result.response === 0) {
        return { granted: true };
      }
      return {
        granted: false,
        reason: '用户拒绝了本地 Agent 执行授权。',
      };
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_SHOW,
    async (event, rawOptions: unknown) => {
      assertHubSender(event);
      if (!webViewRegistry) {
        throw new Error('Desktop window is not ready');
      }
      if (!isObjectRecord(rawOptions) || typeof rawOptions.url !== 'string') {
        throw new Error('Invalid WebView show options');
      }
      const tabKey = parseNonEmptyStringArg(rawOptions.tabKey, 'WebView tabKey');
      const bounds = parseBoundsArg(rawOptions.bounds);
      return webViewRegistry.show({ tabKey, url: rawOptions.url, bounds });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_SET_BOUNDS,
    (event, rawOptions: unknown) => {
      assertHubSender(event);
      if (!isObjectRecord(rawOptions)) {
        throw new Error('Invalid WebView setBounds options');
      }
      const tabKey = parseNonEmptyStringArg(rawOptions.tabKey, 'WebView tabKey');
      const bounds = parseBoundsArg(rawOptions.bounds);
      webViewRegistry?.setBounds({ tabKey, bounds });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_SET_VISIBLE,
    (event, rawOptions: unknown) => {
      assertHubSender(event);
      if (
        !isObjectRecord(rawOptions) ||
        typeof rawOptions.visible !== 'boolean'
      ) {
        throw new Error('Invalid WebView setVisible options');
      }
      const tabKey = parseNonEmptyStringArg(rawOptions.tabKey, 'WebView tabKey');
      webViewRegistry?.setVisible({ tabKey, visible: rawOptions.visible });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_SET_OVERLAY_ACTIVE,
    (event, rawOptions: unknown) => {
      assertHubSender(event);
      if (
        !isObjectRecord(rawOptions) ||
        typeof rawOptions.overlayActive !== 'boolean'
      ) {
        throw new Error('Invalid WebView setOverlayActive options');
      }
      const tabKey = parseNonEmptyStringArg(rawOptions.tabKey, 'WebView tabKey');
      webViewRegistry?.setOverlayActive({
        tabKey,
        overlayActive: rawOptions.overlayActive,
      });
    }
  );

  ipcMain.handle(IPC_CHANNELS.WEBVIEW_HIDE_ALL, (event) => {
    assertHubSender(event);
    webViewRegistry?.hideAll();
  });

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_NAVIGATE,
    async (event, rawOptions: unknown) => {
      assertHubSender(event);
      if (!webViewRegistry) {
        throw new Error('Desktop window is not ready');
      }
      if (!isObjectRecord(rawOptions) || typeof rawOptions.url !== 'string') {
        throw new Error('Invalid WebView navigate options');
      }
      const tabKey = parseNonEmptyStringArg(rawOptions.tabKey, 'WebView tabKey');
      return webViewRegistry.navigate({ tabKey, url: rawOptions.url });
    }
  );

  ipcMain.handle(IPC_CHANNELS.WEBVIEW_GO_BACK, (event, rawTabKey: unknown) => {
    assertHubSender(event);
    const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
    webViewRegistry?.goBack(tabKey);
  });

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_GO_FORWARD,
    (event, rawTabKey: unknown) => {
      assertHubSender(event);
      const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
      webViewRegistry?.goForward(tabKey);
    }
  );

  ipcMain.handle(IPC_CHANNELS.WEBVIEW_RELOAD, (event, rawTabKey: unknown) => {
    assertHubSender(event);
    const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
    webViewRegistry?.reload(tabKey);
  });

  ipcMain.handle(IPC_CHANNELS.WEBVIEW_DESTROY, (event, rawTabKey: unknown) => {
    assertHubSender(event);
    const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
    tabControlLockManager?.forceRelease(tabKey);
    webViewRegistry?.destroy(tabKey);
  });

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_DESTROY_SCOPE,
    (event, rawScopeId: unknown) => {
      assertHubSender(event);
      const scopeId = parseNonEmptyStringArg(rawScopeId, 'WebView scopeId');
      tabControlLockManager?.forceReleaseScope(scopeId);
      webViewRegistry?.destroyScope(scopeId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_FIND_IN_PAGE,
    (event, rawOptions: unknown): number => {
      assertHubSender(event);
      if (!isObjectRecord(rawOptions) || typeof rawOptions.text !== 'string') {
        throw new Error('Invalid WebView findInPage options');
      }
      if (
        rawOptions.forward !== undefined &&
        typeof rawOptions.forward !== 'boolean'
      ) {
        throw new Error('WebView findInPage forward option must be a boolean');
      }
      if (
        rawOptions.findNext !== undefined &&
        typeof rawOptions.findNext !== 'boolean'
      ) {
        throw new Error('WebView findInPage findNext option must be a boolean');
      }
      const tabKey = parseNonEmptyStringArg(rawOptions.tabKey, 'WebView tabKey');
      return (
        webViewRegistry?.findInPage({
          tabKey,
          text: rawOptions.text,
          forward: rawOptions.forward,
          findNext: rawOptions.findNext,
        }) ?? 0
      );
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_STOP_FIND_IN_PAGE,
    (event, rawTabKey: unknown) => {
      assertHubSender(event);
      const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
      webViewRegistry?.stopFindInPage(tabKey);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_CAPTURE_PAGE,
    async (event, rawTabKey: unknown) => {
      assertHubSender(event);
      if (!webViewRegistry) {
        throw new Error('Desktop window is not ready');
      }
      const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
      return webViewRegistry.capturePage(tabKey);
    }
  );

  ipcMain.on(IPC_CHANNELS.WEBVIEW_DIALOG_SYNC, (event, rawPayload: unknown) => {
    if (!guestDialogController) {
      event.returnValue = { accepted: false, value: null };
      return;
    }
    guestDialogController.handleSyncIpc(event, rawPayload);
  });

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_DIALOG_RESPOND,
    (event, rawResponse: unknown) => {
      assertHubSender(event);
      if (
        !isObjectRecord(rawResponse) ||
        typeof rawResponse.requestId !== 'string' ||
        typeof rawResponse.accepted !== 'boolean'
      ) {
        throw new Error('Invalid WebView dialog response payload');
      }
      guestDialogController?.respond({
        requestId: rawResponse.requestId,
        accepted: rawResponse.accepted,
        promptValue:
          typeof rawResponse.promptValue === 'string'
            ? rawResponse.promptValue
            : null,
      });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_DEVICE_CHOOSER_RESPOND,
    (event, rawResponse: unknown) => {
      assertHubSender(event);
      if (
        !isObjectRecord(rawResponse) ||
        typeof rawResponse.requestId !== 'string'
      ) {
        throw new Error('Invalid WebView device chooser response payload');
      }
      deviceChooserController?.respond({
        requestId: rawResponse.requestId,
        deviceId:
          typeof rawResponse.deviceId === 'string'
            ? rawResponse.deviceId
            : null,
      });
    }
  );

  ipcMain.handle(IPC_CHANNELS.WEBVIEW_DOWNLOAD_GET_DIR, (event) => {
    assertHubSender(event);
    return downloadRouter?.getDownloadDir() ?? '';
  });

  ipcMain.handle(IPC_CHANNELS.WEBVIEW_DOWNLOAD_CHOOSE_DIR, async (event) => {
    assertHubSender(event);
    return (await downloadRouter?.chooseDownloadDir()) ?? null;
  });

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_DOWNLOAD_RESPOND,
    async (event, rawResponse: unknown) => {
      assertHubSender(event);
      if (
        !isObjectRecord(rawResponse) ||
        typeof rawResponse.downloadId !== 'string' ||
        (rawResponse.action !== 'allow' &&
          rawResponse.action !== 'save-as' &&
          rawResponse.action !== 'cancel')
      ) {
        throw new Error('Invalid WebView download response payload');
      }
      await downloadRouter?.respond({
        downloadId: rawResponse.downloadId,
        action: rawResponse.action,
      });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_DOWNLOAD_SHOW_ITEM,
    (event, rawSavePath: unknown): boolean => {
      assertHubSender(event);
      if (typeof rawSavePath !== 'string') {
        return false;
      }
      return downloadRouter?.showDownloadedItem(rawSavePath) ?? false;
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_AGENT_EXECUTE,
    async (event, rawRequest: unknown) => {
      assertHubSender(event);
      const request = parseAgentActionRequestArg(rawRequest);
      if (!sidebarBrowserAgent) {
        return {
          ok: false,
          tabKey: request.tabKey,
          errorCode: 'NOT_READY',
          error: 'Sidebar browser agent driver is not ready.',
        };
      }
      return sidebarBrowserAgent.execute(request);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_AGENT_TAKEOVER,
    (event, rawTabKey: unknown) => {
      assertHubSender(event);
      const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
      sidebarBrowserAgent?.takeOverControl(tabKey);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_AGENT_RELEASE,
    (event, rawOptions: unknown) => {
      assertHubSender(event);
      if (!isObjectRecord(rawOptions)) {
        throw new Error('Invalid WebView agent release options');
      }
      const tabKey = parseNonEmptyStringArg(
        rawOptions.tabKey,
        'WebView tabKey'
      );
      const agentId =
        typeof rawOptions.agentId === 'string' &&
        rawOptions.agentId.trim().length > 0
          ? rawOptions.agentId.trim()
          : undefined;
      sidebarBrowserAgent?.releaseControl(tabKey, agentId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_WEBMCP_LIST,
    async (event, rawOptions: unknown) => {
      assertHubSender(event);
      if (!isObjectRecord(rawOptions)) {
        throw new Error('Invalid WebMCP list options');
      }
      const tabKey = parseNonEmptyStringArg(rawOptions.tabKey, 'WebView tabKey');
      const target = webViewRegistry?.getAgentTargetByTabKey(tabKey);
      if (!target || !guestWebMcpController) {
        return {
          ok: false,
          nativeAvailable: false,
          tools: [],
          errorCode: 'TAB_NOT_FOUND',
          error: 'Sidebar browser tab not found.',
        };
      }
      return guestWebMcpController.listTools(target.view.webContents);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_WEBMCP_CALL,
    async (event, rawOptions: unknown) => {
      assertHubSender(event);
      if (
        !isObjectRecord(rawOptions) ||
        typeof rawOptions.name !== 'string' ||
        typeof rawOptions.argsJson !== 'string'
      ) {
        throw new Error('Invalid WebMCP call options');
      }
      const tabKey = parseNonEmptyStringArg(rawOptions.tabKey, 'WebView tabKey');
      const target = webViewRegistry?.getAgentTargetByTabKey(tabKey);
      if (!target || !guestWebMcpController) {
        return {
          ok: false,
          errorCode: 'TAB_NOT_FOUND',
          error: 'Sidebar browser tab not found.',
        };
      }
      return guestWebMcpController.callTool(target.view.webContents, {
        tabKey,
        name: rawOptions.name,
        argsJson: rawOptions.argsJson,
        timeoutMs:
          typeof rawOptions.timeoutMs === 'number' &&
          Number.isFinite(rawOptions.timeoutMs)
            ? rawOptions.timeoutMs
            : undefined,
        agentId:
          typeof rawOptions.agentId === 'string'
            ? rawOptions.agentId
            : undefined,
        agentName:
          typeof rawOptions.agentName === 'string'
            ? rawOptions.agentName
            : undefined,
      });
    }
  );

  ipcMain.handle(IPC_CHANNELS.DAEMON_GET_STATUS, (event) => {
    assertHubSender(event);
    return daemonManager.getStatus();
  });

  ipcMain.handle(
    IPC_CHANNELS.DAEMON_CONFIGURE_AND_START,
    (event, rawOptions: unknown) => {
      assertHubSender(event);
      const parsed = parseConfigureDaemonArg(rawOptions);
      const staticOrigin = staticServer
        ? normalizeUrlOrigin(staticServer.url)
        : null;
      const requestedOrigin = normalizeUrlOrigin(parsed.serverUrl);
      const normalizedOptions =
        staticOrigin && requestedOrigin && requestedOrigin === staticOrigin
          ? { ...parsed, serverUrl: resolveBackendOrigin() }
          : parsed;
      return daemonManager.configureAndStart(normalizedOptions);
    }
  );

  ipcMain.handle(IPC_CHANNELS.DAEMON_START, (event, rawOptions: unknown) => {
    assertHubSender(event);
    const workdir =
      isObjectRecord(rawOptions) && typeof rawOptions.workdir === 'string'
        ? rawOptions.workdir
        : undefined;
    return daemonManager.start(workdir ? { workdir } : undefined);
  });

  ipcMain.handle(IPC_CHANNELS.DAEMON_STOP, (event) => {
    assertHubSender(event);
    return daemonManager.stop();
  });

  ipcMain.handle(IPC_CHANNELS.DAEMON_RESTART, (event) => {
    assertHubSender(event);
    return daemonManager.restart();
  });

  ipcMain.handle(IPC_CHANNELS.DAEMON_PROBE, (event) => {
    assertHubSender(event);
    return daemonManager.probe();
  });

  ipcMain.handle(
    IPC_CHANNELS.DAEMON_SYNC_ACCOUNT,
    (event, rawUserId: unknown) => {
      assertHubSender(event);
      return daemonManager.syncAccount(parseSyncAccountUserIdArg(rawUserId));
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.DAEMON_SELECT_WORKDIR,
    async (event): Promise<SelectDaemonWorkdirResult> => {
      assertHubSender(event);
      const targetWin =
        mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const dialogOptions = {
        title: '选择 Agent 工作目录',
        defaultPath: daemonManager.getSnapshot().workdir,
        properties: ['openDirectory' as const, 'createDirectory' as const],
      };
      const selection = targetWin
        ? await dialog.showOpenDialog(targetWin, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (selection.canceled || selection.filePaths.length === 0) {
        return { canceled: true, workdir: null };
      }
      const result = await daemonManager.setWorkdir(selection.filePaths[0]);
      return {
        canceled: false,
        workdir: result.ok ? result.status.workdir : null,
        ...(result.error ? { error: result.error } : {}),
        status: result.status,
      };
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.DAEMON_PICK_WORKDIR,
    async (
      event,
      rawDefaultPath?: unknown
    ): Promise<SelectDaemonWorkdirResult> => {
      assertHubSender(event);
      const trimmedDefaultPath =
        typeof rawDefaultPath === 'string' ? rawDefaultPath.trim() : '';
      const defaultPath =
        trimmedDefaultPath.length > 0 &&
        trimmedDefaultPath.length <= 1024 &&
        !trimmedDefaultPath.includes('\0')
          ? trimmedDefaultPath
          : daemonManager.getSnapshot().workdir;
      const targetWin =
        mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const dialogOptions = {
        title: '选择任务执行目录',
        defaultPath,
        properties: ['openDirectory' as const, 'createDirectory' as const],
      };
      const selection = targetWin
        ? await dialog.showOpenDialog(targetWin, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (selection.canceled || selection.filePaths.length === 0) {
        return { canceled: true, workdir: null };
      }
      const chosenPath = selection.filePaths[0];
      const validation = validateSafeDaemonWorkdir(
        chosenPath,
        os.homedir(),
        process.platform
      );
      if (!validation.valid) {
        return {
          canceled: false,
          workdir: null,
          ...(validation.error ? { error: validation.error } : {}),
        };
      }
      return {
        canceled: false,
        workdir: validation.resolvedPath ?? chosenPath,
      };
    }
  );

  ipcMain.handle(IPC_CHANNELS.UPDATER_GET_STATE, (event) => {
    assertHubSender(event);
    if (!appUpdater) {
      throw new Error('App updater is not initialized');
    }
    return appUpdater.getState();
  });

  ipcMain.handle(IPC_CHANNELS.UPDATER_CHECK, (event) => {
    assertHubSender(event);
    if (!appUpdater) {
      throw new Error('App updater is not initialized');
    }
    return appUpdater.checkForUpdates();
  });

  ipcMain.handle(IPC_CHANNELS.UPDATER_DOWNLOAD, (event) => {
    assertHubSender(event);
    if (!appUpdater) {
      throw new Error('App updater is not initialized');
    }
    return appUpdater.downloadUpdate();
  });

  ipcMain.handle(IPC_CHANNELS.UPDATER_INSTALL, (event) => {
    assertHubSender(event);
    if (!appUpdater) {
      throw new Error('App updater is not initialized');
    }
    return appUpdater.installUpdate();
  });

  ipcMain.handle(IPC_CHANNELS.CUA_DRIVER_GET_STATUS, (event) => {
    assertHubSender(event);
    if (!cuaDriverManager) {
      throw new Error('桌面操控服务尚未初始化');
    }
    return cuaDriverManager.getStatus();
  });

  ipcMain.handle(
    IPC_CHANNELS.CUA_DRIVER_SET_ENABLED,
    async (event, rawEnabled: unknown) => {
      assertHubSender(event);
      if (!cuaDriverManager) {
        throw new Error('桌面操控服务尚未初始化');
      }
      const nextEnabled = Boolean(rawEnabled);
      const nextStatus = await cuaDriverManager.setEnabled(nextEnabled);
      syncDaemonExtraEnv();
      return nextStatus;
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.CUA_DRIVER_OPEN_PERMISSIONS,
    (event, rawKind: unknown) => {
      assertHubSender(event);
      if (!cuaDriverManager) {
        throw new Error('桌面操控服务尚未初始化');
      }
      const kind: CuaDriverPermissionKind =
        rawKind === 'screen' ? 'screen' : 'accessibility';
      return cuaDriverManager.openPermissions(kind);
    }
  );

  ipcMain.handle(IPC_CHANNELS.CUA_DRIVER_REFRESH_PERMISSIONS, (event) => {
    assertHubSender(event);
    if (!cuaDriverManager) {
      throw new Error('桌面操控服务尚未初始化');
    }
    return cuaDriverManager.refreshPermissions();
  });
}

async function resolveStartUrl(): Promise<{
  readonly url: string;
  readonly isDevMode: boolean;
}> {
  const devUrl = process.env.CHATBOT_DESKTOP_URL?.trim();
  if (devUrl && isSafeExternalHttpUrl(devUrl)) {
    return { url: devUrl, isDevMode: true };
  }

  staticServer = await startLocalProxyServer({
    staticDir: resolveWebDistDir(),
    backendOrigin: resolveBackendOrigin(),
  });
  return { url: staticServer.url, isDevMode: false };
}

async function openOrRecreateMainWindow(): Promise<void> {
  if (!resolvedStartUrl) {
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed() || !hubView) {
    mainWindow = createMainWindow();
    if (hubView) {
      await hubView.webContents.loadURL(resolvedStartUrl);
    }
    trayController?.update({ windowVisible: true });
    return;
  }
  showAndFocusWindow();
}

async function bootstrap(): Promise<void> {
  appUpdater = createAppUpdater({
    fallbackVersion: app.getVersion(),
    endpointUrl: resolveUpdateEndpointUrl(process.env, resolveBackendOrigin()),
    downloadsDir: path.join(app.getPath('userData'), 'updates'),
    fetchFn: (input, init) => net.fetch(input as Parameters<typeof net.fetch>[0], init),
    installDownloadedFileFn: (filePath) =>
      installMacDmgAndRelaunch({
        dmgPath: filePath,
        execPath: process.execPath,
        resourcesPath: process.resourcesPath,
        isPackaged: app.isPackaged,
        pid: process.pid,
        requestQuit: requestAppQuit,
      }),
    openPathFn: (filePath) => shell.openPath(filePath),
    showItemInFolderFn: (filePath) => {
      shell.showItemInFolder(filePath);
    },
    openExternalFn: async (url) => {
      await shell.openExternal(url);
    },
    beforeInstall: async () => {
      await Promise.race([
        Promise.allSettled([
          daemonManager.stop(),
          cuaDriverManager?.stop(),
        ]),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 8_000);
          timer.unref?.();
        }),
      ]);
    },
    onBeforeInstallQuit: () => {
      setTimeout(() => requestAppQuit(), 350);
    },
    onStateChange: (state) => {
      sendToRenderer(IPC_CHANNELS.UPDATER_STATE_CHANGED, state);
    },
  });

  registerIpcHandlers();

  const { url, isDevMode } = await resolveStartUrl();
  resolvedStartUrl = url;
  setupApplicationMenu(isDevMode, requestAppQuit);

  mainWindow = createMainWindow();

  sidebarAgentBridgeServer = await startSidebarAgentBridgeServer({
    listTabs: () =>
      (webViewRegistry?.listTabSummaries() ?? []).map((tab) => {
        const lease = tabControlLockManager?.getLease(tab.tabKey) ?? null;
        return {
          ...tab,
          ...(lease
            ? {
                lockedByAgentId: lease.agentId,
                ...(lease.agentName
                  ? { lockedByAgentName: lease.agentName }
                  : {}),
                lockBusy: lease.busy,
              }
            : {
                lockBusy: false,
              }),
        };
      }),
    openTab: async ({ scopeId, url, background, agentId, agentName }) => {
      if (!webViewRegistry) {
        throw new Error('Desktop window is not ready.');
      }
      const opened = await webViewRegistry.openAgentTab({
        scopeId,
        url,
        background,
      });
      tabControlLockManager?.reserveIdle({
        tabKey: opened.tabKey,
        agentId,
        agentName,
      });
      const tabOpenedEvent: DesktopWebViewAgentTabOpenedEvent = {
        scopeId: opened.scopeId,
        tabId: opened.tabId,
        tabKey: opened.tabKey,
        url: opened.url,
        title: opened.title,
        background: opened.background,
        ...(agentId?.trim() ? { agentId: agentId.trim() } : {}),
        ...(agentName?.trim() ? { agentName: agentName.trim() } : {}),
      };
      sendToRenderer(IPC_CHANNELS.WEBVIEW_AGENT_TAB_OPENED, tabOpenedEvent);
      return {
        scopeId: opened.scopeId,
        tabId: opened.tabId,
        tabKey: opened.tabKey,
        url: opened.url,
        title: opened.title,
      };
    },
    executeAction: async (request) =>
      sidebarBrowserAgent
        ? sidebarBrowserAgent.execute(request)
        : {
            ok: false,
            tabKey: request.tabKey,
            errorCode: 'NOT_READY',
            error: 'Sidebar browser agent is not ready.',
          },
    takeOver: (tabKey) => {
      sidebarBrowserAgent?.takeOverControl(tabKey);
    },
    releaseControl: ({ tabKey, agentId }) => {
      sidebarBrowserAgent?.releaseControl(tabKey, agentId);
    },
    listWebMcpTools: async (tabKey) => {
      const target = webViewRegistry?.getAgentTargetByTabKey(tabKey);
      if (!target || !guestWebMcpController) {
        return {
          ok: false,
          nativeAvailable: false,
          tools: [],
          errorCode: 'TAB_NOT_FOUND',
          error: 'Sidebar browser tab not found.',
        };
      }
      return guestWebMcpController.listTools(target.view.webContents);
    },
    callWebMcpTool: async ({
      tabKey,
      name,
      argsJson,
      timeoutMs,
      agentId,
      agentName,
    }) => {
      const target = webViewRegistry?.getAgentTargetByTabKey(tabKey);
      if (!target || !guestWebMcpController) {
        return {
          ok: false,
          errorCode: 'TAB_NOT_FOUND',
          error: 'Sidebar browser tab not found.',
        };
      }
      return guestWebMcpController.callTool(target.view.webContents, {
        tabKey,
        name,
        argsJson,
        timeoutMs,
        agentId,
        agentName,
      });
    },
  });

  cuaDriverManager = new CuaDriverManager({
    userDataDir: app.getPath('userData'),
    resourcesPath: process.resourcesPath,
    devWorkspaceRoot: resolveDevWorkspaceRoot(),
    checkPermissions: () => {
      if (process.platform !== 'darwin') {
        return {
          accessibility: true,
          screenRecording: true,
          platformNeedsGrant: false,
        };
      }
      let accessibility = false;
      let screenRecording = false;
      try {
        accessibility = systemPreferences.isTrustedAccessibilityClient(false);
      } catch {
        accessibility = false;
      }
      try {
        screenRecording =
          systemPreferences.getMediaAccessStatus('screen') === 'granted';
      } catch {
        screenRecording = false;
      }
      return {
        accessibility,
        screenRecording,
        platformNeedsGrant: true,
      };
    },
    openPermissions: async (kind) => {
      if (process.platform !== 'darwin') {
        return;
      }
      if (kind === 'accessibility') {
        try {
          systemPreferences.isTrustedAccessibilityClient(true);
        } catch {
          // Ignore prompt errors; fall through to System Settings URL.
        }
        await shell.openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
        );
      } else {
        await desktopCapturer
          .getSources({
            types: ['screen'],
            thumbnailSize: { width: 1, height: 1 },
          })
          .catch(() => undefined);
        await shell.openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
        );
      }
    },
  });

  cuaDriverManager.onStatusChange((status) => {
    syncDaemonExtraEnv();
    sendToRenderer(IPC_CHANNELS.CUA_DRIVER_STATUS_CHANGED, status);
  });

  syncDaemonExtraEnv();
  void cuaDriverManager.prepareOnBoot();

  trayController = createDesktopTray(
    {
      windowVisible: true,
      badgeCount: currentBadgeCount,
      daemonStatus: daemonManager.getSnapshot(),
    },
    {
      onToggleWindow: toggleMainWindow,
      onStartDaemon: () => {
        void daemonManager.start();
      },
      onRestartDaemon: () => {
        void daemonManager.restart();
      },
      onStopDaemon: () => {
        void daemonManager.stop();
      },
      onQuit: requestAppQuit,
    }
  );

  daemonManager.onStatusChange((status) => {
    trayController?.update({ daemonStatus: status });
    sendToRenderer(IPC_CHANNELS.DAEMON_STATUS_CHANGED, status);
  });

  await hubView?.webContents.loadURL(url);
  appUpdater?.startScheduledChecks();
  void daemonManager.prepareOnBoot();
}

if (singleInstanceLock) {
  registerDesktopProtocolClient();

  app.on('open-url', (event, url) => {
    event.preventDefault();
    deliverDeepLink(url);
  });

  app.on('second-instance', (_event, argv) => {
    const deepLink = extractDeepLinkFromArgv(argv);
    if (deepLink) {
      deliverDeepLink(deepLink);
    } else {
      void openOrRecreateMainWindow();
    }
  });

  app.on('activate', () => {
    void openOrRecreateMainWindow();
  });

  app.on('window-all-closed', () => {
    if (isQuitting || process.env.CHATBOT_DESKTOP_QUIT_ON_CLOSE === '1') {
      app.quit();
    }
  });

  const runShutdownCleanup = (exitCode = 0): void => {
    isQuitting = true;
    if (cleanupStarted) {
      return;
    }
    cleanupStarted = true;

    void (async () => {
      const hardExitTimer = setTimeout(() => {
        app.exit(exitCode);
      }, 6_000);
      hardExitTimer.unref?.();

      try {
        cleanupHubRendererRecovery?.();
        cleanupHubRendererRecovery = null;
        cleanupGuestSessionHandlers?.();
        cleanupGuestSessionHandlers = null;
        sidebarBrowserAgent?.dispose();
        sidebarBrowserAgent = null;
        guestWebMcpController?.dispose();
        guestWebMcpController = null;
        tabControlLockManager?.dispose();
        tabControlLockManager = null;
        guestDialogController?.dispose();
        guestDialogController = null;
        deviceChooserController?.dispose();
        deviceChooserController = null;
        downloadRouter?.dispose();
        downloadRouter = null;
        guestFileChooserController = null;
        webViewRegistry?.destroyAll();
        webViewRegistry = null;
        zOrderController?.dispose();
        zOrderController = null;
        trayController?.destroy();
        trayController = null;
        appUpdater?.stop();
        appUpdater = null;
        await Promise.allSettled([
          sidebarAgentBridgeServer?.close(),
          cuaDriverManager?.dispose(),
          daemonManager.dispose(),
          staticServer?.close(),
        ]);
      } catch (error) {
        console.error('[desktop] Error during shutdown cleanup:', error);
      } finally {
        clearTimeout(hardExitTimer);
        cuaDriverManager = null;
        sidebarAgentBridgeServer = null;
        staticServer = null;
        app.exit(exitCode);
      }
    })();
  };

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (cleanupStarted) {
      return;
    }
    event.preventDefault();
    runShutdownCleanup(0);
  });

  process.on('SIGINT', () => {
    runShutdownCleanup(0);
  });

  process.on('SIGTERM', () => {
    runShutdownCleanup(0);
  });

  void app.whenReady().then(() => bootstrap());
}
