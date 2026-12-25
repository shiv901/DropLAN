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
import { mkdtempSync, mkdirSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { mintQrToken } from './helpers/auth';

const require = createRequire(__filename);
const electronExecutablePath = require('electron') as unknown as string;

async function closeElectronApp(app: ElectronApplication | null): Promise<void> {
  if (!app) return;
  const proc = app.process();
  try {
    await Promise.race([
      app.evaluate(() => {
        const bridge = (globalThis as Record<string, unknown>)['__droplanE2E'] as
          | { quitApp?: () => void }
          | undefined;
        bridge?.quitApp?.();
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
  } catch {
    /* ignore */
  }
  if (proc && proc.exitCode === null) {
    try {
      proc.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
  await Promise.race([app.close().catch(() => {}), new Promise<void>((r) => setTimeout(r, 1000))]);
}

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

test.describe('Security Batch 3 E2E (F-04, F-05, F-09, F-11)', () => {
  test('enforces 6-digit default PIN, 0700/0600 file modes, log redaction, single-use QR, Mac approval UI, and Disconnect revocation', async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const userDataDir = mkdtempSync(join(tmpdir(), 'droplan-b3-ud-'));
    const dlDir = mkdtempSync(join(tmpdir(), 'droplan-b3-dl-'));
    mkdirSync(dlDir, { recursive: true });

    const localSecret = randomBytes(32).toString('hex');
    const cleanEnv = { ...process.env };
    delete cleanEnv['VITE_DEV_SERVER_URL'];
    delete cleanEnv['NODE_ENV'];

    let electronApp: ElectronApplication | null = null;
    const stdoutLogs: string[] = [];

    try {
      const port = await allocateFreePort();
      electronApp = await electron.launch({
        executablePath: electronExecutablePath,
        args: [join(process.cwd(), 'dist', 'electron', 'main.js')],
        env: {
          ...cleanEnv,
          SERVER_PORT: String(port),
          DROPLAN_USER_DATA: userDataDir,
          DROPLAN_LOCAL_SECRET: localSecret,
        },
      });

      electronApp.process()?.stdout?.on('data', (c: Buffer) => {
        stdoutLogs.push(c.toString('utf8'));
      });
      electronApp.process()?.stderr?.on('data', (c: Buffer) => {
        stdoutLogs.push(c.toString('utf8'));
      });

      const win: Page = await electronApp.firstWindow();
      await expect(win.getByRole('heading', { name: 'Transfers' })).toBeVisible();
      const baseUrl = `http://127.0.0.1:${port}`;

      // Fresh install defaults to 6-digit PIN
      await expect
        .poll(async () => {
          try {
            const res = await fetch(`${baseUrl}/api/session-code`, {
              headers: { 'x-droplan-token': localSecret },
            });
            if (!res.ok) return '';
            const d = (await res.json()) as { code?: string };
            return /^\d{6}$/.test(d.code ?? '') ? (d.code as string) : '';
          } catch {
            return '';
          }
        })
        .toMatch(/^\d{6}$/);

      const pin = (
        (await (
          await fetch(`${baseUrl}/api/session-code`, {
            headers: { 'x-droplan-token': localSecret },
          })
        ).json()) as { code: string }
      ).code;
      expect(pin).toMatch(/^\d{6}$/);

      // Persist settings once via SettingsDrawer (toggle toastPosition to trigger save) -> verify 0700 dir & 0600 settings.json
      await win.locator('#settings-btn').click();
      await expect(win.getByRole('dialog', { name: 'Settings' })).toBeVisible();
      await win.getByText('Top Left', { exact: true }).click();
      await expect(win.locator('.settings-saved-toast')).toBeVisible();
      await win.getByRole('button', { name: 'Close settings' }).click();

      const udMode = statSync(userDataDir).mode & 0o777;
      const sfMode = statSync(join(userDataDir, 'settings.json')).mode & 0o777;
      expect(udMode).toBe(0o700);
      expect(sfMode).toBe(0o600);

      // Verify pre-login endpoints do not leak hostname or info
      const preInfo = await fetch(`${baseUrl}/api/info`);
      expect(preInfo.status).toBe(401);
      const preStatus = await fetch(`${baseUrl}/api/status`);
      expect(preStatus.status).toBe(401);
      const healthBody = (await (await fetch(`${baseUrl}/api/health`)).json()) as Record<
        string,
        unknown
      >;
      expect(healthBody).toEqual({ status: 'ok' });

      // Open phone browser context, redeem single-use ?q= token
      const phoneCtx = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone) Safari/604.1' });
      const phonePage = await phoneCtx.newPage();

      // Legacy ?c=PIN URL must not authenticate
      await phonePage.goto(`${baseUrl}/?c=${pin}`);
      await expect(phonePage.locator('#pinRow')).toBeVisible();

      const qrToken = await mintQrToken(baseUrl, localSecret);
      await phonePage.goto(`${baseUrl}/?q=${encodeURIComponent(qrToken)}`);

      // Lands on pending.html until Mac clicks Allow
      await expect(phonePage.getByText('Waiting for approval on your Mac')).toBeVisible();

      // Mac sidebar displays approval request with Allow / Deny / Block
      const approvalCard = win.locator('.v2-approval-card').first();
      await expect(approvalCard).toBeVisible();
      await expect(approvalCard).toContainText('iPhone, Safari');
      await expect(approvalCard).toContainText('127.0.0.1');

      // Single-use QR token cannot be redeemed a second time
      const reuseRes = await fetch(`${baseUrl}/?q=${encodeURIComponent(qrToken)}`, {
        redirect: 'manual',
      });
      expect(reuseRes.status).toBe(401);

      // Mac clicks Allow -> phone automatically redirects to V2 Online with Mac hostname
      await approvalCard.getByRole('button', { name: 'Allow' }).click();
      await expect(phonePage.locator('#conn-text')).toHaveText('Online', { timeout: 10_000 });
      await expect(phonePage.locator('#host-label')).toContainText('Connected to');
      await expect(approvalCard).toBeHidden();

      // Mac clicks Disconnect on the connected device -> phone transitions to Session expired
      const discBtn = win.getByRole('button', { name: /^Disconnect / }).first();
      await expect(discBtn).toBeVisible();
      await discBtn.click();
      await expect(phonePage.locator('#conn-text')).toHaveText('Session expired', {
        timeout: 10_000,
      });

      await phoneCtx.close();

      // Packaged/non-dev stdout+stderr logs never expose PIN, localSecret, or QR token
      const combinedLogs = stdoutLogs.join('\n');
      expect(combinedLogs).not.toContain(pin);
      expect(combinedLogs).not.toContain(localSecret);
      expect(combinedLogs).not.toContain(qrToken);

      // Switch to 4-digit PIN in Settings, restart server/app, and verify 4-digit PIN persists
      await win.locator('#settings-btn').click();
      await expect(win.getByRole('dialog', { name: 'Settings' })).toBeVisible();
      await win.getByText('4-digit').click();
      await expect(win.locator('.settings-saved-toast')).toBeVisible();
      await win.getByRole('button', { name: 'Close settings' }).click();
      await expect(win.locator('.v2-pin-digit-plain')).toHaveCount(4);

      await closeElectronApp(electronApp);
      electronApp = null;

      const port2 = await allocateFreePort();
      const localSecret2 = randomBytes(32).toString('hex');
      electronApp = await electron.launch({
        executablePath: electronExecutablePath,
        args: [join(process.cwd(), 'dist', 'electron', 'main.js')],
        env: {
          ...cleanEnv,
          SERVER_PORT: String(port2),
          DROPLAN_USER_DATA: userDataDir,
          DROPLAN_LOCAL_SECRET: localSecret2,
        },
      });
      const win2 = await electronApp.firstWindow();
      await expect(win2.getByRole('heading', { name: 'Transfers' })).toBeVisible();
      await expect(win2.locator('.v2-pin-digit-plain')).toHaveCount(4);
      const pin2 = (
        (await (
          await fetch(`http://127.0.0.1:${port2}/api/session-code`, {
            headers: { 'x-droplan-token': localSecret2 },
          })
        ).json()) as { code: string }
      ).code;
      expect(pin2).toMatch(/^\d{4}$/);
    } finally {
      await closeElectronApp(electronApp);
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(dlDir, { recursive: true, force: true });
    }
  });
});
