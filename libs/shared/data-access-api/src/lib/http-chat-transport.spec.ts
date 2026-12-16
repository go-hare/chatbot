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
  readonly credentials?: RequestCredentials;
  readonly body?: unknown;
}

class FakeEventSource implements EventSourceLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { readonly data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readyState: number | undefined;
  closed = false;

  constructor(readonly url: string) {}

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  emit(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  emitError(readyState?: number): void {
    if (readyState !== undefined) {
      this.readyState = readyState;
    }
    this.onerror?.(new Event('error'));
  }

  close(): void {
    this.closed = true;
    this.readyState = 2;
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

const DEMO_ACCOUNT = {
  userId: 'user-self',
  username: 'linshen',
  email: 'lin@chatbot.local',
  user: { kind: 'human', id: 'user-self', name: '林深', isSelf: true },
};

describe('HttpChatTransport', () => {
  it('supports cookie-only auth via getAuthSession, sends credentials: include + X-Workspace-ID, and unwraps envelopes', async () => {
    const calls: CapturedCall[] = [];
    const onUnauthorized = vi.fn();

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({
        url,
        method,
        headers,
        credentials: init?.credentials,
        body,
      });

      if (url.endsWith('/api/v1/auth/me')) {
        return createJsonResponse({
          code: 200,
          data: {
            account: DEMO_ACCOUNT,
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
      onUnauthorized,
    });

    const session = await transport.getAuthSession();
    expect(session?.account.email).toBe('lin@chatbot.local');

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
    expect(onUnauthorized).not.toHaveBeenCalled();

    expect(calls).toHaveLength(4);
    for (const call of calls) {
      expect(call.credentials).toBe('include');
      expect(call.headers['X-Workspace-ID']).toBe('ws-alpha');
      expect(call.headers['Authorization']).toBeUndefined();
    }
  });

  it('handles login, register, changePassword, PAT CRUD, and logout', async () => {
    const calls: CapturedCall[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({
        url,
        method,
        headers,
        credentials: init?.credentials,
        body,
      });

      if (url.endsWith('/api/v1/auth/login')) {
        return createJsonResponse({
          code: 200,
          data: {
            token: 'jwt-login-token',
            account: DEMO_ACCOUNT,
            workspaces: [],
          },
        });
      }
      if (url.endsWith('/api/v1/auth/register')) {
        return createJsonResponse({
          code: 200,
          data: {
            token: 'jwt-register-token',
            account: {
              ...DEMO_ACCOUNT,
              username: 'alice',
              email: 'alice@chatbot.local',
            },
            workspaces: [],
          },
        });
      }
      if (url.endsWith('/api/v1/auth/tokens') && method === 'POST') {
        return createJsonResponse({
          code: 200,
          data: {
            token: {
              id: 'pat-1',
              userId: 'user-self',
              name: 'MacBook Daemon',
              tokenPrefix: 'pat_abc12345',
              createdAt: '2026-12-09T00:00:00Z',
            },
            plainToken: 'pat_abc12345_secret',
          },
        });
      }
      if (url.endsWith('/api/v1/auth/tokens') && method === 'GET') {
        return createJsonResponse({
          code: 200,
          data: {
            tokens: [
              {
                id: 'pat-1',
                userId: 'user-self',
                name: 'MacBook Daemon',
                tokenPrefix: 'pat_abc12345',
                createdAt: '2026-12-09T00:00:00Z',
              },
            ],
          },
        });
      }
      return createJsonResponse({ code: 200, data: { ok: true } });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:8888',
      fetchImpl: fetchMock,
    });

    const loggedIn = await transport.login('lin@chatbot.local', 'password123');
    expect(loggedIn.token).toBe('jwt-login-token');

    await transport.changePassword('password123', 'newpass456');
    const createdPat = await transport.createPersonalAccessToken(
      'MacBook Daemon',
      30
    );
    expect(createdPat.plainToken).toBe('pat_abc12345_secret');

    const tokens = await transport.listPersonalAccessTokens();
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.name).toBe('MacBook Daemon');

    await transport.revokePersonalAccessToken('pat-1');
    await transport.logout();

    const registered = await transport.register({
      username: 'alice',
      email: 'alice@chatbot.local',
      password: 'password123',
      displayName: 'Alice',
    });
    expect(registered.account.username).toBe('alice');

    expect(calls[1]?.headers['Authorization']).toBe('Bearer jwt-login-token');
    expect(calls[2]?.body).toEqual({
      name: 'MacBook Daemon',
      expiresInDays: 30,
    });
    expect(calls[4]?.method).toBe('DELETE');
    expect(calls[4]?.url).toBe(
      'http://127.0.0.1:8888/api/v1/auth/tokens/pat-1'
    );
    expect(calls[6]?.headers['Authorization']).toBeUndefined();
    expect(calls.every((c) => c.credentials === 'include')).toBe(true);
  });

  it('returns null from getAuthSession on 401 without firing onUnauthorized, and fires onUnauthorized on protected 401', async () => {
    const onUnauthorized = vi.fn();
    const createdSources: FakeEventSource[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/login')) {
        return createJsonResponse({
          code: 200,
          data: {
            token: 'jwt-valid',
            account: DEMO_ACCOUNT,
            workspaces: [],
          },
        });
      }
      return createJsonResponse(
        { code: 401, reason: 'UNAUTHORIZED', msg: '需要有效的 Bearer token' },
        401
      );
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:8888',
      fetchImpl: fetchMock,
      onUnauthorized,
      eventSourceFactory: (url) => {
        const src = new FakeEventSource(url);
        createdSources.push(src);
        return src;
      },
    });

    // Unauthenticated /auth/me returns null cleanly without invoking onUnauthorized
    const session = await transport.getAuthSession();
    expect(session).toBeNull();
    expect(onUnauthorized).not.toHaveBeenCalled();

    // Login + open SSE, then hit a 401 on a protected endpoint
    await transport.login('lin@chatbot.local', 'password123');
    const unsubscribe = transport.subscribe(() => undefined);
    expect(createdSources).toHaveLength(1);
    expect(createdSources[0]?.closed).toBe(false);

    await expect(transport.listGroups()).rejects.toMatchObject({
      name: 'HttpTransportError',
      httpStatus: 401,
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(createdSources[0]?.closed).toBe(true);

    unsubscribe();
  });

  it('supports scoped listGroups/listAvailableAgents and workspace agent mount/unmount endpoints', async () => {
    const calls: CapturedCall[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers, credentials: init?.credentials });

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
            mountedWorkspaceIds:
              method === 'POST' ? ['ws-default', 'ws-lab'] : ['ws-default'],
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
    const mounted = await transport.mountAgentToWorkspace(
      'ws-lab',
      'agent-claude'
    );
    const unmounted = await transport.unmountAgentFromWorkspace(
      'ws-lab',
      'agent-claude'
    );

    expect(mounted.mountedWorkspaceIds).toEqual(['ws-default', 'ws-lab']);
    expect(unmounted.mountedWorkspaceIds).toEqual(['ws-default']);

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET http://127.0.0.1:8888/api/v1/groups?scope=all',
      'GET http://127.0.0.1:8888/api/v1/groups?workspaceId=ws-lab',
      'GET http://127.0.0.1:8888/api/v1/agents?scope=all',
      'GET http://127.0.0.1:8888/api/v1/agents?workspaceId=ws-lab',
      'POST http://127.0.0.1:8888/api/v1/workspaces/ws-lab/agents/agent-claude',
      'DELETE http://127.0.0.1:8888/api/v1/workspaces/ws-lab/agents/agent-claude',
    ]);
  });

  it('throws HttpTransportError when response envelope code is non-200', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      createJsonResponse(
        { code: 403, reason: 'FORBIDDEN', msg: '无权修改该 Agent 环境变量' },
        403
      )
    );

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

  it('subscribes via EventSource with cookie-only URL by default, appends token after login, keeps stream open on workspace switch, and closes cleanly', async () => {
    const createdSources: FakeEventSource[] = [];
    const fetchMock = vi.fn<typeof fetch>(async () =>
      createJsonResponse({
        code: 200,
        data: {
          token: 'jwt-sse+1',
          account: DEMO_ACCOUNT,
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

    // Cookie-only subscription opens immediately without any token query param
    expect(createdSources).toHaveLength(1);
    expect(createdSources[0]?.url).toBe(
      'http://localhost:8888/api/v1/events/stream?workspaceId=all'
    );

    // Logging in reconnects SSE with optional token query parameter
    await transport.login('lin@chatbot.local', 'password123');
    expect(createdSources).toHaveLength(2);
    expect(createdSources[0]?.closed).toBe(true);
    expect(createdSources[1]?.url).toBe(
      'http://localhost:8888/api/v1/events/stream?workspaceId=all&token=jwt-sse%2B1'
    );

    createdSources[1]?.emit({
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-1',
      partType: 'reasoning',
      textDelta: '核对边界',
    });
    createdSources[1]?.emit({
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-1',
      partType: 'tool-call-start',
      toolCallId: 'tc-9',
      toolName: 'inspect_workspace_context',
      argsText: '{"groupId":"grp-1"}',
    });
    createdSources[1]?.emit({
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
    expect(createdSources).toHaveLength(2);
    expect(createdSources[1]?.closed).toBe(false);

    unsubscribe();
    expect(createdSources[1]?.closed).toBe(true);
  });

  it('safely ignores malformed or unknown SSE event payloads', () => {
    expect(parseRealtimeEventPayload('not-json')).toBeNull();
    expect(
      parseRealtimeEventPayload(JSON.stringify({ type: 'unknown' }))
    ).toBeNull();
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({ type: 'issue.statuses.updated', statuses: [] })
      )
    ).toEqual({
      type: 'issue.statuses.updated',
      statuses: [],
    });
  });

  it('parses group.read SSE events with optional readerId', () => {
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'group.read',
          groupId: 'grp-arch',
          readSeq: 12,
          readerId: 'agent-claude',
        })
      )
    ).toEqual({
      type: 'group.read',
      groupId: 'grp-arch',
      readSeq: 12,
      readerId: 'agent-claude',
    });

    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'group.read',
          groupId: 'grp-arch',
          readSeq: 12,
        })
      )
    ).toEqual({
      type: 'group.read',
      groupId: 'grp-arch',
      readSeq: 12,
    });

    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'group.read',
          groupId: 'grp-arch',
          readSeq: 12,
          readerId: '   ',
        })
      )
    ).toEqual({
      type: 'group.read',
      groupId: 'grp-arch',
      readSeq: 12,
    });
  });

  it('parses message.part.delta SSE events with and without parentCallId', () => {
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'message.part.delta',
          groupId: 'grp-arch',
          messageId: 'msg-1',
          partType: 'tool-call-start',
          toolCallId: 'tc-child-1',
          toolName: 'read_file',
          argsText: '{"path":"a.ts"}',
          parentCallId: '  tc-parent-1  ',
        })
      )
    ).toEqual({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-1',
      partType: 'tool-call-start',
      delta: undefined,
      toolCallId: 'tc-child-1',
      toolName: 'read_file',
      argsText: '{"path":"a.ts"}',
      result: undefined,
      isError: undefined,
      parentCallId: 'tc-parent-1',
    });

    const withoutParent = parseRealtimeEventPayload(
      JSON.stringify({
        type: 'message.part.delta',
        groupId: 'grp-arch',
        messageId: 'msg-1',
        partType: 'text',
        textDelta: 'top-level chunk',
      })
    );
    expect(withoutParent).toEqual({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-1',
      partType: 'text',
      delta: 'top-level chunk',
      toolCallId: undefined,
      toolName: undefined,
      argsText: undefined,
      result: undefined,
      isError: undefined,
    });
    expect(withoutParent && 'parentCallId' in withoutParent).toBe(false);

    const blankParent = parseRealtimeEventPayload(
      JSON.stringify({
        type: 'message.part.delta',
        groupId: 'grp-arch',
        messageId: 'msg-1',
        partType: 'reasoning',
        textDelta: 'thinking',
        parentCallId: '   ',
      })
    );
    expect(blankParent && 'parentCallId' in blankParent).toBe(false);
  });

  it('uploads files via multipart FormData without manual Content-Type and unwraps UploadedFileResult', async () => {
    const captured: Array<{
      readonly url: string;
      readonly method: string;
      readonly headers: Record<string, string>;
      readonly credentials?: RequestCredentials;
      readonly body: BodyInit | null | undefined;
    }> = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      captured.push({
        url,
        method,
        headers,
        credentials: init?.credentials,
        body: init?.body,
      });

      if (url.endsWith('/api/v1/auth/login')) {
        return createJsonResponse({
          code: 200,
          data: {
            token: 'jwt-upload-token',
            account: DEMO_ACCOUNT,
            workspaces: [],
          },
        });
      }

      if (url.endsWith('/api/v1/uploads') && method === 'POST') {
        return createJsonResponse({
          code: 200,
          data: {
            id: 'upl-abc123',
            name: 'photo.png',
            mimeType: 'image/png',
            size: 12,
            url: '/api/v1/uploads/upl-abc123/photo.png',
          },
        });
      }

      return createJsonResponse({ code: 200, data: {} });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      workspaceId: 'ws-alpha',
      fetchImpl: fetchMock,
    });

    await transport.login('lin@chatbot.local', 'password123');
    const file = new File(['png-content!'], 'photo.png', { type: 'image/png' });
    const uploaded = await transport.uploadFile(file);

    expect(uploaded).toEqual({
      id: 'upl-abc123',
      name: 'photo.png',
      mimeType: 'image/png',
      size: 12,
      url: '/api/v1/uploads/upl-abc123/photo.png',
    });

    const uploadCall = captured[1];
    expect(uploadCall?.method).toBe('POST');
    expect(uploadCall?.url).toBe('http://127.0.0.1:7900/api/v1/uploads');
    expect(uploadCall?.credentials).toBe('include');
    expect(uploadCall?.headers['X-Workspace-ID']).toBe('ws-alpha');
    expect(uploadCall?.headers['Authorization']).toBe(
      'Bearer jwt-upload-token'
    );
    expect(uploadCall?.headers['Content-Type']).toBeUndefined();
    expect(uploadCall?.body).toBeInstanceOf(FormData);
    const form = uploadCall?.body as FormData;
    const sentFile = form.get('file');
    expect(sentFile).toBeInstanceOf(File);
    expect((sentFile as File).name).toBe('photo.png');
  });

  it('lists live daemon runtime status from GET /api/v1/daemon/status', async () => {
    const calls: CapturedCall[] = [];
    let callIndex = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers, credentials: init?.credentials });

      callIndex += 1;
      if (callIndex === 1) {
        return createJsonResponse({
          code: 200,
          data: {
            runtimes: [
              {
                runtimeId: 'rt-claude-1',
                agentId: 'agent-claude',
                platform: 'claude',
                daemonId: 'daemon-macbook',
                online: true,
              },
              {
                runtimeId: 'rt-codex-1',
                agentId: 'agent-codex',
                platform: 'codex',
                daemonId: 'daemon-macbook',
                online: true,
              },
            ],
          },
        });
      }

      return createJsonResponse({ code: 200, data: {} });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      fetchImpl: fetchMock,
    });

    const runtimes = await transport.listDaemonStatus();
    expect(runtimes).toEqual([
      {
        runtimeId: 'rt-claude-1',
        agentId: 'agent-claude',
        platform: 'claude',
        daemonId: 'daemon-macbook',
        online: true,
      },
      {
        runtimeId: 'rt-codex-1',
        agentId: 'agent-codex',
        platform: 'codex',
        daemonId: 'daemon-macbook',
        online: true,
      },
    ]);

    const emptyRuntimes = await transport.listDaemonStatus();
    expect(emptyRuntimes).toEqual([]);

    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.url).toBe('http://127.0.0.1:7900/api/v1/daemon/status');
    expect(calls[0]?.credentials).toBe('include');
  });

  it('creates an agent via POST /api/v1/agents with optional runtime binding and group attachment', async () => {
    const calls: CapturedCall[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({
        url,
        method,
        headers,
        credentials: init?.credentials,
        body,
      });

      if (url.endsWith('/api/v1/agents') && method === 'POST') {
        return createJsonResponse({
          code: 200,
          data: {
            kind: 'agent',
            id: 'agent-custom-1',
            name: 'Claude 前端评审',
            platform: 'claude',
            badge: 'Claude',
            wakeState: 'online',
            runtimeId: 'rt-claude-1',
            intro: '专注前端性能优化与代码审查',
            instructions: '仅输出可执行建议',
            model: 'claude-sonnet-4-6',
          },
        });
      }
      return createJsonResponse({ code: 200, data: {} });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      workspaceId: 'ws-alpha',
      fetchImpl: fetchMock,
    });

    const created = await transport.createAgent({
      name: 'Claude 前端评审',
      platform: 'claude',
      runtimeId: 'rt-claude-1',
      intro: '专注前端性能优化与代码审查',
      instructions: '仅输出可执行建议',
      model: 'claude-sonnet-4-6',
      groupId: 'grp-arch',
    });

    expect(created.id).toBe('agent-custom-1');
    expect(created.wakeState).toBe('online');
    expect(created.runtimeId).toBe('rt-claude-1');

    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe('http://127.0.0.1:7900/api/v1/agents');
    expect(calls[0]?.body).toEqual({
      name: 'Claude 前端评审',
      platform: 'claude',
      runtimeId: 'rt-claude-1',
      intro: '专注前端性能优化与代码审查',
      instructions: '仅输出可执行建议',
      model: 'claude-sonnet-4-6',
      groupId: 'grp-arch',
    });
  });

  it('auto-reconnects EventSource with bounded backoff on CLOSED error, resumes SSE delivery, and cancels timer on unsubscribe', () => {
    vi.useFakeTimers();
    try {
      const createdSources: FakeEventSource[] = [];
      const transport = new HttpChatTransport({
        baseUrl: 'http://localhost:8888',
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

      expect(createdSources).toHaveLength(1);

      // Browser-managed CONNECTING (readyState: 0) error does not close or duplicate the source
      createdSources[0]?.emitError(0);
      vi.advanceTimersByTime(5000);
      expect(createdSources).toHaveLength(1);
      expect(createdSources[0]?.closed).toBe(false);

      // 1st CLOSED (readyState: 2) error -> closes dead source and schedules 1000ms reconnect
      createdSources[0]?.emitError(2);
      expect(createdSources[0]?.closed).toBe(true);
      vi.advanceTimersByTime(999);
      expect(createdSources).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(createdSources).toHaveLength(2);

      // 2nd consecutive CLOSED error -> 2000ms backoff
      createdSources[1]?.emitError(2);
      expect(createdSources[1]?.closed).toBe(true);
      vi.advanceTimersByTime(1999);
      expect(createdSources).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(createdSources).toHaveLength(3);

      // 3rd consecutive CLOSED error -> 5000ms max backoff
      createdSources[2]?.emitError(2);
      vi.advanceTimersByTime(4999);
      expect(createdSources).toHaveLength(3);
      vi.advanceTimersByTime(1);
      expect(createdSources).toHaveLength(4);

      // Successful open + SSE event resets backoff and resumes delivery
      createdSources[3]?.emitOpen();
      createdSources[3]?.emit({
        type: 'agent.thinking',
        groupId: 'grp-1',
        agentId: 'agent-claude',
        thinking: true,
      });
      expect(received).toEqual([
        {
          type: 'agent.thinking',
          groupId: 'grp-1',
          agentId: 'agent-claude',
          thinking: true,
        },
      ]);

      // Subsequent CLOSED error uses reset 1000ms delay, and unsubscribe cancels the pending timer
      createdSources[3]?.emitError(2);
      expect(createdSources[3]?.closed).toBe(true);
      vi.advanceTimersByTime(500);
      unsubscribe();

      vi.advanceTimersByTime(10_000);
      expect(createdSources).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('parses schedule.updated and schedule.deleted SSE payloads and rejects malformed ones', () => {
    const sampleJob = {
      id: 'sched-1',
      workspaceId: 'ws-default',
      groupId: 'grp-arch',
      name: '每日构建巡检',
      prompt: '检查今日 CI 状态并汇总异常',
      agentId: 'agent-claude',
      agentName: 'Claude 架构师',
      ownerId: 'user-self',
      scheduleType: 'cron' as const,
      cronExpr: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      enabled: true,
      nextRunAt: '2026-12-11T01:00:00.000Z',
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      createdAt: '2026-12-10T01:00:00.000Z',
      updatedAt: '2026-12-10T01:00:00.000Z',
    };

    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'schedule.updated',
          groupId: 'grp-arch',
          job: sampleJob,
        })
      )
    ).toEqual({
      type: 'schedule.updated',
      groupId: 'grp-arch',
      job: sampleJob,
    });

    // Falls back to job.groupId when top-level groupId is omitted
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'schedule.updated',
          job: sampleJob,
        })
      )
    ).toEqual({
      type: 'schedule.updated',
      groupId: 'grp-arch',
      job: sampleJob,
    });

    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'schedule.deleted',
          groupId: 'grp-arch',
          jobId: 'sched-1',
        })
      )
    ).toEqual({
      type: 'schedule.deleted',
      groupId: 'grp-arch',
      jobId: 'sched-1',
    });

    // Rejects malformed schedule events
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({ type: 'schedule.updated', groupId: 'grp-arch' })
      )
    ).toBeNull();
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({ type: 'schedule.updated', job: { id: 'sched-1' } })
      )
    ).toBeNull();
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({ type: 'schedule.deleted', groupId: 'grp-arch' })
      )
    ).toBeNull();
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'schedule.deleted',
          groupId: '',
          jobId: 'sched-1',
        })
      )
    ).toBeNull();
  });

  it('performs group schedule CRUD, manual run, and runs listing with both envelope and array unpacking', async () => {
    const calls: CapturedCall[] = [];
    let listSchedulesCount = 0;
    let listRunsCount = 0;

    const sampleJob = {
      id: 'sched-1',
      workspaceId: 'ws-alpha',
      groupId: 'grp/arch',
      name: '每日站会提醒',
      prompt: '总结昨日提交与今日待办',
      agentId: 'agent-claude',
      agentName: 'Claude 架构师',
      ownerId: 'user-self',
      scheduleType: 'interval' as const,
      intervalMinutes: 60,
      timezone: 'Asia/Shanghai',
      enabled: true,
      nextRunAt: '2026-12-10T10:00:00.000Z',
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      createdAt: '2026-12-10T09:00:00.000Z',
      updatedAt: '2026-12-10T09:00:00.000Z',
    };

    const updatedJob = {
      ...sampleJob,
      enabled: false,
      nextRunAt: null,
      updatedAt: '2026-12-10T09:05:00.000Z',
    };

    const sampleRun = {
      id: 'run-1',
      jobId: 'sched-1',
      groupId: 'grp/arch',
      agentId: 'agent-claude',
      triggerType: 'manual' as const,
      status: 'succeeded' as const,
      messageId: 'msg-42',
      startedAt: '2026-12-10T09:06:00.000Z',
      finishedAt: '2026-12-10T09:06:02.000Z',
      durationMs: 2000,
    };

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({
        url,
        method,
        headers,
        credentials: init?.credentials,
        body,
      });

      if (url.endsWith('/schedules') && method === 'GET') {
        listSchedulesCount += 1;
        return createJsonResponse({
          code: 200,
          data: listSchedulesCount === 1 ? { jobs: [sampleJob] } : [sampleJob],
        });
      }
      if (url.endsWith('/schedules') && method === 'POST') {
        return createJsonResponse({ code: 200, data: sampleJob });
      }
      if (url.endsWith('/schedules/sched-1') && method === 'PATCH') {
        return createJsonResponse({ code: 200, data: updatedJob });
      }
      if (url.endsWith('/schedules/sched-1/run') && method === 'POST') {
        return createJsonResponse({ code: 200, data: sampleRun });
      }
      if (url.endsWith('/schedules/sched-1/runs') && method === 'GET') {
        listRunsCount += 1;
        return createJsonResponse({
          code: 200,
          data: listRunsCount === 1 ? { runs: [sampleRun] } : [sampleRun],
        });
      }
      if (url.endsWith('/schedules/sched-1') && method === 'DELETE') {
        return createJsonResponse({ code: 200, data: { deleted: true } });
      }
      return createJsonResponse({ code: 200, data: {} });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      workspaceId: 'ws-alpha',
      fetchImpl: fetchMock,
    });

    const created = await transport.createGroupSchedule('grp/arch', {
      name: '每日站会提醒',
      prompt: '总结昨日提交与今日待办',
      agentId: 'agent-claude',
      scheduleType: 'interval',
      intervalMinutes: 60,
      timezone: 'Asia/Shanghai',
      enabled: true,
    });
    expect(created).toEqual(sampleJob);

    const listedFromObject = await transport.listGroupSchedules('grp/arch');
    expect(listedFromObject).toEqual([sampleJob]);

    const listedFromArray = await transport.listGroupSchedules('grp/arch');
    expect(listedFromArray).toEqual([sampleJob]);

    const patched = await transport.updateGroupSchedule('grp/arch', 'sched-1', {
      enabled: false,
    });
    expect(patched).toEqual(updatedJob);

    const run = await transport.runGroupScheduleNow('grp/arch', 'sched-1');
    expect(run).toEqual(sampleRun);

    const runsFromObject = await transport.listScheduledJobRuns(
      'grp/arch',
      'sched-1'
    );
    expect(runsFromObject).toEqual([sampleRun]);

    const runsFromArray = await transport.listScheduledJobRuns(
      'grp/arch',
      'sched-1'
    );
    expect(runsFromArray).toEqual([sampleRun]);

    await transport.deleteGroupSchedule('grp/arch', 'sched-1');

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST http://127.0.0.1:7900/api/v1/groups/grp%2Farch/schedules',
      'GET http://127.0.0.1:7900/api/v1/groups/grp%2Farch/schedules',
      'GET http://127.0.0.1:7900/api/v1/groups/grp%2Farch/schedules',
      'PATCH http://127.0.0.1:7900/api/v1/groups/grp%2Farch/schedules/sched-1',
      'POST http://127.0.0.1:7900/api/v1/groups/grp%2Farch/schedules/sched-1/run',
      'GET http://127.0.0.1:7900/api/v1/groups/grp%2Farch/schedules/sched-1/runs',
      'GET http://127.0.0.1:7900/api/v1/groups/grp%2Farch/schedules/sched-1/runs',
      'DELETE http://127.0.0.1:7900/api/v1/groups/grp%2Farch/schedules/sched-1',
    ]);
    expect(calls[0]?.body).toEqual({
      name: '每日站会提醒',
      prompt: '总结昨日提交与今日待办',
      agentId: 'agent-claude',
      scheduleType: 'interval',
      intervalMinutes: 60,
      timezone: 'Asia/Shanghai',
      enabled: true,
    });
    expect(calls[3]?.body).toEqual({ enabled: false });
  });

  it('removes a workspace member via DELETE /api/v1/workspaces/:id/members/:userId and returns unmountedAgentIds', async () => {
    const calls: CapturedCall[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers, credentials: init?.credentials });

      return createJsonResponse({
        code: 200,
        data: {
          workspaceId: 'ws/alpha',
          removedUserId: 'user/yun',
          unmountedAgentIds: ['agent-yun-1', 'agent-yun-2'],
        },
      });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      workspaceId: 'ws-default',
      fetchImpl: fetchMock,
    });

    const result = await transport.removeWorkspaceMember(
      'ws/alpha',
      'user/yun'
    );

    expect(result).toEqual({
      workspaceId: 'ws/alpha',
      removedUserId: 'user/yun',
      unmountedAgentIds: ['agent-yun-1', 'agent-yun-2'],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('DELETE');
    expect(calls[0]?.url).toBe(
      'http://127.0.0.1:7900/api/v1/workspaces/ws%2Falpha/members/user%2Fyun'
    );
    expect(calls[0]?.credentials).toBe('include');
  });

  it('calls contacts search, sendFriendRequest, removeFriend endpoints and parses contacts.updated SSE event', async () => {
    const calls: CapturedCall[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({
        url,
        method,
        headers,
        credentials: init?.credentials,
        body,
      });

      if (url.includes('/api/v1/contacts/search')) {
        return createJsonResponse({
          code: 200,
          data: [
            {
              sender: { kind: 'human', id: 'human-suhang', name: '苏杭' },
              relation: 'none',
            },
          ],
        });
      }
      if (url.endsWith('/api/v1/contacts/friend-requests') && method === 'POST') {
        return createJsonResponse({
          code: 200,
          data: {
            request: {
              id: 'fr-99',
              from: { kind: 'agent', id: 'agent-claude', name: 'Claude 架构师', platform: 'claude', badge: 'Claude', wakeState: 'online' },
              to: { kind: 'human', id: 'human-suhang', name: '苏杭' },
              note: '一起协作',
              createdAt: '2026-12-11T00:00:00.000Z',
            },
            autoAccepted: false,
          },
        });
      }
      if (url.includes('/api/v1/contacts/friends/') && method === 'DELETE') {
        return createJsonResponse({ code: 200, data: { deleted: true } });
      }
      return createJsonResponse({ code: 200, data: {} });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      workspaceId: 'ws-default',
      fetchImpl: fetchMock,
    });

    const results = await transport.searchContacts('苏杭', 'agent-claude');
    expect(results).toHaveLength(1);
    expect(results[0]?.sender.id).toBe('human-suhang');
    expect(results[0]?.relation).toBe('none');

    const sent = await transport.sendFriendRequest({
      fromId: 'agent-claude',
      toId: 'human-suhang',
      note: '一起协作',
    });
    expect(sent.request.id).toBe('fr-99');
    expect(sent.autoAccepted).toBe(false);

    await transport.removeFriend('human-suhang', 'agent-claude');

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET http://127.0.0.1:7900/api/v1/contacts/search?q=%E8%8B%8F%E6%9D%AD&forMemberId=agent-claude',
      'POST http://127.0.0.1:7900/api/v1/contacts/friend-requests',
      'DELETE http://127.0.0.1:7900/api/v1/contacts/friends/human-suhang?ownerId=agent-claude',
    ]);
    expect(calls[1]?.body).toEqual({
      fromId: 'agent-claude',
      toId: 'human-suhang',
      note: '一起协作',
    });

    const parsed = parseRealtimeEventPayload(
      JSON.stringify({
        type: 'contacts.updated',
        reason: 'friend_request_created',
        affectedUserIds: ['human-self', 'human-suhang'],
        request: {
          id: 'fr-100',
          from: { kind: 'human', id: 'human-suhang', name: '苏杭' },
          to: { kind: 'human', id: 'human-self', name: '林深' },
          note: '你好',
          createdAt: '2026-12-11T00:00:00.000Z',
        },
      })
    );
    expect(parsed).toEqual({
      type: 'contacts.updated',
      reason: 'friend_request_created',
      affectedUserIds: ['human-self', 'human-suhang'],
      request: {
        id: 'fr-100',
        from: { kind: 'human', id: 'human-suhang', name: '苏杭' },
        to: { kind: 'human', id: 'human-self', name: '林深' },
        note: '你好',
        createdAt: '2026-12-11T00:00:00.000Z',
      },
    });

    const parsedJoined = parseRealtimeEventPayload(
      JSON.stringify({
        type: 'workspace.member.joined',
        workspaceId: 'ws-team-1',
        member: {
          id: 'wm-2',
          workspaceId: 'ws-team-1',
          userId: 'user-teammate',
          name: '魔方牛马',
          role: 'member',
          createdAt: '2026-12-14T09:00:49.000Z',
        },
      })
    );
    expect(parsedJoined).toEqual({
      type: 'workspace.member.joined',
      workspaceId: 'ws-team-1',
      member: {
        id: 'wm-2',
        workspaceId: 'ws-team-1',
        userId: 'user-teammate',
        name: '魔方牛马',
        role: 'member',
        createdAt: '2026-12-14T09:00:49.000Z',
      },
    });

    const parsedRemoved = parseRealtimeEventPayload(
      JSON.stringify({
        type: 'workspace.member.removed',
        workspaceId: 'ws-team-1',
        removedUserId: 'user-teammate',
        unmountedAgentIds: ['agent-codex'],
      })
    );
    expect(parsedRemoved).toEqual({
      type: 'workspace.member.removed',
      workspaceId: 'ws-team-1',
      removedUserId: 'user-teammate',
      unmountedAgentIds: ['agent-codex'],
    });
  });

  it('previews invites and cards, creates/resets group invites, and joins groups by invite code', async () => {
    const calls: CapturedCall[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, headers, credentials: init?.credentials, body });

      if (url.endsWith('/api/v1/invites/INV-AB12CD') && method === 'GET') {
        return createJsonResponse({
          code: 200,
          data: {
            kind: 'workspace',
            code: 'INV-AB12CD',
            valid: true,
            expired: false,
            workspaceId: 'ws-default',
            name: '核心研发空间',
            memberCount: 4,
          },
        });
      }
      if (url.endsWith('/api/v1/cards/u-ls8x2k') && method === 'GET') {
        return createJsonResponse({
          code: 200,
          data: {
            cardCode: 'u-ls8x2k',
            valid: true,
            kind: 'human',
            name: '林深',
          },
        });
      }
      if (url.endsWith('/api/v1/groups/grp-arch/invites') && method === 'POST') {
        return createJsonResponse({
          code: 200,
          data: {
            code: 'GRP-99AA88',
            groupId: 'grp-arch',
            expiresAt: '2026-12-18T00:00:00.000Z',
          },
        });
      }
      if (url.endsWith('/api/v1/groups/join') && method === 'POST') {
        return createJsonResponse({
          code: 200,
          data: {
            group: {
              id: 'grp-arch',
              name: '产品设计与架构评审',
              topic: '架构评审',
              unreadCount: 0,
              lastSeq: 0,
              readSeq: 0,
              members: [],
              updatedAt: '2026-12-11T00:00:00.000Z',
            },
            alreadyMember: false,
          },
        });
      }
      return createJsonResponse({ code: 200, data: {} });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      workspaceId: 'ws-default',
      fetchImpl: fetchMock,
    });

    const invPreview = await transport.previewInvite('INV-AB12CD');
    expect(invPreview.kind).toBe('workspace');
    expect(invPreview.name).toBe('核心研发空间');

    const cardPreview = await transport.previewCard('u-ls8x2k');
    expect(cardPreview.valid).toBe(true);
    expect(cardPreview.name).toBe('林深');

    const grpInvite = await transport.createGroupInvite('grp-arch', true);
    expect(grpInvite.code).toBe('GRP-99AA88');

    const joined = await transport.joinGroupByInvite('GRP-99AA88');
    expect(joined.group.id).toBe('grp-arch');
    expect(joined.alreadyMember).toBe(false);

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET http://127.0.0.1:7900/api/v1/invites/INV-AB12CD',
      'GET http://127.0.0.1:7900/api/v1/cards/u-ls8x2k',
      'POST http://127.0.0.1:7900/api/v1/groups/grp-arch/invites',
      'POST http://127.0.0.1:7900/api/v1/groups/join',
    ]);
    expect(calls[2]?.body).toEqual({ reset: true });
    expect(calls[3]?.body).toEqual({ code: 'GRP-99AA88' });
  });

  it('suppresses onUnauthorized on 401 for previewInvite/previewCard, encodes special chars, and reconnects active SSE on joinGroupByInvite', async () => {
    const onUnauthorized = vi.fn();
    const calls: CapturedCall[] = [];
    const createdSources: FakeEventSource[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, headers, credentials: init?.credentials, body });

      if (url.includes('/api/v1/invites/') || url.includes('/api/v1/cards/')) {
        return createJsonResponse(
          { code: 401, reason: 'UNAUTHORIZED', msg: '需要认证' },
          401
        );
      }
      if (url.endsWith('/api/v1/groups/join') && method === 'POST') {
        return createJsonResponse({
          code: 200,
          data: {
            group: {
              id: 'grp-joined',
              name: '新加入群聊',
              topic: '',
              unreadCount: 0,
              lastSeq: 0,
              readSeq: 0,
              members: [],
              updatedAt: '2026-12-11T00:00:00.000Z',
            },
            alreadyMember: false,
          },
        });
      }
      return createJsonResponse({ code: 200, data: {} });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      workspaceId: 'ws-default',
      fetchImpl: fetchMock,
      onUnauthorized,
      eventSourceFactory: (url) => {
        const src = new FakeEventSource(url);
        createdSources.push(src);
        return src;
      },
    });

    const unsubscribe = transport.subscribe(() => undefined);
    expect(createdSources).toHaveLength(1);
    expect(createdSources[0]?.closed).toBe(false);

    // 1. Public preview endpoints suppress onUnauthorized on 401 and keep SSE alive, while encoding special chars
    await expect(transport.previewInvite('INV/A B?c')).rejects.toMatchObject({
      name: 'HttpTransportError',
      httpStatus: 401,
    });
    await expect(transport.previewCard('u/foo+bar?x=1')).rejects.toMatchObject({
      name: 'HttpTransportError',
      httpStatus: 401,
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(createdSources[0]?.closed).toBe(false);
    expect(calls[0]?.url).toBe(
      'http://127.0.0.1:7900/api/v1/invites/INV%2FA%20B%3Fc'
    );
    expect(calls[1]?.url).toBe(
      'http://127.0.0.1:7900/api/v1/cards/u%2Ffoo%2Bbar%3Fx%3D1'
    );

    // 2. joinGroupByInvite reconnects the active SSE stream
    const joined = await transport.joinGroupByInvite('GRP-NEW123');
    expect(joined.group.id).toBe('grp-joined');
    expect(createdSources).toHaveLength(2);
    expect(createdSources[0]?.closed).toBe(true);
    expect(createdSources[1]?.closed).toBe(false);

    unsubscribe();
    expect(createdSources[1]?.closed).toBe(true);
  });

  it('forwards trimmed workdir on createIssue, omits blank workdir, and preserves workdir updates/clears on updateIssue', async () => {
    const calls: CapturedCall[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, headers, credentials: init?.credentials, body });

      if (url.endsWith('/api/v1/issues') && method === 'POST') {
        const sentBody = (body ?? {}) as Record<string, unknown>;
        return createJsonResponse({
          code: 200,
          data: {
            issue: {
              id: 'iss-wd-1',
              workspaceId: 'ws-alpha',
              identifier: 'TASK-9',
              title: String(sentBody['title'] ?? ''),
              description: '',
              status: 'todo',
              priority: 'medium',
              assigneeIds: ['agent-claude'],
              groupId: 'grp-iss-wd-1',
              chatMode: 'direct',
              ...(typeof sentBody['workdir'] === 'string'
                ? { workdir: sentBody['workdir'] }
                : {}),
              createdAt: '2026-12-12T00:00:00Z',
              updatedAt: '2026-12-12T00:00:00Z',
            },
            group: {
              id: 'grp-iss-wd-1',
              name: 'TASK-9',
              topic: '',
              unreadCount: 0,
              lastSeq: 1,
              readSeq: 1,
              members: [],
              updatedAt: '2026-12-12T00:00:00Z',
            },
            openingMessage: {
              id: 'm-wd-1',
              groupId: 'grp-iss-wd-1',
              seq: 1,
              opKey: 'op-wd-1',
              sender: { kind: 'human', id: 'user-self', name: '林深' },
              text: '创建任务 TASK-9',
              attachments: [],
              createdAt: '2026-12-12T00:00:00Z',
              status: 'sent',
            },
          },
        });
      }

      if (url.endsWith('/api/v1/issues/iss-wd-1') && method === 'PATCH') {
        const sentBody = (body ?? {}) as Record<string, unknown>;
        return createJsonResponse({
          code: 200,
          data: {
            issue: {
              id: 'iss-wd-1',
              workspaceId: 'ws-alpha',
              identifier: 'TASK-9',
              title: '带目录任务',
              description: '',
              status: 'todo',
              priority: 'medium',
              assigneeIds: ['agent-claude'],
              groupId: 'grp-iss-wd-1',
              chatMode: 'direct',
              ...(typeof sentBody['workdir'] === 'string' &&
              sentBody['workdir'].length > 0
                ? { workdir: sentBody['workdir'] }
                : {}),
              createdAt: '2026-12-12T00:00:00Z',
              updatedAt: '2026-12-12T00:01:00Z',
            },
          },
        });
      }

      return createJsonResponse({ code: 200, data: {} });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      workspaceId: 'ws-alpha',
      fetchImpl: fetchMock,
    });

    const createdWithWorkdir = await transport.createIssue({
      title: '带目录任务',
      assigneeIds: ['agent-claude'],
      workdir: '  /Users/dev/repos/chatbot  ',
    });
    expect(createdWithWorkdir.issue.workdir).toBe('/Users/dev/repos/chatbot');
    expect(calls[0]?.body).toEqual({
      title: '带目录任务',
      description: '',
      status: '',
      priority: 'medium',
      assigneeIds: ['agent-claude'],
      workdir: '/Users/dev/repos/chatbot',
    });

    await transport.createIssue({
      title: '空白目录任务',
      assigneeIds: ['agent-claude'],
      workdir: '   ',
    });
    expect(calls[1]?.body).toEqual({
      title: '空白目录任务',
      description: '',
      status: '',
      priority: 'medium',
      assigneeIds: ['agent-claude'],
    });
    expect('workdir' in ((calls[1]?.body ?? {}) as Record<string, unknown>)).toBe(
      false
    );

    const updatedWorkdir = await transport.updateIssue('iss-wd-1', {
      workdir: '/Users/dev/repos/other-repo',
    });
    expect(updatedWorkdir.issue.workdir).toBe('/Users/dev/repos/other-repo');
    expect(calls[2]?.body).toEqual({ workdir: '/Users/dev/repos/other-repo' });

    const clearedWorkdir = await transport.updateIssue('iss-wd-1', {
      workdir: '',
    });
    expect(clearedWorkdir.issue.workdir).toBeUndefined();
    expect(calls[3]?.body).toEqual({ workdir: '' });

    await transport.updateIssue('iss-wd-1', { status: 'done' });
    expect(calls[4]?.body).toEqual({ status: 'done' });
    expect('workdir' in ((calls[4]?.body ?? {}) as Record<string, unknown>)).toBe(
      false
    );
  });

  it('forwards optional workdir on createAgent and updateAgentConfig including explicit clear', async () => {
    const calls: CapturedCall[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      calls.push({ url, method, headers, credentials: init?.credentials, body });

      if (url.endsWith('/api/v1/agents') && method === 'POST') {
        const sentBody = (body ?? {}) as Record<string, unknown>;
        return createJsonResponse({
          code: 200,
          data: {
            kind: 'agent',
            id: 'agent-wd-1',
            name: String(sentBody['name'] ?? ''),
            platform: String(sentBody['platform'] ?? 'claude'),
            badge: 'Claude',
            wakeState: 'online',
            ...(typeof sentBody['workdir'] === 'string'
              ? { workdir: sentBody['workdir'] }
              : {}),
          },
        });
      }

      if (url.endsWith('/api/v1/agents/agent-wd-1/config') && method === 'PATCH') {
        const sentBody = (body ?? {}) as Record<string, unknown>;
        return createJsonResponse({
          code: 200,
          data: {
            kind: 'agent',
            id: 'agent-wd-1',
            name: '带目录 Agent',
            platform: 'claude',
            badge: 'Claude',
            wakeState: 'online',
            ...(typeof sentBody['workdir'] === 'string' &&
            sentBody['workdir'].length > 0
              ? { workdir: sentBody['workdir'] }
              : {}),
          },
        });
      }

      return createJsonResponse({ code: 200, data: {} });
    });

    const transport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      workspaceId: 'ws-alpha',
      fetchImpl: fetchMock,
    });

    const createdWithWorkdir = await transport.createAgent({
      name: '带目录 Agent',
      platform: 'claude',
      workdir: '  /Users/dev/repos/chatbot  ',
    });
    expect(createdWithWorkdir.workdir).toBe('/Users/dev/repos/chatbot');
    expect(calls[0]?.body).toEqual({
      name: '带目录 Agent',
      platform: 'claude',
      workdir: '/Users/dev/repos/chatbot',
    });

    await transport.createAgent({
      name: '空白目录 Agent',
      platform: 'claude',
      workdir: '   ',
    });
    expect(calls[1]?.body).toEqual({
      name: '空白目录 Agent',
      platform: 'claude',
    });
    expect('workdir' in ((calls[1]?.body ?? {}) as Record<string, unknown>)).toBe(
      false
    );

    const updatedWorkdir = await transport.updateAgentConfig('agent-wd-1', {
      workdir: '/Users/dev/repos/backend',
    });
    expect(updatedWorkdir.workdir).toBe('/Users/dev/repos/backend');
    expect(calls[2]?.body).toEqual({ workdir: '/Users/dev/repos/backend' });

    const clearedWorkdir = await transport.updateAgentConfig('agent-wd-1', {
      workdir: '',
    });
    expect(clearedWorkdir.workdir).toBeUndefined();
    expect(calls[3]?.body).toEqual({ workdir: '' });

    await transport.updateAgentConfig('agent-wd-1', { model: 'claude-sonnet-4-6' });
    expect(calls[4]?.body).toEqual({ model: 'claude-sonnet-4-6' });
    expect('workdir' in ((calls[4]?.body ?? {}) as Record<string, unknown>)).toBe(
      false
    );
  });

  it('keeps SSE alive on ping heartbeats without emitting ping to domain listeners', () => {
    vi.useFakeTimers();
    try {
      const createdSources: FakeEventSource[] = [];
      const transport = new HttpChatTransport({
        baseUrl: 'http://localhost:8888',
        sseHeartbeatTimeoutMs: 500,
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

      expect(createdSources).toHaveLength(1);
      createdSources[0]?.emitOpen();
      expect(received).toEqual([]);

      // Periodic ping heartbeats keep the same EventSource alive well past 500ms
      for (let i = 0; i < 4; i += 1) {
        vi.advanceTimersByTime(350);
        createdSources[0]?.emit({ type: 'ping' });
      }

      expect(createdSources).toHaveLength(1);
      expect(createdSources[0]?.closed).toBe(false);
      expect(received).toEqual([]);

      unsubscribe();
      expect(createdSources[0]?.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tears down zombie SSE streams on heartbeat timeout, reconnects, and emits stream.reconnected on subsequent open', () => {
    vi.useFakeTimers();
    try {
      const createdSources: FakeEventSource[] = [];
      const transport = new HttpChatTransport({
        baseUrl: 'http://localhost:8888',
        sseHeartbeatTimeoutMs: 500,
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

      expect(createdSources).toHaveLength(1);
      createdSources[0]?.emitOpen();
      expect(received).toEqual([]);

      // Silence for 499ms keeps the stream open; at 500ms watchdog tears down zombie stream
      vi.advanceTimersByTime(499);
      expect(createdSources[0]?.closed).toBe(false);
      vi.advanceTimersByTime(1);
      expect(createdSources[0]?.closed).toBe(true);
      expect(createdSources).toHaveLength(1);

      // Reconnect timer opens fresh EventSource after 1000ms backoff
      vi.advanceTimersByTime(1000);
      expect(createdSources).toHaveLength(2);
      expect(createdSources[1]?.closed).toBe(false);

      // Second open notifies listeners with stream.reconnected
      createdSources[1]?.emitOpen();
      expect(received).toEqual([{ type: 'stream.reconnected' }]);

      // Unsubscribing resets session state so a fresh subscribe does not emit stream.reconnected on first open
      unsubscribe();
      expect(createdSources[1]?.closed).toBe(true);

      const unsubscribeAgain = transport.subscribe((event) => {
        received.push(event);
      });
      expect(createdSources).toHaveLength(3);
      createdSources[2]?.emitOpen();
      expect(received).toEqual([{ type: 'stream.reconnected' }]);

      unsubscribeAgain();
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers a dead SSE connection on sendMessage and reconnects immediately on browser online event', async () => {
    vi.useFakeTimers();
    const onlineListeners = new Set<() => void>();
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        addEventListener: (event: string, fn: () => void) => {
          if (event === 'online') {
            onlineListeners.add(fn);
          }
        },
        removeEventListener: (event: string, fn: () => void) => {
          if (event === 'online') {
            onlineListeners.delete(fn);
          }
        },
      },
    });

    try {
      const createdSources: FakeEventSource[] = [];
      const fetchMock = vi.fn<typeof fetch>(async () =>
        createJsonResponse({
          code: 200,
          data: {
            id: 'msg-sent-1',
            groupId: 'grp-1',
            seq: 2,
            opKey: 'op-1',
            sender: { kind: 'human', id: 'user-self', name: '林深' },
            text: 'hello',
            attachments: [],
            createdAt: '2026-12-12T00:00:00Z',
            status: 'sent',
          },
        })
      );

      const transport = new HttpChatTransport({
        baseUrl: 'http://localhost:8888',
        sseHeartbeatTimeoutMs: 500,
        fetchImpl: fetchMock,
        eventSourceFactory: (url) => {
          const src = new FakeEventSource(url);
          createdSources.push(src);
          return src;
        },
      });

      const unsubscribe = transport.subscribe(() => undefined);
      expect(createdSources).toHaveLength(1);
      expect(onlineListeners.size).toBe(1);

      // Force a CLOSED error so transport enters reconnect backoff
      createdSources[0]?.emitError(2);
      expect(createdSources[0]?.closed).toBe(true);
      expect(createdSources).toHaveLength(1);

      // Firing browser 'online' bypasses remaining backoff and reconnects immediately
      for (const listener of [...onlineListeners]) {
        listener();
      }
      expect(createdSources).toHaveLength(2);
      expect(createdSources[1]?.closed).toBe(false);

      // Simulate silently closed EventSource (readyState === 2) -> sendMessage recovers it
      const secondSource = createdSources[1];
      expect(secondSource).toBeDefined();
      if (secondSource) {
        secondSource.readyState = 2;
      }
      await transport.sendMessage({ groupId: 'grp-1', text: 'hello' });
      expect(createdSources).toHaveLength(3);

      unsubscribe();
      expect(onlineListeners.size).toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
      vi.useRealTimers();
    }
  });

  it('parses issue.deleted SSE payloads with optional workspaceId and groupId and rejects missing issueId', () => {
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'issue.deleted',
          workspaceId: 'ws-default',
          issueId: 'issue-42',
          groupId: 'grp-issue-42',
        })
      )
    ).toEqual({
      type: 'issue.deleted',
      workspaceId: 'ws-default',
      issueId: 'issue-42',
      groupId: 'grp-issue-42',
    });

    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'issue.deleted',
          issueId: 'issue-99',
        })
      )
    ).toEqual({
      type: 'issue.deleted',
      issueId: 'issue-99',
    });

    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'issue.deleted',
          issueId: '   ',
        })
      )
    ).toBeNull();
  });

  it('parses group.dissolved SSE payloads with optional workspaceId and rejects missing groupId', () => {
    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'group.dissolved',
          workspaceId: 'ws-default',
          groupId: 'grp-arch',
        })
      )
    ).toEqual({
      type: 'group.dissolved',
      workspaceId: 'ws-default',
      groupId: 'grp-arch',
    });

    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'group.dissolved',
          groupId: 'grp-solo',
        })
      )
    ).toEqual({
      type: 'group.dissolved',
      groupId: 'grp-solo',
    });

    expect(
      parseRealtimeEventPayload(
        JSON.stringify({
          type: 'group.dissolved',
          groupId: '   ',
        })
      )
    ).toBeNull();
  });

  it('reconnects immediately on document visibilitychange (visible) and window focus when stale or closed, and probes /api/v1/auth/me after consecutive SSE errors', async () => {
    vi.useFakeTimers();
    const windowListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;
    let visibilityState: DocumentVisibilityState = 'hidden';

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        addEventListener: (event: string, fn: () => void) => {
          const set = windowListeners.get(event) ?? new Set();
          set.add(fn);
          windowListeners.set(event, set);
        },
        removeEventListener: (event: string, fn: () => void) => {
          windowListeners.get(event)?.delete(fn);
        },
      },
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get visibilityState() {
          return visibilityState;
        },
        addEventListener: (event: string, fn: () => void) => {
          const set = docListeners.get(event) ?? new Set();
          set.add(fn);
          docListeners.set(event, set);
        },
        removeEventListener: (event: string, fn: () => void) => {
          docListeners.get(event)?.delete(fn);
        },
      },
    });

    try {
      const createdSources: FakeEventSource[] = [];
      const onUnauthorized = vi.fn();
      let authStatus = 200;
      const fetchMock = vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/api/v1/auth/me')) {
          if (authStatus === 401) {
            return createJsonResponse({ code: 401, msg: 'Unauthorized' }, 401);
          }
          return createJsonResponse({
            code: 200,
            data: { account: DEMO_ACCOUNT, workspaces: [] },
          });
        }
        return createJsonResponse({ code: 200, data: {} });
      });

      const transport = new HttpChatTransport({
        baseUrl: 'http://localhost:8888',
        sseHeartbeatTimeoutMs: 1000,
        fetchImpl: fetchMock,
        onUnauthorized,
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
      expect(createdSources).toHaveLength(1);
      createdSources[0]?.emitOpen();

      // Deduplicates replayed delta events with identical eventId
      createdSources[0]?.emit({
        type: 'message.delta',
        groupId: 'grp-1',
        messageId: 'm-1',
        textDelta: 'hello',
        eventId: 'evt-1',
      });
      createdSources[0]?.emit({
        type: 'message.delta',
        groupId: 'grp-1',
        messageId: 'm-1',
        textDelta: 'hello',
        eventId: 'evt-1',
      });
      expect(received).toHaveLength(1);

      // Healthy recently-active SSE is NOT churned by focus
      for (const fn of [...(windowListeners.get('focus') ?? [])]) {
        fn();
      }
      expect(createdSources).toHaveLength(1);

      // Simulate waking from laptop sleep: Date.now jumps past heartbeat timeout while source is still open
      vi.setSystemTime(Date.now() + 2000);
      visibilityState = 'visible';
      for (const fn of [...(docListeners.get('visibilitychange') ?? [])]) {
        fn();
      }
      expect(createdSources).toHaveLength(2);
      expect(createdSources[0]?.closed).toBe(true);

      // Simulate 2 consecutive SSE errors with expired 401 auth -> triggers onUnauthorized and stops reconnect loop
      authStatus = 401;
      createdSources[1]?.emitError(2);
      vi.advanceTimersByTime(1000);
      expect(createdSources).toHaveLength(3);
      createdSources[2]?.emitError(2);

      await vi.advanceTimersByTimeAsync(0);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);

      // No further reconnects after 401 unauthorized teardown
      vi.advanceTimersByTime(10_000);
      expect(createdSources).toHaveLength(3);

      unsubscribe();
      expect(windowListeners.get('focus')?.size ?? 0).toBe(0);
      expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: originalDocument,
      });
      vi.useRealTimers();
    }
  });
});
