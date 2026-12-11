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
  readonly subtitle?: string;
  readonly groupId?: string;
  readonly silent?: boolean;
}

export interface LocalAgentConsentResult {
  readonly granted: boolean;
  readonly reason?: string;
}

export interface DesktopLocalFileResult {
  readonly ok: boolean;
  readonly path: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly textContent?: string;
  readonly dataUrl?: string;
  readonly error?: string;
}

export interface DesktopWebViewBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type DesktopWebViewZOrder = 0 | 1;

export interface DesktopWebViewState {
  readonly tabKey: string;
  readonly url: string;
  readonly title: string;
  readonly faviconUrl?: string | null;
  readonly isLoading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly error?: string | null;
  readonly zOrder?: DesktopWebViewZOrder;
}

export type DesktopWebViewDialogKind =
  | 'alert'
  | 'confirm'
  | 'prompt'
  | 'beforeunload';

export interface DesktopWebViewDialogRequest {
  readonly requestId: string;
  readonly tabKey: string;
  readonly kind: DesktopWebViewDialogKind;
  readonly message: string;
  readonly defaultValue: string;
  readonly origin: string;
}

export interface DesktopWebViewDialogResponse {
  readonly requestId: string;
  readonly accepted: boolean;
  readonly promptValue?: string | null;
}

export type DesktopWebViewDeviceKind = 'hid' | 'usb' | 'serial' | 'bluetooth';

export interface DesktopWebViewDeviceItem {
  readonly id: string;
  readonly label: string;
}

export interface DesktopWebViewDeviceChooserEvent {
  readonly type: 'open' | 'update' | 'close';
  readonly requestId: string;
  readonly tabKey?: string;
  readonly kind?: DesktopWebViewDeviceKind;
  readonly origin?: string;
  readonly devices?: readonly DesktopWebViewDeviceItem[];
}

export interface DesktopWebViewDeviceChooserResponse {
  readonly requestId: string;
  readonly deviceId?: string | null;
}

export type DesktopWebViewDownloadProgressState =
  | 'awaiting-approval'
  | 'progressing'
  | 'completed'
  | 'cancelled'
  | 'interrupted';

export interface DesktopWebViewDownloadItemState {
  readonly downloadId: string;
  readonly tabKey: string;
  readonly filename: string;
  readonly url: string;
  readonly savePath: string;
  readonly mimeType: string;
  readonly receivedBytes: number;
  readonly totalBytes: number;
  readonly isExecutable: boolean;
  readonly state: DesktopWebViewDownloadProgressState;
  readonly error?: string;
}

export interface DesktopWebViewDownloadResponse {
  readonly downloadId: string;
  readonly action: 'allow' | 'save-as' | 'cancel';
}

export interface DesktopWebViewUploadNotice {
  readonly tabKey: string;
  readonly reason: string;
}

export type DesktopWebViewAgentActionKind =
  | 'navigate'
  | 'snapshot'
  | 'click'
  | 'type'
  | 'press-key'
  | 'scroll'
  | 'capture';

export type DesktopWebViewAgentErrorCode =
  | 'TAB_LOCKED'
  | 'AGENT_BUSY'
  | 'PROTECTED_ORIGIN'
  | 'CANCELLED'
  | 'TIMEOUT'
  | 'ERROR';

export interface DesktopWebViewAgentState {
  readonly tabKey: string;
  readonly active: boolean;
  readonly actionLabel?: string;
  readonly cursorX?: number;
  readonly cursorY?: number;
  readonly cursorAction?: string;
  readonly agentId?: string;
  readonly agentName?: string;
}

export interface DesktopWebViewAgentTabOpenedEvent {
  readonly scopeId: string;
  readonly tabId: string;
  readonly tabKey: string;
  readonly url: string;
  readonly title: string;
  readonly background?: boolean;
  readonly agentId?: string;
  readonly agentName?: string;
}

