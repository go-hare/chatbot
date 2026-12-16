import type {
  DesktopWebViewAgentActionRequest,
  DesktopWebViewAgentActionResult,
  DesktopWebViewAgentState,
  DesktopWebViewInteractiveElement,
} from '@chatbot/shared-util-desktop';
import type { WebContents, WebContentsView } from 'electron';
import { ensureGuestDebuggerAttached } from './guest-debugger';
import type { GuestWebMcpController } from './guest-webmcp-controller';
import { TabControlLockManager } from './tab-control-lock';
import { isProtectedAutomationUrl } from './webview-upload-validation';

export const DEFAULT_CDP_TIMEOUT_MS = 15_000;
export const DEFAULT_CONTROL_HOLD_MS = 4_000;

export const DOM_SNAPSHOT_SCRIPT = `(() => {
  const MAX_ELEMENTS = 80;
  const MAX_TEXT = 6000;
  const escapeCss = (id) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id.replace(/[^a-zA-Z0-9_-]/g, ''));
  const selectorFor = (el) => {
    if (el.id) return '#' + escapeCss(el.id);
    const nameAttr = el.getAttribute('name');
    if (nameAttr) return el.tagName.toLowerCase() + '[name="' + nameAttr.replace(/"/g, '\\\\"') + '"]';
    const testId = el.getAttribute('data-testid');
    if (testId) return '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 4) {
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((s) => s.tagName === cur.tagName);
        if (siblings.length > 1) {
          part += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
        }
      }
      parts.unshift(part);
      cur = parent;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  };
  const candidates = Array.from(
    document.querySelectorAll('a[href], button, input, textarea, select, [role="button"], [role="link"], [role="tab"]')
  );
  const elements = [];
  for (const el of candidates) {
    if (elements.length >= MAX_ELEMENTS) break;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) continue;
    const label = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('value') || '').trim().replace(/\\s+/g, ' ').slice(0, 120);
    elements.push({
      index: elements.length + 1,
      tag: el.tagName.toLowerCase(),
      role: (el.getAttribute('role') || el.tagName.toLowerCase()).toLowerCase(),
      label,
      selector: selectorFor(el),
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    });
  }
  const textSnapshot = (document.body?.innerText || '').trim().slice(0, MAX_TEXT);
  return { url: location.href, title: document.title, textSnapshot, elements };
})()`;

interface RuntimeEvaluateResponse<T> {
  readonly result?: { readonly value?: T };
  readonly exceptionDetails?: {
    readonly text?: string;
    readonly exception?: { readonly description?: string };
  };
}

function throwIfRuntimeException(
  res: RuntimeEvaluateResponse<unknown> | undefined,
  context: string
): void {
  if (!res?.exceptionDetails) {
    return;
  }
  const detail =
    res.exceptionDetails.exception?.description ||
    res.exceptionDetails.text ||
    'Unknown script error';
  throw new Error(`${context}: ${detail}`);
}

function isGuestOnProtectedSurface(
  wc: WebContents,
  fallbackUrl?: string
): boolean {
  const currentUrl = wc.getURL?.() || fallbackUrl || '';
  if (currentUrl && isProtectedAutomationUrl(currentUrl)) {
    return true;
  }
  const mainFrame = wc.mainFrame;
  const subframes = mainFrame?.framesInSubtree;
  const frames = [
    ...(mainFrame ? [mainFrame] : []),
    ...(Array.isArray(subframes) ? subframes : []),
  ];
  return frames.some(
    (frame) =>
      frame &&
      !frame.isDestroyed?.() &&
      (isProtectedAutomationUrl(frame.url || '') ||
        isProtectedAutomationUrl(frame.origin || ''))
  );
}

const SPECIAL_KEY_CODES: Readonly<
  Record<string, { readonly key: string; readonly code: string; readonly vk: number; readonly text?: string }>
> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
};

export interface SidebarAgentTargetLookup {
  readonly view: WebContentsView;
  readonly visible: boolean;
  readonly url: string;
}

