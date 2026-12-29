import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'crypto';
import { IncomingMessage, ServerResponse, type Server as HttpServer } from 'http';
import { PassThrough } from 'stream';
import type { Socket } from 'net';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, symlinkSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { runInNewContext } from 'vm';
import type { Server as HttpsServer } from 'https';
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
    if (!('host' in hdrs)) {
      hdrs['host'] = '127.0.0.1:3000';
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
  let localSecret: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'droplan-server-test-'));
    process.env['DOWNLOAD_FOLDER'] = dir;
    localSecret = randomBytes(32).toString('hex');
    process.env['DROPLAN_LOCAL_SECRET'] = localSecret;

    const { createApp } = await import('./server.js');
    const { SESSION_CODE, setRequireApproval } = await import('./session.js');
    const { setUploadDir } = await import('./routes/upload.js');
    setUploadDir(dir);
    setRequireApproval(true);
    sessionCode = SESSION_CODE;

    const io = { emit() {} } as unknown as SocketIOServer;
    app = createApp(io, {} as HttpServer);
  });

  async function mintQrAndRedeem(remoteIp: string, ua = 'Mozilla/5.0 (iPhone)') {
    const qrRes = await callApp(app, {
      method: 'POST',
      url: '/api/admin/qr',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(qrRes.status).toBe(200);
    const { token } = JSON.parse(qrRes.body) as { token: string };
    const r1 = await callApp(app, {
      method: 'GET',
      url: `/?q=${encodeURIComponent(token)}`,
      remoteIp,
      headers: { 'User-Agent': ua },
    });
    return { token, res: r1 };
  }

  async function approveAllPendingAndExchange(
    pendingCookie: string,
    remoteIp: string
  ): Promise<string> {
    const listRes = await callApp(app, {
      method: 'GET',
      url: '/api/devices/pending',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(listRes.status).toBe(200);
    const { pending } = JSON.parse(listRes.body) as { pending: Array<{ id: string }> };
    expect(pending.length).toBeGreaterThan(0);
    for (const p of pending) {
      const appRes = await callApp(app, {
        method: 'POST',
        url: `/api/devices/${p.id}/approve`,
        remoteIp: '127.0.0.1',
        headers: { 'x-droplan-token': localSecret },
      });
      expect(appRes.status).toBe(200);
    }
    const pollRes = await callApp(app, {
      method: 'GET',
      url: '/api/auth/pending',
      remoteIp,
      headers: { Cookie: pendingCookie },
    });
    expect(pollRes.status).toBe(200);
    expect(JSON.parse(pollRes.body).status).toBe('approved');
    const setCookies = (pollRes.headers['set-cookie'] as string[]) ?? [];
    const sessCookie = setCookies.find((c) => c.startsWith('droplan_sess='));
    expect(sessCookie).toBeDefined();
    return (sessCookie ?? '').split(';')[0] ?? pendingCookie;
  }

  afterAll(() => {
    delete process.env['DROPLAN_LOCAL_SECRET'];
    rmSync(dir, { recursive: true, force: true });
  });

  it('auto-authenticates single-use QR (?q=token) via pending approval with SameSite=Lax cookies and ignores static ?c=PIN', async () => {
    const { clearAuthRateLimits, resetApprovalAndSessionState } = await import('./session.js');
    clearAuthRateLimits();
    resetApprovalAndSessionState();

    // Static ?c=PIN must NEVER authenticate
    const legacyRes = await callApp(app, {
      method: 'GET',
      url: `/?c=${sessionCode}`,
      remoteIp: '192.168.1.42',
    });
    expect(legacyRes.status).toBe(200);
    expect(legacyRes.headers['set-cookie']).toBeUndefined();
    expect(legacyRes.body).toContain('id="pinRow"');

    // Valid ?q=token grants a pending session, serves pending.html at /, then rotates on Mac approval
    const { token, res: r1 } = await mintQrAndRedeem('192.168.1.42');
    expect(r1.status).toBe(302);
    expect(r1.headers['location']).toBe('/');

    const setCookies = r1.headers['set-cookie'];
    expect(Array.isArray(setCookies)).toBe(true);
    const pendingCookie =
      ((setCookies as string[]).find((c) => c.startsWith('droplan_sess=')) ?? '').split(';')[0] ??
      '';
    expect(pendingCookie).toContain('droplan_sess=');

    // Reusing the same QR token fails (single use)
    const reuseRes = await callApp(app, {
      method: 'GET',
      url: `/?q=${encodeURIComponent(token)}`,
      remoteIp: '192.168.1.43',
    });
    expect(reuseRes.status).toBe(401);

    // Pending session sees pending.html at / and gets 403 { pending: true } on all data routes
    const pendingPage = await callApp(app, {
      method: 'GET',
      url: '/',
      remoteIp: '192.168.1.42',
      headers: { Cookie: pendingCookie },
    });
    expect(pendingPage.status).toBe(200);
    expect(pendingPage.body).toContain('Waiting for approval on your Mac');
    const pendingFiles = await callApp(app, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '192.168.1.42',
      headers: { Cookie: pendingCookie },
    });
    expect(pendingFiles.status).toBe(403);
    expect(JSON.parse(pendingFiles.body)).toEqual({
      error: 'Device approval required',
      pending: true,
    });

    const approvedCookie = await approveAllPendingAndExchange(pendingCookie, '192.168.1.42');
    expect(approvedCookie).not.toBe(pendingCookie);

    const r2 = await callApp(app, {
      method: 'GET',
      url: '/',
      remoteIp: '192.168.1.42',
      headers: { Cookie: approvedCookie },
    });
    expect(r2.status).toBe(200);
    expect(r2.body).toContain('id="v2-bottom-nav"');
  });

  it('rejects fallback 0000 in QR URL and serves auth page', async () => {
    const res = await callApp(app, {
      method: 'GET',
      url: '/?q=invalid-qr-token',
      remoteIp: '192.168.1.44',
    });

    expect(res.status).toBe(401);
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

    const localCodeNoSecret = await callApp(app, {
      method: 'GET',
      url: '/api/session-code',
      remoteIp: '127.0.0.1',
    });
    expect(localCodeNoSecret.status).toBe(401);

    const localCode = await callApp(app, {
      method: 'GET',
      url: '/api/session-code',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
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

    const { clearAuthRateLimits, resetApprovalAndSessionState } = await import('./session.js');
    clearAuthRateLimits();
    resetApprovalAndSessionState();

    const authRes = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.42',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: sessionCode }),
    });
    expect(authRes.status).toBe(202);
    const pendingCookie =
      ((authRes.headers['set-cookie'] as string[])[0] ?? '').split(';')[0] ?? '';
    const authCookie = await approveAllPendingAndExchange(pendingCookie, '192.168.1.42');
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
          headers: { 'x-droplan-token': localSecret },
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

  it('exposes /api/auth/config and enforces rate-limiting on /api/auth and /?q=', async () => {
    const cfgRes = await callApp(app, {
      method: 'GET',
      url: '/api/auth/config',
      remoteIp: '192.168.1.99',
    });
    expect(cfgRes.status).toBe(200);
    expect(JSON.parse(cfgRes.body)).toEqual({ pinLength: sessionCode.length });

    const { clearAuthRateLimits, mintQrToken } = await import('./session.js');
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

    // QR auto-auth /?q= is also locked out for that IP
    const qrTok = mintQrToken().token;
    const lockedQr = await callApp(app, {
      method: 'GET',
      url: `/?q=${encodeURIComponent(qrTok)}`,
      remoteIp: '192.168.1.99',
    });
    expect(lockedQr.status).toBe(429);

    clearAuthRateLimits();
  });

  it('authenticates via POST /api/auth with valid PIN after approval and rejects wrong PIN', async () => {
    const { clearAuthRateLimits, resetApprovalAndSessionState } = await import('./session.js');
    clearAuthRateLimits();
    resetApprovalAndSessionState();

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
    expect(good.status).toBe(202);
    const pendingCookie = ((good.headers['set-cookie'] as string[])[0] ?? '').split(';')[0] ?? '';
    const cookie = await approveAllPendingAndExchange(pendingCookie, '192.168.1.42');

    const filesRes = await callApp(app, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '192.168.1.42',
      headers: { Cookie: cookie },
    });
    expect(filesRes.status).toBe(200);
  });

  it('switches browser UI between V1 and V2 without resetting session and guards admin endpoints', async () => {
    const { clearAuthRateLimits, resetApprovalAndSessionState } = await import('./session.js');
    clearAuthRateLimits();
    resetApprovalAndSessionState();

    const authRes = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.77',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: sessionCode }),
    });
    expect(authRes.status).toBe(202);
    const pendingCookie =
      ((authRes.headers['set-cookie'] as string[])[0] ?? '').split(';')[0] ?? '';
    const cookie = await approveAllPendingAndExchange(pendingCookie, '192.168.1.77');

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
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ uiVersion: 'v3' }),
    });
    expect(badVal.status).toBe(400);

    const setV2 = await callApp(app, {
      method: 'POST',
      url: '/api/admin/set-ui-version',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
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
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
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
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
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
    expect(indexHtml).not.toContain('onclick="downloadFile');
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
    expect(v2Html).toContain('panel-transfers');
    expect(v2Html).toContain('panel-macfiles');
    expect(v2Html).toContain('tab-transfers');
    expect(v2Html).toContain('tab-macfiles');
    expect(v2Html).toContain('photos-input');
    expect(v2Html).toContain('files-input');
    expect(v2Html).not.toContain('paste-action-btn');
    expect(v2Html).toContain('composer-send-btn');
    expect(v2Html).toContain('M10.03 15.76');
    expect(v2Html).toContain('onmac-search');
    expect(v2Html).toContain('href="/favicon.svg"');
    expect(indexHtml).toContain('href="/favicon.svg"');
    expect(v2Html).toContain('RECENT TRANSFERS');
    expect(v2Html).toContain('Drop to send to Mac');
    expect(v2Html).toContain("Folders can't be sent");
    expect(v2Html).toContain('alerts-sheet');
    expect(v2Html).toContain('conn-banner-wrap');
    expect(v2Html).toContain('/api/health');
    expect(v2Html).toContain('/api/upload/chunk');
    expect(v2Html).toContain('/api/push/pending');
    expect(v2Html).toContain('/api/messages');
    expect(v2Html).toContain('file:push');
    expect(v2Html).toContain('push:cancelled');
    expect(v2Html).toContain('message:received');
    expect(v2Html).toContain('messages:cleared');
    expect(v2Html).toContain('server:stopping');
    expect(v2Html).toContain('Keep this screen on until done');
    expect(v2Html).toContain('PUSH_GROUP_WINDOW_MS');
    expect(v2Html).toContain('Save all');
    expect(v2Html).toContain('Save remaining');
    expect(v2Html).toContain('Save all again');
    expect(v2Html).toContain('Save again');
    expect(v2Html).toContain('Download started');
    expect(v2Html).toContain('Cancelled by Mac');
    expect(v2Html).toContain('Cancel all');
    expect(v2Html).toContain('Retry failed');
    expect(v2Html).toContain('group-header-btn');
    expect(v2Html).toContain('group-file-list');
    expect(v2Html).toContain("Can't reach the Mac");
    expect(v2Html).toContain('Mac stopped sharing');
    expect(v2Html).toContain('Session expired');
    expect(v2Html).toContain('acquireWakeLock');
    expect(v2Html).toContain('env(safe-area-inset-bottom)');
    expect(v2Html).toContain('/fonts/jetbrains-mono-latin-400-normal.woff2');
    expect(v2Html).not.toContain('fonts.googleapis.com');
    // Regression guard: removed the standalone "N files waiting" banner that crowded out individual cards
    expect(v2Html).not.toContain('transfers-waiting-wrap');
    expect(v2Html).not.toContain('files waiting from Mac');
    const v2ChunkMatch = /CHUNK_SIZE\s*=\s*(\d+(?:\s*\*\s*\d+)*)/.exec(v2Html);
    const v1ChunkMatch = /CHUNK_SIZE\s*=\s*(\d+(?:\s*\*\s*\d+)*)/.exec(indexHtml);
    expect(v2ChunkMatch).toBeTruthy();
    expect(v1ChunkMatch).toBeTruthy();
    expect(v2Html).toContain('CHUNK_SIZE = 8 * 1024 * 1024');
    expect(indexHtml).toContain('CHUNK_SIZE = 8 * 1024 * 1024');
    expect(v2Html).toContain('res.status === 507');
    expect(indexHtml).toContain('res.status === 507');

    // Execute v2.html inline script as a whole in VM and verify exposed pure helpers
    const v2Script = v2Html.match(/<script>([\s\S]*)<\/script>/)?.[1] ?? '';
    const mkDummyEl = () => ({
      style: {},
      className: '',
      textContent: '',
      innerHTML: '',
      value: '',
      dataset: {},
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
      setAttribute() {},
      addEventListener() {},
      appendChild() {},
      removeChild() {},
      querySelectorAll: () => [],
    });
    const vmWindow: Record<string, unknown> = {
      addEventListener() {},
      location: { href: '/' },
      isSecureContext: false,
      innerHeight: 800,
      innerWidth: 390,
      matchMedia: () => ({ matches: false }),
      getSelection: () => null,
    };
    runInNewContext(v2Script, {
      window: vmWindow,
      navigator: { userAgent: 'TestAgent', platform: '', maxTouchPoints: 0 },
      localStorage: { getItem: () => null, setItem() {} },
      document: {
        title: 'DropLAN',
        hidden: false,
        visibilityState: 'visible',
        body: mkDummyEl(),
        head: mkDummyEl(),
        activeElement: null,
        getElementById: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        createElement: mkDummyEl,
      },
      fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
      URL,
      TextEncoder,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: () => 0,
    });
    const helpers = vmWindow['__droplanPhoneHelpers'] as {
      PUSH_GROUP_WINDOW_MS: number;
      classifyConnectionState: (ctx: Record<string, unknown>) => string;
      parseStrictHttpUrl: (raw: string) => string | null;
      formatExpiresIn: (expiresAt: string, nowMs?: number) => string;
      isPushExpired: (push: Record<string, unknown>, nowMs?: number) => boolean;
      isPushLive: (push: Record<string, unknown>, nowMs?: number) => boolean;
      isGroupDefaultExpanded: (count: number) => boolean;
      resolveGroupExpanded: (
        groupId: string,
        count: number,
        expandedMap?: Map<string, boolean>
      ) => boolean;
      groupPushOffers: (
        offers: Array<Record<string, unknown>>,
        windowMs?: number
      ) => Array<{
        key: string;
        id: string;
        kind: string;
        ts: number;
        isGroup: boolean;
        items: Array<Record<string, unknown>>;
      }>;
      getGroupSaveAllLabel: (
        items: Array<Record<string, unknown>>,
        nowMs?: number
      ) => string | null;
      getPushGroupHeaderState: (
        items: Array<Record<string, unknown>>,
        nowMs?: number
      ) => {
        liveCount: number;
        totalCount: number;
        cancelledCount: number;
        totalLiveBytes: number;
        earliestExpiresAt: string | null;
        allCancelled: boolean;
        allExpired: boolean;
        saveAllLabel: string | null;
      };
      getWaitingOffersCount: (
        offersMap: Map<string, Record<string, unknown>>,
        nowMs?: number
      ) => number;
      mergeTimelineItems: (
        params: Record<string, unknown>
      ) => Array<{ key: string; kind: string; ts: number; items?: Array<Record<string, unknown>> }>;
      hasFilesDrag: (dt: { types?: string[] } | null) => boolean;
    };
    expect(helpers.PUSH_GROUP_WINDOW_MS).toBe(2000);
    expect(helpers.classifyConnectionState({ authExpired: true })).toBe('session_expired');
    expect(helpers.classifyConnectionState({ serverStopped: true })).toBe('stopped');
    expect(helpers.classifyConnectionState({ socketConnected: true })).toBe('online');
    expect(helpers.classifyConnectionState({ socketConnected: false, healthOk: false })).toBe(
      'unreachable'
    );
    expect(helpers.parseStrictHttpUrl('https://example.com/a?x=1')).toBe(
      'https://example.com/a?x=1'
    );
    expect(helpers.parseStrictHttpUrl('http://192.168.1.5:3000')).toBe('http://192.168.1.5:3000/');
    expect(helpers.parseStrictHttpUrl('javascript:alert(1)')).toBeNull();
    expect(helpers.parseStrictHttpUrl('file:///etc/passwd')).toBeNull();

    const nowMs = Date.parse('2026-01-01T10:00:00.000Z');
    expect(helpers.formatExpiresIn('2026-01-01T10:05:00.000Z', nowMs)).toBe('expires in 5 min');
    expect(helpers.formatExpiresIn('2026-01-01T09:59:00.000Z', nowMs)).toBe('Expired');

    // Default expanded vs collapsed rule at 3 vs 4 files + session toggle persistence
    expect(helpers.isGroupDefaultExpanded(2)).toBe(true);
    expect(helpers.isGroupDefaultExpanded(3)).toBe(true);
    expect(helpers.isGroupDefaultExpanded(4)).toBe(false);
    const toggleMap = new Map<string, boolean>();
    expect(helpers.resolveGroupExpanded('pgrp:a', 5, toggleMap)).toBe(false);
    toggleMap.set('pgrp:a', true);
    expect(helpers.resolveGroupExpanded('pgrp:a', 5, toggleMap)).toBe(true);
    expect(helpers.resolveGroupExpanded('pgrp:b', 3, toggleMap)).toBe(true);
    toggleMap.set('pgrp:b', false);
    expect(helpers.resolveGroupExpanded('pgrp:b', 3, toggleMap)).toBe(false);

    // Grouping by 2s time window: 1 file stays single; 3 within 2s become pushGroup; out-of-order 5s apart separate
    const groupedSingle = helpers.groupPushOffers([
      { token: 's1', name: 'one.txt', size: 10, createdAt: '2026-01-01T10:00:00.000Z' },
    ]);
    expect(groupedSingle).toHaveLength(1);
    expect(groupedSingle[0]?.kind).toBe('push');
    expect(groupedSingle[0]?.isGroup).toBe(false);

    const groupedOutOfOrder = helpers.groupPushOffers([
      { token: 'b2', name: 'later1.txt', size: 30, createdAt: '2026-01-01T10:00:05.500Z' },
      { token: 'a3', name: 'batch3.txt', size: 12, createdAt: '2026-01-01T10:00:00.400Z' },
      { token: 'a1', name: 'batch1.txt', size: 10, createdAt: '2026-01-01T10:00:00.000Z' },
      { token: 'b1', name: 'later2.txt', size: 20, createdAt: '2026-01-01T10:00:05.000Z' },
      { token: 'a2', name: 'batch2.txt', size: 11, createdAt: '2026-01-01T10:00:00.200Z' },
    ]);
    expect(groupedOutOfOrder).toHaveLength(2);
    expect(groupedOutOfOrder[0]?.kind).toBe('pushGroup');
    expect(groupedOutOfOrder[0]?.id).toBe('pgrp:b1');
    expect(groupedOutOfOrder[0]?.items.map((x) => x['token'])).toEqual(['b1', 'b2']);
    expect(groupedOutOfOrder[1]?.kind).toBe('pushGroup');
    expect(groupedOutOfOrder[1]?.id).toBe('pgrp:a1');
    expect(groupedOutOfOrder[1]?.items.map((x) => x['token'])).toEqual(['a1', 'a2', 'a3']);

    // Save all label state machine + aggregate header state with cancelled/expired members
    const pushBatch = [
      {
        token: 'g1',
        size: 100,
        expiresAt: '2026-01-01T10:15:00.000Z',
        _started: false,
        _cancelled: false,
      },
      {
        token: 'g2',
        size: 200,
        expiresAt: '2026-01-01T10:10:00.000Z',
        _started: false,
        _cancelled: false,
      },
      {
        token: 'g3',
        size: 300,
        expiresAt: '2026-01-01T10:12:00.000Z',
        _started: false,
        _cancelled: false,
      },
    ];
    expect(helpers.getGroupSaveAllLabel(pushBatch, nowMs)).toBe('Save all');
    pushBatch[0]!._started = true;
    expect(helpers.getGroupSaveAllLabel(pushBatch, nowMs)).toBe('Save remaining (2)');
    pushBatch[1]!._cancelled = true;
    expect(helpers.getGroupSaveAllLabel(pushBatch, nowMs)).toBe('Save remaining (1)');
    const partialHdr = helpers.getPushGroupHeaderState(pushBatch, nowMs);
    expect(partialHdr).toMatchObject({
      liveCount: 2,
      totalCount: 3,
      cancelledCount: 1,
      totalLiveBytes: 400,
      earliestExpiresAt: '2026-01-01T10:12:00.000Z',
      allCancelled: false,
      allExpired: false,
      saveAllLabel: 'Save remaining (1)',
    });
    pushBatch[2]!._started = true;
    expect(helpers.getGroupSaveAllLabel(pushBatch, nowMs)).toBe('Save all again');
    const allExpiredHdr = helpers.getPushGroupHeaderState(
      pushBatch,
      Date.parse('2026-01-01T10:20:00.000Z')
    );
    expect(allExpiredHdr).toMatchObject({
      liveCount: 0,
      allExpired: true,
      allCancelled: false,
      saveAllLabel: null,
    });
    const allCancelledHdr = helpers.getPushGroupHeaderState(
      pushBatch.map((x) => ({ ...x, _cancelled: true })),
      nowMs
    );
    expect(allCancelledHdr).toMatchObject({
      liveCount: 0,
      allCancelled: true,
      allExpired: false,
      saveAllLabel: null,
    });

    const offers = new Map<string, Record<string, unknown>>([
      [
        'o1',
        { token: 'o1', expiresAt: '2026-01-01T10:15:00.000Z', _started: false, _cancelled: false },
      ],
      [
        'o2',
        { token: 'o2', expiresAt: '2026-01-01T10:15:00.000Z', _started: true, _cancelled: false },
      ],
      [
        'o3',
        { token: 'o3', expiresAt: '2026-01-01T09:50:00.000Z', _started: false, _cancelled: false },
      ],
      [
        'o4',
        { token: 'o4', expiresAt: '2026-01-01T10:15:00.000Z', _started: false, _cancelled: true },
      ],
    ]);
    expect(helpers.getWaitingOffersCount(offers, nowMs)).toBe(1);

    const timeline = helpers.mergeTimelineItems({
      pushes: [
        { token: 'p1', createdAt: '2026-01-01T10:01:00.000Z' },
        { token: 'p1', createdAt: '2026-01-01T10:01:00.000Z' },
      ],
      texts: [{ id: 't1', createdAt: '2026-01-01T10:02:00.000Z' }],
      uploadEntries: [
        {
          id: 'u1',
          isGroup: false,
          cancelled: false,
          createdAtMs: Date.parse('2026-01-01T10:03:00.000Z'),
        },
        {
          id: 'u2',
          isGroup: true,
          cancelled: true,
          createdAtMs: Date.parse('2026-01-01T10:04:00.000Z'),
        },
      ],
      maxItems: 100,
    });
    expect(timeline.map((i) => i.key)).toEqual(['up:u1', 'text:t1', 'push:p1']);
    expect(helpers.hasFilesDrag({ types: ['Files', 'text/plain'] })).toBe(true);
    expect(helpers.hasFilesDrag({ types: ['text/plain'] })).toBe(false);

    const authHtml = readFileSync(join(__dirname, 'browser-ui', 'auth.html'), 'utf8');
    expect(authHtml).toContain('/fonts/montserrat-latin-400-normal.woff2');
    expect(authHtml).toContain('/fonts/jetbrains-mono-latin-400-normal.woff2');
    expect(authHtml).toContain('/api/auth/config');
    expect(authHtml).toContain('Retry-After');
    expect(authHtml).toContain('prefers-reduced-motion');
    expect(authHtml).toContain('one-time-code');
    expect(authHtml).toContain(
      'Find the PIN in the DropLAN window on your Mac, or scan its QR code.'
    );
    expect(authHtml).not.toContain('fonts.googleapis.com');
  });

  it('F-01 integration: blocks cross-origin/DNS-rebinding probes, requires local secret on every loopback admin route, and fails closed when secret unset', async () => {
    // 1. Audit probe reproduction: foreign Origin + foreign Host rejected cleanly with 421 and generic body
    const rebindCode = await callApp(app, {
      method: 'GET',
      url: '/api/session-code',
      remoteIp: '127.0.0.1',
      headers: { host: 'evil.example:3000', origin: 'http://evil.example' },
    });
    expect(rebindCode.status).toBe(421);
    expect(rebindCode.headers['access-control-allow-origin']).toBeUndefined();
    expect(rebindCode.body).not.toContain('evil.example');
    expect(rebindCode.body).not.toContain(sessionCode);

    const rebindPush = await callApp(app, {
      method: 'POST',
      url: '/api/push',
      remoteIp: '127.0.0.1',
      headers: {
        host: 'evil.example:3000',
        origin: 'http://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ filePaths: ['/etc/passwd'] }),
    });
    expect(rebindPush.status).toBe(421);

    // 2. Foreign Origin with valid Host gets no CORS allow headers on OPTIONS / GET and 403 on preflight/mutations
    const foreignOptions = await callApp(app, {
      method: 'OPTIONS',
      url: '/api/push',
      remoteIp: '127.0.0.1',
      headers: { host: '127.0.0.1:3000', origin: 'http://evil.example' },
    });
    expect(foreignOptions.status).toBe(403);
    expect(foreignOptions.headers['access-control-allow-origin']).toBeUndefined();
    expect(foreignOptions.headers['access-control-allow-headers']).toBeUndefined();

    const foreignGetCode = await callApp(app, {
      method: 'GET',
      url: '/api/session-code',
      remoteIp: '127.0.0.1',
      headers: { host: '127.0.0.1:3000', origin: 'http://evil.example' },
    });
    expect(foreignGetCode.status).toBe(401);
    expect(foreignGetCode.headers['access-control-allow-origin']).toBeUndefined();
    expect(foreignGetCode.body).not.toContain(sessionCode);

    const foreignPostPush = await callApp(app, {
      method: 'POST',
      url: '/api/push',
      remoteIp: '127.0.0.1',
      headers: {
        host: '127.0.0.1:3000',
        origin: 'http://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ filePaths: ['/etc/passwd'] }),
    });
    expect(foreignPostPush.status).toBe(403);
    expect(foreignPostPush.headers['access-control-allow-origin']).toBeUndefined();

    // 3. Zero-CORS: app://droplan, null, file://, and remote origins are all rejected without CORS headers
    const loopbackAppOrigin = await callApp(app, {
      method: 'OPTIONS',
      url: '/api/files',
      remoteIp: '127.0.0.1',
      headers: { host: '127.0.0.1:3000', origin: 'app://droplan' },
    });
    expect(loopbackAppOrigin.status).toBe(403);
    expect(loopbackAppOrigin.headers['access-control-allow-origin']).toBeUndefined();
    expect(loopbackAppOrigin.headers['vary']).toBeUndefined();

    const loopbackNullOrigin = await callApp(app, {
      method: 'OPTIONS',
      url: '/api/files',
      remoteIp: '127.0.0.1',
      headers: { host: '127.0.0.1:3000', origin: 'null' },
    });
    expect(loopbackNullOrigin.status).toBe(403);
    expect(loopbackNullOrigin.headers['access-control-allow-origin']).toBeUndefined();

    const loopbackFileOrigin = await callApp(app, {
      method: 'OPTIONS',
      url: '/api/files',
      remoteIp: '127.0.0.1',
      headers: { host: '127.0.0.1:3000', origin: 'file://' },
    });
    expect(loopbackFileOrigin.status).toBe(403);
    expect(loopbackFileOrigin.headers['access-control-allow-origin']).toBeUndefined();

    const remoteAppOrigin = await callApp(app, {
      method: 'OPTIONS',
      url: '/api/files',
      remoteIp: '192.168.1.42',
      headers: { host: '192.168.1.5:3000', origin: 'app://droplan' },
    });
    expect(remoteAppOrigin.status).toBe(403);
    expect(remoteAppOrigin.headers['access-control-allow-origin']).toBeUndefined();

    // 4. Every loopback-trusting route returns 401 without secret and works with valid secret
    const loopbackTargets: Array<{
      method: string;
      url: string;
      body?: string;
      okStatuses: number[];
    }> = [
      { method: 'GET', url: '/api/session-code', okStatuses: [200] },
      { method: 'GET', url: '/api/devices', okStatuses: [200] },
      { method: 'GET', url: '/api/devices/pending', okStatuses: [200] },
      { method: 'POST', url: '/api/devices/nonexistent/approve', okStatuses: [404] },
      { method: 'POST', url: '/api/devices/nonexistent/deny', okStatuses: [404] },
      { method: 'POST', url: '/api/devices/nonexistent/block', okStatuses: [404] },
      { method: 'POST', url: '/api/devices/nonexistent/disconnect', okStatuses: [404] },
      { method: 'POST', url: '/api/admin/qr', okStatuses: [200] },
      {
        method: 'POST',
        url: '/api/admin/pin-length',
        body: JSON.stringify({ pinLength: 6 }),
        okStatuses: [200],
      },
      {
        method: 'POST',
        url: '/api/admin/require-approval',
        body: JSON.stringify({ requireApproval: true }),
        okStatuses: [200],
      },
      {
        method: 'POST',
        url: '/api/admin/set-download-folder',
        body: JSON.stringify({ folder: dir }),
        okStatuses: [200],
      },
      { method: 'GET', url: '/api/admin/ui-version', okStatuses: [200] },
      {
        method: 'POST',
        url: '/api/admin/set-ui-version',
        body: JSON.stringify({ uiVersion: 'v2' }),
        okStatuses: [200],
      },
      { method: 'POST', url: '/api/shutdown', okStatuses: [401] }, // only tested unauthorized below
      { method: 'DELETE', url: '/api/files/nonexistent', okStatuses: [404] },
      {
        method: 'POST',
        url: '/api/admin/push-grants',
        body: JSON.stringify({ filePaths: [] }),
        okStatuses: [400],
      },
      {
        method: 'POST',
        url: '/api/push',
        body: JSON.stringify({ grantIds: [] }),
        okStatuses: [400],
      },
      { method: 'GET', url: '/api/pushes', okStatuses: [200] },
      { method: 'DELETE', url: `/api/push/${'a'.repeat(48)}`, okStatuses: [404] },
      { method: 'GET', url: '/api/files', okStatuses: [200] },
      { method: 'GET', url: '/api/messages', okStatuses: [200] },
      { method: 'DELETE', url: '/api/messages', okStatuses: [200] },
    ];

    for (const target of loopbackTargets) {
      const noToken = await callApp(app, {
        method: target.method,
        url: target.url,
        remoteIp: '127.0.0.1',
        headers: target.body ? { 'content-type': 'application/json' } : undefined,
        body: target.body,
      });
      expect(noToken.status).toBe(401);

      const wrongToken = await callApp(app, {
        method: target.method,
        url: target.url,
        remoteIp: '127.0.0.1',
        headers: {
          'x-droplan-token': 'wrong-secret',
          ...(target.body ? { 'content-type': 'application/json' } : {}),
        },
        body: target.body,
      });
      expect(wrongToken.status).toBe(401);

      if (target.url !== '/api/shutdown') {
        const withToken = await callApp(app, {
          method: target.method,
          url: target.url,
          remoteIp: '127.0.0.1',
          headers: {
            'x-droplan-token': localSecret,
            ...(target.body ? { 'content-type': 'application/json' } : {}),
          },
          body: target.body,
        });
        expect(target.okStatuses).toContain(withToken.status);
      }
    }

    // 5. Fail closed when DROPLAN_LOCAL_SECRET is unset
    const saved = process.env['DROPLAN_LOCAL_SECRET'];
    delete process.env['DROPLAN_LOCAL_SECRET'];
    try {
      const unsetRes = await callApp(app, {
        method: 'GET',
        url: '/api/session-code',
        remoteIp: '127.0.0.1',
      });
      expect(unsetRes.status).toBe(401);

      const unsetWithPriorSecret = await callApp(app, {
        method: 'GET',
        url: '/api/devices',
        remoteIp: '127.0.0.1',
        headers: { 'x-droplan-token': localSecret },
      });
      expect(unsetWithPriorSecret.status).toBe(401);
    } finally {
      process.env['DROPLAN_LOCAL_SECRET'] = saved;
    }
  });
});

