import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  compareSemver,
  isSafeExternalHttpUrl,
  isUpdateVersionNewer,
  parseAppVersionPayload,
  type AppUpdateInfo,
  type AppUpdateState,
} from '@chatbot/shared-util-desktop';

declare const __CHATBOT_APP_VERSION__: string | undefined;

const DEFAULT_API_ORIGIN = 'http://127.0.0.1:7900';
const DEFAULT_INITIAL_CHECK_DELAY_MS = 8_000;
const DEFAULT_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const DEFAULT_DOWNLOAD_REFRESH_THRESHOLD_MS = 5_000;
const DEFAULT_PROGRESS_THROTTLE_MS = 120;
const DEFAULT_CHECK_TIMEOUT_MS = 20_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_FILENAME_LENGTH = 180;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;

export interface AppUpdaterOptions {
  readonly currentVersion: string;
  readonly endpointUrl: string;
  readonly downloadsDir: string;
  readonly platform?: NodeJS.Platform | string;
  readonly arch?: string;
  readonly fetchFn?: typeof fetch;
  readonly installDownloadedFileFn?: (filePath: string) => Promise<boolean>;
  readonly openPathFn?: (filePath: string) => Promise<string>;
  readonly showItemInFolderFn?: (filePath: string) => void;
  readonly openExternalFn?: (url: string) => Promise<void> | void;
  readonly beforeInstall?: () => Promise<void> | void;
  readonly onBeforeInstallQuit?: () => void;
  readonly onStateChange?: (state: AppUpdateState) => void;
  readonly initialCheckDelayMs?: number;
  readonly checkIntervalMs?: number;
  readonly progressThrottleMs?: number;
  readonly checkTimeoutMs?: number;
  readonly downloadTimeoutMs?: number;
  readonly nowFn?: () => number;
}

export interface CreateAppUpdaterOptions {
  readonly fallbackVersion?: string;
  readonly currentVersion?: string;
  readonly endpointUrl?: string;
  readonly downloadsDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform | string;
  readonly arch?: string;
  readonly fetchFn?: typeof fetch;
  readonly installDownloadedFileFn?: (filePath: string) => Promise<boolean>;
  readonly openPathFn?: (filePath: string) => Promise<string>;
  readonly showItemInFolderFn?: (filePath: string) => void;
  readonly openExternalFn?: (url: string) => Promise<void> | void;
  readonly beforeInstall?: () => Promise<void> | void;
  readonly onBeforeInstallQuit?: () => void;
  readonly onStateChange?: (state: AppUpdateState) => void;
  readonly initialCheckDelayMs?: number;
  readonly checkIntervalMs?: number;
  readonly progressThrottleMs?: number;
  readonly checkTimeoutMs?: number;
  readonly downloadTimeoutMs?: number;
  readonly nowFn?: () => number;
}

export function resolveCurrentAppVersion(
  fallbackVersion?: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const envVersion = env.CHATBOT_APP_VERSION?.trim();
  if (envVersion) {
    return envVersion;
  }
  if (
    typeof __CHATBOT_APP_VERSION__ === 'string' &&
    __CHATBOT_APP_VERSION__.trim().length > 0
  ) {
    return __CHATBOT_APP_VERSION__.trim();
  }
  const fallback = fallbackVersion?.trim();
  return fallback && fallback.length > 0 ? fallback : '0.0.1';
}

export function resolveUpdateEndpointUrl(
  env: NodeJS.ProcessEnv = process.env,
  fallbackOrigin?: string
): string {
  const explicit = env.CHATBOT_UPDATE_URL?.trim();
  if (explicit) {
    return explicit;
  }
  const apiOrigin = (
    env.CHATBOT_API_ORIGIN?.trim() ||
    env.CHATBOT_BACKEND_URL?.trim() ||
    fallbackOrigin?.trim() ||
    DEFAULT_API_ORIGIN
  ).replace(/\/+$/, '');
  return `${apiOrigin}/api/v1/app/version`;
}

