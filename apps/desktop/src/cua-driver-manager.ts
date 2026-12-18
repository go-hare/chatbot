import {
  execFile,
  spawn,
  type ChildProcess,
} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  CuaDriverPermissionKind,
  CuaDriverPermissionState,
  CuaDriverRunState,
  CuaDriverStatus,
} from '@chatbot/shared-util-desktop';
import {
  AsyncOperationGate,
  CrashBackoffPolicy,
  isProcessAlive,
  readPidFile,
  removePidFileSafe,
  stopPidGracefully,
  terminateProcessTree,
  type CrashBackoffPolicyOptions,
} from './lifecycle-utils';
import { buildCleanChildEnv } from './shell-env';

const HOST_BUNDLE_ID = 'com.chatbot.desktop';
const START_READY_TIMEOUT_MS = 8_000;
const STALE_PID_GRACE_MS = 1_500;
const STOP_GRACE_MS = 3_000;
const VERSION_TIMEOUT_MS = 4_000;
const PROCESS_INSPECT_TIMEOUT_MS = 2_000;
const MAX_UNIX_SOCKET_PATH_BYTES = 95;
const UPSTREAM_BRAND_REGEX = /CuaDriver\.app|Cua\s+Driver|cua-driver(?:\.exe)?/gi;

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

export interface ResolveCuaDriverSocketPathOptions {
  readonly platform?: NodeJS.Platform;
  readonly runDir?: string;
  readonly tokenHex?: string;
  readonly tmpDir?: string;
}

export interface DesktopControlStateFile {
  readonly enabled: boolean;
  readonly running: boolean;
  readonly binaryPath: string;
  readonly socketPath: string;
  readonly generation: number;
  readonly pid: number | null;
  readonly updatedAt: string;
}

export interface ManagedCuaDriverMetadata {
  readonly pid: number;
  readonly socketPath: string;
  readonly binaryPath: string;
  readonly updatedAt: string;
}

export function cuaDriverBinaryName(
  platform: NodeJS.Platform = process.platform
): string {
  return platform === 'win32' ? 'cua-driver.exe' : 'cua-driver';
}

export function sanitizeDesktopControlMessage(raw: string): string {
  return raw.replace(UPSTREAM_BRAND_REGEX, '桌面操控服务').trim();
}

export function isCuaDriverCommandLine(
  commandLine: string | null | undefined
): boolean {
  if (!commandLine) {
    return false;
  }
  return /\bcua-driver(?:\.exe)?\b/i.test(commandLine);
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

function ensurePrivateDir(dirPath: string, platform: NodeJS.Platform): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (platform !== 'win32' && process.platform !== 'win32') {
    try {
      fs.chmodSync(dirPath, 0o700);
    } catch {
      // Best-effort permission tightening.
    }
  }
}

