import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CRASH_BACKOFF_DELAYS_MS = [
  1_000,
  2_000,
  5_000,
  15_000,
  30_000,
] as const;
export const DEFAULT_CRASH_MAX_ATTEMPTS = 5;
export const DEFAULT_CRASH_WINDOW_MS = 120_000;
export const DEFAULT_HEALTHY_RESET_MS = 60_000;

export class AsyncOperationGate {
  private completion: Promise<void> = Promise.resolve();
  private activeToken: symbol | null = null;
  private readonly context = new AsyncLocalStorage<symbol>();
  private queuedCount = 0;

  get isBusy(): boolean {
    return this.activeToken !== null || this.queuedCount > 0;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const current = this.context.getStore();
    if (current !== undefined && current === this.activeToken) {
      throw new Error(
        'AsyncOperationGate.run cannot be re-entered from inside a gated operation'
      );
    }

    const previous = this.completion;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.queuedCount += 1;
    this.completion = previous.then(
      () => gate,
      () => gate
    );

    await previous;
    this.queuedCount -= 1;

    const token = Symbol('gated-op');
    this.activeToken = token;
    try {
      return await this.context.run(token, fn);
    } finally {
      if (this.activeToken === token) {
        this.activeToken = null;
      }
      release();
    }
  }
}

export interface CrashBackoffPolicyOptions {
  readonly backoffDelaysMs?: readonly number[];
  readonly maxCrashesInWindow?: number;
  readonly crashWindowMs?: number;
  readonly healthyResetMs?: number;
  readonly nowFn?: () => number;
}

export interface CrashBackoffDecision {
  readonly shouldRestart: boolean;
  readonly delayMs: number;
  readonly attempt: number;
  readonly maxAttempts: number;
}

export class CrashBackoffPolicy {
  private readonly backoffDelaysMs: readonly number[];
  private readonly maxCrashesInWindow: number;
  private readonly crashWindowMs: number;
  private readonly healthyResetMs: number;
  private readonly nowFn: () => number;

  private startedAt: number | null = null;
  private crashTimestamps: number[] = [];

  constructor(options: CrashBackoffPolicyOptions = {}) {
    this.backoffDelaysMs =
      options.backoffDelaysMs && options.backoffDelaysMs.length > 0
        ? options.backoffDelaysMs
        : DEFAULT_CRASH_BACKOFF_DELAYS_MS;
    this.maxCrashesInWindow =
      options.maxCrashesInWindow ?? DEFAULT_CRASH_MAX_ATTEMPTS;
    this.crashWindowMs = options.crashWindowMs ?? DEFAULT_CRASH_WINDOW_MS;
    this.healthyResetMs = options.healthyResetMs ?? DEFAULT_HEALTHY_RESET_MS;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  markRunning(now: number = this.nowFn()): void {
    this.startedAt = now;
  }

  reset(): void {
    this.startedAt = null;
    this.crashTimestamps = [];
  }

  recordCrash(now: number = this.nowFn()): CrashBackoffDecision {
    if (
      this.startedAt !== null &&
      now - this.startedAt >= this.healthyResetMs
    ) {
      this.crashTimestamps = [];
    }
    this.startedAt = null;

    const cutoff = now - this.crashWindowMs;
    this.crashTimestamps = this.crashTimestamps.filter((ts) => ts > cutoff);
    this.crashTimestamps.push(now);

    const attempt = this.crashTimestamps.length;
    if (attempt > this.maxCrashesInWindow) {
      return {
        shouldRestart: false,
        delayMs: 0,
        attempt,
        maxAttempts: this.maxCrashesInWindow,
      };
    }

    const delayMs =
      this.backoffDelaysMs[
        Math.min(attempt - 1, this.backoffDelaysMs.length - 1)
      ] ?? 1_000;

    return {
      shouldRestart: true,
      delayMs,
      attempt,
      maxAttempts: this.maxCrashesInWindow,
    };
  }
}

export function parsePid(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const pid = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

export function readPidFile(pidFilePath: string): number | null {
  try {
    const raw = fs.readFileSync(pidFilePath, 'utf8');
    return parsePid(raw);
  } catch {
    return null;
  }
}

export function writePidFileAtomic(pidFilePath: string, pid: number): void {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return;
  }
  try {
    fs.mkdirSync(path.dirname(pidFilePath), { recursive: true });
    const tempPath = `${pidFilePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, `${pid}\n`, 'utf8');
    fs.renameSync(tempPath, pidFilePath);
  } catch {
    // Non-fatal: runtime child handle still tracks the managed process.
  }
}

export function removePidFileSafe(pidFilePath: string): void {
  try {
    fs.rmSync(pidFilePath, { force: true });
  } catch {
    // Ignore ENOENT or permission errors on best-effort cleanup.
  }
}

export function isProcessAlive(
  pid: number,
  killFn: (pid: number, signal?: NodeJS.Signals | number) => unknown = process.kill
): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    killFn(pid, 0);
    return true;
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? (error as NodeJS.ErrnoException).code
        : undefined;
    // Only ESRCH proves the PID is absent; EPERM means it exists under another user.
    return code !== 'ESRCH';
  }
}

export type ExecFileCallbackLike = (
  file: string,
  args: readonly string[],
  options: { readonly windowsHide?: boolean; readonly timeout?: number },
  callback: (error: Error | null) => void
) => void;

export interface TerminateProcessTreeOptions {
  readonly platform?: NodeJS.Platform;
  readonly force?: boolean;
  readonly execFileFn?: ExecFileCallbackLike;
  readonly killFn?: (pid: number, signal?: NodeJS.Signals | number) => unknown;
}

export function terminateProcessTree(
  pid: number,
  options: TerminateProcessTreeOptions = {}
): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return Promise.resolve();
  }
  const platform = options.platform ?? process.platform;
  const killFn = options.killFn ?? process.kill;

  if (platform === 'win32') {
    const execFn: ExecFileCallbackLike =
      options.execFileFn ??
      ((file, args, opts, cb) => {
        execFile(file, [...args], opts, (err) => cb(err));
      });
    return new Promise<void>((resolve) => {
      execFn(
        'taskkill',
        ['/PID', String(pid), '/T', '/F'],
        { windowsHide: true, timeout: 5_000 },
        (err) => {
          if (err) {
            try {
              killFn(pid, 'SIGKILL');
            } catch {
              // Process already exited.
            }
          }
          resolve();
        }
      );
    });
  }

  try {
    killFn(pid, options.force ? 'SIGKILL' : 'SIGTERM');
  } catch {
    // Process already exited.
  }
  return Promise.resolve();
}

export async function stopPidGracefully(
  pid: number,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly graceMs?: number;
    readonly pollIntervalMs?: number;
    readonly execFileFn?: ExecFileCallbackLike;
    readonly killFn?: (pid: number, signal?: NodeJS.Signals | number) => unknown;
  } = {}
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const killFn = options.killFn ?? process.kill;
  if (!isProcessAlive(pid, killFn)) {
    return;
  }

  if (platform === 'win32') {
    await terminateProcessTree(pid, {
      platform,
      force: true,
      execFileFn: options.execFileFn,
      killFn,
    });
    return;
  }

  await terminateProcessTree(pid, { platform, force: false, killFn });

  const graceMs = options.graceMs ?? 3_000;
  const pollIntervalMs = options.pollIntervalMs ?? 80;
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid, killFn)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  if (isProcessAlive(pid, killFn)) {
    await terminateProcessTree(pid, { platform, force: true, killFn });
  }
}
