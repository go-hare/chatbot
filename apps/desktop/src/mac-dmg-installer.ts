import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const DEV_DIST_APP_SUFFIX = '/apps/desktop/dist/ChatBot.app';

export interface ResolveInstalledMacAppBundleOptions {
  readonly platform?: NodeJS.Platform;
  readonly isPackaged?: boolean;
  readonly resourcesPath?: string;
  readonly existsSync?: (targetPath: string) => boolean;
}

export type MacExecFileAsync = (
  file: string,
  args: readonly string[]
) => Promise<{ readonly stdout: string; readonly stderr: string }>;

export interface InstallMacDmgOptions {
  readonly dmgPath: string;
  readonly execPath?: string;
  readonly resourcesPath?: string;
  readonly isPackaged?: boolean;
  readonly pid?: number;
  readonly platform?: NodeJS.Platform;
  readonly requestQuit: () => void;
  readonly execFileFn?: MacExecFileAsync;
  readonly verifyAppSignature?: (appBundlePath: string) => Promise<boolean>;
}

export function resolveInstalledMacAppBundlePath(
  execPath: string,
  options?: ResolveInstalledMacAppBundleOptions
): string | null {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'darwin') {
    return null;
  }

  const trimmed = execPath.trim();
  if (!trimmed) {
    return null;
  }

  const normalized = path.posix.normalize(trimmed.replace(/\\/g, '/'));
  if (!normalized.startsWith('/')) {
    return null;
  }

  const segments = normalized.split('/');
  const appIndex = segments.findIndex(
    (segment, index) =>
      index > 0 &&
      index < segments.length - 1 &&
      segment.length > 4 &&
      segment.toLowerCase().endsWith('.app')
  );
  if (appIndex < 0) {
    return null;
  }

  const bundlePath = segments.slice(0, appIndex + 1).join('/');
  if (bundlePath.endsWith(DEV_DIST_APP_SUFFIX)) {
    return null;
  }

  const isPackaged = options?.isPackaged === true;
  const resourcesPath = options?.resourcesPath?.trim() ?? '';
  const existsSync = options?.existsSync ?? fs.existsSync;
  const hasPackagedWeb =
    resourcesPath.length > 0 &&
    existsSync(path.join(resourcesPath, 'web', 'index.html'));

  if (!isPackaged && !hasPackagedWeb) {
    return null;
  }

  return bundlePath;
}

export function buildMacDmgSwapScript(): string {
  return [
    'set -u',
    'pid="$1"',
    'mount_point="$2"',
    'src_app="$3"',
    'dst_app="$4"',
    'backup_app="${dst_app}.updating-backup"',
    'rollback_log="${HOME:-/tmp}/.chatbot-daemon/updater-rollback.log"',
    '',
    'log_rollback() {',
    '  mkdir -p "$(dirname "$rollback_log")" 2>/dev/null || true',
    '  printf \'%s [updater] %s (dst=%s backup=%s)\\n\' "$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo unknown)" "$1" "$dst_app" "$backup_app" >> "$rollback_log" 2>/dev/null || true',
    '}',
    '',
    'cleanup_mount() {',
    '  hdiutil detach -quiet "$mount_point" >/dev/null 2>&1 || hdiutil detach -force -quiet "$mount_point" >/dev/null 2>&1 || true',
    '  rmdir "$mount_point" >/dev/null 2>&1 || true',
    '}',
    '',
    'i=0',
    'while [ "$i" -lt 60 ]; do',
    '  if ! kill -0 "$pid" 2>/dev/null; then',
    '    break',
    '  fi',
    '  sleep 0.25',
    '  i=$((i + 1))',
    'done',
    '',
    'if kill -0 "$pid" 2>/dev/null; then',
    '  log_rollback "timed out waiting for previous process pid=$pid to exit"',
    '  cleanup_mount',
    '  exit 1',
    'fi',
    '',
    'rm -rf "$backup_app"',
    'if [ -e "$dst_app" ]; then',
    '  if ! mv "$dst_app" "$backup_app"; then',
    '    log_rollback "failed to move current app bundle to backup"',
    '    cleanup_mount',
    '    open -n "$dst_app" >/dev/null 2>&1 || true',
    '    exit 1',
    '  fi',
    'fi',
    '',
    'if ditto "$src_app" "$dst_app"; then',
    '  rm -rf "$backup_app"',
    '  cleanup_mount',
    '  open -n "$dst_app" >/dev/null 2>&1 || true',
    '  exit 0',
    'fi',
    '',
    'log_rollback "ditto failed; attempting rollback to previous bundle"',
    'rm -rf "$dst_app"',
    'if [ -e "$backup_app" ]; then',
    '  if ! mv "$backup_app" "$dst_app"; then',
    '    log_rollback "rollback mv failed; backup remains at $backup_app"',
    '  fi',
    'else',
    '  log_rollback "rollback backup missing"',
    'fi',
    'cleanup_mount',
    'if [ -e "$dst_app" ]; then',
    '  open -n "$dst_app" >/dev/null 2>&1 || true',
    'fi',
    'exit 1',
  ].join('\n');
}

