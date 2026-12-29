import { test, expect } from '@playwright/test';
import { randomBytes } from 'crypto';
import { spawn, type ChildProcess } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { approveAllPending, mintQrToken } from './helpers/auth';

interface ServerHarness {
  baseUrl: string;
  pin: string;
  localSecret: string;
  dlDir: string;
  srcDir: string;
  close: () => Promise<void>;
}

async function startHarness(extraEnv: Record<string, string> = {}): Promise<ServerHarness> {
  const localSecret = randomBytes(32).toString('hex');
  const child: ChildProcess = spawn(
    process.execPath,
    [join(process.cwd(), 'e2e', 'test-server.mjs')],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DROPLAN_LOCAL_SECRET: localSecret, ...extraEnv },
    }
  );

  const boot = await new Promise<{ baseUrl: string; pin: string; dlDir: string; srcDir: string }>(
    (resolve, reject) => {
      let out = '';
      let err = '';
      child.once('error', reject);
      child.once('exit', (code) =>
        reject(new Error(`test-server exited (${String(code)}): ${err}`))
      );
      child.stderr?.on('data', (c: Buffer) => {
        err += c.toString('utf8');
      });
      child.stdout?.on('data', (c: Buffer) => {
        out += c.toString('utf8');
        const nl = out.indexOf('\n');
        if (nl >= 0) {
          resolve(JSON.parse(out.slice(0, nl)));
        }
      });
    }
  );

  return {
    ...boot,
    localSecret,
    close: async () => {
      if (child.exitCode === null && !child.killed) {
        await new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
          child.kill('SIGTERM');
          setTimeout(() => {
            if (child.exitCode === null) child.kill('SIGKILL');
            resolve();
          }, 3000);
        });
      }
      rmSync(boot.dlDir, { recursive: true, force: true });
      rmSync(boot.srcDir, { recursive: true, force: true });
    },
  };
}

