import express, { type Express, type Request, type Response } from 'express';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'http';
import { hostname as osHostname } from 'os';
import { Server as SocketIOServer } from 'socket.io';
import { join, dirname } from 'path';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { Bonjour } from 'bonjour-service';
import type { SessionExpiredEvent } from '@droplan/types';
import { config } from './config.js';
import { logger } from './logger.js';
import {
  createUploadRouter,
  ensureUploadDir,
  cleanupTempDir,
  UPLOAD_DIR,
  setUploadDir,
  type UploadRouterOptions,
} from './routes/upload.js';
import { seedFromDisk, watchUploadDir, changeWatchDir } from './store/fileStore.js';
import { createFilesRouter } from './routes/files.js';
import { createInfoRouter } from './routes/info.js';
import { createPushRouter } from './routes/push.js';
import { createMessagesRouter } from './routes/messages.js';
import { getAppVersion } from './version.js';
import {
  SESSION_COOKIE_MAX_AGE_SEC,
  getPinLength,
  getSessionCode,
  rotateSessionPin,
  isApprovalRequired,
  setRequireApproval,
  isDeviceApproved,
  unapproveDevice,
  isBlockedClient,
  blockClient,
  isValidCode,
  createSession,
  getSessionFromCookie,
  isValidSession,
  isPendingSession,
  getSessionDeviceId,
  getDeviceIdFromCookie,
  signDeviceId,
  revokeSessionsForDevice,
  normalizeSourceKey,
  checkAuthRateLimit,
  recordAuthFailure,
  resetAuthFailures,
  mintQrToken,
  consumeQrToken,
  createPendingApprovalRequest,
  listActivePendingRequests,
  getPendingRequestById,
  getPendingRequestBySessionToken,
  approvePendingRequestById,
  denyPendingRequestById,
  blockPendingRequestById,
  cancelPendingRequestBySessionToken,
  consumeApprovedPollHandover,
  prunePendingRequests,
  toPublicPendingRequest,
} from './session.js';
import { createRequireAuth } from './middleware/requireAuth.js';
import {
  getConfiguredLocalSecret,
  isLocalhost,
  isValidLocalSecret,
  LOCAL_SECRET_HEADER,
  normalizeDevOrigin,
  readRouteParam,
  requireLocalAdmin,
  validateHostHeader,
  validateOrigin,
} from './security/localAccess.js';
import { getCspHeaderForFile } from './security/csp.js';
import { AUTH_PHONES_ROOM, RENDERER_ROOM, emitToRooms } from './utils/socketRooms.js';
import {
  registerDevice,
  removeDeviceBySocket,
  listDevices,
  getDeviceCount,
  getDevice,
  getDeviceSockets,
  inferDetailedDeviceName,
} from './store/deviceStore.js';

export const MAX_UNAUTH_SOCKETS_PER_SOURCE = 5;
export const MAX_UNAUTH_SOCKETS_TOTAL = 20;
export const UNAUTH_SOCKET_TIMEOUT_MS = 10_000;
export const SOCKET_MAX_HTTP_BUFFER_BYTES = 100 * 1024; // 100 KB

export interface ServerOptions {
  uploadOptions?: UploadRouterOptions;
  now?: () => number;
  getClientAddress?: (req: IncomingMessage) => string | undefined;
}

const serverDir =
  typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));

function resolveClientAddress(
  req: IncomingMessage & { ip?: string; socket?: IncomingMessage['socket'] },
  resolver?: (req: IncomingMessage) => string | undefined
): string | undefined {
  return resolver
    ? (resolver(req) ?? req.ip ?? req.socket?.remoteAddress)
    : (req.ip ?? req.socket?.remoteAddress);
}

/** Set an HttpOnly session cookie (24h Max-Age matching server TTL) + HMAC-signed device ID cookie */
function setSessionCookies(res: Response, sessionToken: string, deviceId: string): void {
  res.setHeader('Set-Cookie', [
    `droplan_sess=${sessionToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_COOKIE_MAX_AGE_SEC}`,
    `droplan_device=${signDeviceId(deviceId)}; SameSite=Lax; Path=/; Max-Age=31536000`,
  ]);
}

