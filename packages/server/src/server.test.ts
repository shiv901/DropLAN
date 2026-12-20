import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { IncomingMessage, ServerResponse, type Server as HttpServer } from 'http';
import { PassThrough } from 'stream';
import type { Socket } from 'net';
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import type { Express } from 'express';
import type { Server as SocketIOServer } from 'socket.io';

const __dirname = dirname(fileURLToPath(import.meta.url));

function callApp(
  app: Express,
  opts: {
    method: string;
    url: string;
    remoteIp?: string;
    headers?: Record<string, string>;
    body?: string;
  }
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((resolve) => {
    const reqSock = new PassThrough() as unknown as Socket;
    (reqSock as unknown as { remoteAddress: string }).remoteAddress = opts.remoteIp ?? '127.0.0.1';
    const resSock = new PassThrough({ highWaterMark: 1024 * 1024 });
    const chunks: Buffer[] = [];
    resSock.on('data', (c: Buffer) => chunks.push(c));

    const req = new IncomingMessage(reqSock);
    req.method = opts.method;
    req.url = opts.url;
    const hdrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      hdrs[k.toLowerCase()] = v;
    }
    const bodyBuf = opts.body !== undefined ? Buffer.from(opts.body) : undefined;
    if (bodyBuf && !hdrs['content-length']) {
      hdrs['content-length'] = String(bodyBuf.length);
    }
    req.headers = hdrs;

    const res = new ServerResponse(req);
    res.assignSocket(resSock as unknown as Socket);
    res.on('finish', () => {
      const full = Buffer.concat(chunks).toString('utf8');
      const sep = full.indexOf('\r\n\r\n');
      resolve({
        status: res.statusCode,
        headers: res.getHeaders() as Record<string, string | string[] | undefined>,
        body: sep >= 0 ? full.slice(sep + 4) : full,
      });
    });

    app(req, res);

    queueMicrotask(() => {
      if (bodyBuf) req.push(bodyBuf);
      req.complete = true;
      req.push(null);
    });
  });
}

