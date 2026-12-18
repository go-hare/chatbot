import {
  execFile,
  spawn,
  type ChildProcess,
} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isSafeExternalHttpUrl,
  type ConfigureDaemonOptions,
  type ManagedDaemonRunState,
  type ManagedDaemonStatus,
} from '@chatbot/shared-util-desktop';
import {
  AsyncOperationGate,
  CrashBackoffPolicy,
  isProcessAlive,
  readPidFile,
  removePidFileSafe,
  stopPidGracefully,
  terminateProcessTree,
  writePidFileAtomic,
  type CrashBackoffPolicyOptions,
} from './lifecycle-utils';
import { buildCleanChildEnv } from './shell-env';

const MAX_LOG_LINES = 80;
const MAX_PARTIAL_LINE_LENGTH = 64 * 1024;
const DEFAULT_LOG_EMIT_THROTTLE_MS = 150;
const STOP_GRACE_MS = 3000;
const LOGIN_TIMEOUT_MS = 20_000;
const PROBE_TIMEOUT_MS = 20_000;
const PGREP_TIMEOUT_MS = 3000;

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const ANSI_CSI_REGEX = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g');
const ANSI_OSC_REGEX = new RegExp(
  `${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`,
  'g'
);
const PAT_TOKEN_REGEX = /\bpat_[A-Za-z0-9_-]+/g;
const CLI_TOKEN_ARG_REGEX = /(--token(?:=|\s+))(\S+)/g;
const SIDEBAR_TOKEN_ENV_REGEX = /(CHATBOT_SIDEBAR_BROWSER_TOKEN=)(\S+)/g;
const AUTH_BEARER_REGEX = /(Authorization:\s*Bearer\s+)(\S+)/gi;

export interface DaemonConfigSummary {
  readonly configured: boolean;
  readonly serverUrl: string | null;
  readonly workdir: string | null;
}

export interface DaemonWorkdirValidationResult {
  readonly valid: boolean;
  readonly resolvedPath?: string;
  readonly error?: string;
}

export interface SetDaemonWorkdirResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly status: ManagedDaemonStatus;
}

const DEFAULT_DAEMON_WORKSPACE_DIRNAME = 'ChatBotWorkspace';

const POSIX_SENSITIVE_SYSTEM_DIRS = [
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/System',
  '/Library',
  '/private/etc',
  '/root',
  '/proc',
  '/sys',
  '/dev',
] as const;

const WINDOWS_SENSITIVE_SYSTEM_DIR_REGEX =
  /^[a-z]:\\(windows|program files|program files \(x86\)|programdata)(\\.*)?$/;

function getPathApi(platform: NodeJS.Platform): typeof path.posix | typeof path.win32 {
  return platform === 'win32' ? path.win32 : path.posix;
}

function normalizePathForCompare(
  rawPath: string,
  platform: NodeJS.Platform
): string {
  const pathApi = getPathApi(platform);
  const parsed = pathApi.parse(rawPath);
  let normalized = rawPath;
  const sep = platform === 'win32' ? '\\' : '/';
  while (normalized.length > parsed.root.length && normalized.endsWith(sep)) {
    normalized = normalized.slice(0, -1);
  }
  return platform === 'win32' || platform === 'darwin'
    ? normalized.toLowerCase()
    : normalized;
}

function resolveRealPathWithAncestors(targetPath: string): string | null {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    // Walk up until an existing ancestor is found so symlinks in parent segments are still caught.
  }
  const tailSegments: string[] = [];
  let cursor = targetPath;
  while (true) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return null;
    }
    tailSegments.unshift(path.basename(cursor));
    cursor = parent;
    try {
      const realAncestor = fs.realpathSync(cursor);
      return path.join(realAncestor, ...tailSegments);
    } catch {
      // Keep walking up.
    }
  }
}

function isFilesystemRoot(
  targetPath: string,
  platform: NodeJS.Platform
): boolean {
  const pathApi = getPathApi(platform);
  const parsed = pathApi.parse(targetPath);
  return (
    parsed.root.length > 0 &&
    normalizePathForCompare(targetPath, platform) ===
      normalizePathForCompare(parsed.root, platform)
  );
}

function isSensitiveSystemDir(
  targetPath: string,
  platform: NodeJS.Platform
): boolean {
  const normalized = normalizePathForCompare(targetPath, platform);
  if (platform === 'win32') {
    return WINDOWS_SENSITIVE_SYSTEM_DIR_REGEX.test(normalized);
  }
  for (const blocked of POSIX_SENSITIVE_SYSTEM_DIRS) {
    const normalizedBlocked = normalizePathForCompare(blocked, platform);
    if (
      normalized === normalizedBlocked ||
      normalized.startsWith(`${normalizedBlocked}/`)
    ) {
      return true;
    }
  }
  return false;
}

export function resolveDefaultDaemonWorkdir(
  homeDir: string = os.homedir()
): string {
  return path.join(homeDir, DEFAULT_DAEMON_WORKSPACE_DIRNAME);
}

