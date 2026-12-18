import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOGIN_SHELL_PATH_TIMEOUT_MS = 3_000;
const PATH_SENTINEL_START = '__CHATBOT_PATH_START__';
const PATH_SENTINEL_END = '__CHATBOT_PATH_END__';

// Lowercase npm_/pnpm_ vars are injected by package-manager script runners.
// Matching case-sensitively keeps user settings like PNPM_HOME intact.
const DEV_LAUNCHER_ENV_PREFIXES = ['npm_', 'pnpm_'] as const;

// Desktop-control env vars must only come from explicit manager overrides,
// never leaked via inherited launcher/shell environments.
const INHERITED_CUA_ENV_PREFIXES = [
  'CHATBOT_CUA_DRIVER_',
  'CUA_DRIVER_',
] as const;

const DEV_LAUNCHER_ENV_NAMES = new Set<string>([
  'NODE_ENV',
  'NODE_PATH',
  'ELECTRON_RUN_AS_NODE',
  'NODE',
  'INIT_CWD',
  'PNPM_SCRIPT_SRC_DIR',
  'TURBO_HASH',
  'TURBO_INVOCATION_DIR',
  'TURBO_IS_TUI',
  'NODE_ENV_ELECTRON_VITE',
  'ELECTRON_CLI_ARGS',
  'ELECTRON_ENTRY',
  'ELECTRON_EXEC_PATH',
  'ELECTRON_MAJOR_VER',
  'ELECTRON_RENDERER_URL',
]);

export interface StdioErrorStream {
  readonly on: (
    event: 'error',
    listener: (error: NodeJS.ErrnoException) => void
  ) => unknown;
}

export function installStdioErrorGuard(
  streams: readonly (StdioErrorStream | undefined | null)[] = [
    process.stdout,
    process.stderr,
  ]
): void {
  for (const stream of streams) {
    stream?.on('error', (error: NodeJS.ErrnoException) => {
      if (error?.code === 'EPIPE' || error?.code === 'EIO') {
        return;
      }
      // Keep the main process alive even if a launcher pipe breaks unexpectedly.
    });
  }
}

export function appendMissingPathDirs(
  currentPath: string,
  extraDirs: readonly string[],
  delimiter: string = path.delimiter
): string {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const rawEntry of currentPath.split(delimiter)) {
    const entry = rawEntry.trim();
    if (!entry || seen.has(entry)) {
      continue;
    }
    seen.add(entry);
    result.push(entry);
  }

  for (const rawDir of extraDirs) {
    const dir = rawDir.trim();
    if (!dir || seen.has(dir)) {
      continue;
    }
    seen.add(dir);
    result.push(dir);
  }

  return result.join(delimiter);
}

export function defaultCommonPathDirs(
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform
): readonly string[] {
  if (platform === 'win32') {
    return [];
  }
  const pathApi = path.posix;
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    pathApi.join(homeDir, '.local', 'bin'),
    pathApi.join(homeDir, '.npm-global', 'bin'),
    pathApi.join(homeDir, '.cargo', 'bin'),
  ];
}

export type ExecFileSyncLike = (
  file: string,
  args: readonly string[],
  options: {
    readonly encoding: 'utf8';
    readonly timeout: number;
    readonly stdio: ['ignore', 'pipe', 'ignore'];
    readonly env: NodeJS.ProcessEnv;
  }
) => string;

export interface RecoverLoginShellPathOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly timeoutMs?: number;
  readonly execFileSyncFn?: ExecFileSyncLike;
  readonly existsSyncFn?: (filePath: string) => boolean;
}

function resolveDefaultPosixShell(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  existsSyncFn: (filePath: string) => boolean
): string {
  const configured = env.SHELL?.trim();
  if (configured) {
    return configured;
  }
  if (platform === 'darwin' && existsSyncFn('/bin/zsh')) {
    return '/bin/zsh';
  }
  if (existsSyncFn('/bin/bash')) {
    return '/bin/bash';
  }
  return '/bin/sh';
}

