import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppUpdateState } from '@chatbot/shared-util-desktop';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AppUpdaterController,
  createAppUpdater,
  resolveCurrentAppVersion,
  resolveUpdateEndpointUrl,
  sanitizeInstallerFileName,
} from './updater';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-updater-test-'));
  tempDirs.push(dir);
  return dir;
}

function createChunkedResponse(
  chunks: Uint8Array[],
  headers: Record<string, string> = {}
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers,
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('updater helpers', () => {
  it('resolves current app version from env override before fallback', () => {
    expect(
      resolveCurrentAppVersion('45.0.0', { CHATBOT_APP_VERSION: '1.2.3' })
    ).toBe('1.2.3');
    expect(resolveCurrentAppVersion('0.4.0', {})).toBe('0.4.0');
    expect(resolveCurrentAppVersion(undefined, {})).toBe('0.0.1');
  });

  it('resolves update endpoint URL from CHATBOT_UPDATE_URL or CHATBOT_API_ORIGIN', () => {
    expect(
      resolveUpdateEndpointUrl({
        CHATBOT_UPDATE_URL: 'https://updates.example.com/custom',
        CHATBOT_API_ORIGIN: 'https://ignored.example.com',
      })
    ).toBe('https://updates.example.com/custom');

    expect(
      resolveUpdateEndpointUrl({
        CHATBOT_API_ORIGIN: 'https://api.example.com/',
      })
    ).toBe('https://api.example.com/api/v1/app/version');

    expect(resolveUpdateEndpointUrl({})).toBe(
      'http://127.0.0.1:7900/api/v1/app/version'
    );

    expect(resolveUpdateEndpointUrl({}, 'https://bot.550max.com/')).toBe(
      'https://bot.550max.com/api/v1/app/version'
    );

    expect(
      resolveUpdateEndpointUrl(
        { CHATBOT_BACKEND_URL: 'https://override.example.com/' },
        'https://bot.550max.com'
      )
    ).toBe('https://override.example.com/api/v1/app/version');

    expect(resolveUpdateEndpointUrl({}, '   ')).toBe(
      'http://127.0.0.1:7900/api/v1/app/version'
    );
  });

  it('sanitizes installer filenames and prevents path traversal', () => {
    expect(
      sanitizeInstallerFileName(
        'https://cdn.example.com/releases/ChatBot-1.2.0-arm64.dmg?sig=abc',
        '1.2.0',
        'darwin',
        'arm64'
      )
    ).toBe('ChatBot-1.2.0-arm64.dmg');

    expect(
      sanitizeInstallerFileName(
        'https://cdn.example.com/releases/%2e%2e%2f..%2fevil.dmg',
        '1.2.0',
        'darwin',
        'arm64'
      )
    ).toBe('evil.dmg');

    expect(
      sanitizeInstallerFileName(
        'https://cdn.example.com/',
        '1.2.0',
        'win32',
        'x64'
      )
    ).toBe('ChatBot-1.2.0-win32-x64.exe');
  });
});

describe('AppUpdaterController', () => {
  it('checks for updates, parses { data } envelope, and deduplicates concurrent checks', async () => {
    const downloadsDir = createTempDir();
    const observed: AppUpdateState[] = [];

    let resolveFetch!: (value: Response) => void;
    const fetchMock = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const updater = new AppUpdaterController({
      currentVersion: '0.0.1',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      platform: 'darwin',
      arch: 'arm64',
      fetchFn: fetchMock,
      onStateChange: (state) => observed.push(state),
    });

    const first = updater.checkForUpdates();
    const second = updater.checkForUpdates();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(
      new Response(
        JSON.stringify({
          data: {
            version: '0.2.0',
            notes: '性能提升',
            mandatory: false,
            downloadUrl: 'https://cdn.example.com/ChatBot-0.2.0-arm64.dmg',
            releasePageUrl: 'https://example.com/releases/0.2.0',
            size: 1024,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    const [state1, state2] = await Promise.all([first, second]);
    expect(state1).toEqual(state2);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:7900/api/v1/app/version?platform=darwin&arch=arm64&currentVersion=0.0.1',
      expect.objectContaining({
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-cache',
        },
      })
    );
    expect(observed.map((s) => s.status)).toEqual(['checking', 'available']);
    expect(state1.available?.version).toBe('0.2.0');
    expect(state1.available?.notes).toBe('性能提升');
    expect(state1.checkedAt).toBeTruthy();
    expect(state1.supportsAutoInstall).toBe(true);
  });

  it('transitions to up-to-date when version is not newer or hasUpdate is false', async () => {
    const downloadsDir = createTempDir();
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            version: '0.5.0',
            hasUpdate: false,
          }),
          { status: 200 }
        )
    );

    const updater = new AppUpdaterController({
      currentVersion: '0.1.0',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
    });

    const state = await updater.checkForUpdates();
    expect(state.status).toBe('up-to-date');
    expect(state.available).toBeNull();
    expect(state.error).toBeNull();
  });

  it('streams download with throttled progress, verifies SHA-256, renames atomically, and preserves ready on re-check', async () => {
    const downloadsDir = createTempDir();
    const chunkA = new TextEncoder().encode('ChatBot-Installer-Part-A-');
    const chunkB = new TextEncoder().encode('ChatBot-Installer-Part-B');
    const fullBytes = Buffer.concat([chunkA, chunkB]);
    const expectedSha256 = createHash('sha256')
      .update(fullBytes)
      .digest('hex')
      .toUpperCase();

    let fakeNow = 1_000_000;
    const observed: AppUpdateState[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/app/version')) {
        return new Response(
          JSON.stringify({
            data: {
              version: '1.0.0',
              downloadUrl: 'https://cdn.example.com/ChatBot-1.0.0.dmg',
              sha256: expectedSha256,
              size: fullBytes.byteLength,
            },
          }),
          { status: 200 }
        );
      }

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(chunkA);
          fakeNow += 200;
          controller.enqueue(chunkB);
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': String(fullBytes.byteLength) },
      });
    });

    const updater = new AppUpdaterController({
      currentVersion: '0.0.1',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      onStateChange: (state) => observed.push(state),
      progressThrottleMs: 100,
      nowFn: () => {
        fakeNow += 150;
        return fakeNow;
      },
    });

    await updater.checkForUpdates();

    // Concurrent downloadUpdate calls should share the in-flight download.
    const [dl1, dl2] = await Promise.all([
      updater.downloadUpdate(),
      updater.downloadUpdate(),
    ]);
    expect(dl1).toEqual(dl2);
    expect(dl1.status).toBe('ready');
    expect(dl1.progressPercent).toBe(100);
    expect(dl1.transferredBytes).toBe(fullBytes.byteLength);
    expect(dl1.totalBytes).toBe(fullBytes.byteLength);
    expect(dl1.downloadedFilePath).toBe(
      path.join(downloadsDir, 'ChatBot-1.0.0.dmg')
    );

    // Final file exists with exact bytes and .part file was renamed away.
    const finalFile = dl1.downloadedFilePath ?? '';
    expect(fs.existsSync(finalFile)).toBe(true);
    expect(fs.existsSync(`${finalFile}.part`)).toBe(false);
    expect(fs.readFileSync(finalFile).equals(fullBytes)).toBe(true);

    // Intermediate downloading progress was broadcast.
    expect(observed.some((s) => s.status === 'downloading')).toBe(true);

    // Re-checking the same version preserves ready state and downloadedFilePath.
    const rechecked = await updater.checkForUpdates();
    expect(rechecked.status).toBe('ready');
    expect(rechecked.downloadedFilePath).toBe(finalFile);
    expect(rechecked.progressPercent).toBe(100);
  });

  it('removes .part file and transitions to error when SHA-256 does not match', async () => {
    const downloadsDir = createTempDir();
    const payload = new TextEncoder().encode('corrupted-binary-data');

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/app/version')) {
        return new Response(
          JSON.stringify({
            data: {
              version: '1.1.0',
              downloadUrl: 'https://cdn.example.com/ChatBot-1.1.0.dmg',
              sha256: '0000000000000000000000000000000000000000000000000000000000000000',
            },
          }),
          { status: 200 }
        );
      }
      return createChunkedResponse([payload], {
        'content-length': String(payload.byteLength),
      });
    });

    const updater = new AppUpdaterController({
      currentVersion: '0.0.1',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
    });

    await updater.checkForUpdates();
    const result = await updater.downloadUpdate();

    expect(result.status).toBe('error');
    expect(result.error).toBe('安装包校验失败（SHA-256 不匹配）');
    expect(result.downloadedFilePath).toBeNull();
    expect(fs.readdirSync(downloadsDir)).toEqual([]);
  });

  it('opens releasePageUrl when downloadUrl is missing and rejects unsafe downloadUrl', async () => {
    const downloadsDir = createTempDir();
    const openExternalFn = vi.fn();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              version: '2.0.0',
              releasePageUrl: 'https://example.com/releases/2.0.0',
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              version: '2.1.0',
              downloadUrl: 'file:///etc/passwd',
            },
          }),
          { status: 200 }
        )
      );

    const updater = new AppUpdaterController({
      currentVersion: '0.0.1',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      openExternalFn,
    });

    await updater.checkForUpdates();
    const noDownloadState = await updater.downloadUpdate();
    expect(openExternalFn).toHaveBeenCalledWith(
      'https://example.com/releases/2.0.0'
    );
    expect(noDownloadState.status).toBe('available');

    await updater.checkForUpdates();
    const unsafeState = await updater.downloadUpdate();
    expect(unsafeState.status).toBe('error');
    expect(unsafeState.error).toContain('下载地址');
  });

  it('installs downloaded file via openPathFn and falls back to showItemInFolderFn or openExternalFn', async () => {
    const downloadsDir = createTempDir();
    const payload = new TextEncoder().encode('installer-bytes');
    const payloadSha256 = createHash('sha256').update(payload).digest('hex');
    const openPathFn = vi.fn(async () => '');
    const showItemInFolderFn = vi.fn();
    const openExternalFn = vi.fn();

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/app/version')) {
        return new Response(
          JSON.stringify({
            data: {
              version: '1.5.0',
              downloadUrl: 'https://cdn.example.com/ChatBot-1.5.0.dmg',
              releasePageUrl: 'https://example.com/releases/1.5.0',
              sha256: payloadSha256,
            },
          }),
          { status: 200 }
        );
      }
      return createChunkedResponse([payload], {
        'content-length': String(payload.byteLength),
      });
    });

    const updater = new AppUpdaterController({
      currentVersion: '0.0.1',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      openPathFn,
      showItemInFolderFn,
      openExternalFn,
    });

    // Nothing available yet
    expect(await updater.installUpdate()).toBe(false);

    // Available but not downloaded -> opens releasePageUrl
    await updater.checkForUpdates();
    expect(await updater.installUpdate()).toBe(true);
    expect(openExternalFn).toHaveBeenCalledWith(
      'https://example.com/releases/1.5.0'
    );

    // Downloaded -> opens installer path
    const readyState = await updater.downloadUpdate();
    expect(await updater.installUpdate()).toBe(true);
    expect(openPathFn).toHaveBeenCalledWith(readyState.downloadedFilePath);
    expect(showItemInFolderFn).not.toHaveBeenCalled();

    // openPathFn returns error string -> falls back to showItemInFolderFn
    openPathFn.mockResolvedValueOnce('Failed to open dmg');
    expect(await updater.installUpdate()).toBe(true);
    expect(showItemInFolderFn).toHaveBeenCalledWith(
      readyState.downloadedFilePath
    );
  });

  it('returns immediately when installDownloadedFileFn handles installation without opening installer or quitting again', async () => {
    const downloadsDir = createTempDir();
    const payload = new TextEncoder().encode('dmg-bytes');
    const payloadSha256 = createHash('sha256').update(payload).digest('hex');
    const installDownloadedFileFn = vi.fn(async () => true);
    const openPathFn = vi.fn(async () => '');
    const showItemInFolderFn = vi.fn();
    const onBeforeInstallQuit = vi.fn();

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/app/version')) {
        return new Response(
          JSON.stringify({
            data: {
              version: '1.6.0',
              downloadUrl: 'https://cdn.example.com/ChatBot-1.6.0.dmg',
              sha256: payloadSha256,
            },
          }),
          { status: 200 }
        );
      }
      return createChunkedResponse([payload], {
        'content-length': String(payload.byteLength),
      });
    });

    const updater = createAppUpdater({
      currentVersion: '0.0.5',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      installDownloadedFileFn,
      openPathFn,
      showItemInFolderFn,
      onBeforeInstallQuit,
    });

    await updater.checkForUpdates();
    const readyState = await updater.downloadUpdate();

    expect(await updater.installUpdate()).toBe(true);
    expect(installDownloadedFileFn).toHaveBeenCalledTimes(1);
    expect(installDownloadedFileFn).toHaveBeenCalledWith(
      readyState.downloadedFilePath
    );
    expect(openPathFn).not.toHaveBeenCalled();
    expect(showItemInFolderFn).not.toHaveBeenCalled();
    expect(onBeforeInstallQuit).not.toHaveBeenCalled();
  });

  it('falls back to openPathFn and invokes onBeforeInstallQuit when installDownloadedFileFn returns false or is omitted', async () => {
    const downloadsDir = createTempDir();
    const payload = new TextEncoder().encode('dmg-bytes');
    const payloadSha256 = createHash('sha256').update(payload).digest('hex');
    const installDownloadedFileFn = vi.fn(async () => false);
    const openPathFn = vi.fn(async () => '');
    const onBeforeInstallQuit = vi.fn();

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/app/version')) {
        return new Response(
          JSON.stringify({
            data: {
              version: '1.7.0',
              downloadUrl: 'https://cdn.example.com/ChatBot-1.7.0.dmg',
              sha256: payloadSha256,
            },
          }),
          { status: 200 }
        );
      }
      return createChunkedResponse([payload], {
        'content-length': String(payload.byteLength),
      });
    });

    const updaterWithHandler = createAppUpdater({
      currentVersion: '0.0.5',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      installDownloadedFileFn,
      openPathFn,
      onBeforeInstallQuit,
    });

    await updaterWithHandler.checkForUpdates();
    const readyState = await updaterWithHandler.downloadUpdate();

    expect(await updaterWithHandler.installUpdate()).toBe(true);
    expect(installDownloadedFileFn).toHaveBeenCalledWith(
      readyState.downloadedFilePath
    );
    expect(openPathFn).toHaveBeenCalledWith(readyState.downloadedFilePath);
    expect(onBeforeInstallQuit).toHaveBeenCalledTimes(1);

    const openPathOmitted = vi.fn(async () => '');
    const onQuitOmitted = vi.fn();
    const updaterWithoutHandler = createAppUpdater({
      currentVersion: '0.0.5',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir: createTempDir(),
      fetchFn: fetchMock,
      openPathFn: openPathOmitted,
      onBeforeInstallQuit: onQuitOmitted,
    });

    await updaterWithoutHandler.checkForUpdates();
    const readyOmitted = await updaterWithoutHandler.downloadUpdate();

    expect(await updaterWithoutHandler.installUpdate()).toBe(true);
    expect(openPathOmitted).toHaveBeenCalledWith(readyOmitted.downloadedFilePath);
    expect(onQuitOmitted).toHaveBeenCalledTimes(1);
  });

  it('handles network errors with clear Chinese error message', async () => {
    const downloadsDir = createTempDir();
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error('ECONNREFUSED');
    });

    const updater = createAppUpdater({
      downloadsDir,
      env: { CHATBOT_APP_VERSION: '0.0.1' },
      fetchFn: fetchMock,
    });

    const state = await updater.checkForUpdates();
    expect(state.status).toBe('error');
    expect(state.error).toBe('检查更新失败：ECONNREFUSED');
  });

  it('schedules initial and periodic background checks and cancels cleanly on stop', async () => {
    vi.useFakeTimers();
    const downloadsDir = createTempDir();
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ data: { version: '0.0.1' } }), {
          status: 200,
        })
    );

    const updater = new AppUpdaterController({
      currentVersion: '0.0.1',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      initialCheckDelayMs: 8_000,
      checkIntervalMs: 60_000,
    });

    updater.startScheduledChecks();
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(8_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(52_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    updater.stop();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts hung checkForUpdates and performDownload via timeouts without wedging subsequent retries', async () => {
    const downloadsDir = createTempDir();
    const payload = new TextEncoder().encode('valid-installer-payload');
    const payloadSha256 = createHash('sha256').update(payload).digest('hex');

    let checkAttempt = 0;
    let downloadAttempt = 0;
    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = String(input);
      if (url.includes('/api/v1/app/version')) {
        checkAttempt += 1;
        if (checkAttempt === 1) {
          return new Promise<Response>(() => undefined); // Stalled check
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                version: '2.0.0',
                downloadUrl: 'https://cdn.example.com/ChatBot-2.0.0.dmg',
                sha256: payloadSha256,
              },
            }),
            { status: 200 }
          )
        );
      }

      downloadAttempt += 1;
      if (downloadAttempt === 1) {
        // Stream sends one chunk then hangs forever
        const stalledStream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('partial'));
          },
        });
        return Promise.resolve(new Response(stalledStream, { status: 200 }));
      }
      return Promise.resolve(
        createChunkedResponse([payload], {
          'content-length': String(payload.byteLength),
        })
      );
    });

    const updater = new AppUpdaterController({
      currentVersion: '1.0.0',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      checkTimeoutMs: 40,
      downloadTimeoutMs: 50,
    });

    const timedOutCheck = await updater.checkForUpdates();
    expect(timedOutCheck.status).toBe('error');
    expect(timedOutCheck.error).toContain('超时');

    // inFlightCheck was cleared; second check succeeds
    const available = await updater.checkForUpdates();
    expect(available.status).toBe('available');

    const timedOutDownload = await updater.downloadUpdate();
    expect(timedOutDownload.status).toBe('error');
    expect(timedOutDownload.error).toContain('超时');
    expect(fs.readdirSync(downloadsDir)).toEqual([]);

    // inFlightDownload was cleared; retry succeeds
    const downloaded = await updater.downloadUpdate();
    expect(downloaded.status).toBe('ready');
  });

  it('fails closed when sha256 is missing or when downloaded file is tampered before installUpdate', async () => {
    const downloadsDir = createTempDir();
    const payload = new TextEncoder().encode('good-bytes');
    const payloadSha256 = createHash('sha256').update(payload).digest('hex');

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              version: '3.0.0',
              downloadUrl: 'https://cdn.example.com/ChatBot-3.0.0.dmg',
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              version: '3.1.0',
              downloadUrl: 'https://cdn.example.com/ChatBot-3.1.0.dmg',
              sha256: payloadSha256,
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(createChunkedResponse([payload]));

    const beforeInstall = vi.fn();
    const openPathFn = vi.fn(async () => '');

    const updater = new AppUpdaterController({
      currentVersion: '1.0.0',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      beforeInstall,
      openPathFn,
    });

    // Missing sha256 rejected on download without even fetching installer
    await updater.checkForUpdates();
    const missingSha = await updater.downloadUpdate();
    expect(missingSha.status).toBe('error');
    expect(missingSha.error).toContain('SHA-256');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Tampered file on disk rejected before running beforeInstall or installer
    await updater.checkForUpdates();
    const ready = await updater.downloadUpdate();
    expect(ready.status).toBe('ready');
    fs.writeFileSync(ready.downloadedFilePath as string, 'tampered-bytes');

    expect(await updater.installUpdate()).toBe(false);
    expect(beforeInstall).not.toHaveBeenCalled();
    expect(openPathFn).not.toHaveBeenCalled();
    expect(updater.getState().status).toBe('error');
    expect(updater.getState().error).toContain('SHA-256');
  });

  it('invokes beforeInstall hook before launching installer on installUpdate', async () => {
    const downloadsDir = createTempDir();
    const payload = new TextEncoder().encode('installer-exe');
    const payloadSha256 = createHash('sha256').update(payload).digest('hex');
    const order: string[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes('/api/v1/app/version')) {
        return new Response(
          JSON.stringify({
            data: {
              version: '4.0.0',
              downloadUrl: 'https://cdn.example.com/ChatBot-4.0.0.exe',
              sha256: payloadSha256,
            },
          }),
          { status: 200 }
        );
      }
      return createChunkedResponse([payload]);
    });

    const updater = createAppUpdater({
      currentVersion: '1.0.0',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      beforeInstall: async () => {
        order.push('beforeInstall');
      },
      openPathFn: async () => {
        order.push('openPath');
        return '';
      },
      onBeforeInstallQuit: () => {
        order.push('quit');
      },
    });

    await updater.checkForUpdates();
    await updater.downloadUpdate();
    expect(await updater.installUpdate()).toBe(true);
    expect(order).toEqual(['beforeInstall', 'openPath', 'quit']);
  });

  it('refreshes manifest before downloadUpdate when stale (>5s) and jumps directly from 0.0.19 to 0.0.21', async () => {
    const downloadsDir = createTempDir();
    const payloadV21 = new TextEncoder().encode('ChatBot-0.0.21-installer');
    const shaV21 = createHash('sha256').update(payloadV21).digest('hex');
    const shaV20 = createHash('sha256')
      .update('ChatBot-0.0.20-installer')
      .digest('hex');

    let fakeNow = 1_000_000;
    let latestVersion = '0.0.20';
    const requestedUrls: string[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('/api/v1/app/version')) {
        const isV21 = latestVersion === '0.0.21';
        return new Response(
          JSON.stringify({
            data: {
              version: latestVersion,
              downloadUrl: isV21
                ? 'https://cdn.example.com/ChatBot-0.0.21-arm64.dmg'
                : 'https://cdn.example.com/ChatBot-0.0.20-arm64.dmg',
              sha256: isV21 ? shaV21 : shaV20,
              size: isV21 ? payloadV21.byteLength : 128,
            },
          }),
          { status: 200 }
        );
      }
      return createChunkedResponse([payloadV21], {
        'content-length': String(payloadV21.byteLength),
      });
    });

    const updater = new AppUpdaterController({
      currentVersion: '0.0.19',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      nowFn: () => fakeNow,
    });

    const initial = await updater.checkForUpdates();
    expect(initial.status).toBe('available');
    expect(initial.available?.version).toBe('0.0.20');

    // A newer release is published while the client stays on 0.0.19
    latestVersion = '0.0.21';
    fakeNow += 6_000;

    const downloaded = await updater.downloadUpdate();
    expect(downloaded.status).toBe('ready');
    expect(downloaded.available?.version).toBe('0.0.21');
    expect(downloaded.downloadedFilePath).toBe(
      path.join(downloadsDir, 'ChatBot-0.0.21-arm64.dmg')
    );
    expect(
      requestedUrls.some((url) => url.includes('ChatBot-0.0.20-arm64.dmg'))
    ).toBe(false);
    expect(
      requestedUrls.some((url) => url.includes('ChatBot-0.0.21-arm64.dmg'))
    ).toBe(true);
  });

  it('supersedes an already-ready 0.0.20 update when checkForUpdates discovers 0.0.21', async () => {
    const downloadsDir = createTempDir();
    const payloadV20 = new TextEncoder().encode('ChatBot-0.0.20-installer');
    const shaV20 = createHash('sha256').update(payloadV20).digest('hex');
    const payloadV21 = new TextEncoder().encode('ChatBot-0.0.21-installer');
    const shaV21 = createHash('sha256').update(payloadV21).digest('hex');

    let latestVersion = '0.0.20';

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/app/version')) {
        const isV21 = latestVersion === '0.0.21';
        return new Response(
          JSON.stringify({
            data: {
              version: latestVersion,
              downloadUrl: isV21
                ? 'https://cdn.example.com/ChatBot-0.0.21-arm64.dmg'
                : 'https://cdn.example.com/ChatBot-0.0.20-arm64.dmg',
              sha256: isV21 ? shaV21 : shaV20,
              size: isV21 ? payloadV21.byteLength : payloadV20.byteLength,
            },
          }),
          { status: 200 }
        );
      }
      return createChunkedResponse([payloadV20], {
        'content-length': String(payloadV20.byteLength),
      });
    });

    const updater = new AppUpdaterController({
      currentVersion: '0.0.19',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
    });

    await updater.checkForUpdates();
    const readyV20 = await updater.downloadUpdate();
    expect(readyV20.status).toBe('ready');
    expect(readyV20.available?.version).toBe('0.0.20');
    expect(readyV20.downloadedFilePath).toBe(
      path.join(downloadsDir, 'ChatBot-0.0.20-arm64.dmg')
    );

    latestVersion = '0.0.21';
    const superseded = await updater.checkForUpdates();
    expect(superseded.status).toBe('available');
    expect(superseded.available?.version).toBe('0.0.21');
    expect(superseded.downloadedFilePath).toBeNull();
    expect(superseded.progressPercent).toBe(0);
    expect(superseded.transferredBytes).toBe(0);
  });

  it('fails soft to known available update when stale pre-download refresh errors', async () => {
    const downloadsDir = createTempDir();
    const payloadV20 = new TextEncoder().encode('ChatBot-0.0.20-installer');
    const shaV20 = createHash('sha256').update(payloadV20).digest('hex');

    let fakeNow = 1_000_000;
    let checkCalls = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/app/version')) {
        checkCalls += 1;
        if (checkCalls === 1) {
          return new Response(
            JSON.stringify({
              data: {
                version: '0.0.20',
                downloadUrl: 'https://cdn.example.com/ChatBot-0.0.20-arm64.dmg',
                sha256: shaV20,
                size: payloadV20.byteLength,
              },
            }),
            { status: 200 }
          );
        }
        throw new Error('ETIMEDOUT');
      }
      return createChunkedResponse([payloadV20], {
        'content-length': String(payloadV20.byteLength),
      });
    });

    const updater = new AppUpdaterController({
      currentVersion: '0.0.19',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      nowFn: () => fakeNow,
    });

    await updater.checkForUpdates();
    fakeNow += 10_000;

    const downloaded = await updater.downloadUpdate();
    expect(checkCalls).toBe(2);
    expect(downloaded.status).toBe('ready');
    expect(downloaded.available?.version).toBe('0.0.20');
  });

  it('throttles checkForUpdatesIfStale and schedules default periodic checks every 15 minutes', async () => {
    vi.useFakeTimers();
    const downloadsDir = createTempDir();
    let fakeNow = 2_000_000;
    let failNextCheck = false;

    const fetchMock = vi.fn<typeof fetch>(async () => {
      if (failNextCheck) {
        throw new Error('ENETUNREACH');
      }
      return new Response(
        JSON.stringify({
          data: {
            version: '0.0.20',
            downloadUrl: 'https://cdn.example.com/ChatBot-0.0.20-arm64.dmg',
          },
        }),
        { status: 200 }
      );
    });

    const updater = new AppUpdaterController({
      currentVersion: '0.0.19',
      endpointUrl: 'http://127.0.0.1:7900/api/v1/app/version',
      downloadsDir,
      fetchFn: fetchMock,
      nowFn: () => fakeNow,
    });

    await updater.checkForUpdates();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Within 2-minute throttle window -> skipped
    fakeNow += 60_000;
    await updater.checkForUpdatesIfStale(2 * 60 * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Past 2-minute throttle window with transient error -> preserves valid available state
    fakeNow += 60_000;
    failNextCheck = true;
    const preserved = await updater.checkForUpdatesIfStale(2 * 60 * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(preserved.status).toBe('available');
    expect(preserved.available?.version).toBe('0.0.20');

    // Default periodic interval fires at 15 minutes
    failNextCheck = false;
    updater.startScheduledChecks();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000 - 8_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    updater.stop();
  });
});
