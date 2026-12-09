import { describe, expect, it, vi } from 'vitest';
import type { RealtimeEvent } from '@chatbot/shared-util-domain';
import {
  HttpChatTransport,
  HttpTransportError,
  parseRealtimeEventPayload,
  type EventSourceLike,
} from './http-chat-transport';

interface CapturedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: unknown;
}

class FakeEventSource implements EventSourceLike {
  onmessage: ((event: { readonly data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closed = false;

  constructor(readonly url: string) {}

  emit(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  close(): void {
    this.closed = true;
  }
}

function createJsonResponse(
  envelope: Record<string, unknown>,
  status = 200
): Response {
  return new Response(JSON.stringify(envelope), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('HttpChatTransport', () => {
  it('acquires dev-session JWT once, sends Bearer + X-Workspace-ID headers, and unwraps envelopes', async () => {
    const calls: CapturedCall[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, headers, body });

      if (url.endsWith('/api/v1/auth/dev-session')) {
        return createJsonResponse({
          code: 200,
          data: {
            token: 'jwt-test-token',
            user: { kind: 'human', id: 'user-self', name: '林深', isSelf: true },
            workspaces: [],
          },
        });
      }
      if (url.endsWith('/api/v1/issues') && method === 'POST') {
        return createJsonResponse({
          code: 200,
          data: {
            issue: {
              id: 'iss-1',
              workspaceId: 'ws-alpha',
              identifier: 'TASK-1',
              title: '打通网关',
              description: '',
              status: 'todo',
              priority: 'high',
              assigneeIds: ['agent-claude'],
              groupId: 'grp-iss-1',
              chatMode: 'direct',
              createdAt: '2026-12-09T00:00:00Z',
              updatedAt: '2026-12-09T00:00:00Z',
            },
            group: {
              id: 'grp-iss-1',
              name: 'TASK-1 打通网关',
              topic: '',
              unreadCount: 0,
              lastSeq: 1,
              readSeq: 1,
              members: [],
              updatedAt: '2026-12-09T00:00:00Z',
            },
            openingMessage: {
              id: 'm-1',
              groupId: 'grp-iss-1',
              seq: 1,
              opKey: 'op-1',
              sender: { kind: 'human', id: 'user-self', name: '林深' },
              text: '创建任务 TASK-1',
              attachments: [],
              createdAt: '2026-12-09T00:00:00Z',
              status: 'sent',
            },
          },
        });
      }
      if (url.endsWith('/api/v1/agents/agent-claude/env') && method === 'GET') {
        return createJsonResponse({
          code: 200,
          data: { env: { API_MODE: 'strict' } },
        });
      }
      return createJsonResponse({ code: 200, data: [] });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:8888',
      workspaceId: 'ws-alpha',
      fetchImpl: fetchMock,
    });

    const [groups, env, created] = await Promise.all([
      transport.listGroups(),
      transport.getAgentEnv('agent-claude'),
      transport.createIssue({
        title: '打通网关',
        priority: 'high',
        assigneeIds: ['agent-claude'],
      }),
    ]);

    expect(groups).toEqual([]);
    expect(env).toEqual({ API_MODE: 'strict' });
    expect(created.issue.identifier).toBe('TASK-1');

    // Concurrent calls share a single dev-session request
    const sessionCalls = calls.filter((c) =>
      c.url.endsWith('/api/v1/auth/dev-session')
    );
    expect(sessionCalls).toHaveLength(1);

    const apiCalls = calls.filter(
      (c) => !c.url.endsWith('/api/v1/auth/dev-session')
    );
    expect(apiCalls).toHaveLength(3);
    expect(apiCalls.map((c) => c.url)).toContain(
      'http://127.0.0.1:8888/api/v1/groups?scope=all'
    );
    for (const call of apiCalls) {
      expect(call.headers['Authorization']).toBe('Bearer jwt-test-token');
      expect(call.headers['X-Workspace-ID']).toBe('ws-alpha');
    }
  });

  it('supports scoped listGroups/listAvailableAgents and workspace agent mount/unmount endpoints', async () => {
    const calls: CapturedCall[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers });

      if (url.endsWith('/api/v1/auth/dev-session')) {
        return createJsonResponse({
          code: 200,
          data: {
            token: 'jwt-mount',
            user: { kind: 'human', id: 'user-self', name: '林深', isSelf: true },
            workspaces: [],
          },
        });
      }
      if (url.includes('/workspaces/ws-lab/agents/agent-claude')) {
        return createJsonResponse({
          code: 200,
          data: {
            kind: 'agent',
            id: 'agent-claude',
            name: 'Claude 架构师',
            platform: 'claude',
            badge: 'Claude',
            wakeState: 'online',
            mountedWorkspaceIds: method === 'POST' ? ['ws-default', 'ws-lab'] : ['ws-default'],
          },
        });
      }
      return createJsonResponse({ code: 200, data: [] });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:8888',
      workspaceId: 'ws-default',
      fetchImpl: fetchMock,
    });

    await transport.listGroups('all');
    await transport.listGroups('ws-lab');
    await transport.listAvailableAgents();
    await transport.listAvailableAgents('ws-lab');
    const mounted = await transport.mountAgentToWorkspace('ws-lab', 'agent-claude');
    const unmounted = await transport.unmountAgentFromWorkspace('ws-lab', 'agent-claude');

    expect(mounted.mountedWorkspaceIds).toEqual(['ws-default', 'ws-lab']);
    expect(unmounted.mountedWorkspaceIds).toEqual(['ws-default']);

    const apiCalls = calls.filter((c) => !c.url.endsWith('/api/v1/auth/dev-session'));
    expect(apiCalls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET http://127.0.0.1:8888/api/v1/groups?scope=all',
      'GET http://127.0.0.1:8888/api/v1/groups?workspaceId=ws-lab',
      'GET http://127.0.0.1:8888/api/v1/agents?scope=all',
      'GET http://127.0.0.1:8888/api/v1/agents?workspaceId=ws-lab',
      'POST http://127.0.0.1:8888/api/v1/workspaces/ws-lab/agents/agent-claude',
      'DELETE http://127.0.0.1:8888/api/v1/workspaces/ws-lab/agents/agent-claude',
    ]);
  });