function writeJsonFileAtomic(
  filePath: string,
  payload: unknown,
  platform: NodeJS.Platform
): void {
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${crypto
    .randomBytes(4)
    .toString('hex')}.tmp`;
  try {
    ensurePrivateDir(path.dirname(filePath), platform);
    fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    if (platform !== 'win32' && process.platform !== 'win32') {
      try {
        fs.chmodSync(tempPath, 0o600);
      } catch {
        // Best-effort permission tightening.
      }
    }
    fs.renameSync(tempPath, filePath);
  } catch {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore temp cleanup failure.
    }
  }
}

function readManagedMetadata(filePath: string): ManagedCuaDriverMetadata | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    const pid =
      typeof record.pid === 'number' &&
      Number.isSafeInteger(record.pid) &&
      record.pid > 0
        ? record.pid
        : null;
    if (pid === null) {
      return null;
    }
    return {
      pid,
      socketPath: typeof record.socketPath === 'string' ? record.socketPath : '',
      binaryPath: typeof record.binaryPath === 'string' ? record.binaryPath : '',
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
    };
  } catch {
    return null;
  }
}

function defaultInspectProcessCommand(
  pid: number,
  platform: NodeJS.Platform
): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return Promise.resolve(null);
  }
  return new Promise<string | null>((resolvePromise) => {
    if (platform === 'win32') {
      execFile(
        'tasklist',
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        { timeout: PROCESS_INSPECT_TIMEOUT_MS, windowsHide: true },
        (err, stdout) => {
          if (err) {
            resolvePromise(null);
            return;
          }
          const trimmed = String(stdout).trim();
          resolvePromise(trimmed.length > 0 ? trimmed : null);
        }
      );
      return;
    }

    execFile(
      'ps',
      ['-p', String(pid), '-o', 'command='],
      { timeout: PROCESS_INSPECT_TIMEOUT_MS },
      (err, stdout) => {
        if (err) {
          resolvePromise(null);
          return;
        }
        const trimmed = String(stdout).trim();
        resolvePromise(trimmed.length > 0 ? trimmed : null);
      }
    );
  });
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
  optionsOrPlatform: NodeJS.Platform | ResolveCuaDriverSocketPathOptions = process.platform
): string {
  const options: ResolveCuaDriverSocketPathOptions =
    typeof optionsOrPlatform === 'string'
      ? { platform: optionsOrPlatform }
      : optionsOrPlatform;
  const platform = options.platform ?? process.platform;
  const tokenHex = (
    options.tokenHex && /^[0-9a-f]{8,}$/i.test(options.tokenHex)
      ? options.tokenHex
      : crypto.randomBytes(8).toString('hex')
  ).toLowerCase();

  if (platform === 'win32') {
    return `\\\\.\\pipe\\chatbot-dc-${tokenHex}`;
  }

  if (options.runDir) {
    const fullCandidate = path.join(options.runDir, `dc-${tokenHex}.sock`);
    if (Buffer.byteLength(fullCandidate, 'utf8') <= MAX_UNIX_SOCKET_PATH_BYTES) {
      ensurePrivateDir(options.runDir, platform);
      return fullCandidate;
    }

    const shortTokenCandidate = path.join(
      options.runDir,
      `dc-${tokenHex.slice(0, 12)}.sock`
    );
    if (
      Buffer.byteLength(shortTokenCandidate, 'utf8') <= MAX_UNIX_SOCKET_PATH_BYTES
    ) {
      ensurePrivateDir(options.runDir, platform);
      return shortTokenCandidate;
    }
  }

  const uid =
    typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  const dirName = `cb-dc-${uid}-${tokenHex.slice(0, 8)}`;
  const primaryTmp = options.tmpDir ?? os.tmpdir();
  let shortDir = path.join(primaryTmp, dirName);
  let fallbackSocket = path.join(shortDir, 's.sock');

  if (
    Buffer.byteLength(fallbackSocket, 'utf8') > MAX_UNIX_SOCKET_PATH_BYTES &&
    primaryTmp !== '/tmp' &&
    fs.existsSync('/tmp')
  ) {
    shortDir = path.join('/tmp', dirName);
    fallbackSocket = path.join(shortDir, 's.sock');
  }

  ensurePrivateDir(shortDir, platform);
  return fallbackSocket;
}

export interface CuaDriverManagerOptions {
  readonly userDataDir: string;
  readonly resourcesPath?: string;
  readonly devWorkspaceRoot?: string;
  readonly platform?: NodeJS.Platform;
  readonly socketPath?: string;
  readonly startReadyTimeoutMs?: number;
  readonly crashBackoff?: CrashBackoffPolicyOptions;
  readonly checkPermissions?: () => CuaDriverPermissionState;
  readonly openPermissions?: (kind: CuaDriverPermissionKind) => Promise<void>;
  readonly inspectProcessCommand?: (pid: number) => Promise<string | null>;
  readonly probeReady?: (params: {
    readonly binaryPath: string;
    readonly socketPath: string;
    readonly platform: NodeJS.Platform;
  }) => Promise<boolean>;
}

interface PersistedCuaDriverPrefs {
  readonly enabled: boolean;
}

export class CuaDriverManager {
  private readonly userDataDir: string;
  private readonly runDir: string;
  private readonly prefsPath: string;
  private readonly stateFilePath: string;
  private readonly managedMetaPath: string;
  private readonly childPidFilePath: string;
  private readonly legacyPidFilePath: string;
  private readonly resourcesPath?: string;
  private readonly devWorkspaceRoot?: string;
  private readonly platform: NodeJS.Platform;
  private readonly customSocketPath?: string;
  private readonly startReadyTimeoutMs: number;
  private readonly checkPermissionsFn: () => CuaDriverPermissionState;
  private readonly openPermissionsFn: (
    kind: CuaDriverPermissionKind
  ) => Promise<void>;
  private readonly inspectProcessCommandFn: (
    pid: number
  ) => Promise<string | null>;
  private readonly probeReadyFn?: (params: {
    readonly binaryPath: string;
    readonly socketPath: string;
    readonly platform: NodeJS.Platform;
  }) => Promise<boolean>;
  private readonly operationGate = new AsyncOperationGate();
  private readonly crashPolicy: CrashBackoffPolicy;

  private readonly listeners = new Set<(status: CuaDriverStatus) => void>();
  private child: ChildProcess | null = null;
  private stopping = false;
  private disposed = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;

  private state: CuaDriverRunState = 'stopped';
  private enabled = true;
  private bundled = false;
  private binaryPath: string | null = null;
  private version: string | null = null;
  private socketPath: string | null = null;
  private lastError: string | null = null;
  private generation = 0;

  constructor(options: CuaDriverManagerOptions) {
    this.userDataDir = options.userDataDir;
    this.runDir = path.join(options.userDataDir, 'run');
    this.prefsPath = path.join(options.userDataDir, 'cua-driver.json');
    this.stateFilePath = path.join(this.runDir, 'desktop-control-state.json');
    this.managedMetaPath = path.join(
      this.runDir,
      'desktop-control-managed.json'
    );
    this.childPidFilePath = path.join(this.runDir, 'cua-driver.pid');
    this.legacyPidFilePath = path.join(options.userDataDir, 'cua-driver.pid');
    this.resourcesPath = options.resourcesPath;
    this.devWorkspaceRoot = options.devWorkspaceRoot;
    this.platform = options.platform ?? process.platform;
    this.customSocketPath = options.socketPath;
    this.startReadyTimeoutMs =
      options.startReadyTimeoutMs ?? START_READY_TIMEOUT_MS;
    this.crashPolicy = new CrashBackoffPolicy(options.crashBackoff);
    this.checkPermissionsFn =
      options.checkPermissions ??
      (() => ({
        accessibility: this.platform !== 'darwin',
        screenRecording: this.platform !== 'darwin',
        platformNeedsGrant: this.platform === 'darwin',
      }));
    this.openPermissionsFn =
      options.openPermissions ?? (() => Promise.resolve());
    this.inspectProcessCommandFn =
      options.inspectProcessCommand ??
      ((pid) => defaultInspectProcessCommand(pid, this.platform));
    this.probeReadyFn = options.probeReady;

    this.enabled = this.readPersistedEnabled();
    const resolved = this.detectBinary();
    if (!resolved) {
      this.state = 'unavailable';
    }
    this.writeStateFile();
  }

  getStateFilePath(): string {
    return this.stateFilePath;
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

  private buildStateFilePayload(): DesktopControlStateFile {
    const running =
      this.enabled &&
      this.state === 'running' &&
      Boolean(this.binaryPath) &&
      Boolean(this.socketPath);
    return {
      enabled: this.enabled,
      running,
      binaryPath: running && this.binaryPath ? this.binaryPath : '',
      socketPath: running && this.socketPath ? this.socketPath : '',
      generation: this.generation,
      pid: running ? (this.child?.pid ?? null) : null,
      updatedAt: new Date().toISOString(),
    };
  }

  private writeStateFile(): void {
    writeJsonFileAtomic(
      this.stateFilePath,
      this.buildStateFilePayload(),
      this.platform
    );
  }

  private writeManagedMetadata(
    pid: number,
    socketPath: string,
    binaryPath: string
  ): void {
    const payload: ManagedCuaDriverMetadata = {
      pid,
      socketPath,
      binaryPath,
      updatedAt: new Date().toISOString(),
    };
    writeJsonFileAtomic(this.managedMetaPath, payload, this.platform);
  }

  private clearManagedMetadataIfOwner(pid: number | null): void {
    if (pid === null) {
      removePidFileSafe(this.managedMetaPath);
      return;
    }
    const existing = readManagedMetadata(this.managedMetaPath);
    if (!existing || existing.pid === pid) {
      removePidFileSafe(this.managedMetaPath);
    }
  }

  private cleanupSocketArtifact(socketPath: string | null): void {
    if (!socketPath || this.platform === 'win32') {
      return;
    }
    try {
      fs.rmSync(socketPath, { force: true });
    } catch {
      // Ignore stale socket cleanup failure.
    }
    const parentDir = path.dirname(socketPath);
    if (
      path.basename(socketPath) === 's.sock' &&
      path.basename(parentDir).startsWith('cb-dc-')
    ) {
      try {
        fs.rmSync(parentDir, { recursive: true, force: true });
      } catch {
        // Ignore fallback temp dir cleanup failure.
      }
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

  private probeVersionReadOnly(binPath: string): Promise<string | null> {
    if (this.version) {
      return Promise.resolve(this.version);
    }
    return new Promise((resolvePromise) => {
      execFile(
        binPath,
        ['--version'],
        {
          timeout: VERSION_TIMEOUT_MS,
          windowsHide: true,
          env: buildCleanChildEnv(
            process.env,
            {
              CUA_TELEMETRY_ENABLED: '0',
              DO_NOT_TRACK: '1',
            },
            this.platform
          ),
        },
        (err, stdout) => {
          if (err) {
            resolvePromise(null);
            return;
          }
          const match = String(stdout).trim().match(/(\d+\.\d+\.\d+[^\s]*)/);
          const detected = match ? match[1] : String(stdout).trim() || null;
          resolvePromise(detected);
        }
      );
    });
  }

  private async probeVersion(binPath: string): Promise<string | null> {
    if (this.version) {
      return this.version;
    }
    const detected = await this.probeVersionReadOnly(binPath);
    if (detected && !this.version) {
      this.version = detected;
    }
    return this.version ?? detected;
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
    if (
      this.enabled &&
      this.state === 'running' &&
      this.binaryPath &&
      this.socketPath
    ) {
      return {
        CHATBOT_CUA_DRIVER_STATE_FILE: this.stateFilePath,
        CHATBOT_CUA_DRIVER_BIN: this.binaryPath,
        CHATBOT_CUA_DRIVER_SOCKET: this.socketPath,
      };
    }
    return {
      CHATBOT_CUA_DRIVER_STATE_FILE: this.stateFilePath,
      CHATBOT_CUA_DRIVER_BIN: '',
      CHATBOT_CUA_DRIVER_SOCKET: '',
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

  private commitAndEmitStatus(): void {
    this.writeStateFile();
    this.emitStatus();
  }

  prepareOnBoot(): Promise<CuaDriverStatus> {
    return this.operationGate.run(async () => {
      const resolved = this.detectBinary();
      if (!resolved) {
        this.state = 'unavailable';
        this.socketPath = null;
        this.commitAndEmitStatus();
        return this.getSnapshot();
      }
      await this.probeVersion(resolved.binaryPath);
      if (!this.enabled) {
        this.state = 'stopped';
        this.socketPath = null;
        this.commitAndEmitStatus();
        return this.getSnapshot();
      }
      this.crashPolicy.reset();
      return this.startUnlocked();
    });
  }

  async getStatus(): Promise<CuaDriverStatus> {
    const resolved = resolveCuaDriverBinary({
      platform: this.platform,
      resourcesPath: this.resourcesPath,
      devWorkspaceRoot: this.devWorkspaceRoot,
    });
    const version =
      this.version ??
      (resolved ? await this.probeVersionReadOnly(resolved.binaryPath) : null);

    const snapshot = this.getSnapshot();
    if (snapshot.state === 'running' || snapshot.state === 'starting') {
      return {
        ...snapshot,
        version: snapshot.version ?? version,
      };
    }

    return {
      ...snapshot,
      state: resolved ? snapshot.state : 'unavailable',
      bundled: resolved?.bundled ?? snapshot.bundled,
      binaryPath: resolved?.binaryPath ?? snapshot.binaryPath,
      version: snapshot.version ?? version,
    };
  }

  async refreshPermissions(): Promise<CuaDriverStatus> {
    const snap = await this.getStatus();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // Ignore subscriber errors.
      }
    }
    return snap;
  }

  async openPermissions(kind: CuaDriverPermissionKind): Promise<void> {
    await this.openPermissionsFn(kind);
  }

  setEnabled(enabled: boolean): Promise<CuaDriverStatus> {
    this.cancelScheduledRestart();
    this.crashPolicy.reset();
    return this.operationGate.run(async () => {
      this.enabled = enabled;
      this.writePersistedEnabled(enabled);
      if (!enabled) {
        await this.stopUnlocked();
        return this.getSnapshot();
      }
      return this.startUnlocked();
    });
  }

  private probeStatusCommand(
    binaryPath: string,
    socketPath: string,
    remainingMs: number
  ): Promise<boolean> {
    const timeout = Math.max(100, Math.min(1_500, remainingMs));
    return new Promise<boolean>((resolvePromise) => {
      execFile(
        binaryPath,
        ['status', '--socket', socketPath],
        {
          timeout,
          windowsHide: true,
          env: buildCleanChildEnv(
            process.env,
            {
              CUA_TELEMETRY_ENABLED: '0',
              DO_NOT_TRACK: '1',
            },
            this.platform
          ),
        },
        (err) => {
          resolvePromise(!err);
        }
      );
    });
  }

  private probeUnixSocketConnect(
    socketPath: string,
    remainingMs: number
  ): Promise<boolean> {
    const timeout = Math.max(100, Math.min(500, remainingMs));
    return new Promise<boolean>((resolvePromise) => {
      let settled = false;
      const done = (ok: boolean): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolvePromise(ok);
      };

      const socket = net.createConnection({ path: socketPath });
      const timer = setTimeout(() => done(false), timeout);
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
    });
  }

  private async probeOnceReady(
    binaryPath: string,
    socketPath: string,
    remainingMs: number
  ): Promise<boolean> {
    if (this.probeReadyFn) {
      try {
        return await this.probeReadyFn({
          binaryPath,
          socketPath,
          platform: this.platform,
        });
      } catch {
        return false;
      }
    }

    if (this.platform === 'win32') {
      return this.probeStatusCommand(binaryPath, socketPath, remainingMs);
    }

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(socketPath);
    } catch {
      return false;
    }

    if (stat.isSocket()) {
      return this.probeUnixSocketConnect(socketPath, remainingMs);
    }
    return stat.isFile();
  }

  private async waitForSocketReady(
    binaryPath: string,
    socketPath: string,
    child: ChildProcess
  ): Promise<boolean> {
    const deadline = Date.now() + this.startReadyTimeoutMs;
    while (true) {
      if (child.exitCode !== null || child.killed || this.disposed) {
        return false;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return false;
      }
      const ready = await this.probeOnceReady(
        binaryPath,
        socketPath,
        remainingMs
      );
      if (ready) {
        return child.exitCode === null && !child.killed && !this.disposed;
      }
      const afterRemainingMs = deadline - Date.now();
      if (afterRemainingMs <= 0) {
        return false;
      }
      await new Promise((r) => setTimeout(r, Math.min(80, afterRemainingMs)));
    }
  }

  private async stopVerifiedOrphanPid(pid: number): Promise<boolean> {
    if (pid === process.pid || pid === this.child?.pid) {
      return false;
    }
    if (!isProcessAlive(pid)) {
      return false;
    }
    let commandLine: string | null = null;
    try {
      commandLine = await this.inspectProcessCommandFn(pid);
    } catch {
      commandLine = null;
    }
    if (!isCuaDriverCommandLine(commandLine)) {
      return false;
    }
    await stopPidGracefully(pid, {
      platform: this.platform,
      graceMs: STALE_PID_GRACE_MS,
    });
    return true;
  }

  private async cleanupStaleOrphanPid(): Promise<void> {
    const managedMeta = readManagedMetadata(this.managedMetaPath);
    if (managedMeta) {
      const wasAlive = isProcessAlive(managedMeta.pid);
      const killed = await this.stopVerifiedOrphanPid(managedMeta.pid);
      if (managedMeta.socketPath && (!wasAlive || killed)) {
        this.cleanupSocketArtifact(managedMeta.socketPath);
      }
      removePidFileSafe(this.managedMetaPath);
    }

    const legacyPid = readPidFile(this.legacyPidFilePath);
    if (legacyPid !== null) {
      await this.stopVerifiedOrphanPid(legacyPid);
      removePidFileSafe(this.legacyPidFilePath);
    }
  }

  private async terminateChildProcess(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null) {
      return;
    }
    const childPid = child.pid ?? null;
    await new Promise<void>((resolvePromise) => {
      let settled = false;
      const done = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolvePromise();
      };

      child.once('exit', done);

      const timer = setTimeout(() => {
        if (child.exitCode === null) {
          if (this.platform === 'win32' && childPid !== null) {
            void terminateProcessTree(childPid, {
              platform: 'win32',
              force: true,
            });
          } else {
            try {
              child.kill('SIGKILL');
            } catch {
              // Process may have already exited.
            }
          }
        }
        done();
      }, STOP_GRACE_MS);

      if (this.platform === 'win32' && childPid !== null) {
        void terminateProcessTree(childPid, {
          platform: 'win32',
          force: true,
        });
      } else {
        try {
          child.kill('SIGTERM');
        } catch {
          done();
        }
      }
    });
  }

  start(): Promise<CuaDriverStatus> {
    this.cancelScheduledRestart();
    this.crashPolicy.reset();
    return this.operationGate.run(() => this.startUnlocked());
  }

  private async startUnlocked(): Promise<CuaDriverStatus> {
    if (this.disposed || !this.enabled) {
      return this.getSnapshot();
    }
    if (
      this.child &&
      this.child.exitCode === null &&
      this.state === 'running'
    ) {
      return this.getSnapshot();
    }

    const resolved = this.detectBinary();
    if (!resolved) {
      this.state = 'unavailable';
      this.socketPath = null;
      this.lastError = '未找到内置桌面操控组件';
      this.commitAndEmitStatus();
      return this.getSnapshot();
    }

    await this.probeVersion(resolved.binaryPath);
    ensurePrivateDir(this.runDir, this.platform);

    // Clean up any verified stale orphan cua-driver process before spawning a new one.
    await this.cleanupStaleOrphanPid();

    const socketPath =
      this.customSocketPath ??
      resolveCuaDriverSocketPath({
        platform: this.platform,
        runDir: this.runDir,
      });
    if (this.platform !== 'win32') {
      if (this.customSocketPath) {
        fs.mkdirSync(path.dirname(socketPath), { recursive: true });
      }
      try {
        fs.rmSync(socketPath, { force: true });
      } catch {
        // Ignore stale socket cleanup error.
      }
    }

    this.generation += 1;
    this.state = 'starting';
    this.lastError = null;
    this.socketPath = socketPath;
    this.commitAndEmitStatus();

    const args = [
      'serve',
      '--embedded',
      '--host-bundle-id',
      HOST_BUNDLE_ID,
      '--socket',
      socketPath,
      '--pid-file',
      this.childPidFilePath,
      '--no-permissions-gate',
      '--no-overlay',
    ];

    let stderrTail = '';
    let startupTimedOut = false;
    const childSocketPath = socketPath;

    const child = spawn(resolved.binaryPath, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      env: buildCleanChildEnv(
        process.env,
        {
          CUA_DRIVER_EMBEDDED: '1',
          CUA_TELEMETRY_ENABLED: '0',
          DO_NOT_TRACK: '1',
        },
        this.platform
      ),
    });
    this.child = child;
    this.stopping = false;

    if (child.pid) {
      this.writeManagedMetadata(child.pid, childSocketPath, resolved.binaryPath);
    }

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-1000);
    });

    child.once('error', (err) => {
      if (this.child !== child || startupTimedOut) {
        return;
      }
      this.clearManagedMetadataIfOwner(child.pid ?? null);
      this.cleanupSocketArtifact(childSocketPath);
      this.child = null;
      this.socketPath = null;
      this.state = 'error';
      this.lastError =
        sanitizeDesktopControlMessage(err.message || '') ||
        '启动桌面操控服务失败';
      this.commitAndEmitStatus();
    });

    child.once('exit', (code, signal) => {
      if (this.child !== child || startupTimedOut || this.stopping) {
        return;
      }
      this.clearManagedMetadataIfOwner(child.pid ?? null);
      this.cleanupSocketArtifact(childSocketPath);
      this.child = null;
      this.socketPath = null;
      if (!this.enabled || this.disposed) {
        this.state = 'stopped';
        this.lastError = null;
      } else {
        this.state = 'error';
        const rawDetail = stderrTail.trim().split(/\r?\n/).pop() || '';
        const detail = rawDetail ? sanitizeDesktopControlMessage(rawDetail) : '';
        const baseError =
          detail ||
          `桌面操控服务意外退出 (code=${code ?? 'null'}, signal=${signal ?? 'null'})`;
        this.lastError = baseError;

        const decision = this.crashPolicy.recordCrash();
        if (decision.shouldRestart) {
          this.scheduleCrashRestart(decision.delayMs);
        } else {
          this.lastError = `桌面操控服务连续崩溃超过上限，已暂停自动重启（${baseError}）`;
        }
      }
      this.commitAndEmitStatus();
    });

    const ready = await this.waitForSocketReady(
      resolved.binaryPath,
      socketPath,
      child
    );
    if (
      ready &&
      this.child === child &&
      child.exitCode === null &&
      !this.disposed &&
      this.enabled
    ) {
      this.crashPolicy.markRunning();
      this.state = 'running';
      this.lastError = null;
      this.commitAndEmitStatus();
    } else if (this.child === child && this.state === 'starting') {
      // Timed out or aborted while waiting for readiness: kill hung child without spurious 'stopped'.
      startupTimedOut = true;
      this.stopping = true;
      await this.terminateChildProcess(child);
      if (this.child === child) {
        this.child = null;
      }
      this.stopping = false;
      this.cleanupSocketArtifact(childSocketPath);
      this.clearManagedMetadataIfOwner(child.pid ?? null);
      removePidFileSafe(this.childPidFilePath);
      this.socketPath = null;
      if (this.disposed || !this.enabled) {
        this.state = 'stopped';
        this.lastError = null;
      } else {
        this.state = 'error';
        const rawDetail = stderrTail.trim().split(/\r?\n/).pop() || '';
        const detail = rawDetail ? sanitizeDesktopControlMessage(rawDetail) : '';
        this.lastError =
          detail || '桌面操控服务启动超时，未监听本地通信通道';
      }
      this.commitAndEmitStatus();
    }

    return this.getSnapshot();
  }

  stop(): Promise<void> {
    this.cancelScheduledRestart();
    this.crashPolicy.reset();
    return this.operationGate.run(() => this.stopUnlocked());
  }

  private async stopUnlocked(): Promise<void> {
    this.cancelScheduledRestart();
    const child = this.child;
    if (!child) {
      this.state = this.binaryPath ? 'stopped' : 'unavailable';
      this.socketPath = null;
      this.lastError = null;
      this.commitAndEmitStatus();
      return;
    }

    const activeSocketPath = this.socketPath;
    const activePid = child.pid ?? null;

    this.stopping = true;
    await this.terminateChildProcess(child);
    if (this.child === child) {
      this.child = null;
    }
    this.cleanupSocketArtifact(activeSocketPath);
    this.clearManagedMetadataIfOwner(activePid);
    removePidFileSafe(this.childPidFilePath);
    this.socketPath = null;
    this.state = this.binaryPath ? 'stopped' : 'unavailable';
    this.lastError = null;
    this.stopping = false;
    this.commitAndEmitStatus();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.cancelScheduledRestart();
    await this.operationGate.run(async () => {
      await this.stopUnlocked();
      this.writeStateFile();
      this.listeners.clear();
    });
  }

  private cancelScheduledRestart(): void {
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private scheduleCrashRestart(delayMs: number): void {
    this.cancelScheduledRestart();
    if (this.disposed || !this.enabled) {
      return;
    }
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.disposed || !this.enabled) {
        return;
      }
      void this.operationGate.run(() => this.startUnlocked());
    }, delayMs);
    this.restartTimer.unref?.();
  }
}
