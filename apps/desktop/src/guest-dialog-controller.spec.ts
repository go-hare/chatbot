import type {
  DesktopWebViewDialogRequest,
  DesktopWebViewDialogResponse,
} from '@chatbot/shared-util-desktop';
import type { IpcMainEvent, WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { GuestDialogController } from './guest-dialog-controller';
import {
  installGuestDialogBridge,
  runGuestDialogMainWorldBootstrap,
} from './webview-prompt-preload';

describe('webview-prompt-preload', () => {
  it('relays alert, confirm, and prompt synchronously via custom events', () => {
    const target = new EventTarget();
    const reqType = '__test_req__';
    const resType = '__test_res__';

    const fakeWin = {
      MessageEvent,
      Object,
      Function,
      String,
      location: { href: 'https://app.example.test/page' },
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    };

    target.addEventListener(reqType, (ev: Event) => {
      const data = JSON.parse((ev as MessageEvent<string>).data) as {
        kind: string;
        message: string;
        defaultValue: string;
      };
      const reply =
        data.kind === 'prompt'
          ? { accepted: true, value: `${data.defaultValue}-edited` }
          : { accepted: data.kind === 'confirm', value: null };
      target.dispatchEvent(
        new MessageEvent(resType, { data: JSON.stringify(reply) })
      );
    });

    runGuestDialogMainWorldBootstrap(fakeWin, reqType, resType);

    const bridged = fakeWin as typeof fakeWin & {
      alert: (m?: string) => void;
      confirm: (m?: string) => boolean;
      prompt: (m?: string, d?: string) => string | null;
    };

    expect(bridged.confirm('Save?')).toBe(true);
    expect(bridged.prompt('Name', 'Alice')).toBe('Alice-edited');
    expect(() => bridged.alert('Done')).not.toThrow();

    // Must not leak an enumerable/global string marker on window
    expect('__chatbotDialogBridgeInstalled' in fakeWin).toBe(false);
    expect(Object.keys(fakeWin)).not.toContain('__chatbotDialogBridgeInstalled');
    expect(Object.getOwnPropertyNames(fakeWin)).not.toContain(
      '__chatbotDialogBridgeInstalled'
    );
  });

  it('uses crypto.getRandomValues hex tokens when installing dialog bridge', () => {
    const executeJavaScript = vi.fn().mockResolvedValue(undefined);
    const addEventListener = vi.fn();
    const win = {
      location: { href: 'https://app.example.test/page' },
      addEventListener,
      dispatchEvent: vi.fn(),
    };

    const installed = installGuestDialogBridge({
      frame: { executeJavaScript },
      win,
      sendSyncDialog: vi.fn(),
    });

    expect(installed).toBe(true);
    expect(addEventListener).toHaveBeenCalledTimes(1);
    const eventType = addEventListener.mock.calls[0][0] as string;
    expect(eventType).toMatch(/^__chatbot_dlg_req_[0-9a-f]{32}$/);
  });

  it('skips protected Identity Provider origins when installing bridge', () => {
    const executeJavaScript = vi.fn();
    const win = {
      location: { href: 'https://accounts.google.com/o/oauth2/v2/auth' },
      addEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };

    const installed = installGuestDialogBridge({
      frame: { executeJavaScript },
      win,
      sendSyncDialog: vi.fn(),
    });

    expect(installed).toBe(false);
    expect(executeJavaScript).not.toHaveBeenCalled();
  });
});

describe('GuestDialogController', () => {
  it('pauses sync IPC reply until host responds, ignores spoofed href, and tracks prompt state', () => {
    const requests: DesktopWebViewDialogRequest[] = [];
    const onPromptOpenChange = vi.fn();

    const controller = new GuestDialogController({
      resolveGuestByWebContentsId: (id) =>
        id === 42
          ? {
              tabKey: 'grp:tab1',
              url: 'https://app.example.test/home',
              visible: true,
            }
          : null,
      sendDialogRequest: (req) => requests.push(req),
      onPromptOpenChange,
    });

    const wcEmitter = new EventEmitter();
    const wc = Object.assign(wcEmitter, {
      id: 42,
      isDestroyed: () => false,
    }) as unknown as WebContents;

    controller.attachGuestWebContents(wc, 'grp:tab1');

    const syncEvent = {
      sender: wc,
      senderFrame: { url: 'https://sub.example.test/iframe' },
      returnValue: undefined as unknown,
    } as unknown as IpcMainEvent;

    controller.handleSyncIpc(
      syncEvent,
      JSON.stringify({
        kind: 'prompt',
        message: 'Enter token',
        defaultValue: 'init',
        href: 'https://spoofed-bank.example.test/login',
      })
    );

    expect(onPromptOpenChange).toHaveBeenCalledWith('grp:tab1', true);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      tabKey: 'grp:tab1',
      kind: 'prompt',
      message: 'Enter token',
      defaultValue: 'init',
      origin: 'https://sub.example.test',
    });

    const response: DesktopWebViewDialogResponse = {
      requestId: requests[0].requestId,
      accepted: true,
      promptValue: 'secret-123',
    };
    expect(controller.respond(response)).toBe(true);
    expect(syncEvent.returnValue).toEqual({
      accepted: true,
      value: 'secret-123',
    });
    expect(onPromptOpenChange).toHaveBeenLastCalledWith('grp:tab1', false);
  });

  it('cancels pending dialog safely when guest navigates and unblocks will-prevent-unload', () => {
    const requests: DesktopWebViewDialogRequest[] = [];
    const onPromptOpenChange = vi.fn();

    const controller = new GuestDialogController({
      resolveGuestByWebContentsId: () => ({
        tabKey: 'grp:tab2',
        url: 'https://example.test',
        visible: true,
      }),
      sendDialogRequest: (req) => requests.push(req),
      onPromptOpenChange,
    });

    const wcEmitter = new EventEmitter();
    const wc = Object.assign(wcEmitter, {
      id: 99,
      isDestroyed: () => false,
    }) as unknown as WebContents;

    controller.attachGuestWebContents(wc, 'grp:tab2');

    const preventDefault = vi.fn();
    wcEmitter.emit('will-prevent-unload', { preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);

    const syncEvent = {
      sender: wc,
      returnValue: undefined as unknown,
    } as unknown as IpcMainEvent;

    controller.handleSyncIpc(
      syncEvent,
      JSON.stringify({ kind: 'confirm', message: 'Proceed?' })
    );

    wcEmitter.emit('did-navigate');
    expect(syncEvent.returnValue).toEqual({ accepted: false, value: null });
    expect(onPromptOpenChange).toHaveBeenLastCalledWith('grp:tab2', false);
  });

  it('auto-cancels beforeunload, hidden tabs, protected IdP/payment origins, and rate-limited floods', () => {
    const requests: DesktopWebViewDialogRequest[] = [];
    let currentGuest = {
      tabKey: 'grp:tab3',
      url: 'https://example.test',
      visible: false,
    };
    let clock = 10_000;

    const controller = new GuestDialogController({
      resolveGuestByWebContentsId: () => currentGuest,
      sendDialogRequest: (req) => requests.push(req),
      now: () => clock,
    });

    const wc = Object.assign(new EventEmitter(), {
      id: 100,
      isDestroyed: () => false,
    }) as unknown as WebContents;

    // 1. Hidden tab -> auto-cancelled
    const hiddenEv = { sender: wc, returnValue: undefined as unknown } as unknown as IpcMainEvent;
    controller.handleSyncIpc(hiddenEv, JSON.stringify({ kind: 'confirm', message: 'Hi' }));
    expect(hiddenEv.returnValue).toEqual({ accepted: false, value: null });
    expect(requests).toHaveLength(0);

    // 2. Protected payment origin -> auto-cancelled
    currentGuest = {
      tabKey: 'grp:tab3',
      url: 'https://checkout.stripe.com/pay',
      visible: true,
    };
    const payEv = { sender: wc, returnValue: undefined as unknown } as unknown as IpcMainEvent;
    controller.handleSyncIpc(payEv, JSON.stringify({ kind: 'confirm', message: 'Pay' }));
    expect(payEv.returnValue).toEqual({ accepted: false, value: null });
    expect(requests).toHaveLength(0);

    // 3. beforeunload rejected on sync IPC
    currentGuest = {
      tabKey: 'grp:tab3',
      url: 'https://app.example.test',
      visible: true,
    };
    const unloadEv = { sender: wc, returnValue: undefined as unknown } as unknown as IpcMainEvent;
    controller.handleSyncIpc(
      unloadEv,
      JSON.stringify({ kind: 'beforeunload', message: 'Leave?' })
    );
    expect(unloadEv.returnValue).toEqual({ accepted: false, value: null });
    expect(requests).toHaveLength(0);

    // 4. Rate limit: 5 allowed in 10s window, 6th auto-cancelled
    for (let i = 0; i < 5; i += 1) {
      const ev = { sender: wc, returnValue: undefined as unknown } as unknown as IpcMainEvent;
      controller.handleSyncIpc(ev, JSON.stringify({ kind: 'confirm', message: `m${i}` }));
      controller.respond({ requestId: requests[i].requestId, accepted: true });
    }
    expect(requests).toHaveLength(5);

    const floodEv = { sender: wc, returnValue: undefined as unknown } as unknown as IpcMainEvent;
    controller.handleSyncIpc(floodEv, JSON.stringify({ kind: 'confirm', message: 'flood' }));
    expect(floodEv.returnValue).toEqual({ accepted: false, value: null });
    expect(requests).toHaveLength(5);

    // After window passes, dialogs are allowed again
    clock += 10_001;
    const afterWindowEv = { sender: wc, returnValue: undefined as unknown } as unknown as IpcMainEvent;
    controller.handleSyncIpc(
      afterWindowEv,
      JSON.stringify({ kind: 'confirm', message: 'ok-again' })
    );
    expect(requests).toHaveLength(6);
    controller.dispose();
  });

  it('survives throwing event.returnValue during dispose cleanup loop', () => {
    const requests: DesktopWebViewDialogRequest[] = [];
    const controller = new GuestDialogController({
      resolveGuestByWebContentsId: (id) => ({
        tabKey: `grp:tab-${id}`,
        url: 'https://example.test',
        visible: true,
      }),
      sendDialogRequest: (req) => requests.push(req),
    });

    const wc1 = { id: 1, isDestroyed: () => false } as unknown as WebContents;
    const wc2 = { id: 2, isDestroyed: () => false } as unknown as WebContents;

    const brokenEvent = {
      sender: wc1,
      set returnValue(_v: unknown) {
        throw new Error('Frame destroyed');
      },
    } as unknown as IpcMainEvent;
    const healthyEvent = {
      sender: wc2,
      returnValue: undefined as unknown,
    } as unknown as IpcMainEvent;

    controller.handleSyncIpc(brokenEvent, JSON.stringify({ kind: 'confirm', message: '1' }));
    controller.handleSyncIpc(healthyEvent, JSON.stringify({ kind: 'confirm', message: '2' }));

    expect(() => controller.dispose()).not.toThrow();
    expect(healthyEvent.returnValue).toEqual({ accepted: false, value: null });
  });
});