export interface SidebarBrowserAgentDriverDeps {
  readonly getTargetByTabKey: (
    tabKey: string
  ) => SidebarAgentTargetLookup | null;
  readonly navigateTab: (tabKey: string, url: string) => Promise<void>;
  readonly setAgentControlled: (tabKey: string, active: boolean) => void;
  readonly onAgentStateChange: (state: DesktopWebViewAgentState) => void;
  readonly webMcpController?: GuestWebMcpController;
  readonly lockManager?: TabControlLockManager;
  readonly cdpTimeoutMs?: number;
  readonly controlHoldMs?: number;
}

function normalizeModifiers(modifiers: number | undefined): number {
  return typeof modifiers === 'number' && Number.isFinite(modifiers)
    ? Math.max(0, Math.min(15, Math.trunc(modifiers)))
    : 0;
}

function actionCaption(req: DesktopWebViewAgentActionRequest): string {
  switch (req.kind) {
    case 'navigate':
      return `打开页面 ${req.url ?? ''}`.trim();
    case 'snapshot':
      return '读取页面结构与可交互元素';
    case 'click':
      return req.selector
        ? `点击元素 ${req.selector}`
        : `点击坐标 (${req.x ?? 0}, ${req.y ?? 0})`;
    case 'type':
      return '输入文本内容';
    case 'press-key':
      return `按键 ${req.key ?? ''}`.trim();
    case 'scroll':
      return '滚动页面视口';
    case 'capture':
      return '截取当前页面画面';
  }
}

export class SidebarBrowserAgentDriver {
  private readonly deps: SidebarBrowserAgentDriverDeps;
  private readonly lockManager: TabControlLockManager;
  private readonly ownsLockManager: boolean;
  private readonly cdpTimeoutMs: number;
  private readonly controlHoldMs: number;
  private readonly abortEpochByTabKey = new Map<string, number>();
  private readonly controlHoldTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly activeActionCount = new Map<string, number>();
  private readonly controlledTabs = new Set<string>();
  private readonly attachedDebuggers = new Set<WebContents['debugger']>();

  constructor(deps: SidebarBrowserAgentDriverDeps) {
    this.deps = deps;
    this.ownsLockManager = !deps.lockManager;
    this.lockManager = deps.lockManager ?? new TabControlLockManager();
    this.cdpTimeoutMs =
      typeof deps.cdpTimeoutMs === 'number' &&
      Number.isFinite(deps.cdpTimeoutMs) &&
      deps.cdpTimeoutMs > 0
        ? deps.cdpTimeoutMs
        : DEFAULT_CDP_TIMEOUT_MS;
    this.controlHoldMs =
      typeof deps.controlHoldMs === 'number' &&
      Number.isFinite(deps.controlHoldMs) &&
      deps.controlHoldMs >= 0
        ? deps.controlHoldMs
        : DEFAULT_CONTROL_HOLD_MS;
  }

  execute(
    request: DesktopWebViewAgentActionRequest
  ): Promise<DesktopWebViewAgentActionResult> {
    const { tabKey } = request;
    const acquired = this.lockManager.acquire({
      tabKey,
      agentId: request.agentId,
      agentName: request.agentName,
    });
    if (!acquired.ok) {
      return Promise.resolve({
        ok: false,
        tabKey,
        errorCode: acquired.errorCode,
        lockedByAgentId: acquired.lockedByAgentId,
        ...(acquired.lockedByAgentName
          ? { lockedByAgentName: acquired.lockedByAgentName }
          : {}),
        error: acquired.error,
      });
    }

    const startEpoch = this.abortEpochByTabKey.get(tabKey) ?? 0;
    return this.runLocked(
      request,
      startEpoch,
      acquired.lease.agentId,
      acquired.lease.agentName
    );
  }

  releaseControl(tabKey: string, agentId?: string): void {
    const released = this.lockManager.release(tabKey, agentId);
    if (!released) {
      return;
    }
    this.clearControlHoldTimer(tabKey);
    if ((this.activeActionCount.get(tabKey) ?? 0) === 0) {
      this.releaseControlImmediately(tabKey);
    }
  }

