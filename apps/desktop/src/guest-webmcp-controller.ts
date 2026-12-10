import type {
  DesktopWebViewAgentState,
  DesktopWebViewWebMcpCallResult,
  DesktopWebViewWebMcpListResult,
  DesktopWebViewWebMcpTool,
} from '@chatbot/shared-util-desktop';
import type { WebContents } from 'electron';
import { ensureGuestDebuggerAttached } from './guest-debugger';
import type { TabControlLockManager } from './tab-control-lock';
import { isProtectedAutomationUrl } from './webview-upload-validation';

const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_TOOLS_PER_TAB = 64;
const MAX_TOOLS_CATALOG_BYTES = 256 * 1024;
const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const MAX_CALL_TIMEOUT_MS = 120_000;
const IPV4_LOOPBACK_RE = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasSafeDepth(value: unknown, depth = 1): boolean {
  if (typeof value !== 'object' || value === null) {
    return true;
  }
  if (depth > 32) {
    return false;
  }
  return Object.values(value).every((child) => hasSafeDepth(child, depth + 1));
}

function stripUnsafeText(raw: string): string {
  return Array.from(raw, (ch) => {
    const code = ch.charCodeAt(0);
    if (
      code === 0x0a ||
      code === 0x0d ||
      code === 0x09 ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      return ' ';
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return '';
    }
    return ch;
  }).join('');
}

function scrubSchema(value: unknown): unknown {
  if (typeof value === 'string') {
    return stripUnsafeText(value);
  }
  if (Array.isArray(value)) {
    return value.map(scrubSchema);
  }
  if (isObjectRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .map(([key, val]) => [stripUnsafeText(key), scrubSchema(val)] as const)
        .filter(([key]) => key !== '__proto__')
    );
  }
  return value;
}

function sanitizeDescription(raw: unknown): string {
  const cleaned = typeof raw === 'string' ? stripUnsafeText(raw) : '';
  if (Buffer.byteLength(cleaned, 'utf8') <= 4096) {
    return cleaned;
  }
  return cleaned.slice(0, 2048);
}

export function isSecureWebMcpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || /^about:/i.test(trimmed)) {
    return false;
  }
  try {
    const outer = new URL(trimmed);
    const parsed =
      outer.protocol === 'blob:' ? new URL(outer.pathname) : outer;
    const host = parsed.hostname
      .replace(/^\[|\]$/g, '')
      .replace(/%.*$/, '')
      .toLowerCase();
    const isLoopback =
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '::1' ||
      IPV4_LOOPBACK_RE.test(host);
    return (
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && isLoopback)
    );
  } catch {
    return false;
  }
}

