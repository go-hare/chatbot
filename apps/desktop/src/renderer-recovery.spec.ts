import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installHubRendererRecovery } from './renderer-recovery';

afterEach(() => {
  vi.useRealTimers();
});

function createMockWebContents() {
  const emitter = new EventEmitter();
  let destroyed = false;
  const reload = vi.fn();
  return {
    emitter,
    reload,
    destroy: () => {
      destroyed = true;
      emitter.emit('destroyed');
    },
    wc: {
      isDestroyed: () => destroyed,
      reload,
      on: (event: string, listener: (...args: any[]) => void) =>
        emitter.on(event, listener),
      off: (event: string, listener: (...args: any[]) => void) =>
        emitter.off(event, listener),
    },
  };
}

describe('installHubRendererRecovery', () => {
  it('auto-reloads on render-process-gone with 2-per-60s loop protection and ignores clean-exit', () => {
    let now = 1_000;
    const mock = createMockWebContents();
    const onRendererGone = vi.fn();
    const warnings: string[] = [];

    const dispose = installHubRendererRecovery(mock.wc, {
      nowFn: () => now,
      onRendererGone,
      logWarn: (msg) => warnings.push(msg),
    });

    // clean-exit notifies callback but does NOT reload
    mock.emitter.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
    expect(onRendererGone).toHaveBeenCalledTimes(1);
    expect(mock.reload).toHaveBeenCalledTimes(0);

    // 1st and 2nd crashes within 60s reload
    mock.emitter.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 });
    now += 5_000;
    mock.emitter.emit('render-process-gone', {}, { reason: 'oom', exitCode: 9 });
    expect(mock.reload).toHaveBeenCalledTimes(2);

    // 3rd crash within 60s is blocked by loop protection
    now += 5_000;
    mock.emitter.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 });
    expect(mock.reload).toHaveBeenCalledTimes(2);
    expect(warnings.some((w) => w.includes('auto-reload skipped'))).toBe(true);

    // After 60s window expires, auto-reload works again
    now += 61_000;
    mock.emitter.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 });
    expect(mock.reload).toHaveBeenCalledTimes(3);

    dispose();
  });

  it('reloads after unresponsive grace delay and cancels reload if responsive fires first', async () => {
    vi.useFakeTimers();
    const mock = createMockWebContents();

    const dispose = installHubRendererRecovery(mock.wc, {
      unresponsiveGraceMs: 1_500,
      logWarn: () => undefined,
    });

    // Unresponsive then responsive within grace window -> no reload
    mock.emitter.emit('unresponsive');
    await vi.advanceTimersByTimeAsync(1_000);
    mock.emitter.emit('responsive');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mock.reload).not.toHaveBeenCalled();

    // Unresponsive without recovery -> reloads once
    mock.emitter.emit('unresponsive');
    await vi.advanceTimersByTimeAsync(1_500);
    expect(mock.reload).toHaveBeenCalledTimes(1);

    dispose();
  });
});
