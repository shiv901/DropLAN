import { test, expect } from '@playwright/test';
import { randomBytes } from 'crypto';
import { spawn, type ChildProcess } from 'child_process';
import { rmSync } from 'fs';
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

async function startHarness(): Promise<ServerHarness> {
  const localSecret = randomBytes(32).toString('hex');
  const child: ChildProcess = spawn(
    process.execPath,
    [join(process.cwd(), 'e2e', 'test-server.mjs')],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DROPLAN_LOCAL_SECRET: localSecret },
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
});