function isGuestOnProtectedSurface(wc: WebContents): boolean {
  const currentUrl = wc.getURL?.() || '';
  if (isProtectedAutomationUrl(currentUrl)) {
    return true;
  }
  const subframes = wc.mainFrame?.framesInSubtree;
  const frames = [
    wc.mainFrame,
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

function parseToolDescriptor(raw: unknown): DesktopWebViewWebMcpTool | null {
  if (!isObjectRecord(raw)) {
    return null;
  }
  const rawName = raw.name;
  if (
    typeof rawName !== 'string' ||
    !rawName.trim() ||
    rawName.length > 128 ||
    stripUnsafeText(rawName) !== rawName
  ) {
    return null;
  }

  const schema = raw.inputSchema;
  if (
    schema !== undefined &&
    (!isObjectRecord(schema) ||
      !hasSafeDepth(schema) ||
      Buffer.byteLength(JSON.stringify(schema), 'utf8') > 16_384)
  ) {
    return null;
  }

  const annotations = isObjectRecord(raw.annotations)
    ? raw.annotations
    : undefined;
  const readOnly =
    typeof annotations?.readOnly === 'boolean'
      ? annotations.readOnly
      : undefined;

  return {
    name: rawName,
    description: sanitizeDescription(raw.description),
    ...(schema
      ? { inputSchema: scrubSchema(schema) as Record<string, unknown> }
      : {}),
    ...(readOnly !== undefined ? { readOnlyHint: readOnly } : {}),
  };
}

export interface GuestWebMcpControllerDeps {
  readonly lockManager?: TabControlLockManager;
  readonly resolveTabKeyByWebContentsId?: (
    webContentsId: number
  ) => string | null;
  readonly setAgentControlled?: (tabKey: string, active: boolean) => void;
  readonly onAgentStateChange?: (state: DesktopWebViewAgentState) => void;
}

interface PendingInvocation {
  readonly callId: string;
  readonly epoch: number;
  readonly resolve: (result: DesktopWebViewWebMcpCallResult) => void;
  readonly onForceRelease?: () => void;
  invocationId?: string;
  settled: boolean;
  cancelRequested: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

interface WebMcpTabRecord {
  readonly wc: WebContents;
  readonly tools: Map<string, DesktopWebViewWebMcpTool>;
  readonly inflight: Map<string, PendingInvocation>;
  readonly byInvocationId: Map<string, PendingInvocation>;
  readonly earlyResponses: Map<string, Record<string, unknown>>;
  tabKey?: string;
  topMainFrameId: string;
  synced: boolean;
  everEnabled: boolean;
  epoch: number;
  awaitingInvoke: number;
  syncPromise?: Promise<DesktopWebViewWebMcpListResult | null>;
  cleanupListeners: () => void;
}

export class GuestWebMcpController {
  private readonly tabs = new Map<number, WebMcpTabRecord>();
  private readonly lockManager?: TabControlLockManager;
  private readonly resolveTabKeyByWebContentsId?: (
    webContentsId: number
  ) => string | null;
  private readonly setAgentControlled?: (tabKey: string, active: boolean) => void;
  private readonly onAgentStateChange?: (state: DesktopWebViewAgentState) => void;
  private nextCallSeq = 1;

  constructor(deps: GuestWebMcpControllerDeps = {}) {
    this.lockManager = deps.lockManager;
    this.resolveTabKeyByWebContentsId = deps.resolveTabKeyByWebContentsId;
    this.setAgentControlled = deps.setAgentControlled;
    this.onAgentStateChange = deps.onAgentStateChange;
  }

  async listTools(wc: WebContents): Promise<DesktopWebViewWebMcpListResult> {
    const ready = await this.ensureReady(wc);
    if ('ok' in ready) {
      return ready;
    }
    return {
      ok: true,
      nativeAvailable: true,
      tools: [...ready.tools.values()],
    };
  }

  async callTool(
    wc: WebContents,
    options: {
      readonly tabKey?: string;
      readonly name: string;
      readonly argsJson: string;
      readonly timeoutMs?: number;
      readonly agentId?: string;
      readonly agentName?: string;
    }
  ): Promise<DesktopWebViewWebMcpCallResult> {
    const resolvedTabKey =
      options.tabKey?.trim() ||
      this.resolveTabKeyByWebContentsId?.(wc.id) ||
      `wc:${wc.id}`;

    let acquiredAgentId: string | null = null;
    let resolvedAgentName = options.agentName?.trim() || undefined;
    if (this.lockManager) {
      const acquired = this.lockManager.acquire({
        tabKey: resolvedTabKey,
        agentId: options.agentId,
        agentName: options.agentName,
      });
      if (!acquired.ok) {
        return {
          ok: false,
          errorCode: acquired.errorCode,
          lockedByAgentId: acquired.lockedByAgentId,
          ...(acquired.lockedByAgentName
            ? { lockedByAgentName: acquired.lockedByAgentName }
            : {}),
          error: acquired.error,
        };
      }
      acquiredAgentId = acquired.lease.agentId;
      resolvedAgentName = acquired.lease.agentName;
    }

    let lockForceReleased = false;
    let agentControlEmitted = false;
    try {
      const ready = await this.ensureReady(wc);
      if ('ok' in ready) {
        if (wc.isDestroyed() && this.lockManager) {
          this.lockManager.forceRelease(resolvedTabKey);
          lockForceReleased = true;
        }
        return {
          ok: false,
          errorCode: ready.errorCode,
          error: ready.error,
        };
      }

      ready.tabKey = resolvedTabKey;

      let parsedArgs: Record<string, unknown> | null = null;
      if (
        typeof options.argsJson === 'string' &&
        Buffer.byteLength(options.argsJson, 'utf8') <= MAX_PAYLOAD_BYTES
      ) {
        try {
          const candidate = JSON.parse(options.argsJson) as unknown;
          if (isObjectRecord(candidate) && hasSafeDepth(candidate)) {
            parsedArgs = candidate;
          }
        } catch {
          parsedArgs = null;
        }
      }

      if (!parsedArgs) {
        return {
          ok: false,
          errorCode: 'INVALID_ARGS',
          error: 'WebMCP tool arguments must be a valid JSON object.',
        };
      }

      if (!ready.tools.has(options.name)) {
        return {
          ok: false,
          errorCode: 'TOOL_NOT_FOUND',
          error: `WebMCP tool "${options.name}" not found on active frame.`,
        };
      }

      const effectiveAgentId =
        acquiredAgentId ?? (options.agentId?.trim() || undefined);
      const effectiveAgentName = resolvedAgentName;
      agentControlEmitted = true;
      this.setAgentControlled?.(resolvedTabKey, true);
      this.onAgentStateChange?.({
        tabKey: resolvedTabKey,
        active: true,
        actionLabel: `WebMCP: ${options.name}`,
        ...(effectiveAgentId ? { agentId: effectiveAgentId } : {}),
        ...(effectiveAgentName ? { agentName: effectiveAgentName } : {}),
      });

      const timeoutMs =
        typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
          ? Math.min(MAX_CALL_TIMEOUT_MS, Math.max(1, Math.trunc(options.timeoutMs)))
          : DEFAULT_CALL_TIMEOUT_MS;

      const callId = `wmc_${this.nextCallSeq++}`;
      return await new Promise<DesktopWebViewWebMcpCallResult>((resolve) => {
        const pending: PendingInvocation = {
          callId,
          epoch: ready.epoch,
          resolve,
          onForceRelease: () => {
            lockForceReleased = true;
          },
          settled: false,
          cancelRequested: false,
        };
        ready.inflight.set(callId, pending);
        pending.timer = setTimeout(() => {
          this.cancelInvocation(ready, pending, 'TIMEOUT', 'WebMCP tool timed out.');
        }, timeoutMs);
        pending.timer.unref?.();

        ready.awaitingInvoke += 1;
        void wc.debugger
          .sendCommand('WebMCP.invokeTool', {
            frameId: ready.topMainFrameId,
            toolName: options.name,
            input: parsedArgs,
          })
          .then(
            (res: unknown) => {
              const invocationId =
                isObjectRecord(res) && typeof res.invocationId === 'string'
                  ? res.invocationId
                  : undefined;
              this.onInvoked(ready, pending, invocationId);
            },
            () => {
              this.onInvoked(ready, pending, undefined);
            }
          );
      });
    } finally {
      if (agentControlEmitted) {
        this.setAgentControlled?.(resolvedTabKey, false);
        this.onAgentStateChange?.({
          tabKey: resolvedTabKey,
          active: false,
        });
      }
      if (this.lockManager && acquiredAgentId && !lockForceReleased) {
        this.lockManager.finish(resolvedTabKey, acquiredAgentId);
      }
    }
  }

  cancelAllForWebContents(webContentsId: number): void {
    const tab = this.tabs.get(webContentsId);
    const tabKey =
      tab?.tabKey || this.resolveTabKeyByWebContentsId?.(webContentsId) || null;
    if (tab) {
      for (const pending of [...tab.inflight.values()]) {
        pending.onForceRelease?.();
        this.cancelInvocation(
          tab,
          pending,
          'USER_TAKEOVER',
          'WebMCP calls cancelled by user takeover.'
        );
      }
      this.resetTab(tab, 'USER_TAKEOVER', 'WebMCP calls cancelled by user takeover.');
    }
    if (tabKey) {
      this.lockManager?.forceRelease(tabKey);
    }
  }

  dispose(): void {
    for (const tab of [...this.tabs.values()]) {
      const tabKey =
        tab.tabKey || this.resolveTabKeyByWebContentsId?.(tab.wc.id) || null;
      for (const pending of [...tab.inflight.values()]) {
        pending.onForceRelease?.();
        this.cancelInvocation(tab, pending, 'DISPOSED', 'Browser session closed.');
      }
      this.resetTab(tab, 'DISPOSED', 'Browser session closed.');
      if (tabKey) {
        this.lockManager?.forceRelease(tabKey);
      }
      tab.cleanupListeners();
    }
    this.tabs.clear();
  }

  private gateUrlPolicy(wc: WebContents): DesktopWebViewWebMcpListResult | null {
    if (wc.isDestroyed()) {
      return {
        ok: false,
        nativeAvailable: false,
        tools: [],
        errorCode: 'GUEST_UNAVAILABLE',
        error: 'Guest WebContents is unavailable.',
      };
    }

    const url = wc.getURL?.() || '';
    if (!url || /^about:/i.test(url)) {
      return { ok: true, nativeAvailable: false, tools: [] };
    }
    if (!isSecureWebMcpUrl(url)) {
      return {
        ok: false,
        nativeAvailable: false,
        tools: [],
        errorCode: 'INSECURE_CONTEXT',
        error: 'WebMCP only runs on https:// or localhost URLs.',
      };
    }
    if (isGuestOnProtectedSurface(wc)) {
      return {
        ok: false,
        nativeAvailable: false,
        tools: [],
        errorCode: 'IDP_OR_PAYMENT_BLOCKED',
        error: 'WebMCP is blocked on identity provider and payment pages.',
      };
    }
    return null;
  }

  private async ensureReady(
    wc: WebContents
  ): Promise<WebMcpTabRecord | DesktopWebViewWebMcpListResult> {
    const preGate = this.gateUrlPolicy(wc);
    if (preGate) {
      return preGate;
    }

    const tab = this.getOrCreateTab(wc);
    if (!tab.synced) {
      tab.syncPromise ??= this.syncTab(tab).finally(() => {
        tab.syncPromise = undefined;
      });
      const syncErr = await tab.syncPromise;
      if (syncErr) {
        return syncErr;
      }
    }

    const postGate = this.gateUrlPolicy(wc);
    if (postGate) {
      return postGate;
    }

    return tab;
  }

  private getOrCreateTab(wc: WebContents): WebMcpTabRecord {
    const existing = this.tabs.get(wc.id);
    if (existing && existing.wc === wc) {
      return existing;
    }

    if (existing) {
      existing.cleanupListeners();
      this.tabs.delete(wc.id);
    }

    const tab: WebMcpTabRecord = {
      wc,
      tools: new Map(),
      inflight: new Map(),
      byInvocationId: new Map(),
      earlyResponses: new Map(),
      topMainFrameId: '',
      synced: false,
      everEnabled: false,
      epoch: 1,
      awaitingInvoke: 0,
      cleanupListeners: () => undefined,
    };

    const onDidNavigate = (): void => {
      this.resetTab(tab, 'NAVIGATED', 'Page navigated during WebMCP call.');
    };
    const onRenderProcessGone = (): void => {
      this.resetTab(tab, 'GUEST_EXITED', 'Guest process exited.');
    };
    const onDestroyed = (): void => {
      const tabKey =
        tab.tabKey || this.resolveTabKeyByWebContentsId?.(wc.id) || null;
      for (const pending of [...tab.inflight.values()]) {
        pending.onForceRelease?.();
      }
      this.resetTab(tab, 'GUEST_DESTROYED', 'Guest WebContents destroyed.');
      if (tabKey) {
        this.lockManager?.forceRelease(tabKey);
      }
      tab.cleanupListeners();
      if (this.tabs.get(wc.id) === tab) {
        this.tabs.delete(wc.id);
      }
    };

    wc.on('did-navigate', onDidNavigate);
    wc.on('render-process-gone', onRenderProcessGone);
    wc.once('destroyed', onDestroyed);

    const dbg = wc.debugger;
    const onDebuggerDetach = (): void => {
      tab.everEnabled = false;
      this.resetTab(tab, 'DETACHED', 'Guest debugger detached.');
    };
    const onDebuggerMessage = (
      _event: Electron.Event,
      method: string,
      params: unknown
    ): void => {
      this.onDebuggerMessage(tab, method, params);
    };

    if (dbg && typeof dbg.on === 'function') {
      dbg.on('detach', onDebuggerDetach);
      dbg.on('message', onDebuggerMessage);
    }

    tab.cleanupListeners = () => {
      if (!wc.isDestroyed() && typeof wc.removeListener === 'function') {
        wc.removeListener('did-navigate', onDidNavigate);
        wc.removeListener('render-process-gone', onRenderProcessGone);
        wc.removeListener('destroyed', onDestroyed);
      }
      if (dbg && typeof dbg.removeListener === 'function') {
        dbg.removeListener('detach', onDebuggerDetach);
        dbg.removeListener('message', onDebuggerMessage);
      }
    };

    this.tabs.set(wc.id, tab);
    return tab;
  }

  private async syncTab(
    tab: WebMcpTabRecord
  ): Promise<DesktopWebViewWebMcpListResult | null> {
    const dbg = tab.wc.debugger;
    if (!ensureGuestDebuggerAttached(dbg)) {
      return {
        ok: false,
        nativeAvailable: false,
        tools: [],
        errorCode: 'DEBUGGER_UNAVAILABLE',
        error: 'Unable to attach guest debugger for WebMCP.',
      };
    }

    try {
      tab.tools.clear();
      const frameTreeRes = (await dbg.sendCommand('Page.getFrameTree')) as {
        readonly frameTree?: {
          readonly frame?: { readonly id?: string };
        };
      };
      const mainFrameId = frameTreeRes?.frameTree?.frame?.id ?? '';
      tab.topMainFrameId = mainFrameId;
      if (!mainFrameId) {
        return {
          ok: true,
          nativeAvailable: false,
          tools: [],
        };
      }

      if (tab.everEnabled) {
        await dbg.sendCommand('WebMCP.disable').catch(() => undefined);
      }
      await dbg.sendCommand('WebMCP.enable');
      tab.everEnabled = true;
      tab.synced = true;
      return null;
    } catch {
      return {
        ok: true,
        nativeAvailable: false,
        tools: [],
      };
    }
  }

  private onDebuggerMessage(
    tab: WebMcpTabRecord,
    method: string,
    params: unknown
  ): void {
    const payload = isObjectRecord(params) ? params : {};

    if (
      method === 'WebMCP.toolResponded' &&
      typeof payload.invocationId === 'string'
    ) {
      const inv = tab.byInvocationId.get(payload.invocationId);
      if (inv) {
        this.settleInvocation(tab, inv, this.toCallResult(payload));
      } else if (tab.awaitingInvoke > 0) {
        tab.earlyResponses.set(payload.invocationId, payload);
      }
      return;
    }

    if (method !== 'WebMCP.toolsAdded' && method !== 'WebMCP.toolsRemoved') {
      return;
    }

    const rawTools = Array.isArray(payload.tools) ? payload.tools : [];
    for (const rawTool of rawTools) {
      if (!isObjectRecord(rawTool)) {
        continue;
      }
      if (!tab.topMainFrameId || rawTool.frameId !== tab.topMainFrameId) {
        continue;
      }
      if (method === 'WebMCP.toolsRemoved') {
        if (typeof rawTool.name === 'string') {
          tab.tools.delete(rawTool.name);
        }
        continue;
      }
      const parsed = parseToolDescriptor(rawTool);
      if (
        !parsed ||
        (!tab.tools.has(parsed.name) && tab.tools.size >= MAX_TOOLS_PER_TAB)
      ) {
        continue;
      }
      const candidateList = [
        ...new Map(tab.tools).set(parsed.name, parsed).values(),
      ];
      if (
        Buffer.byteLength(JSON.stringify(candidateList), 'utf8') <=
        MAX_TOOLS_CATALOG_BYTES
      ) {
        tab.tools.set(parsed.name, parsed);
      }
    }
  }

  private toCallResult(
    payload: Record<string, unknown>
  ): DesktopWebViewWebMcpCallResult {
    if (payload.status === 'Canceled') {
      return {
        ok: false,
        errorCode: 'CANCELLED',
        error: 'WebMCP invocation cancelled.',
      };
    }
    if (payload.status !== 'Completed') {
      const msg =
        typeof payload.errorText === 'string' && payload.errorText
          ? payload.errorText.slice(0, 1024)
          : 'WebMCP tool execution failed.';
      return {
        ok: false,
        errorCode: 'TOOL_EXECUTION_ERROR',
        error: msg,
      };
    }
    const json = JSON.stringify(payload.output ?? null);
    if (Buffer.byteLength(json, 'utf8') > MAX_PAYLOAD_BYTES) {
      return {
        ok: false,
        errorCode: 'INVALID_RESULT',
        error: 'WebMCP result exceeds 64 KiB limit.',
      };
    }
    return { ok: true, resultJson: json };
  }

  private onInvoked(
    tab: WebMcpTabRecord,
    pending: PendingInvocation,
    invocationId: string | undefined
  ): void {
    if (typeof invocationId !== 'string') {
      this.settleInvocation(tab, pending, {
        ok: false,
        errorCode: 'TOOL_EXECUTION_ERROR',
        error: 'WebMCP invocation failed.',
      });
    } else if (pending.settled || pending.epoch !== tab.epoch) {
      tab.earlyResponses.delete(invocationId);
      if (pending.cancelRequested && tab.wc.debugger?.isAttached?.()) {
        void tab.wc.debugger
          .sendCommand('WebMCP.cancelInvocation', { invocationId })
          .catch(() => undefined);
      }
    } else {
      pending.invocationId = invocationId;
      tab.byInvocationId.set(invocationId, pending);
      const early = tab.earlyResponses.get(invocationId);
      if (early) {
        tab.earlyResponses.delete(invocationId);
        this.settleInvocation(tab, pending, this.toCallResult(early));
      }
    }

    tab.awaitingInvoke = Math.max(0, tab.awaitingInvoke - 1);
    if (tab.awaitingInvoke === 0) {
      tab.earlyResponses.clear();
    }
  }

  private cancelInvocation(
    tab: WebMcpTabRecord,
    pending: PendingInvocation,
    errorCode: string,
    error: string
  ): void {
    if (pending.settled) {
      return;
    }
    pending.cancelRequested = true;
    if (pending.invocationId && tab.wc.debugger?.isAttached?.()) {
      void tab.wc.debugger
        .sendCommand('WebMCP.cancelInvocation', {
          invocationId: pending.invocationId,
        })
        .catch(() => undefined);
    }
    this.settleInvocation(tab, pending, { ok: false, errorCode, error });
  }

  private settleInvocation(
    tab: WebMcpTabRecord,
    pending: PendingInvocation,
    result: DesktopWebViewWebMcpCallResult
  ): void {
    if (pending.settled) {
      return;
    }
    pending.settled = true;
    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = undefined;
    }
    tab.inflight.delete(pending.callId);
    if (pending.invocationId) {
      tab.byInvocationId.delete(pending.invocationId);
    }
    pending.resolve(result);
  }

  private resetTab(
    tab: WebMcpTabRecord,
    errorCode: string,
    error: string
  ): void {
    tab.epoch += 1;
    tab.synced = false;
    tab.tools.clear();
    tab.topMainFrameId = '';
    tab.earlyResponses.clear();
    for (const pending of [...tab.inflight.values()]) {
      this.settleInvocation(tab, pending, { ok: false, errorCode, error });
    }
  }
}
