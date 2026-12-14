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

export interface InstallMacDmgOptions {
  readonly dmgPath: string;
  readonly execPath?: string;
  readonly resourcesPath?: string;
  readonly isPackaged?: boolean;
  readonly pid?: number;
  readonly platform?: NodeJS.Platform;
  readonly requestQuit: () => void;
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
    '  cleanup_mount',
    '  exit 1',
    'fi',
    '',
    'rm -rf "$backup_app"',
    'if [ -e "$dst_app" ]; then',
    '  if ! mv "$dst_app" "$backup_app"; then',
    '    cleanup_mount',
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
    'rm -rf "$dst_app"',
    'if [ -e "$backup_app" ]; then',
    '  mv "$backup_app" "$dst_app" || true',
    'fi',
    'cleanup_mount',
    'exit 1',
  ].join('\n');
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
  mounted: boolean
): Promise<void> {
  if (mounted) {
    try {
      await execFileAsync('hdiutil', ['detach', '-quiet', mountPoint]);
    } catch {
      try {
        await execFileAsync('hdiutil', [
          'detach',
          '-force',
          '-quiet',
          mountPoint,
        ]);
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

  let mounted = false;
  try {
    await execFileAsync('hdiutil', [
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
      await detachAndRemoveMountPoint(mountPoint, mounted);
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
    await detachAndRemoveMountPoint(mountPoint, mounted);
    return false;
  }
}