function clearSessionCookie(res: Response): void {
  res.setHeader('Set-Cookie', 'droplan_sess=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
}

function getServerExpectedPort(httpServer?: HttpServer): number {
  const addr = typeof httpServer?.address === 'function' ? httpServer.address() : null;
  if (addr && typeof addr === 'object' && typeof addr.port === 'number' && addr.port > 0) {
    return addr.port;
  }
  return config.server.port;
}

function applyBaselineSecurityHeaders(res: {
  setHeader: (name: string, value: string) => void;
}): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

function sendHtmlWithSecurity(res: Response, filePath: string, statusCode = 200): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', getCspHeaderForFile(filePath));
  res.status(statusCode).sendFile(filePath);
}

/**
 * Shared HTTP Host & Origin enforcement for both Express and Engine.IO polling.
 * Returns true if the request may continue (after writing any terminal 421/403/204 response).
 */
function applyHostAndOriginGuard(
  req: IncomingMessage & { ip?: string; socket?: IncomingMessage['socket'] },
  res: {
    statusCode: number;
    setHeader: (name: string, value: string) => void;
    end: (chunk?: string) => void;
  },
  expectedPort: number,
  allowedMethods: string,
  getClientAddress?: (req: IncomingMessage) => string | undefined
): boolean {
  const mdnsHost = osHostname();
  const hostCheck = validateHostHeader(req.headers.host, {
    expectedPort,
    mdnsHostname: mdnsHost,
  });
  if (!hostCheck.valid) {
    res.statusCode = 421;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Misdirected Request' }));
    return false;
  }

  const remoteIp = resolveClientAddress(req, getClientAddress);
  const originCheck = validateOrigin({
    origin: req.headers.origin,
    hostHeader: req.headers.host,
    remoteIp,
    expectedPort,
    mdnsHostname: mdnsHost,
    devOrigin: normalizeDevOrigin(process.env['VITE_DEV_SERVER_URL']),
  });

  if (req.method === 'OPTIONS') {
    if (!req.headers.origin || !originCheck.allowedForNonGet) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Forbidden' }));
      return false;
    }
    if (originCheck.corsOrigin !== null) {
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Origin', originCheck.corsOrigin);
      res.setHeader('Access-Control-Allow-Methods', allowedMethods);
      res.setHeader('Access-Control-Allow-Headers', `Content-Type, ${LOCAL_SECRET_HEADER}`);
    }
    res.statusCode = 204;
    res.end();
    return false;
  }

  const isSafeMethod = req.method === 'GET' || req.method === 'HEAD';
  if (req.headers.origin && !isSafeMethod && !originCheck.allowedForNonGet) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Forbidden' }));
    return false;
  }

  if (originCheck.corsOrigin !== null) {
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Origin', originCheck.corsOrigin);
    res.setHeader('Access-Control-Allow-Methods', allowedMethods);
    res.setHeader('Access-Control-Allow-Headers', `Content-Type, ${LOCAL_SECRET_HEADER}`);
  }

  return true;
}

/**
 * Initialize Express server with all routes and Socket.IO
 */
