import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express, { type Express } from 'express';
import { IncomingMessage, ServerResponse } from 'http';
import { PassThrough } from 'stream';
import type { Socket } from 'net';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { createFilesRouter } from './files.js';
import {
  registerFile,
  seedFromDisk,
  listFiles,
  removeFile,
  resolveSeedTimestamp,
} from '../store/fileStore.js';

function dispatch(
  app: Express,
  opts: { method: string; url: string; remoteIp?: string }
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
    req.headers = {};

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

  beforeEach(() => {
    for (const f of listFiles()) removeFile(f.id);
    dir = mkdtempSync(join(tmpdir(), 'droplan-files-test-'));
    app = express();
    app.use('/api', createFilesRouter());
  });

  afterEach(() => {
    for (const f of listFiles()) removeFile(f.id);
    rmSync(dir, { recursive: true, force: true });
  });

  it('includes deviceId/deviceName/diskPath for localhost and strips them for phones', async () => {
    const diskPath = join(dir, 'photo.jpg');
    writeFileSync(diskPath, 'img');
    registerFile({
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
});
