import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CuaDriverManager,
  cuaDriverBinaryName,
  resolveCuaDriverBinary,
} from './cua-driver-manager';
import { isProcessAlive } from './lifecycle-utils';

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

  it('kills stale orphan PID from pid-file before starting and kills hung child on socket-ready timeout', async () => {
    const userDataDir = makeTempDir('cua-orphan-');
    const resourcesDir = makeTempDir('cua-orphan-res-');
    const socketPath = path.join(userDataDir, 'test-cua.sock');
    const binName = cuaDriverBinaryName(process.platform);
    const bundledBin = path.join(resourcesDir, 'bin', binName);
    const hungPidLog = path.join(userDataDir, 'hung-pid.txt');

    // Spawn a real dummy orphan process and write its PID into cua-driver.pid
    const orphan = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    expect(orphan.pid).toBeTypeOf('number');
    const orphanPid = orphan.pid as number;
    fs.writeFileSync(path.join(userDataDir, 'cua-driver.pid'), `${orphanPid}\n`, 'utf8');

    // Fake cua-driver that NEVER creates the socket (simulates hung startup)
    fs.mkdirSync(path.dirname(bundledBin), { recursive: true });
    fs.writeFileSync(
      bundledBin,
      `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('--version')) {
  console.log('cua-driver 0.73.7');
  process.exit(0);
}
fs.writeFileSync(${JSON.stringify(hungPidLog)}, String(process.pid));
const t = setInterval(() => {}, 1000);
process.on('SIGTERM', () => { clearInterval(t); process.exit(0); });
`,
      { mode: 0o755 }
    );

    const manager = new CuaDriverManager({
      userDataDir,
      resourcesPath: resourcesDir,
      socketPath,
      startReadyTimeoutMs: 250,
    });

    const status = await manager.start();
    expect(status.state).toBe('error');
    expect(status.lastError).toContain('超时');

    // Stale orphan process must have been terminated before starting
    await new Promise((r) => setTimeout(r, 80));
    expect(isProcessAlive(orphanPid)).toBe(false);

    // Hung child process must have been killed immediately upon timeout
    const hungPid = Number.parseInt(fs.readFileSync(hungPidLog, 'utf8').trim(), 10);
    expect(hungPid).toBeGreaterThan(0);
    expect(isProcessAlive(hungPid)).toBe(false);

    await manager.dispose();
  });

  it('auto-restarts cua-driver with exponential backoff on unexpected crash and strips dev launcher env vars', async () => {
    const userDataDir = makeTempDir('cua-crash-');
    const resourcesDir = makeTempDir('cua-crash-res-');
    const socketPath = path.join(userDataDir, 'crash-cua.sock');
    const binName = cuaDriverBinaryName(process.platform);
    const bundledBin = path.join(resourcesDir, 'bin', binName);
    const runsFile = path.join(userDataDir, 'runs.txt');
    const envDumpFile = path.join(userDataDir, 'env.json');

    fs.mkdirSync(path.dirname(bundledBin), { recursive: true });
    fs.writeFileSync(
      bundledBin,
      `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('--version')) {
  console.log('cua-driver 0.73.7');
  process.exit(0);
}
const sockIdx = process.argv.indexOf('--socket');
const sock = sockIdx >= 0 ? process.argv[sockIdx + 1] : '';
fs.writeFileSync(sock, 'ready');
fs.writeFileSync(${JSON.stringify(envDumpFile)}, JSON.stringify({
  NODE_ENV: process.env.NODE_ENV ?? null,
  ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE ?? null,
}));
const count = fs.existsSync(${JSON.stringify(runsFile)})
  ? fs.readFileSync(${JSON.stringify(runsFile)}, 'utf8').trim().split(/\\r?\\n/).filter(Boolean).length
  : 0;
fs.appendFileSync(${JSON.stringify(runsFile)}, 'run\\n');
if (count === 0) {
  setTimeout(() => process.exit(1), 60);
} else {
  const t = setInterval(() => {}, 1000);
  process.on('SIGTERM', () => { clearInterval(t); process.exit(0); });
}
`,
      { mode: 0o755 }
    );

    const manager = new CuaDriverManager({
      userDataDir,
      resourcesPath: resourcesDir,
      socketPath,
      startReadyTimeoutMs: 2_000,
      crashBackoff: {
        backoffDelaysMs: [40, 80],
        maxCrashesInWindow: 3,
      },
    });

    const initial = await manager.start();
    expect(initial.state).toBe('running');
    expect(manager.getDaemonEnvVars()['CHATBOT_CUA_DRIVER_SOCKET']).toBe(socketPath);

    // Wait for first process to crash and second process to auto-restart and recover
    await new Promise((r) => setTimeout(r, 450));
    const recovered = manager.getSnapshot();
    expect(recovered.state).toBe('running');
    const runs = fs
      .readFileSync(runsFile, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    expect(runs.length).toBe(2);

    const dumpedEnv = JSON.parse(fs.readFileSync(envDumpFile, 'utf8')) as {
      NODE_ENV: string | null;
      ELECTRON_RUN_AS_NODE: string | null;
    };
    expect(dumpedEnv.NODE_ENV).toBeNull();
    expect(dumpedEnv.ELECTRON_RUN_AS_NODE).toBeNull();

    await manager.dispose();
  });
});
