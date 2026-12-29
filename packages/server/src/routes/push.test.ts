import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomBytes } from 'crypto';
import express, { type Express } from 'express';
import { IncomingMessage, ServerResponse } from 'http';
import { PassThrough } from 'stream';
import type { Socket } from 'net';
import { mkdtempSync, rmSync, writeFileSync, unlinkSync, symlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import type { Server as SocketIOServer } from 'socket.io';
import { createPushRouter } from './push.js';
import {
  getDevice,
  getDeviceCount,
  registerDevice,
  removeDeviceBySocket,
} from '../store/deviceStore.js';
import { createSession } from '../session.js';
import {
  clearPushOffers,
  createPushOffer,
  getPushOffer,
  listActivePushes,
} from '../store/pushStore.js';

interface EmittedEvent {
  room?: string;
  event: string;
  data: unknown;
}

function createMockIo(): { io: SocketIOServer; events: EmittedEvent[] } {
  const events: EmittedEvent[] = [];
  const io = {
    emit(event: string, data: unknown) {
      events.push({ event, data });
    },
    to(room: string) {
      return {
        emit(event: string, data: unknown) {
          events.push({ room, event, data });
        },
      };
    },
  } as unknown as SocketIOServer;
  return { io, events };
}

function dispatch(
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
  json: () => Record<string, unknown>;
}> {
  return new Promise((resolve) => {
    const reqSock = new PassThrough() as unknown as Socket;
    (reqSock as unknown as { remoteAddress: string }).remoteAddress = opts.remoteIp ?? '127.0.0.1';
    const resSock = new PassThrough();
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
      const body = sep >= 0 ? full.slice(sep + 4) : full;
      resolve({
        status: res.statusCode,
        headers: res.getHeaders() as Record<string, string | string[] | undefined>,
        body,
        json: () => JSON.parse(body) as Record<string, unknown>,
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

describe('Push Routes & Store (Send to Phone)', () => {
  let tmpDir: string;
  let sampleFile: string;
  let app: Express;
  let events: EmittedEvent[];
  let phoneAId: string;
  let phoneBId: string;
  let sessA: string;
  let sessB: string;
  let localSecret: string;

  beforeEach(() => {
    localSecret = randomBytes(32).toString('hex');
    process.env['DROPLAN_LOCAL_SECRET'] = localSecret;
    tmpDir = mkdtempSync(join(tmpdir(), 'droplan-push-test-'));
    sampleFile = join(tmpDir, 'hello-world.txt');
    writeFileSync(sampleFile, 'Hello DropLAN Send-To-Phone!');

    clearPushOffers();
    const mock = createMockIo();
    events = mock.events;
    app = express();
    app.use(express.json());
    app.use('/api', createPushRouter(mock.io));

    phoneAId = registerDevice('sock-a', 'Mozilla/5.0 (iPhone)', 'dev-a');
    phoneBId = registerDevice('sock-b', 'Mozilla/5.0 (Linux; Android)', 'dev-b');
    sessA = createSession(phoneAId);
    sessB = createSession(phoneBId);
  });

  afterEach(async () => {
    delete process.env['DROPLAN_LOCAL_SECRET'];
    const { resetServerPushGrantsForTests } = await import('../security/pushGrants.js');
    resetServerPushGrantsForTests();
    removeDeviceBySocket('sock-a');
    removeDeviceBySocket('sock-b');
    clearPushOffers();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  async function pushViaGrants(filePaths: string[], targetDeviceId: string) {
    const grantRes = await dispatch(app, {
      method: 'POST',
      url: '/api/admin/push-grants',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ filePaths }),
    });
    if (grantRes.status !== 200) return grantRes;
    const grants = grantRes.json()['grants'] as Array<{ grantId: string }>;
    return dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({
        grantIds: grants.map((g) => g.grantId),
        targetDeviceId,
      }),
    });
  }

  it('rejects non-localhost POST/GET/DELETE push admin calls, rejects raw filePaths, and requires local secret', async () => {
    const rawRejected = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ filePaths: [sampleFile], targetDeviceId: phoneAId }),
    });
    expect(rawRejected.status).toBe(400);

    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      remoteIp: '192.168.1.50',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grantIds: ['pg_fake'], targetDeviceId: phoneAId }),
    });
    expect(res.status).toBe(403);

    const grantRemote = await dispatch(app, {
      method: 'POST',
      url: '/api/admin/push-grants',
      remoteIp: '192.168.1.50',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [sampleFile] }),
    });
    expect(grantRemote.status).toBe(403);

    const listRes = await dispatch(app, {
      method: 'GET',
      url: '/api/pushes',
      remoteIp: '192.168.1.50',
    });
    expect(listRes.status).toBe(403);

    const loopbackNoSecret = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grantIds: ['pg_fake'], targetDeviceId: phoneAId }),
    });
    expect(loopbackNoSecret.status).toBe(401);

    const loopbackListNoSecret = await dispatch(app, {
      method: 'GET',
      url: '/api/pushes',
      remoteIp: '127.0.0.1',
    });
    expect(loopbackListNoSecret.status).toBe(401);
  });

  it('validates grants and target device on POST /api/admin/push-grants and POST /api/push', async () => {
    const dirRes = await dispatch(app, {
      method: 'POST',
      url: '/api/admin/push-grants',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ filePaths: [tmpDir] }),
    });
    expect(dirRes.status).toBe(400);

    const grantRes = await dispatch(app, {
      method: 'POST',
      url: '/api/admin/push-grants',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ filePaths: [sampleFile] }),
    });
    const grants = grantRes.json()['grants'] as Array<{ grantId: string }>;

    const offlineRes = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({
        grantIds: grants.map((g) => g.grantId),
        targetDeviceId: 'missing-dev',
      }),
    });
    expect(offlineRes.status).toBe(404);
  });

  it('targets a specific device, enforces device cookie, supports Range requests, and emits push:status', async () => {
    const createRes = await pushViaGrants([sampleFile], phoneAId);
    expect(createRes.status).toBe(200);
    const pushes = createRes.json()['pushes'] as Array<{ token: string; name: string }>;
    expect(pushes).toHaveLength(1);
    const token = pushes[0]?.token ?? '';

    const pushEvents = events.filter((e) => e.event === 'file:push');
    expect(pushEvents).toHaveLength(1);
    expect(pushEvents[0]?.room).toBe('sock-a');

    // Phone B cannot see Phone A's pending push or download it
    const pendingB = await dispatch(app, {
      method: 'GET',
      url: '/api/push/pending',
      remoteIp: '192.168.1.11',
      headers: { Cookie: `droplan_sess=${sessB}` },
    });
    expect((pendingB.json()['pushes'] as unknown[]).length).toBe(0);

    const forbiddenB = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.11',
      headers: { Cookie: `droplan_sess=${sessB}` },
    });
    expect(forbiddenB.status).toBe(403);

    // Phone A sees pending push
    const pendingA = await dispatch(app, {
      method: 'GET',
      url: '/api/push/pending',
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}` },
    });
    expect((pendingA.json()['pushes'] as unknown[]).length).toBe(1);

    // Phone A issues Safari-style Range probe (bytes=0-4) — does NOT burn token
    const rangeRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}`, Range: 'bytes=0-4' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.body).toBe('Hello');

    // Full download completes and emits push:status
    const fullRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}` },
    });
    expect(fullRes.status).toBe(200);
    expect(fullRes.body).toBe('Hello DropLAN Send-To-Phone!');

    const statusEvent = events.find((e) => e.event === 'push:status');
    expect(statusEvent?.data).toMatchObject({
      token,
      status: 'downloaded',
      deviceId: phoneAId,
      deviceName: 'iPhone',
    });
  });

  it('broadcasts to all devices and revokes on DELETE /api/push/:token', async () => {
    const createRes = await pushViaGrants([sampleFile], 'all');
    const pushes = createRes.json()['pushes'] as Array<{ token: string }>;
    const token = pushes[0]?.token ?? '';

    const pushEvents = events.filter((e) => e.event === 'file:push');
    expect(pushEvents.map((e) => e.room).sort()).toEqual(['sock-a', 'sock-b']);

    const delNoSecret = await dispatch(app, {
      method: 'DELETE',
      url: `/api/push/${token}`,
      remoteIp: '127.0.0.1',
    });
    expect(delNoSecret.status).toBe(401);

    const delRes = await dispatch(app, {
      method: 'DELETE',
      url: `/api/push/${token}`,
      headers: { 'x-droplan-token': localSecret },
    });
    expect(delRes.status).toBe(200);

    const cancelled = events.filter((e) => e.event === 'push:cancelled');
    expect(cancelled).toHaveLength(2);

    const afterDel = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_device=${phoneAId}` },
    });
    expect(afterDel.status).toBe(404);
  });

  it('expires push offers after TTL', () => {
    const offer = createPushOffer({ filePath: sampleFile, targetDeviceId: 'all', ttlMs: 100 });
    expect(getPushOffer(offer.token, Date.now())).toBeDefined();
    expect(getPushOffer(offer.token, Date.now() + 200)).toBeUndefined();
  });

  it('rejects malformed payloads and rolls back all offers if any file in batch fails', async () => {
    for (const badBody of [
      {},
      { grantIds: [] },
      { grantIds: [''] },
      { grantIds: [123] },
      { fileIds: ['missing'] },
    ]) {
      const badRes = await dispatch(app, {
        method: 'POST',
        url: '/api/push',
        headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
        body: JSON.stringify(badBody),
      });
      expect(badRes.status).toBeGreaterThanOrEqual(400);
    }

    const batchRes = await dispatch(app, {
      method: 'POST',
      url: '/api/admin/push-grants',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({
        filePaths: [sampleFile, join(tmpDir, 'does-not-exist.bin')],
      }),
    });
    expect(batchRes.status).toBe(400);
    expect(listActivePushes()).toHaveLength(0);
    expect(events.filter((e) => e.event === 'file:push')).toHaveLength(0);
  });

  it('rejects symlinks to directories and resolves symlinks to regular files', async () => {
    const dirLink = join(tmpDir, 'dir-link');
    symlinkSync(tmpDir, dirLink);
    const dirRes = await pushViaGrants([dirLink], phoneAId);
    expect(dirRes.status).toBe(400);

    const fileLink = join(tmpDir, 'file-link.txt');
    symlinkSync(sampleFile, fileLink);
    const okRes = await pushViaGrants([fileLink], phoneAId);
    expect(okRes.status).toBe(200);
    const pushes = okRes.json()['pushes'] as Array<{ name: string }>;
    expect(pushes[0]?.name).toBe('hello-world.txt');
  });

  it('rejects invalid token formats, path traversal, and missing DELETE targets', async () => {
    for (const badToken of ['short', 'z'.repeat(48), '../etc/passwd']) {
      const res = await dispatch(app, {
        method: 'GET',
        url: `/api/push/${badToken}`,
        remoteIp: '192.168.1.10',
        headers: { Cookie: `droplan_device=${phoneAId}` },
      });
      expect(res.status).toBe(404);
    }

    const remoteDel = await dispatch(app, {
      method: 'DELETE',
      url: `/api/push/${'a'.repeat(48)}`,
      remoteIp: '192.168.1.10',
    });
    expect(remoteDel.status).toBe(403);

    const missingDel = await dispatch(app, {
      method: 'DELETE',
      url: `/api/push/${'a'.repeat(48)}`,
      headers: { 'x-droplan-token': localSecret },
    });
    expect(missingDel.status).toBe(404);
  });

  it('handles zero-byte files and invalid/partial vs final HTTP Range requests cleanly', async () => {
    const emptyFile = join(tmpDir, 'empty.txt');
    writeFileSync(emptyFile, '');

    const emptyPush = await pushViaGrants([emptyFile], phoneAId);
    const emptyToken = (emptyPush.json()['pushes'] as Array<{ token: string }>)[0]?.token ?? '';

    const emptyDl = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${emptyToken}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}` },
    });
    expect(emptyDl.status).toBe(200);
    expect(Number(emptyDl.headers['content-length'])).toBe(0);
    expect(emptyDl.body).toBe('');

    const rangePush = await pushViaGrants([sampleFile], 'all');
    const token = (rangePush.json()['pushes'] as Array<{ token: string }>)[0]?.token ?? '';

    for (const badRange of ['bytes=999-1000', 'bytes=5-2', 'bytes=abc-def']) {
      const r416 = await dispatch(app, {
        method: 'GET',
        url: `/api/push/${token}`,
        remoteIp: '192.168.1.10',
        headers: { Cookie: `droplan_sess=${sessA}`, Range: badRange },
      });
      expect(r416.status).toBe(416);
    }

    // Non-final range should NOT mark downloaded or emit push:status
    const firstChunk = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}`, Range: 'bytes=0-4' },
    });
    expect(firstChunk.status).toBe(206);
    expect(
      events.filter(
        (e) => e.event === 'push:status' && (e.data as { token: string }).token === token
      )
    ).toHaveLength(0);

    // Final range completes download for Phone A; filtered from Phone A pending, still visible to Phone B
    const lastChunk = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}`, Range: 'bytes=5-999' },
    });
    expect(lastChunk.status).toBe(206);
    expect(lastChunk.body).toBe(' DropLAN Send-To-Phone!');
    expect(
      events.filter(
        (e) => e.event === 'push:status' && (e.data as { token: string }).token === token
      )
    ).toHaveLength(1);

    const pendingA = await dispatch(app, {
      method: 'GET',
      url: '/api/push/pending',
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}` },
    });
    expect(
      (pendingA.json()['pushes'] as Array<{ token: string }>).some((p) => p.token === token)
    ).toBe(false);

    const pendingB = await dispatch(app, {
      method: 'GET',
      url: '/api/push/pending',
      remoteIp: '192.168.1.11',
      headers: { Cookie: `droplan_sess=${sessB}` },
    });
    expect(
      (pendingB.json()['pushes'] as Array<{ token: string }>).some((p) => p.token === token)
    ).toBe(true);
  });

  it('auto-revokes offer if file is deleted from disk and sanitises Content-Disposition', async () => {
    const weirdFile = join(tmpDir, 'quote"semi;name.txt');
    writeFileSync(weirdFile, 'ok');

    const createRes = await pushViaGrants([weirdFile], phoneAId);
    const token = (createRes.json()['pushes'] as Array<{ token: string }>)[0]?.token ?? '';

    const dlRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}` },
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers['content-disposition']).toBe('attachment; filename="quote_semi_name.txt"');

    unlinkSync(weirdFile);
    const missingRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}` },
    });
    expect(missingRes.status).toBe(404);
    expect(listActivePushes().some((p) => p.token === token)).toBe(false);
  });

  it('emits push:progress (skipping <=64B Safari probes) and resets to waiting on mid-stream abort', async () => {
    const bigFile = join(tmpDir, 'probe-test.bin');
    writeFileSync(bigFile, Buffer.alloc(512, 65));

    const createRes = await pushViaGrants([bigFile], phoneAId);
    const token = (createRes.json()['pushes'] as Array<{ token: string }>)[0]?.token ?? '';

    // Tiny Safari probe (bytes=0-1) should NOT emit push:progress or push:status
    const probeRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}`, Range: 'bytes=0-1' },
    });
    expect(probeRes.status).toBe(206);
    expect(events.filter((e) => e.event === 'push:progress')).toHaveLength(0);
    expect(events.filter((e) => e.event === 'push:status')).toHaveLength(0);

    // Full download emits push:progress (including 100%) and push:status downloaded
    const fullRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}` },
    });
    expect(fullRes.status).toBe(200);
    // Verify push:progress and push:status were emitted strictly to renderer room (never broadcast globally)
    const progEvents = events.filter((e) => e.event === 'push:progress');
    expect(progEvents.length).toBeGreaterThanOrEqual(1);
    expect(progEvents.every((e) => e.room === 'renderer')).toBe(true);
    expect(progEvents[progEvents.length - 1]?.data).toMatchObject({
      token,
      pct: 100,
      sent: 512,
      total: 512,
      deviceId: phoneAId,
      deviceName: 'iPhone',
    });

    // Simulate mid-stream abort: close res before writableEnded
    await new Promise<void>((resolve) => {
      const reqSock = new PassThrough() as unknown as Socket;
      (reqSock as unknown as { remoteAddress: string }).remoteAddress = '192.168.1.10';
      const req = new IncomingMessage(reqSock);
      req.method = 'GET';
      req.url = `/api/push/${token}`;
      req.headers = { cookie: `droplan_sess=${sessA}` };

      const resSock = new PassThrough();
      const res = new ServerResponse(req);
      res.assignSocket(resSock as unknown as Socket);

      events.length = 0;
      app(req, res);
      queueMicrotask(() => {
        req.complete = true;
        req.push(null);
        // Trigger premature close before response finishes
        res.emit('close');
        setTimeout(() => {
          const resetEvent = events.find((e) => e.event === 'push:status');
          expect(resetEvent?.room).toBe('renderer');
          expect(resetEvent?.data).toMatchObject({
            token,
            status: 'waiting',
            deviceId: phoneAId,
          });
          resolve();
        }, 20);
      });
    });
  });

  it('binds push authorization to session deviceId (blocks droplan_device cookie spoofing), blocks loopback without secret, supports suffix Range, and tracks multi-tab sockets', async () => {
    const createRes = await pushViaGrants([sampleFile], phoneAId);
    const token = (createRes.json()['pushes'] as Array<{ token: string }>)[0]?.token ?? '';

    const loopbackNoSecretDl = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '127.0.0.1',
    });
    expect(loopbackNoSecretDl.status).toBe(403);

    const sessB = createSession(phoneBId);
    // Phone B tries to spoof droplan_device=phoneAId while authenticated with sessB -> 403
    const spoofRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.11',
      headers: { Cookie: `droplan_sess=${sessB}; droplan_device=${phoneAId}` },
    });
    expect(spoofRes.status).toBe(403);

    // Suffix byte range (last 6 bytes of "Hello DropLAN Send-To-Phone!")
    const sessA = createSession(phoneAId);
    const suffixRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${sessA}`, Range: 'bytes=-6' },
    });
    expect(suffixRes.status).toBe(206);
    expect(suffixRes.body).toBe('Phone!');

    // Multi-tab device tracking: removing 2nd socket preserves device until last socket closes
    const countBefore = getDeviceCount();
    const multiId = registerDevice('sock-tab-1', 'Mozilla/5.0 (iPhone)', 'dev-multi');
    registerDevice('sock-tab-2', 'Mozilla/5.0 (iPhone)', multiId);
    expect(getDeviceCount()).toBe(countBefore + 1);

    removeDeviceBySocket('sock-tab-2');
    expect(getDevice(multiId)?.socketId).toBe('sock-tab-1');
    expect(getDeviceCount()).toBe(countBefore + 1);

    removeDeviceBySocket('sock-tab-1');
    expect(getDevice(multiId)).toBeUndefined();
    expect(getDeviceCount()).toBe(countBefore);
  });
});
