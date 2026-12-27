import { Router, type Request, type Response } from 'express';
import { hostname } from 'os';
import type { Server as SocketIOServer } from 'socket.io';
import type { SendMessagePayload } from '@droplan/types';
import { isAuthorizedLocalRequest, requireLocalAdmin } from '../security/localAccess.js';
import { getSessionDeviceId, getSessionFromCookie } from '../session.js';
import {
  getAndroidRequestIdentity,
  getAuthenticatedRequestDeviceId,
} from '../middleware/requireAndroidBearer.js';
import { getDevice, getDeviceCount, getDeviceSockets, listDevices } from '../store/deviceStore.js';
import {
  addMessage,
  clearMessages,
  listMessagesForDevice,
  listMessagesForMac,
  validateMessageText,
} from '../store/messageStore.js';
import {
  AUTH_PHONES_ROOM,
  RENDERER_ROOM,
  emitToRooms,
  emitToSocketId,
} from '../utils/socketRooms.js';
import {
  createSlidingRateLimiter,
  MESSAGE_RATE_LIMIT_MAX,
  MESSAGE_RATE_LIMIT_WINDOW_MS,
} from '../utils/rateLimit.js';
import { logger } from '../logger.js';

const CLIENT_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

function emitToDeviceSockets(
  io: SocketIOServer,
  deviceIds: string[],
  event: string,
  payload: unknown
): void {
  for (const devId of deviceIds) {
    for (const sockId of getDeviceSockets(devId)) {
      emitToSocketId(io, sockId, event, payload);
    }
  }
}

/**
 * Messages router — lightweight bidirectional text & clipboard sharing
 */
export function createMessagesRouter(io: SocketIOServer, options?: { now?: () => number }): Router {
  const router = Router();
  const nowFn = options?.now ?? (() => Date.now());
  const messageRateLimiter = createSlidingRateLimiter({
    maxRequests: MESSAGE_RATE_LIMIT_MAX,
    windowMs: MESSAGE_RATE_LIMIT_WINDOW_MS,
    now: nowFn,
  });

  router.get('/messages', (req: Request, res: Response) => {
    const now = nowFn();
    const hasPhoneSession = Boolean(
      getSessionDeviceId(getSessionFromCookie(req.headers.cookie), now)
    );
    if (isAuthorizedLocalRequest(req) && !hasPhoneSession) {
      res.json({ messages: listMessagesForMac() });
      return;
    }
    const deviceId = getAuthenticatedRequestDeviceId(req, now);
    res.json({ messages: listMessagesForDevice(deviceId) });
  });

  router.post('/messages', (req: Request, res: Response) => {
    const now = nowFn();
    const body = (req.body ?? {}) as Partial<SendMessagePayload>;
    const validation = validateMessageText(body.text);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const clientId =
      typeof body.id === 'string' && CLIENT_ID_RE.test(body.id) ? body.id : undefined;

    const hasPhoneSession = Boolean(
      getSessionDeviceId(getSessionFromCookie(req.headers.cookie), now)
    );
    if (isAuthorizedLocalRequest(req) && !hasPhoneSession) {
      const target =
        typeof body.targetDeviceId === 'string' &&
        body.targetDeviceId &&
        body.targetDeviceId !== 'all'
          ? body.targetDeviceId
          : 'all';

      if (target !== 'all' && !getDevice(target)) {
        res.status(404).json({ error: 'Target device is not connected' });
        return;
      }
      if (target === 'all' && getDeviceCount() === 0) {
        res.status(409).json({ error: 'No connected devices' });
        return;
      }

      const { message, duplicate } = addMessage({
        id: clientId,
        text: validation.text,
        sender: 'mac',
        deviceId: 'mac',
        deviceName: hostname() || 'Mac',
        targetDeviceId: target,
      });

      if (!duplicate) {
        const targets = target === 'all' ? listDevices().map((d) => d.id) : [target];
        emitToDeviceSockets(io, targets, 'message:received', message);
        emitToRooms(io, RENDERER_ROOM, 'message:received', message);
        logger.info(`Message sent to ${target} (${Buffer.byteLength(message.text, 'utf8')} B)`);
      }

      res.json({ message });
      return;
    }

    // Remote phone / paired Android app -> Mac (rate-limited at 30 messages/min per device)
    const deviceId = getAuthenticatedRequestDeviceId(req, now) ?? 'unknown';
    const rate = messageRateLimiter.consume(deviceId, now);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: 'Too many text sends — try again shortly',
        retryAfter: rate.retryAfterSec,
      });
      return;
    }

    const deviceName = getDevice(deviceId)?.name ?? getAndroidRequestIdentity(req)?.name ?? 'Phone';
    const { message, duplicate } = addMessage({
      id: clientId,
      text: validation.text,
      sender: 'phone',
      deviceId,
      deviceName,
      targetDeviceId: 'mac',
    });

    if (!duplicate) {
      emitToRooms(io, RENDERER_ROOM, 'message:received', message);
      emitToDeviceSockets(io, [deviceId], 'message:received', message);
      logger.info(
        `Message received from ${deviceName} (${Buffer.byteLength(message.text, 'utf8')} B)`
      );
    }

    res.json({ message });
  });

  router.delete('/messages', (req: Request, res: Response) => {
    const hasPhoneSession = Boolean(
      getSessionDeviceId(getSessionFromCookie(req.headers.cookie), nowFn())
    );
    if (hasPhoneSession) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    clearMessages();
    emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'messages:cleared', {});
    res.json({ ok: true });
  });

  return router;
}
