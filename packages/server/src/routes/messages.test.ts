import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomBytes } from 'crypto';
import express, { type Express } from 'express';
import { IncomingMessage, ServerResponse } from 'http';
import { PassThrough } from 'stream';
import type { Socket } from 'net';
import type { Server as SocketIOServer } from 'socket.io';
import type { SharedMessage } from '@droplan/types';
import { createMessagesRouter } from './messages.js';
import { MAX_MESSAGE_BYTES, clearMessages } from '../store/messageStore.js';
import { createSession } from '../session.js';
import { registerDevice, removeDeviceBySocket } from '../store/deviceStore.js';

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
    to(room: string | string[]) {
      const target = Array.isArray(room) ? room.join(',') : room;
      return {
        emit(event: string, data: unknown) {
          events.push({ room: target, event, data });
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
        body,
        json: () => JSON.parse(body) as Record<string, unknown>,
      });
    });

    app(req, res);
    if (bodyBuf) req.emit('data', bodyBuf);
    req.emit('end');
  });
}

describe('Messages API', () => {
  let app: Express;
  let events: EmittedEvent[];
  let localSecret: string;
  const socketsToCleanup: string[] = [];

  beforeEach(() => {
    clearMessages();
    localSecret = randomBytes(32).toString('hex');
    process.env['DROPLAN_LOCAL_SECRET'] = localSecret;
    const mock = createMockIo();
    events = mock.events;
    app = express();
    app.use(express.json({ limit: '128kb' }));
    app.use('/api', createMessagesRouter(mock.io));
  });

  afterEach(() => {
    delete process.env['DROPLAN_LOCAL_SECRET'];
    while (socketsToCleanup.length > 0) {
      const sid = socketsToCleanup.pop();
      if (sid) removeDeviceBySocket(sid);
    }
    clearMessages();
  });

  it('rejects empty/whitespace and >64KB messages with 400', async () => {
    const emptyRes = await dispatch(app, {
      method: 'POST',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ text: '   \n\t ' }),
    });
    expect(emptyRes.status).toBe(400);

    const oversize = 'a'.repeat(MAX_MESSAGE_BYTES + 1);
    const overRes = await dispatch(app, {
      method: 'POST',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ text: oversize }),
    });
    expect(overRes.status).toBe(400);
  });

  it('returns 409 when Mac sends with no connected phones and 404 for offline target', async () => {
    const noPhoneRes = await dispatch(app, {
      method: 'POST',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(noPhoneRes.status).toBe(409);

    registerDevice('sock-a', 'iPhone', 'dev-a');
    socketsToCleanup.push('sock-a');

    const offlineRes = await dispatch(app, {
      method: 'POST',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ text: 'hello', targetDeviceId: 'dev-missing' }),
    });
    expect(offlineRes.status).toBe(404);
  });

  it('scopes targeted Mac→Phone and Phone→Mac messages for privacy and supports idempotent IDs', async () => {
    const tokA = createSession('dev-a');
    const tokB = createSession('dev-b');
    registerDevice('sock-a', 'iPhone', 'dev-a');
    registerDevice('sock-b', 'Android', 'dev-b');
    socketsToCleanup.push('sock-a', 'sock-b');

    // Mac sends targeted message to Phone A (using idempotency key)
    const msgId = 'fixed-msg-1';
    const sendA = await dispatch(app, {
      method: 'POST',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ id: msgId, text: 'secret for A', targetDeviceId: 'dev-a' }),
    });
    expect(sendA.status).toBe(200);
    expect((sendA.json()['message'] as SharedMessage).targetDeviceId).toBe('dev-a');
    expect(events.some((e) => e.room === 'sock-a' && e.event === 'message:received')).toBe(true);
    expect(events.some((e) => e.room === 'sock-b' && e.event === 'message:received')).toBe(false);

    // Duplicate id returns same message without duplicating storage
    const dupA = await dispatch(app, {
      method: 'POST',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ id: msgId, text: 'secret for A', targetDeviceId: 'dev-a' }),
    });
    expect(dupA.status).toBe(200);

    // Phone B sends a message to Mac
    const fromB = await dispatch(app, {
      method: 'POST',
      url: '/api/messages',
      remoteIp: '192.168.1.11',
      headers: { 'Content-Type': 'application/json', Cookie: `droplan_sess=${tokB}` },
      body: JSON.stringify({ text: 'from B to Mac' }),
    });
    expect(fromB.status).toBe(200);
    expect((fromB.json()['message'] as SharedMessage).sender).toBe('phone');
    expect(events.some((e) => e.room === 'renderer' && e.event === 'message:received')).toBe(true);

    // Broadcast from Mac reaches both A and B
    const bcast = await dispatch(app, {
      method: 'POST',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
      body: JSON.stringify({ text: 'broadcast', targetDeviceId: 'all' }),
    });
    expect(bcast.status).toBe(200);

    // Privacy check: Phone A sees message for A + broadcast, NOT Phone B's message
    const listA = await dispatch(app, {
      method: 'GET',
      url: '/api/messages',
      remoteIp: '192.168.1.10',
      headers: { Cookie: `droplan_sess=${tokA}` },
    });
    const textsA = (listA.json()['messages'] as SharedMessage[]).map((m) => m.text);
    expect(textsA).toEqual(['broadcast', 'secret for A']);

    // Phone B sees broadcast + its own message, NOT A's secret
    const listB = await dispatch(app, {
      method: 'GET',
      url: '/api/messages',
      remoteIp: '192.168.1.11',
      headers: { Cookie: `droplan_sess=${tokB}` },
    });
    const textsB = (listB.json()['messages'] as SharedMessage[]).map((m) => m.text);
    expect(textsB).toEqual(['broadcast', 'from B to Mac']);

    // Loopback without local secret does NOT get Mac message view
    const bareLoopback = await dispatch(app, {
      method: 'GET',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
    });
    expect(bareLoopback.json()['messages'] as SharedMessage[]).toHaveLength(0);

    // Mac sees all 3 messages (newest first)
    const listMac = await dispatch(app, {
      method: 'GET',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(listMac.json()['messages'] as SharedMessage[]).toHaveLength(3);
  });

  it('caps message history at 100 items and restricts DELETE to localhost with valid secret', async () => {
    const tok = createSession('dev-c');
    registerDevice('sock-c', 'iPhone', 'dev-c');
    socketsToCleanup.push('sock-c');

    for (let i = 0; i < 105; i++) {
      const res = await dispatch(app, {
        method: 'POST',
        url: '/api/messages',
        remoteIp: '127.0.0.1',
        headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
        body: JSON.stringify({ text: `msg-${i}`, targetDeviceId: 'dev-c' }),
      });
      expect(res.status).toBe(200);
    }

    const listMac = await dispatch(app, {
      method: 'GET',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    const msgs = listMac.json()['messages'] as SharedMessage[];
    expect(msgs).toHaveLength(100);
    expect(msgs[0]?.text).toBe('msg-104');

    const remoteDelete = await dispatch(app, {
      method: 'DELETE',
      url: '/api/messages',
      remoteIp: '192.168.1.20',
      headers: { Cookie: `droplan_sess=${tok}` },
    });
    expect(remoteDelete.status).toBe(403);

    const loopbackNoSecretDelete = await dispatch(app, {
      method: 'DELETE',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
    });
    expect(loopbackNoSecretDelete.status).toBe(401);

    const localDelete = await dispatch(app, {
      method: 'DELETE',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(localDelete.status).toBe(200);
    expect(events.some((e) => e.event === 'messages:cleared')).toBe(true);

    // Authenticated phone cookie on loopback still scopes as phone (cannot DELETE, POSTs as sender: 'phone')
    const loopbackPhoneDelete = await dispatch(app, {
      method: 'DELETE',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { Cookie: `droplan_sess=${tok}` },
    });
    expect(loopbackPhoneDelete.status).toBe(403);

    const loopbackPhonePost = await dispatch(app, {
      method: 'POST',
      url: '/api/messages',
      remoteIp: '127.0.0.1',
      headers: { 'Content-Type': 'application/json', Cookie: `droplan_sess=${tok}` },
      body: JSON.stringify({ text: 'from loopback phone' }),
    });
    expect(loopbackPhonePost.status).toBe(200);
    expect((loopbackPhonePost.json()['message'] as SharedMessage).sender).toBe('phone');
  });
});
