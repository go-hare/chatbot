import {
  execFile,
  spawn,
  type ChildProcess,
} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CuaDriverPermissionKind,
  CuaDriverPermissionState,
  CuaDriverRunState,
  CuaDriverStatus,
} from '@chatbot/shared-util-desktop';

const HOST_BUNDLE_ID = 'com.chatbot.desktop';
const START_READY_TIMEOUT_MS = 8_000;
const STOP_GRACE_MS = 3_000;
const VERSION_TIMEOUT_MS = 4_000;

export interface ResolveCuaDriverBinaryOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly resourcesPath?: string;
  readonly devWorkspaceRoot?: string;
}

export interface ResolvedCuaDriverBinary {
  readonly binaryPath: string;
  readonly bundled: boolean;
}

export function cuaDriverBinaryName(
  platform: NodeJS.Platform = process.platform
): string {
  return platform === 'win32' ? 'cua-driver.exe' : 'cua-driver';
}

function isExecutableFile(
  filePath: string,
  platform: NodeJS.Platform
): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return false;
    }
    if (platform !== 'win32') {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveCuaDriverBinary(
  options: ResolveCuaDriverBinaryOptions = {}
): ResolvedCuaDriverBinary | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const binName = cuaDriverBinaryName(platform);

  const explicit = env['CHATBOT_CUA_DRIVER_BIN']?.trim();
  if (explicit && isExecutableFile(explicit, platform)) {
    return { binaryPath: explicit, bundled: false };
  }

  if (options.resourcesPath) {
    const bundledPath = path.join(options.resourcesPath, 'bin', binName);
    if (isExecutableFile(bundledPath, platform)) {
      return { binaryPath: bundledPath, bundled: true };
    }
  }

  if (options.devWorkspaceRoot) {
    const devCacheBin = path.join(
      options.devWorkspaceRoot,
      '.cache',
      'cua-driver',
      'bin',
      binName
    );
    if (isExecutableFile(devCacheBin, platform)) {
      return { binaryPath: devCacheBin, bundled: true };
    }
  }

  const rawPath = env['PATH'] ?? '';
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of rawPath.split(sep)) {
    const trimmed = dir.trim();
    if (!trimmed) {
      continue;
    }
    const candidate = path.join(trimmed, binName);
    if (isExecutableFile(candidate, platform)) {
      return { binaryPath: candidate, bundled: false };
    }
  }

  return null;
}

export function resolveCuaDriverSocketPath(
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === 'win32') {
    const user = (process.env['USERNAME'] || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
    return `\\\\.\\pipe\\chatbot-cua-driver-${user}`;
  }
  const uid =
    typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  return path.join(os.tmpdir(), `chatbot-cua-driver-${uid}.sock`);
}

export interface CuaDriverManagerOptions {
  readonly userDataDir: string;
  readonly resourcesPath?: string;
  readonly devWorkspaceRoot?: string;
  readonly platform?: NodeJS.Platform;
  readonly checkPermissions?: () => CuaDriverPermissionState;
  readonly openPermissions?: (kind: CuaDriverPermissionKind) => Promise<void>;
}

interface PersistedCuaDriverPrefs {
  readonly enabled: boolean;
}

export class CuaDriverManager {
  private readonly userDataDir: string;
  private readonly prefsPath: string;
  private readonly pidFilePath: string;
  private readonly resourcesPath?: string;
  private readonly devWorkspaceRoot?: string;
  private readonly platform: NodeJS.Platform;
  private readonly checkPermissionsFn: () => CuaDriverPermissionState;
  private readonly openPermissionsFn: (
    kind: CuaDriverPermissionKind
  ) => Promise<void>;

  private readonly listeners = new Set<(status: CuaDriverStatus) => void>();
  private child: ChildProcess | null = null;
  private startPromise: Promise<CuaDriverStatus> | null = null;
  private stopPromise: Promise<void> | null = null;
  private stopping = false;

  private state: CuaDriverRunState = 'stopped';
  private enabled = true;
  private bundled = false;
  private binaryPath: string | null = null;
  private version: string | null = null;
  private socketPath: string | null = null;
  private lastError: string | null = null;

  constructor(options: CuaDriverManagerOptions) {
    this.userDataDir = options.userDataDir;
    this.prefsPath = path.join(options.userDataDir, 'cua-driver.json');
    this.pidFilePath = path.join(options.userDataDir, 'cua-driver.pid');
    this.resourcesPath = options.resourcesPath;
    this.devWorkspaceRoot = options.devWorkspaceRoot;
    this.platform = options.platform ?? process.platform;
    this.checkPermissionsFn =
      options.checkPermissions ??
      (() => ({
        accessibility: this.platform !== 'darwin',
        screenRecording: this.platform !== 'darwin',
        platformNeedsGrant: this.platform === 'darwin',
      }));
    this.openPermissionsFn =
      options.openPermissions ?? (() => Promise.resolve());

    this.enabled = this.readPersistedEnabled();
    const resolved = this.detectBinary();
    if (!resolved) {
      this.state = 'unavailable';
    }
  }

