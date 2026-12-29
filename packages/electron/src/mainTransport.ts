import { io as connectSocket, type Socket } from 'socket.io-client';
import type {
  PushOfferSummary,
  ReceivedFile,
  RendererApiRequest,
  RendererApiResponse,
  RendererPushRequest,
  RendererPushResponse,
  RendererSocketEvent,
} from '@droplan/types';
import { consumeMainPathGrant } from './pathGrants';
import { resolveAndValidateDownloadFile, type FileIpcDeps } from './fileIpc';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'DELETE']);

const RENDERER_API_PATH_RE =
  /^\/api\/(?:files(?:\/[a-zA-Z0-9_-]+(?:\?registryOnly=1)?)?|devices(?:\/(?:pending|trusted(?:\/[a-zA-Z0-9_-]+)?)|\/[a-zA-Z0-9_-]+\/(?:approve|deny|block|disconnect))?|pushes|push\/[a-f0-9]{48}|messages|shutdown|admin\/set-ui-version)$/;

const ALLOWED_RELAY_EVENTS = [
  'server:connections',
  'upload:progress',
  'upload:error',
  'file:received',
  'file:removed',
  'files:reset',
  'push:progress',
  'push:status',
  'message:received',
  'messages:cleared',
  'device:pending',
  'device:pending:resolved',
  'devices:trusted',
  'device:removed',
  'session:pin-changed',
  'server:stopping',
] as const;

export function isAllowedRendererApiPath(path: unknown): path is string {
  return typeof path === 'string' && !path.includes('..') && RENDERER_API_PATH_RE.test(path);
}

function sanitizeFileRecord(file: ReceivedFile): ReceivedFile {
  return {
    ...file,
    ...(file.diskPath ? { diskPath: '[granted]' } : {}),
  };
}

/**
 * Strip raw Mac filesystem paths from renderer-bound file payloads while retaining
 * a non-path marker (`'[granted]'`) so UI file checks work without exposing OS paths.
 */
export function sanitizeRendererEventPayload(event: string, payload: unknown): unknown {
  if (event === 'file:received' && payload && typeof payload === 'object') {
    return sanitizeFileRecord(payload as ReceivedFile);
  }
  if (
    event === 'files:reset' &&
    payload &&
    typeof payload === 'object' &&
    Array.isArray((payload as { files?: unknown[] }).files)
  ) {
    const typed = payload as { files: ReceivedFile[] };
    return { ...typed, files: typed.files.map(sanitizeFileRecord) };
  }
  return payload;
}

export interface MainTransportDeps extends Pick<
  FileIpcDeps,
  'fetchFileLocation' | 'getDownloadFolder'
> {
  getServerPort: () => number;
  getLocalSecret: () => string;
  fetchImpl?: typeof fetch;
  emitToRenderer: (evt: RendererSocketEvent) => void;
  consumeGrant?: (grantId: string) => string;
  createSocket?: (url: string, opts: Parameters<typeof connectSocket>[1]) => Socket;
}

