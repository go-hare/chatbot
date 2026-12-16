import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AsyncOperationGate,
  CrashBackoffPolicy,
  isProcessAlive,
  parsePid,
  readPidFile,
  removePidFileSafe,
  terminateProcessTree,
  writePidFileAtomic,
} from './lifecycle-utils';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('AsyncOperationGate', () => {
  it('serializes concurrent operations in FIFO order and recovers after failures', async () => {
    const gate = new AsyncOperationGate();
    const trace: string[] = [];

    let releaseFirst!: () => void;
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = gate.run(async () => {
      trace.push('start-1');
      await firstDone;
      trace.push('end-1');
      return 1;
    });
    const p2 = gate.run(async () => {
      trace.push('start-2');
      throw new Error('boom');
    });
    const p3 = gate.run(async () => {
      trace.push('start-3');
      return 3;
    });

    expect(gate.isBusy).toBe(true);
    releaseFirst();

    expect(await p1).toBe(1);
    await expect(p2).rejects.toThrow('boom');
    expect(await p3).toBe(3);
    expect(trace).toEqual(['start-1', 'end-1', 'start-2', 'start-3']);
    expect(gate.isBusy).toBe(false);
  });

  it('rejects accidental nested re-entry instead of deadlocking', async () => {
    const gate = new AsyncOperationGate();
    await expect(
      gate.run(async () => {
        await gate.run(async () => 'never');
      })
    ).rejects.toThrow('cannot be re-entered');
  });
});

describe('CrashBackoffPolicy', () => {
  it('applies exponential backoff 1s -> 2s -> 5s -> 15s -> 30s and stops after 5 crashes in window', () => {
    let now = 10_000;
    const policy = new CrashBackoffPolicy({ nowFn: () => now });

    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      policy.markRunning(now);
      now += 500;
      const decision = policy.recordCrash(now);
      expect(decision.shouldRestart).toBe(true);
      delays.push(decision.delayMs);
    }
    expect(delays).toEqual([1_000, 2_000, 5_000, 15_000, 30_000]);

    // 6th crash within 2 minutes settles into error without restarting
    policy.markRunning(now);
    now += 500;
    const exhausted = policy.recordCrash(now);
    expect(exhausted.shouldRestart).toBe(false);
  });

  it('resets crash counter after running healthy for >60s', () => {
    let now = 100_000;
    const policy = new CrashBackoffPolicy({ nowFn: () => now });

    policy.markRunning(now);
    now += 1_000;
    expect(policy.recordCrash(now).delayMs).toBe(1_000);
    policy.markRunning(now);
    now += 1_000;
    expect(policy.recordCrash(now).delayMs).toBe(2_000);

    // Run healthy for 65 seconds -> counter resets
    policy.markRunning(now);
    now += 65_000;
    const afterHealthy = policy.recordCrash(now);
    expect(afterHealthy.shouldRestart).toBe(true);
    expect(afterHealthy.delayMs).toBe(1_000);
    expect(afterHealthy.attempt).toBe(1);
  });
});

describe('PID & process-tree helpers', () => {
  it('parses, writes atomically, reads, and removes PID files cleanly', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-pid-'));
    tempDirs.push(dir);
    const pidFile = path.join(dir, 'nested', 'daemon.pid');

    expect(parsePid('12345\n')).toBe(12345);
    expect(parsePid('0')).toBeNull();
    expect(parsePid('-5')).toBeNull();
    expect(parsePid('not-a-pid')).toBeNull();

    writePidFileAtomic(pidFile, 4242);
    expect(readPidFile(pidFile)).toBe(4242);

    removePidFileSafe(pidFile);
    expect(readPidFile(pidFile)).toBeNull();
  });

  it('treats EPERM as alive and only ESRCH as absent in isProcessAlive', () => {
    expect(isProcessAlive(123, () => true)).toBe(true);
    expect(
      isProcessAlive(123, () => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      })
    ).toBe(true);
    expect(
      isProcessAlive(123, () => {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      })
    ).toBe(false);
  });

  it('uses taskkill /PID <pid> /T /F on win32 and SIGTERM/SIGKILL on POSIX', async () => {
    const execMock = vi.fn((_file, _args, _opts, cb) => cb(null));
    await terminateProcessTree(9876, {
      platform: 'win32',
      execFileFn: execMock,
    });
    expect(execMock).toHaveBeenCalledWith(
      'taskkill',
      ['/PID', '9876', '/T', '/F'],
      expect.objectContaining({ windowsHide: true }),
      expect.any(Function)
    );

    const killMock = vi.fn();
    await terminateProcessTree(4321, {
      platform: 'darwin',
      force: false,
      killFn: killMock,
    });
    expect(killMock).toHaveBeenCalledWith(4321, 'SIGTERM');

    await terminateProcessTree(4321, {
      platform: 'linux',
      force: true,
      killFn: killMock,
    });
    expect(killMock).toHaveBeenCalledWith(4321, 'SIGKILL');
  });
});