  private readPersistedEnabled(): boolean {
    try {
      if (!fs.existsSync(this.prefsPath)) {
        return true;
      }
      const raw = fs.readFileSync(this.prefsPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedCuaDriverPrefs>;
      if (typeof parsed.enabled === 'boolean') {
        return parsed.enabled;
      }
    } catch {
      // Fall back to enabled=true if prefs file is unreadable.
    }
    return true;
  }

  private writePersistedEnabled(enabled: boolean): void {
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      const payload: PersistedCuaDriverPrefs = { enabled };
      fs.writeFileSync(
        this.prefsPath,
        `${JSON.stringify(payload, null, 2)}\n`,
        'utf8'
      );
    } catch {
      // Non-fatal; in-memory enabled state still updates cleanly.
    }
  }

  private detectBinary(): ResolvedCuaDriverBinary | null {
    const resolved = resolveCuaDriverBinary({
      platform: this.platform,
      resourcesPath: this.resourcesPath,
      devWorkspaceRoot: this.devWorkspaceRoot,
    });
    this.binaryPath = resolved?.binaryPath ?? null;
    this.bundled = resolved?.bundled ?? false;
    return resolved;
  }

  private async probeVersion(binPath: string): Promise<string | null> {
    if (this.version) {
      return this.version;
    }
    return new Promise((resolvePromise) => {
      execFile(
        binPath,
        ['--version'],
        {
          timeout: VERSION_TIMEOUT_MS,
          env: {
            ...process.env,
            CUA_TELEMETRY_ENABLED: '0',
            DO_NOT_TRACK: '1',
          },
        },
        (err, stdout) => {
          if (err) {
            resolvePromise(null);
            return;
          }
          const match = String(stdout).trim().match(/(\d+\.\d+\.\d+[^\s]*)/);
          const detected = match ? match[1] : String(stdout).trim() || null;
          this.version = detected;
          resolvePromise(detected);
        }
      );
    });
  }

  getSnapshot(): CuaDriverStatus {
    return {
      state: this.state,
      enabled: this.enabled,
      bundled: this.bundled,
      binaryPath: this.binaryPath,
      version: this.version,
      socketPath: this.state === 'running' ? this.socketPath : null,
      permissions: this.checkPermissionsFn(),
      lastError: this.lastError,
    };
  }

  getDaemonEnvVars(): Readonly<Record<string, string>> {
    if (!this.enabled || !this.binaryPath) {
      return {};
    }
    return {
      CHATBOT_CUA_DRIVER_BIN: this.binaryPath,
      ...(this.socketPath
        ? { CHATBOT_CUA_DRIVER_SOCKET: this.socketPath }
        : {}),
    };
  }

  onStatusChange(listener: (status: CuaDriverStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitStatus(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // Ignore subscriber errors.
      }
    }
  }

  async prepareOnBoot(): Promise<CuaDriverStatus> {
    const resolved = this.detectBinary();
    if (!resolved) {
      this.state = 'unavailable';
      this.socketPath = null;
      this.emitStatus();
      return this.getSnapshot();
    }
    await this.probeVersion(resolved.binaryPath);
    if (!this.enabled) {
      this.state = 'stopped';
      this.socketPath = null;
      this.emitStatus();
      return this.getSnapshot();
    }
    return this.start();
  }

  async getStatus(): Promise<CuaDriverStatus> {
    const resolved = this.detectBinary();
    if (resolved && !this.version) {
      await this.probeVersion(resolved.binaryPath);
    }
    if (!resolved && this.state !== 'running') {
      this.state = 'unavailable';
    }
    return this.getSnapshot();
  }

  async refreshPermissions(): Promise<CuaDriverStatus> {
    const snap = await this.getStatus();
    this.emitStatus();
    return snap;
  }

  async openPermissions(kind: CuaDriverPermissionKind): Promise<void> {
    await this.openPermissionsFn(kind);
  }

  async setEnabled(enabled: boolean): Promise<CuaDriverStatus> {
    this.enabled = enabled;
    this.writePersistedEnabled(enabled);
    if (!enabled) {
      await this.stop();
      return this.getSnapshot();
    }
    return this.start();
  }

