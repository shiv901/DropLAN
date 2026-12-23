import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Request, Response } from 'express';
import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { streamFileWithRange } from './streamFile.js';

function createMockReqRes(range?: string) {
  const req = {
    headers: range ? { range } : {},
  } as unknown as Request;

  const emitter = new EventEmitter();
  let statusCode = 200;
  let headers: Record<string, unknown> = {};
  const chunks: Buffer[] = [];
  let finishedJson: unknown;
  let resolved = false;

  const done = new Promise<void>((resolve) => {
    emitter.on('done', () => {
      if (!resolved) {
        resolved = true;
        resolve();
      }
    });
  });

  const res = Object.assign(emitter, {
    headersSent: false,
    writableEnded: false,
    writeHead(code: number, hdrs: Record<string, unknown>) {
      statusCode = code;
      headers = hdrs;
      this.headersSent = true;
    },
    setHeader(name: string, val: unknown) {
      headers[name.toLowerCase()] = val;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      finishedJson = payload;
      this.headersSent = true;
      this.writableEnded = true;
      emitter.emit('finish');
      emitter.emit('done');
      return this;
    },
    end(data?: Buffer | string) {
      if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
      this.writableEnded = true;
      emitter.emit('finish');
      emitter.emit('done');
      return this;
    },
    write(chunk: Buffer | string) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    destroy() {
      this.writableEnded = true;
      emitter.emit('done');
    },
  }) as unknown as Response;

  return {
    req,
    res,
    done,
    getStatus: () => statusCode,
    getHeaders: () => headers,
    getBody: () => Buffer.concat(chunks).toString('utf8'),
    getJson: () => finishedJson,
  };
}

describe('streamFileWithRange O_NOFOLLOW safety', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'droplan-stream-test-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('streams regular files cleanly and refuses symlinks (swap-after-validation protection via O_NOFOLLOW)', async () => {
    const target = join(dir, 'secret.txt');
    writeFileSync(target, 'SECRET_DATA');

    const ok = createMockReqRes();
    streamFileWithRange(ok.req, ok.res, target, 'secret.txt');
    await ok.done;
    expect(ok.getStatus()).toBe(200);
    expect(ok.getBody()).toBe('SECRET_DATA');

    // Swap or target a symlink directly -> openSync(O_NOFOLLOW) rejects with 404 without reading target
    const linkPath = join(dir, 'swapped.txt');
    symlinkSync(target, linkPath);
    const blocked = createMockReqRes();
    streamFileWithRange(blocked.req, blocked.res, linkPath, 'swapped.txt');
    await blocked.done;
    expect(blocked.getStatus()).toBe(404);
    expect(blocked.getBody()).toBe('');
  });

  it('refuses directories via fstat().isFile() and handles empty files + invalid Range cleanly', async () => {
    const dirMock = createMockReqRes();
    streamFileWithRange(dirMock.req, dirMock.res, dir, 'dir');
    await dirMock.done;
    expect(dirMock.getStatus()).toBe(404);

    const empty = join(dir, 'empty.txt');
    writeFileSync(empty, '');
    const emptyMock = createMockReqRes();
    streamFileWithRange(emptyMock.req, emptyMock.res, empty, 'empty.txt');
    await emptyMock.done;
    expect(emptyMock.getStatus()).toBe(200);
    expect(emptyMock.getBody()).toBe('');

    const nonEmpty = join(dir, 'data.txt');
    writeFileSync(nonEmpty, 'hello');
    const badRange = createMockReqRes('bytes=999-1000');
    streamFileWithRange(badRange.req, badRange.res, nonEmpty, 'data.txt');
    await badRange.done;
    expect(badRange.getStatus()).toBe(416);
  });
});
