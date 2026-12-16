export interface HubRenderProcessGoneDetails {
  readonly reason?: string;
  readonly exitCode?: number;
}

export interface RecoverableHubWebContents {
  readonly isDestroyed: () => boolean;
  readonly reload: () => void;
  on(
    event: 'render-process-gone',
    listener: (event: unknown, details: HubRenderProcessGoneDetails) => void
  ): unknown;
  on(event: 'unresponsive' | 'responsive' | 'destroyed', listener: () => void): unknown;
  off?(
    event: 'render-process-gone',
    listener: (event: unknown, details: HubRenderProcessGoneDetails) => void
  ): unknown;
  off?(event: 'unresponsive' | 'responsive' | 'destroyed', listener: () => void): unknown;
}

export interface HubRendererRecoveryOptions {
  readonly isQuitting?: () => boolean;
  readonly onRendererGone?: (details: HubRenderProcessGoneDetails) => void;
  readonly maxReloadsPerWindow?: number;
  readonly reloadWindowMs?: number;
  readonly unresponsiveGraceMs?: number;
  readonly nowFn?: () => number;
  readonly logWarn?: (message: string) => void;
}

const DEFAULT_MAX_RELOADS = 2;
const DEFAULT_RELOAD_WINDOW_MS = 60_000;
const DEFAULT_UNRESPONSIVE_GRACE_MS = 3_000;

function isRecoverableGoneReason(reason: string | undefined): boolean {
  if (!reason) {
    return true;
  }
  return reason !== 'clean-exit' && reason !== 'killed';
}

export function installHubRendererRecovery(
  webContents: RecoverableHubWebContents,
  options: HubRendererRecoveryOptions = {}
): () => void {
  const maxReloads = options.maxReloadsPerWindow ?? DEFAULT_MAX_RELOADS;
  const reloadWindowMs = options.reloadWindowMs ?? DEFAULT_RELOAD_WINDOW_MS;
  const unresponsiveGraceMs =
    options.unresponsiveGraceMs ?? DEFAULT_UNRESPONSIVE_GRACE_MS;
  const nowFn = options.nowFn ?? (() => Date.now());
  const logWarn =
    options.logWarn ??
    ((message: string) => {
      console.warn(message);
    });

  let reloadTimestamps: number[] = [];
  let unresponsiveTimer: ReturnType<typeof setTimeout> | null = null;

  const clearUnresponsiveTimer = (): void => {
    if (unresponsiveTimer !== null) {
      clearTimeout(unresponsiveTimer);
      unresponsiveTimer = null;
    }
  };

  const tryAutoReload = (trigger: string): boolean => {
    if (options.isQuitting?.() || webContents.isDestroyed()) {
      return false;
    }
    const now = nowFn();
    const cutoff = now - reloadWindowMs;
    reloadTimestamps = reloadTimestamps.filter((ts) => ts > cutoff);
    if (reloadTimestamps.length >= maxReloads) {
      logWarn(
        `[desktop] Hub renderer ${trigger}: auto-reload skipped (limit ${maxReloads} reloads per ${reloadWindowMs}ms reached)`
      );
      return false;
    }
    reloadTimestamps.push(now);
    logWarn(
      `[desktop] Hub renderer ${trigger}: reloading (${reloadTimestamps.length}/${maxReloads} in window)`
    );
    try {
      webContents.reload();
      return true;
    } catch (error) {
      logWarn(
        `[desktop] Hub renderer reload failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
  };

  const onRenderProcessGone = (
    _event: unknown,
    rawDetails?: HubRenderProcessGoneDetails
  ): void => {
    clearUnresponsiveTimer();
    const details: HubRenderProcessGoneDetails = rawDetails ?? {};
    options.onRendererGone?.(details);
    const reason = details.reason ?? 'unknown';
    const exitCode = details.exitCode ?? -1;
    if (!isRecoverableGoneReason(details.reason)) {
      return;
    }
    tryAutoReload(`render-process-gone (reason=${reason}, exitCode=${exitCode})`);
  };

  const onUnresponsive = (): void => {
    if (options.isQuitting?.() || webContents.isDestroyed()) {
      return;
    }
    if (unresponsiveTimer !== null) {
      return;
    }
    logWarn('[desktop] Hub renderer became unresponsive; scheduling recovery reload');
    if (unresponsiveGraceMs <= 0) {
      tryAutoReload('unresponsive');
      return;
    }
    unresponsiveTimer = setTimeout(() => {
      unresponsiveTimer = null;
      tryAutoReload('unresponsive');
    }, unresponsiveGraceMs);
    unresponsiveTimer.unref?.();
  };

  const onResponsive = (): void => {
    clearUnresponsiveTimer();
  };

  const onDestroyed = (): void => {
    clearUnresponsiveTimer();
  };

  webContents.on('render-process-gone', onRenderProcessGone);
  webContents.on('unresponsive', onUnresponsive);
  webContents.on('responsive', onResponsive);
  webContents.on('destroyed', onDestroyed);

  return () => {
    clearUnresponsiveTimer();
    webContents.off?.('render-process-gone', onRenderProcessGone);
    webContents.off?.('unresponsive', onUnresponsive);
    webContents.off?.('responsive', onResponsive);
    webContents.off?.('destroyed', onDestroyed);
  };
}
