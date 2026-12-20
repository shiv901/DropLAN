import { Router, type Request, type Response } from 'express';
import { existsSync } from 'fs';
import type { Server as SocketIOServer } from 'socket.io';
import type { PushProgressEvent, PushStatusEvent } from '@droplan/types';
import { isLocalhost } from '../middleware/requireAuth.js';
import { getDeviceIdFromCookie, getSessionDeviceId, getSessionFromCookie } from '../session.js';
import { getDevice, getDeviceSockets, listDevices } from '../store/deviceStore.js';
import {
  createPushOffer,
  getPushOffer,
  listActivePushes,
  listPendingForDevice,
  markPushDownloaded,
  revokePushOffer,
  toPushSummary,
  type PushOffer,
} from '../store/pushStore.js';
import { streamFileWithRange } from '../utils/streamFile.js';
import { RENDERER_ROOM, emitToRooms } from '../utils/socketRooms.js';
import { logger } from '../logger.js';

const TOKEN_RE = /^[a-f0-9]{48}$/;

function resolveRequestDeviceId(req: Request): string | undefined {
  const sessToken = getSessionFromCookie(req.headers.cookie);
  const bound = getSessionDeviceId(sessToken);
  if (bound) return bound;
  return getDeviceIdFromCookie(req.headers.cookie);
}

function emitToTargets(
  io: SocketIOServer,
  targetDeviceId: string,
  event: string,
  payload: unknown
): void {
  const deviceIds = targetDeviceId === 'all' ? listDevices().map((d) => d.id) : [targetDeviceId];
  for (const id of deviceIds) {
    for (const sockId of getDeviceSockets(id)) {
      io.to(sockId).emit(event, payload);
    }
  }
}

/**
 * Push router — Mac → Phone file delivery endpoints
 */
export function createPushRouter(io: SocketIOServer): Router {
  const router = Router();

  router.post('/push', (req: Request, res: Response) => {
    if (!isLocalhost(req.ip)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const { filePaths, targetDeviceId } = (req.body ?? {}) as {
      filePaths?: unknown;
      targetDeviceId?: string;
    };

    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      res.status(400).json({ error: 'filePaths must be a non-empty array' });
      return;
    }

    const target = targetDeviceId && targetDeviceId !== 'all' ? targetDeviceId : 'all';
    if (target !== 'all' && !getDevice(target)) {
      res.status(404).json({ error: 'Target device is not connected' });
      return;
    }

    const created: PushOffer[] = [];
    for (const rawPath of filePaths) {
      if (typeof rawPath !== 'string' || !rawPath) {
        res.status(400).json({ error: 'Each filePath must be a non-empty string' });
        return;
      }
      try {
        created.push(createPushOffer({ filePath: rawPath, targetDeviceId: target }));
      } catch (err) {
        for (const rollback of created) revokePushOffer(rollback.token);
        res.status(400).json({ error: (err as Error).message || 'Invalid file path' });
        return;
      }
    }

    const summaries = created.map(toPushSummary);
    for (const summary of summaries) {
      emitToTargets(io, target, 'file:push', summary);
      logger.info(`Push offered: ${summary.name} (${summary.size} bytes) → ${target}`);
    }

    res.json({ pushes: summaries });
  });

  router.get('/pushes', (req: Request, res: Response) => {
    if (!isLocalhost(req.ip)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    res.json({ pushes: listActivePushes() });
  });

  router.get('/push/pending', (req: Request, res: Response) => {
    const deviceId = resolveRequestDeviceId(req);
    const pushes = listPendingForDevice(deviceId).map(toPushSummary);
    res.json({ pushes });
  });

  router.get('/push/:token', (req: Request, res: Response) => {
    const token = req.params['token'] ?? '';
    if (!TOKEN_RE.test(token)) {
      res.status(404).json({ error: 'Push offer not found' });
      return;
    }

    const offer = getPushOffer(token);
    if (!offer) {
      res.status(404).json({ error: 'Push offer expired or not found' });
      return;
    }

    const deviceId = resolveRequestDeviceId(req);
    if (
      !isLocalhost(req.ip) &&
      offer.targetDeviceId !== 'all' &&
      deviceId !== offer.targetDeviceId
    ) {
      res.status(403).json({ error: 'This file was sent to another device' });
      return;
    }

    if (!existsSync(offer.filePath)) {
      revokePushOffer(token);
      res.status(404).json({ error: 'File no longer exists on Mac' });
      return;
    }

    const dev = deviceId ? getDevice(deviceId) : undefined;
    streamFileWithRange(req, res, offer.filePath, offer.name, {
      onProgress: ({ bytesTransferred, totalBytes, pct }) => {
        const progressPayload: PushProgressEvent = {
          token: offer.token,
          name: offer.name,
          pct,
          sent: bytesTransferred,
          total: totalBytes,
          deviceId,
          deviceName: dev?.name,
        };
        emitToRooms(io, RENDERER_ROOM, 'push:progress', progressPayload);
      },
      onComplete: ({ isFullOrEnd }) => {
        if (!isFullOrEnd) return;
        const key = deviceId ?? 'unknown';
        markPushDownloaded(offer.token, key);
        const statusPayload: PushStatusEvent = {
          token: offer.token,
          status: 'downloaded',
          deviceId,
          deviceName: dev?.name,
        };
        emitToRooms(io, RENDERER_ROOM, 'push:status', statusPayload);
        logger.info(`Push downloaded: ${offer.name} by ${dev?.name ?? key}`);
      },
      onAbort: () => {
        const statusPayload: PushStatusEvent = {
          token: offer.token,
          status: 'waiting',
          deviceId,
          deviceName: dev?.name,
        };
        emitToRooms(io, RENDERER_ROOM, 'push:status', statusPayload);
        logger.warn(`Push download aborted: ${offer.name}`);
      },
    });
  });

  router.delete('/push/:token', (req: Request, res: Response) => {
    if (!isLocalhost(req.ip)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    const token = req.params['token'] ?? '';
    const removed = revokePushOffer(token);
    if (!removed) {
      res.status(404).json({ error: 'Push offer not found' });
      return;
    }

    emitToTargets(io, removed.targetDeviceId, 'push:cancelled', { token });
    res.json({ ok: true });
  });

  return router;
}