  takeOverControl(tabKey: string): void {
    const nextEpoch = (this.abortEpochByTabKey.get(tabKey) ?? 0) + 1;
    this.abortEpochByTabKey.set(tabKey, nextEpoch);

    this.lockManager.forceRelease(tabKey);
    this.clearControlHoldTimer(tabKey);
    this.controlledTabs.delete(tabKey);

    const target = this.deps.getTargetByTabKey(tabKey);
    if (target && !target.view.webContents.isDestroyed()) {
      this.deps.webMcpController?.cancelAllForWebContents(
        target.view.webContents.id
      );
    }

    this.deps.setAgentControlled(tabKey, false);
    this.deps.onAgentStateChange({ tabKey, active: false });
  }

  dispose(): void {
    const allTabs = new Set<string>([
      ...this.activeActionCount.keys(),
      ...this.controlHoldTimers.keys(),
      ...this.controlledTabs.values(),
    ]);
    for (const tabKey of allTabs) {
      this.takeOverControl(tabKey);
    }
    for (const dbg of this.attachedDebuggers) {
      this.safeDetachDebugger(dbg);
    }
    this.attachedDebuggers.clear();
    if (this.ownsLockManager) {
      this.lockManager.dispose();
    }
    this.controlHoldTimers.clear();
    this.activeActionCount.clear();
    this.controlledTabs.clear();
  }

  private safeDetachDebugger(dbg: WebContents['debugger'] | undefined): void {
    if (!dbg || typeof dbg.detach !== 'function') {
      return;
    }
    try {
      if (typeof dbg.isAttached !== 'function' || dbg.isAttached()) {
        dbg.detach();
      }
    } catch {
      // Ignore errors if debugger or WebContents is already destroyed/detached.
    }
  }