export function createMainTransport(deps: MainTransportDeps) {
  const fetchFn = deps.fetchImpl ?? fetch;
  const consumeGrantFn = deps.consumeGrant ?? consumeMainPathGrant;
  const socketFactory = deps.createSocket ?? connectSocket;
  let rendererSocket: Socket | null = null;

  async function handleApiRequest(req: RendererApiRequest): Promise<RendererApiResponse> {
    if (!req || typeof req !== 'object') {
      throw new Error('Invalid API request');
    }
    if (!ALLOWED_METHODS.has(req.method)) {
      throw new Error(`Disallowed API method: ${String(req.method)}`);
    }
    if (!isAllowedRendererApiPath(req.path)) {
      throw new Error(`Disallowed API path: ${String(req.path)}`);
    }

    const baseUrl = `http://127.0.0.1:${deps.getServerPort()}`;
    const headers: Record<string, string> = {
      'x-droplan-token': deps.getLocalSecret(),
    };
    const init: RequestInit = { method: req.method, headers };
    if (req.body !== undefined && req.method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(req.body);
    }

    const res = await fetchFn(`${baseUrl}${req.path}`, init);
    let data: unknown = await res.json().catch(() => null);
    if (
      res.ok &&
      req.method === 'GET' &&
      req.path === '/api/files' &&
      data &&
      typeof data === 'object' &&
      Array.isArray((data as { files?: unknown[] }).files)
    ) {
      const filesData = data as { files: ReceivedFile[] };
      data = { ...filesData, files: filesData.files.map(sanitizeFileRecord) };
    }

    return { ok: res.ok, status: res.status, data };
  }

  async function handlePushFiles(req: RendererPushRequest): Promise<RendererPushResponse> {
    if (!req || typeof req !== 'object') {
      return { ok: false, error: 'Invalid push request' };
    }

    const grantIds = Array.isArray(req.grantIds)
      ? req.grantIds.filter((x) => typeof x === 'string' && x)
      : [];
    const fileIds = Array.isArray(req.fileIds)
      ? req.fileIds.filter((x) => typeof x === 'string' && x)
      : [];
    if (grantIds.length === 0 && fileIds.length === 0) {
      return { ok: false, error: 'No files selected to send' };
    }

    const targets =
      req.targetDeviceIds === 'all'
        ? ['all']
        : Array.isArray(req.targetDeviceIds)
          ? req.targetDeviceIds.filter((id) => typeof id === 'string' && id.length > 0)
          : [];
    if (targets.length === 0) {
      return { ok: false, error: 'No target device selected' };
    }

    // Resolve and validate all OS paths strictly in main process (never from renderer strings)
    const grantedPaths: string[] = [];
    for (const grantId of grantIds) {
      try {
        grantedPaths.push(consumeGrantFn(grantId));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Invalid file grant' };
      }
    }

    const validatedFileIds: string[] = [];
    for (const fileId of fileIds) {
      const resolved = await resolveAndValidateDownloadFile(fileId, deps);
      if (!resolved.ok) {
        return { ok: false, error: resolved.error };
      }
      validatedFileIds.push(fileId);
    }

    const baseUrl = `http://127.0.0.1:${deps.getServerPort()}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-droplan-token': deps.getLocalSecret(),
    };

    const allPushes: PushOfferSummary[] = [];
    for (const targetDeviceId of targets) {
      let serverGrantIds: string[] = [];
      if (grantedPaths.length > 0) {
        const grantRes = await fetchFn(`${baseUrl}/api/admin/push-grants`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ filePaths: grantedPaths }),
        });
        const grantBody = (await grantRes.json().catch(() => ({}))) as {
          grants?: Array<{ grantId: string }>;
          error?: string;
        };
        if (!grantRes.ok || !Array.isArray(grantBody.grants)) {
          return { ok: false, error: grantBody.error ?? 'Failed to authorize push grants' };
        }
        serverGrantIds = grantBody.grants.map((g) => g.grantId);
      }

      const pushRes = await fetchFn(`${baseUrl}/api/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          grantIds: serverGrantIds,
          fileIds: validatedFileIds,
          targetDeviceId,
        }),
      });
      const pushBody = (await pushRes.json().catch(() => ({}))) as {
        pushes?: PushOfferSummary[];
        error?: string;
      };
      if (!pushRes.ok) {
        return { ok: false, error: pushBody.error ?? 'Failed to send file to phone' };
      }
      if (Array.isArray(pushBody.pushes)) {
        allPushes.push(...pushBody.pushes);
      }
    }

    return { ok: true, pushes: allPushes };
  }

  function ensureSocketConnected(): { connected: boolean } {
    if (rendererSocket) {
      if (!rendererSocket.connected) {
        rendererSocket.connect();
      }
      return { connected: rendererSocket.connected };
    }

    const sock = socketFactory(`http://127.0.0.1:${deps.getServerPort()}`, {
      forceNew: true,
      reconnectionAttempts: Infinity,
      reconnectionDelayMax: 5000,
      transports: ['websocket', 'polling'],
      query: { type: 'renderer' },
      auth: (cb) => {
        cb({ token: deps.getLocalSecret() });
      },
    });

    sock.on('connect', () => {
      deps.emitToRenderer({ event: 'socket:connect' });
    });
    sock.on('disconnect', () => {
      deps.emitToRenderer({ event: 'socket:disconnect' });
    });
    for (const ev of ALLOWED_RELAY_EVENTS) {
      sock.on(ev, (payload: unknown) => {
        deps.emitToRenderer({
          event: ev,
          payload: sanitizeRendererEventPayload(ev, payload),
        });
      });
    }

    rendererSocket = sock;
    return { connected: sock.connected };
  }

  function disconnectSocket(): void {
    if (rendererSocket) {
      rendererSocket.disconnect();
      rendererSocket = null;
    }
  }

  return {
    handleApiRequest,
    handlePushFiles,
    ensureSocketConnected,
    disconnectSocket,
  };
}
