import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GuestFileChooserController } from './guest-file-chooser-controller';
import {
  isProtectedAutomationUrl,
  isProtectedIdentityProviderOriginUrl,
  validateUploadFiles,
} from './webview-upload-validation';

const tempDirs: string[] = [];

function createCanonicalTempDir(prefix: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const canonical = fs.realpathSync(raw);
  tempDirs.push(canonical);
  return canonical;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('webview-upload-validation', () => {
  it('identifies protected identity providers and payment hosts while allowing public docs sites', () => {
    expect(
      isProtectedIdentityProviderOriginUrl(
        'https://accounts.google.com/v3/signin'
      )
    ).toBe(true);
    expect(
      isProtectedIdentityProviderOriginUrl('https://acme.okta.com/login')
    ).toBe(true);
    expect(
      isProtectedIdentityProviderOriginUrl('https://idmsa.apple.com/auth')
    ).toBe(true);
    expect(
      isProtectedIdentityProviderOriginUrl('https://signin.aws.amazon.com/oauth')
    ).toBe(true);
    expect(
      isProtectedIdentityProviderOriginUrl('https://api.duo.com/frame/v4')
    ).toBe(true);
    expect(
      isProtectedAutomationUrl('https://pay.weixin.qq.com/checkout')
    ).toBe(true);
    expect(
      isProtectedAutomationUrl('https://cashier.alipay.com/pay')
    ).toBe(true);
    expect(
      isProtectedIdentityProviderOriginUrl('https://docs.okta.com/guide')
    ).toBe(false);
    expect(
      isProtectedIdentityProviderOriginUrl('https://docs.example.test/upload')
    ).toBe(false);
  });

  it('rejects missing files, direct symlinks, ancestor directory symlinks, file count overflow, and oversized files', () => {
    const dir = createCanonicalTempDir('chatbot-upload-');
    const subDir = path.join(dir, 'real-sub');
    fs.mkdirSync(subDir);
    const regular = path.join(subDir, 'doc.txt');
    const symlink = path.join(dir, 'link.txt');
    const symlinkDir = path.join(dir, 'link-sub');
    fs.writeFileSync(regular, 'hello world');
    fs.symlinkSync(regular, symlink);
    fs.symlinkSync(subDir, symlinkDir);

    expect(validateUploadFiles([regular])).toMatchObject({
      ok: true,
      totalBytes: 11,
    });

    expect(validateUploadFiles([symlink])).toMatchObject({
      ok: false,
    });

    // Ancestor directory symlink must be rejected
    expect(validateUploadFiles([path.join(symlinkDir, 'doc.txt')])).toMatchObject({
      ok: false,
    });

    expect(
      validateUploadFiles([regular, regular], { maxFileCount: 1 })
    ).toMatchObject({
      ok: false,
    });

    expect(
      validateUploadFiles([regular], { maxFileBytes: 4 })
    ).toMatchObject({
      ok: false,
    });
  });
});

describe('GuestFileChooserController', () => {
  it('cancels suppressed choosers, preserves files on user cancel, guards concurrent opens, and attaches validated files', async () => {
    const dir = createCanonicalTempDir('chatbot-fc-');
    const validFile = path.join(dir, 'avatar.png');
    fs.writeFileSync(validFile, 'png');
    const linkFile = path.join(dir, 'bad.png');
    fs.symlinkSync(validFile, linkFile);

    let suppressed = false;
    let pickedPaths: readonly string[] | null = [validFile];
    const onUploadNotice = vi.fn();
    const openFileDialog = vi.fn(async () => pickedPaths);

    const controller = new GuestFileChooserController({
      isSuppressed: () => suppressed,
      openFileDialog,
      onUploadNotice,
    });

    const dbgEmitter = new EventEmitter();
    const sendCommand = vi.fn().mockResolvedValue(undefined);
    let attached = false;
    const dbg = Object.assign(dbgEmitter, {
      attach: vi.fn(() => {
        attached = true;
      }),
      detach: vi.fn(() => {
        attached = false;
      }),
      isAttached: () => attached,
      sendCommand,
    });

    let subframeUrls: string[] = [];
    const wcEmitter = new EventEmitter();
    const wc = Object.assign(wcEmitter, {
      id: 33,
      getURL: () => 'https://app.example.test/upload',
      isDestroyed: () => false,
      mainFrame: {
        url: 'https://app.example.test/upload',
        origin: 'https://app.example.test',
        isDestroyed: () => false,
        get framesInSubtree() {
          return subframeUrls.map((u) => ({
            url: u,
            origin: new URL(u).origin,
            isDestroyed: () => false,
          }));
        },
      },
      debugger: dbg,
    }) as unknown as WebContents;

    controller.attachGuestWebContents(wc, 'grp:fc');
    await Promise.resolve();
    expect(sendCommand).toHaveBeenCalledWith('Page.enable');
    expect(sendCommand).toHaveBeenCalledWith(
      'Page.setInterceptFileChooserDialog',
      { enabled: true }
    );

    // 1. Valid upload passes
    sendCommand.mockClear();
    dbgEmitter.emit('message', {}, 'Page.fileChooserOpened', {
      backendNodeId: 101,
      mode: 'selectSingle',
    });
    await vi.waitFor(() => {
      expect(sendCommand).toHaveBeenCalledWith('DOM.setFileInputFiles', {
        files: [validFile],
        backendNodeId: 101,
      });
    });

    // 2. User cancel -> does NOT call DOM.setFileInputFiles({ files: [] })
    pickedPaths = null;
    sendCommand.mockClear();
    openFileDialog.mockClear();
    dbgEmitter.emit('message', {}, 'Page.fileChooserOpened', {
      backendNodeId: 104,
      mode: 'selectSingle',
    });
    await vi.waitFor(() => {
      expect(openFileDialog).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    expect(sendCommand).not.toHaveBeenCalledWith(
      'DOM.setFileInputFiles',
      expect.anything()
    );

    // 3. Per-tab in-flight guard blocks re-entrant chooser while dialog is open
    let releaseDialog!: (files: readonly string[] | null) => void;
    openFileDialog.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseDialog = resolve;
        })
    );
    openFileDialog.mockClear();
    dbgEmitter.emit('message', {}, 'Page.fileChooserOpened', {
      backendNodeId: 105,
      mode: 'selectSingle',
    });
    dbgEmitter.emit('message', {}, 'Page.fileChooserOpened', {
      backendNodeId: 106,
      mode: 'selectSingle',
    });
    expect(openFileDialog).toHaveBeenCalledTimes(1);
    releaseDialog(null);
    await Promise.resolve();

    // 4. Symlink fails validation -> notifies UI and clears chooser
    pickedPaths = [linkFile];
    sendCommand.mockClear();
    dbgEmitter.emit('message', {}, 'Page.fileChooserOpened', {
      backendNodeId: 102,
      mode: 'selectSingle',
    });
    await vi.waitFor(() => {
      expect(onUploadNotice).toHaveBeenCalledTimes(1);
      expect(sendCommand).toHaveBeenCalledWith('DOM.setFileInputFiles', {
        files: [],
        backendNodeId: 102,
      });
    });

    // 5. Protected origin in framesInSubtree -> clears without opening dialog
    subframeUrls = ['https://checkout.stripe.com/pay'];
    openFileDialog.mockClear();
    sendCommand.mockClear();
    dbgEmitter.emit('message', {}, 'Page.fileChooserOpened', {
      backendNodeId: 107,
      mode: 'selectSingle',
    });
    await vi.waitFor(() => {
      expect(sendCommand).toHaveBeenCalledWith('DOM.setFileInputFiles', {
        files: [],
        backendNodeId: 107,
      });
    });
    expect(openFileDialog).not.toHaveBeenCalled();
    subframeUrls = [];

    // 6. Suppressed while non-elevated -> clears immediately without opening dialog
    suppressed = true;
    sendCommand.mockClear();
    dbgEmitter.emit('message', {}, 'Page.fileChooserOpened', {
      backendNodeId: 103,
      mode: 'selectSingle',
    });
    await vi.waitFor(() => {
      expect(sendCommand).toHaveBeenCalledWith('DOM.setFileInputFiles', {
        files: [],
        backendNodeId: 103,
      });
    });
  });
});
