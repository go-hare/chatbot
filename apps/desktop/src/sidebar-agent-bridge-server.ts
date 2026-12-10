import crypto from 'node:crypto';
import http from 'node:http';
import {
  isSafeExternalHttpUrl,
  type DesktopWebViewAgentActionKind,
  type DesktopWebViewAgentActionRequest,
  type DesktopWebViewAgentActionResult,
  type DesktopWebViewWebMcpCallResult,
  type DesktopWebViewWebMcpListResult,
} from '@chatbot/shared-util-desktop';

const BIND_HOST = '127.0.0.1';
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export const MAX_BRIDGE_BODY_BYTES = 256 * 1024;
const SERVER_REQUEST_TIMEOUT_MS = 30_000;
const SERVER_HEADERS_TIMEOUT_MS = 10_000;
const SERVER_KEEP_ALIVE_TIMEOUT_MS = 5_000;

const AGENT_ACTION_KINDS = new Set<DesktopWebViewAgentActionKind>([
  'navigate',
  'snapshot',
  'click',
  'type',
  'press-key',
  'scroll',
  'capture',
]);

export class PayloadTooLargeError extends Error {
  readonly statusCode = 413;

  constructor(message = 'Request payload too large') {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

export class RequestValidationError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'RequestValidationError';
  }
}

function parseOptionalString(
  raw: Record<string, unknown>,
  field: string
): string | undefined {
  const value = raw[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new RequestValidationError(`${field} must be a string`);
  }
  return value;
}

function parseOptionalFiniteNumber(
  raw: Record<string, unknown>,
  field: string
): number | undefined {
  const value = raw[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RequestValidationError(`${field} must be a finite number`);
  }
  return value;
}

function parseOptionalBoolean(
  raw: Record<string, unknown>,
  field: string
): boolean | undefined {
  const value = raw[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    throw new RequestValidationError(`${field} must be a boolean`);
  }
  return value;
}

export function parseAgentActionRequest(
  raw: unknown,
  fallbackTabKey?: string
): DesktopWebViewAgentActionRequest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new RequestValidationError('Invalid agent action payload');
  }
  const record = raw as Record<string, unknown>;
  const rawTabKey =
    typeof record.tabKey === 'string' && record.tabKey.trim().length > 0
      ? record.tabKey.trim()
      : fallbackTabKey?.trim() ?? '';
  if (!rawTabKey) {
    throw new RequestValidationError('WebView tabKey must be a non-empty string');
  }

  const rawKind = record.kind;
  if (
    typeof rawKind !== 'string' ||
    !AGENT_ACTION_KINDS.has(rawKind as DesktopWebViewAgentActionKind)
  ) {
    throw new RequestValidationError('Unsupported agent browser action kind');
  }

  return {
    tabKey: rawTabKey,
    kind: rawKind as DesktopWebViewAgentActionKind,
    url: parseOptionalString(record, 'url'),
    x: parseOptionalFiniteNumber(record, 'x'),
    y: parseOptionalFiniteNumber(record, 'y'),
    selector: parseOptionalString(record, 'selector'),
    text: parseOptionalString(record, 'text'),
    key: parseOptionalString(record, 'key'),
    modifiers: parseOptionalFiniteNumber(record, 'modifiers'),
    deltaX: parseOptionalFiniteNumber(record, 'deltaX'),
    deltaY: parseOptionalFiniteNumber(record, 'deltaY'),
    clearFirst: parseOptionalBoolean(record, 'clearFirst'),
    includeScreenshot: parseOptionalBoolean(record, 'includeScreenshot'),
    agentId: parseOptionalString(record, 'agentId'),
    agentName: parseOptionalString(record, 'agentName'),
  };
}

export interface SidebarAgentTabSummary {
  readonly tabKey: string;
  readonly url: string;
  readonly title: string;
  readonly visible: boolean;
  readonly lockedByAgentId?: string;
  readonly lockedByAgentName?: string;
  readonly lockBusy?: boolean;
}

export interface SidebarAgentOpenTabRequest {
  readonly scopeId: string;
  readonly url?: string;
  readonly background?: boolean;
  readonly agentId?: string;
  readonly agentName?: string;
}

export interface SidebarAgentOpenTabResult {
  readonly scopeId: string;
  readonly tabId: string;
  readonly tabKey: string;
  readonly url: string;
  readonly title: string;
}

