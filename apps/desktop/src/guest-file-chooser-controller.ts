import type { DesktopWebViewUploadNotice } from '@chatbot/shared-util-desktop';
import type { WebContents } from 'electron';
import { ensureGuestDebuggerAttached } from './guest-debugger';
import {
  isProtectedAutomationUrl,
  validateUploadFiles,
} from './webview-upload-validation';

export interface GuestFileChooserControllerDeps {
  readonly isSuppressed: (tabKey: string) => boolean;
  readonly openFileDialog: (options: {
    readonly multiple: boolean;
  }) => Promise<readonly string[] | null>;
  readonly onUploadNotice: (notice: DesktopWebViewUploadNotice) => void;
}

interface AttachedFileChooserRecord {
  readonly tabKey: string;
  readonly wc: WebContents;
  interceptEnabled: boolean;
  inFlightSync?: Promise<void>;
  inFlightChooser: boolean;
}

export class GuestFileChooserController {
  private readonly deps: GuestFileChooserControllerDeps;
  private readonly records = new Map<number, AttachedFileChooserRecord>();

  constructor(deps: GuestFileChooserControllerDeps) {
    this.deps = deps;
  }

  attachGuestWebContents(wc: WebContents, tabKey: string): () => void {
    const dbg = wc.debugger;
    if (!dbg || typeof dbg.attach !== 'function') {
      return () => undefined;
    }

    const rec: AttachedFileChooserRecord = {
      tabKey,
      wc,
      interceptEnabled: false,
      inFlightChooser: false,
    };
    this.records.set(wc.id, rec);

    const onDebuggerMessage = (
      _event: Electron.Event,
      method: string,
      params: Record<string, unknown>
    ): void => {
      if (method === 'Page.fileChooserOpened') {
        void this.handleFileChooserOpened(rec, params);
      }
    };

    const onDebuggerDetach = (): void => {
      rec.interceptEnabled = false;
    };

    const onNavigate = (): void => {
      void this.syncInterception(rec);
    };

    dbg.on('message', onDebuggerMessage);
    dbg.on('detach', onDebuggerDetach);
    wc.on('did-navigate', onNavigate);
    wc.on('did-finish-load', onNavigate);

    void this.syncInterception(rec);

    return () => {
      this.records.delete(wc.id);
      if (!wc.isDestroyed() && typeof wc.removeListener === 'function') {
        wc.removeListener('did-navigate', onNavigate);
        wc.removeListener('did-finish-load', onNavigate);
      }
      if (typeof dbg.removeListener === 'function') {
        dbg.removeListener('message', onDebuggerMessage);
        dbg.removeListener('detach', onDebuggerDetach);
      }
      if (rec.interceptEnabled && dbg.isAttached?.()) {
        void dbg
          .sendCommand('Page.setInterceptFileChooserDialog', {
            enabled: false,
          })
          .catch(() => undefined);
      }
    };
  }

  syncTab(tabKey: string): void {
    for (const rec of this.records.values()) {
      if (rec.tabKey === tabKey) {
        void this.syncInterception(rec);
      }
    }
  }

  private isOnProtectedOrigin(wc: WebContents): boolean {
    if (wc.isDestroyed()) {
      return false;
    }
    if (isProtectedAutomationUrl(wc.getURL?.() || '')) {
      return true;
    }
    const mainFrame = wc.mainFrame;
    const subframes = mainFrame?.framesInSubtree;
    const frames = [
      ...(mainFrame ? [mainFrame] : []),
      ...(Array.isArray(subframes) ? subframes : []),
    ];
    return frames.some(
      (frame) =>
        frame &&
        !frame.isDestroyed?.() &&
        (isProtectedAutomationUrl(frame.url || '') ||
          isProtectedAutomationUrl(frame.origin || ''))
    );
  }

  private async syncInterception(
    rec: AttachedFileChooserRecord
  ): Promise<void> {
    if (rec.inFlightSync) {
      return rec.inFlightSync;
    }

    const task = (async () => {
      const wc = rec.wc;
      const dbg = wc.debugger;
      if (!dbg || wc.isDestroyed()) {
        return;
      }

      const url = wc.getURL?.() || '';
      if (!url || /^about:/i.test(url)) {
        return;
      }

      // Never instrument protected Identity Provider or payment pages for custom file upload interception.
      if (this.isOnProtectedOrigin(wc)) {
        if (rec.interceptEnabled && dbg.isAttached?.()) {
          await dbg
            .sendCommand('Page.setInterceptFileChooserDialog', {
              enabled: false,
            })
            .catch(() => undefined);
          rec.interceptEnabled = false;
        }
        return;
      }

      if (!ensureGuestDebuggerAttached(dbg)) {
        return;
      }

      if (rec.interceptEnabled) {
        return;
      }

      try {
        await dbg.sendCommand('Page.enable');
        await dbg.sendCommand('Page.setInterceptFileChooserDialog', {
          enabled: true,
        });
        rec.interceptEnabled = true;
      } catch {
        rec.interceptEnabled = false;
      }
    })().finally(() => {
      rec.inFlightSync = undefined;
    });

    rec.inFlightSync = task;
    return task;
  }

  private async handleFileChooserOpened(
    rec: AttachedFileChooserRecord,
    params: Record<string, unknown>
  ): Promise<void> {
    const wc = rec.wc;
    const dbg = wc.debugger;
    const backendNodeId =
      typeof params.backendNodeId === 'number' && params.backendNodeId > 0
        ? params.backendNodeId
        : undefined;

    if (!dbg || wc.isDestroyed() || backendNodeId === undefined) {
      return;
    }

    if (rec.inFlightChooser) {
      return;
    }

    const clearChooser = async (): Promise<void> => {
      await dbg
        .sendCommand('DOM.setFileInputFiles', { files: [], backendNodeId })
        .catch(() => undefined);
    };

    if (this.deps.isSuppressed(rec.tabKey) || this.isOnProtectedOrigin(wc)) {
      await clearChooser();
      return;
    }

    rec.inFlightChooser = true;
    try {
      const multiple = params.mode === 'selectMultiple';
      const pickedFiles = await this.deps.openFileDialog({ multiple });
      // On user cancel, leave any previously selected files untouched instead of wiping them.
      if (wc.isDestroyed() || !pickedFiles || pickedFiles.length === 0) {
        return;
      }

      const validation = validateUploadFiles(pickedFiles);
      if (!validation.ok) {
        this.deps.onUploadNotice({
          tabKey: rec.tabKey,
          reason: validation.reason,
        });
        await clearChooser();
        return;
      }

      await dbg
        .sendCommand('DOM.setFileInputFiles', {
          files: validation.files.map((item) => item.path),
          backendNodeId,
        })
        .catch(() => undefined);
    } finally {
      rec.inFlightChooser = false;
    }
  }
}
