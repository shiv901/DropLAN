import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server as HttpServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { io as connectSocket, type Socket as ClientSocket } from 'socket.io-client';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

function parseCookies(res: Response): string {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw.map((c) => c.split(';')[0]).join('; ');
}

function connectClient(
  baseUrl: string,
  opts: { type: 'renderer' | 'phone'; cookie?: string; ua?: string }
): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.ua) headers['User-Agent'] = opts.ua;

    const sock = connectSocket(baseUrl, {
      transports: ['polling', 'websocket'],
      query: { type: opts.type },
      extraHeaders: headers,
      reconnection: false,
    });
    sock.once('connect', () => resolve(sock));
    sock.once('connect_error', reject);
  });
}

describe('End-to-End Real Server, Socket.IO & Edge-Case Flows', () => {
  let dlDir: string;
  let srcDir: string;
  let httpServer: HttpServer;
  let ioServer: SocketIOServer;
  let baseUrl: string;
  let pin: string;

  beforeAll(async () => {
    dlDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-dl-'));
    srcDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-src-'));
    process.env['DOWNLOAD_FOLDER'] = dlDir;

    const { createApp, attachSocketHandlers } = await import('./server.js');
    const { SESSION_CODE } = await import('./session.js');
    const { setUploadDir } = await import('./routes/upload.js');
    setUploadDir(dlDir);
    pin = SESSION_CODE;

    let handler: ((req: never, res: never) => void) | null = null;
    httpServer = createServer((req, res) => handler?.(req as never, res as never));
    ioServer = new SocketIOServer(httpServer, { cors: { origin: '*', methods: ['GET', 'POST'] } });
    const app = createApp(ioServer, httpServer);
    handler = app as unknown as (req: never, res: never) => void;
    attachSocketHandlers(ioServer);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (httpServer.address() as { port: number }).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      ioServer.close(() => {
        httpServer.close(() => resolve());
      });
    });
    rmSync(dlDir, { recursive: true, force: true });
    rmSync(srcDir, { recursive: true, force: true });
  });

  it('verifies auth, multi-tab devices, chunked resume/409, suffix ranges, push revocation, messages & V1/V2 switching', async () => {
    // 1. Auth flows: wrong PIN rejected, QR ?c=PIN & POST /api/auth succeed
    const badAuth = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '0000' }),
    });
    expect(badAuth.status).toBe(401);

    const qrRes = await fetch(`${baseUrl}/?c=${pin}`, { redirect: 'manual' });
    expect(qrRes.status).toBe(302);
    const cookieA = parseCookies(qrRes);
    expect(cookieA).toContain('droplan_sess=');

    const authB = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pin }),
    });
    expect(authB.status).toBe(200);
    const cookieB = parseCookies(authB);

    // 2. Real Socket.IO connections: renderer + unauthenticated phone (not counted) + multi-tab Phone A + Phone B
    const renderer = await connectClient(baseUrl, { type: 'renderer' });
    const unauthPhone = await connectClient(baseUrl, { type: 'phone' });
    const phoneATab1 = await connectClient(baseUrl, {
      type: 'phone',
      cookie: cookieA,
      ua: 'iPhone',
    });
    const phoneATab2 = await connectClient(baseUrl, {
      type: 'phone',
      cookie: cookieA,
      ua: 'iPhone',
    });
    const phoneB = await connectClient(baseUrl, { type: 'phone', cookie: cookieB, ua: 'Android' });
    await new Promise((r) => setTimeout(r, 80));

    let devices = (
      (await (await fetch(`${baseUrl}/api/devices`)).json()) as {
        devices: Array<{ id: string; name: string }>;
      }
    ).devices;
    expect(devices).toHaveLength(2);
    const devA = devices.find((d) => cookieA.includes(d.id));
    const devB = devices.find((d) => cookieB.includes(d.id));
    expect(devA?.name).toBe('iPhone');
    expect(devB?.name).toBe('Android');

    // Disconnecting only 1 tab of Phone A keeps device registered
    phoneATab2.disconnect();
    await new Promise((r) => setTimeout(r, 60));
    devices = (
      (await (await fetch(`${baseUrl}/api/devices`)).json()) as {
        devices: Array<{ id: string; name: string }>;
      }
    ).devices;
    expect(devices).toHaveLength(2);

    // 3. Direct upload with path-traversal sanitization + HTTP Range (prefix + suffix + 416)
    const fd = new FormData();
    fd.append(
      'files',
      new Blob(['0123456789ABCDEF'], { type: 'text/plain' }),
      '../../evil-name.txt'
    );
    const upRes = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: { Cookie: cookieA },
      body: fd,
    });
    expect(upRes.status).toBe(200);
    const filesBody = (await (await fetch(`${baseUrl}/api/files`)).json()) as {
      files: Array<{ id: string; name: string }>;
    };
    const uploaded = filesBody.files.find((f) => f.name.includes('evil-name.txt'));
    expect(uploaded).toBeDefined();
    expect(uploaded?.name).not.toContain('..');

    const fullDl = await fetch(`${baseUrl}/api/files/${uploaded?.id}/download`, {
      headers: { Cookie: cookieA },
    });
    expect(fullDl.status).toBe(200);
    expect(await fullDl.text()).toBe('0123456789ABCDEF');

    const suffixRange = await fetch(`${baseUrl}/api/files/${uploaded?.id}/download`, {
      headers: { Cookie: cookieA, Range: 'bytes=-4' },
    });
    expect(suffixRange.status).toBe(206);
    expect(await suffixRange.text()).toBe('CDEF');

    const invalidRange = await fetch(`${baseUrl}/api/files/${uploaded?.id}/download`, {
      headers: { Cookie: cookieA, Range: 'bytes=99999-' },
    });
    expect(invalidRange.status).toBe(416);

    // 4. Chunked upload edge cases: partial -> probe offset -> 409 mismatch -> resume -> complete
    const part1 = Buffer.from('FIRST-PART-');
    const part2 = Buffer.from('SECOND-PART');
    const totalLen = part1.length + part2.length;
    const uploadId = 'e2e_resume_id';

    const c1 = await fetch(`${baseUrl}/api/upload/chunk`, {
      method: 'POST',
      headers: {
        Cookie: cookieA,
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-File-Name': encodeURIComponent('resumed.bin'),
        'X-File-Size': String(totalLen),
        'X-Chunk-Offset': '0',
      },
      body: part1,
    });
    expect(c1.status).toBe(200);

    const probe = await fetch(`${baseUrl}/api/upload/chunk/${uploadId}`, {
      headers: { Cookie: cookieA },
    });
    expect(probe.status).toBe(200);
    expect(((await probe.json()) as { receivedBytes: number }).receivedBytes).toBe(part1.length);

    // Offset ahead of received bytes -> 409 with expectedOffset
    const mismatch = await fetch(`${baseUrl}/api/upload/chunk`, {
      method: 'POST',
      headers: {
        Cookie: cookieA,
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-File-Name': encodeURIComponent('resumed.bin'),
        'X-File-Size': String(totalLen),
        'X-Chunk-Offset': String(part1.length + 4),
      },
      body: part2,
    });
    expect(mismatch.status).toBe(409);
    expect(((await mismatch.json()) as { expectedOffset: number }).expectedOffset).toBe(
      part1.length
    );

    const c2 = await fetch(`${baseUrl}/api/upload/chunk`, {
      method: 'POST',
      headers: {
        Cookie: cookieA,
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': uploadId,
        'X-File-Name': encodeURIComponent('resumed.bin'),
        'X-File-Size': String(totalLen),
        'X-Chunk-Offset': String(part1.length),
      },
      body: part2,
    });
    expect(c2.status).toBe(200);

    const fin = await fetch(`${baseUrl}/api/upload/complete`, {
      method: 'POST',
      headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId }),
    });
    expect(fin.status).toBe(200);
    expect(readFileSync(join(dlDir, 'resumed.bin'), 'utf8')).toBe('FIRST-PART-SECOND-PART');

    // Aborted chunked session cleanup
    const cancelRes = await fetch(`${baseUrl}/api/upload/chunk`, {
      method: 'POST',
      headers: {
        Cookie: cookieA,
        'Content-Type': 'application/octet-stream',
        'X-Upload-Id': 'e2e_abort_id',
        'X-File-Name': 'aborted.bin',
        'X-File-Size': '100',
        'X-Chunk-Offset': '0',
      },
      body: Buffer.from('partial'),
    });
    expect(cancelRes.status).toBe(200);
    const delChunk = await fetch(`${baseUrl}/api/upload/chunk/e2e_abort_id`, {
      method: 'DELETE',
      headers: { Cookie: cookieA },
    });
    expect(delChunk.status).toBe(200);

    // 5. Push-to-Phone: broadcast, revoke (push:cancelled event), and offline target (404)
    const srcFile = join(srcDir, 'push-doc.txt');
    writeFileSync(srcFile, 'mac-push-content');

    const badTarget = await fetch(`${baseUrl}/api/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [srcFile], targetDeviceId: 'nonexistent-device' }),
    });
    expect(badTarget.status).toBe(404);

    const pushAll = await fetch(`${baseUrl}/api/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [srcFile], targetDeviceId: 'all' }),
    });
    expect(pushAll.status).toBe(200);
    const token = ((await pushAll.json()) as { pushes: Array<{ token: string }> }).pushes[0]?.token;
    expect(token).toBeDefined();

    // Phone A downloads push; Phone B should still be able to download broadcast offer
    const dlA = await fetch(`${baseUrl}/api/push/${token}`, { headers: { Cookie: cookieA } });
    expect(dlA.status).toBe(200);
    expect(await dlA.text()).toBe('mac-push-content');

    const dlB = await fetch(`${baseUrl}/api/push/${token}`, { headers: { Cookie: cookieB } });
    expect(dlB.status).toBe(200);
    expect(await dlB.text()).toBe('mac-push-content');

    // Revoke push emits push:cancelled
    const cancelledPromise = new Promise<{ token: string }>((resolve) => {
      phoneATab1.once('push:cancelled', resolve);
    });
    const revokeRes = await fetch(`${baseUrl}/api/push/${token}`, { method: 'DELETE' });
    expect(revokeRes.status).toBe(200);
    expect((await cancelledPromise).token).toBe(token);
    expect((await fetch(`${baseUrl}/api/push/${token}`)).status).toBe(404);

    // 6. Messages edge cases: >64KB rejected, duplicate ID idempotent, real Socket.IO delivery to renderer & target
    const tooBig = await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '🚀'.repeat(20000), targetDeviceId: 'all' }),
    });
    expect(tooBig.status).toBe(400);

    const receivedOnA: string[] = [];
    const receivedOnB: string[] = [];
    phoneATab1.on('message:received', (m: { text: string }) => receivedOnA.push(m.text));
    phoneB.on('message:received', (m: { text: string }) => receivedOnB.push(m.text));

    const fixedId = 'e2e-msg-idempotent-1';
    const sendTargetA = await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: fixedId, text: 'only-for-A', targetDeviceId: devA?.id }),
    });
    expect(sendTargetA.status).toBe(200);
    await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: fixedId, text: 'only-for-A', targetDeviceId: devA?.id }),
    });
    await new Promise((r) => setTimeout(r, 80));

    expect(receivedOnA).toEqual(['only-for-A']);
    expect(receivedOnB).toEqual([]);

    // 7. V2 default + V1 <-> V2 UI switching preserves sockets, devices & session + /vendor/socket.io.min.js works
    const defaultBody = await (await fetch(`${baseUrl}/`, { headers: { Cookie: cookieA } })).text();
    expect(defaultBody).toContain('id="v2-bottom-nav"');

    const vendorRes = await fetch(`${baseUrl}/vendor/socket.io.min.js`);
    expect(vendorRes.status).toBe(200);

    expect(
      (
        await fetch(`${baseUrl}/api/admin/set-ui-version`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uiVersion: 'v1' }),
        })
      ).status
    ).toBe(200);
    const v1Body = await (await fetch(`${baseUrl}/`, { headers: { Cookie: cookieA } })).text();
    expect(v1Body).toContain('id="incoming-section"');

    expect(
      (
        await fetch(`${baseUrl}/api/admin/set-ui-version`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uiVersion: 'v2' }),
        })
      ).status
    ).toBe(200);
    const v2Body = await (await fetch(`${baseUrl}/`, { headers: { Cookie: cookieA } })).text();
    expect(v2Body).toContain('id="v2-bottom-nav"');

    // Connected devices remained alive throughout UI switch
    expect(
      (
        (await (await fetch(`${baseUrl}/api/devices`)).json()) as {
          devices: Array<{ id: string }>;
        }
      ).devices
    ).toHaveLength(2);

    // Unused variable guard
    expect(existsSync(join(dlDir, 'resumed.bin'))).toBe(true);

    renderer.disconnect();
    unauthPhone.disconnect();
    phoneATab1.disconnect();
    phoneB.disconnect();
  });
});
