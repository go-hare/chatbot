import type {
  DesktopWebViewDialogKind,
  DesktopWebViewDialogRequest,
  DesktopWebViewDialogResponse,
} from '@chatbot/shared-util-desktop';
import type { IpcMainEvent, WebContents } from 'electron';
import { isProtectedAutomationUrl } from './webview-upload-validation';

export const DEFAULT_GUEST_DIALOG_TIMEOUT_MS = 5 * 60_000;
export const MAX_GUEST_DIALOG_MESSAGE_LENGTH = 2000;
export const GUEST_DIALOG_RATE_LIMIT_MAX = 5;
export const GUEST_DIALOG_RATE_LIMIT_WINDOW_MS = 10_000;

type AllowedSyncDialogKind = Exclude<DesktopWebViewDialogKind, 'beforeunload'>;

export interface GuestDialogHostLookupResult {
  readonly tabKey: string;
  readonly url: string;
  readonly visible: boolean;
}

export interface GuestDialogControllerDeps {
  readonly resolveGuestByWebContentsId: (
    webContentsId: number
  ) => GuestDialogHostLookupResult | null;
  readonly sendDialogRequest: (request: DesktopWebViewDialogRequest) => void;
  readonly onPromptOpenChange?: (tabKey: string, open: boolean) => void;
  readonly timeoutMs?: number;
  readonly rateLimitMax?: number;
  readonly rateLimitWindowMs?: number;
  readonly now?: () => number;
}

interface PendingDialogEntry {
  readonly requestId: string;
  readonly tabKey: string;
  readonly kind: AllowedSyncDialogKind;
  readonly settle: (accepted: boolean, promptValue?: string | null) => void;
}

function clampDialogText(value: unknown): string {
  return typeof value === 'string'
    ? value.slice(0, MAX_GUEST_DIALOG_MESSAGE_LENGTH)
    : '';
}

function parseAllowedSyncDialogKind(
  value: unknown
): AllowedSyncDialogKind | null {
  return value === 'alert' || value === 'confirm' || value === 'prompt'
    ? value
    : null;
}

function deriveTrustedOrigin(
  senderFrameUrl: unknown,
  fallbackUrl: string
): string {
  for (const candidate of [senderFrameUrl, fallbackUrl]) {
    if (typeof candidate !== 'string' || !candidate.trim()) {
      continue;
    }
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
      return parsed.protocol.replace(/:$/, '') || 'unknown';
    } catch {
      // Ignore malformed candidate strings.
    }
  }
  return 'unknown';
}

function parseSyncPayload(raw: unknown): {
  readonly kind: AllowedSyncDialogKind;
  readonly message: string;
  readonly defaultValue: string;
} | null {
  if (typeof raw !== 'string') {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const kind = parseAllowedSyncDialogKind(parsed?.kind);
    if (!kind) {
      return null;
    }
    return {
      kind,
      message: clampDialogText(parsed?.message),
      defaultValue: clampDialogText(parsed?.defaultValue),
    };
  } catch {
    return null;
  }
}