export function createApp(
  io: SocketIOServer,
  httpServer: HttpServer,
  options?: ServerOptions
): Express {
  const app = express();
  const nowFn = options?.now ?? (() => Date.now());
  const requireAuth = createRequireAuth(nowFn);

  if (!getConfiguredLocalSecret()) {
    logger.warn(
      'DROPLAN_LOCAL_SECRET is not configured — failing closed for local admin routes and renderer sockets'
    );
  }

  // Ensure upload directory exists, clean stale temp chunks, seed from disk, then watch
  ensureUploadDir();
  cleanupTempDir();
  seedFromDisk(UPLOAD_DIR);
  watchUploadDir(UPLOAD_DIR, io); // live-sync Finder/AirDrop drops without restart

  // Body parsing
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Baseline security headers, Cache-Control on API routes, Host header allowlist + Origin guard
  app.use((req: Request, res: Response, next) => {
    applyBaselineSecurityHeaders(res);
    res.setHeader('Accept-Ranges', 'bytes');
    if (req.path.startsWith('/api/') || req.path === '/api') {
      res.setHeader('Cache-Control', 'no-store');
    }
    if (
      !applyHostAndOriginGuard(
        req,
        res,
        getServerExpectedPort(httpServer),
        'GET, POST, PUT, DELETE, PATCH, OPTIONS',
        options?.getClientAddress
      )
    ) {
      return;
    }
    next();
  });

  const emitExpiredPending = (now: number) => {
    const expired = prunePendingRequests(now);
    for (const reqItem of expired) {
      emitToRooms(io, RENDERER_ROOM, 'device:pending:resolved', {
        id: reqItem.id,
        status: 'expired',
      });
    }
  };

  // ── Minimal unauthenticated endpoints ────────────────────────────────────

  // Health check — minimal body for readiness probes
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok' });
  });

  // Session code — localhost + valid per-launch secret only
  app.get('/api/session-code', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    res.json({ code: getSessionCode() });
  });

  // Auth UI config — tells auth page whether PIN is 4 or 6 digits
  app.get('/api/auth/config', (_req: Request, res: Response) => {
    res.json({ pinLength: getPinLength() });
  });

  // PIN authentication — phone submits PIN code (per-source + global brute-force protection)
  app.post('/api/auth', (req: Request, res: Response) => {
    const now = nowFn();
    emitExpiredPending(now);
    const sourceIp = resolveClientAddress(req, options?.getClientAddress);

    const limit = checkAuthRateLimit(sourceIp, now);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({
        error: `Too many attempts — try again in ${limit.retryAfterSec}s`,
        retryAfter: limit.retryAfterSec,
      });
      return;
    }

    const { code } = (req.body ?? {}) as { code?: unknown };
    if (typeof code !== 'string' || !code || !isValidCode(code)) {
      const outcome = recordAuthFailure(sourceIp, now);
      if (outcome.pinRotated) {
        emitToRooms(io, RENDERER_ROOM, 'session:pin-changed', { reason: 'brute_force' });
      }
      if (outcome.globalLockedOut && outcome.retryAfterSec) {
        res.setHeader('Retry-After', String(outcome.retryAfterSec));
        res.status(429).json({
          error: `Too many attempts — try again in ${outcome.retryAfterSec}s`,
          retryAfter: outcome.retryAfterSec,
        });
        return;
      }
      res.status(401).json({ error: 'Invalid code' });
      return;
    }

    resetAuthFailures(sourceIp);
    const deviceId = getDeviceIdFromCookie(req.headers.cookie) ?? randomUUID();

    if (isBlockedClient(deviceId, sourceIp)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    if (isApprovalRequired() && !isDeviceApproved(deviceId)) {
      const uaHeader = req.headers['user-agent'];
      const ua = Array.isArray(uaHeader) ? uaHeader[0] : uaHeader;
      const pending = createPendingApprovalRequest({
        deviceId,
        deviceName: inferDetailedDeviceName(ua),
        sourceIp: normalizeSourceKey(sourceIp),
        now,
      });
      if (!pending.ok) {
        res.setHeader('Retry-After', String(pending.retryAfterSec));
        res.status(429).json({
          error:
            pending.code === 'TOO_MANY_PENDING'
              ? 'Too many devices waiting for approval — try again shortly'
              : `Please wait ${pending.retryAfterSec}s before trying again`,
          retryAfter: pending.retryAfterSec,
        });
        return;
      }

      setSessionCookies(res, pending.request.sessionToken, deviceId);
      emitToRooms(io, RENDERER_ROOM, 'device:pending', toPublicPendingRequest(pending.request));
      res.status(202).json({ ok: true, pending: true });
      return;
    }

    const sessionToken = createSession(deviceId, 'approved', now, normalizeSourceKey(sourceIp));
    setSessionCookies(res, sessionToken, deviceId);
    res.json({ ok: true });
  });

  // Pending device status poll (pending session cookie only)
  app.get('/api/auth/pending', (req: Request, res: Response) => {
    const now = nowFn();
    emitExpiredPending(now);

    const sessionToken = getSessionFromCookie(req.headers.cookie);
    if (sessionToken && isValidSession(sessionToken, now)) {
      res.json({ status: 'approved' });
      return;
    }

    const rec = getPendingRequestBySessionToken(sessionToken, now);
    if (!rec) {
      clearSessionCookie(res);
      res.status(401).json({ status: 'expired', error: 'Request expired, try again' });
      return;
    }

    if (rec.status === 'approved') {
      const rotatedToken = consumeApprovedPollHandover(rec);
      if (rotatedToken) {
        setSessionCookies(res, rotatedToken, rec.deviceId);
      }
      res.json({ status: 'approved' });
      return;
    }

    if (rec.status === 'denied' || rec.status === 'expired' || rec.status === 'cancelled') {
      clearSessionCookie(res);
      res.json({ status: rec.status });
      return;
    }

    res.json({
      status: 'pending',
      expiresAt: new Date(rec.expiresAtMs).toISOString(),
    });
  });

  // Pending device cancels its own request
  app.post('/api/auth/pending/cancel', (req: Request, res: Response) => {
    const now = nowFn();
    const sessionToken = getSessionFromCookie(req.headers.cookie);
    const cancelled = cancelPendingRequestBySessionToken(sessionToken, now);
    clearSessionCookie(res);
    if (cancelled) {
      emitToRooms(io, RENDERER_ROOM, 'device:pending:resolved', {
        id: cancelled.id,
        status: 'cancelled',
      });
    }
    res.json({ ok: true });
  });

  // ── Protected API routes (require approved session or loopback + secret) ──

  app.use('/api', (req: Request, res: Response, next) => {
    const publicPaths = [
      '/health',
      '/session-code',
      '/auth',
      '/auth/config',
      '/auth/pending',
      '/auth/pending/cancel',
    ];
    if (publicPaths.some((p) => req.path === p)) return next();
    requireAuth(req, res, next);
  });

  // Server status — behind requireAuth (returns port + version only to approved clients or Mac)
  app.get('/api/status', (_req: Request, res: Response) => {
    res.json({ status: 'running', port: config.server.port, version: getAppVersion() });
  });

  app.use('/api', createUploadRouter(io, { ...options?.uploadOptions, now: nowFn }));
  app.use('/api', createFilesRouter(io));
  app.use('/api', createInfoRouter());
  app.use('/api', createPushRouter(io, { now: nowFn }));
  app.use('/api', createMessagesRouter(io, { now: nowFn }));

  // Connected devices list — Mac only (localhost + valid per-launch secret)
  app.get('/api/devices', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    res.json({ devices: listDevices() });
  });

  // Pending approval requests — Mac only
  app.get('/api/devices/pending', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const now = nowFn();
    emitExpiredPending(now);
    res.json({ pending: listActivePendingRequests(now) });
  });

  // Approve pending device — Mac only
  app.post('/api/devices/:id/approve', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const id = readRouteParam(req.params['id']);
    const outcome = approvePendingRequestById(id, nowFn());
    if (!outcome) {
      res.status(404).json({ error: 'Pending request not found or expired' });
      return;
    }
    emitToRooms(io, RENDERER_ROOM, 'device:pending:resolved', {
      id: outcome.request.id,
      status: 'approved',
    });
    res.json({ ok: true });
  });

  // Deny pending device — Mac only
  app.post('/api/devices/:id/deny', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const id = readRouteParam(req.params['id']);
    const denied = denyPendingRequestById(id, nowFn());
    if (!denied) {
      res.status(404).json({ error: 'Pending request not found or expired' });
      return;
    }
    emitToRooms(io, RENDERER_ROOM, 'device:pending:resolved', {
      id: denied.id,
      status: 'denied',
    });
    res.json({ ok: true });
  });

  // Block device & source address for this server run (works on pending request ID or connected device ID) — Mac only
  app.post('/api/devices/:id/block', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const id = readRouteParam(req.params['id']);
    const pendingMatch = getPendingRequestById(id, nowFn());
    if (pendingMatch && pendingMatch.status === 'pending') {
      const blocked = blockPendingRequestById(id, nowFn());
      if (blocked) {
        for (const sockId of getDeviceSockets(blocked.deviceId)) {
          const sock = io.sockets.sockets.get(sockId);
          const payload: SessionExpiredEvent = {
            reason: 'blocked',
            message: 'This device was blocked by the Mac.',
          };
          sock?.emit('session:expired', payload);
          removeDeviceBySocket(sockId);
          setTimeout(() => sock?.disconnect(true), 25);
        }
        emitToRooms(io, RENDERER_ROOM, 'device:pending:resolved', {
          id: blocked.id,
          status: 'denied',
        });
        emitToRooms(io, RENDERER_ROOM, 'server:connections', {
          count: getDeviceCount(),
          devices: listDevices(),
        });
        res.json({ ok: true });
        return;
      }
    }

    const connected = getDevice(id);
    if (!connected) {
      res.status(404).json({ error: 'Device or pending request not found' });
      return;
    }

    const sockIds = getDeviceSockets(id);
    let sourceIp: string | undefined;
    for (const sockId of sockIds) {
      const sock = io.sockets.sockets.get(sockId);
      if (sock) {
        sourceIp =
          sourceIp ??
          resolveClientAddress(sock.request as IncomingMessage, options?.getClientAddress) ??
          sock.handshake.address;
        const payload: SessionExpiredEvent = {
          reason: 'blocked',
          message: 'This device was blocked by the Mac.',
        };
        sock.emit('session:expired', payload);
      }
      removeDeviceBySocket(sockId);
      if (sock) setTimeout(() => sock.disconnect(true), 25);
    }
    blockClient(id, sourceIp);
    emitToRooms(io, RENDERER_ROOM, 'server:connections', {
      count: getDeviceCount(),
      devices: listDevices(),
    });
    res.json({ ok: true });
  });

  // Disconnect an approved connected device (revokes session + approval, closes sockets) — Mac only
  app.post('/api/devices/:id/disconnect', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const id = readRouteParam(req.params['id']);
    const sockIds = getDeviceSockets(id);
    const revokedSessions = revokeSessionsForDevice(id);
    unapproveDevice(id);

    if (sockIds.length === 0 && revokedSessions === 0) {
      res.status(404).json({ error: 'Device is not connected' });
      return;
    }

    const payload: SessionExpiredEvent = {
      reason: 'disconnected',
      message: 'Disconnected by the Mac. Scan the QR code again or enter the PIN to reconnect.',
    };

    for (const sockId of sockIds) {
      const sock = io.sockets.sockets.get(sockId);
      if (sock) {
        sock.leave(AUTH_PHONES_ROOM);
        sock.emit('session:expired', payload);
        setTimeout(() => sock.disconnect(true), 25);
      }
      removeDeviceBySocket(sockId);
    }

    emitToRooms(io, RENDERER_ROOM, 'server:connections', {
      count: getDeviceCount(),
      devices: listDevices(),
    });
    res.json({ ok: true });
  });

  // Live download folder change — Mac only
  app.post('/api/admin/set-download-folder', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }

    const { folder } = req.body as { folder?: string };
    if (!folder || typeof folder !== 'string') {
      res.status(400).json({ error: 'folder is required' });
      return;
    }

    setUploadDir(folder);
    changeWatchDir(folder, io);
    res.json({ ok: true, folder });
    logger.info(`Download folder changed to: ${folder}`);
  });

  // Live PIN length change (4 | 6) — rotates PIN, invalidates QR tokens, keeps approved sessions
  app.post('/api/admin/pin-length', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const { pinLength } = (req.body ?? {}) as { pinLength?: unknown };
    if (pinLength !== 4 && pinLength !== 6) {
      res.status(400).json({ error: 'pinLength must be 4 or 6' });
      return;
    }
    if (pinLength === getPinLength()) {
      res.json({ ok: true, pinLength });
      return;
    }
    const updated = rotateSessionPin(pinLength);
    emitToRooms(io, RENDERER_ROOM, 'session:pin-changed', { reason: 'settings' });
    res.json({ ok: true, pinLength: updated.pinLength });
  });

  // Live approval-requirement toggle — Mac only
  app.post('/api/admin/require-approval', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const { requireApproval } = (req.body ?? {}) as { requireApproval?: unknown };
    if (typeof requireApproval !== 'boolean') {
      res.status(400).json({ error: 'requireApproval must be boolean' });
      return;
    }
    res.json({ ok: true, requireApproval: setRequireApproval(requireApproval) });
  });

  // Mint single-use 90s QR token — Mac only
  app.post('/api/admin/qr', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const qr = mintQrToken(nowFn());
    res.json(qr);
  });

  // Graceful shutdown — Mac only
  app.post('/api/shutdown', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    res.json({ ok: true });
    logger.info('Shutdown requested — stopping server gracefully');
    io.emit('server:stopping', {});
    setTimeout(() => {
      httpServer.close(() => {
        logger.info('HTTP server closed');
        process.exit(0);
      });
    }, 800);
  });

  // ── Browser UI routing ────────────────────────────────────────────────────

  const uploadPagePath = join(serverDir, 'browser-ui', 'index.html');
  const uploadPageV2Path = join(serverDir, 'browser-ui', 'v2.html');
  const authPagePath = join(serverDir, 'browser-ui', 'auth.html');
  const pendingPagePath = join(serverDir, 'browser-ui', 'pending.html');
  let activeUiVersion: 'v1' | 'v2' = process.env['UI_VERSION'] === 'v1' ? 'v1' : 'v2';

  app.get('/api/admin/ui-version', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    res.json({ uiVersion: activeUiVersion });
  });

  app.post('/api/admin/set-ui-version', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    const { uiVersion } = (req.body ?? {}) as { uiVersion?: string };
    if (uiVersion !== 'v1' && uiVersion !== 'v2') {
      res.status(400).json({ error: "uiVersion must be 'v1' or 'v2'" });
      return;
    }
    activeUiVersion = uiVersion;
    res.json({ ok: true, uiVersion: activeUiVersion });
  });

  app.use('/fonts', express.static(join(serverDir, 'browser-ui', 'fonts'), { maxAge: '1d' }));

  const socketClientBundled = join(serverDir, 'browser-ui', 'socket.io.min.js');
  const socketClientRootNodeModules = join(
    serverDir,
    '..',
    '..',
    '..',
    'node_modules',
    'socket.io',
    'client-dist',
    'socket.io.min.js'
  );
  const socketClientWorkspaceNodeModules = join(
    serverDir,
    '..',
    '..',
    'node_modules',
    'socket.io',
    'client-dist',
    'socket.io.min.js'
  );
  app.get('/vendor/socket.io.min.js', (_req: Request, res: Response) => {
    const file = existsSync(socketClientBundled)
      ? socketClientBundled
      : existsSync(socketClientRootNodeModules)
        ? socketClientRootNodeModules
        : socketClientWorkspaceNodeModules;
    res.sendFile(file);
  });

  app.get('/', (req: Request, res: Response) => {
    const now = nowFn();
    emitExpiredPending(now);

    // Single-use QR token redemption (?q=<token>); static ?c=PIN URL is permanently removed
    const qrTokenParam = req.query['q'];
    if (typeof qrTokenParam === 'string') {
      const sourceIp = resolveClientAddress(req, options?.getClientAddress);
      const limit = checkAuthRateLimit(sourceIp, now);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSec));
        sendHtmlWithSecurity(res, authPagePath, 429);
        return;
      }

      if (qrTokenParam && consumeQrToken(qrTokenParam, now)) {
        resetAuthFailures(sourceIp);
        const deviceId = getDeviceIdFromCookie(req.headers.cookie) ?? randomUUID();

        if (isBlockedClient(deviceId, sourceIp)) {
          sendHtmlWithSecurity(res, authPagePath, 403);
          return;
        }

        if (isApprovalRequired() && !isDeviceApproved(deviceId)) {
          const uaHeader = req.headers['user-agent'];
          const ua = Array.isArray(uaHeader) ? uaHeader[0] : uaHeader;
          const pending = createPendingApprovalRequest({
            deviceId,
            deviceName: inferDetailedDeviceName(ua),
            sourceIp: normalizeSourceKey(sourceIp),
            now,
          });
          if (!pending.ok) {
            res.setHeader('Retry-After', String(pending.retryAfterSec));
            sendHtmlWithSecurity(res, authPagePath, 429);
            return;
          }
          setSessionCookies(res, pending.request.sessionToken, deviceId);
          emitToRooms(io, RENDERER_ROOM, 'device:pending', toPublicPendingRequest(pending.request));
          res.redirect('/');
          return;
        }

        const sessionToken = createSession(deviceId, 'approved', now, normalizeSourceKey(sourceIp));
        setSessionCookies(res, sessionToken, deviceId);
        // Strip ?q= from the URL immediately via redirect
        res.redirect('/');
        return;
      }

      const outcome = recordAuthFailure(sourceIp, now);
      if (outcome.pinRotated) {
        emitToRooms(io, RENDERER_ROOM, 'session:pin-changed', { reason: 'brute_force' });
      }
      sendHtmlWithSecurity(res, authPagePath, outcome.globalLockedOut ? 429 : 401);
      return;
    }

    const sessionToken = getSessionFromCookie(req.headers.cookie);
    if (sessionToken && isValidSession(sessionToken, now)) {
      const uiQuery = req.query['ui'];
      const requestedVersion = uiQuery === 'v1' || uiQuery === 'v2' ? uiQuery : activeUiVersion;
      const targetPage =
        requestedVersion === 'v2' && existsSync(uploadPageV2Path)
          ? uploadPageV2Path
          : uploadPagePath;
      sendHtmlWithSecurity(res, targetPage);
      return;
    }

    if (sessionToken && isPendingSession(sessionToken, now)) {
      sendHtmlWithSecurity(res, pendingPagePath);
      return;
    }

    sendHtmlWithSecurity(res, authPagePath);
  });

  return app;
}