export interface SidebarAgentBridgeServerDeps {
  readonly listTabs: () => readonly SidebarAgentTabSummary[];
  readonly openTab?: (
    request: SidebarAgentOpenTabRequest
  ) => Promise<SidebarAgentOpenTabResult>;
  readonly executeAction: (
    request: DesktopWebViewAgentActionRequest
  ) => Promise<DesktopWebViewAgentActionResult>;
  readonly takeOver: (tabKey: string) => void;
  readonly releaseControl?: (options: {
    readonly tabKey: string;
    readonly agentId?: string;
  }) => void;
  readonly listWebMcpTools: (
    tabKey: string
  ) => Promise<DesktopWebViewWebMcpListResult>;
  readonly callWebMcpTool: (options: {
    readonly tabKey: string;
    readonly name: string;
    readonly argsJson: string;
    readonly timeoutMs?: number;
    readonly agentId?: string;
    readonly agentName?: string;
  }) => Promise<DesktopWebViewWebMcpCallResult>;
}

export interface SidebarAgentBridgeHandle {
  readonly url: string;
  readonly token: string;
  close(): Promise<void>;
}

function tokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function extractBearerToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function isAllowedLoopbackHost(
  hostHeader: string | undefined,
  boundPort: number
): boolean {
  if (!hostHeader || boundPort <= 0) {
    return false;
  }
  const normalized = hostHeader.trim().toLowerCase();
  return (
    normalized === `127.0.0.1:${boundPort}` ||
    normalized === `localhost:${boundPort}`
  );
}

function isLockConflictErrorCode(errorCode: string | undefined): boolean {
  return errorCode === 'TAB_LOCKED' || errorCode === 'AGENT_BUSY';
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>
): void {
  if (res.destroyed || res.writableEnded) {
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function readJsonBody(
  req: http.IncomingMessage
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) {
        return;
      }
      totalBytes += chunk.length;
      if (totalBytes > MAX_BRIDGE_BODY_BYTES) {
        chunks.length = 0;
        req.resume();
        fail(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) {
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = text ? (JSON.parse(text) as unknown) : {};
        if (
          typeof parsed !== 'object' ||
          parsed === null ||
          Array.isArray(parsed)
        ) {
          fail(new RequestValidationError('JSON body must be an object'));
          return;
        }
        settled = true;
        resolve(parsed as Record<string, unknown>);
      } catch (err) {
        fail(
          new RequestValidationError(
            err instanceof Error ? err.message : 'Invalid JSON body'
          )
        );
      }
    });

    req.on('error', (err) => {
      fail(err instanceof Error ? err : new Error('Request stream error'));
    });
  });
}

