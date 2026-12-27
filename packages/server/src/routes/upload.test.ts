import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express, { type Express } from 'express';
import { IncomingMessage, ServerResponse } from 'http';
import { PassThrough } from 'stream';
import type { Socket } from 'net';
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import type { Server as SocketIOServer } from 'socket.io';
import { createUploadRouter, setUploadDir, cleanupTempDir } from './upload.js';
import { createFilesRouter } from './files.js';
import { isUploading } from '../store/fileStore.js';
import { createSession } from '../session.js';
import { registerDevice, removeDeviceBySocket } from '../store/deviceStore.js';

function createMockIo(): { io: SocketIOServer; events: Array<{ event: string; data: unknown }> } {
  const events: Array<{ event: string; data: unknown }> = [];
  const io = {
    emit(event: string, data: unknown) {
      events.push({ event, data });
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
    body?: Buffer | string;
    simulateAbort?: boolean;
    simulateCloseAfterComplete?: boolean;
    emitSocketDone?: boolean;
  }
): Promise<{ status: number; json: () => Record<string, unknown> }> {
  return new Promise((resolve) => {
    const reqSocket = new PassThrough() as unknown as Socket;
    (reqSocket as unknown as { remoteAddress: string }).remoteAddress =
      opts.remoteIp ?? '127.0.0.1';
    const resSocket = new PassThrough();
    const rawOut: Buffer[] = [];
    resSocket.on('data', (c: Buffer) => rawOut.push(c));

    const req = new IncomingMessage(reqSocket);
    req.method = opts.method;
    req.url = opts.url;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      headers[k.toLowerCase()] = v;
    }
    const bodyBuf = opts.body !== undefined ? Buffer.from(opts.body) : undefined;
    if (bodyBuf && !headers['content-length']) {
      headers['content-length'] = String(bodyBuf.length);
    }
    req.headers = headers;

    const res = new ServerResponse(req);
    res.assignSocket(resSocket as unknown as Socket);
    res.on('finish', () => {
      const full = Buffer.concat(rawOut).toString('utf8');
      const sep = full.indexOf('\r\n\r\n');
      const bodyStr = sep >= 0 ? full.slice(sep + 4) : full;
      resolve({
        status: res.statusCode,
        json: () => JSON.parse(bodyStr) as Record<string, unknown>,
      });
    });

    if (opts.simulateAbort) {
      // Mid-stream abort closes without sending an HTTP response
      setTimeout(() => resolve({ status: 499, json: () => ({}) }), 40);
    }

    app(req, res);

    queueMicrotask(() => {
      if (bodyBuf) req.push(bodyBuf);
      if (opts.simulateAbort) {
        req.complete = false;
        req.emit('aborted');
        req.emit('close');
        req.push(null);
      } else {
        req.complete = true;
        if (opts.simulateCloseAfterComplete) {
          // Simulate Node emitting 'close' right as body finishes before res.end()
          req.on('end', () => req.emit('close'));
        }
        req.push(null);
      }
    });
  });
}

function buildMultipart(filename: string, content: Buffer): { boundary: string; body: Buffer } {
  const boundary = '----DropLANTestBoundary7890';
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="files"; filename="${filename}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { boundary, body: Buffer.concat([head, content, tail]) };
}