function extractSentinelPath(stdout: string): string {
  const startIdx = stdout.indexOf(PATH_SENTINEL_START);
  const endIdx = stdout.indexOf(PATH_SENTINEL_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    return stdout
      .slice(startIdx + PATH_SENTINEL_START.length, endIdx)
      .trim();
  }
  return stdout.trim();
}

export function recoverLoginShellPath(
  options: RecoverLoginShellPathOptions = {}
): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const existingPath = env.PATH ?? '';

  if (platform === 'win32') {
    return existingPath;
  }

  const homeDir = options.homeDir ?? os.homedir();
  const timeoutMs = options.timeoutMs ?? LOGIN_SHELL_PATH_TIMEOUT_MS;
  const existsSyncFn = options.existsSyncFn ?? fs.existsSync;
  const execFn: ExecFileSyncLike =
    options.execFileSyncFn ??
    ((file, args, opts) => execFileSync(file, [...args], opts));

  const shellBin = resolveDefaultPosixShell(platform, env, existsSyncFn);
  const printCmd = `printf "${PATH_SENTINEL_START}%s${PATH_SENTINEL_END}" "$PATH"`;

  let shellPath = '';
  try {
    const rawOutput = execFn(shellBin, ['-ilc', printCmd], {
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...env },
    });
    shellPath = extractSentinelPath(rawOutput);
  } catch {
    shellPath = '';
  }

  const commonDirs = defaultCommonPathDirs(homeDir, platform);
  const basePath = shellPath
    ? appendMissingPathDirs(shellPath, existingPath.split(':'), ':')
    : existingPath;

  return appendMissingPathDirs(basePath, commonDirs, ':');
}

export function applyLoginShellPath(
  options: RecoverLoginShellPathOptions = {}
): string {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') {
    return process.env.PATH ?? '';
  }
  const mergedPath = recoverLoginShellPath(options);
  if (mergedPath) {
    process.env.PATH = mergedPath;
  }
  return mergedPath;
}

function withoutScriptBins(
  rawPath: string,
  scriptDir: string,
  platform: NodeJS.Platform
): string {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const sep = platform === 'win32' ? ';' : ':';
  const scriptBins = new Set<string>();
  for (let dir = scriptDir; ; dir = pathApi.dirname(dir)) {
    scriptBins.add(pathApi.join(dir, 'node_modules', '.bin'));
    const parent = pathApi.dirname(dir);
    if (parent === dir) {
      break;
    }
  }
  return rawPath
    .split(sep)
    .filter(
      (entry) =>
        !scriptBins.has(entry) && pathApi.basename(entry) !== 'node-gyp-bin'
    )
    .join(sep);
}

export function buildCleanChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  overrides: Readonly<Record<string, string>> = {},
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const scriptDir = baseEnv.PNPM_SCRIPT_SRC_DIR?.trim();
  const nextEnv: NodeJS.ProcessEnv = { ...baseEnv };

  for (const key of Object.keys(nextEnv)) {
    const upperKey = key.toUpperCase();
    if (
      DEV_LAUNCHER_ENV_NAMES.has(key) ||
      DEV_LAUNCHER_ENV_PREFIXES.some((prefix) => key.startsWith(prefix)) ||
      INHERITED_CUA_ENV_PREFIXES.some((prefix) => upperKey.startsWith(prefix))
    ) {
      delete nextEnv[key];
    }
  }

  if (scriptDir) {
    const pathKey = Object.keys(nextEnv).find(
      (key) => key.toUpperCase() === 'PATH'
    );
    if (pathKey && typeof nextEnv[pathKey] === 'string') {
      nextEnv[pathKey] = withoutScriptBins(
        nextEnv[pathKey] ?? '',
        scriptDir,
        platform
      );
    }
  }

  for (const [key, value] of Object.entries(overrides)) {
    nextEnv[key] = value;
  }

  return nextEnv;
}