export async function startSidebarAgentBridgeServer(
  deps: SidebarAgentBridgeServerDeps
): Promise<SidebarAgentBridgeHandle> {
  const token = crypto.randomBytes(24).toString('hex');
  let boundPort = 0;

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const remoteAddr = req.socket.remoteAddress;
        if (!remoteAddr || !LOOPBACK_ADDRESSES.has(remoteAddr)) {
          sendJson(res, 403, { error: 'forbidden' });
          return;
        }

        if (!isAllowedLoopbackHost(req.headers.host, boundPort)) {
          sendJson(res, 403, { error: 'forbidden host' });
          return;
        }

        const provided = extractBearerToken(req.headers.authorization);
        if (!provided || !tokenMatches(provided, token)) {
          sendJson(res, 401, { error: 'unauthorized' });
          return;
        }

        const urlPath = (req.url || '/').split('?')[0];

        if (req.method === 'GET' && urlPath === '/v1/tabs') {
          const tabs = deps.listTabs();
          const activeTabKey = tabs.find((t) => t.visible)?.tabKey ?? null;
          sendJson(res, 200, { tabs, activeTabKey });
          return;
        }

        if (req.method !== 'POST') {
          sendJson(res, 404, { error: 'not found' });
          return;
        }

        const body = await readJsonBody(req);

        if (urlPath === '/v1/tabs/open') {
          if (typeof body.scopeId !== 'string' || !body.scopeId.trim()) {
            throw new RequestValidationError(
              'scopeId must be a non-empty string'
            );
          }
          const rawUrl = parseOptionalString(body, 'url');
          const trimmedUrl = rawUrl?.trim();
          if (trimmedUrl && !isSafeExternalHttpUrl(trimmedUrl)) {
            throw new RequestValidationError(
              'url must be a valid http:// or https:// URL'
            );
          }
          const background = parseOptionalBoolean(body, 'background') ?? true;
          const agentId = parseOptionalString(body, 'agentId');
          const agentName = parseOptionalString(body, 'agentName');
          if (!deps.openTab) {
            sendJson(res, 501, { error: 'openTab is not supported' });
            return;
          }
          const opened = await deps.openTab({
            scopeId: body.scopeId.trim(),
            ...(trimmedUrl ? { url: trimmedUrl } : {}),
            background,
            ...(agentId !== undefined ? { agentId } : {}),
            ...(agentName !== undefined ? { agentName } : {}),
          });
          sendJson(res, 200, {
            scopeId: opened.scopeId,
            tabId: opened.tabId,
            tabKey: opened.tabKey,
            url: opened.url,
            title: opened.title,
          });
          return;
        }

        if (urlPath === '/v1/release') {
          if (typeof body.tabKey !== 'string' || !body.tabKey.trim()) {
            throw new RequestValidationError(
              'tabKey must be a non-empty string'
            );
          }
          const agentId = parseOptionalString(body, 'agentId');
          deps.releaseControl?.({
            tabKey: body.tabKey.trim(),
            ...(agentId !== undefined ? { agentId } : {}),
          });
          sendJson(res, 200, { ok: true });
          return;
        }

        const tabKey =
          typeof body.tabKey === 'string' && body.tabKey.trim()
            ? body.tabKey.trim()
            : (deps.listTabs().find((t) => t.visible)?.tabKey ?? '');
        if (!tabKey) {
          sendJson(res, 404, {
            ok: false,
            errorCode: 'NO_ACTIVE_TAB',
            error: 'No open sidebar browser tab is active.',
          });
          return;
        }

        if (urlPath === '/v1/takeover') {
          deps.takeOver(tabKey);
          sendJson(res, 200, { ok: true, tabKey });
          return;
        }

        if (urlPath === '/v1/webmcp/list') {
          const result = await deps.listWebMcpTools(tabKey);
          sendJson(res, 200, result);
          return;
        }

        if (urlPath === '/v1/webmcp/call') {
          if (typeof body.name !== 'string' || !body.name.trim()) {
            throw new RequestValidationError('name must be a non-empty string');
          }
          if (
            body.argsJson !== undefined &&
            typeof body.argsJson !== 'string'
          ) {
            throw new RequestValidationError('argsJson must be a string');
          }
          const timeoutMs = parseOptionalFiniteNumber(body, 'timeoutMs');
          const agentId = parseOptionalString(body, 'agentId');
          const agentName = parseOptionalString(body, 'agentName');
          const argsJson =
            typeof body.argsJson === 'string'
              ? body.argsJson
              : JSON.stringify(body.args ?? {});
          const result = await deps.callWebMcpTool({
            tabKey,
            name: body.name,
            argsJson,
            timeoutMs,
            ...(agentId !== undefined ? { agentId } : {}),
            ...(agentName !== undefined ? { agentName } : {}),
          });
          sendJson(
            res,
            isLockConflictErrorCode(result.errorCode) ? 409 : 200,
            result
          );
          return;
        }

        if (urlPath === '/v1/action') {
          const actionReq = parseAgentActionRequest(body, tabKey);
          const result = await deps.executeAction(actionReq);
          sendJson(
            res,
            isLockConflictErrorCode(result.errorCode) ? 409 : 200,
            result
          );
          return;
        }

        sendJson(res, 404, { error: 'not found' });
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(
            res,
            413,
            { error: err.message },
            { Connection: 'close' }
          );
          return;
        }
        if (err instanceof RequestValidationError) {
          sendJson(res, 400, { error: err.message });
          return;
        }
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : 'Internal server error',
        });
      }
    })();
  });

  server.requestTimeout = SERVER_REQUEST_TIMEOUT_MS;
  server.headersTimeout = SERVER_HEADERS_TIMEOUT_MS;
  server.keepAliveTimeout = SERVER_KEEP_ALIVE_TIMEOUT_MS;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, BIND_HOST, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      boundPort = addr && typeof addr === 'object' ? addr.port : 0;
      resolve();
    });
  });

  return {
    url: `http://${BIND_HOST}:${boundPort}`,
    token,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