export function validateSafeDaemonWorkdir(
  candidate: string,
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform
): DaemonWorkdirValidationResult {
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return {
      valid: false,
      error: '工作目录不能为空，请选择专用的项目目录',
    };
  }

  const pathApi = getPathApi(platform);
  const trimmedHome = homeDir.trim();
  const expandedCandidate =
    trimmed === '~' && trimmedHome
      ? trimmedHome
      : (trimmed.startsWith('~/') ||
            (platform === 'win32' && trimmed.startsWith('~\\'))) &&
          trimmedHome
        ? pathApi.join(trimmedHome, trimmed.slice(2))
        : trimmed;

  const resolvedCandidate = pathApi.resolve(expandedCandidate);
  const resolvedHome = trimmedHome ? pathApi.resolve(trimmedHome) : '';

  const candidateVariants = [resolvedCandidate];
  const homeVariants = resolvedHome ? [resolvedHome] : [];

  if (platform === process.platform) {
    const realCandidate = resolveRealPathWithAncestors(resolvedCandidate);
    if (realCandidate && realCandidate !== resolvedCandidate) {
      candidateVariants.push(realCandidate);
    }
    if (resolvedHome) {
      const realHome = resolveRealPathWithAncestors(resolvedHome);
      if (realHome && realHome !== resolvedHome) {
        homeVariants.push(realHome);
      }
    }
  }

  const normalizedHomeSet = new Set(
    homeVariants.map((variant) => normalizePathForCompare(variant, platform))
  );

  for (const variant of candidateVariants) {
    if (isFilesystemRoot(variant, platform)) {
      return {
        valid: false,
        error: '不能将系统根目录设为 Agent 工作目录，请选择专用项目目录',
      };
    }
    if (normalizedHomeSet.has(normalizePathForCompare(variant, platform))) {
      return {
        valid: false,
        error:
          '不能将用户主目录（$HOME）设为 Agent 工作目录，请选择专用子目录（例如 ~/ChatBotWorkspace）',
      };
    }
    if (isSensitiveSystemDir(variant, platform)) {
      return {
        valid: false,
        error: '不能将系统敏感目录设为 Agent 工作目录，请选择专用项目目录',
      };
    }
  }

  return {
    valid: true,
    resolvedPath: resolvedCandidate,
  };
}

function persistDaemonConfigWorkdir(
  configPath: string,
  workdir: string,
  platform: NodeJS.Platform
): void {
  if (!fs.existsSync(configPath)) {
    return;
  }
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return;
  }
  const nextPayload = JSON.stringify(
    {
      ...(parsed as Record<string, unknown>),
      workdir,
    },
    null,
    2
  );
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`;
  fs.writeFileSync(tempPath, `${nextPayload}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  if (platform !== 'win32' && process.platform !== 'win32') {
    fs.chmodSync(tempPath, 0o600);
  }
  fs.renameSync(tempPath, configPath);
}

export interface ResolveBinaryOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly resourcesPath?: string;
  readonly workspaceRoot?: string;
  readonly platform?: NodeJS.Platform;
}

export interface DaemonManagerOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly resourcesPath?: string;
  readonly workspaceRoot?: string;
  readonly defaultWorkdir?: string;
  readonly platform?: NodeJS.Platform;
  readonly detectExternalPid?: () => Promise<number | null>;
  readonly crashBackoff?: CrashBackoffPolicyOptions;
  readonly logEmitThrottleMs?: number;
}

export function stripAnsiAndRedactSecrets(input: string): string {
  return input
    .replace(ANSI_OSC_REGEX, '')
    .replace(ANSI_CSI_REGEX, '')
    .replace(PAT_TOKEN_REGEX, 'pat_[REDACTED]')
    .replace(CLI_TOKEN_ARG_REGEX, '$1[REDACTED]')
    .replace(SIDEBAR_TOKEN_ENV_REGEX, '$1[REDACTED]')
    .replace(AUTH_BEARER_REGEX, '$1[REDACTED]');
}

export function parseProbeOutput(stdout: string): string[] {
  const platforms = new Set<string>();
  const lines = stdout.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = stripAnsiAndRedactSecrets(rawLine).trim();
    if (!line) {
      continue;
    }
    if (
      line.startsWith('PLATFORM') ||
      line.startsWith('Detected ') ||
      line.startsWith('No supported ')
    ) {
      continue;
    }
    const firstCol = line.split(/\s+/)[0]?.toLowerCase() ?? '';
    if (/^[a-z0-9][a-z0-9_-]*$/.test(firstCol)) {
      platforms.add(firstCol);
    }
  }
  return Array.from(platforms).sort();
}

export function resolveDaemonConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): string {
  const directOverride = env.CHATBOT_DAEMON_CONFIG?.trim();
  if (directOverride) {
    return path.resolve(directOverride);
  }
  const homeOverride = env.CHATBOT_DAEMON_HOME?.trim();
  if (homeOverride) {
    return path.join(path.resolve(homeOverride), 'config.json');
  }
  const canonicalPath = path.join(homeDir, '.chatbot-daemon', 'config.json');
  const legacyPath = path.join(homeDir, '.pachat-daemon', 'config.json');
  if (!fs.existsSync(canonicalPath) && fs.existsSync(legacyPath)) {
    try {
      fs.mkdirSync(path.dirname(canonicalPath), { recursive: true, mode: 0o700 });
      fs.copyFileSync(legacyPath, canonicalPath);
      if (process.platform !== 'win32') {
        fs.chmodSync(canonicalPath, 0o600);
      }
      return canonicalPath;
    } catch {
      return legacyPath;
    }
  }
  return canonicalPath;
}

export function resolveDaemonOwnerMetaPath(configPath: string): string {
  return path.join(path.dirname(configPath), 'desktop-owner.json');
}

