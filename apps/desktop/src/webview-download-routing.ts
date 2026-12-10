import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DesktopWebViewDownloadItemState,
  DesktopWebViewDownloadResponse,
} from '@chatbot/shared-util-desktop';
import type { DownloadItem, Session, WebContents } from 'electron';

export const MAX_DOWNLOAD_FILENAME_LENGTH = 128;
export const DEFAULT_DOWNLOAD_FILENAME = 'download.bin';
const MAX_COLLISION_ATTEMPTS = 1000;
const WINDOWS_RESERVED_STEM_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i;
const SAFE_EXTENSION_RE = /(\.[A-Za-z0-9]{1,16})$/;

const EXECUTABLE_DOWNLOAD_EXTENSIONS = new Set([
  '.action',
  '.app',
  '.appimage',
  '.applescript',
  '.appx',
  '.bash',
  '.bat',
  '.chm',
  '.cmd',
  '.com',
  '.command',
  '.cpl',
  '.csh',
  '.desktop',
  '.dll',
  '.dmg',
  '.exe',
  '.hta',
  '.img',
  '.inetloc',
  '.inf',
  '.iso',
  '.jar',
  '.js',
  '.jse',
  '.ksh',
  '.lnk',
  '.mpkg',
  '.msc',
  '.msi',
  '.msix',
  '.msp',
  '.pif',
  '.pkg',
  '.ps1',
  '.reg',
  '.scf',
  '.scpt',
  '.scr',
  '.sh',
  '.terminal',
  '.url',
  '.vbe',
  '.vbs',
  '.vhd',
  '.vhdx',
  '.webloc',
  '.workflow',
  '.wsf',
  '.wsh',
  '.zsh',
]);

const UNSAFE_FILENAME_CHAR_RE = /[\\/:*?"<>|]/;

export function sanitizeDownloadFilename(rawName: string): string {
  const baseName = path.basename(rawName || '').trim();
  const stripped = Array.from(baseName, (ch) => {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || UNSAFE_FILENAME_CHAR_RE.test(ch)) {
      return '_';
    }
    return ch;
  })
    .join('')
    .replace(/^[\s.]+/, '')
    .replace(/[\s.]+$/, '');

  if (!stripped || stripped === '.' || stripped === '..') {
    return DEFAULT_DOWNLOAD_FILENAME;
  }

  let candidate = stripped;
  if (WINDOWS_RESERVED_STEM_RE.test(candidate)) {
    candidate = `_${candidate}`;
  }

  if (candidate.length > MAX_DOWNLOAD_FILENAME_LENGTH) {
    const extMatch = SAFE_EXTENSION_RE.exec(candidate);
    const ext = extMatch ? extMatch[1] : '';
    const maxStemLen = Math.max(1, MAX_DOWNLOAD_FILENAME_LENGTH - ext.length);
    candidate = `${candidate.slice(0, maxStemLen)}${ext}`
      .replace(/^[\s.]+/, '')
      .replace(/[\s.]+$/, '');
    if (!candidate) {
      return DEFAULT_DOWNLOAD_FILENAME;
    }
  }

  return candidate;
}

export function isExecutableDownloadPath(filePath: string): boolean {
  const lower = path.basename(filePath).toLowerCase();
  const ext = path.extname(lower);
  return EXECUTABLE_DOWNLOAD_EXTENSIONS.has(ext);
}

