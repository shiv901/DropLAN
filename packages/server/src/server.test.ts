import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'crypto';
import { IncomingMessage, ServerResponse, type Server as HttpServer } from 'http';
import { PassThrough } from 'stream';
import type { Socket } from 'net';
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { runInNewContext } from 'vm';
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
    const { SESSION_CODE } = await import('./session.js');
    const { setUploadDir } = await import('./routes/upload.js');
    setUploadDir(dir);
    sessionCode = SESSION_CODE;

    const io = { emit() {} } as unknown as SocketIOServer;
    app = createApp(io, {} as HttpServer);
  });

  afterAll(() => {
    delete process.env['DROPLAN_LOCAL_SECRET'];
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
    expect(r2.body).toContain('id="v2-bottom-nav"');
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
    expect(v2Html).toContain('paste-action-btn');
    expect(v2Html).toContain('onmac-search');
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

    // 3. Packaged renderer Origin: null / file:// over loopback gets Access-Control-Allow-Origin: null; off loopback rejected
    const loopbackNullOrigin = await callApp(app, {
      method: 'OPTIONS',
      url: '/api/files',
      remoteIp: '127.0.0.1',
      headers: { host: '127.0.0.1:3000', origin: 'null' },
    });
    expect(loopbackNullOrigin.status).toBe(204);
    expect(loopbackNullOrigin.headers['access-control-allow-origin']).toBe('null');
    expect(loopbackNullOrigin.headers['vary']).toBe('Origin');

    const loopbackFileOrigin = await callApp(app, {
      method: 'GET',
      url: '/api/health',
      remoteIp: '127.0.0.1',
      headers: { host: '127.0.0.1:3000', origin: 'file://' },
    });
    expect(loopbackFileOrigin.status).toBe(200);
    expect(loopbackFileOrigin.headers['access-control-allow-origin']).toBe('null');

    const remoteNullOrigin = await callApp(app, {
      method: 'OPTIONS',
      url: '/api/files',
      remoteIp: '192.168.1.42',
      headers: { host: '192.168.1.5:3000', origin: 'null' },
    });
    expect(remoteNullOrigin.status).toBe(403);
    expect(remoteNullOrigin.headers['access-control-allow-origin']).toBeUndefined();

    // 4. Every loopback-trusting route returns 401 without secret and works with valid secret
    const loopbackTargets: Array<{
      method: string;
      url: string;
      body?: string;
      okStatuses: number[];
    }> = [
      { method: 'GET', url: '/api/session-code', okStatuses: [200] },
      { method: 'GET', url: '/api/devices', okStatuses: [200] },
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
        url: '/api/push',
        body: JSON.stringify({ filePaths: [] }),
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