  private clearControlHoldTimer(tabKey: string): void {
    const existing = this.controlHoldTimers.get(tabKey);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.controlHoldTimers.delete(tabKey);
    }
  }

  private releaseControlImmediately(tabKey: string): void {
    this.clearControlHoldTimer(tabKey);
    this.controlledTabs.delete(tabKey);
    this.deps.setAgentControlled(tabKey, false);
    this.deps.onAgentStateChange({ tabKey, active: false });
  }

  private scheduleControlRelease(tabKey: string): void {
    this.clearControlHoldTimer(tabKey);
    if (this.controlHoldMs <= 0) {
      this.releaseControlImmediately(tabKey);
      return;
    }
    const timer = setTimeout(() => {
      if (this.controlHoldTimers.get(tabKey) === timer) {
        this.controlHoldTimers.delete(tabKey);
      }
      if ((this.activeActionCount.get(tabKey) ?? 0) === 0) {
        this.releaseControlImmediately(tabKey);
      }
    }, this.controlHoldMs);
    timer.unref?.();
    this.controlHoldTimers.set(tabKey, timer);
  }

  private cancelledResult(tabKey: string): DesktopWebViewAgentActionResult {
    return {
      ok: false,
      tabKey,
      errorCode: 'USER_TAKEOVER',
      error: 'Action aborted by user takeover.',
    };
  }

  private async runLocked(
    request: DesktopWebViewAgentActionRequest,
    startEpoch: number,
    leaseAgentId: string,
    leaseAgentName?: string
  ): Promise<DesktopWebViewAgentActionResult> {
    const { tabKey } = request;
    const isCancelled = (): boolean =>
      (this.abortEpochByTabKey.get(tabKey) ?? 0) !== startEpoch;

    if (isCancelled()) {
      return {
        ok: false,
        tabKey,
        errorCode: 'USER_TAKEOVER',
        error: 'Action aborted because the user reclaimed control.',
      };
    }

    const target = this.deps.getTargetByTabKey(tabKey);
    if (!target || target.view.webContents.isDestroyed()) {
      this.lockManager.release(tabKey, leaseAgentId);
      return {
        ok: false,
        tabKey,
        errorCode: 'TAB_NOT_FOUND',
        error: `Sidebar browser tab "${tabKey}" is unavailable.`,
      };
    }

    const wc = target.view.webContents;
    if (
      isGuestOnProtectedSurface(wc, target.url) ||
      (request.kind === 'navigate' &&
        request.url &&
        isProtectedAutomationUrl(request.url))
    ) {
      this.lockManager.finish(tabKey, leaseAgentId);
      return {
        ok: false,
        tabKey,
        errorCode: 'PROTECTED_ORIGIN_BLOCKED',
        error:
          'Agent automation is blocked on protected identity provider and payment pages.',
      };
    }

    const agentIdentity = {
      agentId: leaseAgentId,
      ...(leaseAgentName ? { agentName: leaseAgentName } : {}),
    };

    this.clearControlHoldTimer(tabKey);
    this.activeActionCount.set(
      tabKey,
      (this.activeActionCount.get(tabKey) ?? 0) + 1
    );
    this.controlledTabs.add(tabKey);
    this.deps.setAgentControlled(tabKey, true);
    this.deps.onAgentStateChange({
      tabKey,
      active: true,
      ...agentIdentity,
      actionLabel: actionCaption(request),
    });

    try {
      if (request.kind === 'navigate') {
        if (!request.url?.trim()) {
          return {
            ok: false,
            tabKey,
            errorCode: 'INVALID_ARGS',
            error: 'navigate requires a non-empty url.',
          };
        }
        await this.deps.navigateTab(tabKey, request.url.trim());
        if (isCancelled()) {
          return this.cancelledResult(tabKey);
        }
        return {
          ok: true,
          tabKey,
          url: wc.getURL?.() || request.url.trim(),
          title: wc.getTitle?.() || '',
        };
      }

      if (request.kind === 'capture') {
        const pngBase64 = await this.capturePngBase64(target.view);
        if (isCancelled()) {
          return this.cancelledResult(tabKey);
        }
        return {
          ok: true,
          tabKey,
          url: wc.getURL?.() || '',
          title: wc.getTitle?.() || '',
          screenshotBase64: pngBase64,
        };
      }

      const dbg = wc.debugger;
      if (!ensureGuestDebuggerAttached(dbg)) {
        return {
          ok: false,
          tabKey,
          errorCode: 'DEBUGGER_UNAVAILABLE',
          error: 'Failed to attach guest CDP debugger.',
        };
      }
      this.attachedDebuggers.add(dbg);

      switch (request.kind) {
        case 'snapshot': {
          const snap = await this.evaluateSnapshot(wc);
          if (isCancelled()) {
            return this.cancelledResult(tabKey);
          }
          const screenshotBase64 = request.includeScreenshot
            ? await this.capturePngBase64(target.view)
            : undefined;
          if (isCancelled()) {
            return this.cancelledResult(tabKey);
          }
          return {
            ok: true,
            tabKey,
            url: snap.url,
            title: snap.title,
            textSnapshot: snap.textSnapshot,
            elements: snap.elements,
            ...(screenshotBase64 ? { screenshotBase64 } : {}),
          };
        }

        case 'click': {
          const point = request.selector
            ? await this.resolveSelectorCenter(wc, request.selector)
            : typeof request.x === 'number' && typeof request.y === 'number'
              ? { x: Math.round(request.x), y: Math.round(request.y) }
              : null;

          if (isCancelled()) {
            return this.cancelledResult(tabKey);
          }

          if (!point) {
            return {
              ok: false,
              tabKey,
              errorCode: 'TARGET_NOT_FOUND',
              error: request.selector
                ? `Element matching "${request.selector}" was not found or visible.`
                : 'click requires selector or (x, y) coordinates.',
            };
          }

          this.deps.onAgentStateChange({
            tabKey,
            active: true,
            ...agentIdentity,
            actionLabel: actionCaption(request),
            cursorX: point.x,
            cursorY: point.y,
            cursorAction: 'click',
          });

          await this.sendCdpCommand(dbg, 'Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: point.x,
            y: point.y,
          });
          if (isCancelled()) {
            return this.cancelledResult(tabKey);
          }
          await this.sendCdpCommand(dbg, 'Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: point.x,
            y: point.y,
            button: 'left',
            clickCount: 1,
          });
          if (isCancelled()) {
            return this.cancelledResult(tabKey);
          }
          await this.sendCdpCommand(dbg, 'Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: point.x,
            y: point.y,
            button: 'left',
            clickCount: 1,
          });
          if (isCancelled()) {
            return this.cancelledResult(tabKey);
          }
          return {
            ok: true,
            tabKey,
            url: wc.getURL?.() || '',
            title: wc.getTitle?.() || '',
          };
        }

        case 'type': {
          const text = typeof request.text === 'string' ? request.text : '';
          if (request.selector) {
            const point = await this.resolveSelectorCenter(wc, request.selector);
            if (isCancelled()) {
              return this.cancelledResult(tabKey);
            }
            if (!point) {
              return {
                ok: false,
                tabKey,
                errorCode: 'TARGET_NOT_FOUND',
                error: `Input element "${request.selector}" was not found or visible.`,
              };
            }
            this.deps.onAgentStateChange({
              tabKey,
              active: true,
              ...agentIdentity,
              actionLabel: actionCaption(request),
              cursorX: point.x,
              cursorY: point.y,
              cursorAction: 'type',
            });
            await this.sendCdpCommand(dbg, 'Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: point.x,
              y: point.y,
              button: 'left',
              clickCount: 1,
            });
            if (isCancelled()) {
              return this.cancelledResult(tabKey);
            }
            await this.sendCdpCommand(dbg, 'Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: point.x,
              y: point.y,
              button: 'left',
              clickCount: 1,
            });
            if (isCancelled()) {
              return this.cancelledResult(tabKey);
            }
          }

          if (request.clearFirst) {
            const selectMod = process.platform === 'darwin' ? 4 : 2;
            await this.sendCdpCommand(dbg, 'Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: 'a',
              code: 'KeyA',
              windowsVirtualKeyCode: 65,
              modifiers: selectMod,
              ...(process.platform === 'darwin'
                ? { commands: ['selectAll'] }
                : {}),
            });
            await this.sendCdpCommand(dbg, 'Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: 'a',
              code: 'KeyA',
              windowsVirtualKeyCode: 65,
              modifiers: selectMod,
            });
            if (isCancelled()) {
              return this.cancelledResult(tabKey);
            }
            await this.sendCdpCommand(dbg, 'Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: 'Backspace',
              code: 'Backspace',
              windowsVirtualKeyCode: 8,
            });
            await this.sendCdpCommand(dbg, 'Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: 'Backspace',
              code: 'Backspace',
              windowsVirtualKeyCode: 8,
            });
            if (isCancelled()) {
              return this.cancelledResult(tabKey);
            }
          }

          await this.sendCdpCommand(dbg, 'Input.insertText', { text });
          if (isCancelled()) {
            return this.cancelledResult(tabKey);
          }
          return {
            ok: true,
            tabKey,
            url: wc.getURL?.() || '',
            title: wc.getTitle?.() || '',
          };
        }

        case 'press-key': {
          const rawKey = request.key?.trim() || '';
          if (!rawKey) {
            return {
              ok: false,
              tabKey,
              errorCode: 'INVALID_ARGS',
              error: 'press-key requires key.',
            };
          }
          const special = SPECIAL_KEY_CODES[rawKey];
          const modifiers = normalizeModifiers(request.modifiers);
          const key = special?.key ?? rawKey;
          const code =
            special?.code ??
            (/^[a-zA-Z]$/.test(rawKey)
              ? `Key${rawKey.toUpperCase()}`
              : rawKey);
          const vk = special?.vk ?? rawKey.toUpperCase().charCodeAt(0);
          await this.sendCdpCommand(dbg, 'Input.dispatchKeyEvent', {
            type: 'keyDown',
            key,
            code,
            windowsVirtualKeyCode: vk,
            modifiers,
            ...(special?.text ? { text: special.text } : {}),
          });
          await this.sendCdpCommand(dbg, 'Input.dispatchKeyEvent', {
            type: 'keyUp',
            key,
            code,
            windowsVirtualKeyCode: vk,
            modifiers,
          });
          if (isCancelled()) {
            return this.cancelledResult(tabKey);
          }
          return { ok: true, tabKey };
        }

        case 'scroll': {
          const x = Math.round(request.x ?? 200);
          const y = Math.round(request.y ?? 200);
          const deltaX = Math.round(request.deltaX ?? 0);
          const deltaY = Math.round(request.deltaY ?? 360);
          if (isCancelled()) {
            return this.cancelledResult(tabKey);
          }
          this.deps.onAgentStateChange({
            tabKey,
            active: true,
            ...agentIdentity,
            actionLabel: actionCaption(request),
            cursorX: x,
            cursorY: y,
            cursorAction: 'scroll',
          });
          await this.sendCdpCommand(dbg, 'Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x,
            y,
            deltaX,
            deltaY,
          });
          if (isCancelled()) {
            return this.cancelledResult(tabKey);
          }
          return { ok: true, tabKey };
        }

        default: {
          return {
            ok: false,
            tabKey,
            errorCode: 'UNSUPPORTED_ACTION',
            error: 'Unsupported sidebar browser action.',
          };
        }
      }
    } catch (error) {
      return {
        ok: false,
        tabKey,
        errorCode: 'EXECUTION_FAILED',
        error:
          error instanceof Error
            ? error.message
            : 'Sidebar browser action failed.',
      };
    } finally {
      const remaining = Math.max(
        0,
        (this.activeActionCount.get(tabKey) ?? 1) - 1
      );
      if (remaining === 0) {
        this.activeActionCount.delete(tabKey);
      } else {
        this.activeActionCount.set(tabKey, remaining);
      }

      if (isCancelled()) {
        if (remaining === 0 && this.controlledTabs.has(tabKey)) {
          this.releaseControlImmediately(tabKey);
        }
      } else {
        this.lockManager.finish(tabKey, leaseAgentId);
        this.scheduleControlRelease(tabKey);
      }
    }
  }

  private sendCdpCommand<T = unknown>(
    dbg: WebContents['debugger'],
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    const timeoutMs = this.cdpTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        this.safeDetachDebugger(dbg);
        this.attachedDebuggers.delete(dbg);
        reject(
          new Error(`CDP command "${method}" timed out after ${timeoutMs}ms.`)
        );
      }, timeoutMs);
      timer.unref?.();

      const invocation =
        params !== undefined
          ? dbg.sendCommand(method, params)
          : dbg.sendCommand(method);

      Promise.resolve(invocation).then(
        (result) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve(result as T);
        },
        (error: unknown) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      );
    });
  }

  private async capturePngBase64(view: WebContentsView): Promise<string> {
    const img = await view.webContents.capturePage();
    return img.toPNG().toString('base64');
  }

  private async evaluateSnapshot(wc: WebContents): Promise<{
    readonly url: string;
    readonly title: string;
    readonly textSnapshot: string;
    readonly elements: readonly DesktopWebViewInteractiveElement[];
  }> {
    const res = await this.sendCdpCommand<
      RuntimeEvaluateResponse<{
        readonly url?: string;
        readonly title?: string;
        readonly textSnapshot?: string;
        readonly elements?: readonly DesktopWebViewInteractiveElement[];
      }>
    >(wc.debugger, 'Runtime.evaluate', {
      expression: DOM_SNAPSHOT_SCRIPT,
      returnByValue: true,
    });

    throwIfRuntimeException(res, 'Snapshot script evaluation failed');

    const val = res?.result?.value;
    return {
      url: val?.url ?? wc.getURL?.() ?? '',
      title: val?.title ?? wc.getTitle?.() ?? '',
      textSnapshot: val?.textSnapshot ?? '',
      elements: Array.isArray(val?.elements) ? val.elements : [],
    };
  }

  private async resolveSelectorCenter(
    wc: WebContents,
    selector: string
  ): Promise<{ readonly x: number; readonly y: number } | null> {
    const expr = `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`;
    const res = await this.sendCdpCommand<
      RuntimeEvaluateResponse<{ readonly x: number; readonly y: number } | null>
    >(wc.debugger, 'Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
    });

    throwIfRuntimeException(res, 'Selector resolution failed');

    const val = res?.result?.value;
    if (
      !val ||
      typeof val.x !== 'number' ||
      typeof val.y !== 'number'
    ) {
      return null;
    }
    return { x: val.x, y: val.y };
  }
}
