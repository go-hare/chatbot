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
  readonly backendOrigin?: string;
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
  readonly ownerUserId: string | null;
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
  readonly ownerUserId?: string;
}

export interface SelectDaemonWorkdirResult {
  readonly canceled: boolean;
  readonly workdir: string | null;
  readonly error?: string;
  readonly status?: ManagedDaemonStatus;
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
  syncAccount(userId: string | null): Promise<ManagedDaemonStatus>;
  selectWorkdir?(): Promise<SelectDaemonWorkdirResult>;
  pickWorkdir?(defaultPath?: string): Promise<SelectDaemonWorkdirResult>;
  onStatusChange(
    listener: (status: ManagedDaemonStatus) => void
  ): () => void;
}

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'error';

export interface AppUpdateInfo {
  readonly version: string;
  readonly publishedAt?: string;
  readonly notes?: string;
  readonly mandatory?: boolean;
  readonly downloadUrl?: string;
  readonly releasePageUrl?: string;
  readonly sha256?: string;
  readonly size?: number;
}

export interface AppUpdateState {
  readonly currentVersion: string;
  readonly status: AppUpdateStatus;
  readonly available: AppUpdateInfo | null;
  readonly progressPercent: number;
  readonly transferredBytes: number;
  readonly totalBytes: number;
  readonly downloadedFilePath: string | null;
  readonly checkedAt: string | null;
  readonly error: string | null;
  readonly supportsAutoInstall: boolean;
}

export interface DesktopUpdaterBridge {
  getState(): Promise<AppUpdateState>;
  checkForUpdates(): Promise<AppUpdateState>;
  downloadUpdate(): Promise<AppUpdateState>;
  installUpdate(): Promise<boolean>;
  onStateChange(listener: (state: AppUpdateState) => void): () => void;
}

export type CuaDriverRunState =
  | 'running'
  | 'starting'
  | 'stopped'
  | 'unavailable'
  | 'error';

export type CuaDriverPermissionKind = 'accessibility' | 'screen';

export interface CuaDriverPermissionState {
  readonly accessibility: boolean;
  readonly screenRecording: boolean;
  readonly platformNeedsGrant: boolean;
}

export interface CuaDriverStatus {
  readonly state: CuaDriverRunState;
  readonly enabled: boolean;
  readonly bundled: boolean;
  readonly binaryPath: string | null;
  readonly version: string | null;
  readonly socketPath: string | null;
  readonly permissions: CuaDriverPermissionState;
  readonly lastError: string | null;
}

export interface DesktopCuaDriverBridge {
  getStatus(): Promise<CuaDriverStatus>;
  setEnabled(enabled: boolean): Promise<CuaDriverStatus>;
  openPermissions(kind: CuaDriverPermissionKind): Promise<void>;
  refreshPermissions(): Promise<CuaDriverStatus>;
  onStatusChange(listener: (status: CuaDriverStatus) => void): () => void;
}

export interface DesktopClipboardBridge {
  writeText(text: string): Promise<boolean> | boolean;
}

export interface DesktopBridge {
  getCapabilities(): DesktopCapabilities;
  showNotification(payload: DesktopNotificationPayload): Promise<void>;
  setBadgeCount(count: number): Promise<void>;
  copyText(text: string): Promise<boolean>;
  readonly clipboard?: DesktopClipboardBridge;
  requestLocalAgentConsent(agentId: string): Promise<LocalAgentConsentResult>;
  openExternal(url: string): Promise<boolean>;
  readLocalFile?(filePath: string): Promise<DesktopLocalFileResult>;
  onWindowStateChange?(
    listener: (state: DesktopWindowState) => void
  ): () => void;
  onNotificationClick?(listener: (groupId: string) => void): () => void;
  consumePendingDeepLink?(): Promise<string | null>;
  onDeepLink?(listener: (url: string) => void): () => void;
  readonly webView?: DesktopWebViewBridge;
  readonly daemon?: DesktopDaemonBridge;
  readonly updater?: DesktopUpdaterBridge;
  readonly cuaDriver?: DesktopCuaDriverBridge;
}

