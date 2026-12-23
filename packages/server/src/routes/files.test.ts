import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomBytes } from 'crypto';
import express, { type Express } from 'express';
import { IncomingMessage, ServerResponse } from 'http';
import { PassThrough } from 'stream';
import type { Socket } from 'net';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { createFilesRouter } from './files.js';
import { setUploadDir } from './upload.js';
import {
  registerFile,
  seedFromDisk,
  listFiles,
  removeFile,
  resolveSeedTimestamp,
} from '../store/fileStore.js';

function dispatch(
  app: Express,
  opts: { method: string; url: string; remoteIp?: string; headers?: Record<string, string> }
): Promise<{ status: number; json: () => Record<string, unknown> }> {
  return new Promise((resolve) => {
    const reqSock = new PassThrough() as unknown as Socket;
    (reqSock as unknown as { remoteAddress: string }).remoteAddress = opts.remoteIp ?? '127.0.0.1';
    const resSock = new PassThrough();
    const rawOut: Buffer[] = [];
    resSock.on('data', (c: Buffer) => rawOut.push(c));

    const req = new IncomingMessage(reqSock);
    req.method = opts.method;
    req.url = opts.url;
    const hdrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      hdrs[k.toLowerCase()] = v;
    }
    req.headers = hdrs;

    const res = new ServerResponse(req);
    res.assignSocket(resSock as unknown as Socket);
    res.on('finish', () => {
      const full = Buffer.concat(rawOut).toString('utf8');
      const sep = full.indexOf('\r\n\r\n');
      const bodyStr = sep >= 0 ? full.slice(sep + 4) : full;
      resolve({
        status: res.statusCode,
        json: () => JSON.parse(bodyStr) as Record<string, unknown>,
      });
    });

    app(req as unknown as express.Request, res as unknown as express.Response);
  });
}

describe('Files Route Attribution & Privacy', () => {
  let app: Express;
  let dir: string;
  let localSecret: string;

  beforeEach(() => {
    for (const f of listFiles()) removeFile(f.id);
    localSecret = randomBytes(32).toString('hex');
    process.env['DROPLAN_LOCAL_SECRET'] = localSecret;
    dir = mkdtempSync(join(tmpdir(), 'droplan-files-test-'));
    setUploadDir(dir);
    app = express();
    app.use('/api', createFilesRouter());
  });

  afterEach(() => {
    delete process.env['DROPLAN_LOCAL_SECRET'];
    for (const f of listFiles()) removeFile(f.id);
    rmSync(dir, { recursive: true, force: true });
  });

  it('includes deviceId/deviceName/diskPath for authorized localhost and strips them for phones and unauthenticated loopback', async () => {
    const diskPath = join(dir, 'photo.jpg');
    writeFileSync(diskPath, 'img');
    const reg = registerFile({
      name: 'photo.jpg',
      size: 3,
      diskPath,
      deviceId: 'dev-iphone-1',
      deviceName: 'iPhone',
    });

    const localRes = await dispatch(app, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(localRes.status).toBe(200);
    const localFiles = localRes.json()['files'] as Array<Record<string, unknown>>;
    expect(localFiles).toHaveLength(1);
    expect(localFiles[0]).toMatchObject({
      name: 'photo.jpg',
      diskPath,
      deviceId: 'dev-iphone-1',
      deviceName: 'iPhone',
    });

    // Loopback without local secret gets stripped view and 401 on DELETE
    const bareLoopbackFiles = await dispatch(app, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '127.0.0.1',
    });
    expect(bareLoopbackFiles.status).toBe(200);
    const stripped = bareLoopbackFiles.json()['files'] as Array<Record<string, unknown>>;
    expect(stripped[0]?.['deviceId']).toBeUndefined();
    expect(stripped[0]?.['diskPath']).toBeUndefined();

    const bareLoopbackDelete = await dispatch(app, {
      method: 'DELETE',
      url: `/api/files/${reg.id}`,
      remoteIp: '127.0.0.1',
    });
    expect(bareLoopbackDelete.status).toBe(401);

    const phoneRes = await dispatch(app, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '192.168.1.44',
    });
    expect(phoneRes.status).toBe(200);
    const phoneFiles = phoneRes.json()['files'] as Array<Record<string, unknown>>;
    expect(phoneFiles).toHaveLength(1);
    expect(phoneFiles[0]?.['name']).toBe('photo.jpg');
    expect(phoneFiles[0]?.['deviceId']).toBeUndefined();
    expect(phoneFiles[0]?.['deviceName']).toBeUndefined();
    expect(phoneFiles[0]?.['diskPath']).toBeUndefined();
  });

  it('leaves attribution undefined for disk-seeded files', async () => {
    writeFileSync(join(dir, 'dropped.txt'), 'local');
    seedFromDisk(dir);

    const localRes = await dispatch(app, {
      method: 'GET',
      url: '/api/files',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    const files = localRes.json()['files'] as Array<Record<string, unknown>>;
    expect(files[0]?.['name']).toBe('dropped.txt');
    expect(files[0]?.['deviceId']).toBeUndefined();
    expect(files[0]?.['deviceName']).toBeUndefined();
  });

  it('uses birthtime when valid and falls back to mtime when birthtime is 0/epoch/missing', () => {
    const birth = new Date('2026-05-01T10:00:00.000Z');
    const mod = new Date('2026-04-01T08:30:00.000Z');
    expect(
      resolveSeedTimestamp({ birthtimeMs: birth.getTime(), birthtime: birth, mtime: mod })
    ).toBe(birth.toISOString());
    expect(resolveSeedTimestamp({ birthtimeMs: 0, birthtime: new Date(0), mtime: mod })).toBe(
      mod.toISOString()
    );
    expect(resolveSeedTimestamp({ birthtimeMs: NaN, birthtime: new Date(0), mtime: mod })).toBe(
      mod.toISOString()
    );
  });

  it('F-06: exposes GET /api/files/:id/location strictly to authorized localhost and skips symlinks during seedFromDisk', async () => {
    const validFile = join(dir, 'real.txt');
    writeFileSync(validFile, 'safe');
    const outsideDir = mkdtempSync(join(tmpdir(), 'droplan-files-out-'));
    try {
      const outsideSecret = join(outsideDir, 'secret.txt');
      writeFileSync(outsideSecret, 'top-secret');
      symlinkSync(outsideSecret, join(dir, 'escape.txt'));

      seedFromDisk(dir);
      const seeded = listFiles();
      expect(seeded.map((f) => f.name)).toEqual(['real.txt']);

      const fileId = seeded[0]!.id;
      const localLoc = await dispatch(app, {
        method: 'GET',
        url: `/api/files/${fileId}/location`,
        remoteIp: '127.0.0.1',
        headers: { 'x-droplan-token': localSecret },
      });
      expect(localLoc.status).toBe(200);
      expect(localLoc.json()).toMatchObject({ id: fileId, name: 'real.txt' });
      expect(String(localLoc.json()['diskPath'])).toContain('real.txt');

      const noSecretLoc = await dispatch(app, {
        method: 'GET',
        url: `/api/files/${fileId}/location`,
        remoteIp: '127.0.0.1',
      });
      expect(noSecretLoc.status).toBe(401);

      const phoneLoc = await dispatch(app, {
        method: 'GET',
        url: `/api/files/${fileId}/location`,
        remoteIp: '192.168.1.44',
      });
      expect(phoneLoc.status).toBe(403);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
