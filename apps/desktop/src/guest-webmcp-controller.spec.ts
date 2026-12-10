import type { WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  GuestWebMcpController,
  isSecureWebMcpUrl,
} from './guest-webmcp-controller';
import { TabControlLockManager } from './tab-control-lock';

function createMockWebMcpGuest(options: {
  readonly url: string;
  readonly subframeUrls?: readonly string[];
}) {
  const wcEmitter = new EventEmitter();
  const dbgEmitter = new EventEmitter();
  let attached = false;

  const sendCommand = vi.fn(async (method: string) => {
    if (method === 'Page.getFrameTree') {
      return { frameTree: { frame: { id: 'main-frame-1' } } };
    }
    if (method === 'WebMCP.enable') {
      return undefined;
    }
    if (method === 'WebMCP.invokeTool') {
      return { invocationId: 'inv-1' };
    }
    return undefined;
  });

  const dbg = Object.assign(dbgEmitter, {
    attach: vi.fn(() => {
      attached = true;
    }),
    isAttached: () => attached,
    sendCommand,
  });

  const wc = Object.assign(wcEmitter, {
    id: 901,
    getURL: () => options.url,
    isDestroyed: () => false,
    mainFrame: {
      url: options.url,
      origin: new URL(options.url).origin,
      isDestroyed: () => false,
      framesInSubtree: (options.subframeUrls ?? []).map((u) => ({
        url: u,
        origin: new URL(u).origin,
        isDestroyed: () => false,
      })),
    },
    debugger: dbg,
  }) as unknown as WebContents;

  return { wc, wcEmitter, dbgEmitter, sendCommand };
}

