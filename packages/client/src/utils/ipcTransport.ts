import type {
  RendererApiRequest,
  RendererApiResponse,
  RendererPushRequest,
  RendererPushResponse,
  RendererSocketEvent,
} from '@droplan/types';

export interface IpcFetchResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

/**
 * Proxy an authenticated loopback HTTP request through the Electron main process.
 * No local secret or cross-origin fetch exists in the renderer.
 */
export async function ipcFetch(
  path: string,
  init?: { method?: RendererApiRequest['method']; body?: unknown }
): Promise<IpcFetchResponse> {
  if (typeof window === 'undefined' || !window.electron?.invoke) {
    return {
      ok: false,
      status: 503,
      json: async () => ({ error: 'Electron IPC unavailable' }),
    };
  }
  const method = init?.method ?? 'GET';
  const res = (await window.electron.invoke('app:apiRequest', {
    method,
    path,
    body: init?.body,
  })) as RendererApiResponse | undefined;

  if (!res) {
    return {
      ok: false,
      status: 502,
      json: async () => ({ error: 'Empty IPC response' }),
    };
  }

  return {
    ok: res.ok,
    status: res.status,
    json: async () => res.data,
  };
}

/**
 * Push granted local files or received file IDs via the Electron main process.
 */
export async function ipcPushFiles(req: RendererPushRequest): Promise<RendererPushResponse> {
  if (typeof window === 'undefined' || !window.electron?.invoke) {
    return { ok: false, error: 'Electron IPC unavailable' };
  }
  const res = (await window.electron.invoke('app:pushFiles', req)) as
    RendererPushResponse | undefined;
  return res ?? { ok: false, error: 'Failed to send file to phone' };
}

export interface RendererSocket {
  on: (event: string, listener: (payload: never) => void) => void;
  off: (event: string, listener: (payload: never) => void) => void;
  disconnect: () => void;
}

/**
 * Create a lightweight event bridge backed by Electron IPC (`server:event`) instead of a browser WebSocket.
 */
export function createIpcSocket(): RendererSocket {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();

  const onServerEvent = (_ipcEvent: unknown, data: unknown) => {
    const evt = data as RendererSocketEvent | undefined;
    if (!evt?.event) return;
    const set = listeners.get(evt.event);
    if (!set) return;
    for (const fn of set) {
      fn(evt.payload);
    }
  };

  if (typeof window !== 'undefined' && window.electron) {
    window.electron.on('server:event', onServerEvent);
    void window.electron.invoke('app:socketConnect');
  }

  return {
    on(event: string, listener: (payload: never) => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener as (payload: unknown) => void);
    },
    off(event: string, listener: (payload: never) => void) {
      const set = listeners.get(event);
      if (!set) return;
      set.delete(listener as (payload: unknown) => void);
    },
    disconnect() {
      listeners.clear();
      if (typeof window !== 'undefined' && window.electron) {
        window.electron.removeListener('server:event', onServerEvent);
        void window.electron.invoke('app:socketDisconnect');
      }
    },
  };
}
