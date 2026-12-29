import { Router, type Request, type Response } from 'express';
import { existsSync } from 'fs';
import type { Server as SocketIOServer } from 'socket.io';
import type { PushProgressEvent, PushStatusEvent } from '@droplan/types';
import {
  isAuthorizedLocalRequest,
  readRouteParam,
  requireLocalAdmin,
} from '../security/localAccess.js';
import { getAuthenticatedRequestDeviceId } from '../middleware/requireAndroidBearer.js';
import { getDevice, getDeviceSockets, listDevices } from '../store/deviceStore.js';
import { getFile } from '../store/fileStore.js';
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
import { UPLOAD_DIR } from './upload.js';
import { resolveContainedRegularFile } from '../utils/pathContainment.js';
import { consumeServerPushGrant, issueServerPushGrants } from '../security/pushGrants.js';
import { streamFileWithRange } from '../utils/streamFile.js';
import { RENDERER_ROOM, emitToRooms, emitToSocketId } from '../utils/socketRooms.js';
import { logger } from '../logger.js';

const TOKEN_RE = /^[a-f0-9]{48}$/;

function emitToTargets(
  io: SocketIOServer,
  targetDeviceId: string,
  event: string,
  payload: unknown
): void {
  const deviceIds = targetDeviceId === 'all' ? listDevices().map((d) => d.id) : [targetDeviceId];
  for (const id of deviceIds) {
    for (const sockId of getDeviceSockets(id)) {
      emitToSocketId(io, sockId, event, payload);
    }
  }
}

/**
 * Push router — Mac → Phone file delivery endpoints
 */
export function createPushRouter(io: SocketIOServer, options?: { now?: () => number }): Router {
  const router = Router();
  const nowFn = options?.now ?? (() => Date.now());

  router.post('/admin/push-grants', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }

    const { filePaths } = (req.body ?? {}) as { filePaths?: unknown };
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      res.status(400).json({ error: 'filePaths must be a non-empty array' });
      return;
    }

    try {
      const grants = issueServerPushGrants(filePaths, nowFn());
      res.json({ grants });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message || 'Invalid file path' });
    }
  });

  router.post('/push', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }

    const body = (req.body ?? {}) as {
      filePaths?: unknown;
      grantIds?: unknown;
      fileIds?: unknown;
      targetDeviceId?: string;
    };

    if ('filePaths' in body && body.filePaths !== undefined) {
      res.status(400).json({ error: 'Raw filePaths are disabled; use grantIds or fileIds' });
      return;
    }

    const grantIds = Array.isArray(body.grantIds) ? body.grantIds : [];
    const fileIds = Array.isArray(body.fileIds) ? body.fileIds : [];
    if (grantIds.length === 0 && fileIds.length === 0) {
      res.status(400).json({ error: 'grantIds or fileIds must be a non-empty array' });
      return;
    }

    const target =
      body.targetDeviceId && body.targetDeviceId !== 'all' ? body.targetDeviceId : 'all';
    if (target !== 'all' && !getDevice(target)) {
      res.status(404).json({ error: 'Target device is not connected' });
      return;
    }

    const resolvedPaths: string[] = [];
    for (const rawGrant of grantIds) {
      if (typeof rawGrant !== 'string' || !rawGrant) {
        res.status(400).json({ error: 'Each grantId must be a non-empty string' });
        return;
      }
      try {
        resolvedPaths.push(consumeServerPushGrant(rawGrant, nowFn()));
      } catch (err) {
        res.status(400).json({ error: (err as Error).message || 'Invalid or expired push grant' });
        return;
      }
    }

    for (const rawFileId of fileIds) {
      if (typeof rawFileId !== 'string' || !rawFileId) {
        res.status(400).json({ error: 'Each fileId must be a non-empty string' });
        return;
      }
      const file = getFile(rawFileId);
      if (!file) {
        res.status(404).json({ error: 'File not found' });
        return;
      }
      const contained = resolveContainedRegularFile(UPLOAD_DIR, file.diskPath);
      if (!contained.ok) {
        res.status(400).json({ error: 'File is not available on disk' });
        return;
      }
      resolvedPaths.push(contained.realPath);
    }

    const created: PushOffer[] = [];
    for (const filePath of resolvedPaths) {
      try {
        created.push(createPushOffer({ filePath, targetDeviceId: target }));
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
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    res.json({ pushes: listActivePushes() });
  });

  router.get('/push/pending', (req: Request, res: Response) => {
    const deviceId = getAuthenticatedRequestDeviceId(req, nowFn());
    const pushes = listPendingForDevice(deviceId).map(toPushSummary);
    res.json({ pushes });
  });

  router.get('/push/:token', (req: Request, res: Response) => {
    const token = readRouteParam(req.params['token']);
    if (!TOKEN_RE.test(token)) {
      res.status(404).json({ error: 'Push offer not found' });
      return;
    }

    const offer = getPushOffer(token);
    if (!offer) {
      res.status(404).json({ error: 'Push offer expired or not found' });
      return;
    }

    const deviceId = getAuthenticatedRequestDeviceId(req, nowFn());
    if (
      !isAuthorizedLocalRequest(req) &&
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
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const token = readRouteParam(req.params['token']);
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
