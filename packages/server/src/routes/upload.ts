/**
 * Upload route — receives files from browser clients and streams them to disk
 * POST /api/upload
 */

import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { join } from 'path';
import { homedir } from 'os';
import {
  mkdirSync,
  existsSync,
  unlink,
  unlinkSync,
  rmSync,
  statSync,
  writeFileSync,
  truncateSync,
  renameSync,
  copyFileSync,
} from 'fs';
import { open as fsOpen } from 'fs/promises';
import { randomUUID } from 'crypto';
import {
  registerFile,
  markUploading,
  unmarkUploading,
  type StoredFile,
} from '../store/fileStore.js';
import { getDevice, inferDeviceName } from '../store/deviceStore.js';
import { AUTH_PHONES_ROOM, RENDERER_ROOM, emitToRooms } from '../utils/socketRooms.js';
import { isAuthorizedLocalRequest } from '../security/localAccess.js';
import { resolveCookieDeviceId } from '../session.js';
import { logger } from '../logger.js';
import type { Server as SocketIOServer } from 'socket.io';

function resolveUploadAttribution(req: Request): { deviceId?: string; deviceName?: string } {
  const deviceId = resolveCookieDeviceId(req.headers.cookie);
  if (!deviceId) return {};
  const known = getDevice(deviceId);
  const uaHeader = req.headers['user-agent'];
  const ua = Array.isArray(uaHeader) ? uaHeader[0] : uaHeader;
  return {
    deviceId,
    deviceName: known?.name ?? inferDeviceName(ua),
  };
}

function emitFileReceived(io: SocketIOServer, stored: StoredFile): void {
  emitToRooms(io, RENDERER_ROOM, 'file:received', {
    id: stored.id,
    name: stored.name,
    size: stored.size,
    receivedAt: stored.receivedAt,
    diskPath: stored.diskPath,
    ...(stored.deviceId ? { deviceId: stored.deviceId } : {}),
    ...(stored.deviceName ? { deviceName: stored.deviceName } : {}),
  });
  emitToRooms(io, AUTH_PHONES_ROOM, 'file:received', {
    id: stored.id,
    name: stored.name,
    size: stored.size,
    receivedAt: stored.receivedAt,
  });
}

/** Where received files land on disk — configurable via env, defaults to ~/Downloads/DropLAN */
export let UPLOAD_DIR = process.env['DOWNLOAD_FOLDER'] ?? join(homedir(), 'Downloads', 'DropLAN');

const MAX_FILE_SIZE = 500 * 1024 * 1024 * 1024; // 500 GB
const UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const CHUNK_IDLE_TTL_MS = 30 * 60 * 1000;

interface ChunkSession {
  fileName: string;
  totalSize: number;
  receivedBytes: number;
  partPath: string;
  ownerDeviceId?: string;
  lastProgressAt: number;
  lastActivityAt: number;
}

function isChunkOwner(req: Request, session: ChunkSession): boolean {
  if (isAuthorizedLocalRequest(req) || !session.ownerDeviceId) return true;
  return resolveCookieDeviceId(req.headers.cookie) === session.ownerDeviceId;
}

const chunkSessions = new Map<string, ChunkSession>();
const requestInFlight = new WeakMap<Request, Set<string>>();
const requestUploadIds = new WeakMap<Request, string>();

function pruneIdleChunkSessions(now = Date.now()): void {
  for (const [id, sess] of chunkSessions) {
    if (now - sess.lastActivityAt > CHUNK_IDLE_TTL_MS) {
      try {
        if (existsSync(sess.partPath)) unlinkSync(sess.partPath);
      } catch {
        // Ignore cleanup failure
      }
      chunkSessions.delete(id);
    }
  }
}

function getTmpDir(): string {
  return join(UPLOAD_DIR, '.droplan-tmp');
}

/** Remove stale partial chunk files left behind by a previous crash/restart */
export function cleanupTempDir(): void {
  chunkSessions.clear();
  try {
    rmSync(getTmpDir(), { recursive: true, force: true });
  } catch {
    // Ignore if absent or locked
  }
}

function mapDiskError(err: Error & { code?: string }): { message: string; code: string } {
  const code = (err as NodeJS.ErrnoException).code ?? err.code ?? '';
  const messages: Record<string, string> = {
    LIMIT_FILE_SIZE: 'File is too large to upload',
    ENOSPC: 'Upload failed — disk is full on the host machine',
    EACCES: 'Upload failed — permission denied writing to download folder',
    EPERM: 'Upload failed — permission denied writing to download folder',
    EROFS: 'Upload failed — download folder is on a read-only volume',
  };
  if (messages[code]) return { message: messages[code], code };
  if (err.name === 'MulterError') return { message: `Upload failed — ${err.message}`, code };
  return { message: 'Upload failed — please try again', code };
}

