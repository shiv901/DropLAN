import express, { type Express, type Request, type Response } from 'express';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'http';
import { hostname as osHostname } from 'os';
import { Server as SocketIOServer } from 'socket.io';
import { join, dirname } from 'path';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { Bonjour } from 'bonjour-service';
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
  PIN_LENGTH,
  SESSION_CODE,
  isValidCode,
  createSession,
  getSessionFromCookie,
  isValidSession,
  getSessionDeviceId,
  getDeviceIdFromCookie,
  signDeviceId,
  checkAuthRateLimit,
  recordAuthFailure,
  resetAuthFailures,
} from './session.js';
import { requireAuth } from './middleware/requireAuth.js';
import {
  getConfiguredLocalSecret,
  isLocalhost,
  isValidLocalSecret,
  LOCAL_SECRET_HEADER,
  normalizeDevOrigin,
  requireLocalAdmin,
  validateHostHeader,
  validateOrigin,
} from './security/localAccess.js';
import { AUTH_PHONES_ROOM, RENDERER_ROOM, emitToRooms } from './utils/socketRooms.js';
import {
  registerDevice,
  removeDeviceBySocket,
  listDevices,
  getDeviceCount,
} from './store/deviceStore.js';

const serverDir =
  typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));

/** Set an HttpOnly session cookie + HMAC-signed persistent device ID cookie */
function setSessionCookies(res: Response, sessionToken: string, deviceId: string): void {
  res.setHeader('Set-Cookie', [
    `droplan_sess=${sessionToken}; HttpOnly; SameSite=Lax; Path=/`,
    `droplan_device=${signDeviceId(deviceId)}; SameSite=Lax; Path=/; Max-Age=31536000`,
  ]);
}

function getServerExpectedPort(httpServer?: HttpServer): number {
  const addr = typeof httpServer?.address === 'function' ? httpServer.address() : null;
  if (addr && typeof addr === 'object' && typeof addr.port === 'number' && addr.port > 0) {
    return addr.port;
  }
  return config.server.port;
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
  allowedMethods: string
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

  const remoteIp = req.ip ?? req.socket?.remoteAddress;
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
  options?: { uploadOptions?: UploadRouterOptions }
): Express {
  const app = express();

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

  // Host header allowlist + scoped Origin/CORS enforcement (no wildcard CORS)
  app.use((req: Request, res: Response, next) => {
    res.setHeader('Accept-Ranges', 'bytes');
    if (
      !applyHostAndOriginGuard(
        req,
        res,
        getServerExpectedPort(httpServer),
        'GET, POST, PUT, DELETE, PATCH, OPTIONS'
      )
    ) {
      return;
    }
    next();
  });

  // ── Public endpoints (no auth required) ──────────────────────────────────

  // Health check — used by Electron to poll until server is ready
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Session code — localhost + valid per-launch secret only
  app.get('/api/session-code', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    res.json({ code: SESSION_CODE });
  });

  // Auth UI config — tells phone auth page whether PIN is 4 or 6 digits
  app.get('/api/auth/config', (_req: Request, res: Response) => {
    res.json({ pinLength: PIN_LENGTH });
  });

  // PIN authentication — phone submits PIN code (rate-limited per IP)
  app.post('/api/auth', (req: Request, res: Response) => {
    const limit = checkAuthRateLimit(req.ip);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({
        error: `Too many attempts — try again in ${limit.retryAfterSec}s`,
        retryAfter: limit.retryAfterSec,
      });
      return;
    }

    const { code } = req.body as { code?: string };
    if (!code || !isValidCode(code)) {
      recordAuthFailure(req.ip);
      res.status(401).json({ error: 'Invalid code' });
      return;
    }

    resetAuthFailures(req.ip);
    const deviceId = getDeviceIdFromCookie(req.headers.cookie) ?? randomUUID();
    const sessionToken = createSession(deviceId);
    setSessionCookies(res, sessionToken, deviceId);
    res.json({ ok: true });
  });

  // Status endpoint
  app.get('/api/status', (_req: Request, res: Response) => {
    res.json({ status: 'running', port: config.server.port, version: getAppVersion() });
  });

  // ── Protected API routes (require session cookie for non-localhost) ───────

  // Apply requireAuth to all /api routes that aren't already handled above
  app.use('/api', (req: Request, res: Response, next) => {
    // Exempt already-handled public paths
    const publicPaths = ['/health', '/session-code', '/auth', '/auth/config', '/status'];
    if (publicPaths.some((p) => req.path === p)) return next();
    requireAuth(req, res, next);
  });

  app.use('/api', createUploadRouter(io, options?.uploadOptions));
  app.use('/api', createFilesRouter(io));
  app.use('/api', createInfoRouter());
  app.use('/api', createPushRouter(io));
  app.use('/api', createMessagesRouter(io));

  // Connected devices list — Electron only (localhost + valid per-launch secret)
  app.get('/api/devices', (req: Request, res: Response) => {
    if (!requireLocalAdmin(req, res)) {
      return;
    }
    res.json({ devices: listDevices() });
  });

  // Live folder change — Electron calls this when user changes download folder in Settings.
  // Localhost + valid per-launch secret only. Updates upload dir + reseeds file list + rewatches without restart.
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

  // Graceful shutdown — Electron only (localhost + valid per-launch secret)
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
    // Auto-auth: phone opened QR code URL which includes ?c=PIN
    const code = req.query['c'] as string | undefined;
    if (code !== undefined) {
      const limit = checkAuthRateLimit(req.ip);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSec));
        res.status(429).sendFile(authPagePath);
        return;
      }
      if (code && isValidCode(code)) {
        resetAuthFailures(req.ip);
        const deviceId = getDeviceIdFromCookie(req.headers.cookie) ?? randomUUID();
        const sessionToken = createSession(deviceId);
        setSessionCookies(res, sessionToken, deviceId);
        // Redirect to strip the ?c= from the URL (cleaner address bar + avoids re-auth on reload)
        res.redirect('/');
        return;
      }
      recordAuthFailure(req.ip);
    }

    // Returning device with a valid session → show upload page (V1 or V2)
    const sessionToken = getSessionFromCookie(req.headers.cookie);
    if (sessionToken && isValidSession(sessionToken)) {
      const uiQuery = req.query['ui'];
      const requestedVersion = uiQuery === 'v1' || uiQuery === 'v2' ? uiQuery : activeUiVersion;
      const targetPage =
        requestedVersion === 'v2' && existsSync(uploadPageV2Path)
          ? uploadPageV2Path
          : uploadPagePath;
      res.sendFile(targetPage);
    } else {
      // No session → show PIN entry page
      res.sendFile(authPagePath);
    }
  });

  return app;
}