describe('Server Auth, QR Auto-Login & Browser UI', () => {
  let dir: string;
  let app: Express;
  let sessionCode: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'droplan-server-test-'));
    process.env['DOWNLOAD_FOLDER'] = dir;

    const { createApp } = await import('./server.js');
    const { SESSION_CODE } = await import('./session.js');
    const { setUploadDir } = await import('./routes/upload.js');
    setUploadDir(dir);
    sessionCode = SESSION_CODE;

    const io = { emit() {} } as unknown as SocketIOServer;
    app = createApp(io, {} as HttpServer);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('auto-authenticates QR scan (?c=PIN) with SameSite=Lax cookies and redirects to /', async () => {
    const r1 = await callApp(app, {
      method: 'GET',
      url: `/?c=${sessionCode}`,
      remoteIp: '192.168.1.42',
    });

    expect(r1.status).toBe(302);
    expect(r1.headers['location']).toBe('/');

    const setCookies = r1.headers['set-cookie'];
    expect(Array.isArray(setCookies)).toBe(true);
    const sessCookie = (setCookies as string[]).find((c) => c.startsWith('droplan_sess='));
    expect(sessCookie).toBeDefined();
    expect(sessCookie).toContain('SameSite=Lax');

    const cookiePair = (sessCookie ?? '').split(';')[0] ?? '';
    const r2 = await callApp(app, {
      method: 'GET',
      url: '/',
      remoteIp: '192.168.1.42',
      headers: { Cookie: cookiePair },
    });
    expect(r2.status).toBe(200);
    expect(r2.body).toContain('id="drop-zone"');
  });

  it('rejects fallback 0000 PIN in QR URL and serves auth page', async () => {
    const res = await callApp(app, {
      method: 'GET',
      url: '/?c=0000',
      remoteIp: '192.168.1.42',
    });

    expect(res.status).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.body).toContain('id="pinRow"');
  });

  it('protects /api/files, /api/session-code, and /api/admin/set-download-folder from remote unauthenticated access', async () => {
    const unauthFiles = await callApp(app, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '192.168.1.42',
    });
    expect(unauthFiles.status).toBe(401);

    const remoteCode = await callApp(app, {
      method: 'GET',
      url: '/api/session-code',
      remoteIp: '192.168.1.42',
    });
    expect(remoteCode.status).toBe(403);

    const localCode = await callApp(app, {
      method: 'GET',
      url: '/api/session-code',
      remoteIp: '127.0.0.1',
    });
    expect(localCode.status).toBe(200);
    expect(JSON.parse(localCode.body)).toEqual({ code: sessionCode });

    const remoteFolder = await callApp(app, {
      method: 'POST',
      url: '/api/admin/set-download-folder',
      remoteIp: '192.168.1.42',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: '/tmp' }),
    });
    expect(remoteFolder.status).toBe(401);

    const authRes = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.42',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: sessionCode }),
    });
    const authCookie = ((authRes.headers['set-cookie'] as string[])[0] ?? '').split(';')[0] ?? '';
    const authedRemoteFolder = await callApp(app, {
      method: 'POST',
      url: '/api/admin/set-download-folder',
      remoteIp: '192.168.1.42',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ folder: '/tmp' }),
    });
    expect(authedRemoteFolder.status).toBe(403);

    // Send-to-Phone routes: unauthenticated remote -> 401; authenticated remote -> 403 on admin endpoints, 200 on pending
    expect(
      (await callApp(app, { method: 'GET', url: '/api/push/pending', remoteIp: '192.168.1.42' }))
        .status
    ).toBe(401);
    expect(
      (
        await callApp(app, {
          method: 'GET',
          url: `/api/push/${'a'.repeat(48)}`,
          remoteIp: '192.168.1.42',
        })
      ).status
    ).toBe(401);
    expect(
      (
        await callApp(app, {
          method: 'POST',
          url: '/api/push',
          remoteIp: '192.168.1.42',
          headers: { 'Content-Type': 'application/json', Cookie: authCookie },
          body: JSON.stringify({ filePaths: ['/etc/passwd'] }),
        })
      ).status
    ).toBe(403);
    expect(
      (
        await callApp(app, {
          method: 'GET',
          url: '/api/pushes',
          remoteIp: '192.168.1.42',
          headers: { Cookie: authCookie },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await callApp(app, {
          method: 'GET',
          url: '/api/push/pending',
          remoteIp: '192.168.1.42',
          headers: { Cookie: authCookie },
        })
      ).status
    ).toBe(200);

    // Admin endpoints GET /api/devices and POST /api/shutdown must reject remote callers even if authenticated
    expect(
      (
        await callApp(app, {
          method: 'GET',
          url: '/api/devices',
          remoteIp: '192.168.1.42',
          headers: { Cookie: authCookie },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await callApp(app, {
          method: 'GET',
          url: '/api/devices',
          remoteIp: '127.0.0.1',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await callApp(app, {
          method: 'POST',
          url: '/api/shutdown',
          remoteIp: '192.168.1.42',
          headers: { Cookie: authCookie },
        })
      ).status
    ).toBe(403);

    // Messages endpoints require session auth for remote callers
    expect(
      (await callApp(app, { method: 'GET', url: '/api/messages', remoteIp: '192.168.1.42' })).status
    ).toBe(401);
    expect(
      (
        await callApp(app, {
          method: 'POST',
          url: '/api/messages',
          remoteIp: '192.168.1.42',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'unauthenticated' }),
        })
      ).status
    ).toBe(401);
    expect(
      (
        await callApp(app, {
          method: 'GET',
          url: '/api/messages',
          remoteIp: '192.168.1.42',
          headers: { Cookie: authCookie },
        })
      ).status
    ).toBe(200);
    expect(
      (
        await callApp(app, {
          method: 'DELETE',
          url: '/api/messages',
          remoteIp: '192.168.1.42',
          headers: { Cookie: authCookie },
        })
      ).status
    ).toBe(403);
  });

  it('exposes /api/auth/config and enforces rate-limiting on /api/auth and /?c=', async () => {
    const cfgRes = await callApp(app, {
      method: 'GET',
      url: '/api/auth/config',
      remoteIp: '192.168.1.99',
    });
    expect(cfgRes.status).toBe(200);
    expect(JSON.parse(cfgRes.body)).toEqual({ pinLength: sessionCode.length });

    const { clearAuthRateLimits } = await import('./session.js');
    clearAuthRateLimits();

    for (let i = 0; i < 5; i++) {
      const fail = await callApp(app, {
        method: 'POST',
        url: '/api/auth',
        remoteIp: '192.168.1.99',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: '0000' }),
      });
      expect(fail.status).toBe(401);
    }

    // 6th attempt is locked out with 429 even if PIN is valid
    const locked = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.99',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: sessionCode }),
    });
    expect(locked.status).toBe(429);
    expect(locked.headers['retry-after']).toBeDefined();

    // Auto-auth /?c= is also locked out for that IP
    const lockedQr = await callApp(app, {
      method: 'GET',
      url: `/?c=${sessionCode}`,
      remoteIp: '192.168.1.99',
    });
    expect(lockedQr.status).toBe(429);

    clearAuthRateLimits();
  });

  it('authenticates via POST /api/auth with valid PIN and rejects wrong PIN', async () => {
    const bad = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.42',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '0000' }),
    });
    expect(bad.status).toBe(401);

    const good = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.42',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: sessionCode }),
    });
    expect(good.status).toBe(200);
    const cookie = ((good.headers['set-cookie'] as string[])[0] ?? '').split(';')[0] ?? '';

    const filesRes = await callApp(app, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '192.168.1.42',
      headers: { Cookie: cookie },
    });
    expect(filesRes.status).toBe(200);
  });

  it('switches browser UI between V1 and V2 without resetting session and guards admin endpoints', async () => {
    const authRes = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.77',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: sessionCode }),
    });
    expect(authRes.status).toBe(200);
    const cookie = ((authRes.headers['set-cookie'] as string[])[0] ?? '').split(';')[0] ?? '';

    const remoteSet = await callApp(app, {
      method: 'POST',
      url: '/api/admin/set-ui-version',
      remoteIp: '192.168.1.77',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ uiVersion: 'v2' }),
    });
    expect(remoteSet.status).toBe(403);

    const badVal = await callApp(app, {
      method: 'POST',
      url: '/api/admin/set-ui-version',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uiVersion: 'v3' }),
    });
    expect(badVal.status).toBe(400);

    const setV2 = await callApp(app, {
      method: 'POST',
      url: '/api/admin/set-ui-version',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uiVersion: 'v2' }),
    });
    expect(setV2.status).toBe(200);
    expect(JSON.parse(setV2.body)).toEqual({ ok: true, uiVersion: 'v2' });

    const pageV2 = await callApp(app, {
      method: 'GET',
      url: '/',
      remoteIp: '192.168.1.77',
      headers: { Cookie: cookie },
    });
    expect(pageV2.status).toBe(200);
    expect(pageV2.body).toContain('id="v2-bottom-nav"');

    // Session cookie remains valid across UI switch; test V1 then restore default V2
    const setV1 = await callApp(app, {
      method: 'POST',
      url: '/api/admin/set-ui-version',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uiVersion: 'v1' }),
    });
    expect(setV1.status).toBe(200);

    const pageV1 = await callApp(app, {
      method: 'GET',
      url: '/',
      remoteIp: '192.168.1.77',
      headers: { Cookie: cookie },
    });
    expect(pageV1.status).toBe(200);
    expect(pageV1.body).toContain('id="incoming-section"');

    await callApp(app, {
      method: 'POST',
      url: '/api/admin/set-ui-version',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uiVersion: 'v2' }),
    });

    // Socket.IO client bundle serves cleanly via Express (CJS/esbuild safe)
    const sioClientRes = await callApp(app, {
      method: 'GET',
      url: '/vendor/socket.io.min.js',
      remoteIp: '192.168.1.77',
    });
    expect(sioClientRes.status).toBe(200);
    expect(sioClientRes.body.length).toBeGreaterThan(1000);
  });

  it('validates browser-ui HTML inline scripts and upload resilience hooks', () => {
    for (const file of ['index.html', 'v2.html', 'auth.html']) {
      const html = readFileSync(join(__dirname, 'browser-ui', file), 'utf8');
      const match = html.match(/<script>([\s\S]*)<\/script>/);
      const script = match?.[1] ?? '';
      expect(script).toBeTruthy();
      expect(() => new Function(script)).not.toThrow();
    }

    const indexHtml = readFileSync(join(__dirname, 'browser-ui', 'index.html'), 'utf8');
    expect(indexHtml).toContain('preparing-overlay');
    expect(indexHtml).toContain('/api/upload/chunk');
    expect(indexHtml).toContain('/api/upload/complete');
    expect(indexHtml).toContain('resumePausedUploads');
    expect(indexHtml).toContain('acquireWakeLock');
    expect(indexHtml).toContain('upload-item-meta');
    expect(indexHtml).toContain('formatSpeed');
    expect(indexHtml).toContain('incoming-section');
    expect(indexHtml).toContain('/api/push/pending');
    expect(indexHtml).toContain('file:push');
    expect(indexHtml).toContain('push:cancelled');
    expect(indexHtml).toContain('/fonts/montserrat-latin-400-normal.woff2');
    expect(indexHtml).toContain('file-badge--');
    expect(indexHtml).toContain('messages-section');
    expect(indexHtml).toContain('/api/messages');
    expect(indexHtml).toContain('message:received');
    expect(indexHtml).toContain('messages:cleared');
    expect(indexHtml).toContain('copyTextToClipboard');
    expect(indexHtml).toContain('notify-toggle-btn');
    expect(indexHtml).toContain('notifyIncoming');
    expect(indexHtml).toContain('msg-context-menu');
    expect(indexHtml).toContain('Copy Selected');
    expect(indexHtml).toContain('Copy Entire Message');
    expect(indexHtml).toContain('getSelectedTextWithin');
    expect(indexHtml).toContain('selectElementText');
    expect(indexHtml).toContain('user-select: none');

    const v2Html = readFileSync(join(__dirname, 'browser-ui', 'v2.html'), 'utf8');
    expect(v2Html).toContain('v2-bottom-nav');
    expect(v2Html).toContain('panel-send');
    expect(v2Html).toContain('panel-messages');
    expect(v2Html).toContain('panel-files');
    expect(v2Html).toContain('msg-clipboard-btn');
    expect(v2Html).toContain('/api/upload/chunk');
    expect(v2Html).toContain('/api/messages');
    expect(v2Html).toContain('env(safe-area-inset-bottom)');
    expect(v2Html).toContain('keyboard-open');
    expect(v2Html).toContain('isTextField');

    const authHtml = readFileSync(join(__dirname, 'browser-ui', 'auth.html'), 'utf8');
    expect(authHtml).toContain('/fonts/montserrat-latin-400-normal.woff2');
    expect(authHtml).toContain('/api/auth/config');
    expect(authHtml).not.toContain('fonts.googleapis.com');
  });
});
