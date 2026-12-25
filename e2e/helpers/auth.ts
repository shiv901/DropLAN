import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { rmSync } from 'fs';

export async function closeElectronApp(app: ElectronApplication | null): Promise<void> {
  if (!app) return;
  const proc = app.process();
  try {
    await Promise.race([
      app.evaluate(() => {
        const bridge = (globalThis as Record<string, unknown>)['__droplanE2E'] as
          { quitApp?: () => void } | undefined;
        bridge?.quitApp?.();
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
  } catch {
    /* process may already be exiting */
  }
  await Promise.race([app.close().catch(() => {}), new Promise<void>((r) => setTimeout(r, 1500))]);
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    try {
      proc.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    await new Promise<void>((resolve) => {
      if (proc.exitCode !== null || proc.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 1500);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

export function removeDirWithRetry(dirPath: string): void {
  rmSync(dirPath, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 });
}

export async function mintQrToken(baseUrl: string, localSecret: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/admin/qr`, {
    method: 'POST',
    headers: { 'x-droplan-token': localSecret },
  });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { token: string };
  expect(data.token).toBeTruthy();
  return data.token;
}

export async function approveAllPending(baseUrl: string, localSecret: string): Promise<number> {
  const listRes = await fetch(`${baseUrl}/api/devices/pending`, {
    headers: { 'x-droplan-token': localSecret },
  });
  expect(listRes.status).toBe(200);
  const { pending } = (await listRes.json()) as { pending: Array<{ id: string }> };
  for (const req of pending) {
    const appRes = await fetch(`${baseUrl}/api/devices/${encodeURIComponent(req.id)}/approve`, {
      method: 'POST',
      headers: { 'x-droplan-token': localSecret },
    });
    expect(appRes.status).toBe(200);
  }
  return pending.length;
}

export async function authenticatePhoneHttpWithApproval(
  baseUrl: string,
  pin: string,
  localSecret: string,
  ua = 'Mozilla/5.0 (iPhone)'
): Promise<string> {
  const authRes = await fetch(`${baseUrl}/api/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': ua },
    body: JSON.stringify({ code: pin }),
  });
  expect([200, 202]).toContain(authRes.status);
  const rawCookies = authRes.headers.getSetCookie?.() ?? [];
  let cookieHeader = rawCookies.map((c) => c.split(';')[0]).join('; ');
  expect(cookieHeader).toContain('droplan_sess=');

  if (authRes.status === 202) {
    await approveAllPending(baseUrl, localSecret);
    const pollRes = await fetch(`${baseUrl}/api/auth/pending`, {
      headers: { Cookie: cookieHeader, 'User-Agent': ua },
    });
    expect(pollRes.status).toBe(200);
    const pollBody = (await pollRes.json()) as { status: string };
    expect(pollBody.status).toBe('approved');
    const rotated = pollRes.headers.getSetCookie?.() ?? [];
    if (rotated.length > 0) {
      const map = new Map<string, string>();
      for (const pair of cookieHeader.split('; ').filter(Boolean)) {
        const eq = pair.indexOf('=');
        if (eq > 0) map.set(pair.slice(0, eq), pair.slice(eq + 1));
      }
      for (const raw of rotated) {
        const pair = raw.split(';')[0] ?? '';
        const eq = pair.indexOf('=');
        if (eq > 0) map.set(pair.slice(0, eq), pair.slice(eq + 1));
      }
      cookieHeader = Array.from(map.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }
  }

  return cookieHeader;
}

export async function openPhoneViaQrWithApproval(
  page: Page,
  baseUrl: string,
  localSecret: string
): Promise<void> {
  const token = await mintQrToken(baseUrl, localSecret);
  await page.goto(`${baseUrl}/?q=${encodeURIComponent(token)}`);
  // pending.html is served until approved; wait for heading if present, then approve via Mac API
  await approveAllPending(baseUrl, localSecret);
  await expect(page.locator('#conn-text')).toHaveText('Online', { timeout: 10_000 });
}
