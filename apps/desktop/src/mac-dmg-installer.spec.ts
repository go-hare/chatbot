import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildMacDmgSwapScript,
  installMacDmgAndRelaunch,
  resolveInstalledMacAppBundlePath,
  verifyMacAppSignature,
} from './mac-dmg-installer';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'chatbot-mac-dmg-installer-test-')
  );
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('resolveInstalledMacAppBundlePath', () => {
  it('resolves packaged /Applications/ChatBot.app bundle path on darwin', () => {
    expect(
      resolveInstalledMacAppBundlePath(
        '/Applications/ChatBot.app/Contents/MacOS/Electron',
        {
          platform: 'darwin',
          isPackaged: true,
        }
      )
    ).toBe('/Applications/ChatBot.app');

    expect(
      resolveInstalledMacAppBundlePath(
        '/Users/apple/Applications/ChatBot.app/Contents/MacOS/Electron',
        {
          platform: 'darwin',
          isPackaged: true,
        }
      )
    ).toBe('/Users/apple/Applications/ChatBot.app');
  });

  it('allows unpacked bundle when resourcesPath/web/index.html exists outside repo dev dist', () => {
    const fakeBundle = createTempDir();
    const resourcesPath = path.join(
      fakeBundle,
      'ChatBot.app',
      'Contents',
      'Resources'
    );
    fs.mkdirSync(path.join(resourcesPath, 'web'), { recursive: true });
    fs.writeFileSync(
      path.join(resourcesPath, 'web', 'index.html'),
      '<!doctype html>'
    );

    expect(
      resolveInstalledMacAppBundlePath(
        path.join(fakeBundle, 'ChatBot.app', 'Contents', 'MacOS', 'Electron'),
        {
          platform: 'darwin',
          isPackaged: false,
          resourcesPath,
        }
      )
    ).toBe(path.join(fakeBundle, 'ChatBot.app'));
  });

  it('returns null for repo dev apps/desktop/dist/ChatBot.app even if marked packaged', () => {
    expect(
      resolveInstalledMacAppBundlePath(
        '/Users/apple/workspace/chatbot/apps/desktop/dist/ChatBot.app/Contents/MacOS/Electron',
        {
          platform: 'darwin',
          isPackaged: false,
        }
      )
    ).toBeNull();

    expect(
      resolveInstalledMacAppBundlePath(
        '/Users/apple/workspace/chatbot/apps/desktop/dist/ChatBot.app/Contents/MacOS/Electron',
        {
          platform: 'darwin',
          isPackaged: true,
        }
      )
    ).toBeNull();
  });

  it('returns null when neither packaged nor containing resourcesPath/web/index.html', () => {
    const emptyResources = createTempDir();
    expect(
      resolveInstalledMacAppBundlePath(
        '/Applications/ChatBot.app/Contents/MacOS/Electron',
        {
          platform: 'darwin',
          isPackaged: false,
          resourcesPath: emptyResources,
        }
      )
    ).toBeNull();
  });

  it('returns null on non-darwin platforms or non-bundle paths', () => {
    expect(
      resolveInstalledMacAppBundlePath(
        '/Applications/ChatBot.app/Contents/MacOS/Electron',
        {
          platform: 'linux',
          isPackaged: true,
        }
      )
    ).toBeNull();

    expect(
      resolveInstalledMacAppBundlePath(
        'C:\\Program Files\\ChatBot\\ChatBot.exe',
        {
          platform: 'win32',
          isPackaged: true,
        }
      )
    ).toBeNull();

    expect(
      resolveInstalledMacAppBundlePath('/usr/local/bin/electron', {
        platform: 'darwin',
        isPackaged: true,
      })
    ).toBeNull();
  });
});

describe('buildMacDmgSwapScript', () => {
  it('uses safe positional arguments, waits for pid exit, swaps with rollback, detaches mount, and relaunches', () => {
    const script = buildMacDmgSwapScript();

    expect(script).toContain('pid="$1"');
    expect(script).toContain('mount_point="$2"');
    expect(script).toContain('src_app="$3"');
    expect(script).toContain('dst_app="$4"');
    expect(script).toContain('backup_app="${dst_app}.updating-backup"');
    expect(script).toContain('kill -0 "$pid"');
    expect(script).toContain('sleep 0.25');
    expect(script).toContain('mv "$dst_app" "$backup_app"');
    expect(script).toContain('ditto "$src_app" "$dst_app"');
    expect(script).toContain('mv "$backup_app" "$dst_app"');
    expect(script).toContain('hdiutil detach -quiet "$mount_point"');
    expect(script).toContain('rmdir "$mount_point"');
    expect(script).toContain('open -n "$dst_app"');
    expect(script).toContain('.chatbot-daemon/updater-rollback.log');

    if (process.platform !== 'win32') {
      const syntaxCheck = spawnSync('/bin/sh', ['-n'], {
        input: script,
        encoding: 'utf8',
      });
      expect(syntaxCheck.status).toBe(0);
    }
  });

  it('writes diagnostic rollback log and relaunches restored bundle when ditto fails', () => {
    if (process.platform === 'win32') {
      return;
    }
    const dir = createTempDir();
    const fakeHome = path.join(dir, 'home');
    const fakeBin = path.join(dir, 'bin');
    const mountPoint = path.join(dir, 'mnt');
    const srcApp = path.join(mountPoint, 'ChatBot.app');
    const dstApp = path.join(dir, 'Applications', 'ChatBot.app');
    const openLog = path.join(dir, 'open-calls.log');

    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.mkdirSync(srcApp, { recursive: true });
    fs.mkdirSync(dstApp, { recursive: true });
    fs.writeFileSync(path.join(dstApp, 'marker.txt'), 'original-version');

    // Stub ditto (fails), hdiutil (noop), and open (records call)
    fs.writeFileSync(path.join(fakeBin, 'ditto'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    });
    fs.writeFileSync(path.join(fakeBin, 'hdiutil'), '#!/bin/sh\nexit 0\n', {
      mode: 0o755,
    });
    fs.writeFileSync(
      path.join(fakeBin, 'open'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(openLog)}\nexit 0\n`,
      { mode: 0o755 }
    );

    // Use a dead PID (999999) so wait loop exits immediately
    const res = spawnSync(
      '/bin/sh',
      [
        '-c',
        buildMacDmgSwapScript(),
        'chatbot-dmg-updater',
        '999999',
        mountPoint,
        srcApp,
        dstApp,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: fakeHome,
          PATH: `${fakeBin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        },
      }
    );

    expect(res.status).toBe(1);
    expect(fs.readFileSync(path.join(dstApp, 'marker.txt'), 'utf8')).toBe(
      'original-version'
    );
    const rollbackLogPath = path.join(
      fakeHome,
      '.chatbot-daemon',
      'updater-rollback.log'
    );
    expect(fs.existsSync(rollbackLogPath)).toBe(true);
    expect(fs.readFileSync(rollbackLogPath, 'utf8')).toContain('ditto failed');
    expect(fs.readFileSync(openLog, 'utf8')).toContain(`-n ${dstApp}`);
  });
});