function isProtectedDialogOrigin(
  sender: WebContents,
  senderFrameUrl: string,
  guestUrl: string
): boolean {
  if (
    isProtectedAutomationUrl(senderFrameUrl) ||
    isProtectedAutomationUrl(guestUrl) ||
    isProtectedAutomationUrl(sender.getURL?.() || '')
  ) {
    return true;
  }
  const mainFrame = sender.mainFrame;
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

function setSyncReturnValue(
  event: IpcMainEvent,
  value: { readonly accepted: boolean; readonly value: string | null }
): void {
  try {
    event.returnValue = value;
  } catch {
    // Ignore errors when sender frame has already been destroyed.
  }
}

export class GuestDialogController {
  private readonly deps: GuestDialogControllerDeps;
  private readonly timeoutMs: number;
  private readonly rateLimitMax: number;
  private readonly rateLimitWindowMs: number;
  private readonly nowFn: () => number;
  private readonly pendingByRequestId = new Map<string, PendingDialogEntry>();
  private readonly pendingByTabKey = new Map<string, PendingDialogEntry>();
  private readonly dialogTimestampsByTabKey = new Map<string, number[]>();
  private nextSeq = 1;

  constructor(deps: GuestDialogControllerDeps) {
    this.deps = deps;
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_GUEST_DIALOG_TIMEOUT_MS;
    this.rateLimitMax = deps.rateLimitMax ?? GUEST_DIALOG_RATE_LIMIT_MAX;
    this.rateLimitWindowMs =
      deps.rateLimitWindowMs ?? GUEST_DIALOG_RATE_LIMIT_WINDOW_MS;
    this.nowFn = deps.now ?? (() => Date.now());
  }

  attachGuestWebContents(wc: WebContents, tabKey: string): () => void {
    const onAbort = (): void => {
      this.cancelForTab(tabKey);
    };

    const onWillPreventUnload = (event: Electron.Event): void => {
      // Unblock beforeunload traps so guest pages can never deadlock navigation or closing.
      event.preventDefault();
    };

    wc.on('did-navigate', onAbort);
    wc.on('render-process-gone', onAbort);
    wc.on('destroyed', onAbort);
    wc.on('will-prevent-unload', onWillPreventUnload);

    return () => {
      this.cancelForTab(tabKey);
      this.dialogTimestampsByTabKey.delete(tabKey);
      if (wc.isDestroyed() || typeof wc.removeListener !== 'function') {
        return;
      }
      wc.removeListener('did-navigate', onAbort);
      wc.removeListener('render-process-gone', onAbort);
      wc.removeListener('destroyed', onAbort);
      wc.removeListener('will-prevent-unload', onWillPreventUnload);
    };
  }

  handleSyncIpc(event: IpcMainEvent, rawPayload: unknown): void {
    const sender = event.sender;
    const guestInfo = this.deps.resolveGuestByWebContentsId(sender.id);
    if (!guestInfo || sender.isDestroyed() || !guestInfo.visible) {
      setSyncReturnValue(event, { accepted: false, value: null });
      return;
    }

    const senderFrameUrl =
      typeof event.senderFrame?.url === 'string' ? event.senderFrame.url : '';
    if (isProtectedDialogOrigin(sender, senderFrameUrl, guestInfo.url)) {
      setSyncReturnValue(event, { accepted: false, value: null });
      return;
    }

    const parsed = parseSyncPayload(rawPayload);
    if (!parsed) {
      setSyncReturnValue(event, { accepted: false, value: null });
      return;
    }

    const tabKey = guestInfo.tabKey;
    if (!this.consumeRateLimitSlot(tabKey)) {
      setSyncReturnValue(event, { accepted: false, value: null });
      return;
    }

    // Supersede any stale dialog still open on this tab.
    this.cancelForTab(tabKey);

    const requestId = `guest-dlg-${this.nextSeq++}`;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (this.pendingByRequestId.get(requestId) === pendingEntry) {
        this.pendingByRequestId.delete(requestId);
      }
      if (this.pendingByTabKey.get(tabKey) === pendingEntry) {
        this.pendingByTabKey.delete(tabKey);
        this.deps.onPromptOpenChange?.(tabKey, false);
      }
    };

    const settle = (
      accepted: boolean,
      promptValue?: string | null
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      setSyncReturnValue(event, {
        accepted: Boolean(accepted),
        value:
          accepted && parsed.kind === 'prompt'
            ? typeof promptValue === 'string'
              ? clampDialogText(promptValue)
              : ''
            : null,
      });
    };

    const pendingEntry: PendingDialogEntry = {
      requestId,
      tabKey,
      kind: parsed.kind,
      settle,
    };

    this.pendingByRequestId.set(requestId, pendingEntry);
    this.pendingByTabKey.set(tabKey, pendingEntry);
    this.deps.onPromptOpenChange?.(tabKey, true);

    timer = setTimeout(() => {
      settle(parsed.kind === 'alert', null);
    }, this.timeoutMs);
    timer.unref?.();

    try {
      this.deps.sendDialogRequest({
        requestId,
        tabKey,
        kind: parsed.kind,
        message: parsed.message,
        defaultValue: parsed.defaultValue,
        origin: deriveTrustedOrigin(senderFrameUrl, guestInfo.url),
      });
    } catch {
      settle(parsed.kind === 'alert', null);
    }
  }

  respond(response: DesktopWebViewDialogResponse): boolean {
    const entry = this.pendingByRequestId.get(response.requestId);
    if (!entry) {
      return false;
    }
    entry.settle(Boolean(response.accepted), response.promptValue);
    return true;
  }

  cancelForTab(tabKey: string): void {
    const entry = this.pendingByTabKey.get(tabKey);
    if (!entry) {
      return;
    }
    entry.settle(entry.kind === 'alert', null);
  }

  dispose(): void {
    for (const entry of [...this.pendingByRequestId.values()]) {
      entry.settle(entry.kind === 'alert', null);
    }
    this.pendingByRequestId.clear();
    this.pendingByTabKey.clear();
    this.dialogTimestampsByTabKey.clear();
  }

  private consumeRateLimitSlot(tabKey: string): boolean {
    const now = this.nowFn();
    const cutoff = now - this.rateLimitWindowMs;
    const recent = (this.dialogTimestampsByTabKey.get(tabKey) ?? []).filter(
      (ts) => ts > cutoff
    );
    if (recent.length >= this.rateLimitMax) {
      this.dialogTimestampsByTabKey.set(tabKey, recent);
      return false;
    }
    recent.push(now);
    this.dialogTimestampsByTabKey.set(tabKey, recent);
    return true;
  }
}
