import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CuaDriverManager,
  cuaDriverBinaryName,
  resolveCuaDriverBinary,
} from './cua-driver-manager';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

describe('resolveCuaDriverBinary', () => {
  it('prefers bundled binary in resourcesPath/bin over PATH', () => {
    const resourcesDir = makeTempDir('cua-res-');
    const pathDir = makeTempDir('cua-path-');
    const binName = cuaDriverBinaryName(process.platform);

    const bundledBin = path.join(resourcesDir, 'bin', binName);
    fs.mkdirSync(path.dirname(bundledBin), { recursive: true });
    fs.writeFileSync(bundledBin, '#!/bin/sh\necho cua-driver 0.73.7\n', {
      mode: 0o755,
    });

    const pathBin = path.join(pathDir, binName);
    fs.writeFileSync(pathBin, '#!/bin/sh\necho cua-driver 0.70.0\n', {
      mode: 0o755,
    });

    const resolved = resolveCuaDriverBinary({
      platform: process.platform,
      resourcesPath: resourcesDir,
      env: { PATH: pathDir },
    });

    expect(resolved).toEqual({
      binaryPath: bundledBin,
      bundled: true,
    });
  });

  it('returns null when no executable exists', () => {
    const emptyDir = makeTempDir('cua-empty-');
    const resolved = resolveCuaDriverBinary({
      platform: process.platform,
      resourcesPath: emptyDir,
      env: { PATH: emptyDir },
    });
    expect(resolved).toBeNull();
  });
});

describe('CuaDriverManager', () => {
  it('persists enabled preference and clears daemon env vars when disabled', async () => {
    const userDataDir = makeTempDir('cua-userdata-');
    const resourcesDir = makeTempDir('cua-mgr-res-');
    const binName = cuaDriverBinaryName(process.platform);
    const bundledBin = path.join(resourcesDir, 'bin', binName);
    fs.mkdirSync(path.dirname(bundledBin), { recursive: true });
    fs.writeFileSync(bundledBin, '#!/bin/sh\necho cua-driver 0.73.7\n', {
      mode: 0o755,
    });

    const manager = new CuaDriverManager({
      userDataDir,
      resourcesPath: resourcesDir,
      checkPermissions: () => ({
        accessibility: true,
        screenRecording: false,
        platformNeedsGrant: true,
      }),
    });

    const initial = await manager.getStatus();
    expect(initial.enabled).toBe(true);
    expect(initial.bundled).toBe(true);
    expect(initial.binaryPath).toBe(bundledBin);
    expect(initial.permissions.accessibility).toBe(true);
    expect(initial.permissions.screenRecording).toBe(false);
    expect(manager.getDaemonEnvVars()['CHATBOT_CUA_DRIVER_BIN']).toBe(bundledBin);

    const disabled = await manager.setEnabled(false);
    expect(disabled.enabled).toBe(false);
    expect(disabled.state).toBe('stopped');
    expect(manager.getDaemonEnvVars()).toEqual({});

    const reloaded = new CuaDriverManager({
      userDataDir,
      resourcesPath: resourcesDir,
    });
    expect(reloaded.getSnapshot().enabled).toBe(false);

    await manager.dispose();
    await reloaded.dispose();
  });
});