/** Socket.IO `allowRequest` hook enforcing Host header allowlist and Origin policy on handshakes */
export function createSocketAllowRequest(
  httpServer: HttpServer,
  options?: Pick<ServerOptions, 'getClientAddress'>
) {
  return (
    req: IncomingMessage,
    callback: (err: string | null | undefined, success: boolean) => void
  ): void => {
    const expectedPort = getServerExpectedPort(httpServer);
    const mdnsHost = osHostname();
    const hostCheck = validateHostHeader(req.headers.host, {
      expectedPort,
      mdnsHostname: mdnsHost,
    });
    if (!hostCheck.valid) {
      callback('Forbidden', false);
      return;
    }

    const originCheck = validateOrigin({
      origin: req.headers.origin,
      hostHeader: req.headers.host,
      remoteIp: resolveClientAddress(req, options?.getClientAddress),
      expectedPort,
      mdnsHostname: mdnsHost,
      devOrigin: normalizeDevOrigin(process.env['VITE_DEV_SERVER_URL']),
    });
    if (req.headers.origin !== undefined && !originCheck.allowedForNonGet) {
      callback('Forbidden', false);
      return;
    }

    callback(null, true);
  };
}

/** Attach DropLAN Socket.IO auth middleware, unauthenticated caps, and connection handlers */
export function attachSocketHandlers(
  io: SocketIOServer,
  httpServer?: HttpServer,
  options?: ServerOptions
): void {
  const nowFn = options?.now ?? (() => Date.now());
  const unauthSockets = new Map<
    string,
    { sourceKey: string; timer: ReturnType<typeof setTimeout> }
  >();
  const unauthCountBySource = new Map<string, number>();

  const untrackUnauthSocket = (socketId: string) => {
    const entry = unauthSockets.get(socketId);
    if (!entry) return;
    clearTimeout(entry.timer);
    unauthSockets.delete(socketId);
    const count = unauthCountBySource.get(entry.sourceKey) ?? 0;
    if (count <= 1) {
      unauthCountBySource.delete(entry.sourceKey);
    } else {
      unauthCountBySource.set(entry.sourceKey, count - 1);
    }
  };

  // Scope Engine.IO polling CORS/Host & baseline security headers to match Express
  if (io.engine && typeof io.engine.use === 'function') {
    io.engine.use((req: IncomingMessage, res: Response, next: () => void) => {
      applyBaselineSecurityHeaders(res);
      if (
        !applyHostAndOriginGuard(
          req,
          res,
          getServerExpectedPort(httpServer),
          'GET, POST, OPTIONS',
          options?.getClientAddress
        )
      ) {
        return;
      }
      next();
    });
  }

  io.use((socket, next) => {
    const now = nowFn();
    const clientType = socket.handshake.query['type'] as string | undefined;

    // Electron renderer requires both loopback IP AND valid per-launch secret
    if (clientType === 'renderer') {
      const providedToken = (socket.handshake.auth as { token?: unknown } | undefined)?.['token'];
      if (isLocalhost(socket.handshake.address) && isValidLocalSecret(providedToken)) {
        return next();
      }
      logger.warn(
        `Socket rejected (unauthorized renderer): ${socket.id} (${socket.handshake.address})`
      );
      next(new Error('Unauthorized'));
      return;
    }

    const sessionToken = getSessionFromCookie(socket.handshake.headers.cookie);
    if (sessionToken && isValidSession(sessionToken, now)) {
      return next();
    }

    if (clientType === 'phone') {
      const remoteAddr =
        resolveClientAddress(socket.request as IncomingMessage, options?.getClientAddress) ??
        socket.handshake.address;
      const sourceKey = normalizeSourceKey(remoteAddr);
      const sourceCount = unauthCountBySource.get(sourceKey) ?? 0;
      if (
        unauthSockets.size >= MAX_UNAUTH_SOCKETS_TOTAL ||
        sourceCount >= MAX_UNAUTH_SOCKETS_PER_SOURCE
      ) {
        const err = new Error('Too many unauthenticated connections') as Error & {
          data?: Record<string, unknown>;
        };
        err.data = { status: 429 };
        next(err);
        return;
      }
      return next();
    }

    logger.warn(`Socket rejected (unknown type, no valid session): ${socket.id}`);
    next(new Error('Unauthorized'));
  });

  // Connection handler — register/unregister devices, enforce unauth/pending socket caps & 10s drop
  io.on('connection', async (socket) => {
    const now = nowFn();
    const clientType = socket.handshake.query['type'] as string | undefined;
    const providedToken = (socket.handshake.auth as { token?: unknown } | undefined)?.['token'];
    const isRenderer =
      clientType === 'renderer' &&
      isLocalhost(socket.handshake.address) &&
      isValidLocalSecret(providedToken);
    const isPhone = clientType === 'phone';

    logger.info(`Client connected: ${socket.id} (type=${clientType ?? 'unknown'})`);

    if (isRenderer) {
      await socket.join(RENDERER_ROOM);
      socket.emit('server:connections', {
        count: getDeviceCount(),
        devices: listDevices(),
      });
    }

    if (isPhone) {
      const sessionToken = getSessionFromCookie(socket.handshake.headers.cookie);
      const isAuthenticated = Boolean(sessionToken && isValidSession(sessionToken, now));
      const isPending = Boolean(
        !isAuthenticated && sessionToken && isPendingSession(sessionToken, now)
      );

      if (isAuthenticated) {
        const ua = socket.handshake.headers['user-agent'];
        const existingDeviceId = getSessionDeviceId(sessionToken, now);
        registerDevice(socket.id, ua, existingDeviceId);
        void socket.join(AUTH_PHONES_ROOM);
        emitToRooms(io, RENDERER_ROOM, 'server:connections', {
          count: getDeviceCount(),
          devices: listDevices(),
        });
        logger.info(`Device registered: ${socket.id} (count=${getDeviceCount()})`);
      } else {
        const remoteAddr =
          resolveClientAddress(socket.request as IncomingMessage, options?.getClientAddress) ??
          socket.handshake.address;
        const sourceKey = normalizeSourceKey(remoteAddr);
        const timer = setTimeout(() => {
          untrackUnauthSocket(socket.id);
          socket.disconnect(true);
        }, UNAUTH_SOCKET_TIMEOUT_MS);
        timer.unref?.();
        unauthSockets.set(socket.id, { sourceKey, timer });
        unauthCountBySource.set(sourceKey, (unauthCountBySource.get(sourceKey) ?? 0) + 1);

        if (isPending) {
          socket.emit('auth:pending', { status: 403, pending: true });
          socket.onAny((_event, ...args) => {
            const cb = args[args.length - 1];
            if (typeof cb === 'function') {
              (cb as (resp: unknown) => void)({
                error: 'Device approval required',
                pending: true,
                status: 403,
              });
            } else {
              socket.emit('auth:pending', { status: 403, pending: true });
            }
          });
        }
        logger.info(
          `Phone connected (${isPending ? 'pending' : 'unauthenticated'}), zero rooms: ${socket.id}`
        );
      }
    }

    socket.on('disconnect', () => {
      untrackUnauthSocket(socket.id);
      logger.info(`Client disconnected: ${socket.id}`);
      if (isPhone) {
        removeDeviceBySocket(socket.id);
        emitToRooms(io, RENDERER_ROOM, 'server:connections', {
          count: getDeviceCount(),
          devices: listDevices(),
        });
      }
    });
  });
}

