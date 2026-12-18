import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CuaDriverManager,
  cuaDriverBinaryName,
  isCuaDriverCommandLine,
  resolveCuaDriverBinary,
  resolveCuaDriverSocketPath,
  sanitizeDesktopControlMessage,
  type DesktopControlStateFile,
} from './cua-driver-manager';
import { buildDaemonEnv } from './daemon-manager';
import { isProcessAlive } from './lifecycle-utils';

const tempDirs: string[] = [];
const spawnedChildren: ChildProcess[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function readStateFile(filePath: string): DesktopControlStateFile {
  return JSON.parse(
    fs.readFileSync(filePath, 'utf8')
  ) as DesktopControlStateFile;
}

afterEach(() => {
  while (spawnedChildren.length > 0) {
    const child = spawnedChildren.pop();
    if (child && child.exitCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
    }
  }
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

describe('resolveCuaDriverSocketPath and helpers', () => {
  it('generates unpredictable private POSIX socket paths within 95 bytes and falls back to private tmpdir for long runDir', () => {
    const baseDir = makeTempDir('cua-sock-');
    const runDir = path.join(baseDir, 'run');

    const sockA = resolveCuaDriverSocketPath({ platform: 'darwin', runDir });
    const sockB = resolveCuaDriverSocketPath({ platform: 'darwin', runDir });
    expect(sockA).not.toBe(sockB);
    expect(Buffer.byteLength(sockA, 'utf8')).toBeLessThanOrEqual(95);
    expect(Buffer.byteLength(sockB, 'utf8')).toBeLessThanOrEqual(95);

    if (process.platform !== 'win32') {
      const mode = fs.statSync(path.dirname(sockA)).mode & 0o777;
      expect(mode).toBe(0o700);
    }

    const longRunDir = path.join(
      baseDir,
      'a'.repeat(40),
      'b'.repeat(40),
      'run'
    );
    const fallbackSock = resolveCuaDriverSocketPath({
      platform: 'darwin',
      runDir: longRunDir,
    });
    expect(Buffer.byteLength(fallbackSock, 'utf8')).toBeLessThanOrEqual(95);
    expect(path.basename(fallbackSock)).toBe('s.sock');
    expect(path.basename(path.dirname(fallbackSock))).toMatch(/^cb-dc-/);
    if (process.platform !== 'win32') {
      const fallbackMode = fs.statSync(path.dirname(fallbackSock)).mode & 0o777;
      expect(fallbackMode).toBe(0o700);
    }
    tempDirs.push(path.dirname(fallbackSock));
  });

  it('generates ASCII-only random Windows named pipes with no username collision', () => {
    const pipeA = resolveCuaDriverSocketPath({ platform: 'win32' });
    const pipeB = resolveCuaDriverSocketPath({ platform: 'win32' });
    expect(pipeA).toMatch(/^\\\\\.\\pipe\\chatbot-dc-[0-9a-f]{16}$/);
    expect(pipeB).toMatch(/^\\\\\.\\pipe\\chatbot-dc-[0-9a-f]{16}$/);
    expect(pipeA).not.toBe(pipeB);
  });

  it('sanitizes upstream brand names and verifies cua-driver command lines', () => {
    expect(
      sanitizeDesktopControlMessage(
        'CuaDriver.app failed: Cua Driver cannot start cua-driver.exe (cua-driver)'
      )
    ).toBe('桌面操控服务 failed: 桌面操控服务 cannot start 桌面操控服务 (桌面操控服务)');

    expect(
      isCuaDriverCommandLine(
        '/Applications/ChatBot.app/Contents/Resources/bin/cua-driver serve --embedded'
      )
    ).toBe(true);
    expect(
      isCuaDriverCommandLine('"cua-driver.exe","1234","Console","1","10,000 K"')
    ).toBe(true);
    expect(isCuaDriverCommandLine('/usr/bin/node server.js')).toBe(false);
    expect(isCuaDriverCommandLine(null)).toBe(false);
  });
});

describe('CuaDriverManager', () => {
  it('writes 0600 atomic state file in 0700 runDir, omits BIN/SOCKET when not running, and persists enabled preference', async () => {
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

    const stateFilePath = manager.getStateFilePath();
    expect(stateFilePath).toBe(
      path.join(userDataDir, 'run', 'desktop-control-state.json')
    );
    expect(fs.existsSync(stateFilePath)).toBe(true);
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.dirname(stateFilePath)).mode & 0o777).toBe(0o700);
      expect(fs.statSync(stateFilePath).mode & 0o777).toBe(0o600);
    }

    const bootState = readStateFile(stateFilePath);
    expect(bootState.enabled).toBe(true);
    expect(bootState.running).toBe(false);
    expect(bootState.binaryPath).toBe('');
    expect(bootState.socketPath).toBe('');
    expect(bootState.generation).toBe(0);
    expect(bootState.pid).toBeNull();

    const initial = await manager.getStatus();
    expect(initial.enabled).toBe(true);
    expect(initial.bundled).toBe(true);
    expect(initial.binaryPath).toBe(bundledBin);
    expect(initial.permissions.accessibility).toBe(true);
    expect(initial.permissions.screenRecording).toBe(false);

    // Must never emit BIN without SOCKET when not running.
    expect(manager.getDaemonEnvVars()).toEqual({
      CHATBOT_CUA_DRIVER_STATE_FILE: stateFilePath,
      CHATBOT_CUA_DRIVER_BIN: '',
      CHATBOT_CUA_DRIVER_SOCKET: '',
    });

    const daemonEnvWhenStopped = buildDaemonEnv(
      {
        PATH: '/usr/bin',
        CHATBOT_CUA_DRIVER_BIN: '/leaked/cua-driver',
        CHATBOT_CUA_DRIVER_SOCKET: '/leaked/socket.sock',
      },
      path.join(userDataDir, 'config.json'),
      process.platform,
      manager.getDaemonEnvVars()
    );
    expect(daemonEnvWhenStopped.CHATBOT_CUA_DRIVER_STATE_FILE).toBe(
      stateFilePath
    );
    expect(daemonEnvWhenStopped.CHATBOT_CUA_DRIVER_BIN).toBeUndefined();
    expect(daemonEnvWhenStopped.CHATBOT_CUA_DRIVER_SOCKET).toBeUndefined();

    const disabled = await manager.setEnabled(false);
    expect(disabled.enabled).toBe(false);
    expect(disabled.state).toBe('stopped');
    const disabledState = readStateFile(stateFilePath);
    expect(disabledState.enabled).toBe(false);
    expect(disabledState.running).toBe(false);
    expect(disabledState.binaryPath).toBe('');
    expect(disabledState.socketPath).toBe('');

    const reloaded = new CuaDriverManager({
      userDataDir,
      resourcesPath: resourcesDir,
    });
    expect(reloaded.getSnapshot().enabled).toBe(false);

    await manager.dispose();
    await reloaded.dispose();
  });

  it('verifies orphan PID command line before killing and skips recycled non-cua-driver PIDs', async () => {
    const userDataDir = makeTempDir('cua-orphan-');
    const resourcesDir = makeTempDir('cua-orphan-res-');
    const binName = cuaDriverBinaryName(process.platform);
    const bundledBin = path.join(resourcesDir, 'bin', binName);

    fs.mkdirSync(path.dirname(bundledBin), { recursive: true });
    fs.writeFileSync(
      bundledBin,
      `#!/usr/bin/env node
const net = require('node:net');
if (process.argv.includes('--version')) {
  console.log('cua-driver 0.73.7');
  process.exit(0);
}
const sock = process.argv[process.argv.indexOf('--socket') + 1];
const server = net.createServer();
server.listen(sock);
process.on('SIGTERM', () => { server.close(() => process.exit(0)); });
`,
      { mode: 0o755 }
    );

    // Case 1: unrelated recycled PID in desktop-control-managed.json MUST NOT be killed.
    const unrelated = spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { stdio: 'ignore' }
    );
    spawnedChildren.push(unrelated);
    const unrelatedPid = unrelated.pid as number;
    const runDir = path.join(userDataDir, 'run');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, 'desktop-control-managed.json'),
      JSON.stringify({
        pid: unrelatedPid,
        socketPath: path.join(runDir, 'stale.sock'),
        binaryPath: bundledBin,
        updatedAt: new Date().toISOString(),
      }),
      'utf8'
    );

    const managerSkip = new CuaDriverManager({
      userDataDir,
      resourcesPath: resourcesDir,
      startReadyTimeoutMs: 2_000,
      inspectProcessCommand: async () => '/usr/bin/node unrelated-app.js',
    });

    const startedSkip = await managerSkip.start();
    expect(startedSkip.state).toBe('running');
    expect(isProcessAlive(unrelatedPid)).toBe(true);
    await managerSkip.dispose();

    // Case 2: verified cua-driver orphan PID MUST be terminated before starting.
    const verifiedOrphan = spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { stdio: 'ignore' }
    );
    spawnedChildren.push(verifiedOrphan);
    const verifiedPid = verifiedOrphan.pid as number;
    const staleSocketPath = path.join(runDir, 'stale-orphan.sock');
    fs.writeFileSync(staleSocketPath, 'stale', 'utf8');
    fs.writeFileSync(
      path.join(runDir, 'desktop-control-managed.json'),
      JSON.stringify({
        pid: verifiedPid,
        socketPath: staleSocketPath,
        binaryPath: bundledBin,
        updatedAt: new Date().toISOString(),
      }),
      'utf8'
    );

    const managerKill = new CuaDriverManager({
      userDataDir,
      resourcesPath: resourcesDir,
      startReadyTimeoutMs: 2_000,
      inspectProcessCommand: async (pid) =>
        pid === verifiedPid
          ? '/Applications/ChatBot.app/Contents/Resources/bin/cua-driver serve --embedded'
          : null,
    });

    const startedKill = await managerKill.start();
    expect(startedKill.state).toBe('running');
    await new Promise((r) => setTimeout(r, 80));
    expect(isProcessAlive(verifiedPid)).toBe(false);
    expect(fs.existsSync(staleSocketPath)).toBe(false);
    await managerKill.dispose();
  });

  it('kills hung child on timeout without emitting spurious stopped, sanitizes upstream brands, and avoids getStatus state clobber', async () => {
    const userDataDir = makeTempDir('cua-timeout-');
    const resourcesDir = makeTempDir('cua-timeout-res-');
    const binName = cuaDriverBinaryName(process.platform);
    const bundledBin = path.join(resourcesDir, 'bin', binName);
    const hungPidLog = path.join(userDataDir, 'hung-pid.txt');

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
console.error('CuaDriver.app failed to start Cua Driver (cua-driver)');
const t = setInterval(() => {}, 1000);
process.on('SIGTERM', () => { clearInterval(t); process.exit(0); });
`,
      { mode: 0o755 }
    );

    const manager = new CuaDriverManager({
      userDataDir,
      resourcesPath: resourcesDir,
      startReadyTimeoutMs: 250,
    });

    const emittedStates: string[] = [];
    manager.onStatusChange((status) => {
      emittedStates.push(status.state);
    });

    const startPromise = manager.start();
    // Call getStatus concurrently while starting to verify it does not clobber in-flight state.
    await new Promise((r) => setTimeout(r, 40));
    const midStatus = await manager.getStatus();
    expect(['starting', 'error']).toContain(midStatus.state);

    const status = await startPromise;
    expect(status.state).toBe('error');
    expect(emittedStates).toEqual(['starting', 'error']);
    expect(status.lastError).not.toMatch(/CuaDriver\.app|Cua Driver|cua-driver/i);
    expect(status.lastError).toContain('桌面操控服务');

    const stateAfterTimeout = readStateFile(manager.getStateFilePath());
    expect(stateAfterTimeout.running).toBe(false);
    expect(stateAfterTimeout.binaryPath).toBe('');
    expect(stateAfterTimeout.socketPath).toBe('');
    expect(stateAfterTimeout.pid).toBeNull();

    const hungPid = Number.parseInt(
      fs.readFileSync(hungPidLog, 'utf8').trim(),
      10
    );
    expect(hungPid).toBeGreaterThan(0);
    expect(isProcessAlive(hungPid)).toBe(false);

    await manager.dispose();
  });

  it('generates fresh random sockets, increments generation, unlinks crashed socket immediately, separates pid-file, and auto-restarts', async () => {
    const userDataDir = makeTempDir('cua-crash-');
    const resourcesDir = makeTempDir('cua-crash-res-');
    const binName = cuaDriverBinaryName(process.platform);
    const bundledBin = path.join(resourcesDir, 'bin', binName);
    const runsLog = path.join(userDataDir, 'runs.jsonl');
    const envDumpFile = path.join(userDataDir, 'env.json');

    fs.mkdirSync(path.dirname(bundledBin), { recursive: true });
    fs.writeFileSync(
      bundledBin,
      `#!/usr/bin/env node
const fs = require('node:fs');
const net = require('node:net');
if (process.argv.includes('--version')) {
  console.log('cua-driver 0.73.7');
  process.exit(0);
}
const sock = process.argv[process.argv.indexOf('--socket') + 1];
const pidFile = process.argv[process.argv.indexOf('--pid-file') + 1];
const server = net.createServer();
server.listen(sock, () => {
  fs.writeFileSync(${JSON.stringify(envDumpFile)}, JSON.stringify({
    NODE_ENV: process.env.NODE_ENV ?? null,
    ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE ?? null,
  }));
  const prev = fs.existsSync(${JSON.stringify(runsLog)})
    ? fs.readFileSync(${JSON.stringify(runsLog)}, 'utf8').trim().split(/\\r?\\n/).filter(Boolean)
    : [];
  fs.appendFileSync(${JSON.stringify(runsLog)}, JSON.stringify({ sock, pidFile, pid: process.pid }) + '\\n');
  if (prev.length === 0) {
    setTimeout(() => {
      // Simulate hard crash that leaves socket file on disk.
      process.kill(process.pid, 'SIGKILL');
    }, 80);
  }
});
process.on('SIGTERM', () => { server.close(() => process.exit(0)); });
`,
      { mode: 0o755 }
    );

    const manager = new CuaDriverManager({
      userDataDir,
      resourcesPath: resourcesDir,
      startReadyTimeoutMs: 2_000,
      crashBackoff: {
        backoffDelaysMs: [120, 240],
        maxCrashesInWindow: 3,
      },
    });

    const stateOnError: {
      running?: boolean;
      firstSocketExistedAtCrash?: boolean;
    } = {};

    const initial = await manager.start();
    expect(initial.state).toBe('running');
    const firstSocket = initial.socketPath as string;
    expect(firstSocket).toBeTruthy();

    const firstState = readStateFile(manager.getStateFilePath());
    expect(firstState.running).toBe(true);
    expect(firstState.generation).toBe(1);
    expect(firstState.socketPath).toBe(firstSocket);
    expect(firstState.binaryPath).toBe(bundledBin);
    expect(firstState.pid).toBeTypeOf('number');
    expect(manager.getDaemonEnvVars()).toEqual({
      CHATBOT_CUA_DRIVER_STATE_FILE: manager.getStateFilePath(),
      CHATBOT_CUA_DRIVER_BIN: bundledBin,
      CHATBOT_CUA_DRIVER_SOCKET: firstSocket,
    });

    manager.onStatusChange((status) => {
      if (status.state === 'error' && stateOnError.running === undefined) {
        const crashedState = readStateFile(manager.getStateFilePath());
        stateOnError.running = crashedState.running;
        stateOnError.firstSocketExistedAtCrash = fs.existsSync(firstSocket);
      }
    });

    // Wait for first process to crash and second process to auto-restart.
    await new Promise((r) => setTimeout(r, 600));
    expect(stateOnError.running).toBe(false);
    expect(stateOnError.firstSocketExistedAtCrash).toBe(false);

    const recovered = manager.getSnapshot();
    expect(recovered.state).toBe('running');
    const secondSocket = recovered.socketPath as string;
    expect(secondSocket).toBeTruthy();
    expect(secondSocket).not.toBe(firstSocket);

    const secondState = readStateFile(manager.getStateFilePath());
    expect(secondState.running).toBe(true);
    expect(secondState.generation).toBe(2);
    expect(secondState.socketPath).toBe(secondSocket);

    const runs = fs
      .readFileSync(runsLog, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as { sock: string; pidFile: string; pid: number }
      );
    expect(runs.length).toBe(2);
    expect(runs[0].sock).toBe(firstSocket);
    expect(runs[1].sock).toBe(secondSocket);
    // --pid-file must NOT share our managed metadata path.
    expect(runs[0].pidFile).not.toContain('desktop-control-managed.json');
    expect(runs[0].pidFile).toBe(path.join(userDataDir, 'run', 'cua-driver.pid'));

    const dumpedEnv = JSON.parse(fs.readFileSync(envDumpFile, 'utf8')) as {
      NODE_ENV: string | null;
      ELECTRON_RUN_AS_NODE: string | null;
    };
    expect(dumpedEnv.NODE_ENV).toBeNull();
    expect(dumpedEnv.ELECTRON_RUN_AS_NODE).toBeNull();

    await manager.dispose();
    expect(fs.existsSync(secondSocket)).toBe(false);
    expect(readStateFile(manager.getStateFilePath()).running).toBe(false);
  });

  it('probes Windows pipe readiness via status --socket command and fails on timeout when probe never succeeds', async () => {
    const userDataDir = makeTempDir('cua-win-');
    const resourcesDir = makeTempDir('cua-win-res-');
    const bundledBin = path.join(resourcesDir, 'bin', 'cua-driver.exe');
    const probeLog = path.join(userDataDir, 'probes.txt');

    fs.mkdirSync(path.dirname(bundledBin), { recursive: true });
    fs.writeFileSync(
      bundledBin,
      `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('--version')) {
  console.log('cua-driver 0.73.7');
  process.exit(0);
}
if (process.argv[2] === 'status') {
  const sock = process.argv[process.argv.indexOf('--socket') + 1] || '';
  const prev = fs.existsSync(${JSON.stringify(probeLog)})
    ? fs.readFileSync(${JSON.stringify(probeLog)}, 'utf8').trim().split(/\\r?\\n/).filter(Boolean).length
    : 0;
  fs.appendFileSync(${JSON.stringify(probeLog)}, sock + '\\n');
  // First probe not ready yet; second probe succeeds.
  process.exit(prev >= 1 ? 0 : 1);
}
const t = setInterval(() => {}, 1000);
process.on('SIGTERM', () => { clearInterval(t); process.exit(0); });
`,
      { mode: 0o755 }
    );

    const winManager = new CuaDriverManager({
      userDataDir,
      resourcesPath: resourcesDir,
      platform: 'win32',
      startReadyTimeoutMs: 2_000,
    });

    const started = await winManager.start();
    expect(started.state).toBe('running');
    expect(started.socketPath).toMatch(/^\\\\\.\\pipe\\chatbot-dc-[0-9a-f]{16}$/);

    const probes = fs
      .readFileSync(probeLog, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    expect(probes.length).toBeGreaterThanOrEqual(2);
    expect(probes[0]).toBe(started.socketPath);

    await winManager.dispose();

    // Verify injected probeReady returning false causes timeout rather than blind 400ms ready.
    const probeFn = vi.fn(async () => false);
    const timeoutWinManager = new CuaDriverManager({
      userDataDir: makeTempDir('cua-win-timeout-'),
      resourcesPath: resourcesDir,
      platform: 'win32',
      startReadyTimeoutMs: 220,
      probeReady: probeFn,
    });
    const failed = await timeoutWinManager.start();
    expect(failed.state).toBe('error');
    expect(probeFn).toHaveBeenCalled();
    await timeoutWinManager.dispose();
  });
});
