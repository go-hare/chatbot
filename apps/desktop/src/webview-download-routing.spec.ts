import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DesktopWebViewDownloadItemState } from '@chatbot/shared-util-desktop';
import type { Session, WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DOWNLOAD_FILENAME,
  WebViewDownloadRouter,
  isExecutableDownloadPath,
  resolveUniqueSavePath,
  sanitizeDownloadFilename,
} from './webview-download-routing';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('download path helpers', () => {
  it('sanitizes unsafe filenames, leading/trailing dots and spaces, reserved Windows names, and falls back when empty', () => {
    expect(sanitizeDownloadFilename('../../evil:file?.txt')).toBe(
      'evil_file_.txt'
    );
    expect(sanitizeDownloadFilename('.zshrc')).toBe('zshrc');
    expect(sanitizeDownloadFilename('payload.exe.')).toBe('payload.exe');
    expect(sanitizeDownloadFilename('payload.exe. . ')).toBe('payload.exe');
    expect(sanitizeDownloadFilename('CON.txt')).toBe('_CON.txt');
    expect(sanitizeDownloadFilename('...')).toBe(DEFAULT_DOWNLOAD_FILENAME);
    expect(isExecutableDownloadPath(sanitizeDownloadFilename('payload.exe.'))).toBe(
      true
    );
  });

  it('detects executable download extensions cleanly', () => {
    expect(isExecutableDownloadPath('/tmp/installer.dmg')).toBe(true);
    expect(isExecutableDownloadPath('/tmp/script.EXE')).toBe(true);
    for (const ext of [
      '.url',
      '.webloc',
      '.inetloc',
      '.terminal',
      '.pif',
      '.scf',
      '.scpt',
      '.workflow',
      '.action',
      '.vhd',
      '.vhdx',
      '.dll',
      '.inf',
    ]) {
      expect(isExecutableDownloadPath(`/tmp/payload${ext}`)).toBe(true);
    }
    expect(isExecutableDownloadPath('/tmp/report.pdf')).toBe(false);
  });

  it('resolves collision-free unique file paths', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-dl-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'a');

    const reserved = new Set([path.join(dir, 'notes (1).txt')]);
    expect(resolveUniqueSavePath(dir, 'notes.txt', reserved)).toBe(
      path.join(dir, 'notes (2).txt')
    );
  });
});

