import { createReadStream, promises as fs } from 'node:fs';
import http, {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import https from 'node:https';
import net, { type Socket } from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import tls from 'node:tls';

export interface LocalProxyServerOptions {
  readonly staticDir: string;
  readonly backendOrigin?: string;
}

export interface LocalProxyServerHandle {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

const DEFAULT_BACKEND_ORIGIN = 'http://127.0.0.1:7900';

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

function hasPathTraversal(rawPath: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return true;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return true;
  }
  const segments = decoded.split('/');
  return segments.some((segment) => segment === '..');
}

function resolveSafeStaticPath(
  staticRoot: string,
  decodedPathname: string
): string | null {
  const relative = decodedPathname.replace(/^\/+/, '');
  const resolved = path.resolve(staticRoot, relative);
  const rootWithSep = staticRoot.endsWith(path.sep)
    ? staticRoot
    : `${staticRoot}${path.sep}`;
  if (resolved !== staticRoot && !resolved.startsWith(rootWithSep)) {
    return null;
  }
  return resolved;
}

function buildProxyHeaders(
  headers: IncomingHttpHeaders,
  upstream: URL,
  clientHost?: string
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }
    const lower = key.toLowerCase();
    if (lower === 'host') {
      continue;
    }
    out[key] = value;
  }
  out['host'] = upstream.host;
  if (clientHost) {
    out['x-forwarded-host'] = clientHost;
  }
  out['x-forwarded-proto'] = 'http';
  return out;
}

function stripSecureCookieAttribute(cookie: string): string {
  const parts = cookie.split(';');
  if (parts.length <= 1) {
    return cookie;
  }
  const filtered = parts.filter(
    (part, index) => index === 0 || part.trim().toLowerCase() !== 'secure'
  );
  return filtered.join(';');
}

export function rewriteProxySetCookieHeaders(
  setCookie: string | string[] | undefined,
  upstreamProtocol: string
): string | string[] | undefined {
  if (setCookie === undefined || upstreamProtocol !== 'https:') {
    return setCookie;
  }
  if (Array.isArray(setCookie)) {
    return setCookie.map(stripSecureCookieAttribute);
  }
  return stripSecureCookieAttribute(setCookie);
}

function proxyHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  upstream: URL
): void {
  const targetUrl = req.url ?? '/';
  const isHttps = upstream.protocol === 'https:';
  const transport = isHttps ? https : http;
  const port = upstream.port
    ? Number(upstream.port)
    : isHttps
      ? 443
      : 80;

  const proxyReq = transport.request(
    {
      protocol: upstream.protocol,
      hostname: upstream.hostname,
      port,
      method: req.method ?? 'GET',
      path: targetUrl,
      headers: buildProxyHeaders(req.headers, upstream, req.headers.host),
    },
    (proxyRes) => {
      const responseHeaders: Record<string, string | string[] | undefined> = {
        ...proxyRes.headers,
      };
      const rewrittenSetCookie = rewriteProxySetCookieHeaders(
        proxyRes.headers['set-cookie'],
        upstream.protocol
      );
      if (rewrittenSetCookie !== undefined) {
        responseHeaders['set-cookie'] = rewrittenSetCookie;
      }
      const contentType = String(proxyRes.headers['content-type'] ?? '');
      if (contentType.includes('text/event-stream')) {
        responseHeaders['cache-control'] = 'no-cache';
        responseHeaders['x-accel-buffering'] = 'no';
      }

      res.writeHead(proxyRes.statusCode ?? 502, responseHeaders);
      res.flushHeaders();
      proxyRes.pipe(res);
    }
  );

  proxyReq.on('error', (error) => {
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    const body = JSON.stringify({
      error: 'backend_unavailable',
      message: error.message,
    });
    res.writeHead(502, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body).toString(),
    });
    res.end(body);
  });

  res.on('close', () => {
    if (!proxyReq.destroyed && !res.writableEnded) {
      proxyReq.destroy();
    }
  });

  req.pipe(proxyReq);
}

