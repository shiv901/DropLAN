/**
 * Upload route — receives files from browser clients and streams them to disk
 * POST /api/upload
 * GET  /api/upload/chunk/:uploadId
 * POST /api/upload/chunk
 * POST /api/upload/complete
 * DELETE /api/upload/chunk/:uploadId
 */

import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { join } from 'path';
import { homedir } from 'os';
import {
  mkdirSync,
  existsSync,
  unlinkSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
  truncateSync,
  renameSync,
  copyFileSync,
} from 'fs';
import { open as fsOpen } from 'fs/promises';
import { randomUUID } from 'crypto';
import { sanitizeFileName } from '@droplan/types';
import {
  registerFile,
  markUploading,
  unmarkUploading,
  type StoredFile,
} from '../store/fileStore.js';
import { getDevice, inferDeviceName } from '../store/deviceStore.js';
import { AUTH_PHONES_ROOM, RENDERER_ROOM, emitToRooms } from '../utils/socketRooms.js';
import { isAuthorizedLocalRequest, readRouteParam } from '../security/localAccess.js';
import {
  getAndroidRequestIdentity,
  getAuthenticatedRequestDeviceId,
} from '../middleware/requireAndroidBearer.js';
import { applyMacQuarantine } from '../utils/quarantine.js';
import {
  createSlidingRateLimiter,
  UPLOAD_INIT_RATE_LIMIT_MAX,
  UPLOAD_INIT_RATE_LIMIT_WINDOW_MS,
} from '../utils/rateLimit.js';
import { logger } from '../logger.js';
import type { Server as SocketIOServer } from 'socket.io';

/** Named upload bounds & quota constants */
export const MAX_FILE_SIZE = 500 * 1024 * 1024 * 1024; // 500 GiB
export const MAX_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MiB per chunk request
export const DISK_SAFETY_MARGIN_MIN_BYTES = 1024 * 1024 * 1024; // 1 GiB
export const DISK_SAFETY_MARGIN_RATIO = 0.05; // 5% of volume capacity
export const MAX_CONCURRENT_CHUNK_SESSIONS_PER_DEVICE = 8;
export const MAX_PENDING_BYTES_PER_DEVICE = 64 * 1024 * 1024 * 1024; // 64 GiB
export const MAX_CHUNK_SESSIONS_TOTAL = 32;
export const CHUNK_IDLE_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const CHUNK_SWEEP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
export const INSUFFICIENT_STORAGE_MESSAGE = 'Not enough free space on the Mac';

export interface StatfsLike {
  bavail: number | bigint;
  blocks: number | bigint;
  bsize: number | bigint;
}

export interface UploadRouterOptions {
  statfs?: (path: string) => StatfsLike;
  now?: () => number;
  quarantineFn?: (filePath: string) => Promise<boolean>;
  sweepIntervalMs?: number;
}