function defaultInstallerExtension(platform: string): string {
  switch (platform) {
    case 'darwin':
      return '.dmg';
    case 'win32':
      return '.exe';
    default:
      return '.AppImage';
  }
}

export function sanitizeInstallerFileName(
  downloadUrl: string,
  version: string,
  platform: string,
  arch: string
): string {
  let rawBase = '';
  try {
    const parsed = new URL(downloadUrl);
    const decodedPath = decodeURIComponent(parsed.pathname);
    rawBase = path.posix.basename(decodedPath);
  } catch {
    rawBase = '';
  }

  const cleaned = rawBase
    .replace(/[\\/\0]/g, '_')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, MAX_FILENAME_LENGTH);

  if (cleaned && cleaned !== '.' && cleaned !== '..') {
    return cleaned;
  }

  const safeVersion = version.replace(/[^A-Za-z0-9._-]/g, '_') || 'latest';
  const safePlatform = platform.replace(/[^A-Za-z0-9_-]/g, '_') || 'desktop';
  const safeArch = arch.replace(/[^A-Za-z0-9_-]/g, '_') || 'any';
  return `ChatBot-${safeVersion}-${safePlatform}-${safeArch}${defaultInstallerExtension(platform)}`;
}

function resolveContainedFilePath(baseDir: string, fileName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, fileName);
  const baseWithSep = resolvedBase.endsWith(path.sep)
    ? resolvedBase
    : `${resolvedBase}${path.sep}`;
  if (!candidate.startsWith(baseWithSep)) {
    throw new Error('安装包目标路径超出下载目录边界');
  }
  return candidate;
}

async function safeUnlink(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch {
    // Ignore ENOENT or already-removed temp files.
  }
}

async function writeChunkToStream(
  stream: fs.WriteStream,
  chunk: Uint8Array,
  streamErrorRef: { error: Error | null }
): Promise<void> {
  if (streamErrorRef.error) {
    throw streamErrorRef.error;
  }
  if (stream.write(chunk)) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      stream.off('drain', onDrain);
      stream.off('error', onError);
    };
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

async function finishWriteStream(
  stream: fs.WriteStream,
  streamErrorRef: { error: Error | null }
): Promise<void> {
  if (streamErrorRef.error) {
    throw streamErrorRef.error;
  }
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      stream.off('finish', onFinish);
      stream.off('error', onError);
    };
    const onFinish = (): void => {
      cleanup();
      resolve();
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    stream.once('finish', onFinish);
    stream.once('error', onError);
    stream.end();
  });
}