declare global {
  interface Window {
    chatbotDesktop?: DesktopBridge;
    __CHATBOT_VERSION__?: string;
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
  if (decoded === '/~' || decoded.startsWith('/~/')) {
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

const NUMERIC_IDENTIFIER_RE = /^\d+$/;

interface ParsedSemver {
  readonly core: readonly [number, number, number];
  readonly prerelease: readonly string[];
}

function parseSemverParts(raw: string): ParsedSemver {
  const withoutPrefix = raw.trim().replace(/^[vV]/, '');
  const withoutBuild = withoutPrefix.split('+', 1)[0] ?? '';
  const dashIndex = withoutBuild.indexOf('-');
  const corePart =
    dashIndex >= 0 ? withoutBuild.slice(0, dashIndex) : withoutBuild;
  const prereleasePart =
    dashIndex >= 0 ? withoutBuild.slice(dashIndex + 1) : '';

  const segments = corePart.split('.');
  const toPartNumber = (segment: string | undefined): number => {
    if (!segment) {
      return 0;
    }
    const parsed = Number.parseInt(segment, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  };

  const prerelease = prereleasePart
    ? prereleasePart.split('.').filter((part) => part.length > 0)
    : [];

  return {
    core: [
      toPartNumber(segments[0]),
      toPartNumber(segments[1]),
      toPartNumber(segments[2]),
    ],
    prerelease,
  };
}

export function compareSemver(a: string, b: string): number {
  const left = parseSemverParts(a);
  const right = parseSemverParts(b);

  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) {
      return left.core[i] > right.core[i] ? 1 : -1;
    }
  }

  const leftHasPre = left.prerelease.length > 0;
  const rightHasPre = right.prerelease.length > 0;
  if (!leftHasPre && !rightHasPre) {
    return 0;
  }
  if (!leftHasPre) {
    return 1;
  }
  if (!rightHasPre) {
    return -1;
  }

  const maxLen = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < maxLen; i += 1) {
    const leftId = left.prerelease[i];
    const rightId = right.prerelease[i];
    if (leftId === undefined) {
      return -1;
    }
    if (rightId === undefined) {
      return 1;
    }
    if (leftId === rightId) {
      continue;
    }
    const leftNumeric = NUMERIC_IDENTIFIER_RE.test(leftId);
    const rightNumeric = NUMERIC_IDENTIFIER_RE.test(rightId);
    if (leftNumeric && rightNumeric) {
      const leftNum = Number.parseInt(leftId, 10);
      const rightNum = Number.parseInt(rightId, 10);
      if (leftNum !== rightNum) {
        return leftNum > rightNum ? 1 : -1;
      }
      continue;
    }
    if (leftNumeric) {
      return -1;
    }
    if (rightNumeric) {
      return 1;
    }
    return leftId < rightId ? -1 : 1;
  }

  return 0;
}

export interface ParsedAppVersionPayload {
  readonly info: AppUpdateInfo;
  readonly hasUpdate?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalTrimmedString(
  record: Record<string, unknown>,
  key: string
): string | undefined {
  const value = record[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseAppVersionPayload(
  raw: unknown
): ParsedAppVersionPayload | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const record = isPlainObject(raw.data) ? raw.data : raw;
  const version =
    readOptionalTrimmedString(record, 'version') ??
    readOptionalTrimmedString(record, 'latestVersion');
  if (!version) {
    return null;
  }

  const publishedAt = readOptionalTrimmedString(record, 'publishedAt');
  const notes =
    readOptionalTrimmedString(record, 'notes') ??
    readOptionalTrimmedString(record, 'releaseNotes');
  const mandatory =
    typeof record.mandatory === 'boolean' ? record.mandatory : undefined;
  const downloadUrl = readOptionalTrimmedString(record, 'downloadUrl');
  const releasePageUrl = readOptionalTrimmedString(record, 'releasePageUrl');
  const sha256 = readOptionalTrimmedString(record, 'sha256');
  const size =
    typeof record.size === 'number' &&
    Number.isFinite(record.size) &&
    record.size >= 0
      ? record.size
      : undefined;
  const hasUpdate =
    typeof record.hasUpdate === 'boolean' ? record.hasUpdate : undefined;

  const info: AppUpdateInfo = {
    version,
    ...(publishedAt !== undefined ? { publishedAt } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(mandatory !== undefined ? { mandatory } : {}),
    ...(downloadUrl !== undefined ? { downloadUrl } : {}),
    ...(releasePageUrl !== undefined ? { releasePageUrl } : {}),
    ...(sha256 !== undefined ? { sha256 } : {}),
    ...(size !== undefined ? { size } : {}),
  };

  return {
    info,
    ...(hasUpdate !== undefined ? { hasUpdate } : {}),
  };
}

export function isUpdateVersionNewer(
  payload: ParsedAppVersionPayload,
  currentVersion: string
): boolean {
  if (payload.hasUpdate === false) {
    return false;
  }
  const cmp = compareSemver(payload.info.version, currentVersion);
  if (cmp > 0) {
    return true;
  }
  return (
    payload.hasUpdate === true &&
    cmp === 0 &&
    payload.info.version.trim() !== currentVersion.trim()
  );
}

function resolveBrowserAppVersion(): string {
  if (
    typeof window !== 'undefined' &&
    typeof window.__CHATBOT_VERSION__ === 'string' &&
    window.__CHATBOT_VERSION__.trim().length > 0
  ) {
    return window.__CHATBOT_VERSION__.trim();
  }
  return '0.0.1';
}

function createBrowserFallbackUpdater(
  openExternal: (url: string) => Promise<boolean>
): DesktopUpdaterBridge {
  let state: AppUpdateState = {
    currentVersion: resolveBrowserAppVersion(),
    status: 'idle',
    available: null,
    progressPercent: 0,
    transferredBytes: 0,
    totalBytes: 0,
    downloadedFilePath: null,
    checkedAt: null,
    error: null,
    supportsAutoInstall: false,
  };
  let inFlightCheck: Promise<AppUpdateState> | null = null;
  const listeners = new Set<(next: AppUpdateState) => void>();

  const emit = (next: AppUpdateState): AppUpdateState => {
    state = next;
    const snapshot: AppUpdateState = { ...state };
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber errors so one listener cannot break others.
      }
    }
    return snapshot;
  };

  const resolveSafeTargetUrl = (): string | null => {
    const releasePageUrl = state.available?.releasePageUrl;
    if (releasePageUrl && isSafeExternalHttpUrl(releasePageUrl)) {
      return releasePageUrl.trim();
    }
    const downloadUrl = state.available?.downloadUrl;
    if (downloadUrl && isSafeExternalHttpUrl(downloadUrl)) {
      return downloadUrl.trim();
    }
    return null;
  };

  return {
    async getState(): Promise<AppUpdateState> {
      const currentVersion = resolveBrowserAppVersion();
      if (state.currentVersion !== currentVersion) {
        state = { ...state, currentVersion };
      }
      return { ...state };
    },

    checkForUpdates(): Promise<AppUpdateState> {
      if (inFlightCheck) {
        return inFlightCheck;
      }
      inFlightCheck = (async () => {
        const currentVersion = resolveBrowserAppVersion();
        emit({
          ...state,
          currentVersion,
          status: 'checking',
          error: null,
        });

        try {
          if (typeof globalThis.fetch !== 'function') {
            throw new Error('当前环境不支持网络请求');
          }
          const url = `/api/v1/app/version?platform=web&currentVersion=${encodeURIComponent(
            currentVersion
          )}`;
          const response = await globalThis.fetch(url, {
            headers: { Accept: 'application/json' },
          });
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }
          const parsed = parseAppVersionPayload(await response.json());
          if (!parsed) {
            throw new Error('版本响应缺少有效版本号');
          }
          const checkedAt = new Date().toISOString();
          if (isUpdateVersionNewer(parsed, currentVersion)) {
            return emit({
              ...state,
              currentVersion,
              status: 'available',
              available: parsed.info,
              progressPercent: 0,
              transferredBytes: 0,
              totalBytes: parsed.info.size ?? 0,
              downloadedFilePath: null,
              checkedAt,
              error: null,
            });
          }
          return emit({
            ...state,
            currentVersion,
            status: 'up-to-date',
            available: null,
            progressPercent: 0,
            transferredBytes: 0,
            totalBytes: 0,
            downloadedFilePath: null,
            checkedAt,
            error: null,
          });
        } catch (error) {
          const reason =
            error instanceof Error && error.message
              ? error.message
              : String(error || '未知错误');
          return emit({
            ...state,
            currentVersion,
            status: 'error',
            checkedAt: new Date().toISOString(),
            error: `检查更新失败：${reason}`,
          });
        } finally {
          inFlightCheck = null;
        }
      })();
      return inFlightCheck;
    },

    async downloadUpdate(): Promise<AppUpdateState> {
      const targetUrl = resolveSafeTargetUrl();
      if (targetUrl) {
        await openExternal(targetUrl);
      }
      return { ...state, currentVersion: resolveBrowserAppVersion() };
    },

    async installUpdate(): Promise<boolean> {
      const targetUrl = resolveSafeTargetUrl();
      if (targetUrl) {
        return openExternal(targetUrl);
      }
      if (
        typeof window !== 'undefined' &&
        window.location &&
        typeof window.location.reload === 'function'
      ) {
        window.location.reload();
        return true;
      }
      return false;
    },

    onStateChange(listener: (next: AppUpdateState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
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

async function openBrowserExternalUrl(url: string): Promise<boolean> {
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
}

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

  openExternal: openBrowserExternalUrl,
  async consumePendingDeepLink(): Promise<string | null> {
    return null;
  },
  onDeepLink(): () => void {
    return () => undefined;
  },
  updater: createBrowserFallbackUpdater(openBrowserExternalUrl),
};

export function getDesktopBridge(): DesktopBridge {
  if (typeof window !== 'undefined' && window.chatbotDesktop) {
    return window.chatbotDesktop;
  }
  return browserFallbackBridge;
}
