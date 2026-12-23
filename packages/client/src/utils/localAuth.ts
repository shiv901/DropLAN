/**
 * Renderer local-secret helper.
 * Retrieves the per-launch secret via IPC (`app:getLocalSecret`) and attaches it
 * to loopback HTTP and Socket.IO requests without storing it on `window` or `window.electron`.
 */

export const LOCAL_SECRET_HEADER = 'X-DropLAN-Token';

let sessionSecret = '';

/** Re-invoke `app:getLocalSecret` from Electron main process (load and reconnect). */
export async function refreshLocalSecret(): Promise<string> {
  if (typeof window === 'undefined' || !window.electron?.invoke) {
    sessionSecret = '';
    return '';
  }
  try {
    const token = (await window.electron.invoke('app:getLocalSecret')) as unknown;
    sessionSecret = typeof token === 'string' ? token : '';
  } catch {
    sessionSecret = '';
  }
  return sessionSecret;
}

/** Return the in-memory secret, fetching it via IPC if not yet initialized. */
export async function getLocalSecret(): Promise<string> {
  if (sessionSecret) return sessionSecret;
  return refreshLocalSecret();
}

/** Fetch wrapper for Mac renderer API calls that injects `X-DropLAN-Token`. */
export async function localFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const token = await getLocalSecret();
  const headers = new Headers(init?.headers);
  if (token) {
    headers.set(LOCAL_SECRET_HEADER, token);
  }
  return fetch(input, { ...init, headers });
}