function proxyWebSocketUpgrade(
  req: IncomingMessage,
  clientSocket: Duplex,
  head: Buffer,
  upstream: URL,
  trackedSockets: Set<Duplex>
): void {
  const rawUrl = req.url ?? '/';
  const pathname = rawUrl.split('?')[0] ?? '/';
  if (!isApiPath(pathname)) {
    clientSocket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    clientSocket.destroy();
    return;
  }

  const isHttps = upstream.protocol === 'https:';
  const port = upstream.port
    ? Number(upstream.port)
    : isHttps
      ? 443
      : 80;

  const onConnect = (upstreamSocket: Socket): void => {
    const headerLines: string[] = [
      `${req.method ?? 'GET'} ${rawUrl} HTTP/1.1`,
    ];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      const value = req.rawHeaders[i + 1] ?? '';
      if (name.toLowerCase() === 'host') {
        continue;
      }
      headerLines.push(`${name}: ${value}`);
    }
    headerLines.push(`Host: ${upstream.host}`);
    if (req.headers.host) {
      headerLines.push(`X-Forwarded-Host: ${req.headers.host}`);
    }
    headerLines.push('X-Forwarded-Proto: http');
    headerLines.push('', '');

    upstreamSocket.write(headerLines.join('\r\n'));
    if (head.length > 0) {
      upstreamSocket.write(head);
    }

    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  };

  const upstreamSocket: Socket = isHttps
    ? tls.connect(
        {
          host: upstream.hostname,
          port,
          servername: upstream.hostname,
        },
        () => onConnect(upstreamSocket)
      )
    : net.connect({ host: upstream.hostname, port }, () =>
        onConnect(upstreamSocket)
      );

  trackedSockets.add(clientSocket);
  trackedSockets.add(upstreamSocket);

  const cleanup = (): void => {
    trackedSockets.delete(clientSocket);
    trackedSockets.delete(upstreamSocket);
    if (!upstreamSocket.destroyed) {
      upstreamSocket.destroy();
    }
    if (!clientSocket.destroyed) {
      clientSocket.destroy();
    }
  };

  upstreamSocket.on('error', () => {
    if (!clientSocket.destroyed) {
      clientSocket.write(
        'HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'
      );
    }
    cleanup();
  });
  clientSocket.on('error', cleanup);
  upstreamSocket.on('close', cleanup);
  clientSocket.on('close', cleanup);
  clientSocket.on('end', cleanup);
  upstreamSocket.on('end', cleanup);
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const stats = await fs.stat(filePath);
    return stats.isFile();
  } catch {
    return false;
  }
}

async function serveFile(
  filePath: string,
  method: string,
  res: ServerResponse,
  isIndexFallback: boolean
): Promise<void> {
  const stats = await fs.stat(filePath);
  const mimeType = getMimeType(filePath);
  const cacheControl = isIndexFallback
    ? 'no-cache'
    : filePath.includes(`${path.sep}assets${path.sep}`)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';

  res.writeHead(200, {
    'content-type': mimeType,
    'content-length': stats.size.toString(),
    'cache-control': cacheControl,
  });

  if (method === 'HEAD') {
    res.end();
    return;
  }

  const stream = createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    }
    res.end('Failed to read static file');
  });
  stream.pipe(res);
}

async function handleStaticRequest(
  req: IncomingMessage,
  res: ServerResponse,
  staticRoot: string,
  rawPathname: string
): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  if (hasPathTraversal(rawPathname)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(rawPathname);
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const targetPath = resolveSafeStaticPath(staticRoot, decodedPathname);
  if (!targetPath) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  if (decodedPathname !== '/' && (await isRegularFile(targetPath))) {
    const isHtml = path.extname(targetPath).toLowerCase() === '.html';
    await serveFile(targetPath, method, res, isHtml);
    return;
  }

  const hasExtension = path.extname(decodedPathname) !== '';
  if (decodedPathname !== '/' && hasExtension) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const indexPath = path.join(staticRoot, 'index.html');
  if (await isRegularFile(indexPath)) {
    await serveFile(indexPath, method, res, true);
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('index.html not found');
}

export async function startLocalProxyServer(
  options: LocalProxyServerOptions
): Promise<LocalProxyServerHandle> {
  const staticRoot = path.resolve(options.staticDir);
  const backendOriginRaw =
    options.backendOrigin ??
    process.env.CHATBOT_BACKEND_URL ??
    DEFAULT_BACKEND_ORIGIN;
  const upstream = new URL(backendOriginRaw);

  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? '/';
    const queryIndex = rawUrl.indexOf('?');
    const rawPathname = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl;

    if (isApiPath(rawPathname)) {
      proxyHttpRequest(req, res, upstream);
      return;
    }

    void handleStaticRequest(req, res, staticRoot, rawPathname).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      }
      res.end('Internal Server Error');
    });
  });

  const trackedUpgradeSockets = new Set<Duplex>();

  server.on('upgrade', (req, socket, head) => {
    proxyWebSocketUpgrade(req, socket, head, upstream, trackedUpgradeSockets);
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, '127.0.0.1');
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind local desktop proxy server on 127.0.0.1');
  }

  let closed = false;
  return {
    url: `http://127.0.0.1:${address.port}`,
    port: address.port,
    close(): Promise<void> {
      if (closed) {
        return Promise.resolve();
      }
      closed = true;
      for (const socket of trackedUpgradeSockets) {
        if (!socket.destroyed) {
          socket.destroy();
        }
      }
      trackedUpgradeSockets.clear();
      return new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