function cleanupPaths(paths: Iterable<string>): void {
  for (const p of paths) {
    unmarkUploading(p);
    unlink(p, () => {});
  }
}

/** Update the active upload directory at runtime (called when user changes folder in settings) */
export function setUploadDir(newDir: string): void {
  UPLOAD_DIR = newDir;
  ensureUploadDir();
}

/** Ensure upload directory exists */
export function ensureUploadDir(): void {
  mkdirSync(UPLOAD_DIR, { recursive: true });
}

/**
 * Build a safe, human-readable filename for a given destination directory.
 *
 * Strategy (mirrors macOS Finder behaviour):
 *   1. Sanitise the original name (strip path separators & control chars)
 *   2. Use it as-is if the file does not already exist
 *   3. If it does exist, append ` (2)`, ` (3)` … before the extension
 *   4. Fall back to a UUID prefix only if the sanitised name is empty
 */
function sanitizeName(originalname: string): string {
  const safe = Array.from(originalname, (ch) =>
    ch.charCodeAt(0) < 32 || ch === '/' || ch === '\\' ? '_' : ch
  )
    .join('')
    .trim();
  if (!safe || safe === '.' || safe === '..') return randomUUID();
  return safe;
}

function uniqueFilename(dir: string, originalname: string): string {
  const base = sanitizeName(originalname);
  const lastDot = base.lastIndexOf('.');
  const stem = lastDot > 0 ? base.slice(0, lastDot) : base;
  const ext = lastDot > 0 ? base.slice(lastDot) : '';

  let candidate = base;
  let counter = 2;
  while (existsSync(join(dir, candidate))) {
    candidate = `${stem} (${counter})${ext}`;
    counter++;
  }

  return candidate;
}

/**
 * Create multer storage that streams directly to disk.
 * Filenames preserve the original name; duplicates get a " (2)" suffix.
 * Also calls markUploading() so the fs.watch watcher skips the partial write.
 */
function createStorage(): multer.StorageEngine {
  return multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, UPLOAD_DIR);
    },
    filename: (req, file, cb) => {
      const name = uniqueFilename(UPLOAD_DIR, file.originalname);
      const fullPath = join(UPLOAD_DIR, name);
      // Mark as in-progress BEFORE multer opens the write stream
      markUploading(fullPath);
      let paths = requestInFlight.get(req);
      if (!paths) {
        paths = new Set<string>();
        requestInFlight.set(req, paths);
      }
      paths.add(fullPath);
      cb(null, name);
    },
  });
}

/**
 * Middleware: track raw bytes received and emit upload:progress via Socket.IO.
 */
function trackProgress(
  io: SocketIOServer
): (req: Request, _res: Response, next: NextFunction) => void {
  return (req, _res, next) => {
    const totalStr = req.headers['content-length'];
    if (!totalStr) return next();
    const total = parseInt(totalStr, 10);
    if (!total || isNaN(total)) return next();

    const uploadId = randomUUID();
    requestUploadIds.set(req, uploadId);
    let received = 0;
    let filename = 'file';
    let headerParsed = false;
    let lastEmitAt = 0;

    emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:progress', {
      uploadId,
      filename,
      pct: 0,
      received: 0,
      total,
    });

    req.on('data', (chunk: Buffer) => {
      received += chunk.length;

      if (!headerParsed) {
        headerParsed = true;
        const header = chunk.toString('utf8', 0, Math.min(chunk.length, 512));
        const match = /filename="([^"]+)"/.exec(header);
        if (match?.[1]) {
          let decoded = match[1];
          try {
            decoded = decodeURIComponent(match[1]);
          } catch {
            decoded = match[1];
          }
          filename = sanitizeName(decoded);
        }
      }

      const now = Date.now();
      if (now - lastEmitAt >= 1000) {
        lastEmitAt = now;
        emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:progress', {
          uploadId,
          filename,
          pct: Math.min(99, Math.round((received / total) * 100)),
          received,
          total,
        });
      }
    });

    req.on('end', () => {
      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:progress', {
        uploadId,
        filename,
        pct: 100,
        received: total,
        total,
      });
    });

    next();
  };
}

/**
 * Create and return upload router
 * @param io - Socket.IO server instance for real-time notifications
 */
