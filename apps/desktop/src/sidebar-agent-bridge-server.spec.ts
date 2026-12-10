import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_BRIDGE_BODY_BYTES,
  parseAgentActionRequest,
  RequestValidationError,
  startSidebarAgentBridgeServer,
  type SidebarAgentBridgeHandle,
  type SidebarAgentBridgeServerDeps,
} from './sidebar-agent-bridge-server';

function createDefaultDeps(
  overrides: Partial<SidebarAgentBridgeServerDeps> = {}
): SidebarAgentBridgeServerDeps {
  return {
    listTabs: () => [
      {
        tabKey: 'grp:1',
        url: 'https://app.example.test',
        title: 'App',
        visible: true,
      },
    ],
    executeAction: vi
      .fn()
      .mockResolvedValue({ ok: true, tabKey: 'grp:1', title: 'App' }),
    takeOver: vi.fn(),
    listWebMcpTools: vi.fn().mockResolvedValue({
      ok: true,
      nativeAvailable: true,
      tools: [],
    }),
    callWebMcpTool: vi.fn().mockResolvedValue({ ok: true, resultJson: '{}' }),
    ...overrides,
  };
}

function sendRawRequest(options: {
  readonly baseUrl: string;
  readonly path: string;
  readonly method: 'GET' | 'POST';
  readonly token?: string;
  readonly hostHeader?: string;
  readonly rawBody?: string;
  readonly agent?: http.Agent;
}): Promise<{ readonly statusCode: number; readonly json: unknown }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(options.baseUrl);
    const headers: Record<string, string | number> = {
      ...(options.hostHeader !== undefined ? { Host: options.hostHeader } : {}),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.rawBody !== undefined
        ? {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(options.rawBody),
          }
        : {}),
    };

    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: options.path,
        method: options.method,
        headers,
        agent: options.agent,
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
    if (options.rawBody !== undefined) {
      req.write(options.rawBody);
    }
    req.end();
  });
}

describe('parseAgentActionRequest', () => {
  it('validates fields strictly and rejects non-finite numbers or wrong types', () => {
    expect(
      parseAgentActionRequest(
        {
          kind: 'click',
          x: 120,
          y: 240,
          selector: '#btn',
          clearFirst: false,
        },
        'grp:1'
      )
    ).toEqual({
      tabKey: 'grp:1',
      kind: 'click',
      x: 120,
      y: 240,
      selector: '#btn',
      clearFirst: false,
      url: undefined,
      text: undefined,
      key: undefined,
      modifiers: undefined,
      deltaX: undefined,
      deltaY: undefined,
      includeScreenshot: undefined,
    });

    expect(() =>
      parseAgentActionRequest({ kind: 'click', x: Number.NaN }, 'grp:1')
    ).toThrow(RequestValidationError);
    expect(() =>
      parseAgentActionRequest({ kind: 'scroll', deltaY: Number.POSITIVE_INFINITY }, 'grp:1')
    ).toThrow(RequestValidationError);
    expect(() =>
      parseAgentActionRequest({ kind: 'click', selector: 123 }, 'grp:1')
    ).toThrow(RequestValidationError);
    expect(() =>
      parseAgentActionRequest({ kind: 'navigate', url: ['https://a.test'] }, 'grp:1')
    ).toThrow(RequestValidationError);
    expect(() =>
      parseAgentActionRequest({ kind: 'unknown' }, 'grp:1')
    ).toThrow(RequestValidationError);
  });
});

