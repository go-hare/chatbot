import { ipcRenderer, webFrame } from 'electron';
import { IPC_CHANNELS } from './ipc-channels';
import { isProtectedIdentityProviderOriginUrl } from './webview-upload-validation';

interface GuestDialogBootstrapFrame {
  executeJavaScript(code: string): Promise<unknown> | unknown;
}

interface GuestDialogBootstrapWindow {
  readonly location?: { readonly href?: string };
  readonly origin?: string;
  readonly parent?: GuestDialogBootstrapWindow | null;
  readonly top?: GuestDialogBootstrapWindow | null;
  addEventListener: Window['addEventListener'];
  dispatchEvent: Window['dispatchEvent'];
}

function isProtectedIdentityProviderWindow(
  win: GuestDialogBootstrapWindow | null | undefined
): boolean {
  const candidates = [win, win?.parent, win?.top];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    try {
      const href = candidate.location?.href;
      if (typeof href === 'string' && isProtectedIdentityProviderOriginUrl(href)) {
        return true;
      }
      const origin = candidate.origin;
      if (
        typeof origin === 'string' &&
        isProtectedIdentityProviderOriginUrl(origin)
      ) {
        return true;
      }
    } catch {
      // Cross-origin frame access throws SecurityError; fall through.
    }
  }
  return false;
}

interface MainWorldDialogWindow {
  readonly MessageEvent?: typeof MessageEvent;
  readonly Object?: typeof Object;
  readonly Function?: typeof Function;
  readonly String?: typeof String;
  readonly location?: { readonly href?: string };
  addEventListener: Window['addEventListener'];
  removeEventListener: Window['removeEventListener'];
  dispatchEvent: Window['dispatchEvent'];
  [key: PropertyKey]: unknown;
}

/**
 * Self-contained main-world bootstrap overriding `alert`, `confirm`, and
 * `prompt` on guest pages so calls route synchronously through the host's
 * isolated-world IPC bridge rather than blocking or returning null.
 */
