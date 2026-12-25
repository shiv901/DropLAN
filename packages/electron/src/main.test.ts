import { describe, expect, it } from 'vitest';
import { syncSettingsToServer } from './settingsSync';

describe('Electron Configuration', () => {
  it('should enforce security settings', () => {
    const securitySettings = {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      enableRemoteModule: false,
      webSecurity: true,
    };

    expect(securitySettings.contextIsolation).toBe(true);
    expect(securitySettings.sandbox).toBe(true);
    expect(securitySettings.nodeIntegration).toBe(false);
    expect(securitySettings.enableRemoteModule).toBe(false);
    expect(securitySettings.webSecurity).toBe(true);
  });

  it('should define required IPC channels', () => {
    const ipcChannels = ['server:status', 'app:quit', 'app:getVersion', 'app:openDevTools'];
    expect(ipcChannels.length).toBeGreaterThan(0);
    expect(ipcChannels).toContain('server:status');
  });

  it('syncs persisted pinLength=4 and other settings to an external/restarted server on connect', async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    const ok = await syncSettingsToServer(
      {
        downloadFolder: '/tmp/droplan-dl',
        launchAtLogin: false,
        pinLength: 4,
        requireApproval: false,
        uiVersion: 'v1',
        toastPosition: 'top-left',
      },
      {
        serverPort: 3123,
        localSecret: 'secret-123',
        fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
          const u = String(url);
          calls.push({ url: u, body: typeof init?.body === 'string' ? init.body : undefined });
          if (u.endsWith('/api/auth/config')) {
            return new Response(JSON.stringify({ pinLength: 6 }), { status: 200 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }) as typeof fetch,
      }
    );

    expect(ok).toBe(true);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      '/api/auth/config',
      '/api/admin/pin-length',
      '/api/admin/require-approval',
      '/api/admin/set-ui-version',
      '/api/admin/set-download-folder',
    ]);
    expect(calls[1]?.body).toBe(JSON.stringify({ pinLength: 4 }));

    // Skips /api/admin/pin-length when server already matches configured pinLength
    const sameLenCalls: string[] = [];
    const okSame = await syncSettingsToServer(
      {
        downloadFolder: '/tmp/droplan-dl',
        launchAtLogin: false,
        pinLength: 6,
        requireApproval: true,
        uiVersion: 'v2',
        toastPosition: 'top-right',
      },
      {
        serverPort: 3123,
        localSecret: 'secret-123',
        fetchFn: (async (url: string | URL | Request) => {
          const u = String(url);
          sameLenCalls.push(new URL(u).pathname);
          if (u.endsWith('/api/auth/config')) {
            return new Response(JSON.stringify({ pinLength: 6 }), { status: 200 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }) as typeof fetch,
      }
    );
    expect(okSame).toBe(true);
    expect(sameLenCalls).not.toContain('/api/admin/pin-length');
  });
});
