import {
  _electron as electron,
  test,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { randomBytes } from 'crypto';
import { createServer } from 'net';
import { createRequire } from 'module';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { closeElectronApp, removeDirWithRetry } from './helpers/auth';

const require = createRequire(__filename);
const electronExecutablePath = require('electron') as unknown as string;

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not allocate free port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

test.describe('Security Batch 4 E2E (F-07 Electron 45 & Runtime Hardening)', () => {
  test('enforces OS sandbox, strict app://droplan CSP, navigation/window/permission locks, and runtime security audit', async () => {
    test.setTimeout(60_000);
    const userDataDir = mkdtempSync(join(tmpdir(), 'droplan-b4-ud-'));
    const localSecret = randomBytes(32).toString('hex');
    const cleanEnv = { ...process.env };
    delete cleanEnv['VITE_DEV_SERVER_URL'];
    delete cleanEnv['NODE_ENV'];

    let electronApp: ElectronApplication | null = null;

    try {
      const port = await allocateFreePort();
      const httpsPort = await allocateFreePort();
      electronApp = await electron.launch({
        executablePath: electronExecutablePath,
        args: [join(process.cwd(), 'dist', 'electron', 'main.js')],
        env: {
          ...cleanEnv,
          SERVER_PORT: String(port),
          HTTPS_PORT: String(httpsPort),
          DROPLAN_USER_DATA: userDataDir,
          DROPLAN_LOCAL_SECRET: localSecret,
        },
      });

      const consoleErrors: string[] = [];
      await electronApp.context().addInitScript(() => {
        (window as unknown as Record<string, unknown>)['__cspViolations'] = [];
        window.addEventListener('securitypolicyviolation', (ev) => {
          const list = (window as unknown as Record<string, unknown>)[
            '__cspViolations'
          ] as string[];
          list.push(`${ev.violatedDirective}:${ev.blockedURI}`);
        });
      });

      const win: Page = await electronApp.firstWindow();
      win.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      });

      await expect(win.getByRole('heading', { name: 'Transfers' })).toBeVisible();
      await expect(win.locator('.v2-pin-digits')).toBeVisible();

      // 1) Renderer serves from custom app://droplan protocol
      expect(win.url()).toBe('app://droplan/index.html');

      // 2) Live BrowserWindow WebPreferences enforce sandbox & isolation
      const livePrefs = await electronApp.evaluate(() => {
        const bridge = (globalThis as Record<string, unknown>)['__droplanE2E'] as {
          getLastWebPreferences: () => Record<string, unknown> | undefined;
          getSecurityReport: () => {
            valid: boolean;
            appOrigin: string;
            checks: Array<{ id: string; status: boolean; applicable: boolean }>;
            violations: string[];
          };
        };
        return {
          prefs: bridge.getLastWebPreferences(),
          report: bridge.getSecurityReport(),
        };
      });

      expect(livePrefs.prefs?.['sandbox']).toBe(true);
      expect(livePrefs.prefs?.['contextIsolation']).toBe(true);
      expect(livePrefs.prefs?.['nodeIntegration']).toBe(false);
      expect(livePrefs.prefs?.['webSecurity']).toBe(true);
      expect(livePrefs.prefs?.['allowRunningInsecureContent']).toBe(false);
      expect(livePrefs.prefs?.['webviewTag']).toBe(false);

      expect(livePrefs.report.valid).toBe(true);
      expect(livePrefs.report.appOrigin).toBe('app://droplan');
      expect(livePrefs.report.violations).toEqual([]);
      for (const chk of livePrefs.report.checks.filter((c) => c.applicable)) {
        expect(chk.status).toBe(true);
      }

      // 3) Preload surface exact snapshot & zero Node leakage
      const surface = await win.evaluate(() => ({
        electronKeys: Object.keys(
          ((window as unknown as Record<string, unknown>)['electron'] as object) ?? {}
        ).sort(),
        hasRequire:
          typeof (window as unknown as Record<string, unknown>)['require'] !== 'undefined',
        hasProcess:
          typeof (window as unknown as Record<string, unknown>)['process'] !== 'undefined',
      }));
      expect(surface.electronKeys).toEqual(['getPathForFile', 'invoke', 'on', 'removeListener']);
      expect(surface.hasRequire).toBe(false);
      expect(surface.hasProcess).toBe(false);

      // 4) Zero CSP violations during full app render
      const cspViolations = await win.evaluate(
        () =>
          ((window as unknown as Record<string, unknown>)['__cspViolations'] as
            string[] | undefined) ?? []
      );
      expect(cspViolations).toEqual([]);
      expect(consoleErrors.filter((m) => /Content Security Policy|Refused to/i.test(m))).toEqual(
        []
      );

      // 5) Off-origin navigation is blocked by will-navigate
      await win.evaluate(() => {
        window.location.href = 'https://example.com/';
      });
      await expect.poll(() => win.url(), { timeout: 2000 }).toBe('app://droplan/index.html');

      // 6) window.open is denied by setWindowOpenHandler
      const openResult = await win.evaluate(() => {
        const opened = window.open('https://example.com/', '_blank');
        return opened === null;
      });
      expect(openResult).toBe(true);
      expect(electronApp.windows().length).toBe(1);

      // 7) Browser permission requests are denied by session permission handlers
      const permDenied = await win.evaluate(async () => {
        let notifPerm = 'unknown';
        try {
          if (typeof Notification?.requestPermission === 'function') {
            notifPerm = await Notification.requestPermission();
          }
        } catch {
          notifPerm = 'error';
        }
        let mediaDenied = false;
        try {
          await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch {
          mediaDenied = true;
        }
        return { notifPerm, mediaDenied };
      });
      expect(permDenied.notifPerm).toBe('denied');
      expect(permDenied.mediaDenied).toBe(true);

      // 8) Server enforces Zero-CORS (rejects null, file://, AND app://droplan cross-origin preflights/requests)
      const baseUrl = `http://127.0.0.1:${port}`;
      const nullOriginRes = await fetch(`${baseUrl}/api/shutdown`, {
        method: 'POST',
        headers: { Origin: 'null', 'x-droplan-token': localSecret },
      });
      expect(nullOriginRes.status).toBe(403);

      const fileOriginRes = await fetch(`${baseUrl}/api/shutdown`, {
        method: 'POST',
        headers: { Origin: 'file://', 'x-droplan-token': localSecret },
      });
      expect(fileOriginRes.status).toBe(403);

      const appPreflightRes = await fetch(`${baseUrl}/api/session-code`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'app://droplan',
          'Access-Control-Request-Method': 'GET',
        },
      });
      expect(appPreflightRes.status).toBe(403);
      expect(appPreflightRes.headers.get('access-control-allow-origin')).toBeNull();

      // 9) Raw filePaths on /api/push are rejected cleanly; app:apiRequest & app:getLocalSecret boundaries hold
      const rawPushRes = await fetch(`${baseUrl}/api/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
        body: JSON.stringify({ filePaths: ['/etc/hosts'], targetDeviceId: 'all' }),
      });
      expect(rawPushRes.status).toBe(400);

      const blockedSecretCall = await win.evaluate(async () => {
        try {
          await (
            window as unknown as { electron: { invoke: (ch: string) => Promise<unknown> } }
          ).electron.invoke('app:getLocalSecret');
          return 'leaked';
        } catch (err) {
          return err instanceof Error ? err.message : 'rejected';
        }
      });
      expect(blockedSecretCall).toMatch(/not allowed/i);
    } finally {
      await closeElectronApp(electronApp);
      removeDirWithRetry(userDataDir);
    }
  });
});