export interface DesktopWebViewAgentActionRequest {
  readonly tabKey: string;
  readonly kind: DesktopWebViewAgentActionKind;
  readonly url?: string;
  readonly x?: number;
  readonly y?: number;
  readonly selector?: string;
  readonly text?: string;
  readonly key?: string;
  readonly modifiers?: number;
  readonly deltaX?: number;
  readonly deltaY?: number;
  readonly clearFirst?: boolean;
  readonly includeScreenshot?: boolean;
  readonly agentId?: string;
  readonly agentName?: string;
}

export interface DesktopWebViewInteractiveElement {
  readonly index: number;
  readonly tag: string;
  readonly role: string;
  readonly label: string;
  readonly selector: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DesktopWebViewAgentActionResult {
  readonly ok: boolean;
  readonly tabKey: string;
  readonly url?: string;
  readonly title?: string;
  readonly textSnapshot?: string;
  readonly elements?: readonly DesktopWebViewInteractiveElement[];
  readonly screenshotBase64?: string;
  readonly errorCode?: DesktopWebViewAgentErrorCode | (string & {});
  readonly error?: string;
  readonly lockedByAgentId?: string;
  readonly lockedByAgentName?: string;
}

export interface DesktopWebViewWebMcpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly readOnlyHint?: boolean;
}

export interface DesktopWebViewWebMcpListResult {
  readonly ok: boolean;
  readonly nativeAvailable: boolean;
  readonly tools: readonly DesktopWebViewWebMcpTool[];
  readonly errorCode?: string;
  readonly error?: string;
}

export interface DesktopWebViewWebMcpCallResult {
  readonly ok: boolean;
  readonly resultJson?: string;
  readonly errorCode?: DesktopWebViewAgentErrorCode | (string & {});
  readonly error?: string;
  readonly lockedByAgentId?: string;
  readonly lockedByAgentName?: string;
}

export interface DesktopWebViewFindResult {
  readonly tabKey: string;
  readonly requestId: number;
  readonly activeMatchOrdinal: number;
  readonly matches: number;
  readonly finalUpdate: boolean;
}