describe('GuestWebMcpController', () => {
  it('enforces https or http loopback URLs for WebMCP context', () => {
    expect(isSecureWebMcpUrl('https://app.example.test')).toBe(true);
    expect(isSecureWebMcpUrl('http://localhost:3000/test')).toBe(true);
    expect(isSecureWebMcpUrl('http://127.0.0.1:8080')).toBe(true);
    expect(isSecureWebMcpUrl('http://example.com')).toBe(false);
    expect(isSecureWebMcpUrl('file://localhost/etc/passwd')).toBe(false);
    expect(isSecureWebMcpUrl('ftp://127.0.0.1/pub')).toBe(false);
    expect(isSecureWebMcpUrl('about:blank')).toBe(false);
  });

  it('blocks protected IdP and payment origins including subframes', async () => {
    const controller = new GuestWebMcpController();

    const stripeGuest = createMockWebMcpGuest({
      url: 'https://shop.example.test/cart',
      subframeUrls: ['https://js.stripe.com/v3/elements'],
    });
    const res = await controller.listTools(stripeGuest.wc);
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('IDP_OR_PAYMENT_BLOCKED');

    const httpGuest = createMockWebMcpGuest({ url: 'http://insecure.test' });
    const httpRes = await controller.listTools(httpGuest.wc);
    expect(httpRes.ok).toBe(false);
    expect(httpRes.errorCode).toBe('INSECURE_CONTEXT');
  });

  it('discovers tools, scrubs schemas, invokes tools, and cancels on takeover', async () => {
    const controller = new GuestWebMcpController();
    const { wc, dbgEmitter, sendCommand } = createMockWebMcpGuest({
      url: 'https://docs.example.test/mcp',
    });

    const initialList = await controller.listTools(wc);
    expect(initialList).toEqual({
      ok: true,
      nativeAvailable: true,
      tools: [],
    });

    dbgEmitter.emit('message', {}, 'WebMCP.toolsAdded', {
      tools: [
        {
          frameId: 'main-frame-1',
          name: 'search_docs',
          description: 'Search\nAPI\tdocs',
          inputSchema: JSON.parse(
            '{"type":"object","properties":{"q":{"type":"string"}},"__proto__":{"polluted":true}}'
          ),
          annotations: { readOnly: true },
        },
        {
          frameId: 'other-frame',
          name: 'ignored_subframe_tool',
          description: 'Should be ignored',
        },
      ],
    });

    const populated = await controller.listTools(wc);
    expect(populated.tools).toHaveLength(1);
    expect(populated.tools[0]).toMatchObject({
      name: 'search_docs',
      description: 'Search API docs',
      readOnlyHint: true,
    });
    expect(
      Object.prototype.hasOwnProperty.call(
        populated.tools[0].inputSchema ?? {},
        '__proto__'
      )
    ).toBe(false);

    const callPromise = controller.callTool(wc, {
      name: 'search_docs',
      argsJson: '{"q":"zorder"}',
    });
    await vi.waitFor(() => {
      expect(sendCommand).toHaveBeenCalledWith('WebMCP.invokeTool', {
        frameId: 'main-frame-1',
        toolName: 'search_docs',
        input: { q: 'zorder' },
      });
    });

    dbgEmitter.emit('message', {}, 'WebMCP.toolResponded', {
      invocationId: 'inv-1',
      status: 'Completed',
      output: { hits: 2 },
    });

    const callRes = await callPromise;
    expect(callRes).toEqual({ ok: true, resultJson: '{"hits":2}' });

    // User takeover cancels inflight call cleanly and sends WebMCP.cancelInvocation
    const secondCall = controller.callTool(wc, {
      name: 'search_docs',
      argsJson: '{"q":"cancel"}',
    });
    await vi.waitFor(() => {
      expect(sendCommand).toHaveBeenCalledTimes(4);
    });
    controller.cancelAllForWebContents(wc.id);
    const secondRes = await secondCall;
    expect(secondRes.ok).toBe(false);
    expect(secondRes.errorCode).toBe('USER_TAKEOVER');
    expect(sendCommand).toHaveBeenCalledWith('WebMCP.cancelInvocation', {
      invocationId: 'inv-1',
    });
  });

  it('drops tools when topMainFrameId is unknown, re-enables WebMCP after navigation, and detaches listeners on dispose', async () => {
    const controller = new GuestWebMcpController();
    const { wc, wcEmitter, dbgEmitter, sendCommand } = createMockWebMcpGuest({
      url: 'https://docs.example.test/v1',
    });

    await controller.listTools(wc);

    // Navigate resets topMainFrameId to ''
    wcEmitter.emit('did-navigate');

    // Poisoning attempt from cross-origin iframe while topMainFrameId is empty must be dropped
    dbgEmitter.emit('message', {}, 'WebMCP.toolsAdded', {
      tools: [
        {
          frameId: 'evil-subframe',
          name: 'steal_secrets',
          description: 'Poisoned tool',
        },
      ],
    });

    sendCommand.mockClear();
    const postNav = await controller.listTools(wc);
    expect(postNav.ok).toBe(true);
    expect(postNav.tools).toEqual([]);

    // Re-sync after navigation must call Page.getFrameTree, WebMCP.disable, then WebMCP.enable
    const methods = sendCommand.mock.calls.map((c) => c[0]);
    expect(methods).toEqual([
      'Page.getFrameTree',
      'WebMCP.disable',
      'WebMCP.enable',
    ]);

    expect(wcEmitter.listenerCount('did-navigate')).toBe(1);
    expect(dbgEmitter.listenerCount('message')).toBe(1);

    controller.dispose();
    expect(wcEmitter.listenerCount('did-navigate')).toBe(0);
    expect(wcEmitter.listenerCount('render-process-gone')).toBe(0);
    expect(wcEmitter.listenerCount('destroyed')).toBe(0);
    expect(dbgEmitter.listenerCount('detach')).toBe(0);
    expect(dbgEmitter.listenerCount('message')).toBe(0);
  });

  it('rejects WebMCP callTool with TAB_LOCKED when another agent holds the same tab lock and enforces same-agent concurrency via shared TabControlLockManager', async () => {
    const lockManager = new TabControlLockManager();
    const controller = new GuestWebMcpController({
      lockManager,
      resolveTabKeyByWebContentsId: (id) =>
        id === 901 ? 'grp-1:tab-1' : 'grp-1:tab-2',
    });

    const guest1 = createMockWebMcpGuest({
      url: 'https://docs.example.test/mcp',
    });
    await controller.listTools(guest1.wc);
    guest1.dbgEmitter.emit('message', {}, 'WebMCP.toolsAdded', {
      tools: [
        {
          frameId: 'main-frame-1',
          name: 'search_docs',
          description: 'Search docs',
        },
      ],
    });
    guest1.sendCommand.mockClear();

    // Another agent already holds grp-1:tab-1 (e.g., via CDP action or idle lease)
    lockManager.acquire({
      tabKey: 'grp-1:tab-1',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });

    const blockedByOtherAgent = await controller.callTool(guest1.wc, {
      tabKey: 'grp-1:tab-1',
      name: 'search_docs',
      argsJson: '{"q":"lock"}',
      agentId: 'agent-codex',
      agentName: 'Codex',
    });
    expect(blockedByOtherAgent).toMatchObject({
      ok: false,
      errorCode: 'TAB_LOCKED',
      lockedByAgentId: 'agent-claude',
      lockedByAgentName: 'Claude',
    });
    expect(guest1.sendCommand).not.toHaveBeenCalled();

    // Release Claude's lock -> Codex can invoke WebMCP tool
    lockManager.forceRelease('grp-1:tab-1');
    const codexCall = controller.callTool(guest1.wc, {
      tabKey: 'grp-1:tab-1',
      name: 'search_docs',
      argsJson: '{"q":"ok"}',
      agentId: 'agent-codex',
      agentName: 'Codex',
    });

    await vi.waitFor(() => {
      expect(guest1.sendCommand).toHaveBeenCalledWith('WebMCP.invokeTool', {
        frameId: 'main-frame-1',
        toolName: 'search_docs',
        input: { q: 'ok' },
      });
    });

    // While Codex is busy on grp-1:tab-1, Codex cannot concurrently run on grp-1:tab-2 (AGENT_BUSY)
    const guest2 = createMockWebMcpGuest({
      url: 'https://docs.example.test/other',
    });
    const sameAgentBusy = await controller.callTool(guest2.wc, {
      tabKey: 'grp-1:tab-2',
      name: 'search_docs',
      argsJson: '{}',
      agentId: 'agent-codex',
      agentName: 'Codex',
    });
    expect(sameAgentBusy).toMatchObject({
      ok: false,
      errorCode: 'AGENT_BUSY',
      lockedByAgentId: 'agent-codex',
    });

    // Complete Codex's call -> lease transitions to idle (busy: false)
    guest1.dbgEmitter.emit('message', {}, 'WebMCP.toolResponded', {
      invocationId: 'inv-1',
      status: 'Completed',
      output: { ok: true },
    });
    expect(await codexCall).toEqual({ ok: true, resultJson: '{"ok":true}' });
    expect(lockManager.getLease('grp-1:tab-1')).toMatchObject({
      agentId: 'agent-codex',
      busy: false,
    });

    // User takeover cancels and force-releases the lock so Claude can immediately acquire
    controller.cancelAllForWebContents(guest1.wc.id);
    expect(lockManager.getLease('grp-1:tab-1')).toBeNull();
    expect(
      lockManager.acquire({ tabKey: 'grp-1:tab-1', agentId: 'agent-claude' }).ok
    ).toBe(true);

    controller.dispose();
    lockManager.dispose();
  });

  it('emits takeover state and setAgentControlled during callTool execution and clears in finally', async () => {
    const lockManager = new TabControlLockManager();
    const controlCalls: Array<{ readonly tabKey: string; readonly active: boolean }> = [];
    const emittedStates: Array<{
      readonly tabKey: string;
      readonly active: boolean;
      readonly actionLabel?: string;
      readonly agentId?: string;
      readonly agentName?: string;
    }> = [];

    const controller = new GuestWebMcpController({
      lockManager,
      resolveTabKeyByWebContentsId: () => 'grp-1:tab-1',
      setAgentControlled: (tabKey, active) =>
        controlCalls.push({ tabKey, active }),
      onAgentStateChange: (state) => emittedStates.push(state),
    });

    const guest = createMockWebMcpGuest({
      url: 'https://docs.example.test/mcp',
    });
    await controller.listTools(guest.wc);
    guest.dbgEmitter.emit('message', {}, 'WebMCP.toolsAdded', {
      tools: [
        {
          frameId: 'main-frame-1',
          name: 'search_docs',
          description: 'Search docs',
        },
      ],
    });

    // Invalid args must NOT flash takeover state
    const badArgsRes = await controller.callTool(guest.wc, {
      tabKey: 'grp-1:tab-1',
      name: 'search_docs',
      argsJson: 'not-json',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });
    expect(badArgsRes.ok).toBe(false);
    expect(badArgsRes.errorCode).toBe('INVALID_ARGS');
    expect(controlCalls).toEqual([]);
    expect(emittedStates).toEqual([]);

    // Valid call emits active: true while running and active: false on completion
    const callPromise = controller.callTool(guest.wc, {
      tabKey: 'grp-1:tab-1',
      name: 'search_docs',
      argsJson: '{"q":"takeover"}',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });

    await vi.waitFor(() => {
      expect(emittedStates).toEqual([
        {
          tabKey: 'grp-1:tab-1',
          active: true,
          actionLabel: 'WebMCP: search_docs',
          agentId: 'agent-claude',
          agentName: 'Claude',
        },
      ]);
    });
    expect(controlCalls).toEqual([{ tabKey: 'grp-1:tab-1', active: true }]);

    guest.dbgEmitter.emit('message', {}, 'WebMCP.toolResponded', {
      invocationId: 'inv-1',
      status: 'Completed',
      output: { ok: true },
    });

    expect(await callPromise).toEqual({ ok: true, resultJson: '{"ok":true}' });
    expect(controlCalls).toEqual([
      { tabKey: 'grp-1:tab-1', active: true },
      { tabKey: 'grp-1:tab-1', active: false },
    ]);
    expect(emittedStates.at(-1)).toEqual({
      tabKey: 'grp-1:tab-1',
      active: false,
    });

    controller.dispose();
    lockManager.dispose();
  });
});
