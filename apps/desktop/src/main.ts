import fs from 'node:fs';
import path from 'node:path';
import {
  isSafeExternalHttpUrl,
  type ConfigureDaemonOptions,
  type DesktopCapabilities,
  type DesktopNotificationPayload,
  type DesktopPlatform,
  type DesktopWebViewBounds,
  type DesktopWindowState,
  type LocalAgentConsentResult,
} from '@chatbot/shared-util-desktop';
import {
  BrowserWindow,
  Menu,
  Notification,
  WebContentsView,
  app,
  clipboard,
  dialog,
  ipcMain,
  shell,
  type MenuItemConstructorOptions,
} from 'electron';
import { DaemonManager } from './daemon-manager';
import { IPC_CHANNELS } from './ipc-channels';
import {
  startLocalProxyServer,
  type LocalProxyServerHandle,
} from './static-server';
import { createDesktopTray, type DesktopTrayController } from './tray';
import { WEBVIEW_PARTITION, WebViewRegistry } from './webview-controller';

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
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number'
  ) {
    throw new Error('WebView bounds coordinates must be numbers');
  }
  return { x, y, width, height };
}

function parseNotificationArg(value: unknown): DesktopNotificationPayload {
  if (!isObjectRecord(value)) {
    return { title: 'Pachat', body: '' };
  }
  const title = typeof value.title === 'string' ? value.title : 'Pachat';
  const body = typeof value.body === 'string' ? value.body : '';
  const groupId =
    typeof value.groupId === 'string' && value.groupId.length > 0
      ? value.groupId
      : undefined;
  return { title, body, groupId };
}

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
  return { serverUrl, token, workdir };
}

