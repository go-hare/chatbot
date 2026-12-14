import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  rewriteProxySetCookieHeaders,
  startLocalProxyServer,
  type LocalProxyServerHandle,
} from './static-server';

function rawHttpGet(
  port: number,
  rawPath: string
): Promise<{ readonly statusCode: number; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.write(
        `GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`
      );
    });
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('error', reject);
    socket.on('end', () => {
      const response = Buffer.concat(chunks).toString('utf8');
      const [headerPart, ...bodyParts] = response.split('\r\n\r\n');
      const statusLine = headerPart.split('\r\n')[0] ?? '';
      const statusCode = Number.parseInt(statusLine.split(' ')[1] ?? '0', 10);
      resolve({ statusCode, body: bodyParts.join('\r\n\r\n') });
    });
  });
}

describe('startLocalProxyServer', () => {
  const tempDirs: string[] = [];
  const serversToClose: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      const closer = serversToClose.pop();
      if (closer) {
        await closer();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function createFixtureStaticDir(): string {
    const parentDir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-static-'));
    tempDirs.push(parentDir);

    const staticDir = path.join(parentDir, 'dist');
    mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
    writeFileSync(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body>ChatBot SPA</body></html>',
      'utf8'
    );
    writeFileSync(
      path.join(staticDir, 'assets', 'app.js'),
      'console.log("chatbot-ready");',
      'utf8'
    );
    writeFileSync(path.join(parentDir, 'secret.txt'), 'TOP_SECRET', 'utf8');
    return staticDir;
  }

  async function startUpstreamServer(
    handler: http.RequestListener,
    onUpgrade?: (
      req: http.IncomingMessage,
      socket: net.Socket,
      head: Buffer
    ) => void
  ): Promise<{ readonly url: string; readonly port: number }> {
    const upstream = http.createServer(handler);
    const openUpgradeSockets = new Set<net.Socket>();
    if (onUpgrade) {
      upstream.on('upgrade', (req, socket, head) => {
        const netSocket = socket as net.Socket;
        openUpgradeSockets.add(netSocket);
        netSocket.on('close', () => openUpgradeSockets.delete(netSocket));
        onUpgrade(req, netSocket, head);
      });
    }
    await new Promise<void>((resolve) => {
      upstream.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = upstream.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind mock upstream');
    }
    serversToClose.push(
      () =>
        new Promise<void>((resolve) => {
          for (const sock of openUpgradeSockets) {
            sock.destroy();
          }
          openUpgradeSockets.clear();
          upstream.closeAllConnections?.();
          upstream.close(() => resolve());
        })
    );
    return { url: `http://127.0.0.1:${addr.port}`, port: addr.port };
  }

  async function startProxy(
    staticDir: string,
    backendOrigin: string
  ): Promise<LocalProxyServerHandle> {
    const handle = await startLocalProxyServer({ staticDir, backendOrigin });
    serversToClose.push(() => handle.close());
    return handle;
  }

  it('serves static files with proper MIME type and supports SPA fallback', async () => {
    const staticDir = createFixtureStaticDir();
    const proxy = await startProxy(staticDir, 'http://127.0.0.1:7900');

    const assetRes = await fetch(`${proxy.url}/assets/app.js`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('content-type')).toContain(
      'application/javascript'
    );
    expect(await assetRes.text()).toBe('console.log("chatbot-ready");');

    const spaRes = await fetch(`${proxy.url}/chat/group-42`);
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get('content-type')).toContain('text/html');
    expect(await spaRes.text()).toContain('ChatBot SPA');

    const missingAssetRes = await fetch(`${proxy.url}/assets/missing.js`);
    expect(missingAssetRes.status).toBe(404);
  });

  it('blocks path traversal attempts with 403', async () => {
    const staticDir = createFixtureStaticDir();
    const proxy = await startProxy(staticDir, 'http://127.0.0.1:7900');

    const directTraversal = await rawHttpGet(proxy.port, '/../secret.txt');
    expect(directTraversal.statusCode).toBe(403);
    expect(directTraversal.body).not.toContain('TOP_SECRET');

    const encodedTraversal = await rawHttpGet(
      proxy.port,
      '/%2e%2e/secret.txt'
    );
    expect(encodedTraversal.statusCode).toBe(403);
    expect(encodedTraversal.body).not.toContain('TOP_SECRET');
  });

  it('proxies /api HTTP requests preserving status, headers, cookies, and query params', async () => {
    const staticDir = createFixtureStaticDir();
    const upstream = await startUpstreamServer((req, res) => {
      if (req.url === '/api/health?source=desktop') {
        res.writeHead(201, {
          'content-type': 'application/json',
          'x-upstream-echo': String(req.headers['x-client-token'] ?? ''),
          'x-cookie-echo': String(req.headers.cookie ?? ''),
          'set-cookie': 'chatbot_session=abc123; Path=/; HttpOnly',
        });
        res.end(JSON.stringify({ ok: true, url: req.url }));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    const proxy = await startProxy(staticDir, upstream.url);

    const res = await fetch(`${proxy.url}/api/health?source=desktop`, {
      headers: {
        'x-client-token': 'desktop-shell',
        cookie: 'pref=compact',
      },
    });

    expect(res.status).toBe(201);
    expect(res.headers.get('x-upstream-echo')).toBe('desktop-shell');
    expect(res.headers.get('x-cookie-echo')).toBe('pref=compact');
    expect(res.headers.get('set-cookie')).toContain('chatbot_session=abc123');
    expect(await res.json()).toEqual({
      ok: true,
      url: '/api/health?source=desktop',
    });
  });

  it('proxies /api SSE streams incrementally without buffering', async () => {
    const staticDir = createFixtureStaticDir();
    const trigger: { sendSecondChunk?: () => void } = {};

    const upstream = await startUpstreamServer((_req, res) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      });
      res.write('data: chunk-1\n\n');
      trigger.sendSecondChunk = () => {
        res.write('data: chunk-2\n\n');
        res.end();
      };
    });

    const proxy = await startProxy(staticDir, upstream.url);
    const res = await fetch(`${proxy.url}/api/v1/stream`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-accel-buffering')).toBe('no');

    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    if (!reader) {
      return;
    }

    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('chunk-1');

    trigger.sendSecondChunk?.();
    const second = await reader.read();
    expect(new TextDecoder().decode(second.value)).toContain('chunk-2');
  });

  it('proxies WebSocket upgrade requests on /api/v1/daemon/ws', async () => {
    const staticDir = createFixtureStaticDir();
    const upstream = await startUpstreamServer(
      (_req, res) => {
        res.writeHead(404);
        res.end();
      },
      (req, socket) => {
        if (req.url !== '/api/v1/daemon/ws') {
          socket.destroy();
          return;
        }
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
        );
        socket.on('data', (chunk) => {
          socket.write(`echo:${chunk.toString('utf8')}`);
        });
      }
    );

    const proxy = await startProxy(staticDir, upstream.url);

    const upgradedReply = await new Promise<string>((resolve, reject) => {
      const socket = net.connect({ host: '127.0.0.1', port: proxy.port }, () => {
        socket.write(
          [
            'GET /api/v1/daemon/ws HTTP/1.1',
            `Host: 127.0.0.1:${proxy.port}`,
            'Upgrade: websocket',
            'Connection: Upgrade',
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
            'Sec-WebSocket-Version: 13',
            '',
            '',
          ].join('\r\n')
        );
      });

      let received = '';
      let sentPing = false;
      socket.on('data', (chunk) => {
        received += chunk.toString('utf8');
        if (!sentPing && received.includes('101 Switching Protocols')) {
          sentPing = true;
          socket.write('ping-daemon');
        } else if (received.includes('echo:ping-daemon')) {
          socket.end();
          resolve(received);
        }
      });
      socket.on('error', reject);
    });

    expect(upgradedReply).toContain('101 Switching Protocols');
    expect(upgradedReply).toContain('echo:ping-daemon');
  });
});

describe('rewriteProxySetCookieHeaders', () => {
  it('strips Secure attributes case-insensitively for https upstream cookies while preserving cookie names and paths', () => {
    const cookies = [
      'chatbot_session=abc123; Path=/; HttpOnly; Secure; SameSite=Lax',
      'secure_pref=1; Path=/secure; SECURE ; SameSite=Lax',
      'csrf_token=xyz; Path=/; secure',
    ];

    expect(rewriteProxySetCookieHeaders(cookies, 'https:')).toEqual([
      'chatbot_session=abc123; Path=/; HttpOnly; SameSite=Lax',
      'secure_pref=1; Path=/secure; SameSite=Lax',
      'csrf_token=xyz; Path=/',
    ]);

    expect(
      rewriteProxySetCookieHeaders(
        'chatbot_session=single; Path=/; Secure',
        'https:'
      )
    ).toBe('chatbot_session=single; Path=/');
  });

  it('leaves Set-Cookie headers untouched for http upstream and handles undefined', () => {
    const cookies = [
      'chatbot_session=abc123; Path=/; HttpOnly; Secure; SameSite=Lax',
    ];
    expect(rewriteProxySetCookieHeaders(cookies, 'http:')).toBe(cookies);
    expect(rewriteProxySetCookieHeaders(undefined, 'https:')).toBeUndefined();
  });
});