function resolveUploadAttribution(
  req: Request,
  now = Date.now()
): { deviceId?: string; deviceName?: string } {
  const deviceId = getAuthenticatedRequestDeviceId(req, now);
  if (!deviceId) return {};
  const known = getDevice(deviceId);
  const androidIdentity = getAndroidRequestIdentity(req);
  const uaHeader = req.headers['user-agent'];
  const ua = Array.isArray(uaHeader) ? uaHeader[0] : uaHeader;
  return {
    deviceId,
    deviceName: known?.name ?? androidIdentity?.name ?? inferDeviceName(ua),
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

const UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const NON_NEGATIVE_INT_RE = /^\d+$/;

interface ChunkSession {
  fileName: string;
  totalSize: number;
  receivedBytes: number;
  partPath: string;
  ownerDeviceId?: string;
  lastProgressAt: number;
  lastActivityAt: number;
}

interface CompletedChunkRecord {
  ownerDeviceId?: string;
  completedAtMs: number;
  uploaded: {
    id: string;
    name: string;
    size: number;
    receivedAt: string;
  };
}

const MAX_COMPLETED_CHUNK_CACHE = 256;

function isChunkOwner(
  req: Request,
  session: { ownerDeviceId?: string },
  now = Date.now()
): boolean {
  if (isAuthorizedLocalRequest(req) || !session.ownerDeviceId) return true;
  return getAuthenticatedRequestDeviceId(req, now) === session.ownerDeviceId;
}

const chunkSessions = new Map<string, ChunkSession>();
const completedChunkUploads = new Map<string, CompletedChunkRecord>();
const requestInFlight = new WeakMap<Request, Set<string>>();
const requestUploadIds = new WeakMap<Request, string>();

/** Sum reserved un-written bytes across active chunk sessions. */
export function getTotalReservedChunkBytes(excludingUploadId?: string): number {
  let total = 0;
  for (const [id, sess] of chunkSessions) {
    if (id === excludingUploadId) continue;
    total += Math.max(0, sess.totalSize - sess.receivedBytes);
  }
  return total;
}

/** Prune abandoned chunk sessions past CHUNK_IDLE_TTL_MS and unlink their temp files. */
export function pruneIdleChunkSessions(now = Date.now()): void {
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
  for (const [id, completed] of completedChunkUploads) {
    if (now - completed.completedAtMs > CHUNK_IDLE_TTL_MS) {
      completedChunkUploads.delete(id);
    }
  }
}

function recordCompletedChunkUpload(uploadId: string, record: CompletedChunkRecord): void {
  if (completedChunkUploads.has(uploadId)) {
    completedChunkUploads.delete(uploadId);
  }
  while (completedChunkUploads.size >= MAX_COMPLETED_CHUNK_CACHE) {
    const oldestKey = completedChunkUploads.keys().next().value;
    if (!oldestKey) break;
    completedChunkUploads.delete(oldestKey);
  }
  completedChunkUploads.set(uploadId, record);
}

function getTmpDir(): string {
  return join(UPLOAD_DIR, '.droplan-tmp');
}

/** Remove stale partial chunk files left behind by a previous crash/restart */
export function cleanupTempDir(): void {
  chunkSessions.clear();
  completedChunkUploads.clear();
  try {
    rmSync(getTmpDir(), { recursive: true, force: true });
  } catch {
    // Ignore if absent or locked
  }
}

function mapDiskError(err: Error & { code?: string }): {
  status: number;
  message: string;
  code: string;
} {
  const code = (err as NodeJS.ErrnoException).code ?? err.code ?? '';
  if (code === 'ENOSPC') {
    return { status: 507, message: INSUFFICIENT_STORAGE_MESSAGE, code: 'INSUFFICIENT_STORAGE' };
  }
  if (code === 'LIMIT_FILE_SIZE') {
    return { status: 413, message: 'File is too large to upload', code: 'LIMIT_FILE_SIZE' };
  }
  const messages: Record<string, string> = {
    EACCES: 'Upload failed — permission denied writing to download folder',
    EPERM: 'Upload failed — permission denied writing to download folder',
    EROFS: 'Upload failed — download folder is on a read-only volume',
  };
  if (messages[code]) return { status: 500, message: messages[code], code };
  if (err.name === 'MulterError') {
    return { status: 400, message: `Upload failed — ${err.message}`, code };
  }
  return { status: 500, message: 'Upload failed — please try again', code };
}

function cleanupPaths(paths: Iterable<string>): void {
  for (const p of paths) {
    unmarkUploading(p);
    try {
      if (existsSync(p)) unlinkSync(p);
    } catch {
      // Ignore cleanup errors on partial files
    }
  }
}

function checkFreeDiskSpace(
  statfsFn: (path: string) => StatfsLike,
  neededBytes: number,
  excludingUploadId?: string
): { ok: true } | { ok: false; available: number; required: number } {
  ensureUploadDir();
  const stats = statfsFn(UPLOAD_DIR);
  const blockSize = Number(stats.bsize);
  const freeBytes = Number(stats.bavail) * blockSize;
  const capacityBytes = Number(stats.blocks) * blockSize;
  const safetyMargin = Math.max(
    DISK_SAFETY_MARGIN_MIN_BYTES,
    Math.ceil(capacityBytes * DISK_SAFETY_MARGIN_RATIO)
  );
  const reservedBytes = getTotalReservedChunkBytes(excludingUploadId);
  const required = neededBytes + safetyMargin + reservedBytes;
  if (!Number.isFinite(freeBytes) || freeBytes < required) {
    return { ok: false, available: freeBytes, required };
  }
  return { ok: true };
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

function sanitizeName(originalname: string): string {
  return sanitizeFileName(originalname, randomUUID());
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
 * Filenames preserve the sanitized original name; duplicates get a " (2)" suffix.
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
  io: SocketIOServer,
  nowFn: () => number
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
          let decoded: string;
          try {
            decoded = decodeURIComponent(match[1]);
          } catch {
            decoded = match[1];
          }
          filename = sanitizeName(decoded);
        }
      }

      const now = nowFn();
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
 * Create and return upload router with injectable disk statfs, clock, and quarantine helpers.
 */
export function createUploadRouter(io: SocketIOServer, options: UploadRouterOptions = {}): Router {
  const router = Router();
  const statfsFn = options.statfs ?? ((p: string) => statfsSync(p));
  const nowFn = options.now ?? (() => Date.now());
  const quarantineFn = options.quarantineFn ?? ((p: string) => applyMacQuarantine(p));
  const uploadInitLimiter = createSlidingRateLimiter({
    maxRequests: UPLOAD_INIT_RATE_LIMIT_MAX,
    windowMs: UPLOAD_INIT_RATE_LIMIT_WINDOW_MS,
    now: nowFn,
  });

  const sweepTimer = setInterval(
    () => pruneIdleChunkSessions(nowFn()),
    options.sweepIntervalMs ?? CHUNK_SWEEP_INTERVAL_MS
  );
  sweepTimer.unref?.();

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
  router.post(
    '/upload',
    (req: Request, res: Response, next: NextFunction) => {
      const now = nowFn();
      pruneIdleChunkSessions(now);
      if (!isAuthorizedLocalRequest(req)) {
        const callerDeviceId = getAuthenticatedRequestDeviceId(req, now) ?? 'unknown';
        const rate = uploadInitLimiter.consume(callerDeviceId, now);
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSec));
          res.status(429).json({
            error: 'Too many uploads started — try again shortly',
            retryAfter: rate.retryAfterSec,
          });
          return;
        }
      }
      const contentLenHeader = req.headers['content-length'];
      if (contentLenHeader !== undefined) {
        const lenStr = Array.isArray(contentLenHeader) ? contentLenHeader[0] : contentLenHeader;
        const declaredLen =
          lenStr && NON_NEGATIVE_INT_RE.test(lenStr.trim()) ? Number(lenStr) : NaN;
        if (Number.isFinite(declaredLen) && declaredLen > 0) {
          try {
            const spaceCheck = checkFreeDiskSpace(statfsFn, declaredLen);
            if (!spaceCheck.ok) {
              res.status(507).json({
                error: INSUFFICIENT_STORAGE_MESSAGE,
                code: 'INSUFFICIENT_STORAGE',
              });
              return;
            }
          } catch {
            // Fall back to runtime write/ENOSPC check if statfs throws unexpectedly
          }
        }
      }
      next();
    },
    trackProgress(io, nowFn),
    (req: Request, res: Response, next: NextFunction) => {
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
          logger.info('req closed before response (iOS behaviour) — upload complete, continuing');
        }

        if (!uploadedFiles.length) {
          res.status(400).json({ error: 'No files received' });
          return;
        }

        requestInFlight.delete(req);

        void (async () => {
          const attribution = resolveUploadAttribution(req);
          const received = [];
          for (const f of uploadedFiles) {
            try {
              await quarantineFn(f.path);
              const safeDisplayName = sanitizeName(f.originalname);
              const stored = registerFile({
                name: safeDisplayName,
                size: f.size,
                diskPath: f.path,
                ...attribution,
              });

              logger.info(`File received: ${stored.name} (${stored.size} bytes) → ${f.path}`);
              emitFileReceived(io, stored);

              received.push({
                id: stored.id,
                name: stored.name,
                size: stored.size,
                receivedAt: stored.receivedAt,
              });
            } finally {
              unmarkUploading(f.path);
            }
          }

          res.json({ uploaded: received });
        })();
      });
    }
  );

  /**
   * GET /api/upload/chunk/:uploadId
   * Probe how many verified bytes exist for a resumable upload.
   */
  router.get('/upload/chunk/:uploadId', (req: Request, res: Response) => {
    const uploadId = readRouteParam(req.params['uploadId']);
    if (!UPLOAD_ID_RE.test(uploadId)) {
      res.status(400).json({ error: 'Invalid uploadId' });
      return;
    }

    pruneIdleChunkSessions(nowFn());
    const session = chunkSessions.get(uploadId);
    if (session && !isChunkOwner(req, session)) {
      res.status(403).json({ error: 'Forbidden — upload belongs to another device' });
      return;
    }
    if (!session || !existsSync(session.partPath)) {
      if (session) chunkSessions.delete(uploadId);
      const completed = completedChunkUploads.get(uploadId);
      if (completed) {
        if (!isChunkOwner(req, completed, nowFn())) {
          res.status(403).json({ error: 'Forbidden — upload belongs to another device' });
          return;
        }
        res.json({
          exists: false,
          receivedBytes: completed.uploaded.size,
          completed: true,
          uploaded: completed.uploaded,
        });
        return;
      }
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
   * Stream a bounded binary slice into .droplan-tmp/<uploadId>.part.
   */
  router.post('/upload/chunk', async (req: Request, res: Response) => {
    const uploadId = String(req.headers['x-upload-id'] ?? '');
    const rawName = String(req.headers['x-file-name'] ?? '');
    const rawSizeStr = String(req.headers['x-file-size'] ?? '').trim();
    const rawOffsetStr = String(req.headers['x-chunk-offset'] ?? '').trim();
    const lenHeader = req.headers['content-length'];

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

    const totalSize = NON_NEGATIVE_INT_RE.test(rawSizeStr) ? Number(rawSizeStr) : NaN;
    const offset = NON_NEGATIVE_INT_RE.test(rawOffsetStr) ? Number(rawOffsetStr) : NaN;

    const validBounds =
      Number.isSafeInteger(totalSize) &&
      totalSize >= 0 &&
      totalSize <= MAX_FILE_SIZE &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      (totalSize === 0 ? offset === 0 : offset < totalSize);

    if (!validBounds) {
      logger.warn(
        `Chunk rejected (bad size/offset): ${fileName} size=${rawSizeStr} offset=${rawOffsetStr}`
      );
      res.status(400).json({ error: 'Invalid file size or chunk offset' });
      return;
    }

    const remainingInFile = totalSize - offset;
    const requestCap = Math.min(remainingInFile, MAX_CHUNK_BYTES);

    let expectedLen: number | null = null;
    if (lenHeader !== undefined) {
      const lenStr = String(lenHeader).trim();
      expectedLen = NON_NEGATIVE_INT_RE.test(lenStr) ? Number(lenStr) : NaN;
      if (!Number.isSafeInteger(expectedLen) || expectedLen < 0) {
        res.status(400).json({ error: 'Invalid Content-Length header' });
        return;
      }
    }

    pruneIdleChunkSessions(nowFn());
    let session = chunkSessions.get(uploadId);
    if (!session) {
      if (offset !== 0) {
        logger.warn(`Chunk 409 (session missing): ${fileName} offset=${offset}`);
        res.status(409).json({
          error: 'Upload session expired or not found — retry from the start',
          code: 'SESSION_NOT_FOUND',
          expectedOffset: 0,
        });
        return;
      }

      if (expectedLen !== null && expectedLen > requestCap) {
        res.status(413).json({
          error: 'Chunk exceeds declared file size or 16 MiB chunk limit',
          code: 'CHUNK_TOO_LARGE',
        });
        req.destroy();
        return;
      }

      if (chunkSessions.size >= MAX_CHUNK_SESSIONS_TOTAL) {
        res.status(429).json({
          error: 'Too many active uploads on Mac — try again shortly',
          code: 'TOO_MANY_UPLOADS',
        });
        return;
      }

      const callerDeviceId = getAuthenticatedRequestDeviceId(req, nowFn());
      if (!isAuthorizedLocalRequest(req)) {
        const rate = uploadInitLimiter.consume(callerDeviceId ?? 'unknown', nowFn());
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSec));
          res.status(429).json({
            error: 'Too many uploads started — try again shortly',
            retryAfter: rate.retryAfterSec,
          });
          return;
        }
      }
      if (callerDeviceId) {
        let devCount = 0;
        let devPendingBytes = 0;
        for (const existing of chunkSessions.values()) {
          if (existing.ownerDeviceId === callerDeviceId) {
            devCount += 1;
            devPendingBytes += existing.totalSize;
          }
        }
        if (devCount >= MAX_CONCURRENT_CHUNK_SESSIONS_PER_DEVICE) {
          res.status(429).json({
            error: `Too many concurrent uploads (max ${MAX_CONCURRENT_CHUNK_SESSIONS_PER_DEVICE} per device)`,
            code: 'DEVICE_UPLOAD_QUOTA',
          });
          return;
        }
        if (devPendingBytes + totalSize > MAX_PENDING_BYTES_PER_DEVICE) {
          res.status(429).json({
            error: 'Pending upload size limit reached for this device (64 GiB max)',
            code: 'DEVICE_UPLOAD_QUOTA',
          });
          return;
        }
      }

      try {
        const spaceCheck = checkFreeDiskSpace(statfsFn, totalSize);
        if (!spaceCheck.ok) {
          res.status(507).json({
            error: INSUFFICIENT_STORAGE_MESSAGE,
            code: 'INSUFFICIENT_STORAGE',
          });
          return;
        }
      } catch {
        // Proceed if statfs unavailable; write handler still catches ENOSPC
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
        ownerDeviceId: callerDeviceId,
        lastProgressAt: 0,
        lastActivityAt: nowFn(),
      };
      chunkSessions.set(uploadId, session);
    } else {
      if (!isChunkOwner(req, session)) {
        res.status(403).json({ error: 'Forbidden — upload belongs to another device' });
        return;
      }
      if (session.totalSize !== totalSize) {
        res.status(400).json({ error: 'Declared file size does not match upload session' });
        return;
      }
      session.lastActivityAt = nowFn();
      if (!existsSync(session.partPath)) {
        chunkSessions.delete(uploadId);
        logger.warn(`Chunk 409 (part missing): ${fileName}`);
        res.status(409).json({
          error: 'Upload session expired or not found — retry from the start',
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
      if (expectedLen !== null && expectedLen > requestCap) {
        res.status(413).json({
          error: 'Chunk exceeds declared file size or 16 MiB chunk limit',
          code: 'CHUNK_TOO_LARGE',
        });
        req.destroy();
        return;
      }
    }

    const priorReceivedBytes = session.receivedBytes;
    let aborted = false;
    let limitExceeded = false;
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

        if (chunkBytes + buf.length > requestCap) {
          limitExceeded = true;
          break;
        }

        await fh.write(buf, 0, buf.length, offset + chunkBytes);
        chunkBytes += buf.length;

        const now = nowFn();
        if (now - session.lastProgressAt >= 1000) {
          session.lastProgressAt = now;
          const current = Math.min(session.totalSize, offset + chunkBytes);
          emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:progress', {
            uploadId,
            filename: session.fileName,
            pct:
              session.totalSize === 0
                ? 99
                : Math.min(99, Math.round((current / session.totalSize) * 100)),
            received: current,
            total: session.totalSize,
          });
        }
      }

      if (limitExceeded) {
        // Restore prior verified bytes cleanly without deleting earlier valid chunks
        if (offset + chunkBytes > priorReceivedBytes) {
          await fh.truncate(priorReceivedBytes).catch(() => {});
        }
        session.receivedBytes = priorReceivedBytes;
        req.destroy();
        if (!res.headersSent) {
          res.status(413).json({
            error: 'Chunk exceeds declared file size or 16 MiB chunk limit',
            code: 'CHUNK_TOO_LARGE',
          });
        }
        return;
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
      session.lastActivityAt = nowFn();
      const nowEnd = nowFn();
      if (nowEnd - session.lastProgressAt >= 1000) {
        session.lastProgressAt = nowEnd;
        const pct =
          session.totalSize === 0
            ? 99
            : Math.min(99, Math.round((session.receivedBytes / session.totalSize) * 100));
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
      if (mapped.status === 507) {
        // Release session & clean up temp file on ENOSPC so user can free disk space and retry from start
        try {
          if (existsSync(session.partPath)) unlinkSync(session.partPath);
        } catch {
          /* ignore */
        }
        chunkSessions.delete(uploadId);
      }
      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:error', {
        uploadId,
        message: mapped.message,
        code: mapped.code,
      });
      if (!res.headersSent) {
        res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
      }
    } finally {
      req.off('aborted', onAborted);
      await fh?.close().catch(() => {});
    }
  });

  /**
   * POST /api/upload/complete
   * Finalize a chunked upload: verify size, move into UPLOAD_DIR, quarantine on macOS, register & notify.
   */
  router.post('/upload/complete', async (req: Request, res: Response) => {
    const { uploadId } = (req.body ?? {}) as { uploadId?: string };
    if (!uploadId || !UPLOAD_ID_RE.test(uploadId)) {
      res.status(400).json({ error: 'Invalid uploadId' });
      return;
    }

    pruneIdleChunkSessions(nowFn());
    const session = chunkSessions.get(uploadId);
    if (session && !isChunkOwner(req, session)) {
      res.status(403).json({ error: 'Forbidden — upload belongs to another device' });
      return;
    }
    if (!session || !existsSync(session.partPath)) {
      if (session) chunkSessions.delete(uploadId);
      const completed = completedChunkUploads.get(uploadId);
      if (completed) {
        if (!isChunkOwner(req, completed, nowFn())) {
          res.status(403).json({ error: 'Forbidden — upload belongs to another device' });
          return;
        }
        res.json({ uploaded: [completed.uploaded] });
        return;
      }
      res.status(404).json({
        error: 'Upload session expired or not found — retry from the start',
        code: 'SESSION_NOT_FOUND',
      });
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

      let stored;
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

        chunkSessions.delete(uploadId);
        await quarantineFn(destPath);

        const attribution = resolveUploadAttribution(req);
        stored = registerFile({
          name: finalName,
          size: session.totalSize,
          diskPath: destPath,
          ...attribution,
        });
      } finally {
        unmarkUploading(destPath);
      }

      logger.info(`Chunked file received: ${stored.name} (${stored.size} bytes) → ${destPath}`);

      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:progress', {
        uploadId,
        filename: stored.name,
        pct: 100,
        received: stored.size,
        total: stored.size,
      });

      emitFileReceived(io, stored);

      const summary = {
        id: stored.id,
        name: stored.name,
        size: stored.size,
        receivedAt: stored.receivedAt,
      };
      recordCompletedChunkUpload(uploadId, {
        ownerDeviceId: session.ownerDeviceId,
        completedAtMs: nowFn(),
        uploaded: summary,
      });

      res.json({
        uploaded: [summary],
      });
    } catch (err) {
      const mapped = mapDiskError(err as Error & { code?: string });
      logger.error(`Finalize upload error: ${(err as Error).message}`);
      try {
        if (existsSync(session.partPath)) unlinkSync(session.partPath);
      } catch {
        /* ignore */
      }
      chunkSessions.delete(uploadId);
      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:error', {
        uploadId,
        message: mapped.message,
        code: mapped.code,
      });
      res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
    }
  });

  /**
   * DELETE /api/upload/chunk/:uploadId
   * Cancel & clean up a failed or cancelled chunked upload.
   */
  router.delete('/upload/chunk/:uploadId', (req: Request, res: Response) => {
    const uploadId = readRouteParam(req.params['uploadId']);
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
   * Upload error handler — catches multer errors and disk/OS errors, cleaning any partial files.
   */
  router.use(
    '/upload',
    (
      err: Error & { code?: string; field?: string },
      req: Request,
      res: Response,
      _next: NextFunction
    ) => {
      const inFlight = requestInFlight.get(req);
      if (inFlight) {
        cleanupPaths(inFlight);
        requestInFlight.delete(req);
      }

      const { status, message: userMessage, code } = mapDiskError(err);
      const uploadId = requestUploadIds.get(req);

      logger.error(`Upload error (${code || err.name}): ${err.message}`);

      emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'upload:error', {
        uploadId,
        message: userMessage,
        code,
      });

      res.status(status).json({ error: userMessage, code });
    }
  );

  return router;
}
