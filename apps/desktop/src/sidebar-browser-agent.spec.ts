import http from 'node:http';
import type { WebContentsView } from 'electron';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { startSidebarAgentBridgeServer } from './sidebar-agent-bridge-server';
import {
  DOM_SNAPSHOT_SCRIPT,
  SidebarBrowserAgentDriver,
} from './sidebar-browser-agent';

function createMockDriverTarget(
  url = 'https://app.example.test/dashboard',
  subframeUrls: readonly string[] = []
) {
  const sendCommand = vi.fn<
    (method: string, params?: Record<string, unknown>) => Promise<unknown>
  >(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Runtime.evaluate') {
        const expr = String(params?.expression ?? '');
        if (expr.includes('DOM_SNAPSHOT_SCRIPT') || expr.includes('querySelectorAll')) {
          return {
            result: {
              value: {
                url,
                title: 'Example Dashboard',
                textSnapshot: 'Welcome back',
                elements: [
                  {
                    index: 1,
                    tag: 'button',
                    role: 'button',
                    label: 'Submit',
                    selector: '#submit-btn',
                    x: 120,
                    y: 240,
                    width: 80,
                    height: 32,
                  },
                ],
              },
            },
          };
        }
        return { result: { value: { x: 120, y: 240 } } };
      }
      return undefined;
    }
  );

  const dbg = Object.assign(new EventEmitter(), {
    attach: vi.fn(),
    isAttached: () => true,
    sendCommand,
  });

  const view = {
    webContents: {
      id: 501,
      isDestroyed: () => false,
      getURL: () => url,
      getTitle: () => 'Example Dashboard',
      mainFrame: {
        url,
        origin: new URL(url).origin,
        isDestroyed: () => false,
        framesInSubtree: subframeUrls.map((u) => ({
          url: u,
          origin: new URL(u).origin,
          isDestroyed: () => false,
        })),
      },
      capturePage: vi.fn().mockResolvedValue({
        toPNG: () => Buffer.from('mock-png'),
      }),
      debugger: dbg,
    },
  } as unknown as WebContentsView;

  return { view, sendCommand };
}

function requestLoopback(options: {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly token?: string;
  readonly body?: unknown;
}): Promise<{ readonly statusCode: number; readonly json: unknown }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(options.url);
    const bodyText =
      options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname,
        method: options.method,
        headers: {
          ...(options.token
            ? { Authorization: `Bearer ${options.token}` }
            : {}),
          ...(bodyText
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(bodyText),
              }
            : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            statusCode: res.statusCode ?? 0,
            json: text ? (JSON.parse(text) as unknown) : null,
          });
        });
      }
    );
    req.on('error', reject);
    if (bodyText) {
      req.write(bodyText);
    }
    req.end();
  });
}

