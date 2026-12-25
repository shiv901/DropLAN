/**
 * Files route — browse and download received files
 * GET    /api/files
 * GET    /api/files/:id/download
 * DELETE /api/files/:id
 */

import { Router, type Request, type Response } from 'express';
import { unlinkSync, existsSync } from 'fs';
import type { Server as SocketIOServer } from 'socket.io';
import { listFiles, getFile, removeFile } from '../store/fileStore.js';
import { UPLOAD_DIR } from './upload.js';
import { resolveContainedRegularFile } from '../utils/pathContainment.js';
import { streamFileWithRange } from '../utils/streamFile.js';
import {
  isAuthorizedLocalRequest,
  readRouteParam,
  requireLocalAdmin,
} from '../security/localAccess.js';
import { AUTH_PHONES_ROOM, RENDERER_ROOM, emitToRooms } from '../utils/socketRooms.js';
import { logger } from '../logger.js';

export function createFilesRouter(io?: SocketIOServer): Router {
  const router = Router();

  /**
   * GET /api/files
   * Returns all received files; device attribution & diskPath are stripped for remote phones.
   */
  router.get('/files', (req: Request, res: Response) => {
    const local = isAuthorizedLocalRequest(req);
    const files = listFiles().map((f) => ({
      id: f.id,
      name: f.name,
      size: f.size,
      receivedAt: f.receivedAt,
      ...(local
        ? {
            diskPath: f.diskPath,
            ...(f.deviceId ? { deviceId: f.deviceId } : {}),
            ...(f.deviceName ? { deviceName: f.deviceName } : {}),
          }
        : {}),
    }));
    res.json({ files });
  });

  /**
   * GET /api/files/:id/location
   * Returns the validated real path inside UPLOAD_DIR for a single received file ID.
   * Localhost + per-launch secret only (used by Electron main IPC handlers).
   */
  router.get('/files/:id/location', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const file = getFile(readRouteParam(req.params['id']));
    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    const contained = resolveContainedRegularFile(UPLOAD_DIR, file.diskPath);
    if (!contained.ok) {
      res.status(404).json({ error: 'File not available on disk' });
      return;
    }
    res.json({ id: file.id, name: file.name, diskPath: contained.realPath });
  });

  /**
   * GET /api/files/:id/download
   * Streams the file to the client with proper headers for resume support
   */
  router.get('/files/:id/download', (req: Request, res: Response) => {
    const file = getFile(readRouteParam(req.params['id']));

    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }

    const contained = resolveContainedRegularFile(UPLOAD_DIR, file.diskPath);
    if (!contained.ok) {
      res.status(404).json({ error: 'File no longer exists on disk' });
      return;
    }

    streamFileWithRange(req, res, contained.realPath, file.name);
    logger.info(`Download started: ${file.name}`);
  });

  /**
   * DELETE /api/files/:id
   * Remove file from registry and disk (localhost Mac UI only)
   */
  router.delete('/files/:id', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const file = getFile(readRouteParam(req.params['id']));

    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }

    // Skip unlinkSync when Electron main process already moved the file to macOS Trash
    if (req.query['registryOnly'] !== '1' && existsSync(file.diskPath)) {
      const contained = resolveContainedRegularFile(UPLOAD_DIR, file.diskPath);
      if (!contained.ok) {
        res.status(404).json({ error: 'File is not a valid regular file inside download folder' });
        return;
      }
      try {
        unlinkSync(contained.realPath);
      } catch (err) {
        logger.warn(`Could not delete file from disk: ${contained.realPath}`, err);
        res.status(500).json({ error: 'Could not delete file from disk' });
        return;
      }
    }

    removeFile(file.id);
    if (io) {
      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'file:removed', { id: file.id });
    }
    logger.info(`File removed: ${file.name}`);
    res.json({ success: true });
  });

  return router;
}
