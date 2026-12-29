import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'crypto';
import { createServer, request as httpRequest, type Server as HttpServer } from 'http';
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
  opts: {
    type: 'renderer' | 'phone';
    cookie?: string;
    ua?: string;
    token?: string;
    origin?: string;
    host?: string;
  }
): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.ua) headers['User-Agent'] = opts.ua;
    if (opts.origin) headers['Origin'] = opts.origin;
    if (opts.host) headers['Host'] = opts.host;

    const sock = connectSocket(baseUrl, {
      transports: ['polling', 'websocket'],
      query: { type: opts.type },
      auth: opts.token !== undefined ? { token: opts.token } : undefined,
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
  let localSecret: string;

  beforeAll(async () => {
    dlDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-dl-'));
    srcDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-src-'));
    process.env['DOWNLOAD_FOLDER'] = dlDir;
    localSecret = randomBytes(32).toString('hex');
    process.env['DROPLAN_LOCAL_SECRET'] = localSecret;

    const {
      createApp,
      attachSocketHandlers,
      createSocketAllowRequest,
      SOCKET_MAX_HTTP_BUFFER_BYTES,
    } = await import('./server.js');
    const { SESSION_CODE, setRequireApproval } = await import('./session.js');
    const { setUploadDir } = await import('./routes/upload.js');
    setUploadDir(dlDir);
    setRequireApproval(true);
    pin = SESSION_CODE;

    const getClientAddress = (req: {
      headers: Record<string, string | string[] | undefined>;
      socket?: { remoteAddress?: string };
    }) =>
      typeof req.headers['x-test-ip'] === 'string'
        ? req.headers['x-test-ip']
        : req.socket?.remoteAddress;

    let handler: ((req: never, res: never) => void) | null = null;
    httpServer = createServer((req, res) => handler?.(req as never, res as never));
    ioServer = new SocketIOServer(httpServer, {
      maxHttpBufferSize: SOCKET_MAX_HTTP_BUFFER_BYTES,
      allowRequest: createSocketAllowRequest(httpServer, { getClientAddress }),
    });
    const app = createApp(ioServer, httpServer, { getClientAddress });
    handler = app as unknown as (req: never, res: never) => void;
    attachSocketHandlers(ioServer, httpServer, { getClientAddress });

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (httpServer.address() as { port: number }).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    delete process.env['DROPLAN_LOCAL_SECRET'];
    await new Promise<void>((resolve) => {
      ioServer.close(() => {
        httpServer.close(() => resolve());
      });
    });
    rmSync(dlDir, { recursive: true, force: true });
    rmSync(srcDir, { recursive: true, force: true });
  });

  async function loginViaPinAndApprove(simIp: string): Promise<string> {
    const authRes = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-ip': simIp },
      body: JSON.stringify({ code: pin }),
    });
    expect(authRes.status).toBe(202);
    const pendingCookie = parseCookies(authRes);
    const listRes = await fetch(`${baseUrl}/api/devices/pending`, {
      headers: { 'x-droplan-token': localSecret },
    });
    const { pending } = (await listRes.json()) as { pending: Array<{ id: string }> };
    for (const p of pending) {
      await fetch(`${baseUrl}/api/devices/${p.id}/approve`, {
        method: 'POST',
        headers: { 'x-droplan-token': localSecret },
      });
    }
    const pollRes = await fetch(`${baseUrl}/api/auth/pending`, {
      headers: { Cookie: pendingCookie, 'x-test-ip': simIp },
    });
    expect(pollRes.status).toBe(200);
    expect(((await pollRes.json()) as { status: string }).status).toBe('approved');
    const approvedCookie = parseCookies(pollRes);
    expect(approvedCookie).toContain('droplan_sess=');
    return approvedCookie;
  }

  it('verifies auth, multi-tab devices, chunked resume/409, suffix ranges, push revocation, messages & V1/V2 switching', async () => {
    // 1. Auth flows: wrong PIN rejected, static ?c=PIN ignored, single-use QR ?q=token & POST /api/auth + approval succeed
    const badAuth = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-ip': '10.0.0.1' },
      body: JSON.stringify({ code: '0000' }),
    });
    expect(badAuth.status).toBe(401);

    const qrMint = await fetch(`${baseUrl}/api/admin/qr`, {
      method: 'POST',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(qrMint.status).toBe(200);
    const { token: qrTok } = (await qrMint.json()) as { token: string };
    const qrRes = await fetch(`${baseUrl}/?q=${encodeURIComponent(qrTok)}`, {
      redirect: 'manual',
      headers: { 'x-test-ip': '10.0.0.2' },
    });
    expect(qrRes.status).toBe(302);
    const pendingCookieA = parseCookies(qrRes);
    expect(pendingCookieA).toContain('droplan_sess=');
    const pendListA = (await (
      await fetch(`${baseUrl}/api/devices/pending`, { headers: { 'x-droplan-token': localSecret } })
    ).json()) as { pending: Array<{ id: string }> };
    for (const p of pendListA.pending) {
      await fetch(`${baseUrl}/api/devices/${p.id}/approve`, {
        method: 'POST',
        headers: { 'x-droplan-token': localSecret },
      });
    }
    const pollA = await fetch(`${baseUrl}/api/auth/pending`, {
      headers: { Cookie: pendingCookieA, 'x-test-ip': '10.0.0.2' },
    });
    const cookieA = parseCookies(pollA);
    expect(cookieA).toContain('droplan_sess=');

    const cookieB = await loginViaPinAndApprove('10.0.0.3');

    // 2. Real Socket.IO connections: renderer + unauthenticated phone (not counted) + multi-tab Phone A + Phone B
    const renderer = await connectClient(baseUrl, { type: 'renderer', token: localSecret });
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
      (await (
        await fetch(`${baseUrl}/api/devices`, { headers: { 'x-droplan-token': localSecret } })
      ).json()) as {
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
      (await (
        await fetch(`${baseUrl}/api/devices`, { headers: { 'x-droplan-token': localSecret } })
      ).json()) as {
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
    const filesBody = (await (
      await fetch(`${baseUrl}/api/files`, { headers: { 'x-droplan-token': localSecret } })
    ).json()) as {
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

    // 5. Push-to-Phone: raw filePaths rejected, grant-based broadcast, revoke (push:cancelled event), and offline target (404)
    const srcFile = join(srcDir, 'push-doc.txt');
    writeFileSync(srcFile, 'mac-push-content');

    const rawRejected = await fetch(`${baseUrl}/api/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ filePaths: [srcFile], targetDeviceId: 'all' }),
    });
    expect(rawRejected.status).toBe(400);

    const mintGrant = async (filePaths: string[]) => {
      const gRes = await fetch(`${baseUrl}/api/admin/push-grants`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
        body: JSON.stringify({ filePaths }),
      });
      return { res: gRes, body: (await gRes.json()) as { grants?: Array<{ grantId: string }> } };
    };

    const gBad = await mintGrant([srcFile]);
    const badTarget = await fetch(`${baseUrl}/api/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({
        grantIds: (gBad.body.grants ?? []).map((g) => g.grantId),
        targetDeviceId: 'nonexistent-device',
      }),
    });
    expect(badTarget.status).toBe(404);

    const gAll = await mintGrant([srcFile]);
    const pushAll = await fetch(`${baseUrl}/api/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({
        grantIds: (gAll.body.grants ?? []).map((g) => g.grantId),
        targetDeviceId: 'all',
      }),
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
    const revokeRes = await fetch(`${baseUrl}/api/push/${token}`, {
      method: 'DELETE',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(revokeRes.status).toBe(200);
    expect((await cancelledPromise).token).toBe(token);
    expect(
      (await fetch(`${baseUrl}/api/push/${token}`, { headers: { 'x-droplan-token': localSecret } }))
        .status
    ).toBe(404);

    // 6. Messages edge cases: >64KB rejected, duplicate ID idempotent, real Socket.IO delivery to renderer & target
    const tooBig = await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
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
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ id: fixedId, text: 'only-for-A', targetDeviceId: devA?.id }),
    });
    expect(sendTargetA.status).toBe(200);
    await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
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
          headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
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
          headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
          body: JSON.stringify({ uiVersion: 'v2' }),
        })
      ).status
    ).toBe(200);
    const v2Body = await (await fetch(`${baseUrl}/`, { headers: { Cookie: cookieA } })).text();
    expect(v2Body).toContain('id="v2-bottom-nav"');

    // Connected devices remained alive throughout UI switch
    expect(
      (
        (await (
          await fetch(`${baseUrl}/api/devices`, { headers: { 'x-droplan-token': localSecret } })
        ).json()) as {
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

  it('verifies Phase 2 upload attribution, room privacy, duplicate rename, disk-seed reset & Trash registryOnly delete', async () => {
    const cookieA = await loginViaPinAndApprove('10.0.0.4');
    const cookieB = await loginViaPinAndApprove('10.0.0.5');

    const renderer = await connectClient(baseUrl, { type: 'renderer', token: localSecret });
    const phoneA = await connectClient(baseUrl, { type: 'phone', cookie: cookieA, ua: 'iPhone' });
    const phoneB = await connectClient(baseUrl, { type: 'phone', cookie: cookieB, ua: 'Android' });
    await new Promise((r) => setTimeout(r, 80));

    const devices = (
      (await (
        await fetch(`${baseUrl}/api/devices`, { headers: { 'x-droplan-token': localSecret } })
      ).json()) as {
        devices: Array<{ id: string; name: string }>;
      }
    ).devices;
    const devA = devices.find((d) => cookieA.includes(d.id));
    const devB = devices.find((d) => cookieB.includes(d.id));
    expect(devA).toBeDefined();
    expect(devB).toBeDefined();

    // Wait for file:received on both renderer (attributed) & phoneB (stripped)
    const rendererGot = new Promise<Record<string, unknown>>((resolve) => {
      renderer.once('file:received', resolve);
    });
    const phoneBGot = new Promise<Record<string, unknown>>((resolve) => {
      phoneB.once('file:received', resolve);
    });

    const fd1 = new FormData();
    fd1.append('files', new Blob(['alpha-1'], { type: 'text/plain' }), 'dup.txt');
    expect(
      (
        await fetch(`${baseUrl}/api/upload`, {
          method: 'POST',
          headers: { Cookie: cookieA },
          body: fd1,
        })
      ).status
    ).toBe(200);

    const rPayload = await rendererGot;
    const pPayload = await phoneBGot;
    expect(rPayload['deviceId']).toBe(devA?.id);
    expect(rPayload['deviceName']).toBe('iPhone');
    expect(typeof rPayload['diskPath']).toBe('string');
    expect(pPayload['deviceId']).toBeUndefined();
    expect(pPayload['deviceName']).toBeUndefined();
    expect(pPayload['diskPath']).toBeUndefined();

    // Chunked duplicate filename upload from Phone B auto-renames and attributes to Phone B
    const rendererChunkGot = new Promise<Record<string, unknown>>((resolve) => {
      renderer.once('file:received', resolve);
    });
    const phoneAGot = new Promise<Record<string, unknown>>((resolve) => {
      phoneA.once('file:received', resolve);
    });
    const chunkBuf = Buffer.from('beta-2');
    const dupId = 'e2e_dup_chunk';
    expect(
      (
        await fetch(`${baseUrl}/api/upload/chunk`, {
          method: 'POST',
          headers: {
            Cookie: cookieB,
            'Content-Type': 'application/octet-stream',
            'X-Upload-Id': dupId,
            'X-File-Name': 'dup.txt',
            'X-File-Size': String(chunkBuf.length),
            'X-Chunk-Offset': '0',
          },
          body: chunkBuf,
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/upload/complete`, {
          method: 'POST',
          headers: { Cookie: cookieB, 'Content-Type': 'application/json' },
          body: JSON.stringify({ uploadId: dupId }),
        })
      ).status
    ).toBe(200);

    const rChunk = await rendererChunkGot;
    const pAChunk = await phoneAGot;
    expect(rChunk['deviceId']).toBe(devB?.id);
    expect(rChunk['deviceName']).toBe('Android');
    expect(rChunk['name']).not.toBe('dup.txt');
    expect(pAChunk['deviceId']).toBeUndefined();

    // Trash registryOnly=1 preserves disk file; standard DELETE removes disk file; unknown ID -> 404
    const filesJson = (await (
      await fetch(`${baseUrl}/api/files`, { headers: { 'x-droplan-token': localSecret } })
    ).json()) as {
      files: Array<{ id: string; name: string; diskPath?: string }>;
    };
    const firstDup = filesJson.files.find((f) => f.id === rPayload['id']);
    const secondDup = filesJson.files.find((f) => f.id === rChunk['id']);
    expect(firstDup?.diskPath).toBeTruthy();
    expect(secondDup?.diskPath).toBeTruthy();

    const removedEv = new Promise<{ id: string }>((resolve) => {
      renderer.once('file:removed', resolve);
    });
    expect(
      (
        await fetch(`${baseUrl}/api/files/${firstDup?.id}?registryOnly=1`, {
          method: 'DELETE',
          headers: { 'x-droplan-token': localSecret },
        })
      ).status
    ).toBe(200);
    expect((await removedEv).id).toBe(firstDup?.id);
    expect(firstDup?.diskPath && existsSync(firstDup.diskPath)).toBe(true);

    expect(
      (
        await fetch(`${baseUrl}/api/files/${secondDup?.id}`, {
          method: 'DELETE',
          headers: { 'x-droplan-token': localSecret },
        })
      ).status
    ).toBe(200);
    expect(secondDup?.diskPath && existsSync(secondDup.diskPath)).toBe(false);
    expect(
      (
        await fetch(`${baseUrl}/api/files/does-not-exist`, {
          method: 'DELETE',
          headers: { 'x-droplan-token': localSecret },
        })
      ).status
    ).toBe(404);

    // Folder change with pre-existing disk seed emits files:reset with no attribution
    const altDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-alt-'));
    writeFileSync(join(altDir, 'seeded.txt'), 'from-disk');
    const resetPromise = new Promise<{ files: Array<{ name: string; deviceId?: string }> }>(
      (resolve) => {
        renderer.once('files:reset', resolve);
      }
    );
    expect(
      (
        await fetch(`${baseUrl}/api/admin/set-download-folder`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
          body: JSON.stringify({ folder: altDir }),
        })
      ).status
    ).toBe(200);
    const resetBody = await resetPromise;
    const seeded = resetBody.files.find((f) => f.name === 'seeded.txt');
    expect(seeded).toBeDefined();
    expect(seeded?.deviceId).toBeUndefined();

    // Restore original download directory
    await fetch(`${baseUrl}/api/admin/set-download-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ folder: dlDir }),
    });
    rmSync(altDir, { recursive: true, force: true });

    renderer.disconnect();
    phoneA.disconnect();
    phoneB.disconnect();
    await new Promise((r) => setTimeout(r, 60));
  });

  it('verifies device-targeted push isolation, folder drop rejection, and messages 400/404/409 edge cases', async () => {
    const cookieA = await loginViaPinAndApprove('10.0.0.6');
    const cookieB = await loginViaPinAndApprove('10.0.0.7');

    const renderer = await connectClient(baseUrl, { type: 'renderer', token: localSecret });
    const phoneA = await connectClient(baseUrl, { type: 'phone', cookie: cookieA, ua: 'iPhone' });
    const phoneB = await connectClient(baseUrl, { type: 'phone', cookie: cookieB, ua: 'Android' });
    await new Promise((r) => setTimeout(r, 80));

    const devices = (
      (await (
        await fetch(`${baseUrl}/api/devices`, { headers: { 'x-droplan-token': localSecret } })
      ).json()) as {
        devices: Array<{ id: string; name: string }>;
      }
    ).devices;
    const devA = devices.find((d) => cookieA.includes(d.id));
    expect(devA).toBeDefined();

    // Folder push grant rejected with 400; malformed push token rejected with 404
    const dirPush = await fetch(`${baseUrl}/api/admin/push-grants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ filePaths: [srcDir] }),
    });
    expect(dirPush.status).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/push/not-a-valid-token`, {
          headers: { 'x-droplan-token': localSecret },
        })
      ).status
    ).toBe(404);

    // Device-targeted push only notifies Phone A, lists on /api/pushes, emits progress/status to renderer only
    const targetedFile = join(srcDir, 'only-a.txt');
    writeFileSync(targetedFile, 'secret-for-a');
    let phoneBGotPush = false;
    let phoneBGotStatus = false;
    phoneB.on('file:push', () => {
      phoneBGotPush = true;
    });
    phoneB.on('push:status', () => {
      phoneBGotStatus = true;
    });
    const phoneAGotPush = new Promise<{ token: string }>((resolve) => {
      phoneA.once('file:push', resolve);
    });
    const rendererDoneStatus = new Promise<{ token: string; status: string }>((resolve) => {
      renderer.on('push:status', (p: { token: string; status: string }) => {
        if (p.status === 'downloaded') resolve(p);
      });
    });

    const targetGrantRes = await fetch(`${baseUrl}/api/admin/push-grants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ filePaths: [targetedFile] }),
    });
    expect(targetGrantRes.status).toBe(200);
    const targetGrants = (
      (await targetGrantRes.json()) as { grants: Array<{ grantId: string }> }
    ).grants.map((g) => g.grantId);

    const pushRes = await fetch(`${baseUrl}/api/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ grantIds: targetGrants, targetDeviceId: devA?.id }),
    });
    expect(pushRes.status).toBe(200);
    const { token } = await phoneAGotPush;

    const listPushes = (await (
      await fetch(`${baseUrl}/api/pushes`, { headers: { 'x-droplan-token': localSecret } })
    ).json()) as {
      pushes: Array<{ token: string }>;
    };
    expect(listPushes.pushes.some((p) => p.token === token)).toBe(true);

    // Range probe (206) followed by full download (200) on Phone A
    const rangeA = await fetch(`${baseUrl}/api/push/${token}`, {
      headers: { Cookie: cookieA, Range: 'bytes=0-5' },
    });
    expect(rangeA.status).toBe(206);
    expect(await rangeA.text()).toBe('secret');

    // Phone A downloads; renderer gets downloaded status; Phone B gets neither push nor status
    const dlA = await fetch(`${baseUrl}/api/push/${token}`, { headers: { Cookie: cookieA } });
    expect(dlA.status).toBe(200);
    expect(await dlA.text()).toBe('secret-for-a');
    expect((await rendererDoneStatus).token).toBe(token);
    expect(phoneBGotPush).toBe(false);
    expect(phoneBGotStatus).toBe(false);

    // Messages edge cases: empty 400, missing device 404, clear history, 0 connected phones -> 409
    expect(
      (
        await fetch(`${baseUrl}/api/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
          body: JSON.stringify({ text: '   ', targetDeviceId: 'all' }),
        })
      ).status
    ).toBe(400);

    expect(
      (
        await fetch(`${baseUrl}/api/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
          body: JSON.stringify({ text: 'hi', targetDeviceId: 'offline-device-id' }),
        })
      ).status
    ).toBe(404);

    const clearedEv = new Promise<void>((resolve) => {
      renderer.once('messages:cleared', () => resolve());
    });
    expect(
      (
        await fetch(`${baseUrl}/api/messages`, {
          method: 'DELETE',
          headers: { 'x-droplan-token': localSecret },
        })
      ).status
    ).toBe(200);
    await clearedEv;
    const emptyMsgs = (await (
      await fetch(`${baseUrl}/api/messages`, { headers: { 'x-droplan-token': localSecret } })
    ).json()) as {
      messages: unknown[];
    };
    expect(emptyMsgs.messages).toHaveLength(0);

    // Disconnect all phones -> 0 connected devices -> POST /api/messages returns 409
    phoneA.disconnect();
    phoneB.disconnect();
    await new Promise((r) => setTimeout(r, 80));

    const noPhonesMsg = await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ text: 'nobody home', targetDeviceId: 'all' }),
    });
    expect(noPhonesMsg.status).toBe(409);

    renderer.disconnect();
  });

  it('F-01 Socket.IO security: rejects renderer without/wrong/unset secret and rejects foreign Origin or Host handshakes', async () => {
    await expect(connectClient(baseUrl, { type: 'renderer' })).rejects.toThrow(/Unauthorized/i);
    await expect(
      connectClient(baseUrl, { type: 'renderer', token: 'wrong-secret' })
    ).rejects.toThrow(/Unauthorized/i);

    await expect(
      connectClient(baseUrl, {
        type: 'renderer',
        token: localSecret,
        origin: 'http://evil.example',
      })
    ).rejects.toThrow();

    // Send raw Engine.IO HTTP handshake with spoofed Host header (socket.io-client's XHR strips Host)
    const badHostStatus = await new Promise<number>((resolve, reject) => {
      const target = new URL(baseUrl);
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: Number(target.port),
          path: '/socket.io/?EIO=4&transport=polling&type=renderer',
          method: 'GET',
          headers: { Host: `evil.example:${target.port}` },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(badHostStatus).toBe(421);

    // Raw Engine.IO handshake with foreign Origin is also rejected by allowRequest (403/400)
    const badOriginStatus = await new Promise<number>((resolve, reject) => {
      const target = new URL(baseUrl);
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: Number(target.port),
          path: '/socket.io/?EIO=4&transport=polling&type=phone',
          method: 'GET',
          headers: { Origin: 'http://evil.example' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(badOriginStatus).toBeGreaterThanOrEqual(400);
    expect(badOriginStatus).toBeLessThan(500);

    // Fail closed when DROPLAN_LOCAL_SECRET is unset
    const saved = process.env['DROPLAN_LOCAL_SECRET'];
    delete process.env['DROPLAN_LOCAL_SECRET'];
    try {
      await expect(connectClient(baseUrl, { type: 'renderer' })).rejects.toThrow(/Unauthorized/i);
      await expect(
        connectClient(baseUrl, { type: 'renderer', token: localSecret })
      ).rejects.toThrow(/Unauthorized/i);
    } finally {
      process.env['DROPLAN_LOCAL_SECRET'] = saved;
    }
  });

  it('enforces unauthenticated & pending Socket.IO caps, zero-room isolation, and Mac Disconnect revocation', async () => {
    // Pending phone socket receives auth:pending (403) and joins zero broadcast rooms
    const pendingRes = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-ip': '10.0.1.5' },
      body: JSON.stringify({ code: pin }),
    });
    expect(pendingRes.status).toBe(202);
    const pendingCookie = parseCookies(pendingRes);

    const pendingSock = connectSocket(baseUrl, {
      transports: ['polling', 'websocket'],
      query: { type: 'phone' },
      extraHeaders: { Cookie: pendingCookie, 'x-test-ip': '10.0.1.5' },
      reconnection: false,
    });
    const pendingPayload = await new Promise<{ status: number; pending: boolean }>((resolve) => {
      pendingSock.once('auth:pending', resolve);
    });
    expect(pendingPayload).toEqual({ status: 403, pending: true });

    let receivedRoomEvent = false;
    pendingSock.on('file:received', () => {
      receivedRoomEvent = true;
    });

    // Enforce max 5 unauthenticated/pending sockets per source (pendingSock is already #1 from 10.0.1.5)
    const perIpSockets: ClientSocket[] = [];
    for (let i = 0; i < 4; i++) {
      const s = await new Promise<ClientSocket>((resolve, reject) => {
        const sock = connectSocket(baseUrl, {
          transports: ['polling', 'websocket'],
          query: { type: 'phone' },
          extraHeaders: { 'x-test-ip': '10.0.1.5' },
          reconnection: false,
        });
        sock.once('connect', () => resolve(sock));
        sock.once('connect_error', reject);
      });
      perIpSockets.push(s);
    }
    // 6th unauthenticated/pending socket from 10.0.1.5 is rejected
    await expect(
      new Promise<ClientSocket>((resolve, reject) => {
        const sock = connectSocket(baseUrl, {
          transports: ['polling', 'websocket'],
          query: { type: 'phone' },
          extraHeaders: { 'x-test-ip': '10.0.1.5' },
          reconnection: false,
        });
        sock.once('connect', () => resolve(sock));
        sock.once('connect_error', reject);
      })
    ).rejects.toThrow();

    pendingSock.disconnect();
    perIpSockets.forEach((s) => s.disconnect());
    expect(receivedRoomEvent).toBe(false);

    // Approve a device, connect socket, then Disconnect via Mac admin endpoint -> phone gets session:expired & loses auth
    const cookie = await loginViaPinAndApprove('10.0.1.6');
    const authedPhone = await connectClient(baseUrl, { type: 'phone', cookie, ua: 'iPhone' });
    await new Promise((r) => setTimeout(r, 60));

    const devsBody = (await (
      await fetch(`${baseUrl}/api/devices`, { headers: { 'x-droplan-token': localSecret } })
    ).json()) as { devices: Array<{ id: string }> };
    const targetDev = devsBody.devices.find((d) => cookie.includes(d.id));
    expect(targetDev).toBeDefined();
    if (!targetDev) throw new Error('Expected device');

    const expiredPromise = new Promise<{ reason: string; message?: string }>((resolve) => {
      authedPhone.once('session:expired', resolve);
    });
    const disconnectPromise = new Promise<void>((resolve) => {
      authedPhone.once('disconnect', () => resolve());
    });

    const discRes = await fetch(`${baseUrl}/api/devices/${targetDev.id}/disconnect`, {
      method: 'POST',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(discRes.status).toBe(200);
    const expiredEv = await expiredPromise;
    expect(expiredEv.reason).toBe('disconnected');
    await disconnectPromise;

    // Revoked session can no longer call /api/files or reconnect without re-approval
    const afterFiles = await fetch(`${baseUrl}/api/files`, { headers: { Cookie: cookie } });
    expect(afterFiles.status).toBe(401);
  });
});