describe('WebViewDownloadRouter', () => {
  it('pauses executable downloads for approval and streams safe downloads immediately', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-dl-router-'));
    tempDirs.push(dir);
    const states: DesktopWebViewDownloadItemState[] = [];

    const router = new WebViewDownloadRouter({
      defaultDownloadDir: dir,
      settingsFilePath: path.join(dir, 'settings.json'),
      resolveGuestByWebContentsId: (id) =>
        id === 15 ? { tabKey: 'grp:dl-tab' } : null,
      onDownloadStateChange: (state) => states.push(state),
    });

    const sessionEmitter = new EventEmitter();
    router.configureSession(sessionEmitter as unknown as Session);
    const guestWc = { id: 15 } as unknown as WebContents;

    // 1. Executable download -> paused awaiting approval
    let paused = false;
    const exeItem = Object.assign(new EventEmitter(), {
      getFilename: () => 'setup.dmg',
      getURL: () => 'https://example.test/setup.dmg',
      getMimeType: () => 'application/x-apple-diskimage',
      getReceivedBytes: () => 0,
      getTotalBytes: () => 2048,
      setSavePath: vi.fn(),
      pause: vi.fn(() => {
        paused = true;
      }),
      resume: vi.fn(() => {
        paused = false;
      }),
      cancel: vi.fn(),
      isPaused: () => paused,
    });

    sessionEmitter.emit('will-download', {}, exeItem, guestWc);
    expect(exeItem.pause).toHaveBeenCalledTimes(1);
    expect(states[0]).toMatchObject({
      tabKey: 'grp:dl-tab',
      filename: 'setup.dmg',
      isExecutable: true,
      state: 'awaiting-approval',
    });

    await router.respond({
      downloadId: states[0].downloadId,
      action: 'allow',
    });
    expect(exeItem.resume).toHaveBeenCalledTimes(1);

    exeItem.emit('done', {}, 'completed');
    expect(states.at(-1)?.state).toBe('completed');

    // 2. Non-executable download -> starts progressing without pause
    const pdfItem = Object.assign(new EventEmitter(), {
      getFilename: () => 'guide.pdf',
      getURL: () => 'https://example.test/guide.pdf',
      getMimeType: () => 'application/pdf',
      getReceivedBytes: () => 512,
      getTotalBytes: () => 1024,
      setSavePath: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      cancel: vi.fn(),
      isPaused: () => false,
    });
    sessionEmitter.emit('will-download', {}, pdfItem, guestWc);
    expect(pdfItem.pause).not.toHaveBeenCalled();
    expect(states.at(-1)?.state).toBe('progressing');
  });

  it('restricts showDownloadedItem to completed downloads and clears registry on dispose', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-dl-show-'));
    tempDirs.push(dir);
    const arbitraryFile = path.join(dir, 'secret.txt');
    fs.writeFileSync(arbitraryFile, 'private');
    const downloadedFile = path.join(dir, 'report.pdf');
    fs.writeFileSync(downloadedFile, 'pdf');

    const showItemInFolder = vi.fn(() => true);
    const router = new WebViewDownloadRouter({
      defaultDownloadDir: dir,
      resolveGuestByWebContentsId: () => ({ tabKey: 'grp:t' }),
      showItemInFolder,
      onDownloadStateChange: vi.fn(),
    });

    const sessionEmitter = new EventEmitter();
    router.configureSession(sessionEmitter as unknown as Session);
    const guestWc = { id: 1 } as unknown as WebContents;

    // Arbitrary existing file must be denied (no file-existence oracle)
    expect(router.showDownloadedItem(arbitraryFile)).toBe(false);
    expect(showItemInFolder).not.toHaveBeenCalled();

    let savedPath = '';
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => 'report.pdf',
      getURL: () => 'https://example.test/report.pdf',
      getMimeType: () => 'application/pdf',
      getReceivedBytes: () => 3,
      getTotalBytes: () => 3,
      setSavePath: vi.fn((p: string) => {
        savedPath = p;
        fs.writeFileSync(p, 'pdf');
      }),
      pause: vi.fn(),
      resume: vi.fn(),
      cancel: vi.fn(),
      isPaused: () => false,
    });
    sessionEmitter.emit('will-download', {}, item, guestWc);

    // Before completion, showDownloadedItem still denies
    expect(router.showDownloadedItem(savedPath)).toBe(false);

    item.emit('done', {}, 'completed');
    expect(router.showDownloadedItem(savedPath)).toBe(true);
    expect(showItemInFolder).toHaveBeenCalledWith(path.resolve(savedPath));

    router.dispose();
    expect(router.showDownloadedItem(savedPath)).toBe(false);
  });

  it('re-verifies download entry after async save-as prompt and cancels cleanly when mkdir fails', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-dl-race-'));
    tempDirs.push(dir);

    let resolvePrompt!: (p: string | null) => void;
    const promptPromise = new Promise<string | null>((resolve) => {
      resolvePrompt = resolve;
    });

    const states: DesktopWebViewDownloadItemState[] = [];
    const router = new WebViewDownloadRouter({
      defaultDownloadDir: dir,
      resolveGuestByWebContentsId: () => ({ tabKey: 'grp:race' }),
      promptSavePath: () => promptPromise,
      onDownloadStateChange: (s) => states.push(s),
    });

    const sessionEmitter = new EventEmitter();
    router.configureSession(sessionEmitter as unknown as Session);
    const guestWc = { id: 2 } as unknown as WebContents;

    const item = Object.assign(new EventEmitter(), {
      getFilename: () => 'installer.dmg',
      getURL: () => 'https://example.test/installer.dmg',
      getMimeType: () => 'application/octet-stream',
      getReceivedBytes: () => 0,
      getTotalBytes: () => 100,
      setSavePath: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      cancel: vi.fn(),
      isPaused: () => true,
    });

    sessionEmitter.emit('will-download', {}, item, guestWc);
    const dlId = states[0].downloadId;
    item.setSavePath.mockClear();

    const respondPromise = router.respond({
      downloadId: dlId,
      action: 'save-as',
    });

    // Download terminates while Save-As dialog is open
    item.emit('done', {}, 'cancelled');
    resolvePrompt(path.join(dir, 'custom.dmg'));

    await expect(respondPromise).resolves.toBe(false);
    expect(item.setSavePath).not.toHaveBeenCalled();
    expect(item.resume).not.toHaveBeenCalled();

    // Uncreatable download directory (file blocking directory creation) cancels item cleanly
    const blockingFile = path.join(dir, 'not-a-dir');
    fs.writeFileSync(blockingFile, 'x');
    const badRouter = new WebViewDownloadRouter({
      defaultDownloadDir: path.join(blockingFile, 'nested'),
      resolveGuestByWebContentsId: () => ({ tabKey: 'grp:bad' }),
      onDownloadStateChange: vi.fn(),
    });
    const badSession = new EventEmitter();
    badRouter.configureSession(badSession as unknown as Session);
    const badItem = Object.assign(new EventEmitter(), {
      getFilename: () => 'a.txt',
      getURL: () => 'https://example.test/a.txt',
      getMimeType: () => 'text/plain',
      getReceivedBytes: () => 0,
      getTotalBytes: () => 1,
      setSavePath: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      cancel: vi.fn(),
      isPaused: () => false,
    });
    expect(() =>
      badSession.emit('will-download', {}, badItem, guestWc)
    ).not.toThrow();
    expect(badItem.cancel).toHaveBeenCalledTimes(1);
  });
});