test.describe('Phone Browser Strict CSP Verification (Chromium & WebKit)', () => {
  test('loads auth.html, pending.html, v2.html, and index.html through main flows with zero CSP violations', async ({
    page,
  }) => {
    const h = await startHarness();
    const cspViolations: string[] = [];
    const cspConsoleErrors: string[] = [];

    await page.addInitScript(() => {
      (window as unknown as { __cspViolations?: string[] }).__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
          `${e.violatedDirective}:${e.blockedURI}`
        );
      });
    });

    page.on('console', (msg) => {
      if (msg.type() === 'error' && /content security policy|csp|refused to/i.test(msg.text())) {
        cspConsoleErrors.push(msg.text());
      }
    });

    try {
      // 1. Pre-login auth.html — PIN boxes render, /api/info is NOT exposed in page
      await page.goto(h.baseUrl);
      await expect(page.locator('#pinRow')).toBeVisible();
      await expect(page.locator('.pin-box')).toHaveCount(h.pin.length);

      const favRes = await fetch(`${h.baseUrl}/favicon.svg`);
      expect(favRes.status).toBe(200);
      expect(favRes.headers.get('content-type') ?? '').toContain('image/svg+xml');

      // Submit PIN digits manually to exercise auth.html flow -> lands on pending.html
      const digits = h.pin.split('');
      for (let i = 0; i < digits.length; i++) {
        await page.locator(`#p${i}`).fill(digits[i] ?? '');
      }

      // 2. pending.html
      await expect(page.getByText('Waiting for approval on your Mac')).toBeVisible({
        timeout: 10_000,
      });
      await approveAllPending(h.baseUrl, h.localSecret);

      // 3. v2.html
      await expect(page.locator('#conn-text')).toHaveText('Online', { timeout: 10_000 });
      await expect(page.locator('#host-label')).toContainText('Connected to');
      await page.getByRole('tab', { name: 'Mac files' }).click();
      await expect(page.locator('#panel-macfiles')).toBeVisible();
      await page.getByRole('tab', { name: 'Transfers' }).click();

      // Single-use QR token route (?q=) works for an already-approved session / new token check
      const qrToken = await mintQrToken(h.baseUrl, h.localSecret);
      await page.goto(`${h.baseUrl}/?q=${encodeURIComponent(qrToken)}`);
      await expect(page.locator('#conn-text')).toHaveText('Online', { timeout: 10_000 });

      // 4. V1 index.html
      await page.goto(`${h.baseUrl}/?ui=v1`);
      await expect(page.locator('#drop-zone')).toBeVisible();
      await expect(page.locator('#host-label')).not.toHaveText('');

      const collected = await page.evaluate(
        () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? []
      );
      cspViolations.push(...collected);
      expect(cspViolations).toEqual([]);
      expect(cspConsoleErrors).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test('shows Android APK download banner strictly on Android UA with CSP clean and hides after dismiss or on non-Android UA', async ({
    browser,
  }) => {
    const tmpApkDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-apk-'));
    const fakeApkPath = join(tmpApkDir, 'DropLAN-test.apk');
    const fakeApkBytes = 'PK\x03\x04e2e-android-apk-content';
    writeFileSync(fakeApkPath, fakeApkBytes, 'utf8');

    const h = await startHarness({ DROPLAN_ANDROID_APK_PATH: fakeApkPath });
    try {
      // Unauthenticated request to APK endpoints fails closed (401)
      const unauthContext = await browser.newContext();
      try {
        const unauthInfo = await unauthContext.request.get(`${h.baseUrl}/api/android/apk/info`);
        expect(unauthInfo.status()).toBe(401);
        const unauthApk = await unauthContext.request.get(`${h.baseUrl}/api/android/apk`);
        expect(unauthApk.status()).toBe(401);
      } finally {
        await unauthContext.close();
      }

      // 1. Android User-Agent sees the banner, can download the APK, and Dismiss persists per session
      const androidCtx = await browser.newContext({
        userAgent:
          'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
        acceptDownloads: true,
      });
      const androidPage = await androidCtx.newPage();
      const cspViolations: string[] = [];
      androidPage.on('console', (msg) => {
        if (msg.type() === 'error' && /content security policy/i.test(msg.text())) {
          cspViolations.push(msg.text());
        }
      });

      const androidToken = await mintQrToken(h.baseUrl, h.localSecret);
      await androidPage.goto(`${h.baseUrl}/?q=${encodeURIComponent(androidToken)}`);
      await expect(androidPage.getByText('Waiting for approval on your Mac')).toBeVisible({
        timeout: 10_000,
      });
      await approveAllPending(h.baseUrl, h.localSecret);
      await expect(androidPage.locator('#conn-text')).toHaveText('Online', { timeout: 10_000 });

      const banner = androidPage.locator('#android-apk-banner');
      await expect(banner).toBeVisible({ timeout: 10_000 });
      await expect(banner).toContainText('DropLAN for Android');

      const [download] = await Promise.all([
        androidPage.waitForEvent('download'),
        androidPage.locator('#android-apk-download').click(),
      ]);
      expect(download.suggestedFilename()).toMatch(/^DropLAN-.*\.apk$/);

      const authenticatedApkResp = await androidPage.request.get(`${h.baseUrl}/api/android/apk`);
      expect(authenticatedApkResp.status()).toBe(200);
      expect(authenticatedApkResp.headers()['content-type']).toBe(
        'application/vnd.android.package-archive'
      );
      expect(await authenticatedApkResp.text()).toBe(fakeApkBytes);

      // Dismiss hides banner across reload in the same session
      await androidPage.getByRole('button', { name: 'Dismiss Android app banner' }).click();
      await expect(banner).toBeHidden();
      await androidPage.reload();
      await expect(androidPage.locator('#conn-text')).toHaveText('Online', { timeout: 10_000 });
      await expect(banner).toBeHidden();
      expect(cspViolations).toEqual([]);
      await androidCtx.close();

      // 2. Non-Android User-Agent (iPhone Safari) never sees the Android APK banner
      const iosCtx = await browser.newContext({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
      });
      const iosPage = await iosCtx.newPage();
      const iosToken = await mintQrToken(h.baseUrl, h.localSecret);
      await iosPage.goto(`${h.baseUrl}/?q=${encodeURIComponent(iosToken)}`);
      await approveAllPending(h.baseUrl, h.localSecret);
      await expect(iosPage.locator('#conn-text')).toHaveText('Online', { timeout: 10_000 });
      await expect(iosPage.locator('#android-apk-banner')).toBeHidden();
      await iosCtx.close();
    } finally {
      await h.close();
      rmSync(tmpApkDir, { recursive: true, force: true });
    }
  });
});