export interface DesktopWebViewCaptureResult {
  readonly pngBytes: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export type DesktopWebViewContextMenuAction =
  | {
      readonly type: 'open-in-new-tab';
      readonly tabKey: string;
      readonly url: string;
    }
  | {
      readonly type: 'quote-selection';
      readonly tabKey: string;
      readonly text: string;
      readonly url: string;
    }
  | {
      readonly type: 'capture-to-chat';
      readonly tabKey: string;
    };

export type DesktopWebViewShortcutAction =
  | { readonly type: 'find'; readonly tabKey: string }
  | { readonly type: 'escape'; readonly tabKey: string }
  | { readonly type: 'next-tab'; readonly tabKey: string }
  | { readonly type: 'prev-tab'; readonly tabKey: string };

export interface DesktopWebViewBridge {
  show(options: {
    readonly tabKey: string;
    readonly url: string;
    readonly bounds: DesktopWebViewBounds;
  }): Promise<DesktopWebViewState>;
  setBounds(options: {
    readonly tabKey: string;
    readonly bounds: DesktopWebViewBounds;
  }): Promise<void>;
  setVisible(options: {
    readonly tabKey: string;
    readonly visible: boolean;
  }): Promise<void>;
  setOverlayActive?(options: {
    readonly tabKey: string;
    readonly overlayActive: boolean;
  }): Promise<void>;
  hideAll(): Promise<void>;
  navigate(options: {
    readonly tabKey: string;
    readonly url: string;
  }): Promise<DesktopWebViewState>;
  goBack(tabKey: string): Promise<void>;
  goForward(tabKey: string): Promise<void>;
  reload(tabKey: string): Promise<void>;
  destroy(tabKey: string): Promise<void>;
  destroyScope(scopeId: string): Promise<void>;
  findInPage(options: {
    readonly tabKey: string;
    readonly text: string;
    readonly forward?: boolean;
    readonly findNext?: boolean;
  }): Promise<number>;
  stopFindInPage(tabKey: string): Promise<void>;
  capturePage(tabKey: string): Promise<DesktopWebViewCaptureResult>;
  respondToDialog?(response: DesktopWebViewDialogResponse): Promise<void>;
  respondToDeviceChooser?(
    response: DesktopWebViewDeviceChooserResponse
  ): Promise<void>;
  getDownloadDir?(): Promise<string>;
  chooseDownloadDir?(): Promise<string | null>;
  respondToDownload?(response: DesktopWebViewDownloadResponse): Promise<void>;
  showDownloadedItem?(savePath: string): Promise<boolean>;
  agentExecute?(
    request: DesktopWebViewAgentActionRequest
  ): Promise<DesktopWebViewAgentActionResult>;
  takeOverFromAgent?(tabKey: string): Promise<void>;
  releaseAgentControl?(options: {
    readonly tabKey: string;
    readonly agentId?: string;
  }): Promise<void>;
  listWebMcpTools?(options: {
    readonly tabKey: string;
  }): Promise<DesktopWebViewWebMcpListResult>;
  callWebMcpTool?(options: {
    readonly tabKey: string;
    readonly name: string;
    readonly argsJson: string;
    readonly timeoutMs?: number;
    readonly agentId?: string;
    readonly agentName?: string;
  }): Promise<DesktopWebViewWebMcpCallResult>;
  onStateChange(listener: (state: DesktopWebViewState) => void): () => void;
  onFoundInPage(
    listener: (result: DesktopWebViewFindResult) => void
  ): () => void;
  onContextMenuAction(
    listener: (action: DesktopWebViewContextMenuAction) => void
  ): () => void;
  onShortcutAction?(
    listener: (action: DesktopWebViewShortcutAction) => void
  ): () => void;
  onDialogRequest?(
    listener: (request: DesktopWebViewDialogRequest) => void
  ): () => void;
  onDeviceChooserEvent?(
    listener: (event: DesktopWebViewDeviceChooserEvent) => void
  ): () => void;
  onDownloadStateChange?(
    listener: (item: DesktopWebViewDownloadItemState) => void
  ): () => void;
  onUploadNotice?(
    listener: (notice: DesktopWebViewUploadNotice) => void
  ): () => void;
  onAgentStateChange?(
    listener: (state: DesktopWebViewAgentState) => void
  ): () => void;
  onAgentTabOpened?(
    listener: (event: DesktopWebViewAgentTabOpenedEvent) => void
  ): () => void;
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
  readLocalFile?(filePath: string): Promise<DesktopLocalFileResult>;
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

const LOCAL_FILE_URL_PREFIX_RE = /^file:\/\/(?:localhost)?\//i;
const WINDOWS_DRIVE_URL_PATH_RE = /^\/[A-Za-z]:(?:\/|$)/;
const WINDOWS_DRIVE_PATH_RE = /^[A-Za-z]:(?:[\\/]|$)/;

export function parseLocalFileUrl(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || !LOCAL_FILE_URL_PREFIX_RE.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'file:') {
    return null;
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.port ||
    (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost')
  ) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }

  if (!decoded || decoded.includes('\0')) {
    return null;
  }

  if (WINDOWS_DRIVE_URL_PATH_RE.test(decoded)) {
    return decoded.slice(1);
  }
  return decoded;
}

function encodeLocalFilePathSegments(rawPath: string): string {
  const isWindowsDrive = WINDOWS_DRIVE_PATH_RE.test(rawPath);
  const normalized = isWindowsDrive ? rawPath.replace(/\\/g, '/') : rawPath;

  if (isWindowsDrive) {
    const drive = normalized.slice(0, 2);
    const rest = normalized.slice(2);
    const encodedRest = rest
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return `file:///${drive}${encodedRest}`;
  }

  const withLeadingSlash = normalized.startsWith('/')
    ? normalized
    : `/${normalized}`;
  const encodedPath = withLeadingSlash
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `file://${encodedPath}`;
}

export function toLocalFileUrl(filePath: string): string {
  const existing = parseLocalFileUrl(filePath);
  if (existing !== null) {
    return encodeLocalFilePathSegments(existing);
  }
  const trimmed = filePath.trim();
  if (!trimmed) {
    return '';
  }
  return encodeLocalFilePathSegments(trimmed);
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
      new globalThis.Notification(payload.title, {
        body: payload.subtitle
          ? `${payload.subtitle}：${payload.body}`
          : payload.body,
        silent: payload.silent,
      });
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