/**
 * Start the server and return HTTP server + Socket.IO instance.
 *
 * Correct setup order:
 *   1. Create Express app (needs io for routes, but io needs server — solved below)
 *   2. Create HTTP server with a placeholder handler
 *   3. Create Socket.IO on top of HTTP server
 *   4. Build Express app (now io exists) and hand it to the HTTP server
 *
 * Why NOT `server.on('request', app)`:
 *   Socket.IO's polling transport uses regular HTTP GET/POST requests to /socket.io/.
 *   When both Socket.IO and Express are attached to the same server via `server.on('request', ...)`
 *   both handlers fire for polling requests → Express tries to set headers on an already-sent
 *   response → ERR_HTTP_HEADERS_SENT spam + broken polling → no device count updates.
 *
 * The correct pattern is `createServer(app)`:
 *   Express becomes the default HTTP handler. Socket.IO intercepts its own path via the
 *   server-level 'upgrade' event (WebSocket) and by overriding the request handler internally
 *   for /socket.io/* paths — Express never sees those requests.
 */
/** Socket.IO `allowRequest` hook enforcing Host header allowlist and Origin policy on handshakes */
export function createSocketAllowRequest(httpServer: HttpServer) {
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
      remoteIp: req.socket?.remoteAddress,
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

/** Attach DropLAN Socket.IO auth middleware and connection handlers */
export function attachSocketHandlers(io: SocketIOServer, httpServer?: HttpServer): void {
  // Scope Engine.IO polling CORS/Host headers to match Express (no wildcard CORS)
  if (io.engine && typeof io.engine.use === 'function') {
    io.engine.use((req: IncomingMessage, res: Response, next: () => void) => {
      if (
        !applyHostAndOriginGuard(req, res, getServerExpectedPort(httpServer), 'GET, POST, OPTIONS')
      ) {
        return;
      }
      next();
    });
  }

  // Socket.IO auth middleware — phone sockets are accepted at socket level.
  // Device registration is gated on session cookie in the connection handler.
  // Unauthenticated phones can receive broadcast events (server:stopping etc.)
  // but cannot upload (HTTP auth blocks that via requireAuth middleware).
  io.use((socket, next) => {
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

    // Phone clients — accept all, check session in connection handler
    if (clientType === 'phone') return next();

    // Unknown type — require a valid session
    const sessionToken = getSessionFromCookie(socket.handshake.headers.cookie);
    if (sessionToken && isValidSession(sessionToken)) return next();

    logger.warn(`Socket rejected (unknown type, no valid session): ${socket.id}`);
    next(new Error('Unauthorized'));
  });

  // Connection handler — register/unregister devices & join scoped rooms
  io.on('connection', (socket) => {
    const clientType = socket.handshake.query['type'] as string | undefined;
    const providedToken = (socket.handshake.auth as { token?: unknown } | undefined)?.['token'];
    const isRenderer =
      clientType === 'renderer' &&
      isLocalhost(socket.handshake.address) &&
      isValidLocalSecret(providedToken);
    const isPhone = clientType === 'phone';

    logger.info(`Client connected: ${socket.id} (type=${clientType ?? 'unknown'})`);

    if (isRenderer) {
      void socket.join(RENDERER_ROOM);
    }

    if (isPhone) {
      // Only register as a device if the phone has a valid session cookie
      const sessionToken = getSessionFromCookie(socket.handshake.headers.cookie);
      const isAuthenticated = !!(sessionToken && isValidSession(sessionToken));

      if (isAuthenticated) {
        const ua = socket.handshake.headers['user-agent'];
        const existingDeviceId = getSessionDeviceId(sessionToken);
        registerDevice(socket.id, ua, existingDeviceId);
        void socket.join(AUTH_PHONES_ROOM);
        emitToRooms(io, RENDERER_ROOM, 'server:connections', {
          count: getDeviceCount(),
          devices: listDevices(),
        });
        logger.info(`Device registered: ${socket.id} (count=${getDeviceCount()})`);
      } else {
        logger.info(`Phone connected but not yet authenticated: ${socket.id}`);
      }
    }

    socket.on('disconnect', () => {
      logger.info(`Client disconnected: ${socket.id}`);
      if (isPhone) {
        // no-op if socket was never registered (unauthenticated phone)
        removeDeviceBySocket(socket.id);
        emitToRooms(io, RENDERER_ROOM, 'server:connections', {
          count: getDeviceCount(),
          devices: listDevices(),
        });
      }
    });
  });
}

export async function startServer(options?: { uploadOptions?: UploadRouterOptions }): Promise<{
  server: ReturnType<typeof createServer>;
  io: SocketIOServer;
  port: number;
}> {
  // Use a mutable handler reference so we can pass a function to createServer()
  // upfront (before the Express app exists) and then swap it in once io is ready.
  // This avoids the chicken-and-egg: createServer needs a handler, createApp needs io,
  // io needs server. With this pattern Socket.IO intercepts /socket.io/* internally
  // before Express ever sees those requests — no ERR_HTTP_HEADERS_SENT.
  let handler: express.Express | null = null;

  const server = createServer((req, res) => {
    if (handler) {
      handler(req, res);
    } else {
      res.writeHead(503);
      res.end('Starting…');
    }
  });
  // Disable Node's 5-min requestTimeout & socket timeout for multi-GB LAN uploads;
  // raise keepAliveTimeout above Safari's reuse window to avoid half-closed sockets.
  server.requestTimeout = 0;
  server.timeout = 0;
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  // Socket.IO — attaches to the HTTP server with Host + Origin validation
  const io = new SocketIOServer(server, {
    allowRequest: createSocketAllowRequest(server),
  });

  // Build the real Express app (needs io for emitting socket events in routes)
  const app = createApp(io, server, options);

  // Swap in the real handler — from this point all non-socket.io HTTP requests go to Express
  handler = app;

  attachSocketHandlers(io, server);

  return new Promise((resolve, reject) => {
    server.listen(config.server.port, '0.0.0.0', () => {
      const port = (server.address() as { port: number }).port;
      logger.info(`Server listening on port ${port}`);
      logger.info(`Session PIN: ${SESSION_CODE}`);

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