export async function verifyMacAppSignature(
  appBundlePath: string,
  execFn: MacExecFileAsync = (file, args) => execFileAsync(file, [...args])
): Promise<boolean> {
  try {
    await execFn('codesign', ['--verify', '--deep', appBundlePath]);
    return true;
  } catch (error) {
    console.error(
      `[updater] macOS app code signature verification failed for ${appBundlePath}:`,
      error instanceof Error ? error.message : error
    );
    return false;
  }
}

function isDirectory(targetPath: string): boolean {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function findMountedAppBundle(mountPoint: string): string | null {
  const preferred = path.join(mountPoint, 'ChatBot.app');
  if (isDirectory(preferred)) {
    return preferred;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(mountPoint, { withFileTypes: true });
  } catch {
    return null;
  }

  const appBundles = entries.filter(
    (entry) =>
      entry.name.length > 4 &&
      entry.name.toLowerCase().endsWith('.app') &&
      entry.isDirectory()
  );

  if (appBundles.length === 1) {
    return path.join(mountPoint, appBundles[0].name);
  }

  return null;
}

async function detachAndRemoveMountPoint(
  mountPoint: string,
  mounted: boolean,
  execFn: MacExecFileAsync = (file, args) => execFileAsync(file, [...args])
): Promise<void> {
  if (mounted) {
    try {
      await execFn('hdiutil', ['detach', '-quiet', mountPoint]);
    } catch {
      try {
        await execFn('hdiutil', ['detach', '-force', '-quiet', mountPoint]);
      } catch {
        // Ignore best-effort detach failure.
      }
    }
  }

  try {
    fs.rmdirSync(mountPoint);
  } catch {
    // Ignore if already removed or still mounted.
  }
}

export async function installMacDmgAndRelaunch(
  options: InstallMacDmgOptions
): Promise<boolean> {
  const dmgPath = options.dmgPath.trim();
  if (!dmgPath || !dmgPath.toLowerCase().endsWith('.dmg')) {
    return false;
  }
  if (!fs.existsSync(dmgPath)) {
    return false;
  }

  const targetApp = resolveInstalledMacAppBundlePath(
    options.execPath ?? process.execPath,
    {
      platform: options.platform ?? process.platform,
      isPackaged: options.isPackaged,
      resourcesPath: options.resourcesPath ?? process.resourcesPath,
    }
  );
  if (!targetApp) {
    return false;
  }

  try {
    fs.accessSync(path.dirname(targetApp), fs.constants.W_OK);
  } catch {
    return false;
  }

  let mountPoint: string;
  try {
    mountPoint = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-update-mount-'));
  } catch {
    return false;
  }

  const execFn: MacExecFileAsync =
    options.execFileFn ?? ((file, args) => execFileAsync(file, [...args]));
  const verifySignatureFn =
    options.verifyAppSignature ??
    ((appBundlePath: string) => verifyMacAppSignature(appBundlePath, execFn));

  let mounted = false;
  try {
    await execFn('hdiutil', [
      'attach',
      '-nobrowse',
      '-readonly',
      '-mountpoint',
      mountPoint,
      dmgPath,
    ]);
    mounted = true;

    const sourceApp = findMountedAppBundle(mountPoint);
    if (!sourceApp) {
      await detachAndRemoveMountPoint(mountPoint, mounted, execFn);
      return false;
    }

    const signatureOk = await verifySignatureFn(sourceApp);
    if (!signatureOk) {
      await detachAndRemoveMountPoint(mountPoint, mounted, execFn);
      return false;
    }

    const pid = options.pid ?? process.pid;
    const child = spawn(
      '/bin/sh',
      [
        '-c',
        buildMacDmgSwapScript(),
        'chatbot-dmg-updater',
        String(pid),
        mountPoint,
        sourceApp,
        targetApp,
      ],
      {
        detached: true,
        stdio: 'ignore',
      }
    );
    child.on('error', () => undefined);
    child.unref();

    options.requestQuit();
    return true;
  } catch {
    await detachAndRemoveMountPoint(mountPoint, mounted, execFn);
    return false;
  }
}