  private async waitForSocketReady(
    socketPath: string,
    child: ChildProcess
  ): Promise<boolean> {
    if (this.platform === 'win32') {
      // Named pipes do not appear on the filesystem; wait briefly and confirm process stayed alive.
      await new Promise((r) => setTimeout(r, 400));
      return child.exitCode === null && !child.killed;
    }
    const deadline = Date.now() + START_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.killed) {
        return false;
      }
      if (fs.existsSync(socketPath)) {
        return true;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    return fs.existsSync(socketPath);
  }

  async start(): Promise<CuaDriverStatus> {
    if (this.startPromise) {
      return this.startPromise;
    }
    if (this.child && this.child.exitCode === null && this.state === 'running') {
      return this.getSnapshot();
    }

    const resolved = this.detectBinary();
    if (!resolved) {
      this.state = 'unavailable';
      this.socketPath = null;
      this.lastError = '未找到内置桌面操控组件';
      this.emitStatus();
      return this.getSnapshot();
    }

    this.startPromise = (async () => {
      try {
        await this.probeVersion(resolved.binaryPath);
        fs.mkdirSync(this.userDataDir, { recursive: true });
        const socketPath = resolveCuaDriverSocketPath(this.platform);
        if (this.platform !== 'win32') {
          try {
            fs.rmSync(socketPath, { force: true });
          } catch {
            // Ignore stale socket cleanup error.
          }
        }

        this.state = 'starting';
        this.lastError = null;
        this.socketPath = socketPath;
        this.emitStatus();

        const args = [
          'serve',
          '--embedded',
          '--host-bundle-id',
          HOST_BUNDLE_ID,
          '--socket',
          socketPath,
          '--pid-file',
          this.pidFilePath,
          '--no-permissions-gate',
          '--no-overlay',
        ];

        let stderrTail = '';
        const child = spawn(resolved.binaryPath, args, {
          stdio: ['ignore', 'ignore', 'pipe'],
          windowsHide: true,
          env: {
            ...process.env,
            CUA_DRIVER_EMBEDDED: '1',
            CUA_TELEMETRY_ENABLED: '0',
            DO_NOT_TRACK: '1',
          },
        });
        this.child = child;
        this.stopping = false;

        child.stderr?.on('data', (chunk: Buffer) => {
          stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-1000);
        });

        child.once('error', (err) => {
          if (this.child !== child) {
            return;
          }
          this.child = null;
          this.state = 'error';
          this.lastError = err.message || '启动桌面操控服务失败';
          this.emitStatus();
        });

        child.once('exit', (code, signal) => {
          if (this.child !== child) {
            return;
          }
          this.child = null;
          if (this.stopping || !this.enabled) {
            this.state = 'stopped';
            this.lastError = null;
          } else {
            this.state = 'error';
            const detail = stderrTail.trim().split(/\r?\n/).pop() || '';
            this.lastError =
              detail ||
              `桌面操控服务意外退出 (code=${code ?? 'null'}, signal=${signal ?? 'null'})`;
          }
          this.emitStatus();
        });

        const ready = await this.waitForSocketReady(socketPath, child);
        if (ready && this.child === child && child.exitCode === null) {
          this.state = 'running';
          this.lastError = null;
          this.emitStatus();
        } else if (this.state === 'starting') {
          this.state = 'error';
          this.lastError =
            stderrTail.trim().split(/\r?\n/).pop() ||
            '桌面操控服务启动超时，未监听本地通信通道';
          this.emitStatus();
        }

        return this.getSnapshot();
      } finally {
        this.startPromise = null;
      }
    })();

    return this.startPromise;
  }

  async stop(): Promise<void> {
    if (this.stopPromise) {
      return this.stopPromise;
    }
    const child = this.child;
    if (!child) {
      this.state = this.binaryPath ? 'stopped' : 'unavailable';
      this.socketPath = null;
      this.lastError = null;
      this.emitStatus();
      return;
    }

    this.stopping = true;
    this.stopPromise = new Promise<void>((resolvePromise) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        if (this.child === child) {
          this.child = null;
        }
        if (this.platform !== 'win32' && this.socketPath) {
          try {
            fs.rmSync(this.socketPath, { force: true });
          } catch {
            // Ignore cleanup failure.
          }
        }
        try {
          fs.rmSync(this.pidFilePath, { force: true });
        } catch {
          // Ignore cleanup failure.
        }
        this.socketPath = null;
        this.state = this.binaryPath ? 'stopped' : 'unavailable';
        this.lastError = null;
        this.stopping = false;
        this.stopPromise = null;
        this.emitStatus();
        resolvePromise();
      };

      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process may have already exited.
        }
        finish();
      }, STOP_GRACE_MS);

      child.once('exit', () => {
        clearTimeout(timer);
        finish();
      });

      try {
        child.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        finish();
      }
    });

    return this.stopPromise;
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.listeners.clear();
  }
}