function setupApplicationMenu(isDevMode: boolean, onQuit: () => void): void {
  const isMac = process.platform === 'darwin';
  const viewSubmenu: MenuItemConstructorOptions[] = [
    { role: 'reload' },
    { role: 'forceReload' },
    { type: 'separator' },
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];

  if (isDevMode || process.env.PACHAT_DESKTOP_DEVTOOLS === '1') {
    viewSubmenu.push({ type: 'separator' }, { role: 'toggleDevTools' });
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
                label: '退出 Pachat',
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

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let webViewRegistry: WebViewRegistry | null = null;
let trayController: DesktopTrayController | null = null;
let staticServer: LocalProxyServerHandle | null = null;
let resolvedStartUrl: string | null = null;
let isQuitting = false;
let cleanupStarted = false;
let currentBadgeCount = 0;

const daemonManager = new DaemonManager({
  resourcesPath: process.resourcesPath,
  workspaceRoot: resolveWorkspaceRoot(),
});

function sendToRenderer(channel: string, payload: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send(channel, payload);
}

function broadcastWindowState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  const state: DesktopWindowState = {
    isFullscreen: mainWindow.isFullScreen(),
    isFocused: mainWindow.isFocused(),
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

function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#ffffff',
    title: 'Pachat',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 18 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalHttpUrl(url)) {
      void shell.openExternal(url.trim());
    }
    return { action: 'deny' };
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
  });

  win.on('close', (event) => {
    if (!isQuitting && process.env.PACHAT_DESKTOP_QUIT_ON_CLOSE !== '1') {
      event.preventDefault();
      webViewRegistry?.hideAll();
      win.hide();
      trayController?.update({ windowVisible: false });
    }
  });

  win.on('closed', () => {
    webViewRegistry?.destroyAll();
    webViewRegistry = null;
    mainWindow = null;
  });

  win.on('show', () => {
    trayController?.update({ windowVisible: true });
    broadcastWindowState();
  });

  win.on('hide', () => {
    trayController?.update({ windowVisible: false });
  });

  win.on('enter-full-screen', () => broadcastWindowState());
  win.on('leave-full-screen', () => broadcastWindowState());
  win.on('focus', () => broadcastWindowState());
  win.on('blur', () => broadcastWindowState());
  win.webContents.on('did-finish-load', () => broadcastWindowState());

  return win;
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.GET_CAPABILITIES, () => {
    const isFullscreen =
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.isFullScreen()
        : false;
    return buildCapabilities(isFullscreen);
  });

  ipcMain.handle(IPC_CHANNELS.SHOW_NOTIFICATION, (_event, rawPayload: unknown) => {
    if (!Notification.isSupported()) {
      return;
    }
    const payload = parseNotificationArg(rawPayload);
    const notification = new Notification({
      title: payload.title,
      body: payload.body,
    });
    notification.on('click', () => {
      showAndFocusWindow();
      if (payload.groupId) {
        sendToRenderer(IPC_CHANNELS.NOTIFICATION_CLICK, payload.groupId);
      }
    });
    notification.show();
  });

  ipcMain.handle(IPC_CHANNELS.SET_BADGE_COUNT, (_event, rawCount: unknown) => {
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

  ipcMain.handle(IPC_CHANNELS.COPY_TEXT, (_event, rawText: unknown): boolean => {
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
    async (_event, rawUrl: unknown): Promise<boolean> => {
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
    IPC_CHANNELS.REQUEST_LOCAL_AGENT_CONSENT,
    async (_event, rawAgentId: unknown): Promise<LocalAgentConsentResult> => {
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
        message: `允许 Pachat 唤起本地 Agent（${agentId}）执行任务？`,
        detail: '该操作将通过本机 pachat-daemon 在工作目录中执行本地代理命令。',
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
    async (_event, rawOptions: unknown) => {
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
    (_event, rawOptions: unknown) => {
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
    (_event, rawOptions: unknown) => {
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

  ipcMain.handle(IPC_CHANNELS.WEBVIEW_HIDE_ALL, () => {
    webViewRegistry?.hideAll();
  });

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_NAVIGATE,
    async (_event, rawOptions: unknown) => {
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

  ipcMain.handle(IPC_CHANNELS.WEBVIEW_GO_BACK, (_event, rawTabKey: unknown) => {
    const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
    webViewRegistry?.goBack(tabKey);
  });

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_GO_FORWARD,
    (_event, rawTabKey: unknown) => {
      const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
      webViewRegistry?.goForward(tabKey);
    }
  );

  ipcMain.handle(IPC_CHANNELS.WEBVIEW_RELOAD, (_event, rawTabKey: unknown) => {
    const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
    webViewRegistry?.reload(tabKey);
  });

  ipcMain.handle(IPC_CHANNELS.WEBVIEW_DESTROY, (_event, rawTabKey: unknown) => {
    const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
    webViewRegistry?.destroy(tabKey);
  });

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_DESTROY_SCOPE,
    (_event, rawScopeId: unknown) => {
      const scopeId = parseNonEmptyStringArg(rawScopeId, 'WebView scopeId');
      webViewRegistry?.destroyScope(scopeId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_FIND_IN_PAGE,
    (_event, rawOptions: unknown): number => {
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
    (_event, rawTabKey: unknown) => {
      const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
      webViewRegistry?.stopFindInPage(tabKey);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WEBVIEW_CAPTURE_PAGE,
    async (_event, rawTabKey: unknown) => {
      if (!webViewRegistry) {
        throw new Error('Desktop window is not ready');
      }
      const tabKey = parseNonEmptyStringArg(rawTabKey, 'WebView tabKey');
      return webViewRegistry.capturePage(tabKey);
    }
  );

  ipcMain.handle(IPC_CHANNELS.DAEMON_GET_STATUS, () => {
    return daemonManager.getStatus();
  });

  ipcMain.handle(
    IPC_CHANNELS.DAEMON_CONFIGURE_AND_START,
    (_event, rawOptions: unknown) => {
      return daemonManager.configureAndStart(parseConfigureDaemonArg(rawOptions));
    }
  );

  ipcMain.handle(IPC_CHANNELS.DAEMON_START, (_event, rawOptions: unknown) => {
    const workdir =
      isObjectRecord(rawOptions) && typeof rawOptions.workdir === 'string'
        ? rawOptions.workdir
        : undefined;
    return daemonManager.start(workdir ? { workdir } : undefined);
  });

  ipcMain.handle(IPC_CHANNELS.DAEMON_STOP, () => {
    return daemonManager.stop();
  });

  ipcMain.handle(IPC_CHANNELS.DAEMON_RESTART, () => {
    return daemonManager.restart();
  });

  ipcMain.handle(IPC_CHANNELS.DAEMON_PROBE, () => {
    return daemonManager.probe();
  });
}

async function resolveStartUrl(): Promise<{
  readonly url: string;
  readonly isDevMode: boolean;
}> {
  const devUrl = process.env.PACHAT_DESKTOP_URL?.trim();
  if (devUrl && isSafeExternalHttpUrl(devUrl)) {
    return { url: devUrl, isDevMode: true };
  }

  staticServer = await startLocalProxyServer({
    staticDir: resolveWebDistDir(),
    backendOrigin: process.env.PACHAT_BACKEND_URL,
  });
  return { url: staticServer.url, isDevMode: false };
}

async function openOrRecreateMainWindow(): Promise<void> {
  if (!resolvedStartUrl) {
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
    await mainWindow.loadURL(resolvedStartUrl);
    trayController?.update({ windowVisible: true });
    return;
  }
  showAndFocusWindow();
}

async function bootstrap(): Promise<void> {
  registerIpcHandlers();

  const { url, isDevMode } = await resolveStartUrl();
  resolvedStartUrl = url;
  setupApplicationMenu(isDevMode, requestAppQuit);

  mainWindow = createMainWindow();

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

  await mainWindow.loadURL(url);
  void daemonManager.autoStartIfConfigured();
}

if (singleInstanceLock) {
  app.on('second-instance', () => {
    void openOrRecreateMainWindow();
  });

  app.on('activate', () => {
    void openOrRecreateMainWindow();
  });

  app.on('window-all-closed', () => {
    if (isQuitting || process.env.PACHAT_DESKTOP_QUIT_ON_CLOSE === '1') {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (cleanupStarted) {
      return;
    }
    cleanupStarted = true;
    event.preventDefault();

    void (async () => {
      webViewRegistry?.destroyAll();
      webViewRegistry = null;
      trayController?.destroy();
      trayController = null;
      await daemonManager.dispose();
      await staticServer?.close();
      staticServer = null;
      app.exit(0);
    })();
  });

  void app.whenReady().then(() => bootstrap());
}