describe('startSidebarAgentBridgeServer hardening', () => {
  const activeHandles: SidebarAgentBridgeHandle[] = [];

  afterEach(async () => {
    while (activeHandles.length > 0) {
      const handle = activeHandles.pop();
      if (handle) {
        await handle.close();
      }
    }
  });

  it('blocks DNS rebinding via non-loopback Host headers and accepts loopback hosts', async () => {
    const handle = await startSidebarAgentBridgeServer(createDefaultDeps());
    activeHandles.push(handle);
    const port = new URL(handle.url).port;

    const evilHost = await sendRawRequest({
      baseUrl: handle.url,
      path: '/v1/tabs',
      method: 'GET',
      token: handle.token,
      hostHeader: `evil.attacker.test:${port}`,
    });
    expect(evilHost.statusCode).toBe(403);

    const wrongPort = await sendRawRequest({
      baseUrl: handle.url,
      path: '/v1/tabs',
      method: 'GET',
      token: handle.token,
      hostHeader: '127.0.0.1:9999',
    });
    expect(wrongPort.statusCode).toBe(403);

    const localhostRes = await sendRawRequest({
      baseUrl: handle.url,
      path: '/v1/tabs',
      method: 'GET',
      token: handle.token,
      hostHeader: `localhost:${port}`,
    });
    expect(localhostRes.statusCode).toBe(200);
  });

  it('returns 413 cleanly on oversize payloads without destroying the response stream', async () => {
    const executeAction = vi.fn();
    const handle = await startSidebarAgentBridgeServer(
      createDefaultDeps({ executeAction })
    );
    activeHandles.push(handle);

    const oversized = JSON.stringify({
      kind: 'type',
      text: 'x'.repeat(MAX_BRIDGE_BODY_BYTES + 2048),
    });

    const res = await sendRawRequest({
      baseUrl: handle.url,
      path: '/v1/action',
      method: 'POST',
      token: handle.token,
      rawBody: oversized,
    });

    expect(res.statusCode).toBe(413);
    expect(res.json).toEqual({ error: 'Request payload too large' });
    expect(executeAction).not.toHaveBeenCalled();
  });

  it('returns 400 on malformed JSON and invalid /v1/action payloads', async () => {
    const executeAction = vi.fn();
    const handle = await startSidebarAgentBridgeServer(
      createDefaultDeps({ executeAction })
    );
    activeHandles.push(handle);

    const badJson = await sendRawRequest({
      baseUrl: handle.url,
      path: '/v1/action',
      method: 'POST',
      token: handle.token,
      rawBody: '{not valid json',
    });
    expect(badJson.statusCode).toBe(400);

    const badActionKind = await sendRawRequest({
      baseUrl: handle.url,
      path: '/v1/action',
      method: 'POST',
      token: handle.token,
      rawBody: JSON.stringify({ kind: 'eval-arbitrary-js' }),
    });
    expect(badActionKind.statusCode).toBe(400);

    const badCoordType = await sendRawRequest({
      baseUrl: handle.url,
      path: '/v1/action',
      method: 'POST',
      token: handle.token,
      rawBody: JSON.stringify({ kind: 'click', x: '100', y: 50 }),
    });
    expect(badCoordType.statusCode).toBe(400);

    const badSelectorType = await sendRawRequest({
      baseUrl: handle.url,
      path: '/v1/action',
      method: 'POST',
      token: handle.token,
      rawBody: JSON.stringify({ kind: 'click', selector: { nested: true } }),
    });
    expect(badSelectorType.statusCode).toBe(400);
    expect(executeAction).not.toHaveBeenCalled();
  });

  it('catches unexpected handler failures and returns 500 JSON without unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const handle = await startSidebarAgentBridgeServer(
        createDefaultDeps({
          executeAction: vi.fn().mockRejectedValue(new Error('CDP boom')),
        })
      );
      activeHandles.push(handle);

      const res = await sendRawRequest({
        baseUrl: handle.url,
        path: '/v1/action',
        method: 'POST',
        token: handle.token,
        rawBody: JSON.stringify({ kind: 'snapshot' }),
      });

      expect(res.statusCode).toBe(500);
      expect(res.json).toEqual({ error: 'CDP boom' });
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('closes promptly even when a client holds an open keep-alive connection', async () => {
    const handle = await startSidebarAgentBridgeServer(createDefaultDeps());
    const agent = new http.Agent({ keepAlive: true });
    try {
      const res = await sendRawRequest({
        baseUrl: handle.url,
        path: '/v1/tabs',
        method: 'GET',
        token: handle.token,
        agent,
      });
      expect(res.statusCode).toBe(200);

      const startedAt = Date.now();
      await handle.close();
      expect(Date.now() - startedAt).toBeLessThan(1000);
    } finally {
      agent.destroy();
    }
  });
});