export function createUploadRouter(io: SocketIOServer): Router {
  const router = Router();
  const upload = multer({
    storage: createStorage(),
    limits: {
      fileSize: MAX_FILE_SIZE,
    },
  });

  /**
   * POST /api/upload
   * Accepts single or multiple files as multipart/form-data field "files".
   */
  router.post('/upload', trackProgress(io), (req: Request, res: Response, next: NextFunction) => {
    let aborted = false;

    const onClose = () => {
      if (!req.complete && !res.writableEnded) aborted = true;
    };
    req.on('close', onClose);

    upload.array('files', 50)(req, res, (err) => {
      req.off('close', onClose);

      const uploadedFiles = (req.files as Express.Multer.File[]) ?? [];
      const inFlight = requestInFlight.get(req);
      const uploadId = requestUploadIds.get(req);

      if (err || (aborted && uploadedFiles.length === 0)) {
        // Clean up any partial files and activeUploads markers for this failed request
        if (inFlight) {
          cleanupPaths(inFlight);
          requestInFlight.delete(req);
        }
        if (uploadedFiles.length > 0) {
          cleanupPaths(uploadedFiles.map((f) => f.path));
        }

        if (err) {
          next(err);
          return;
        }

        logger.warn('Upload aborted mid-transfer — cleaned up partial files');
        emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:error', {
          uploadId,
          message: 'Upload interrupted — connection was lost',
          code: 'ECONNABORTED',
        });
        return;
      }

      if (aborted && uploadedFiles.length > 0) {
        // iOS closes the request stream right after sending the last byte
        logger.info('req closed before response (iOS behaviour) — upload complete, continuing');
      }

      if (!uploadedFiles.length) {
        res.status(400).json({ error: 'No files received' });
        return;
      }

      requestInFlight.delete(req);

      const attribution = resolveUploadAttribution(req);
      const received = uploadedFiles.map((f) => {
        unmarkUploading(f.path);
        const stored = registerFile({
          name: f.originalname,
          size: f.size,
          diskPath: f.path,
          ...attribution,
        });

        logger.info(`File received: ${stored.name} (${stored.size} bytes) → ${f.path}`);

        emitFileReceived(io, stored);

        return {
          id: stored.id,
          name: stored.name,
          size: stored.size,
          receivedAt: stored.receivedAt,
        };
      });

      res.json({ uploaded: received });
    });
  });

  /**
   * GET /api/upload/chunk/:uploadId
   * Probe how many verified bytes exist for a resumable upload.
   */
  router.get('/upload/chunk/:uploadId', (req: Request, res: Response) => {
    const uploadId = req.params['uploadId'] ?? '';
    if (!UPLOAD_ID_RE.test(uploadId)) {
      res.status(400).json({ error: 'Invalid uploadId' });
      return;
    }

    const session = chunkSessions.get(uploadId);
    if (session && !isChunkOwner(req, session)) {
      res.status(403).json({ error: 'Forbidden — upload belongs to another device' });
      return;
    }
    if (!session || !existsSync(session.partPath)) {
      if (session) chunkSessions.delete(uploadId);
      res.json({ exists: false, receivedBytes: 0 });
      return;
    }

    const diskSize = statSync(session.partPath).size;
    const verified = Math.min(session.receivedBytes, diskSize);
    session.receivedBytes = verified;
    res.json({ exists: true, receivedBytes: verified });
  });

  /**
   * POST /api/upload/chunk
   * Stream a raw binary slice of a large file into .droplan-tmp/<uploadId>.part.
   */
  router.post('/upload/chunk', async (req: Request, res: Response) => {
    const uploadId = String(req.headers['x-upload-id'] ?? '');
    const rawName = String(req.headers['x-file-name'] ?? '');
    const totalSize = Number(req.headers['x-file-size']);
    const offset = Number(req.headers['x-chunk-offset']);
    const lenHeader = req.headers['content-length'];
    const expectedLen = lenHeader ? Number(lenHeader) : null;

    if (!UPLOAD_ID_RE.test(uploadId) || !rawName) {
      logger.warn(`Chunk rejected (bad headers): id=${uploadId}`);
      res.status(400).json({ error: 'Missing or invalid upload headers' });
      return;
    }

    let fileName: string;
    try {
      fileName = sanitizeName(decodeURIComponent(rawName));
    } catch {
      fileName = sanitizeName(rawName);
    }

    if (
      !Number.isFinite(totalSize) ||
      totalSize <= 0 ||
      totalSize > MAX_FILE_SIZE ||
      !Number.isFinite(offset) ||
      offset < 0 ||
      offset >= totalSize
    ) {
      logger.warn(
        `Chunk rejected (bad size/offset): ${fileName} size=${totalSize} offset=${offset}`
      );
      res.status(400).json({ error: 'Invalid file size or chunk offset' });
      return;
    }

    pruneIdleChunkSessions();
    let session = chunkSessions.get(uploadId);
    if (!session) {
      if (offset !== 0) {
        logger.warn(`Chunk 409 (session missing): ${fileName} offset=${offset}`);
        res.status(409).json({
          error: 'Upload session not found — restarting from 0',
          code: 'SESSION_NOT_FOUND',
          expectedOffset: 0,
        });
        return;
      }
      const tmpDir = getTmpDir();
      mkdirSync(tmpDir, { recursive: true });
      const partPath = join(tmpDir, `${uploadId}.part`);
      writeFileSync(partPath, '');
      session = {
        fileName,
        totalSize,
        receivedBytes: 0,
        partPath,
        ownerDeviceId: resolveCookieDeviceId(req.headers.cookie),
        lastProgressAt: 0,
        lastActivityAt: Date.now(),
      };
      chunkSessions.set(uploadId, session);
    } else {
      if (!isChunkOwner(req, session)) {
        res.status(403).json({ error: 'Forbidden — upload belongs to another device' });
        return;
      }
      session.lastActivityAt = Date.now();
      if (!existsSync(session.partPath)) {
        chunkSessions.delete(uploadId);
        logger.warn(`Chunk 409 (part missing): ${fileName}`);
        res.status(409).json({
          error: 'Temp file missing — restarting from 0',
          code: 'SESSION_NOT_FOUND',
          expectedOffset: 0,
        });
        return;
      }
      if (offset > session.receivedBytes) {
        logger.warn(
          `Chunk 409 (offset mismatch): ${fileName} got=${offset} expected=${session.receivedBytes}`
        );
        res.status(409).json({
          error: 'Chunk offset ahead of received bytes',
          code: 'OFFSET_MISMATCH',
          expectedOffset: session.receivedBytes,
        });
        return;
      }
    }

    let aborted = false;
    const onAborted = () => {
      aborted = true;
    };
    req.on('aborted', onAborted);

    let chunkBytes = 0;
    let fh: Awaited<ReturnType<typeof fsOpen>> | null = null;
    try {
      fh = await fsOpen(session.partPath, 'r+');
      for await (const raw of req) {
        if (aborted) break;
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
        if (buf.length === 0) continue;
        await fh.write(buf, 0, buf.length, offset + chunkBytes);
        chunkBytes += buf.length;

        const now = Date.now();
        if (now - session.lastProgressAt >= 1000) {
          session.lastProgressAt = now;
          const current = Math.min(session.totalSize, offset + chunkBytes);
          emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:progress', {
            uploadId,
            filename: session.fileName,
            pct: Math.min(99, Math.round((current / session.totalSize) * 100)),
            received: current,
            total: session.totalSize,
          });
        }
      }

      if (aborted || !req.complete || (expectedLen !== null && chunkBytes !== expectedLen)) {
        logger.warn(
          `Chunk incomplete (${session.fileName} offset=${offset}): got=${chunkBytes} expected=${expectedLen} complete=${req.complete} aborted=${aborted}`
        );
        if (!res.headersSent) {
          res
            .status(499)
            .json({ error: 'Chunk interrupted', receivedBytes: session.receivedBytes });
        }
        return;
      }

      session.receivedBytes = Math.min(session.totalSize, offset + chunkBytes);
      session.lastActivityAt = Date.now();
      const nowEnd = Date.now();
      if (nowEnd - session.lastProgressAt >= 1000) {
        session.lastProgressAt = nowEnd;
        const pct = Math.min(99, Math.round((session.receivedBytes / session.totalSize) * 100));
        emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:progress', {
          uploadId,
          filename: session.fileName,
          pct,
          received: session.receivedBytes,
          total: session.totalSize,
        });
      }
      res.json({ ok: true, receivedBytes: session.receivedBytes });
    } catch (err) {
      const mapped = mapDiskError(err as Error & { code?: string });
      logger.error(
        `Chunk upload error (${mapped.code || (err as Error).name}): ${(err as Error).message}`
      );
      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:error', {
        uploadId,
        message: mapped.message,
        code: mapped.code,
      });
      if (!res.headersSent) res.status(500).json({ error: mapped.message, code: mapped.code });
    } finally {
      req.off('aborted', onAborted);
      await fh?.close().catch(() => {});
    }
  });

  /**
   * POST /api/upload/complete
   * Finalize a chunked upload: verify size, move into UPLOAD_DIR, register & notify.
   */
  router.post('/upload/complete', (req: Request, res: Response) => {
    const { uploadId } = (req.body ?? {}) as { uploadId?: string };
    if (!uploadId || !UPLOAD_ID_RE.test(uploadId)) {
      res.status(400).json({ error: 'Invalid uploadId' });
      return;
    }

    const session = chunkSessions.get(uploadId);
    if (session && !isChunkOwner(req, session)) {
      res.status(403).json({ error: 'Forbidden — upload belongs to another device' });
      return;
    }
    if (!session || !existsSync(session.partPath)) {
      res.status(404).json({ error: 'Upload session not found' });
      return;
    }

    const diskSize = statSync(session.partPath).size;
    if (session.receivedBytes < session.totalSize || diskSize < session.totalSize) {
      res.status(409).json({
        error: 'File incomplete',
        receivedBytes: Math.min(session.receivedBytes, diskSize),
      });
      return;
    }

    try {
      if (diskSize > session.totalSize) {
        truncateSync(session.partPath, session.totalSize);
      }

      const finalName = uniqueFilename(UPLOAD_DIR, session.fileName);
      const destPath = join(UPLOAD_DIR, finalName);

      markUploading(destPath);
      try {
        try {
          renameSync(session.partPath, destPath);
        } catch (renameErr) {
          if ((renameErr as NodeJS.ErrnoException).code === 'EXDEV') {
            copyFileSync(session.partPath, destPath);
            unlinkSync(session.partPath);
          } else {
            throw renameErr;
          }
        }
      } finally {
        unmarkUploading(destPath);
      }

      chunkSessions.delete(uploadId);

      const attribution = resolveUploadAttribution(req);
      const stored = registerFile({
        name: finalName,
        size: session.totalSize,
        diskPath: destPath,
        ...attribution,
      });

      logger.info(`Chunked file received: ${stored.name} (${stored.size} bytes) → ${destPath}`);

      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:progress', {
        uploadId,
        filename: stored.name,
        pct: 100,
        received: stored.size,
        total: stored.size,
      });

      emitFileReceived(io, stored);

      res.json({
        uploaded: [
          {
            id: stored.id,
            name: stored.name,
            size: stored.size,
            receivedAt: stored.receivedAt,
          },
        ],
      });
    } catch (err) {
      const mapped = mapDiskError(err as Error & { code?: string });
      logger.error(`Finalize upload error: ${(err as Error).message}`);
      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:error', {
        uploadId,
        message: mapped.message,
        code: mapped.code,
      });
      res.status(500).json({ error: mapped.message, code: mapped.code });
    }
  });

  /**
   * DELETE /api/upload/chunk/:uploadId
   * Cancel & clean up a failed or cancelled chunked upload.
   */
  router.delete('/upload/chunk/:uploadId', (req: Request, res: Response) => {
    const uploadId = req.params['uploadId'] ?? '';
    if (!UPLOAD_ID_RE.test(uploadId)) {
      res.status(400).json({ error: 'Invalid uploadId' });
      return;
    }

    const session = chunkSessions.get(uploadId);
    if (session && !isChunkOwner(req, session)) {
      res.status(403).json({ error: 'Forbidden — upload belongs to another device' });
      return;
    }
    if (session) {
      try {
        if (existsSync(session.partPath)) unlinkSync(session.partPath);
      } catch {
        // Ignore cleanup failure
      }
      chunkSessions.delete(uploadId);
      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:progress', {
        uploadId,
        filename: session.fileName,
        pct: 100,
        received: session.totalSize,
        total: session.totalSize,
      });
    }
    res.json({ ok: true });
  });

  /**
   * Upload error handler — catches multer errors and disk/OS errors.
   */
  router.use(
    '/upload',
    (
      err: Error & { code?: string; field?: string },
      req: Request,
      res: Response,
      _next: NextFunction
    ) => {
      const { message: userMessage, code } = mapDiskError(err);
      const uploadId = requestUploadIds.get(req);

      logger.error(`Upload error (${code || err.name}): ${err.message}`);

      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:error', {
        uploadId,
        message: userMessage,
        code,
      });

      if (!res.headersSent) {
        res.status(500).json({ error: userMessage });
      }
    }
  );

  return router;
}