export async function startServer(options?: ServerOptions): Promise<{
  server: ReturnType<typeof createServer>;
  io: SocketIOServer;
  port: number;
}> {
  let handler: express.Express | null = null;

  const server = createServer((req, res) => {
    if (handler) {
      handler(req, res);
    } else {
      res.writeHead(503);
      res.end('Starting…');
    }
  });
  server.requestTimeout = 0;
  server.timeout = 0;
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const io = new SocketIOServer(server, {
    maxHttpBufferSize: SOCKET_MAX_HTTP_BUFFER_BYTES,
    allowRequest: createSocketAllowRequest(server, options),
  });

  const app = createApp(io, server, options);
  handler = app;
  attachSocketHandlers(io, server, options);

  return new Promise((resolve, reject) => {
    server.listen(config.server.port, '0.0.0.0', () => {
      const port = (server.address() as { port: number }).port;
      logger.info(`Server listening on port ${port}`);
      // Only log the PIN in explicit local dev runs — never in packaged/production builds
      if (process.env['VITE_DEV_SERVER_URL'] || process.env['NODE_ENV'] === 'development') {
        logger.info(`Session PIN: ${getSessionCode()}`);
      }

      const bonjour = new Bonjour();
      bonjour.publish({ name: 'DropLAN', type: 'droplan', protocol: 'tcp', port });

      resolve({ server, io, port });
    });

    server.on('error', (error) => {
      logger.error('Server error:', error);
      reject(error);
    });
  });
}