export function resolveUniqueSavePath(
  downloadDir: string,
  filename: string,
  reservedPaths: ReadonlySet<string> = new Set()
): string {
  const safeName = sanitizeDownloadFilename(filename);
  const ext = path.extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;

  for (let i = 0; i < MAX_COLLISION_ATTEMPTS; i += 1) {
    const numberedName = i === 0 ? safeName : `${stem} (${i})${ext}`;
    const candidate = path.join(downloadDir, numberedName);
    if (!reservedPaths.has(candidate) && !fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.join(downloadDir, `${stem}-${Date.now()}${ext}`);
}

export interface WebViewDownloadRouterDeps {
  readonly defaultDownloadDir?: string;
  readonly settingsFilePath?: string;
  readonly resolveGuestByWebContentsId: (
    webContentsId: number
  ) => { readonly tabKey: string } | null;
  readonly promptSavePath?: (defaultPath: string) => Promise<string | null>;
  readonly promptDownloadDir?: (currentDir: string) => Promise<string | null>;
  readonly showItemInFolder?: (savePath: string) => boolean;
  readonly onDownloadStateChange: (
    item: DesktopWebViewDownloadItemState
  ) => void;
}

interface TrackedDownloadEntry {
  readonly downloadId: string;
  readonly tabKey: string;
  readonly item: DownloadItem;
  readonly filename: string;
  readonly url: string;
  readonly mimeType: string;
  readonly isExecutable: boolean;
  savePath: string;
  state: DesktopWebViewDownloadItemState['state'];
  awaitingApproval: boolean;
}

export class WebViewDownloadRouter {
  private readonly deps: WebViewDownloadRouterDeps;
  private readonly configuredSessions = new WeakSet<Session>();
  private readonly downloadsById = new Map<string, TrackedDownloadEntry>();
  private readonly reservedPaths = new Set<string>();
  private readonly completedDownloadPaths = new Set<string>();
  private configuredDir: string;
  private nextSeq = 1;

  constructor(deps: WebViewDownloadRouterDeps) {
    this.deps = deps;
    const fallbackDir =
      deps.defaultDownloadDir || path.join(os.homedir(), 'Downloads');
    this.configuredDir = this.loadPersistedDownloadDir() ?? fallbackDir;
  }

  getDownloadDir(): string {
    return this.configuredDir;
  }

  setDownloadDir(dirPath: string): string {
    const trimmed = dirPath.trim();
    if (!trimmed || !path.isAbsolute(trimmed)) {
      throw new Error('Download directory must be an absolute path');
    }
    const resolved = path.resolve(trimmed);
    fs.mkdirSync(resolved, { recursive: true });
    this.configuredDir = resolved;
    this.persistDownloadDir(resolved);
    return resolved;
  }

  async chooseDownloadDir(): Promise<string | null> {
    if (!this.deps.promptDownloadDir) {
      return null;
    }
    const picked = await this.deps.promptDownloadDir(this.configuredDir);
    if (!picked) {
      return null;
    }
    return this.setDownloadDir(picked);
  }

  showDownloadedItem(savePath: string): boolean {
    if (!savePath.trim()) {
      return false;
    }
    const resolved = path.resolve(savePath);
    if (!this.completedDownloadPaths.has(resolved)) {
      return false;
    }
    if (!fs.existsSync(resolved)) {
      return false;
    }
    return this.deps.showItemInFolder?.(resolved) ?? false;
  }

  configureSession(targetSession: Session): () => void {
    if (this.configuredSessions.has(targetSession)) {
      return () => undefined;
    }
    this.configuredSessions.add(targetSession);

    const onWillDownload = (
      _event: Electron.Event,
      item: DownloadItem,
      webContents: WebContents
    ): void => {
      const guest = this.deps.resolveGuestByWebContentsId(webContents.id);
      if (!guest) {
        return;
      }

      const rawName = item.getFilename();
      const safeName = sanitizeDownloadFilename(rawName);
      try {
        fs.mkdirSync(this.configuredDir, { recursive: true });
      } catch {
        try {
          item.cancel();
        } catch {
          // Ignore cancel errors on already terminated items.
        }
        return;
      }
      const savePath = resolveUniqueSavePath(
        this.configuredDir,
        safeName,
        this.reservedPaths
      );
      this.reservedPaths.add(savePath);
      item.setSavePath(savePath);

      const isExecutable = isExecutableDownloadPath(savePath);
      const downloadId = `wv-dl-${this.nextSeq++}`;

      const entry: TrackedDownloadEntry = {
        downloadId,
        tabKey: guest.tabKey,
        item,
        filename: safeName,
        url: item.getURL(),
        mimeType: item.getMimeType(),
        isExecutable,
        savePath,
        state: isExecutable ? 'awaiting-approval' : 'progressing',
        awaitingApproval: isExecutable,
      };
      this.downloadsById.set(downloadId, entry);

      if (isExecutable) {
        item.pause();
      }

      const emitSnapshot = (): void => {
        this.deps.onDownloadStateChange({
          downloadId: entry.downloadId,
          tabKey: entry.tabKey,
          filename: path.basename(entry.savePath),
          url: entry.url,
          savePath: entry.savePath,
          mimeType: entry.mimeType,
          receivedBytes: item.getReceivedBytes(),
          totalBytes: item.getTotalBytes(),
          isExecutable: entry.isExecutable,
          state: entry.state,
        });
      };

      item.on('updated', (_e, itemState) => {
        if (entry.awaitingApproval && item.isPaused()) {
          return;
        }
        entry.state =
          itemState === 'interrupted' ? 'interrupted' : 'progressing';
        emitSnapshot();
      });

      item.once('done', (_e, doneState) => {
        this.reservedPaths.delete(entry.savePath);
        entry.awaitingApproval = false;
        if (doneState === 'completed') {
          entry.state = 'completed';
          this.completedDownloadPaths.add(path.resolve(entry.savePath));
        } else if (doneState === 'cancelled') {
          entry.state = 'cancelled';
        } else {
          entry.state = 'interrupted';
        }
        emitSnapshot();
        this.downloadsById.delete(downloadId);
      });

      emitSnapshot();
    };

    targetSession.on('will-download', onWillDownload);
    return () => {
      targetSession.off('will-download', onWillDownload);
      this.configuredSessions.delete(targetSession);
    };
  }

  async respond(response: DesktopWebViewDownloadResponse): Promise<boolean> {
    const entry = this.downloadsById.get(response.downloadId);
    if (!entry) {
      return false;
    }

    if (response.action === 'cancel') {
      entry.awaitingApproval = false;
      this.reservedPaths.delete(entry.savePath);
      entry.item.cancel();
      return true;
    }

    if (response.action === 'save-as' && this.deps.promptSavePath) {
      const nextPath = await this.deps.promptSavePath(entry.savePath);
      if (!nextPath || this.downloadsById.get(response.downloadId) !== entry) {
        return false;
      }
      this.reservedPaths.delete(entry.savePath);
      entry.savePath = path.resolve(nextPath);
      this.reservedPaths.add(entry.savePath);
      entry.item.setSavePath(entry.savePath);
    }

    if (this.downloadsById.get(response.downloadId) !== entry) {
      return false;
    }

    entry.awaitingApproval = false;
    entry.state = 'progressing';
    if (entry.item.isPaused()) {
      entry.item.resume();
    }
    this.deps.onDownloadStateChange({
      downloadId: entry.downloadId,
      tabKey: entry.tabKey,
      filename: path.basename(entry.savePath),
      url: entry.url,
      savePath: entry.savePath,
      mimeType: entry.mimeType,
      receivedBytes: entry.item.getReceivedBytes(),
      totalBytes: entry.item.getTotalBytes(),
      isExecutable: entry.isExecutable,
      state: entry.state,
    });
    return true;
  }

  dispose(): void {
    for (const entry of [...this.downloadsById.values()]) {
      try {
        if (entry.awaitingApproval) {
          entry.item.cancel();
        }
      } catch {
        // Ignore teardown errors on closed items.
      }
    }
    this.downloadsById.clear();
    this.reservedPaths.clear();
    this.completedDownloadPaths.clear();
  }

  private loadPersistedDownloadDir(): string | null {
    const settingsPath = this.deps.settingsFilePath;
    if (!settingsPath || !fs.existsSync(settingsPath)) {
      return null;
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(settingsPath, 'utf-8')
      ) as Record<string, unknown>;
      const raw = parsed?.downloadDir;
      if (typeof raw === 'string' && path.isAbsolute(raw.trim())) {
        return path.resolve(raw.trim());
      }
    } catch {
      // Ignore corrupt persisted settings.
    }
    return null;
  }

  private persistDownloadDir(dirPath: string): void {
    const settingsPath = this.deps.settingsFilePath;
    if (!settingsPath) {
      return;
    }
    try {
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(
        settingsPath,
        JSON.stringify({ downloadDir: dirPath }, null, 2),
        'utf-8'
      );
    } catch {
      // Best-effort persistence.
    }
  }
}