function parseContentLength(response: Response): number {
  const raw = response.headers?.get?.('content-length');
  if (!raw) {
    return 0;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function formatErrorReason(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim();
  }
  return String(error || '未知错误');
}

function normalizeValidSha256(raw: string | null | undefined): string | null {
  const normalized = raw?.trim().toLowerCase() ?? '';
  return SHA256_HEX_REGEX.test(normalized) ? normalized : null;
}

function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: Buffer | string) => {
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve(hash.digest('hex').toLowerCase());
    });
  });
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  timeoutMessage: string
): Promise<T> {
  if (signal.aborted) {
    const reason =
      signal.reason instanceof Error
        ? signal.reason
        : new Error(timeoutMessage);
    return Promise.reject(reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      const reason =
        signal.reason instanceof Error
          ? signal.reason
          : new Error(timeoutMessage);
      reject(reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

export class AppUpdaterController {
  private readonly currentVersion: string;
  private readonly endpointUrl: string;
  private readonly downloadsDir: string;
  private readonly platform: string;
  private readonly arch: string;
  private readonly fetchFn: typeof fetch;
  private readonly installDownloadedFileFn?: (
    filePath: string
  ) => Promise<boolean>;
  private readonly openPathFn: (filePath: string) => Promise<string>;
  private readonly showItemInFolderFn: (filePath: string) => void;
  private readonly openExternalFn: (url: string) => Promise<void> | void;
  private readonly beforeInstall?: () => Promise<void> | void;
  private readonly onBeforeInstallQuit?: () => void;
  private readonly onStateChange?: (state: AppUpdateState) => void;
  private readonly initialCheckDelayMs: number;
  private readonly checkIntervalMs: number;
  private readonly progressThrottleMs: number;
  private readonly checkTimeoutMs: number;
  private readonly downloadTimeoutMs: number;
  private readonly nowFn: () => number;

  private state: AppUpdateState;
  private inFlightCheck: Promise<AppUpdateState> | null = null;
  private inFlightDownload: Promise<AppUpdateState> | null = null;
  private lastManifestCheckedAtMs: number | null = null;
  private lastCheckAttemptAtMs: number | null = null;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: AppUpdaterOptions) {
    this.currentVersion = options.currentVersion.trim() || '0.0.1';
    this.endpointUrl = options.endpointUrl.trim();
    this.downloadsDir = options.downloadsDir;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.installDownloadedFileFn = options.installDownloadedFileFn;
    this.openPathFn = options.openPathFn ?? (async () => '');
    this.showItemInFolderFn = options.showItemInFolderFn ?? (() => undefined);
    this.openExternalFn = options.openExternalFn ?? (() => undefined);
    this.beforeInstall = options.beforeInstall;
    this.onBeforeInstallQuit = options.onBeforeInstallQuit;
    this.onStateChange = options.onStateChange;
    this.initialCheckDelayMs =
      options.initialCheckDelayMs ?? DEFAULT_INITIAL_CHECK_DELAY_MS;
    this.checkIntervalMs =
      options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;
    this.progressThrottleMs =
      options.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
    this.checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
    this.downloadTimeoutMs =
      options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
    this.nowFn = options.nowFn ?? (() => Date.now());

    this.state = {
      currentVersion: this.currentVersion,
      status: 'idle',
      available: null,
      progressPercent: 0,
      transferredBytes: 0,
      totalBytes: 0,
      downloadedFilePath: null,
      checkedAt: null,
      error: null,
      supportsAutoInstall: true,
    };
  }

  getState(): AppUpdateState {
    return { ...this.state };
  }

  checkForUpdates(): Promise<AppUpdateState> {
    if (this.inFlightCheck) {
      return this.inFlightCheck;
    }
    if (this.inFlightDownload) {
      return Promise.resolve(this.getState());
    }
    return this.executeCheckForUpdates();
  }

  checkForUpdatesIfStale(minIntervalMs: number): Promise<AppUpdateState> {
    if (this.inFlightCheck) {
      return this.inFlightCheck;
    }
    if (this.inFlightDownload) {
      return Promise.resolve(this.getState());
    }
    if (
      this.lastCheckAttemptAtMs !== null &&
      this.nowFn() - this.lastCheckAttemptAtMs < minIntervalMs
    ) {
      return Promise.resolve(this.getState());
    }
    return this.executeCheckForUpdates({
      preserveUpdateOnError: true,
      silentWhenUpdatePresent: true,
    });
  }

  private executeCheckForUpdates(options?: {
    readonly preserveUpdateOnError?: boolean;
    readonly silentWhenUpdatePresent?: boolean;
  }): Promise<AppUpdateState> {
    if (this.inFlightCheck) {
      return this.inFlightCheck;
    }

    const previousState = this.state;
    const hasValidPriorUpdate =
      previousState.available !== null &&
      (previousState.status === 'available' ||
        (previousState.status === 'ready' &&
          previousState.downloadedFilePath !== null &&
          fs.existsSync(previousState.downloadedFilePath)));
    this.lastCheckAttemptAtMs = this.nowFn();

    this.inFlightCheck = (async () => {
      if (!options?.silentWhenUpdatePresent || !hasValidPriorUpdate) {
        this.setState({
          ...this.state,
          status: 'checking',
          error: null,
        });
      }

      const controller = new AbortController();
      const timeoutErrorMessage = `更新检查超时（${this.checkTimeoutMs}ms）`;
      const timeoutTimer = setTimeout(() => {
        controller.abort(new Error(timeoutErrorMessage));
      }, this.checkTimeoutMs);
      timeoutTimer.unref?.();

      try {
        if (!isSafeExternalHttpUrl(this.endpointUrl)) {
          throw new Error('更新检查地址无效');
        }
        const requestUrl = new URL(this.endpointUrl);
        requestUrl.searchParams.set('platform', this.platform);
        requestUrl.searchParams.set('arch', this.arch);
        requestUrl.searchParams.set('currentVersion', this.currentVersion);

        const response = await raceWithAbort(
          this.fetchFn(requestUrl.toString(), {
            cache: 'no-store',
            headers: {
              Accept: 'application/json',
              'Cache-Control': 'no-cache',
            },
            signal: controller.signal,
          }),
          controller.signal,
          timeoutErrorMessage
        );
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const payload = await raceWithAbort(
          response.json(),
          controller.signal,
          timeoutErrorMessage
        );
        const parsed = parseAppVersionPayload(payload);
        if (!parsed) {
          throw new Error('版本响应缺少有效版本号');
        }

        const checkedNow = this.nowFn();
        this.lastManifestCheckedAtMs = checkedNow;
        this.lastCheckAttemptAtMs = checkedNow;
        const checkedAt = new Date(checkedNow).toISOString();
        if (isUpdateVersionNewer(parsed, this.currentVersion)) {
          const alreadyDownloadedSameVersion =
            previousState.status === 'ready' &&
            previousState.available !== null &&
            compareSemver(
              previousState.available.version,
              parsed.info.version
            ) === 0 &&
            normalizeValidSha256(previousState.available.sha256) ===
              normalizeValidSha256(parsed.info.sha256) &&
            previousState.downloadedFilePath !== null &&
            fs.existsSync(previousState.downloadedFilePath);

          if (alreadyDownloadedSameVersion) {
            return this.setState({
              ...previousState,
              available: parsed.info,
              checkedAt,
              error: null,
            });
          }

          return this.setState({
            ...this.state,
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

        return this.setState({
          ...this.state,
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
        const failedAt = this.nowFn();
        this.lastCheckAttemptAtMs = failedAt;
        if (options?.preserveUpdateOnError && hasValidPriorUpdate) {
          return this.setState({
            ...previousState,
            error: null,
          });
        }
        return this.setState({
          ...this.state,
          status: 'error',
          checkedAt: new Date(failedAt).toISOString(),
          error: `检查更新失败：${formatErrorReason(error)}`,
        });
      } finally {
        clearTimeout(timeoutTimer);
        this.inFlightCheck = null;
      }
    })();

    return this.inFlightCheck;
  }

  downloadUpdate(): Promise<AppUpdateState> {
    if (this.inFlightDownload) {
      return this.inFlightDownload;
    }

    if (!this.state.available) {
      return Promise.resolve(this.getState());
    }

    this.inFlightDownload = this.executeDownloadUpdate().finally(() => {
      this.inFlightDownload = null;
    });

    return this.inFlightDownload;
  }

  private async executeDownloadUpdate(): Promise<AppUpdateState> {
    const priorState = this.getState();
    const priorAvailable = priorState.available;
    const priorReady =
      priorState.status === 'ready' &&
      priorState.downloadedFilePath !== null &&
      fs.existsSync(priorState.downloadedFilePath);

    const isManifestStale =
      this.lastManifestCheckedAtMs === null ||
      this.nowFn() - this.lastManifestCheckedAtMs >=
        DEFAULT_DOWNLOAD_REFRESH_THRESHOLD_MS;

    if (isManifestStale) {
      const refreshed = await (this.inFlightCheck ??
        this.executeCheckForUpdates({
          preserveUpdateOnError: true,
          silentWhenUpdatePresent: true,
        }));

      if (refreshed.status === 'up-to-date') {
        return refreshed;
      }

      if (
        refreshed.status === 'ready' &&
        refreshed.downloadedFilePath &&
        fs.existsSync(refreshed.downloadedFilePath)
      ) {
        return refreshed;
      }

      if (refreshed.status === 'error' && priorAvailable) {
        if (priorReady) {
          return this.setState({
            ...priorState,
            error: null,
          });
        }
        this.setState({
          ...this.state,
          status: 'available',
          available: priorAvailable,
          error: null,
        });
      }
    }

    const available = this.state.available ?? priorAvailable;
    if (!available) {
      return this.getState();
    }

    if (
      this.state.status === 'ready' &&
      this.state.downloadedFilePath &&
      fs.existsSync(this.state.downloadedFilePath)
    ) {
      return this.getState();
    }

    if (!available.downloadUrl) {
      if (
        available.releasePageUrl &&
        isSafeExternalHttpUrl(available.releasePageUrl)
      ) {
        await this.openExternalFn(available.releasePageUrl.trim());
        return this.getState();
      }
      return this.setState({
        ...this.state,
        status: 'error',
        error: '下载更新失败：未提供安装包下载地址',
      });
    }

    if (!isSafeExternalHttpUrl(available.downloadUrl)) {
      return this.setState({
        ...this.state,
        status: 'error',
        error: '下载更新失败：安装包下载地址不安全或格式无效',
      });
    }

    return this.performDownload(available);
  }

  async installUpdate(): Promise<boolean> {
    if (
      this.state.status === 'ready' &&
      this.state.downloadedFilePath &&
      fs.existsSync(this.state.downloadedFilePath)
    ) {
      const downloadedPath = this.state.downloadedFilePath;
      const expectedSha256 = normalizeValidSha256(this.state.available?.sha256);
      if (!expectedSha256) {
        console.error(
          '[updater] Refusing to install update without a valid SHA-256 digest in manifest.'
        );
        this.setState({
          ...this.state,
          status: 'error',
          downloadedFilePath: null,
          error: '安装包缺少有效的 SHA-256 校验值，已拒绝安装',
        });
        return false;
      }

      try {
        const actualSha256 = await computeFileSha256(downloadedPath);
        if (actualSha256 !== expectedSha256) {
          console.error(
            `[updater] SHA-256 mismatch before install (expected=${expectedSha256}, actual=${actualSha256})`
          );
          await safeUnlink(downloadedPath);
          this.setState({
            ...this.state,
            status: 'error',
            downloadedFilePath: null,
            error: '安装包校验失败（SHA-256 不匹配）',
          });
          return false;
        }
      } catch (error) {
        console.error('[updater] Failed to verify installer SHA-256:', error);
        this.setState({
          ...this.state,
          status: 'error',
          downloadedFilePath: null,
          error: `安装包校验失败：${formatErrorReason(error)}`,
        });
        return false;
      }

      if (this.beforeInstall) {
        try {
          await this.beforeInstall();
        } catch (error) {
          console.warn('[updater] beforeInstall hook failed:', error);
        }
      }

      if (this.installDownloadedFileFn) {
        let handled = false;
        try {
          handled = await this.installDownloadedFileFn(downloadedPath);
        } catch {
          handled = false;
        }
        if (handled) {
          return true;
        }
      }

      const openError = await this.openPathFn(downloadedPath);
      if (typeof openError === 'string' && openError.trim().length > 0) {
        this.showItemInFolderFn(downloadedPath);
      }
      this.onBeforeInstallQuit?.();
      return true;
    }

    const releasePageUrl = this.state.available?.releasePageUrl;
    if (releasePageUrl && isSafeExternalHttpUrl(releasePageUrl)) {
      await this.openExternalFn(releasePageUrl.trim());
      return true;
    }

    const downloadUrl = this.state.available?.downloadUrl;
    if (downloadUrl && isSafeExternalHttpUrl(downloadUrl)) {
      await this.openExternalFn(downloadUrl.trim());
      return true;
    }

    return false;
  }

  startScheduledChecks(): void {
    this.stop();

    const runScheduledCheck = (): void => {
      if (this.inFlightCheck || this.inFlightDownload) {
        return;
      }
      void this.executeCheckForUpdates({
        preserveUpdateOnError: true,
        silentWhenUpdatePresent: true,
      });
    };

    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      runScheduledCheck();
    }, this.initialCheckDelayMs);
    this.initialTimer.unref?.();

    this.intervalTimer = setInterval(() => {
      runScheduledCheck();
    }, this.checkIntervalMs);
    this.intervalTimer.unref?.();
  }

  stop(): void {
    if (this.initialTimer !== null) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.intervalTimer !== null) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
  }

  private async performDownload(
    available: AppUpdateInfo
  ): Promise<AppUpdateState> {
    const expectedSha256 = normalizeValidSha256(available.sha256);
    if (!expectedSha256) {
      console.error(
        `[updater] Refusing to download ${available.version}: manifest is missing a valid sha256 digest.`
      );
      return this.setState({
        ...this.state,
        status: 'error',
        progressPercent: 0,
        transferredBytes: 0,
        downloadedFilePath: null,
        error: '安装包缺少有效的 SHA-256 校验值，已拒绝下载',
      });
    }

    const downloadUrl = available.downloadUrl?.trim() ?? '';
    const fileName = sanitizeInstallerFileName(
      downloadUrl,
      available.version,
      this.platform,
      this.arch
    );
    const finalPath = resolveContainedFilePath(this.downloadsDir, fileName);
    const partPath = `${finalPath}.part`;

    let totalBytes = available.size ?? 0;
    let transferredBytes = 0;

    this.setState({
      ...this.state,
      status: 'downloading',
      progressPercent: 0,
      transferredBytes: 0,
      totalBytes,
      downloadedFilePath: null,
      error: null,
    });

    const controller = new AbortController();
    const timeoutMessage = `下载超时（${this.downloadTimeoutMs}ms 无响应）`;
    let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
    const clearInactivityTimer = (): void => {
      if (inactivityTimer !== null) {
        clearTimeout(inactivityTimer);
        inactivityTimer = null;
      }
    };
    const armInactivityTimer = (): void => {
      clearInactivityTimer();
      inactivityTimer = setTimeout(() => {
        inactivityTimer = null;
        controller.abort(new Error(timeoutMessage));
      }, this.downloadTimeoutMs);
      inactivityTimer.unref?.();
    };

    let writeStream: fs.WriteStream | null = null;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      await fs.promises.mkdir(this.downloadsDir, { recursive: true });
      armInactivityTimer();
      const response = await raceWithAbort(
        this.fetchFn(downloadUrl, { signal: controller.signal }),
        controller.signal,
        timeoutMessage
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const headerLength = parseContentLength(response);
      if (headerLength > 0) {
        totalBytes = headerLength;
      }

      const hash = createHash('sha256');
      writeStream = fs.createWriteStream(partPath);
      const streamErrorRef: { error: Error | null } = { error: null };
      writeStream.on('error', (err) => {
        streamErrorRef.error = err;
      });

      let lastProgressEmitAt = this.nowFn();
      const emitProgress = (force = false): void => {
        const now = this.nowFn();
        if (!force && now - lastProgressEmitAt < this.progressThrottleMs) {
          return;
        }
        lastProgressEmitAt = now;
        const progressPercent =
          totalBytes > 0
            ? Math.min(100, Math.round((transferredBytes / totalBytes) * 100))
            : 0;
        this.setState({
          ...this.state,
          status: 'downloading',
          progressPercent,
          transferredBytes,
          totalBytes,
          downloadedFilePath: null,
          error: null,
        });
      };

      if (response.body && typeof response.body.getReader === 'function') {
        reader = response.body.getReader();
        while (true) {
          armInactivityTimer();
          const { done, value } = await raceWithAbort(
            reader.read(),
            controller.signal,
            timeoutMessage
          );
          if (done) {
            break;
          }
          if (!value || value.byteLength === 0) {
            continue;
          }
          hash.update(value);
          await writeChunkToStream(writeStream, value, streamErrorRef);
          transferredBytes += value.byteLength;
          emitProgress();
        }
        reader = null;
      } else {
        armInactivityTimer();
        const bytes = new Uint8Array(
          await raceWithAbort(
            response.arrayBuffer(),
            controller.signal,
            timeoutMessage
          )
        );
        if (bytes.byteLength > 0) {
          hash.update(bytes);
          await writeChunkToStream(writeStream, bytes, streamErrorRef);
          transferredBytes += bytes.byteLength;
          emitProgress(true);
        }
      }

      clearInactivityTimer();
      await finishWriteStream(writeStream, streamErrorRef);
      writeStream = null;

      const actual = hash.digest('hex').toLowerCase();
      if (actual !== expectedSha256) {
        console.error(
          `[updater] Downloaded installer SHA-256 mismatch (expected=${expectedSha256}, actual=${actual})`
        );
        await safeUnlink(partPath);
        return this.setState({
          ...this.state,
          status: 'error',
          progressPercent: 0,
          transferredBytes: 0,
          totalBytes,
          downloadedFilePath: null,
          error: '安装包校验失败（SHA-256 不匹配）',
        });
      }

      await fs.promises.rename(partPath, finalPath);

      return this.setState({
        ...this.state,
        status: 'ready',
        progressPercent: 100,
        transferredBytes,
        totalBytes: totalBytes > 0 ? totalBytes : transferredBytes,
        downloadedFilePath: finalPath,
        error: null,
      });
    } catch (error) {
      if (reader) {
        void reader.cancel().catch(() => undefined);
      }
      if (writeStream) {
        writeStream.destroy();
      }
      await safeUnlink(partPath);
      return this.setState({
        ...this.state,
        status: 'error',
        downloadedFilePath: null,
        error: `下载更新失败：${formatErrorReason(error)}`,
      });
    } finally {
      clearInactivityTimer();
    }
  }

  private setState(next: AppUpdateState): AppUpdateState {
    this.state = next;
    const snapshot: AppUpdateState = { ...this.state };
    this.onStateChange?.(snapshot);
    return snapshot;
  }
}

export function createAppUpdater(
  options: CreateAppUpdaterOptions
): AppUpdaterController {
  const env = options.env ?? process.env;
  const currentVersion =
    options.currentVersion?.trim() ||
    resolveCurrentAppVersion(options.fallbackVersion, env);
  const endpointUrl =
    options.endpointUrl?.trim() || resolveUpdateEndpointUrl(env);

  return new AppUpdaterController({
    currentVersion,
    endpointUrl,
    downloadsDir: options.downloadsDir,
    platform: options.platform,
    arch: options.arch,
    fetchFn: options.fetchFn,
    installDownloadedFileFn: options.installDownloadedFileFn,
    openPathFn: options.openPathFn,
    showItemInFolderFn: options.showItemInFolderFn,
    openExternalFn: options.openExternalFn,
    beforeInstall: options.beforeInstall,
    onBeforeInstallQuit: options.onBeforeInstallQuit,
    onStateChange: options.onStateChange,
    initialCheckDelayMs: options.initialCheckDelayMs,
    checkIntervalMs: options.checkIntervalMs,
    progressThrottleMs: options.progressThrottleMs,
    checkTimeoutMs: options.checkTimeoutMs,
    downloadTimeoutMs: options.downloadTimeoutMs,
    nowFn: options.nowFn,
  });
}