describe('SidebarBrowserAgentDriver', () => {
  it('executes snapshot, selector click, type, scroll, and emits cursor state + Z-order lock', async () => {
    const mock = createMockDriverTarget();
    const setAgentControlled = vi.fn();
    const agentStates: Array<{
      active: boolean;
      cursorX?: number;
      cursorY?: number;
    }> = [];

    const driver = new SidebarBrowserAgentDriver({
      getTargetByTabKey: (tabKey) =>
        tabKey === 'grp:tab'
          ? {
              view: mock.view,
              visible: true,
              url: 'https://app.example.test/dashboard',
            }
          : null,
      navigateTab: vi.fn().mockResolvedValue(undefined),
      setAgentControlled: (_tabKey, active) => setAgentControlled(active),
      onAgentStateChange: (state) => agentStates.push(state),
      controlHoldMs: 0,
    });

    const snap = await driver.execute({
      tabKey: 'grp:tab',
      kind: 'snapshot',
      includeScreenshot: true,
    });
    expect(snap).toMatchObject({
      ok: true,
      title: 'Example Dashboard',
      textSnapshot: 'Welcome back',
      elements: [{ selector: '#submit-btn', x: 120, y: 240 }],
    });
    expect(snap.screenshotBase64).toBe(
      Buffer.from('mock-png').toString('base64')
    );

    const clicked = await driver.execute({
      tabKey: 'grp:tab',
      kind: 'click',
      selector: '#submit-btn',
    });
    expect(clicked.ok).toBe(true);
    expect(setAgentControlled).toHaveBeenCalledWith(true);
    expect(setAgentControlled).toHaveBeenLastCalledWith(false);
    expect(agentStates.some((s) => s.cursorX === 120 && s.cursorY === 240)).toBe(
      true
    );
    expect(mock.sendCommand).toHaveBeenCalledWith('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: 120,
      y: 240,
      button: 'left',
      clickCount: 1,
    });

    const typed = await driver.execute({
      tabKey: 'grp:tab',
      kind: 'type',
      selector: '#submit-btn',
      text: 'hello',
      clearFirst: true,
    });
    expect(typed.ok).toBe(true);
    expect(mock.sendCommand).toHaveBeenCalledWith('Input.insertText', {
      text: 'hello',
    });
  });

  it('blocks protected identity provider and payment URLs', async () => {
    const idpTarget = createMockDriverTarget(
      'https://accounts.google.com/v3/signin'
    );
    const driver = new SidebarBrowserAgentDriver({
      getTargetByTabKey: () => ({
        view: idpTarget.view,
        visible: true,
        url: 'https://accounts.google.com/v3/signin',
      }),
      navigateTab: vi.fn(),
      setAgentControlled: vi.fn(),
      onAgentStateChange: vi.fn(),
    });

    const res = await driver.execute({ tabKey: 'grp:idp', kind: 'snapshot' });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('PROTECTED_ORIGIN_BLOCKED');

    const navPayment = await driver.execute({
      tabKey: 'grp:idp',
      kind: 'navigate',
      url: 'https://checkout.stripe.com/c/pay',
    });
    expect(navPayment.ok).toBe(false);
    expect(navPayment.errorCode).toBe('PROTECTED_ORIGIN_BLOCKED');
  });

  it('aborts pending actions immediately on user takeOverControl', async () => {
    let releaseNav!: () => void;
    const navGate = new Promise<void>((resolve) => {
      releaseNav = resolve;
    });
    const mock = createMockDriverTarget();
    const setAgentControlled = vi.fn();

    const driver = new SidebarBrowserAgentDriver({
      getTargetByTabKey: () => ({
        view: mock.view,
        visible: true,
        url: 'https://app.example.test',
      }),
      navigateTab: async () => navGate,
      setAgentControlled: (_k, active) => setAgentControlled(active),
      onAgentStateChange: vi.fn(),
    });

    const p1 = driver.execute({
      tabKey: 'grp:t1',
      kind: 'navigate',
      url: 'https://app.example.test/next',
    });
    const p2 = driver.execute({
      tabKey: 'grp:t1',
      kind: 'click',
      x: 10,
      y: 20,
    });

    driver.takeOverControl('grp:t1');
    releaseNav();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.errorCode).toBe('USER_TAKEOVER');
    expect(r2.errorCode).toBe('USER_TAKEOVER');
    expect(setAgentControlled).toHaveBeenLastCalledWith(false);
  });

  it('blocks protected IdP and payment origins embedded in framesInSubtree', async () => {
    const embeddedStripe = createMockDriverTarget(
      'https://shop.example.test/checkout',
      ['https://js.stripe.com/v3/elements-inner-card']
    );
    const driver = new SidebarBrowserAgentDriver({
      getTargetByTabKey: () => ({
        view: embeddedStripe.view,
        visible: true,
        url: 'https://shop.example.test/checkout',
      }),
      navigateTab: vi.fn(),
      setAgentControlled: vi.fn(),
      onAgentStateChange: vi.fn(),
    });

    const res = await driver.execute({ tabKey: 'grp:shop', kind: 'click', x: 10, y: 10 });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('PROTECTED_ORIGIN_BLOCKED');
  });

  it('re-checks cancellation after resolveSelectorCenter without re-activating overlay or clicking', async () => {
    let releaseResolve!: (v: unknown) => void;
    const mock = createMockDriverTarget();
    mock.sendCommand.mockImplementation(async (method: string) => {
      if (method === 'Runtime.evaluate') {
        return new Promise((resolve) => {
          releaseResolve = resolve;
        });
      }
      return undefined;
    });

    const states: Array<{ readonly active: boolean; readonly cursorAction?: string }> = [];
    const driver = new SidebarBrowserAgentDriver({
      getTargetByTabKey: () => ({
        view: mock.view,
        visible: true,
        url: 'https://app.example.test/dashboard',
      }),
      navigateTab: vi.fn(),
      setAgentControlled: vi.fn(),
      onAgentStateChange: (s) => states.push(s),
      controlHoldMs: 0,
    });

    const clickPromise = driver.execute({
      tabKey: 'grp:race',
      kind: 'click',
      selector: '#btn',
    });

    await vi.waitFor(() => {
      expect(mock.sendCommand).toHaveBeenCalledWith(
        'Runtime.evaluate',
        expect.anything()
      );
    });

    driver.takeOverControl('grp:race');
    releaseResolve({ result: { value: { x: 50, y: 60 } } });

    const res = await clickPromise;
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('USER_TAKEOVER');
    expect(mock.sendCommand).not.toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.anything()
    );
    expect(states.at(-1)?.active).toBe(false);
    expect(states.some((s) => s.cursorAction === 'click')).toBe(false);
  });

  it('times out hung CDP commands without wedging the tab queue and surfaces Runtime.evaluate exceptions', async () => {
    const mock = createMockDriverTarget();
    let callCount = 0;
    mock.sendCommand.mockImplementation(async (method: string) => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise(() => undefined); // Hung renderer
      }
      if (method === 'Runtime.evaluate') {
        return {
          exceptionDetails: {
            text: 'Uncaught SyntaxError',
            exception: { description: 'SyntaxError: invalid selector' },
          },
        };
      }
      return undefined;
    });

    const driver = new SidebarBrowserAgentDriver({
      getTargetByTabKey: () => ({
        view: mock.view,
        visible: true,
        url: 'https://app.example.test',
      }),
      navigateTab: vi.fn(),
      setAgentControlled: vi.fn(),
      onAgentStateChange: vi.fn(),
      cdpTimeoutMs: 30,
      controlHoldMs: 0,
    });

    const hung = await driver.execute({ tabKey: 'grp:q', kind: 'snapshot' });
    expect(hung.ok).toBe(false);
    expect(hung.errorCode).toBe('EXECUTION_FAILED');
    expect(hung.error).toContain('timed out');

    // Subsequent action on same tab runs and surfaces exceptionDetails cleanly
    const scriptErr = await driver.execute({
      tabKey: 'grp:q',
      kind: 'click',
      selector: '###bad',
    });
    expect(scriptErr.ok).toBe(false);
    expect(scriptErr.errorCode).toBe('EXECUTION_FAILED');
    expect(scriptErr.error).toContain('SyntaxError: invalid selector');
  });

  it('properly escapes double quotes inside DOM_SNAPSHOT_SCRIPT at runtime', () => {
    expect(DOM_SNAPSHOT_SCRIPT).toContain("replace(/\"/g, '\\\\\"')");
    const mockEl = {
      id: '',
      tagName: 'INPUT',
      nodeType: 1,
      parentElement: null,
      innerText: '',
      getAttribute: (name: string) => (name === 'name' ? 'user"quote' : null),
      getBoundingClientRect: () => ({
        left: 10,
        top: 10,
        right: 110,
        bottom: 40,
        width: 100,
        height: 30,
      }),
    };
    const evaluate = new Function(
      'document',
      'window',
      'location',
      `return ${DOM_SNAPSHOT_SCRIPT};`
    ) as (
      doc: unknown,
      win: unknown,
      loc: unknown
    ) => { readonly elements: ReadonlyArray<{ readonly selector: string }> };

    const result = evaluate(
      {
        title: 'Test',
        body: { innerText: 'Hello' },
        querySelectorAll: () => [mockEl],
      },
      { innerWidth: 800, innerHeight: 600 },
      { href: 'https://example.test' }
    );
    expect(result.elements[0]?.selector).toBe('input[name="user\\"quote"]');
  });

  it('holds agent control briefly across consecutive actions and releases immediately on takeOverControl or dispose', async () => {
    vi.useFakeTimers();
    try {
      const mock = createMockDriverTarget();
      const controlEvents: boolean[] = [];
      const driver = new SidebarBrowserAgentDriver({
        getTargetByTabKey: () => ({
          view: mock.view,
          visible: true,
          url: 'https://app.example.test',
        }),
        navigateTab: vi.fn(),
        setAgentControlled: (_tabKey, active) => controlEvents.push(active),
        onAgentStateChange: vi.fn(),
        controlHoldMs: 600,
      });

      await driver.execute({ tabKey: 'grp:hold', kind: 'scroll', deltaY: 120 });
      // Still held immediately after completion
      expect(controlEvents).toEqual([true]);

      await vi.advanceTimersByTimeAsync(200);
      await driver.execute({ tabKey: 'grp:hold', kind: 'scroll', deltaY: 120 });
      // Never flashed false between consecutive actions
      expect(controlEvents).toEqual([true, true]);

      await vi.advanceTimersByTimeAsync(600);
      expect(controlEvents.at(-1)).toBe(false);

      // Immediate release on dispose while hold timer is pending
      await driver.execute({ tabKey: 'grp:hold', kind: 'scroll', deltaY: 120 });
      expect(controlEvents.at(-1)).toBe(true);
      driver.dispose();
      expect(controlEvents.at(-1)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('startSidebarAgentBridgeServer', () => {
  it('enforces Bearer token auth and routes tabs, actions, webmcp, and takeover', async () => {
    const takeOver = vi.fn();
    const executeAction = vi
      .fn()
      .mockResolvedValue({ ok: true, tabKey: 'grp:1', title: 'OK' });
    const listWebMcpTools = vi.fn().mockResolvedValue({
      ok: true,
      nativeAvailable: true,
      tools: [{ name: 'search', description: 'Search docs' }],
    });
    const callWebMcpTool = vi
      .fn()
      .mockResolvedValue({ ok: true, resultJson: '{"count":3}' });

    const handle = await startSidebarAgentBridgeServer({
      listTabs: () => [
        {
          tabKey: 'grp:1',
          url: 'https://app.example.test',
          title: 'App',
          visible: true,
        },
      ],
      executeAction,
      takeOver,
      listWebMcpTools,
      callWebMcpTool,
    });

    try {
      const unauth = await requestLoopback({
        url: `${handle.url}/v1/tabs`,
        method: 'GET',
      });
      expect(unauth.statusCode).toBe(401);

      const tabsRes = await requestLoopback({
        url: `${handle.url}/v1/tabs`,
        method: 'GET',
        token: handle.token,
      });
      expect(tabsRes.statusCode).toBe(200);
      expect(tabsRes.json).toMatchObject({ activeTabKey: 'grp:1' });

      const actRes = await requestLoopback({
        url: `${handle.url}/v1/action`,
        method: 'POST',
        token: handle.token,
        body: { kind: 'click', selector: '#go' },
      });
      expect(actRes.statusCode).toBe(200);
      expect(executeAction).toHaveBeenCalledWith({
        tabKey: 'grp:1',
        kind: 'click',
        selector: '#go',
      });

      const webMcpList = await requestLoopback({
        url: `${handle.url}/v1/webmcp/list`,
        method: 'POST',
        token: handle.token,
        body: {},
      });
      expect(webMcpList.json).toMatchObject({
        ok: true,
        tools: [{ name: 'search' }],
      });

      await requestLoopback({
        url: `${handle.url}/v1/takeover`,
        method: 'POST',
        token: handle.token,
        body: {},
      });
      expect(takeOver).toHaveBeenCalledWith('grp:1');
    } finally {
      await handle.close();
    }
  });
});