describe('Upload Routes', () => {
  let dir: string;
  let app: Express;
  let events: Array<{ event: string; data: unknown }>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'droplan-upload-test-'));
    setUploadDir(dir);
    cleanupTempDir();

    const mock = createMockIo();
    events = mock.events;
    app = express();
    app.use(express.json());
    app.use('/api', createUploadRouter(mock.io));
  });

  afterEach(() => {
    cleanupTempDir();
    rmSync(dir, { recursive: true, force: true });
  });

  it('supports probe, multi-chunk upload, resume after partial/aborted chunk, and completion', async () => {
    const uploadId = 'up_test_12345678';
    const payload = Buffer.from('Hello-DropLAN-Large-File-Payload-0123456789');
    const part1 = payload.subarray(0, 15);
    const part2 = payload.subarray(15);

    const probe0 = await dispatch(app, { method: 'GET', url: `/api/upload/chunk/${uploadId}` });
    expect(probe0.status).toBe(200);
    expect(probe0.json()).toEqual({ exists: false, receivedBytes: 0 });

    const r1 = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-File-Name': encodeURIComponent('video.mov'),
        'X-File-Size': String(payload.length),
        'X-Chunk-Offset': '0',
      },
      body: part1,
    });
    expect(r1.status).toBe(200);
    expect(r1.json()).toEqual({ ok: true, receivedBytes: part1.length });

    // Simulate mid-chunk abort on part2 (only 5 bytes sent before drop)
    const abortedRes = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-File-Name': encodeURIComponent('video.mov'),
        'X-File-Size': String(payload.length),
        'X-Chunk-Offset': String(part1.length),
        'Content-Length': String(part2.length),
      },
      body: part2.subarray(0, 5),
      simulateAbort: true,
    });
    expect(abortedRes.status).toBe(499);

    // Probe must still report verified offset = part1.length (not corrupted by partial bytes)
    const probe1 = await dispatch(app, { method: 'GET', url: `/api/upload/chunk/${uploadId}` });
    expect(probe1.json()).toEqual({ exists: true, receivedBytes: part1.length });

    // Out-of-order offset → 409 with expectedOffset
    const badOffset = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-File-Name': encodeURIComponent('video.mov'),
        'X-File-Size': String(payload.length),
        'X-Chunk-Offset': String(part1.length + 5),
      },
      body: part2,
    });
    expect(badOffset.status).toBe(409);
    expect(badOffset.json()['expectedOffset']).toBe(part1.length);

    // Resume from verified offset
    const r2 = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-File-Name': encodeURIComponent('video.mov'),
        'X-File-Size': String(payload.length),
        'X-Chunk-Offset': String(part1.length),
      },
      body: part2,
    });
    expect(r2.status).toBe(200);
    expect(r2.json()).toEqual({ ok: true, receivedBytes: payload.length });

    const fin = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/complete',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId }),
    });
    expect(fin.status).toBe(200);
    const finBody = fin.json() as { uploaded: Array<{ name: string; size: number }> };
    expect(finBody.uploaded).toHaveLength(1);
    expect(finBody.uploaded[0]?.name).toBe('video.mov');
    expect(finBody.uploaded[0]?.size).toBe(payload.length);

    expect(readFileSync(join(dir, 'video.mov')).equals(payload)).toBe(true);
    expect(events.some((e) => e.event === 'file:received')).toBe(true);
  });

  it('handles 8MB + tiny trailing chunk without stalling and emits pct=100 on completion', async () => {
    const CHUNK = 8 * 1024 * 1024;
    const tail = 128 * 1024;
    const total = CHUNK + tail;
    const payload = Buffer.alloc(total, 0x41);
    const uploadId = 'up_8mb_tail_12345';

    const r0 = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-File-Name': 'DSC00154.jpeg',
        'X-File-Size': String(total),
        'X-Chunk-Offset': '0',
      },
      body: payload.subarray(0, CHUNK),
    });
    expect(r0.status).toBe(200);
    expect(r0.json()).toEqual({ ok: true, receivedBytes: CHUNK });

    const r1 = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-File-Name': 'DSC00154.jpeg',
        'X-File-Size': String(total),
        'X-Chunk-Offset': String(CHUNK),
      },
      body: payload.subarray(CHUNK),
    });
    expect(r1.status).toBe(200);
    expect(r1.json()).toEqual({ ok: true, receivedBytes: total });

    const fin = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/complete',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId }),
    });
    expect(fin.status).toBe(200);
    expect(readFileSync(join(dir, 'DSC00154.jpeg')).equals(payload)).toBe(true);
    expect(
      events.some((e) => e.event === 'upload:progress' && (e.data as { pct: number }).pct === 100)
    ).toBe(true);
  });

  it('sanitizes path traversal filenames and deduplicates existing files', async () => {
    const payload = Buffer.from('safe-content');
    for (const uploadId of ['up_safe_11111111', 'up_safe_22222222']) {
      const r = await dispatch(app, {
        method: 'POST',
        url: '/api/upload/chunk',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Upload-Id': uploadId,
          'X-File-Name': encodeURIComponent('../../evil.txt'),
          'X-File-Size': String(payload.length),
          'X-Chunk-Offset': '0',
        },
        body: payload,
      });
      expect(r.status).toBe(200);
      const fin = await dispatch(app, {
        method: 'POST',
        url: '/api/upload/complete',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId }),
      });
      expect(fin.status).toBe(200);
    }

    const savedNames = readdirSync(dir).filter((n) => n !== '.droplan-tmp');
    expect(savedNames).toContain('_.._evil.txt');
    expect(savedNames).toContain('_.._evil (2).txt');
  });

  it('cleans up temp part file on DELETE and on startup cleanupTempDir()', async () => {
    const uploadId = 'up_cancel_87654321';
    const r1 = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-File-Name': 'abort.bin',
        'X-File-Size': '100',
        'X-Chunk-Offset': '0',
      },
      body: Buffer.alloc(20, 1),
    });
    expect(r1.status).toBe(200);
    expect(existsSync(join(dir, '.droplan-tmp', `${uploadId}.part`))).toBe(true);

    const del = await dispatch(app, { method: 'DELETE', url: `/api/upload/chunk/${uploadId}` });
    expect(del.status).toBe(200);
    expect(existsSync(join(dir, '.droplan-tmp', `${uploadId}.part`))).toBe(false);

    const probe = await dispatch(app, { method: 'GET', url: `/api/upload/chunk/${uploadId}` });
    expect(probe.json()).toEqual({ exists: false, receivedBytes: 0 });

    // Stale part left behind → cleanupTempDir wipes .droplan-tmp
    await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': 'up_stale_99999999',
        'X-File-Name': 'stale.bin',
        'X-File-Size': '100',
        'X-Chunk-Offset': '0',
      },
      body: Buffer.alloc(10, 2),
    });
    expect(existsSync(join(dir, '.droplan-tmp'))).toBe(true);
    cleanupTempDir();
    expect(existsSync(join(dir, '.droplan-tmp'))).toBe(false);
  });

  it('completes multipart POST /api/upload even when req emits close after complete (iOS quirk)', async () => {
    const content = Buffer.from('ios-photo-bytes-12345');
    const { boundary, body } = buildMultipart('IMG_9306.jpeg', content);

    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/upload',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': String(body.length),
      },
      body,
      simulateCloseAfterComplete: true,
    });

    expect(res.status).toBe(200);
    const savedPath = join(dir, 'IMG_9306.jpeg');
    expect(readFileSync(savedPath).equals(content)).toBe(true);
    expect(isUploading(savedPath)).toBe(false);
    expect(events.some((e) => e.event === 'file:received')).toBe(true);
    expect(events.some((e) => e.event === 'upload:error')).toBe(false);
  });

  it('cleans up partial files and emits upload:error on genuine mid-upload abort', async () => {
    const { boundary, body } = buildMultipart('aborted.mov', Buffer.alloc(2048, 7));
    const truncated = body.subarray(0, Math.floor(body.length / 2));

    await dispatch(app, {
      method: 'POST',
      url: '/api/upload',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': String(body.length),
      },
      body: truncated,
      simulateAbort: true,
    });

    const savedPath = join(dir, 'aborted.mov');
    expect(existsSync(savedPath)).toBe(false);
    expect(isUploading(savedPath)).toBe(false);
    expect(events.some((e) => e.event === 'file:received')).toBe(false);
  });

  it('scopes chunked upload probe/cancel to owning device (session-only, ignoring droplan_device spoofing) and restricts DELETE /api/files/:id to localhost', async () => {
    app.use('/api', createFilesRouter());

    const ownerSess = createSession('dev-owner-1');
    const otherSess = createSession('dev-other-2');

    const init = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      remoteIp: '192.168.1.25',
      headers: {
        cookie: `droplan_sess=${ownerSess}`,
        'x-upload-id': 'up_sec7_owner_1',
        'x-file-name': 'owned.bin',
        'x-file-size': '100',
        'x-chunk-offset': '0',
      },
      body: Buffer.alloc(10, 1),
    });
    expect(init.status).toBe(200);

    // Forged droplan_device=dev-owner-1 alongside otherSess must STILL be rejected (403)
    const spoofedProbe = await dispatch(app, {
      method: 'GET',
      url: '/api/upload/chunk/up_sec7_owner_1',
      remoteIp: '192.168.1.99',
      headers: { cookie: `droplan_sess=${otherSess}; droplan_device=dev-owner-1` },
    });
    expect(spoofedProbe.status).toBe(403);

    // Bare droplan_device cookie without session must NOT grant ownership
    const bareProbe = await dispatch(app, {
      method: 'GET',
      url: '/api/upload/chunk/up_sec7_owner_1',
      remoteIp: '192.168.1.99',
      headers: { cookie: 'droplan_device=dev-owner-1' },
    });
    expect(bareProbe.status).toBe(403);

    const otherDelete = await dispatch(app, {
      method: 'DELETE',
      url: '/api/upload/chunk/up_sec7_owner_1',
      remoteIp: '192.168.1.99',
      headers: { cookie: `droplan_sess=${otherSess}` },
    });
    expect(otherDelete.status).toBe(403);

    const ownerDelete = await dispatch(app, {
      method: 'DELETE',
      url: '/api/upload/chunk/up_sec7_owner_1',
      remoteIp: '192.168.1.25',
      headers: { cookie: `droplan_sess=${ownerSess}` },
    });
    expect(ownerDelete.status).toBe(200);

    const remoteFileDelete = await dispatch(app, {
      method: 'DELETE',
      url: '/api/files/nonexistent',
      remoteIp: '192.168.1.99',
    });
    expect(remoteFileDelete.status).toBe(403);
  });

  it('attributes multer and chunked uploads to device for renderer room only, stripping phone room', async () => {
    const roomEvents: Array<{
      rooms: string | string[];
      event: string;
      data: Record<string, unknown>;
    }> = [];
    const roomIo = {
      to(rooms: string | string[]) {
        return {
          emit(event: string, data: Record<string, unknown>) {
            roomEvents.push({ rooms, event, data });
          },
        };
      },
    } as unknown as SocketIOServer;

    const roomApp = express();
    roomApp.use(express.json());
    roomApp.use('/api', createUploadRouter(roomIo));
    roomApp.use('/api', createFilesRouter());

    const token = createSession('dev-pixel-9');
    registerDevice('sock-p9', 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', 'dev-pixel-9');

    try {
      // 1) Multer upload attribution
      const { boundary, body } = buildMultipart('snap.jpg', Buffer.from('jpeg-data'));
      const mRes = await dispatch(roomApp, {
        method: 'POST',
        url: '/api/upload',
        remoteIp: '192.168.1.60',
        headers: {
          cookie: `droplan_sess=${token}; droplan_device=dev-pixel-9`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
      expect(mRes.status).toBe(200);

      const rendererMulter = roomEvents.find(
        (e) => e.event === 'file:received' && e.rooms === 'renderer'
      );
      const phoneMulter = roomEvents.find(
        (e) => e.event === 'file:received' && e.rooms === 'phones-auth'
      );
      expect(rendererMulter?.data).toMatchObject({
        name: 'snap.jpg',
        deviceId: 'dev-pixel-9',
        deviceName: 'Android',
      });
      expect(phoneMulter?.data['deviceId']).toBeUndefined();
      expect(phoneMulter?.data['deviceName']).toBeUndefined();
      expect(phoneMulter?.data['diskPath']).toBeUndefined();

      roomEvents.length = 0;

      // 2) Chunked upload completion attribution
      const chunkPayload = Buffer.from('chunk-bytes-123');
      const chunkRes = await dispatch(roomApp, {
        method: 'POST',
        url: '/api/upload/chunk',
        remoteIp: '192.168.1.60',
        headers: {
          cookie: `droplan_sess=${token}`,
          'x-upload-id': 'up_attr_chunk_1',
          'x-file-name': 'clip.mp4',
          'x-file-size': String(chunkPayload.length),
          'x-chunk-offset': '0',
        },
        body: chunkPayload,
      });
      expect(chunkRes.status).toBe(200);

      const completeRes = await dispatch(roomApp, {
        method: 'POST',
        url: '/api/upload/complete',
        remoteIp: '192.168.1.60',
        headers: {
          cookie: `droplan_sess=${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ uploadId: 'up_attr_chunk_1' }),
      });
      expect(completeRes.status).toBe(200);

      const rendererChunk = roomEvents.find(
        (e) => e.event === 'file:received' && e.rooms === 'renderer'
      );
      const phoneChunk = roomEvents.find(
        (e) => e.event === 'file:received' && e.rooms === 'phones-auth'
      );
      expect(rendererChunk?.data).toMatchObject({
        name: 'clip.mp4',
        deviceId: 'dev-pixel-9',
        deviceName: 'Android',
      });
      expect(phoneChunk?.data['deviceId']).toBeUndefined();
      expect(phoneChunk?.data['deviceName']).toBeUndefined();
      expect(phoneChunk?.data['diskPath']).toBeUndefined();
    } finally {
      removeDeviceBySocket('sock-p9');
    }
  });

  it('F-02 regression: handles malformed %ZZ percent-encoding in multipart filename without crashing', async () => {
    const content = Buffer.from('malformed-percent-body');
    const { boundary, body } = buildMultipart('bad%ZZname.txt', content);
    const res = await dispatch(app, {
      method: 'POST',
      url: '/api/upload',
      remoteIp: '192.168.1.50',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'content-length': String(body.length),
      },
      body,
    });
    expect(res.status).toBe(200);
    const uploaded = res.json()['uploaded'] as Array<{ name: string; size: number }>;
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]?.name).toBe('bad%ZZname.txt');
    expect(uploaded[0]?.size).toBe(content.length);
  });

  it('F-08 chunk bounds: aborts chunks exceeding totalSize without corrupting earlier bytes, validates offsets, and allows 0-byte chunked upload', async () => {
    const uploadId = 'up_overshoot_1111';
    const firstHalf = Buffer.from('hello-'); // 6 bytes
    const r1 = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'content-type': 'application/octet-stream',
        'x-upload-id': uploadId,
        'x-file-name': 'bounded.txt',
        'x-file-size': '10',
        'x-chunk-offset': '0',
      },
      body: firstHalf,
    });
    expect(r1.status).toBe(200);

    // Offset 6 with 6 bytes (total 12 > 10) w/ Content-Length -> 413, preserves prior 6 bytes
    const overDeclared = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': '6',
        'x-upload-id': uploadId,
        'x-file-name': 'bounded.txt',
        'x-file-size': '10',
        'x-chunk-offset': '6',
      },
      body: Buffer.from('123456'),
    });
    expect(overDeclared.status).toBe(413);

    // Probe must still show prior 6 valid bytes intact
    const probeAfter = await dispatch(app, {
      method: 'GET',
      url: `/api/upload/chunk/${uploadId}`,
    });
    expect(probeAfter.json()).toEqual({ exists: true, receivedBytes: 6 });

    // Negative / malformed / >= totalSize offsets rejected with 400
    for (const badOff of ['-1', '10', '999', 'abc']) {
      const bad = await dispatch(app, {
        method: 'POST',
        url: '/api/upload/chunk',
        headers: {
          'content-type': 'application/octet-stream',
          'x-upload-id': uploadId,
          'x-file-name': 'bounded.txt',
          'x-file-size': '10',
          'x-chunk-offset': badOff,
        },
        body: Buffer.from('1'),
      });
      expect(bad.status).toBe(400);
    }

    // Exact remaining 4 bytes succeed and complete
    const tailRes = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'content-type': 'application/octet-stream',
        'x-upload-id': uploadId,
        'x-file-name': 'bounded.txt',
        'x-file-size': '10',
        'x-chunk-offset': '6',
      },
      body: Buffer.from('1234'),
    });
    expect(tailRes.status).toBe(200);
    const fin = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/complete',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uploadId }),
    });
    expect(fin.status).toBe(200);
    expect(readFileSync(join(dir, 'bounded.txt'), 'utf8')).toBe('hello-1234');

    // Empty (0-byte) chunked upload with offset=0 also succeeds
    const zeroInit = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/chunk',
      headers: {
        'content-type': 'application/octet-stream',
        'x-upload-id': 'up_zero_bytes_1111',
        'x-file-name': 'empty.txt',
        'x-file-size': '0',
        'x-chunk-offset': '0',
      },
      body: Buffer.alloc(0),
    });
    expect(zeroInit.status).toBe(200);
    const zeroFin = await dispatch(app, {
      method: 'POST',
      url: '/api/upload/complete',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uploadId: 'up_zero_bytes_1111' }),
    });
    expect(zeroFin.status).toBe(200);
    expect(readFileSync(join(dir, 'empty.txt')).length).toBe(0);
  });

  it('F-08 free-space reservations (507), per-device/global quotas (429), and idle TTL cleanup via injected statfs & clock', async () => {
    let nowMs = 1_000_000;
    // 10 GiB disk, 2 GiB free (margin = max(1 GiB, 5% of 10 GiB = 512 MiB) = 1 GiB)
    // So max reservable across concurrent sessions = 1 GiB
    const GIB = 1024 * 1024 * 1024;
    const mockStatfs = () => ({
      bsize: 4096,
      blocks: Math.floor((10 * GIB) / 4096),
      bavail: Math.floor((2 * GIB) / 4096),
    });

    const quotaApp = express();
    quotaApp.use(express.json());
    quotaApp.use(
      '/api',
      createUploadRouter(createMockIo().io, {
        statfs: mockStatfs as never,
        now: () => nowMs,
        quarantineFn: async () => true,
      })
    );

    const devSess = createSession('dev-quota-1');

    // Multipart upload whose Content-Length exceeds available headroom (2 GiB free - 1 GiB margin = 1 GiB headroom) -> 507
    const hugeRes = await dispatch(quotaApp, {
      method: 'POST',
      url: '/api/upload',
      remoteIp: '192.168.1.40',
      headers: {
        cookie: `droplan_sess=${devSess}`,
        'content-type': 'multipart/form-data; boundary=---abc',
        'content-length': String(1.5 * GIB),
      },
      body: Buffer.alloc(0),
    });
    expect(hugeRes.status).toBe(507);
    expect(hugeRes.json()['error']).toBe('Not enough free space on the Mac');

    // Session 1 declares 700 MiB (fits in 1 GiB headroom)
    const s1 = await dispatch(quotaApp, {
      method: 'POST',
      url: '/api/upload/chunk',
      remoteIp: '192.168.1.40',
      headers: {
        cookie: `droplan_sess=${devSess}`,
        'x-upload-id': 'up_res_1',
        'x-file-name': 'a.bin',
        'x-file-size': String(700 * 1024 * 1024),
        'x-chunk-offset': '0',
      },
      body: Buffer.from('a'),
    });
    expect(s1.status).toBe(200);

    // Session 2 declares 500 MiB (700 + 500 = 1200 MiB > 1 GiB headroom because of Session 1's reservation) -> 507
    const s2 = await dispatch(quotaApp, {
      method: 'POST',
      url: '/api/upload/chunk',
      remoteIp: '192.168.1.40',
      headers: {
        cookie: `droplan_sess=${devSess}`,
        'x-upload-id': 'up_res_2',
        'x-file-name': 'b.bin',
        'x-file-size': String(500 * 1024 * 1024),
        'x-chunk-offset': '0',
      },
      body: Buffer.from('b'),
    });
    expect(s2.status).toBe(507);
    expect(s2.json()['error']).toBe('Not enough free space on the Mac');

    // Advance injected clock > 30 min idle -> Session 1 is swept, part deleted, reservation released!
    nowMs += 31 * 60 * 1000;
    const s2Retry = await dispatch(quotaApp, {
      method: 'POST',
      url: '/api/upload/chunk',
      remoteIp: '192.168.1.40',
      headers: {
        cookie: `droplan_sess=${devSess}`,
        'x-upload-id': 'up_res_2',
        'x-file-name': 'b.bin',
        'x-file-size': String(500 * 1024 * 1024),
        'x-chunk-offset': '0',
      },
      body: Buffer.from('b'),
    });
    expect(s2Retry.status).toBe(200);
    expect(existsSync(join(dir, '.droplan-tmp', 'up_res_1.part'))).toBe(false);

    // Clean up s2 so per-device quota starts cleanly (1 -> 8 active sessions allowed, 9th rejected w/ 429)
    await dispatch(quotaApp, {
      method: 'DELETE',
      url: '/api/upload/chunk/up_res_2',
      remoteIp: '192.168.1.40',
      headers: { cookie: `droplan_sess=${devSess}` },
    });

    for (let i = 1; i <= 8; i++) {
      const ok = await dispatch(quotaApp, {
        method: 'POST',
        url: '/api/upload/chunk',
        remoteIp: '192.168.1.40',
        headers: {
          cookie: `droplan_sess=${devSess}`,
          'x-upload-id': `up_quota_${i}`,
          'x-file-name': `q${i}.bin`,
          'x-file-size': '100',
          'x-chunk-offset': '0',
        },
        body: Buffer.from('x'),
      });
      expect(ok.status).toBe(200);
    }
    const ninth = await dispatch(quotaApp, {
      method: 'POST',
      url: '/api/upload/chunk',
      remoteIp: '192.168.1.40',
      headers: {
        cookie: `droplan_sess=${devSess}`,
        'x-upload-id': 'up_quota_9',
        'x-file-name': 'q9.bin',
        'x-file-size': '100',
        'x-chunk-offset': '0',
      },
      body: Buffer.from('x'),
    });
    expect(ninth.status).toBe(429);
  });

  it('keeps files marked uploading through quarantine and registration to prevent fs.watch race', async () => {
    const { io } = createMockIo();
    const seenUploadingDuringQuarantine: Array<{ path: string; uploading: boolean }> = [];
    const raceApp = express();
    raceApp.use(express.json());
    raceApp.use(
      '/api',
      createUploadRouter(io, {
        quarantineFn: async (filePath: string) => {
          seenUploadingDuringQuarantine.push({
            path: filePath,
            uploading: isUploading(filePath),
          });
          return true;
        },
      })
    );

    const token = createSession('dev-race');
    const { boundary, body } = buildMultipart('race.command', Buffer.from('#!/bin/sh\n'));
    const res = await dispatch(raceApp, {
      method: 'POST',
      url: '/api/upload',
      remoteIp: '192.168.1.41',
      headers: {
        cookie: `droplan_sess=${token}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body,
    });
    expect(res.status).toBe(200);
    expect(seenUploadingDuringQuarantine).toHaveLength(1);
    expect(seenUploadingDuringQuarantine[0]?.uploading).toBe(true);
    const finalizedPath = seenUploadingDuringQuarantine[0]?.path ?? '';
    expect(isUploading(finalizedPath)).toBe(false);
  });

  it('idempotently returns cached summary when upload/complete response is lost and retried without creating duplicates', async () => {
    const { io, events: idempEvents } = createMockIo();
    const idempApp = express();
    idempApp.use(express.json());
    idempApp.use('/api', createUploadRouter(io));

    const devSess = createSession('dev-idemp-1');
    const uploadId = 'up_lost_complete_1';
    const payload = Buffer.from('exact-once-body-content');

    const cRes = await dispatch(idempApp, {
      method: 'POST',
      url: '/api/upload/chunk',
      remoteIp: '192.168.1.42',
      headers: {
        cookie: `droplan_sess=${devSess}`,
        'x-upload-id': uploadId,
        'x-file-name': 'report.pdf',
        'x-file-size': String(payload.length),
        'x-chunk-offset': '0',
      },
      body: payload,
    });
    expect(cRes.status).toBe(200);

    const complete1 = await dispatch(idempApp, {
      method: 'POST',
      url: '/api/upload/complete',
      remoteIp: '192.168.1.42',
      headers: {
        cookie: `droplan_sess=${devSess}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ uploadId }),
    });
    expect(complete1.status).toBe(200);
    const firstUploaded = complete1.json()['uploaded'] as Array<{
      id: string;
      name: string;
      size: number;
    }>;
    expect(firstUploaded).toHaveLength(1);
    expect(firstUploaded[0]?.name).toBe('report.pdf');

    const receivedCountBeforeRetry = idempEvents.filter((e) => e.event === 'file:received').length;

    // Simulate lost HTTP response: client probes chunk status first
    const probeAfterLostComplete = await dispatch(idempApp, {
      method: 'GET',
      url: `/api/upload/chunk/${uploadId}`,
      remoteIp: '192.168.1.42',
      headers: {
        cookie: `droplan_sess=${devSess}`,
      },
    });
    expect(probeAfterLostComplete.status).toBe(200);
    expect(probeAfterLostComplete.json()).toMatchObject({
      exists: false,
      receivedBytes: payload.length,
      completed: true,
      uploaded: firstUploaded[0],
    });

    // Retrying POST /api/upload/complete returns the exact same uploaded record without creating "report (2).pdf"
    const complete2 = await dispatch(idempApp, {
      method: 'POST',
      url: '/api/upload/complete',
      remoteIp: '192.168.1.42',
      headers: {
        cookie: `droplan_sess=${devSess}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ uploadId }),
    });
    expect(complete2.status).toBe(200);
    expect(complete2.json()['uploaded']).toEqual(firstUploaded);

    // Another device must not access or probe the completed uploadId
    const otherSess = createSession('dev-idemp-other');
    const forbiddenProbe = await dispatch(idempApp, {
      method: 'GET',
      url: `/api/upload/chunk/${uploadId}`,
      remoteIp: '192.168.1.43',
      headers: { cookie: `droplan_sess=${otherSess}` },
    });
    expect(forbiddenProbe.status).toBe(403);

    const filesOnDisk = readdirSync(dir).filter((name) => name.startsWith('report'));
    expect(filesOnDisk).toHaveLength(1);
    const receivedCountAfterRetry = idempEvents.filter((e) => e.event === 'file:received').length;
    expect(receivedCountAfterRetry).toBe(receivedCountBeforeRetry);
  });
});