describe('Security Batch 3 Integration (F-04, F-05, F-09, F-11)', () => {
  let dir: string;
  let nowMs: number;
  let clientIpHeader: string | undefined;
  let emittedEvents: Array<{ room: string; event: string; payload: unknown }>;
  let app: Express;
  let localSecret: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'droplan-batch3-test-'));
    process.env['DOWNLOAD_FOLDER'] = dir;
    localSecret = randomBytes(32).toString('hex');
    process.env['DROPLAN_LOCAL_SECRET'] = localSecret;
    nowMs = 1_000_000_000;
    clientIpHeader = undefined;
    emittedEvents = [];

    const { createApp } = await import('./server.js');
    const { setRequireApproval, clearAuthRateLimits, resetApprovalAndSessionState } =
      await import('./session.js');
    const { setUploadDir } = await import('./routes/upload.js');
    setUploadDir(dir);
    clearAuthRateLimits();
    resetApprovalAndSessionState();
    setRequireApproval(true);

    const io = {
      to: (room: string) => ({
        emit: (event: string, payload: unknown) => {
          emittedEvents.push({ room, event, payload });
        },
      }),
      emit: (event: string, payload: unknown) => {
        emittedEvents.push({ room: '*', event, payload });
      },
      sockets: { sockets: new Map() },
    } as unknown as SocketIOServer;

    app = createApp(io, {} as HttpServer, {
      now: () => nowMs,
      getClientAddress: (req) =>
        (typeof req.headers['x-sim-ip'] === 'string' ? req.headers['x-sim-ip'] : undefined) ??
        clientIpHeader,
    });
  });

  afterAll(async () => {
    const { setRequireApproval, clearAuthRateLimits, resetApprovalAndSessionState } =
      await import('./session.js');
    clearAuthRateLimits();
    resetApprovalAndSessionState();
    setRequireApproval(true);
    delete process.env['DROPLAN_LOCAL_SECRET'];
    rmSync(dir, { recursive: true, force: true });
  });

  it('enforces baseline security headers and strict SHA-256 CSP on every HTML page and API route', async () => {
    const { createSession, resetApprovalAndSessionState, clearAuthRateLimits } =
      await import('./session.js');
    clearAuthRateLimits();
    resetApprovalAndSessionState();

    // 1. Pre-login surface & security headers
    const health = await callApp(app, {
      method: 'GET',
      url: '/api/health',
      remoteIp: '192.168.1.10',
    });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ status: 'ok' });
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['referrer-policy']).toBe('no-referrer');
    expect(health.headers['x-frame-options']).toBe('DENY');
    expect(health.headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
    expect(health.headers['cache-control']).toBe('no-store');

    // /api/info and /api/status must reject unauthenticated callers
    expect(
      (await callApp(app, { method: 'GET', url: '/api/info', remoteIp: '192.168.1.10' })).status
    ).toBe(401);
    expect(
      (await callApp(app, { method: 'GET', url: '/api/status', remoteIp: '192.168.1.10' })).status
    ).toBe(401);

    // auth.html CSP
    const authPage = await callApp(app, { method: 'GET', url: '/', remoteIp: '192.168.1.10' });
    expect(authPage.status).toBe(200);
    expect(authPage.headers['cache-control']).toBe('no-store');
    const authCsp = String(authPage.headers['content-security-policy'] ?? '');
    expect(authCsp).toContain("default-src 'none'");
    expect(authCsp).toContain("'sha256-");
    expect(authCsp).not.toContain("'unsafe-inline'");
    expect(authCsp).not.toContain("'unsafe-eval'");

    // pending.html CSP
    const pendingTok = createSession('pend-csp-dev', 'pending', nowMs);
    const pendingPage = await callApp(app, {
      method: 'GET',
      url: '/',
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${pendingTok}` },
    });
    expect(pendingPage.status).toBe(200);
    expect(pendingPage.body).toContain('Waiting for approval on your Mac');
    const pendingCsp = String(pendingPage.headers['content-security-policy'] ?? '');
    expect(pendingCsp).toContain("'sha256-");
    expect(pendingCsp).not.toContain("'unsafe-inline'");

    // v2.html & index.html CSP
    const approvedTok = createSession('ok-csp-dev', 'approved', nowMs);
    for (const ui of ['v2', 'v1'] as const) {
      const page = await callApp(app, {
        method: 'GET',
        url: `/?ui=${ui}`,
        remoteIp: '192.168.1.10',
        headers: { Cookie: `droplan_sess=${approvedTok}` },
      });
      expect(page.status).toBe(200);
      const csp = String(page.headers['content-security-policy'] ?? '');
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("'sha256-");
      expect(csp).not.toContain("'unsafe-inline'");
      expect(csp).not.toContain("'unsafe-eval'");
    }

    // /api/info and /api/status work after approved session
    const infoOk = await callApp(app, {
      method: 'GET',
      url: '/api/info',
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${approvedTok}` },
    });
    expect(infoOk.status).toBe(200);
    expect(JSON.parse(infoOk.body).hostname).toBeTruthy();

    const statusOk = await callApp(app, {
      method: 'GET',
      url: '/api/status',
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${approvedTok}` },
    });
    expect(statusOk.status).toBe(200);
  });

  it('handles approval deny, 60s timeout, block, phone guard on approval APIs, and live PIN length rotation', async () => {
    const { getSessionCode, resetApprovalAndSessionState, clearAuthRateLimits } =
      await import('./session.js');
    clearAuthRateLimits();
    resetApprovalAndSessionState();
    emittedEvents.length = 0;

    // Login -> pending
    const pin = getSessionCode();
    const authRes = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.55',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'iPhone Safari' },
      body: JSON.stringify({ code: pin }),
    });
    expect(authRes.status).toBe(202);
    const pendingCookie =
      ((authRes.headers['set-cookie'] as string[])[0] ?? '').split(';')[0] ?? '';

    const pendingEvent = emittedEvents.find((e) => e.event === 'device:pending');
    expect(pendingEvent?.room).toBe('renderer');
    const reqId = (pendingEvent?.payload as { id: string }).id;

    // Phone cannot access /api/info, /api/devices/pending, or approve itself
    expect(
      (
        await callApp(app, {
          method: 'GET',
          url: '/api/info',
          remoteIp: '192.168.1.55',
          headers: { Cookie: pendingCookie },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await callApp(app, {
          method: 'POST',
          url: `/api/devices/${reqId}/approve`,
          remoteIp: '192.168.1.55',
          headers: { Cookie: pendingCookie },
        })
      ).status
    ).toBe(403);

    // Deny -> pending status reports denied
    const denyRes = await callApp(app, {
      method: 'POST',
      url: `/api/devices/${reqId}/deny`,
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(denyRes.status).toBe(200);
    const pollDenied = await callApp(app, {
      method: 'GET',
      url: '/api/auth/pending',
      remoteIp: '192.168.1.55',
      headers: { Cookie: pendingCookie },
    });
    expect(JSON.parse(pollDenied.body).status).toBe('denied');

    // Cooldown prevents immediate retry within 30s, allowed after 31s
    const retryTooSoon = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.55',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pin }),
    });
    expect(retryTooSoon.status).toBe(429);

    nowMs += 31_000;
    const authRes2 = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.55',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pin }),
    });
    expect(authRes2.status).toBe(202);
    const pendingCookie2 =
      ((authRes2.headers['set-cookie'] as string[])[0] ?? '').split(';')[0] ?? '';

    // Advance 61s -> auto-expired
    nowMs += 61_000;
    const pollExpired = await callApp(app, {
      method: 'GET',
      url: '/api/auth/pending',
      remoteIp: '192.168.1.55',
      headers: { Cookie: pendingCookie2 },
    });
    expect(JSON.parse(pollExpired.body).status).toBe('expired');

    // Retry from another IP -> Block -> permanently refused even with valid PIN
    const authRes3 = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.66',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pin }),
    });
    expect(authRes3.status).toBe(202);
    const pendingList = JSON.parse(
      (
        await callApp(app, {
          method: 'GET',
          url: '/api/devices/pending',
          remoteIp: '127.0.0.1',
          headers: { 'x-droplan-token': localSecret },
        })
      ).body
    ) as { pending: Array<{ id: string }> };
    const blockId = pendingList.pending[0]!.id;
    expect(
      (
        await callApp(app, {
          method: 'POST',
          url: `/api/devices/${blockId}/block`,
          remoteIp: '127.0.0.1',
          headers: { 'x-droplan-token': localSecret },
        })
      ).status
    ).toBe(200);

    nowMs += 31_000;
    const blockedRetry = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.66',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pin }),
    });
    expect(blockedRetry.status).toBe(403);

    // Live PIN length toggle (6 -> 4 -> 4 idempotent -> 6)
    const pinChange = await callApp(app, {
      method: 'POST',
      url: '/api/admin/pin-length',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ pinLength: 4 }),
    });
    expect(pinChange.status).toBe(200);
    const pin4 = getSessionCode();
    expect(pin4).toMatch(/^\d{4}$/);

    // Posting same active pinLength is idempotent (does not churn the PIN)
    const sameLen = await callApp(app, {
      method: 'POST',
      url: '/api/admin/pin-length',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ pinLength: 4 }),
    });
    expect(sameLen.status).toBe(200);
    expect(getSessionCode()).toBe(pin4);

    expect(
      (
        await callApp(app, {
          method: 'POST',
          url: '/api/admin/pin-length',
          remoteIp: '127.0.0.1',
          headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
          body: JSON.stringify({ pinLength: 6 }),
        })
      ).status
    ).toBe(200);
  });

  it('enforces multi-source brute-force global lockout and PIN rotation plus per-device message & upload rate limits', async () => {
    const {
      getSessionCode,
      createSession,
      resetApprovalAndSessionState,
      clearAuthRateLimits,
      GLOBAL_FAILURE_ROTATE_THRESHOLD,
    } = await import('./session.js');
    clearAuthRateLimits();
    resetApprovalAndSessionState();
    emittedEvents.length = 0;

    const initialPin = getSessionCode();
    // Send 20 failures in rapid succession from distinct IPs within 10m -> all return 401
    for (let i = 0; i < 20; i++) {
      nowMs += 500;
      const r = await callApp(app, {
        method: 'POST',
        url: '/api/auth',
        remoteIp: '127.0.0.1',
        headers: {
          'Content-Type': 'application/json',
          'x-sim-ip': `198.51.1.${i + 1}`,
        },
        body: JSON.stringify({ code: '000000' }),
      });
      expect(r.status).toBe(401);
    }

    // 21st failure triggers 60s global lockout immediately, locking out completely new sources
    nowMs += 500;
    const r21 = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '127.0.0.1',
      headers: {
        'Content-Type': 'application/json',
        'x-sim-ip': '198.51.1.99',
      },
      body: JSON.stringify({ code: '000000' }),
    });
    expect(r21.status).toBe(429);

    const globalBlocked = await callApp(app, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-sim-ip': '203.0.113.5' },
      body: JSON.stringify({ code: initialPin }),
    });
    expect(globalBlocked.status).toBe(429);

    // Advance past lockout and keep failing from unique IPs until 50 failures in 1h rotates PIN
    for (let i = 21; i < GLOBAL_FAILURE_ROTATE_THRESHOLD + 5; i++) {
      nowMs += 61_000;
      const res = await callApp(app, {
        method: 'POST',
        url: '/api/auth',
        remoteIp: '127.0.0.1',
        headers: {
          'Content-Type': 'application/json',
          'x-sim-ip': `198.51.${Math.floor(i / 200) + 2}.${(i % 200) + 1}`,
        },
        body: JSON.stringify({ code: '000000' }),
      });
      if (res.status === 429) {
        nowMs += 901_000;
      }
      if (getSessionCode() !== initialPin) break;
    }
    expect(getSessionCode()).not.toBe(initialPin);
    expect(
      emittedEvents.some(
        (e) =>
          e.room === 'renderer' &&
          e.event === 'session:pin-changed' &&
          (e.payload as { reason: string }).reason === 'brute_force'
      )
    ).toBe(true);

    // Per-device POST /api/messages rate limit (30/min -> 31st returns 429)
    const msgTok = createSession('msg-rate-dev', 'approved', nowMs);
    for (let i = 0; i < 30; i++) {
      const okRes = await callApp(app, {
        method: 'POST',
        url: '/api/messages',
        remoteIp: '192.168.1.90',
        headers: { 'Content-Type': 'application/json', Cookie: `droplan_sess=${msgTok}` },
        body: JSON.stringify({ text: `m-${i}` }),
      });
      expect(okRes.status).toBe(200);
    }
    const overMsg = await callApp(app, {
      method: 'POST',
      url: '/api/messages',
      remoteIp: '192.168.1.90',
      headers: { 'Content-Type': 'application/json', Cookie: `droplan_sess=${msgTok}` },
      body: JSON.stringify({ text: 'm-31' }),
    });
    expect(overMsg.status).toBe(429);

    // Per-device upload initiation rate limit (60/min -> 61st returns 429)
    const upTok = createSession('up-rate-dev', 'approved', nowMs);
    for (let i = 0; i < 60; i++) {
      const okUp = await callApp(app, {
        method: 'POST',
        url: '/api/upload',
        remoteIp: '192.168.1.91',
        headers: {
          Cookie: `droplan_sess=${upTok}`,
          'content-type': 'application/octet-stream',
        },
      });
      expect(okUp.status).not.toBe(429);
    }
    const overUp = await callApp(app, {
      method: 'POST',
      url: '/api/upload',
      remoteIp: '192.168.1.91',
      headers: {
        Cookie: `droplan_sess=${upTok}`,
        'content-type': 'application/octet-stream',
      },
    });
    expect(overUp.status).toBe(429);
  });
});

describe('Android HTTPS listener & strict credential separation', () => {
  let httpApp: Express;
  let androidApp: Express;
  let dir: string;
  let dataDir: string;
  let localSecret: string;
  const emittedRendererEvents: Array<{ event: string; payload: unknown }> = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'droplan-android-dl-'));
    dataDir = mkdtempSync(join(tmpdir(), 'droplan-android-data-'));
    process.env['DOWNLOAD_FOLDER'] = dir;
    localSecret = randomBytes(32).toString('hex');
    process.env['DROPLAN_LOCAL_SECRET'] = localSecret;

    const { createApp, createAndroidApp } = await import('./server.js');
    const {
      setRequireApproval,
      clearAuthRateLimits,
      resetApprovalAndSessionState,
      rotateSessionPin,
    } = await import('./session.js');
    const { setUploadDir } = await import('./routes/upload.js');
    const { clearMessages } = await import('./store/messageStore.js');
    const { initTrustedDeviceStore } = await import('./store/trustedDeviceStore.js');
    const { loadOrCreateTlsIdentity } = await import('./security/tlsCert.js');
    const { registerPeerSocketServer } = await import('./utils/socketRooms.js');
    const { listDevices, removeDeviceBySocket } = await import('./store/deviceStore.js');

    setUploadDir(dir);
    clearMessages();
    clearAuthRateLimits();
    resetApprovalAndSessionState();
    for (const dev of listDevices()) {
      removeDeviceBySocket(dev.socketId);
    }
    rotateSessionPin();
    setRequireApproval(false); // Browser approval OFF must NOT bypass Android pairing approval!
    initTrustedDeviceStore(dataDir);
    const tlsIdentity = await loadOrCreateTlsIdentity({
      tlsDir: dataDir,
      hadTrustedDevices: false,
    });

    emittedRendererEvents.length = 0;
    const noopIo = {
      to: (room: string) => ({
        emit: (event: string, payload: unknown) => {
          if (room === 'renderer') emittedRendererEvents.push({ event, payload });
        },
      }),
      emit: () => {},
      sockets: { sockets: new Map() },
    } as unknown as SocketIOServer;
    const noopPeerIo = {
      to: () => ({ emit: () => {} }),
      emit: () => {},
      sockets: { sockets: new Map() },
    } as unknown as SocketIOServer;
    registerPeerSocketServer(noopIo, noopPeerIo);

    const mockHttpsServer = {
      address: () => ({ port: 3443, family: 'IPv4', address: '0.0.0.0' }),
    } as unknown as HttpsServer;

    httpApp = createApp(noopIo, {} as HttpServer, { tlsIdentity, httpsPort: 3443 });
    androidApp = createAndroidApp(noopIo, mockHttpsServer, { tlsIdentity, httpsPort: 3443 });
  });

  afterAll(async () => {
    const { setRequireApproval, clearAuthRateLimits, resetApprovalAndSessionState } =
      await import('./session.js');
    const { resetTrustedDeviceStoreForTests } = await import('./store/trustedDeviceStore.js');
    const { listDevices, removeDeviceBySocket } = await import('./store/deviceStore.js');
    clearAuthRateLimits();
    resetApprovalAndSessionState();
    resetTrustedDeviceStoreForTests();
    for (const dev of listDevices()) {
      removeDeviceBySocket(dev.socketId);
    }
    setRequireApproval(true);
    delete process.env['DROPLAN_LOCAL_SECRET'];
    rmSync(dir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('keeps HTTPS vs HTTP credentials isolated, requires approval for pairing, delivers Bearer token once, and cuts off on Forget', async () => {
    const { createSession, getSessionCode } = await import('./session.js');
    const { getDevice, listDevices, registerDevice } = await import('./store/deviceStore.js');

    // 1. On HTTPS, ONLY /api/health, /api/pair, /api/pair/status work without Bearer token
    expect(
      (
        await callApp(androidApp, {
          method: 'GET',
          url: '/api/health',
          remoteIp: '192.168.1.50',
          headers: { host: '192.168.1.10:3443' },
        })
      ).status
    ).toBe(200);

    for (const restrictedPath of ['/api/status', '/api/info', '/api/files', '/api/messages']) {
      const r = await callApp(androidApp, {
        method: 'GET',
        url: restrictedPath,
        remoteIp: '192.168.1.50',
        headers: { host: '192.168.1.10:3443' },
      });
      expect(r.status).toBe(401);
    }

    // Host header validation still enforces HTTPS port / LAN host on HTTPS listener
    const badHost = await callApp(androidApp, {
      method: 'GET',
      url: '/api/health',
      remoteIp: '192.168.1.50',
      headers: { host: 'evil.example:3443' },
    });
    expect(badHost.status).toBe(421);

    // Browser cookies, local secret, and admin routes are REJECTED on HTTPS even from 127.0.0.1
    const browserToken = createSession('browser-dev-1', 'approved');
    registerDevice('sock-b1', 'Mozilla/5.0 Android Chrome', 'browser-dev-1', {
      clientType: 'browser',
      displayName: 'Pixel 8',
    });

    const cookieOnHttps = await callApp(androidApp, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '192.168.1.50',
      headers: {
        host: '192.168.1.10:3443',
        Cookie: `droplan_sess=${browserToken}`,
      },
    });
    expect(cookieOnHttps.status).toBe(401);

    const adminOnHttps = await callApp(androidApp, {
      method: 'GET',
      url: '/api/devices/trusted',
      remoteIp: '127.0.0.1',
      headers: {
        host: '127.0.0.1:3443',
        'x-droplan-token': localSecret,
      },
    });
    expect(adminOnHttps.status).toBe(401);

    const pinAuthOnHttps = await callApp(androidApp, {
      method: 'POST',
      url: '/api/auth',
      remoteIp: '192.168.1.50',
      headers: { host: '192.168.1.10:3443', 'content-type': 'application/json' },
      body: JSON.stringify({ code: getSessionCode() }),
    });
    expect(pinAuthOnHttps.status).toBe(401);

    // 2. Mint single-use pairing QR token from local admin HTTP endpoint
    const mintRes = await callApp(httpApp, {
      method: 'POST',
      url: '/api/admin/android/pair-qr',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(mintRes.status).toBe(200);
    const minted = JSON.parse(mintRes.body) as {
      token: string;
      httpsPort: number;
      fingerprintDisplay: string;
      fingerprintBase64Url: string;
    };
    expect(minted.httpsPort).toBe(3443);
    expect(minted.fingerprintDisplay).toMatch(/^sha256\//);

    // 3. Submit pairing over HTTPS: always pending (202) even with browser requireApproval=false
    const pairRes = await callApp(androidApp, {
      method: 'POST',
      url: '/api/pair',
      remoteIp: '192.168.1.50',
      headers: { host: '192.168.1.10:3443', 'content-type': 'application/json' },
      body: JSON.stringify({
        token: minted.token,
        installId: 'pixel8-install-uuid-1',
        deviceName: 'Pixel 8',
      }),
    });
    expect(pairRes.status).toBe(202);
    const pairBody = JSON.parse(pairRes.body) as { status: string; pollToken: string };
    expect(pairBody.status).toBe('pending');
    expect(pairBody.pollToken).toBeTruthy();

    // Replay of pairing token fails immediately (401)
    const replayPair = await callApp(androidApp, {
      method: 'POST',
      url: '/api/pair',
      remoteIp: '192.168.1.50',
      headers: { host: '192.168.1.10:3443', 'content-type': 'application/json' },
      body: JSON.stringify({
        token: minted.token,
        installId: 'pixel8-install-uuid-2',
        deviceName: 'Evil Clone',
      }),
    });
    expect(replayPair.status).toBe(401);

    // Poll before Mac approval -> still pending
    const pollBefore = await callApp(androidApp, {
      method: 'POST',
      url: '/api/pair/status',
      remoteIp: '192.168.1.50',
      headers: { host: '192.168.1.10:3443', 'content-type': 'application/json' },
      body: JSON.stringify({ pollToken: pairBody.pollToken }),
    });
    expect(JSON.parse(pollBefore.body).status).toBe('pending');

    // Mac reads pending list & approves pairing via localhost admin route
    const pendingListRes = await callApp(httpApp, {
      method: 'GET',
      url: '/api/devices/pending',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(pendingListRes.status).toBe(200);
    const pendingList = JSON.parse(pendingListRes.body) as {
      pending: Array<{ id: string; kind?: string }>;
    };
    const androidPending = pendingList.pending.find((p) => p.kind === 'android_pair');
    expect(androidPending?.id).toBeTruthy();

    const approveRes = await callApp(httpApp, {
      method: 'POST',
      url: `/api/devices/${androidPending!.id}/approve`,
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(approveRes.status).toBe(200);

    // Poll after approval returns deviceId + raw Bearer token ONCE
    const pollApproved = await callApp(androidApp, {
      method: 'POST',
      url: '/api/pair/status',
      remoteIp: '192.168.1.50',
      headers: { host: '192.168.1.10:3443', 'content-type': 'application/json' },
      body: JSON.stringify({ pollToken: pairBody.pollToken }),
    });
    expect(pollApproved.status).toBe(200);
    const handover = JSON.parse(pollApproved.body) as {
      status: string;
      deviceId: string;
      deviceToken: string;
    };
    expect(handover.status).toBe('approved');
    expect(handover.deviceToken.length).toBeGreaterThanOrEqual(42);

    // Second poll attempt cannot re-read token
    const pollSecond = await callApp(androidApp, {
      method: 'POST',
      url: '/api/pair/status',
      remoteIp: '192.168.1.50',
      headers: { host: '192.168.1.10:3443', 'content-type': 'application/json' },
      body: JSON.stringify({ pollToken: pairBody.pollToken }),
    });
    expect(JSON.parse(pollSecond.body).status).toBe('expired');

    // 4. Bearer token works on HTTPS (/api/status, /api/info, /api/files) and is REJECTED on HTTP
    const httpsFiles = await callApp(androidApp, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '192.168.1.50',
      headers: {
        host: '192.168.1.10:3443',
        Authorization: `Bearer ${handover.deviceToken}`,
      },
    });
    expect(httpsFiles.status).toBe(200);

    const httpsInfo = await callApp(androidApp, {
      method: 'GET',
      url: '/api/info',
      remoteIp: '192.168.1.50',
      headers: {
        host: '192.168.1.10:3443',
        Authorization: `Bearer ${handover.deviceToken}`,
      },
    });
    expect(httpsInfo.status).toBe(200);

    const bearerOnHttp = await callApp(httpApp, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '192.168.1.50',
      headers: {
        Authorization: `Bearer ${handover.deviceToken}`,
      },
    });
    expect(bearerOnHttp.status).toBe(401);

    // 5. Same phone (same name & IP) as Android App + Browser stays two distinct devices;
    //    blocking browser never affects paired Android app!
    registerDevice('sock-a1', 'DropLAN-Android/1.0', handover.deviceId, {
      clientType: 'android',
      displayName: 'Pixel 8',
    });
    expect(
      listDevices().filter((d) => d.id === 'browser-dev-1' || d.id === handover.deviceId).length
    ).toBe(2);
    expect(getDevice('browser-dev-1')?.clientType).toBe('browser');
    expect(getDevice(handover.deviceId)?.clientType).toBe('android');

    const { blockClient } = await import('./session.js');
    blockClient('browser-dev-1', '192.168.1.50');
    const afterBrowserBlock = await callApp(androidApp, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '192.168.1.50',
      headers: {
        host: '192.168.1.10:3443',
        Authorization: `Bearer ${handover.deviceToken}`,
      },
    });
    expect(afterBrowserBlock.status).toBe(200);

    // 6. Forget revokes trusted device immediately on HTTPS
    const trustedRes = await callApp(httpApp, {
      method: 'GET',
      url: '/api/devices/trusted',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(trustedRes.status).toBe(200);
    expect(JSON.parse(trustedRes.body).devices).toHaveLength(1);

    const forgetRes = await callApp(httpApp, {
      method: 'DELETE',
      url: `/api/devices/trusted/${handover.deviceId}`,
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(forgetRes.status).toBe(200);
    expect(emittedRendererEvents).toContainEqual({
      event: 'device:removed',
      payload: { deviceId: handover.deviceId, reason: 'forgotten' },
    });

    const revokedFiles = await callApp(androidApp, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '192.168.1.50',
      headers: {
        host: '192.168.1.10:3443',
        Authorization: `Bearer ${handover.deviceToken}`,
      },
    });
    expect(revokedFiles.status).toBe(401);
  });

  it('does not burn valid pairing tokens on 429 cooldown and clears cooldown on Mac New code', async () => {
    const { mintPairingToken, isPairingTokenValid, clearPendingSourceCooldown } =
      await import('./session.js');
    clearPendingSourceCooldown();

    const qr1Res = await callApp(httpApp, {
      method: 'POST',
      url: '/api/admin/android/pair-qr',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(qr1Res.status).toBe(200);
    const qr1 = JSON.parse(qr1Res.body) as { token: string };

    // 1. Scan qr1 -> 202 pending, then Mac Denies it
    const scan1 = await callApp(androidApp, {
      method: 'POST',
      url: '/api/pair',
      remoteIp: '192.168.1.55',
      headers: { host: '192.168.1.10:3443', 'content-type': 'application/json' },
      body: JSON.stringify({
        token: qr1.token,
        installId: 'oneplus-retry-1',
        deviceName: 'OnePlus',
      }),
    });
    expect(scan1.status).toBe(202);

    const pendingRes = await callApp(httpApp, {
      method: 'GET',
      url: '/api/devices/pending',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    const { pending } = JSON.parse(pendingRes.body) as {
      pending: Array<{ id: string; deviceName?: string }>;
    };
    const match = pending.find((p) => p.deviceName === 'OnePlus');
    expect(match?.id).toBeTruthy();
    await callApp(httpApp, {
      method: 'POST',
      url: `/api/devices/${match!.id}/deny`,
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });

    // 2. Scanning another valid token within 30s cooldown returns 429 WITHOUT burning it
    const unburned = mintPairingToken();
    const duringCooldown = await callApp(androidApp, {
      method: 'POST',
      url: '/api/pair',
      remoteIp: '192.168.1.55',
      headers: { host: '192.168.1.10:3443', 'content-type': 'application/json' },
      body: JSON.stringify({
        token: unburned.token,
        installId: 'oneplus-retry-1',
        deviceName: 'OnePlus',
      }),
    });
    expect(duringCooldown.status).toBe(429);
    expect(isPairingTokenValid(unburned.token)).toBe(true);

    // 3. Clicking "New code" on Mac clears cooldown so immediate scan succeeds (202)
    const qr2Res = await callApp(httpApp, {
      method: 'POST',
      url: '/api/admin/android/pair-qr',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(qr2Res.status).toBe(200);
    const qr2 = JSON.parse(qr2Res.body) as { token: string };

    const immediateRescan = await callApp(androidApp, {
      method: 'POST',
      url: '/api/pair',
      remoteIp: '192.168.1.55',
      headers: { host: '192.168.1.10:3443', 'content-type': 'application/json' },
      body: JSON.stringify({
        token: qr2.token,
        installId: 'oneplus-retry-1',
        deviceName: 'OnePlus',
      }),
    });
    expect(immediateRescan.status).toBe(202);
  });
});

describe('Android APK Browser Download Routes (HTTP Only)', () => {
  it('gates /api/android/apk/info and /api/android/apk behind approved sessions, rejects HTTPS, refuses symlinks, and streams valid APKs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-apk-routes-'));
    const dataDir = mkdtempSync(join(tmpdir(), 'droplan-apk-data-'));
    const localSecret = randomBytes(32).toString('hex');
    process.env['DROPLAN_LOCAL_SECRET'] = localSecret;
    process.env['DROPLAN_DATA_DIR'] = dataDir;

    try {
      const { createApp, createAndroidApp } = await import('./server.js');
      const { createSession } = await import('./session.js');
      const { loadOrCreateTlsIdentity } = await import('./security/tlsCert.js');
      const { registerPeerSocketServer } = await import('./utils/socketRooms.js');

      const tlsIdentity = await loadOrCreateTlsIdentity({
        tlsDir: dataDir,
        hadTrustedDevices: false,
      });
      const noopIo = {
        use: () => {},
        on: () => {},
        to: () => ({ emit: () => {} }),
        emit: () => {},
        sockets: { sockets: new Map() },
      } as unknown as SocketIOServer;
      registerPeerSocketServer(noopIo, noopIo);

      const mockHttpsServer = {
        address: () => ({ port: 3443, family: 'IPv4', address: '0.0.0.0' }),
      } as unknown as HttpsServer;

      const apkPath = join(dir, 'DropLAN-test.apk');
      const apkBytes = 'PK\x03\x04-droplan-apk-binary-payload';
      writeFileSync(apkPath, apkBytes, 'utf8');

      const appWithApk = createApp(noopIo, {} as HttpServer, {
        tlsIdentity,
        httpsPort: 3443,
        androidApkPath: apkPath,
      });
      const appMissingApk = createApp(noopIo, {} as HttpServer, {
        tlsIdentity,
        httpsPort: 3443,
        androidApkPath: join(dir, 'missing.apk'),
      });
      const symlinkPath = join(dir, 'link.apk');
      symlinkSync(apkPath, symlinkPath);
      const appSymlinkApk = createApp(noopIo, {} as HttpServer, {
        tlsIdentity,
        httpsPort: 3443,
        androidApkPath: symlinkPath,
      });
      const androidHttpsApp = createAndroidApp(noopIo, mockHttpsServer, {
        tlsIdentity,
        httpsPort: 3443,
      });

      // Unauthenticated browser -> 401
      expect(
        (
          await callApp(appWithApk, {
            method: 'GET',
            url: '/api/android/apk/info',
            remoteIp: '192.168.1.50',
            headers: { host: '192.168.1.10:3000' },
          })
        ).status
      ).toBe(401);
      expect(
        (
          await callApp(appWithApk, {
            method: 'GET',
            url: '/api/android/apk',
            remoteIp: '192.168.1.50',
            headers: { host: '192.168.1.10:3000' },
          })
        ).status
      ).toBe(401);

      // Pending phone session -> 403 { pending: true }
      const pendingSess = createSession('apk-pending-dev', 'pending');
      const pendingRes = await callApp(appWithApk, {
        method: 'GET',
        url: '/api/android/apk/info',
        remoteIp: '192.168.1.50',
        headers: { host: '192.168.1.10:3000', cookie: `droplan_sess=${pendingSess}` },
      });
      expect(pendingRes.status).toBe(403);
      expect(JSON.parse(pendingRes.body)).toEqual({
        error: 'Device approval required',
        pending: true,
      });

      const approvedSess = createSession('apk-approved-dev', 'approved');

      // Missing / symlink APK -> available: false and 404
      const missingInfo = await callApp(appMissingApk, {
        method: 'GET',
        url: '/api/android/apk/info',
        remoteIp: '192.168.1.50',
        headers: { host: '192.168.1.10:3000', cookie: `droplan_sess=${approvedSess}` },
      });
      expect(missingInfo.status).toBe(200);
      expect(JSON.parse(missingInfo.body)).toEqual({ available: false });
      expect(
        (
          await callApp(appMissingApk, {
            method: 'GET',
            url: '/api/android/apk',
            remoteIp: '192.168.1.50',
            headers: { host: '192.168.1.10:3000', cookie: `droplan_sess=${approvedSess}` },
          })
        ).status
      ).toBe(404);

      const symlinkInfo = await callApp(appSymlinkApk, {
        method: 'GET',
        url: '/api/android/apk/info',
        remoteIp: '192.168.1.50',
        headers: { host: '192.168.1.10:3000', cookie: `droplan_sess=${approvedSess}` },
      });
      expect(symlinkInfo.status).toBe(200);
      expect(JSON.parse(symlinkInfo.body)).toEqual({ available: false });

      // Approved phone session w/ valid regular APK -> info + download with safe headers
      const infoRes = await callApp(appWithApk, {
        method: 'GET',
        url: '/api/android/apk/info',
        remoteIp: '192.168.1.50',
        headers: { host: '192.168.1.10:3000', cookie: `droplan_sess=${approvedSess}` },
      });
      expect(infoRes.status).toBe(200);
      const parsedInfo = JSON.parse(infoRes.body) as {
        available: boolean;
        size: number;
        version: string;
        filename: string;
      };
      expect(parsedInfo.available).toBe(true);
      expect(parsedInfo.size).toBe(Buffer.byteLength(apkBytes));
      expect(parsedInfo.filename).toMatch(/^DropLAN-.*\.apk$/);

      const dlRes = await callApp(appWithApk, {
        method: 'GET',
        url: '/api/android/apk',
        remoteIp: '192.168.1.50',
        headers: { host: '192.168.1.10:3000', cookie: `droplan_sess=${approvedSess}` },
      });
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers['content-type']).toBe('application/vnd.android.package-archive');
      expect(String(dlRes.headers['content-disposition'])).toMatch(
        /^attachment; filename="DropLAN-.*\.apk"$/
      );
      expect(dlRes.headers['x-content-type-options']).toBe('nosniff');
      expect(dlRes.headers['cache-control']).toBe('no-store');
      expect(dlRes.body).toBe(apkBytes);

      // HTTPS :3443 listener does not expose HTTP-only APK routes without auth
      const httpsRes = await callApp(androidHttpsApp, {
        method: 'GET',
        url: '/api/android/apk',
        remoteIp: '192.168.1.50',
        headers: { host: '192.168.1.10:3443' },
      });
      expect(httpsRes.status).toBe(401);
    } finally {
      const { resetApprovalAndSessionState } = await import('./session.js');
      resetApprovalAndSessionState();
      delete process.env['DROPLAN_LOCAL_SECRET'];
      delete process.env['DROPLAN_DATA_DIR'];
      rmSync(dir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
