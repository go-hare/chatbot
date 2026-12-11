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

const MAX_LOG_LINES = 80;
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

function buildDaemonEnv(
  baseEnv: NodeJS.ProcessEnv,
  configPath: string
): NodeJS.ProcessEnv {
  const existingNoProxy = baseEnv.NO_PROXY ?? baseEnv.no_proxy ?? '';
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
    ...baseEnv,
    NO_PROXY: mergedNoProxy,
    no_proxy: mergedNoProxy,
  };

  if (
    baseEnv.CHATBOT_DAEMON_CONFIG?.trim() &&
    !baseEnv.CHATBOT_DAEMON_HOME?.trim()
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

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class DaemonManager {
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly resourcesPath?: string;
  private readonly workspaceRoot?: string;
  private readonly platform: NodeJS.Platform;
  private readonly customDetectExternalPid?: () => Promise<number | null>;

  private state: ManagedDaemonRunState = 'stopped';
  private child: ChildProcess | null = null;
  private externalPid: number | null = null;
  private stoppingManaged = false;
  private workdir: string;
  private lastError: string | null = null;
  private extraEnv: Readonly<Record<string, string>> = {};
  private detectedClis: string[] = [];
  private recentLogs: string[] = [];
  private readonly listeners = new Set<(status: ManagedDaemonStatus) => void>();

  constructor(options: DaemonManagerOptions = {}) {
    this.env = options.env ?? process.env;
    this.homeDir = options.homeDir ?? os.homedir();
    this.resourcesPath = options.resourcesPath;
    this.workspaceRoot = options.workspaceRoot;
    this.platform = options.platform ?? process.platform;
    this.customDetectExternalPid = options.detectExternalPid;

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const summary = readDaemonConfigSummary(configPath);
    this.workdir =
      options.defaultWorkdir ??
      summary.workdir ??
      this.workspaceRoot ??
      this.homeDir;
    this.state = summary.configured ? 'stopped' : 'not_configured';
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
        env: buildDaemonEnv(this.env, configPath),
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

  async configureAndStart(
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
          env: buildDaemonEnv(this.env, configPath),
          timeout: LOGIN_TIMEOUT_MS,
        }
      );
      this.appendChunk(stdout);
      this.appendChunk(stderr);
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

    if (options.workdir?.trim()) {
      this.workdir = path.resolve(options.workdir.trim());
    }

    if (this.child || this.state === 'external') {
      return this.restart({ workdir: this.workdir });
    }
    return this.start({ workdir: this.workdir });
  }

  setExtraEnv(env: Readonly<Record<string, string>>): void {
    this.extraEnv = { ...env };
  }

  async start(options?: {
    readonly workdir?: string;
  }): Promise<ManagedDaemonStatus> {
    if (options?.workdir?.trim()) {
      this.workdir = path.resolve(options.workdir.trim());
    }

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

    this.state = 'starting';
    this.lastError = null;
    this.stoppingManaged = false;
    this.emitStatus();

    const child = spawn(binaryPath, ['start', '--workdir', this.workdir], {
      env: buildDaemonEnv({ ...this.env, ...this.extraEnv }, configPath),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;

    child.stdout?.on('data', (chunk: Buffer | string) => {
      this.appendChunk(chunk.toString());
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      this.appendChunk(chunk.toString());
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
          this.state = 'running';
          this.lastError = null;
          this.emitStatus();
        }
        setTimeout(finish, 80);
      });

      child.once('error', (error) => {
        if (this.child === child) {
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
          this.child = null;
          this.stoppingManaged = false;
          if (wasExpectedStop || code === 0) {
            const latestConfig = readDaemonConfigSummary(configPath);
            this.state = latestConfig.configured ? 'stopped' : 'not_configured';
          } else {
            this.state = 'error';
            const tail = this.recentLogs[this.recentLogs.length - 1];
            this.lastError =
              tail ||
              `chatbot-daemon exited unexpectedly (code=${String(code)}, signal=${String(signal)})`;
          }
          this.emitStatus();
        }
        finish();
      });
    });

    await startupSettled;
    return this.getSnapshot();
  }

  async stop(): Promise<ManagedDaemonStatus> {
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

  async restart(options?: {
    readonly workdir?: string;
  }): Promise<ManagedDaemonStatus> {
    await this.stop();
    return this.start(options);
  }

  async autoStartIfConfigured(): Promise<ManagedDaemonStatus> {
    const status = await this.getStatus();
    if (status.binaryFound) {
      void this.probe();
    }
    if (
      status.binaryFound &&
      status.configured &&
      status.state === 'stopped'
    ) {
      return this.start();
    }
    this.emitStatus();
    return status;
  }

  async dispose(): Promise<void> {
    // Only stop the child process spawned by this Electron app; never kill an external daemon.
    if (this.child) {
      await this.stopManagedChild();
    }
    this.listeners.clear();
  }

  private async findExternalPid(): Promise<number | null> {
    if (this.customDetectExternalPid) {
      return this.customDetectExternalPid();
    }
    return detectUnixExternalDaemonPid(this.child?.pid ?? null);
  }

  private async stopManagedChild(): Promise<void> {
    const child = this.child;
    if (!child) {
      return;
    }

    this.stoppingManaged = true;
    if (child.exitCode !== null) {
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

      try {
        child.kill('SIGTERM');
      } catch {
        done();
        return;
      }

      const forceTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Process already exited.
          }
        }
        done();
      }, STOP_GRACE_MS);
    });

    const configPath = resolveDaemonConfigPath(this.env, this.homeDir);
    const config = readDaemonConfigSummary(configPath);
    this.child = null;
    this.stoppingManaged = false;
    this.state = config.configured ? 'stopped' : 'not_configured';
    this.lastError = null;
    this.emitStatus();
  }

  private async stopExternalPid(pid: number): Promise<void> {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      return;
    }
    const deadline = Date.now() + STOP_GRACE_MS;
    while (Date.now() < deadline) {
      if (!isProcessAlive(pid)) {
        return;
      }
      await waitMs(100);
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Process already exited.
    }
  }

  private appendChunk(chunk: string): void {
    const lines = chunk.split(/\r?\n/);
    let appended = false;
    for (const rawLine of lines) {
      const cleaned = stripAnsiAndRedactSecrets(rawLine).trim();
      if (!cleaned) {
        continue;
      }
      this.recentLogs.push(cleaned);
      if (this.recentLogs.length > MAX_LOG_LINES) {
        this.recentLogs.splice(0, this.recentLogs.length - MAX_LOG_LINES);
      }
      appended = true;
    }
    if (appended) {
      this.emitStatus();
    }
  }

  private appendLog(line: string): void {
    const cleaned = stripAnsiAndRedactSecrets(line).trim();
    if (!cleaned) {
      return;
    }
    this.recentLogs.push(cleaned);
    if (this.recentLogs.length > MAX_LOG_LINES) {
      this.recentLogs.splice(0, this.recentLogs.length - MAX_LOG_LINES);
    }
  }

  private emitStatus(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