describe('installMacDmgAndRelaunch', () => {
  it('returns false without quitting for non-dmg files or non-darwin platforms', async () => {
    const dir = createTempDir();
    const exePath = path.join(dir, 'ChatBot-0.0.6.exe');
    fs.writeFileSync(exePath, 'not-a-dmg');
    const requestQuit = vi.fn();

    await expect(
      installMacDmgAndRelaunch({
        dmgPath: exePath,
        execPath: '/Applications/ChatBot.app/Contents/MacOS/Electron',
        isPackaged: true,
        platform: 'darwin',
        requestQuit,
      })
    ).resolves.toBe(false);

    const dmgPath = path.join(dir, 'ChatBot-0.0.6.dmg');
    fs.writeFileSync(dmgPath, 'dummy');
    await expect(
      installMacDmgAndRelaunch({
        dmgPath,
        execPath: '/Applications/ChatBot.app/Contents/MacOS/Electron',
        isPackaged: true,
        platform: 'linux',
        requestQuit,
      })
    ).resolves.toBe(false);

    expect(requestQuit).not.toHaveBeenCalled();
  });

  it('returns false when target bundle parent directory is not writable', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const dir = createTempDir();
    const dmgPath = path.join(dir, 'ChatBot-0.0.6.dmg');
    fs.writeFileSync(dmgPath, 'dummy');
    const readonlyAppsDir = path.join(dir, 'Applications');
    fs.mkdirSync(readonlyAppsDir, { recursive: true });
    fs.chmodSync(readonlyAppsDir, 0o555);
    const requestQuit = vi.fn();

    try {
      await expect(
        installMacDmgAndRelaunch({
          dmgPath,
          execPath: path.join(
            readonlyAppsDir,
            'ChatBot.app',
            'Contents',
            'MacOS',
            'Electron'
          ),
          isPackaged: true,
          platform: 'darwin',
          requestQuit,
        })
      ).resolves.toBe(false);
      expect(requestQuit).not.toHaveBeenCalled();
    } finally {
      fs.chmodSync(readonlyAppsDir, 0o755);
    }
  });

  it('verifies mounted macOS app signature via codesign --verify --deep and aborts without quitting on failure', async () => {
    const execCalls: Array<{ file: string; args: readonly string[] }> = [];
    const ok = await verifyMacAppSignature('/Volumes/Test/ChatBot.app', async (file, args) => {
      execCalls.push({ file, args });
      return { stdout: '', stderr: '' };
    });
    expect(ok).toBe(true);
    expect(execCalls).toEqual([
      { file: 'codesign', args: ['--verify', '--deep', '/Volumes/Test/ChatBot.app'] },
    ]);

    const dir = createTempDir();
    const dmgPath = path.join(dir, 'ChatBot-1.0.0.dmg');
    const appsDir = path.join(dir, 'Applications');
    fs.mkdirSync(appsDir, { recursive: true });
    fs.writeFileSync(dmgPath, 'fake-dmg');

    const detachedMounts: string[] = [];
    const requestQuit = vi.fn();

    const installed = await installMacDmgAndRelaunch({
      dmgPath,
      execPath: path.join(appsDir, 'ChatBot.app', 'Contents', 'MacOS', 'Electron'),
      isPackaged: true,
      platform: 'darwin',
      requestQuit,
      execFileFn: async (file, args) => {
        if (file === 'hdiutil' && args[0] === 'attach') {
          const mpIdx = args.indexOf('-mountpoint');
          const mp = args[mpIdx + 1];
          fs.mkdirSync(path.join(mp, 'ChatBot.app'), { recursive: true });
          return { stdout: '', stderr: '' };
        }
        if (file === 'codesign') {
          throw new Error('code object is not signed at all');
        }
        if (file === 'hdiutil' && args[0] === 'detach') {
          detachedMounts.push(args[args.length - 1]);
          return { stdout: '', stderr: '' };
        }
        return { stdout: '', stderr: '' };
      },
    });

    expect(installed).toBe(false);
    expect(requestQuit).not.toHaveBeenCalled();
    expect(detachedMounts).toHaveLength(1);
  });
});
