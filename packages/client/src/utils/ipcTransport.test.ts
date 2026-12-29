import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIpcSocket, ipcFetch, ipcPushFiles } from './ipcTransport';

describe('Renderer IPC Transport (Zero-CORS)', () => {
  const prevWin = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    (globalThis as { window?: unknown }).window = prevWin;
  });

  it('forwards HTTP and push requests through window.electron.invoke without direct network fetch', async () => {
    const invoke = vi.fn(async (channel: string, payload: unknown) => {
      if (channel === 'app:apiRequest') {
        return { ok: true, status: 200, data: { files: [], echo: payload } };
      }
      if (channel === 'app:pushFiles') {
        return { ok: true, pushes: [] };
      }
      return null;
    });

    (globalThis as { window?: unknown }).window = {
      electron: { invoke, on: vi.fn(), removeListener: vi.fn() },
    };

    const res = await ipcFetch('/api/files');
    expect(res.ok).toBe(true);
    expect(await res.json()).toEqual({
      files: [],
      echo: { method: 'GET', path: '/api/files', body: undefined },
    });

    const pushRes = await ipcPushFiles({ grantIds: ['mp_1'], targetDeviceIds: ['d1'] });
    expect(pushRes.ok).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('subscribes and unsubscribes server:event listeners over IPC bridge', () => {
    const handlers = new Map<string, (e: unknown, d: unknown) => void>();
    const invoke = vi.fn(async () => ({ connected: true }));
    const on = vi.fn((ch: string, cb: (e: unknown, d: unknown) => void) => handlers.set(ch, cb));
    const removeListener = vi.fn((ch: string) => handlers.delete(ch));

    (globalThis as { window?: unknown }).window = {
      electron: { invoke, on, removeListener },
    };

    const sock = createIpcSocket();
    const received: unknown[] = [];
    sock.on('file:received', (p) => received.push(p));

    handlers.get('server:event')?.({}, { event: 'file:received', payload: { id: 'f1' } });
    expect(received).toEqual([{ id: 'f1' }]);

    sock.disconnect();
    expect(removeListener).toHaveBeenCalledWith('server:event', expect.any(Function));
    expect(invoke).toHaveBeenCalledWith('app:socketDisconnect');
  });
});