  it('throws HttpTransportError when response envelope code is non-200', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/dev-session')) {
        return createJsonResponse({
          code: 200,
          data: { token: 'jwt-err', user: { kind: 'human', id: 'u', name: 'u' }, workspaces: [] },
        });
      }
      return createJsonResponse(
        { code: 403, reason: 'FORBIDDEN', msg: '无权修改该 Agent 环境变量' },
        403
      );
    });

    const transport = new HttpChatTransport({ fetchImpl: fetchMock });

    await expect(transport.getAgentEnv('agent-other')).rejects.toMatchObject({
      name: 'HttpTransportError',
      code: 403,
      reason: 'FORBIDDEN',
      message: '无权修改该 Agent 环境变量',
    });
    await expect(transport.getAgentEnv('agent-other')).rejects.toBeInstanceOf(
      HttpTransportError
    );
  });

  it('subscribes globally via EventSource with workspaceId=all, keeps stream open on workspace switch, and closes cleanly', async () => {
    const createdSources: FakeEventSource[] = [];
    const fetchMock = vi.fn<typeof fetch>(async () =>
      createJsonResponse({
        code: 200,
        data: {
          token: 'jwt-sse+1',
          user: { kind: 'human', id: 'user-self', name: '林深' },
          workspaces: [],
        },
      })
    );

    const transport = new HttpChatTransport({
      baseUrl: 'http://localhost:8888',
      workspaceId: 'ws-default',
      fetchImpl: fetchMock,
      eventSourceFactory: (url) => {
        const src = new FakeEventSource(url);
        createdSources.push(src);
        return src;
      },
    });

    const received: RealtimeEvent[] = [];
    const unsubscribe = transport.subscribe((event) => {
      received.push(event);
    });

    await vi.waitFor(() => {
      expect(createdSources).toHaveLength(1);
    });
    expect(createdSources[0]?.url).toBe(
      'http://localhost:8888/api/v1/events/stream?token=jwt-sse%2B1&workspaceId=all'
    );

    createdSources[0]?.emit({
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-1',
      partType: 'reasoning',
      textDelta: '核对边界',
    });
    createdSources[0]?.emit({
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-1',
      partType: 'tool-call-start',
      toolCallId: 'tc-9',
      toolName: 'inspect_workspace_context',
      argsText: '{"groupId":"grp-1"}',
    });
    createdSources[0]?.emit({
      type: 'message.completed',
      groupId: 'grp-1',
      messageId: 'msg-1',
      status: 'cancelled',
    });

    expect(received).toEqual([
      {
        type: 'message.part.delta',
        groupId: 'grp-1',
        messageId: 'msg-1',
        partType: 'reasoning',
        delta: '核对边界',
        toolCallId: undefined,
        toolName: undefined,
        argsText: undefined,
        result: undefined,
        isError: undefined,
      },
      {
        type: 'message.part.delta',
        groupId: 'grp-1',
        messageId: 'msg-1',
        partType: 'tool-call-start',
        delta: undefined,
        toolCallId: 'tc-9',
        toolName: 'inspect_workspace_context',
        argsText: '{"groupId":"grp-1"}',
        result: undefined,
        isError: undefined,
      },
      {
        type: 'message.completed',
        groupId: 'grp-1',
        messageId: 'msg-1',
        status: 'cancelled',
        message: undefined,
      },
    ]);

    // Switching workspace updates X-Workspace-ID without disconnecting global SSE stream
    transport.setWorkspaceId('ws-design');
    expect(transport.getWorkspaceId()).toBe('ws-design');
    expect(createdSources).toHaveLength(1);
    expect(createdSources[0]?.closed).toBe(false);

    unsubscribe();
    expect(createdSources[0]?.closed).toBe(true);
  });

  it('safely ignores malformed or unknown SSE event payloads', () => {
    expect(parseRealtimeEventPayload('not-json')).toBeNull();
    expect(parseRealtimeEventPayload(JSON.stringify({ type: 'unknown' }))).toBeNull();
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({ type: 'issue.statuses.updated', statuses: [] })
      )
    ).toEqual({
      type: 'issue.statuses.updated',
      statuses: [],
    });
  });
});