export function resolveDaemonPidFilePath(configPath: string): string {
  return path.join(path.dirname(configPath), 'desktop-daemon.pid');
}

export function readDaemonOwnerUserId(configPath: string): string | null {
  try {
    const raw = fs.readFileSync(resolveDaemonOwnerMetaPath(configPath), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (typeof record.ownerUserId !== 'string') {
      return null;
    }
    const trimmed = record.ownerUserId.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function writeDaemonOwnerUserId(
  configPath: string,
  ownerUserId: string
): void {
  const normalizedOwner = ownerUserId.trim();
  if (!normalizedOwner) {
    return;
  }
  const metaPath = resolveDaemonOwnerMetaPath(configPath);
  fs.mkdirSync(path.dirname(metaPath), { recursive: true, mode: 0o700 });
  const payload = JSON.stringify(
    {
      ownerUserId: normalizedOwner,
      updatedAt: new Date().toISOString(),
    },
    null,
    2
  );
  const tempPath = `${metaPath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`;
  fs.writeFileSync(tempPath, `${payload}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  if (process.platform !== 'win32') {
    fs.chmodSync(tempPath, 0o600);
  }
  fs.renameSync(tempPath, metaPath);
}

export function readDaemonConfigSummary(
  configPath: string
): DaemonConfigSummary {
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return { configured: false, serverUrl: null, workdir: null };
    }
    const record = parsed as Record<string, unknown>;
    const serverUrl =
      typeof record.serverUrl === 'string' && record.serverUrl.trim().length > 0
        ? record.serverUrl.trim()
        : null;
    const hasToken =
      typeof record.token === 'string' && record.token.trim().length > 0;
    const workdir =
      typeof record.workdir === 'string' && record.workdir.trim().length > 0
        ? record.workdir.trim()
        : null;
    return {
      configured: Boolean(serverUrl && hasToken),
      serverUrl,
      workdir,
    };
  } catch {
    return { configured: false, serverUrl: null, workdir: null };
  }
}

function isExecutableFile(
  filePath: string,
  platform: NodeJS.Platform
): boolean {
  try {
    const stats = fs.statSync(filePath);
    if (!stats.isFile()) {
      return false;
    }
    if (platform === 'win32') {
      return true;
    }
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveDaemonBinaryPath(
  options: ResolveBinaryOptions = {}
): string | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const binName =
    platform === 'win32' ? 'chatbot-daemon.exe' : 'chatbot-daemon';

  const candidates: string[] = [];

  const envBin = env.CHATBOT_DAEMON_BIN?.trim();
  if (envBin) {
    candidates.push(path.resolve(envBin));
  }

  if (options.resourcesPath) {
    candidates.push(path.join(options.resourcesPath, 'bin', binName));
  }

  if (options.workspaceRoot) {
    candidates.push(path.join(options.workspaceRoot, 'daemon', 'bin', binName));
  }

  const pathVar = env.PATH ?? '';
  if (pathVar) {
    for (const dir of pathVar.split(path.delimiter)) {
      const trimmed = dir.trim();
      if (trimmed) {
        candidates.push(path.join(trimmed, binName));
      }
    }
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate, platform)) {
      return candidate;
    }
  }

  return null;
}

export function buildDaemonEnv(
  baseEnv: NodeJS.ProcessEnv,
  configPath: string,
  platform: NodeJS.Platform = process.platform,
  extraEnv: Readonly<Record<string, string | undefined>> = {}
): NodeJS.ProcessEnv {
  const cleanOverrides: Record<string, string> = {};
  const keysToDelete = new Set<string>();
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined || value === '') {
      keysToDelete.add(key);
    } else {
      cleanOverrides[key] = value;
    }
  }

  const sanitized = buildCleanChildEnv(baseEnv, cleanOverrides, platform);
  for (const key of keysToDelete) {
    delete sanitized[key];
  }
  const existingNoProxy = sanitized.NO_PROXY ?? sanitized.no_proxy ?? '';
  const mergedSet = new Set(
    existingNoProxy
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
  );
  mergedSet.add('localhost');
  mergedSet.add('127.0.0.1');
  const mergedNoProxy = Array.from(mergedSet).join(',');

  const nextEnv: NodeJS.ProcessEnv = {
    ...sanitized,
    NO_PROXY: mergedNoProxy,
    no_proxy: mergedNoProxy,
  };

  if (
    sanitized.CHATBOT_DAEMON_CONFIG?.trim() &&
    !sanitized.CHATBOT_DAEMON_HOME?.trim()
  ) {
    nextEnv.CHATBOT_DAEMON_HOME = path.dirname(configPath);
  }

  return nextEnv;
}

function execFileAsync(
  file: string,
  args: readonly string[],
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly timeout?: number;
  }
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        env: options.env,
        timeout: options.timeout,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          const message = stripAnsiAndRedactSecrets(
            stderr.trim() || stdout.trim() || error.message
          );
          reject(new Error(message));
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

async function detectUnixExternalDaemonPid(
  excludePid: number | null
): Promise<number | null> {
  if (process.platform === 'win32') {
    return null;
  }
  try {
    const { stdout } = await execFileAsync(
      'pgrep',
      ['-f', 'chatbot-daemon start'],
      { timeout: PGREP_TIMEOUT_MS }
    );
    const pids = stdout
      .split(/\r?\n/)
      .map((line) => Number.parseInt(line.trim(), 10))
      .filter(
        (pid) =>
          Number.isInteger(pid) &&
          pid > 0 &&
          pid !== process.pid &&
          pid !== excludePid
      );
    return pids[0] ?? null;
  } catch {
    return null;
  }
}

export class DaemonManager {
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly resourcesPath?: string;
  private readonly workspaceRoot?: string;
  private readonly platform: NodeJS.Platform;
  private readonly customDetectExternalPid?: () => Promise<number | null>;
  private readonly operationGate = new AsyncOperationGate();
  private readonly crashPolicy: CrashBackoffPolicy;
  private readonly logEmitThrottleMs: number;

  private state: ManagedDaemonRunState = 'stopped';
  private child: ChildProcess | null = null;
  private externalPid: number | null = null;
  private stoppingManaged = false;
  private disposed = false;
  private workdir: string;
  private lastError: string | null = null;
  private extraEnv: Readonly<Record<string, string | undefined>> = {};
  private detectedClis: string[] = [];
  private recentLogs: string[] = [];
  private partialStdout = '';
  private partialStderr = '';
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private logEmitTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<(status: ManagedDaemonStatus) => void>();

  constructor(options: DaemonManagerOptions = {}) {
    this.env = options.env ?? process.env;
    this.homeDir = options.homeDir ?? os.homedir();
    this.resourcesPath = options.resourcesPath;
    this.workspaceRoot = options.workspaceRoot;
    this.platform = options.platform ?? process.platform;
    this.customDetectExternalPid = options.detectExternalPid;
    this.crashPolicy = new CrashBackoffPolicy(options.crashBackoff);
    this.logEmitThrottleMs =
      options.logEmitThrottleMs ?? DEFAULT_LOG_EMIT_THROTTLE_MS;

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const summary = readDaemonConfigSummary(configPath);
    const fallbackWorkdir = this.resolveFallbackWorkdir();
    if (options.defaultWorkdir?.trim()) {
      this.workdir = path.resolve(options.defaultWorkdir.trim());
    } else if (summary.workdir) {
      const validation = validateSafeDaemonWorkdir(
        summary.workdir,
        this.homeDir,
        this.platform
      );
      this.workdir =
        validation.valid && validation.resolvedPath
          ? validation.resolvedPath
          : fallbackWorkdir;
    } else {
      this.workdir = fallbackWorkdir;
    }
    this.state = summary.configured ? 'stopped' : 'not_configured';
  }

  private resolveFallbackWorkdir(): string {
    if (this.workspaceRoot?.trim()) {
      const validation = validateSafeDaemonWorkdir(
        this.workspaceRoot,
        this.homeDir,
        this.platform
      );
      if (validation.valid && validation.resolvedPath) {
        return validation.resolvedPath;
      }
    }
    return resolveDefaultDaemonWorkdir(this.homeDir);
  }

  onStatusChange(listener: (status: ManagedDaemonStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): ManagedDaemonStatus {
    const binaryPath = resolveDaemonBinaryPath({
      env: this.env,
      resourcesPath: this.resourcesPath,
      workspaceRoot: this.workspaceRoot,
      platform: this.platform,
    });
    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const config = readDaemonConfigSummary(configPath);
    const ownerUserId = readDaemonOwnerUserId(configPath);
    const pid =
      this.child && this.child.exitCode === null && this.child.pid
        ? this.child.pid
        : this.state === 'external'
          ? this.externalPid
          : null;

    return {
      state: this.state,
      binaryPath,
      binaryFound: binaryPath !== null,
      configPath,
      configured: config.configured,
      serverUrl: config.serverUrl,
      ownerUserId,
      pid,
      workdir: this.workdir,
      lastError: this.lastError,
      recentLogs: [...this.recentLogs],
      detectedClis: [...this.detectedClis],
    };
  }

  async getStatus(): Promise<ManagedDaemonStatus> {
    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const config = readDaemonConfigSummary(configPath);

    if (this.child && this.child.exitCode === null) {
      if (this.state !== 'starting' && this.state !== 'running') {
        this.state = 'running';
      }
      return this.getSnapshot();
    }

    const foundExternalPid = await this.findExternalPid();
    if (foundExternalPid !== null) {
      this.externalPid = foundExternalPid;
      this.state = 'external';
      this.lastError = null;
      return this.getSnapshot();
    }

    this.externalPid = null;
    if (this.state === 'external' || this.state === 'running') {
      this.state = config.configured ? 'stopped' : 'not_configured';
    } else if (this.state === 'not_configured' && config.configured) {
      this.state = 'stopped';
    } else if (this.state === 'stopped' && !config.configured) {
      this.state = 'not_configured';
    }

    return this.getSnapshot();
  }

  async probe(): Promise<readonly string[]> {
    const binaryPath = resolveDaemonBinaryPath({
      env: this.env,
      resourcesPath: this.resourcesPath,
      workspaceRoot: this.workspaceRoot,
      platform: this.platform,
    });
    if (!binaryPath) {
      return [];
    }

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    try {
      const { stdout } = await execFileAsync(binaryPath, ['probe'], {
        env: buildDaemonEnv(this.env, configPath, this.platform),
        timeout: PROBE_TIMEOUT_MS,
      });
      this.detectedClis = parseProbeOutput(stdout);
      this.emitStatus();
      return [...this.detectedClis];
    } catch (error) {
      const message = stripAnsiAndRedactSecrets(
        error instanceof Error ? error.message : 'probe failed'
      );
      this.appendLog(`probe error: ${message}`);
      this.emitStatus();
      return [...this.detectedClis];
    }
  }

  configureAndStart(
    options: ConfigureDaemonOptions
  ): Promise<ManagedDaemonStatus> {
    this.cancelScheduledRestart();
    this.crashPolicy.reset();
    return this.operationGate.run(() => this.configureAndStartUnlocked(options));
  }

  private async configureAndStartUnlocked(
    options: ConfigureDaemonOptions
  ): Promise<ManagedDaemonStatus> {
    const serverUrl = options.serverUrl.trim().replace(/\/+$/, '');
    const token = options.token.trim();

    if (!isSafeExternalHttpUrl(serverUrl)) {
      this.state = 'error';
      this.lastError = '无效的服务端地址，仅支持 http:// 或 https://';
      this.emitStatus();
      return this.getSnapshot();
    }

    if (!token) {
      this.state = 'error';
      this.lastError = '访问令牌不能为空';
      this.emitStatus();
      return this.getSnapshot();
    }

    const binaryPath = resolveDaemonBinaryPath({
      env: this.env,
      resourcesPath: this.resourcesPath,
      workspaceRoot: this.workspaceRoot,
      platform: this.platform,
    });
    if (!binaryPath) {
      this.state = 'error';
      this.lastError = '未找到 chatbot-daemon 可执行文件';
      this.emitStatus();
      return this.getSnapshot();
    }

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    try {
      const { stdout, stderr } = await execFileAsync(
        binaryPath,
        ['login', '--server', serverUrl, '--token', token],
        {
          env: buildDaemonEnv(this.env, configPath, this.platform),
          timeout: LOGIN_TIMEOUT_MS,
        }
      );
      this.appendCompletedLines(stdout);
      this.appendCompletedLines(stderr);
      this.lastError = null;
    } catch (error) {
      this.state = 'error';
      this.lastError = stripAnsiAndRedactSecrets(
        error instanceof Error ? error.message : '登录配置失败'
      );
      this.appendLog(`login failed: ${this.lastError}`);
      this.emitStatus();
      return this.getSnapshot();
    }

    const ownerUserId = options.ownerUserId?.trim();
    if (ownerUserId) {
      try {
        writeDaemonOwnerUserId(configPath, ownerUserId);
      } catch (error) {
        const message = stripAnsiAndRedactSecrets(
          error instanceof Error ? error.message : String(error)
        );
        this.appendLog(`failed to persist daemon owner metadata: ${message}`);
      }
    }

    if (options.workdir?.trim()) {
      const workdirValidation = validateSafeDaemonWorkdir(
        options.workdir,
        this.homeDir,
        this.platform
      );
      if (!workdirValidation.valid || !workdirValidation.resolvedPath) {
        this.state = 'error';
        this.lastError =
          workdirValidation.error ?? '工作目录不安全，请选择专用的项目目录';
        this.emitStatus();
        return this.getSnapshot();
      }
      this.workdir = workdirValidation.resolvedPath;
    }

    if (this.child || this.state === 'external') {
      return this.restartUnlocked({ workdir: this.workdir });
    }
    return this.startUnlocked({ workdir: this.workdir });
  }

  setExtraEnv(env: Readonly<Record<string, string | undefined>>): void {
    this.extraEnv = { ...env };
  }

  syncExtraEnv(env: Readonly<Record<string, string | undefined>>): void {
    this.setExtraEnv(env);
  }

  setWorkdir(candidate: string): Promise<SetDaemonWorkdirResult> {
    return this.operationGate.run(() => this.setWorkdirUnlocked(candidate));
  }

  private async setWorkdirUnlocked(
    candidate: string
  ): Promise<SetDaemonWorkdirResult> {
    const validation = validateSafeDaemonWorkdir(
      candidate,
      this.homeDir,
      this.platform
    );
    if (!validation.valid || !validation.resolvedPath) {
      return {
        ok: false,
        error: validation.error ?? '工作目录不安全，请选择专用的项目目录',
        status: this.getSnapshot(),
      };
    }

    const nextWorkdir = validation.resolvedPath;
    try {
      fs.mkdirSync(nextWorkdir, { recursive: true });
      if (!fs.statSync(nextWorkdir).isDirectory()) {
        return {
          ok: false,
          error: '所选路径不是有效的目录',
          status: this.getSnapshot(),
        };
      }
    } catch (error) {
      return {
        ok: false,
        error: `无法创建工作目录：${stripAnsiAndRedactSecrets(
          error instanceof Error ? error.message : String(error)
        )}`,
        status: this.getSnapshot(),
      };
    }

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    try {
      persistDaemonConfigWorkdir(configPath, nextWorkdir, this.platform);
    } catch (error) {
      return {
        ok: false,
        error: `保存工作目录配置失败：${stripAnsiAndRedactSecrets(
          error instanceof Error ? error.message : String(error)
        )}`,
        status: this.getSnapshot(),
      };
    }

    this.workdir = nextWorkdir;
    this.appendLog(`updated daemon workdir to ${nextWorkdir}`);

    if (
      this.child &&
      this.child.exitCode === null &&
      this.state === 'running'
    ) {
      this.cancelScheduledRestart();
      this.crashPolicy.reset();
      const restarted = await this.restartUnlocked({ workdir: nextWorkdir });
      if (restarted.state === 'error') {
        return {
          ok: false,
          error: restarted.lastError ?? '重启本机 Daemon 失败',
          status: restarted,
        };
      }
      return {
        ok: true,
        status: restarted,
      };
    }

    if (this.state === 'error') {
      const summary = readDaemonConfigSummary(configPath);
      this.state = summary.configured ? 'stopped' : 'not_configured';
      this.lastError = null;
    }

    this.emitStatus();
    return {
      ok: true,
      status: this.getSnapshot(),
    };
  }

  start(options?: {
    readonly workdir?: string;
  }): Promise<ManagedDaemonStatus> {
    this.cancelScheduledRestart();
    this.crashPolicy.reset();
    return this.operationGate.run(() => this.startUnlocked(options));
  }

  private async startUnlocked(options?: {
    readonly workdir?: string;
  }): Promise<ManagedDaemonStatus> {
    if (this.disposed) {
      return this.getSnapshot();
    }

    const candidateWorkdir = options?.workdir?.trim()
      ? options.workdir.trim()
      : this.workdir;

    if (this.child && this.child.exitCode === null) {
      return this.getSnapshot();
    }

    const binaryPath = resolveDaemonBinaryPath({
      env: this.env,
      resourcesPath: this.resourcesPath,
      workspaceRoot: this.workspaceRoot,
      platform: this.platform,
    });
    if (!binaryPath) {
      this.state = 'error';
      this.lastError = '未找到 chatbot-daemon 可执行文件';
      this.emitStatus();
      return this.getSnapshot();
    }

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const pidFilePath = resolveDaemonPidFilePath(configPath);
    const config = readDaemonConfigSummary(configPath);
    if (!config.configured) {
      this.state = 'not_configured';
      this.lastError = null;
      this.emitStatus();
      return this.getSnapshot();
    }

    const existingExternalPid = await this.findExternalPid();
    if (existingExternalPid !== null) {
      this.externalPid = existingExternalPid;
      this.state = 'external';
      this.lastError = null;
      this.appendLog(
        `detected running external chatbot-daemon (pid=${existingExternalPid})`
      );
      this.emitStatus();
      return this.getSnapshot();
    }

    const workdirValidation = validateSafeDaemonWorkdir(
      candidateWorkdir,
      this.homeDir,
      this.platform
    );
    if (!workdirValidation.valid || !workdirValidation.resolvedPath) {
      this.state = 'error';
      this.lastError =
        workdirValidation.error ?? '工作目录不安全，请选择专用的项目目录';
      this.appendLog(`refused unsafe workdir: ${this.lastError}`);
      this.emitStatus();
      return this.getSnapshot();
    }

    const safeWorkdir = workdirValidation.resolvedPath;
    try {
      fs.mkdirSync(safeWorkdir, { recursive: true });
      if (!fs.statSync(safeWorkdir).isDirectory()) {
        throw new Error('目标路径不是目录');
      }
    } catch (error) {
      this.state = 'error';
      this.lastError = `无法准备 Agent 工作目录：${stripAnsiAndRedactSecrets(
        error instanceof Error ? error.message : String(error)
      )}`;
      this.appendLog(`failed to prepare workdir: ${this.lastError}`);
      this.emitStatus();
      return this.getSnapshot();
    }
    this.workdir = safeWorkdir;

    this.state = 'starting';
    this.lastError = null;
    this.stoppingManaged = false;
    this.partialStdout = '';
    this.partialStderr = '';
    this.emitStatus();

    const child = spawn(binaryPath, ['start', '--workdir', this.workdir], {
      env: buildDaemonEnv(
        this.env,
        configPath,
        this.platform,
        this.extraEnv
      ),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (this.child === child) {
        this.appendStreamChunk('stdout', chunk.toString());
      }
    });
    child.stdout?.on('end', () => {
      if (this.child === child) {
        this.flushPartialStream('stdout');
      }
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (this.child === child) {
        this.appendStreamChunk('stderr', chunk.toString());
      }
    });
    child.stderr?.on('end', () => {
      if (this.child === child) {
        this.flushPartialStream('stderr');
      }
    });

    const startupSettled = new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (!done) {
          done = true;
          resolve();
        }
      };

      child.once('spawn', () => {
        if (this.child === child && child.exitCode === null) {
          if (child.pid) {
            writePidFileAtomic(pidFilePath, child.pid);
          }
          this.crashPolicy.markRunning();
          this.state = 'running';
          this.lastError = null;
          this.emitStatus();
        }
        setTimeout(finish, 80);
      });

      child.once('error', (error) => {
        if (this.child === child) {
          if (child.pid && readPidFile(pidFilePath) === child.pid) {
            removePidFileSafe(pidFilePath);
          }
          this.child = null;
          this.state = 'error';
          this.lastError = stripAnsiAndRedactSecrets(error.message);
          this.appendLog(`spawn error: ${this.lastError}`);
          this.emitStatus();
        }
        finish();
      });

      child.once('exit', (code, signal) => {
        const wasExpectedStop = this.stoppingManaged;
        if (this.child === child) {
          this.flushPartialStream('stdout');
          this.flushPartialStream('stderr');
          if (child.pid && readPidFile(pidFilePath) === child.pid) {
            removePidFileSafe(pidFilePath);
          }
          this.child = null;
          this.stoppingManaged = false;
          if (wasExpectedStop || code === 0) {
            const latestConfig = readDaemonConfigSummary(configPath);
            this.state = latestConfig.configured ? 'stopped' : 'not_configured';
          } else {
            this.state = 'error';
            const tail = this.recentLogs[this.recentLogs.length - 1];
            const baseError =
              tail ||
              `chatbot-daemon exited unexpectedly (code=${String(code)}, signal=${String(signal)})`;
            this.lastError = baseError;
            if (!this.disposed) {
              const decision = this.crashPolicy.recordCrash();
              if (decision.shouldRestart) {
                this.appendLog(
                  `chatbot-daemon exited unexpectedly (code=${String(code)}, signal=${String(signal)}); restarting in ${decision.delayMs}ms (attempt ${decision.attempt}/${decision.maxAttempts})`
                );
                this.scheduleCrashRestart(decision.delayMs);
              } else {
                this.lastError = `chatbot-daemon 连续崩溃超过上限，已暂停自动重启（${baseError}）`;
                this.appendLog(
                  `chatbot-daemon crash recovery exhausted after ${decision.maxAttempts} attempts`
                );
              }
            }
          }
          this.emitStatus();
        }
        finish();
      });
    });

    await startupSettled;
    return this.getSnapshot();
  }

  stop(): Promise<ManagedDaemonStatus> {
    this.cancelScheduledRestart();
    this.crashPolicy.reset();
    return this.operationGate.run(() => this.stopUnlocked());
  }

  private async stopUnlocked(): Promise<ManagedDaemonStatus> {
    this.cancelScheduledRestart();
    if (this.child) {
      await this.stopManagedChild();
      return this.getSnapshot();
    }

    const targetExternalPid = this.externalPid ?? (await this.findExternalPid());
    if (targetExternalPid !== null) {
      await this.stopExternalPid(targetExternalPid);
      this.externalPid = null;
      const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
      const config = readDaemonConfigSummary(configPath);
      this.state = config.configured ? 'stopped' : 'not_configured';
      this.lastError = null;
      this.emitStatus();
      return this.getSnapshot();
    }

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const config = readDaemonConfigSummary(configPath);
    this.state = config.configured ? 'stopped' : 'not_configured';
    this.emitStatus();
    return this.getSnapshot();
  }

  restart(options?: {
    readonly workdir?: string;
  }): Promise<ManagedDaemonStatus> {
    this.cancelScheduledRestart();
    this.crashPolicy.reset();
    return this.operationGate.run(() => this.restartUnlocked(options));
  }

  private async restartUnlocked(options?: {
    readonly workdir?: string;
  }): Promise<ManagedDaemonStatus> {
    await this.stopUnlocked();
    return this.startUnlocked(options);
  }

  async prepareOnBoot(): Promise<ManagedDaemonStatus> {
    const status = await this.getStatus();
    if (status.binaryFound) {
      void this.probe();
    }
    this.emitStatus();
    return status;
  }

  syncAccount(userId: string | null): Promise<ManagedDaemonStatus> {
    return this.operationGate.run(() => this.runSyncAccountUnlocked(userId));
  }

  private async runSyncAccountUnlocked(
    userId: string | null
  ): Promise<ManagedDaemonStatus> {
    const normalizedUserId = userId?.trim() || null;
    const status = await this.getStatus();
    if (status.binaryFound && this.detectedClis.length === 0) {
      void this.probe();
    }

    if (normalizedUserId === null) {
      this.cancelScheduledRestart();
      this.crashPolicy.reset();
      if (this.child) {
        await this.stopManagedChild();
        this.appendLog('stopped managed chatbot-daemon on logout');
      }
      this.emitStatus();
      return this.getSnapshot();
    }

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const ownerUserId = readDaemonOwnerUserId(configPath);
    if (ownerUserId === normalizedUserId) {
      if (
        status.binaryFound &&
        status.configured &&
        status.state === 'stopped'
      ) {
        this.cancelScheduledRestart();
        this.crashPolicy.reset();
        return this.startUnlocked();
      }
      this.emitStatus();
      return this.getSnapshot();
    }

    this.cancelScheduledRestart();
    this.crashPolicy.reset();
    if (this.child) {
      await this.stopManagedChild();
      this.appendLog('stopped managed chatbot-daemon due to account switch');
    }
    this.emitStatus();
    return this.getSnapshot();
  }

  autoStartIfConfigured(): Promise<ManagedDaemonStatus> {
    return this.operationGate.run(() => this.autoStartIfConfiguredUnlocked());
  }

  private async autoStartIfConfiguredUnlocked(): Promise<ManagedDaemonStatus> {
    const status = await this.getStatus();
    if (status.binaryFound) {
      void this.probe();
    }
    if (
      status.binaryFound &&
      status.configured &&
      status.state === 'stopped'
    ) {
      this.cancelScheduledRestart();
      this.crashPolicy.reset();
      return this.startUnlocked();
    }
    this.emitStatus();
    return status;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.cancelScheduledRestart();
    this.clearLogEmitTimer();
    await this.operationGate.run(async () => {
      // Only stop the child process spawned by this Electron app; never kill an external daemon.
      if (this.child) {
        await this.stopManagedChild();
      }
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
    if (this.disposed) {
      return;
    }
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.disposed) {
        return;
      }
      void this.operationGate.run(() => this.startUnlocked());
    }, delayMs);
    this.restartTimer.unref?.();
  }

  private async findExternalPid(): Promise<number | null> {
    if (this.customDetectExternalPid) {
      return this.customDetectExternalPid();
    }

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const pidFilePath = resolveDaemonPidFilePath(configPath);
    const persistedPid = readPidFile(pidFilePath);
    if (
      persistedPid !== null &&
      persistedPid !== process.pid &&
      persistedPid !== this.child?.pid
    ) {
      if (isProcessAlive(persistedPid)) {
        return persistedPid;
      }
      removePidFileSafe(pidFilePath);
    }

    if (this.platform === 'win32') {
      return null;
    }
    return detectUnixExternalDaemonPid(this.child?.pid ?? null);
  }

  private async stopManagedChild(): Promise<void> {
    const child = this.child;
    if (!child) {
      return;
    }

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const pidFilePath = resolveDaemonPidFilePath(configPath);
    const managedPid = child.pid ?? null;

    this.stoppingManaged = true;
    if (child.exitCode !== null) {
      if (managedPid !== null && readPidFile(pidFilePath) === managedPid) {
        removePidFileSafe(pidFilePath);
      }
      this.child = null;
      this.stoppingManaged = false;
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (!settled) {
          settled = true;
          clearTimeout(forceTimer);
          resolve();
        }
      };

      child.once('exit', done);

      if (this.platform === 'win32' && managedPid !== null) {
        void terminateProcessTree(managedPid, {
          platform: 'win32',
          force: true,
        });
      } else {
        try {
          child.kill('SIGTERM');
        } catch {
          done();
          return;
        }
      }

      const forceTimer = setTimeout(() => {
        if (child.exitCode === null) {
          if (this.platform === 'win32' && managedPid !== null) {
            void terminateProcessTree(managedPid, {
              platform: 'win32',
              force: true,
            });
          } else {
            try {
              child.kill('SIGKILL');
            } catch {
              // Process already exited.
            }
          }
        }
        done();
      }, STOP_GRACE_MS);
    });

    this.flushPartialStream('stdout');
    this.flushPartialStream('stderr');
    if (managedPid !== null && readPidFile(pidFilePath) === managedPid) {
      removePidFileSafe(pidFilePath);
    }

    const config = readDaemonConfigSummary(configPath);
    this.child = null;
    this.stoppingManaged = false;
    this.state = config.configured ? 'stopped' : 'not_configured';
    this.lastError = null;
    this.emitStatus();
  }

  private async stopExternalPid(pid: number): Promise<void> {
    await stopPidGracefully(pid, {
      platform: this.platform,
      graceMs: STOP_GRACE_MS,
    });
    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const pidFilePath = resolveDaemonPidFilePath(configPath);
    if (readPidFile(pidFilePath) === pid) {
      removePidFileSafe(pidFilePath);
    }
  }

  private appendStreamChunk(stream: 'stdout' | 'stderr', chunk: string): void {
    const combined =
      (stream === 'stdout' ? this.partialStdout : this.partialStderr) + chunk;
    const parts = combined.split(/\r?\n/);
    const remainder = parts.pop() ?? '';

    let appended = false;
    for (const line of parts) {
      if (this.pushRedactedLogLine(line)) {
        appended = true;
      }
    }

    if (remainder.length > MAX_PARTIAL_LINE_LENGTH) {
      if (this.pushRedactedLogLine(remainder)) {
        appended = true;
      }
      if (stream === 'stdout') {
        this.partialStdout = '';
      } else {
        this.partialStderr = '';
      }
    } else if (stream === 'stdout') {
      this.partialStdout = remainder;
    } else {
      this.partialStderr = remainder;
    }

    if (appended) {
      this.scheduleLogEmit();
    }
  }

  private flushPartialStream(stream: 'stdout' | 'stderr'): void {
    const buffered =
      stream === 'stdout' ? this.partialStdout : this.partialStderr;
    if (stream === 'stdout') {
      this.partialStdout = '';
    } else {
      this.partialStderr = '';
    }
    if (buffered) {
      this.pushRedactedLogLine(buffered);
    }
  }

  private appendCompletedLines(text: string): void {
    let appended = false;
    for (const rawLine of text.split(/\r?\n/)) {
      if (this.pushRedactedLogLine(rawLine)) {
        appended = true;
      }
    }
    if (appended) {
      this.scheduleLogEmit();
    }
  }

  private pushRedactedLogLine(rawLine: string): boolean {
    const cleaned = stripAnsiAndRedactSecrets(rawLine).trim();
    if (!cleaned) {
      return false;
    }
    this.recentLogs.push(cleaned);
    if (this.recentLogs.length > MAX_LOG_LINES) {
      this.recentLogs.splice(0, this.recentLogs.length - MAX_LOG_LINES);
    }
    return true;
  }

  private appendLog(line: string): void {
    this.pushRedactedLogLine(line);
  }

  private clearLogEmitTimer(): void {
    if (this.logEmitTimer !== null) {
      clearTimeout(this.logEmitTimer);
      this.logEmitTimer = null;
    }
  }

  private scheduleLogEmit(): void {
    if (this.disposed || this.listeners.size === 0) {
      return;
    }
    if (this.logEmitThrottleMs <= 0) {
      this.emitStatus();
      return;
    }
    if (this.logEmitTimer !== null) {
      return;
    }
    this.logEmitTimer = setTimeout(() => {
      this.logEmitTimer = null;
      if (!this.disposed) {
        this.emitStatus();
      }
    }, this.logEmitThrottleMs);
    this.logEmitTimer.unref?.();
  }

  private emitStatus(): void {
    this.clearLogEmitTimer();
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