export function runGuestDialogMainWorldBootstrap(
  winRoot: MainWorldDialogWindow | undefined,
  requestEventType: string,
  responseEventType: string
): void {
  if (!winRoot || !winRoot.MessageEvent) {
    return;
  }

  const ObjectCtor = winRoot.Object || Object;
  const defProp = ObjectCtor.defineProperty;
  const installedSymbol = Symbol.for('chatbot.dialogBridgeInstalled');
  if (winRoot[installedSymbol]) {
    return;
  }
  try {
    defProp(winRoot, installedSymbol, {
      value: true,
      writable: false,
      enumerable: false,
      configurable: false,
    });
  } catch {
    return;
  }

  const fnBind = (winRoot.Function || Function).prototype.bind;
  const Str = winRoot.String || String;
  const toJson = JSON.stringify;
  const parseJson = JSON.parse;
  const MsgEv = winRoot.MessageEvent;
  const addEL = winRoot.addEventListener.bind(winRoot);
  const removeEL = winRoot.removeEventListener.bind(winRoot);
  const dispatch = winRoot.dispatchEvent.bind(winRoot);

  const invokeSyncHost = (
    kind: 'alert' | 'confirm' | 'prompt',
    message: unknown,
    defaultValue?: unknown
  ): { readonly accepted: boolean; readonly value: string | null } => {
    let reply: { readonly accepted?: boolean; readonly value?: string | null } = {
      accepted: kind === 'alert',
      value: null,
    };

    const onResponse = (event: Event): void => {
      event.stopImmediatePropagation?.();
      try {
        const msgEvent = event as MessageEvent<unknown>;
        const raw = typeof msgEvent.data === 'string' ? msgEvent.data : '{}';
        const parsed = parseJson(raw) as {
          readonly accepted?: boolean;
          readonly value?: string | null;
        };
        if (parsed && typeof parsed === 'object') {
          reply = {
            accepted: Boolean(parsed.accepted),
            value: typeof parsed.value === 'string' ? parsed.value : null,
          };
        }
      } catch {
        reply = { accepted: kind === 'alert', value: null };
      }
    };

    addEL(responseEventType, onResponse, { capture: true, once: true });
    try {
      dispatch(
        new MsgEv(requestEventType, {
          data: toJson({
            kind,
            message: message !== undefined ? Str(message) : '',
            defaultValue: defaultValue !== undefined ? Str(defaultValue) : '',
            href:
              typeof winRoot.location?.href === 'string'
                ? winRoot.location.href
                : '',
          }),
        })
      );
    } finally {
      removeEL(responseEventType, onResponse, { capture: true });
    }
    return {
      accepted: Boolean(reply.accepted),
      value: typeof reply.value === 'string' ? reply.value : null,
    };
  };

  const defineDialogFn = (
    name: 'alert' | 'confirm' | 'prompt',
    impl: (...args: unknown[]) => unknown
  ): void => {
    const bound = fnBind.call(impl, null);
    try {
      defProp(bound, 'name', { value: name, configurable: true });
    } catch {
      // Ignore non-configurable name environments.
    }
    defProp(winRoot, name, {
      value: bound,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  };

  defineDialogFn('alert', (message?: unknown) => {
    invokeSyncHost('alert', message);
  });

  defineDialogFn('confirm', (message?: unknown) => {
    return invokeSyncHost('confirm', message).accepted;
  });

  defineDialogFn('prompt', (message?: unknown, defaultValue?: unknown) => {
    const result = invokeSyncHost('prompt', message, defaultValue);
    return result.accepted ? (result.value ?? '') : null;
  });
}

const installedWindows = new WeakSet<object>();

export interface InstallGuestDialogBridgeOptions {
  readonly frame?: GuestDialogBootstrapFrame;
  readonly win?: GuestDialogBootstrapWindow | null;
  readonly sendSyncDialog?: (rawPayload: string) => unknown;
  readonly createResponseEvent?: (type: string, data: string) => Event;
}

function generateBridgeToken(): string {
  const bytes = new Uint8Array(16);
  const webCrypto =
    typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (!webCrypto || typeof webCrypto.getRandomValues !== 'function') {
    throw new Error('Secure crypto.getRandomValues is unavailable');
  }
  webCrypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function installGuestDialogBridge(
  options?: InstallGuestDialogBridgeOptions
): boolean {
  const frame: GuestDialogBootstrapFrame | undefined =
    options?.frame !== undefined ? options.frame : webFrame;
  const win: GuestDialogBootstrapWindow | null =
    options?.win !== undefined
      ? options.win
      : typeof window !== 'undefined'
        ? window
        : null;

  if (
    !frame ||
    typeof frame.executeJavaScript !== 'function' ||
    !win ||
    typeof win.addEventListener !== 'function' ||
    typeof win.dispatchEvent !== 'function' ||
    installedWindows.has(win) ||
    isProtectedIdentityProviderWindow(win)
  ) {
    return false;
  }

  let token: string;
  try {
    token = generateBridgeToken();
  } catch {
    return false;
  }

  installedWindows.add(win);
  const reqType = `__chatbot_dlg_req_${token}`;
  const resType = `__chatbot_dlg_res_${token}`;

  const sendSync =
    options?.sendSyncDialog ??
    ((raw: string) =>
      ipcRenderer.sendSync(IPC_CHANNELS.WEBVIEW_DIALOG_SYNC, raw));
  const createRes =
    options?.createResponseEvent ??
    ((type: string, data: string) => new MessageEvent(type, { data }));

  win.addEventListener(
    reqType,
    (event: Event) => {
      event.stopImmediatePropagation?.();
      const rawData = (event as MessageEvent<unknown>)?.data;
      let reply: { readonly accepted: boolean; readonly value: string | null } =
        { accepted: false, value: null };
      try {
        const result = sendSync(typeof rawData === 'string' ? rawData : '{}');
        if (result && typeof result === 'object') {
          const parsed = result as {
            readonly accepted?: unknown;
            readonly value?: unknown;
          };
          reply = {
            accepted: Boolean(parsed.accepted),
            value: typeof parsed.value === 'string' ? parsed.value : null,
          };
        }
      } catch {
        reply = { accepted: false, value: null };
      }
      win.dispatchEvent(createRes(resType, JSON.stringify(reply)));
    },
    { capture: true }
  );

  try {
    void Promise.resolve(
      frame.executeJavaScript(
        `(${runGuestDialogMainWorldBootstrap.toString()})(typeof window!=='undefined'?window:undefined,${JSON.stringify(reqType)},${JSON.stringify(resType)});`
      )
    ).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

installGuestDialogBridge();
