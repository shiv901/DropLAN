import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express, { type Express } from 'express';
import { IncomingMessage, ServerResponse } from 'http';
import { PassThrough } from 'stream';
import type { Socket } from 'net';
import { mkdtempSync, rmSync, writeFileSync, unlinkSync, symlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import type { Server as SocketIOServer } from 'socket.io';
import { createPushRouter } from './push.js';
import { registerDevice, removeDeviceBySocket } from '../store/deviceStore.js';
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

  beforeEach(() => {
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
  });

  afterEach(() => {
    removeDeviceBySocket('sock-a');
    removeDeviceBySocket('sock-b');
    clearPushOffers();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects non-localhost POST/GET/DELETE push admin calls', async () => {
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      remoteIp: '192.168.1.50',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [sampleFile], targetDeviceId: phoneAId }),
    });
    expect(res.status).toBe(403);

    const listRes = await dispatch(app, {
      method: 'GET',
      url: '/api/pushes',
      remoteIp: '192.168.1.50',
    });
    expect(listRes.status).toBe(403);
  });

  it('validates file paths and target device on POST /api/push', async () => {
    const dirRes = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [tmpDir], targetDeviceId: phoneAId }),
    });
    expect(dirRes.status).toBe(400);

    const offlineRes = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [sampleFile], targetDeviceId: 'missing-dev' }),
    });
    expect(offlineRes.status).toBe(404);
  });

  it('targets a specific device, enforces device cookie, supports Range requests, and emits push:status', async () => {
    const createRes = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [sampleFile], targetDeviceId: phoneAId }),
    });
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
      headers: { Cookie: `droplan_device=${phoneBId}` },
    });
    expect((pendingB.json()['pushes'] as unknown[]).length).toBe(0);

    const forbiddenB = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.11',
      headers: { Cookie: `droplan_device=${phoneBId}` },
    });
    expect(forbiddenB.status).toBe(403);

    // Phone A sees pending push
    const pendingA = await dispatch(app, {
      method: 'GET',
      url: '/api/push/pending',
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_device=${phoneAId}` },
    });
    expect((pendingA.json()['pushes'] as unknown[]).length).toBe(1);

    // Phone A issues Safari-style Range probe (bytes=0-4) — does NOT burn token
    const rangeRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_device=${phoneAId}`, Range: 'bytes=0-4' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.body).toBe('Hello');

    // Full download completes and emits push:status
    const fullRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_device=${phoneAId}` },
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
    const createRes = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [sampleFile], targetDeviceId: 'all' }),
    });
    const pushes = createRes.json()['pushes'] as Array<{ token: string }>;
    const token = pushes[0]?.token ?? '';

    const pushEvents = events.filter((e) => e.event === 'file:push');
    expect(pushEvents.map((e) => e.room).sort()).toEqual(['sock-a', 'sock-b']);

    const delRes = await dispatch(app, {
      method: 'DELETE',
      url: `/api/push/${token}`,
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
    for (const badBody of [{}, { filePaths: [] }, { filePaths: [''] }, { filePaths: [123] }]) {
      const badRes = await dispatch(app, {
        method: 'POST',
        url: '/api/push',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(badBody),
      });
      expect(badRes.status).toBe(400);
    }

    const batchRes = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filePaths: [sampleFile, join(tmpDir, 'does-not-exist.bin')],
        targetDeviceId: phoneAId,
      }),
    });
    expect(batchRes.status).toBe(400);
    expect(listActivePushes()).toHaveLength(0);
    expect(events.filter((e) => e.event === 'file:push')).toHaveLength(0);
  });

  it('rejects symlinks to directories and resolves symlinks to regular files', async () => {
    const dirLink = join(tmpDir, 'dir-link');
    symlinkSync(tmpDir, dirLink);
    const dirRes = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [dirLink], targetDeviceId: phoneAId }),
    });
    expect(dirRes.status).toBe(400);

    const fileLink = join(tmpDir, 'file-link.txt');
    symlinkSync(sampleFile, fileLink);
    const okRes = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [fileLink], targetDeviceId: phoneAId }),
    });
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
    });
    expect(missingDel.status).toBe(404);
  });

  it('handles zero-byte files and invalid/partial vs final HTTP Range requests cleanly', async () => {
    const emptyFile = join(tmpDir, 'empty.txt');
    writeFileSync(emptyFile, '');

    const emptyPush = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [emptyFile], targetDeviceId: phoneAId }),
    });
    const emptyToken = (emptyPush.json()['pushes'] as Array<{ token: string }>)[0]?.token ?? '';

    const emptyDl = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${emptyToken}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_device=${phoneAId}` },
    });
    expect(emptyDl.status).toBe(200);
    expect(Number(emptyDl.headers['content-length'])).toBe(0);
    expect(emptyDl.body).toBe('');

    const rangePush = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [sampleFile], targetDeviceId: 'all' }),
    });
    const token = (rangePush.json()['pushes'] as Array<{ token: string }>)[0]?.token ?? '';

    for (const badRange of ['bytes=999-1000', 'bytes=5-2', 'bytes=abc-def']) {
      const r416 = await dispatch(app, {
        method: 'GET',
        url: `/api/push/${token}`,
        remoteIp: '192.168.1.10',
        headers: { Cookie: `droplan_device=${phoneAId}`, Range: badRange },
      });
      expect(r416.status).toBe(416);
    }

    // Non-final range should NOT mark downloaded or emit push:status
    const firstChunk = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_device=${phoneAId}`, Range: 'bytes=0-4' },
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
      headers: { Cookie: `droplan_device=${phoneAId}`, Range: 'bytes=5-999' },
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
      headers: { Cookie: `droplan_device=${phoneAId}` },
    });
    expect(
      (pendingA.json()['pushes'] as Array<{ token: string }>).some((p) => p.token === token)
    ).toBe(false);

    const pendingB = await dispatch(app, {
      method: 'GET',
      url: '/api/push/pending',
      remoteIp: '192.168.1.11',
      headers: { Cookie: `droplan_device=${phoneBId}` },
    });
    expect(
      (pendingB.json()['pushes'] as Array<{ token: string }>).some((p) => p.token === token)
    ).toBe(true);
  });

  it('auto-revokes offer if file is deleted from disk and sanitises Content-Disposition', async () => {
    const weirdFile = join(tmpDir, 'quote"semi;name.txt');
    writeFileSync(weirdFile, 'ok');

    const createRes = await dispatch(app, {
      method: 'POST',
      url: '/api/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [weirdFile], targetDeviceId: phoneAId }),
    });
    const token = (createRes.json()['pushes'] as Array<{ token: string }>)[0]?.token ?? '';

    const dlRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_device=${phoneAId}` },
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers['content-disposition']).toBe('attachment; filename="quote_semi_name.txt"');

    unlinkSync(weirdFile);
    const missingRes = await dispatch(app, {
      method: 'GET',
      url: `/api/push/${token}`,
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_device=${phoneAId}` },
    });
    expect(missingRes.status).toBe(404);
    expect(listActivePushes().some((p) => p.token === token)).toBe(false);
  });
});
