import { test, expect, type Page } from '@playwright/test';
import { openPhoneViaQrWithApproval } from './helpers/auth';
import { randomBytes } from 'crypto';
import { spawn, type ChildProcess } from 'child_process';
import { rmSync, writeFileSync } from 'fs';
import { join } from 'path';

interface ServerHarness {
  baseUrl: string;
  pin: string;
  localSecret: string;
  dlDir: string;
  srcDir: string;
  clearPushOffers: () => Promise<void>;
  close: () => Promise<void>;
}

let harness: ServerHarness | undefined;

async function startHarness(): Promise<ServerHarness> {
  const localSecret = randomBytes(32).toString('hex');
  const serverScript = join(process.cwd(), 'e2e', 'test-server.mjs');
  const child: ChildProcess = spawn(process.execPath, [serverScript], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DROPLAN_LOCAL_SECRET: localSecret },
  });

  const bootInfo = await new Promise<{
    baseUrl: string;
    pin: string;
    dlDir: string;
    srcDir: string;
  }>((resolve, reject) => {
    let stdoutBuf = '';
    let stderrBuf = '';

    const onError = (err: Error) => reject(err);
    const onExit = (code: number | null) =>
      reject(new Error(`test-server exited prematurely (${String(code)}): ${stderrBuf}`));

    child.once('error', onError);
    child.once('exit', onExit);
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const nl = stdoutBuf.indexOf('\n');
      if (nl >= 0) {
        child.off('error', onError);
        child.off('exit', onExit);
        resolve(
          JSON.parse(stdoutBuf.slice(0, nl)) as {
            baseUrl: string;
            pin: string;
            dlDir: string;
            srcDir: string;
          }
        );
      }
    });
  });

  return {
    ...bootInfo,
    localSecret,
    clearPushOffers: async () => {
      const res = await fetch(`${bootInfo.baseUrl}/__e2e/clear-pushes`, { method: 'POST' });
      expect(res.status).toBe(200);
    },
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
      rmSync(bootInfo.dlDir, { recursive: true, force: true });
      rmSync(bootInfo.srcDir, { recursive: true, force: true });
    },
  };
}

function getHarness(): ServerHarness {
  if (!harness) throw new Error('Test harness not started');
  return harness;
}

function makeTempFiles(count: number, prefix: string): Array<{ name: string; path: string }> {
  const h = getHarness();
  const out: Array<{ name: string; path: string }> = [];
  for (let i = 1; i <= count; i++) {
    const name = `${prefix}-${i}.txt`;
    const filePath = join(h.srcDir, name);
    writeFileSync(filePath, `payload for ${name} #${i}\n`.repeat(16));
    out.push({ name, path: filePath });
  }
  return out;
}

async function pushFilesFromMac(
  filePaths: string[],
  targetDeviceId = 'all'
): Promise<Array<{ token: string; name: string }>> {
  const h = getHarness();
  const grantRes = await fetch(`${h.baseUrl}/api/admin/push-grants`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-droplan-token': h.localSecret },
    body: JSON.stringify({ filePaths }),
  });
  expect(grantRes.status).toBe(200);
  const { grants } = (await grantRes.json()) as { grants: Array<{ grantId: string }> };

  const res = await fetch(`${h.baseUrl}/api/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-droplan-token': h.localSecret },
    body: JSON.stringify({ grantIds: grants.map((g) => g.grantId), targetDeviceId }),
  });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { pushes: Array<{ token: string; name: string }> };
  return data.pushes;
}

async function openAuthenticatedPhone(page: Page): Promise<void> {
  const h = getHarness();
  await openPhoneViaQrWithApproval(page, h.baseUrl, h.localSecret);
}

test.describe('Phone v2.html Push & Upload Collapsible Groups', () => {
  test.beforeAll(async () => {
    harness = await startHarness();
  });

  test.beforeEach(async () => {
    await getHarness().clearPushOffers();
  });

  test.afterAll(async () => {
    if (harness) await harness.close();
  });

  test('1. 3 files: expanded by default, individual Save downloads 1 file, Save remaining downloads rest', async ({
    page,
  }) => {
    await openAuthenticatedPhone(page);
    const files = makeTempFiles(3, 'trio');
    await pushFilesFromMac(files.map((f) => f.path));

    const groupCard = page.locator('#timeline-list [data-group-id]');
    await expect(groupCard).toHaveCount(1);
    const headerBtn = groupCard.locator('.group-header-btn');
    await expect(headerBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(headerBtn).toContainText('3 files');
    await expect(groupCard.getByRole('button', { name: 'Save all', exact: true })).toBeVisible();

    const rows = groupCard.getByRole('listitem');
    await expect(rows).toHaveCount(3);
    for (const f of files) {
      await expect(groupCard.getByText(f.name)).toBeVisible();
    }

    const downloadedNames: string[] = [];
    page.on('download', (dl) => {
      downloadedNames.push(dl.suggestedFilename());
    });

    const secondRow = rows.nth(1);
    const dlPromise = page.waitForEvent('download');
    await secondRow.getByRole('link', { name: 'Save', exact: true }).click();
    const dl = await dlPromise;
    expect(dl.suggestedFilename()).toBe(files[1]?.name);
    expect(downloadedNames).toEqual([files[1]!.name]);

    await expect(secondRow).toContainText('Download started');
    await expect(secondRow.getByRole('link', { name: 'Save again' })).toBeVisible();
    await expect(
      groupCard.getByRole('button', { name: 'Save remaining (2)', exact: true })
    ).toBeVisible();

    const remWait1 = page.waitForEvent('download');
    const remWait2 = page.waitForEvent('download');
    await groupCard.getByRole('button', { name: 'Save remaining (2)', exact: true }).click();
    await Promise.all([remWait1, remWait2]);

    await expect
      .poll(() => downloadedNames.slice().sort())
      .toEqual(files.map((f) => f.name).sort());
    await expect(
      groupCard.getByRole('button', { name: 'Save all again', exact: true })
    ).toBeVisible();
    for (let i = 0; i < 3; i++) {
      await expect(rows.nth(i).getByRole('link', { name: 'Save again' })).toBeVisible();
    }
  });

  test('2. 5 files: collapsed with preview line, Save all does not toggle, expand reveals 5 rows', async ({
    page,
  }) => {
    await openAuthenticatedPhone(page);
    const files = makeTempFiles(5, 'quintet');
    await pushFilesFromMac(files.map((f) => f.path));

    const groupCard = page.locator('#timeline-list [data-group-id]');
    await expect(groupCard).toHaveCount(1);
    const headerBtn = groupCard.locator('.group-header-btn');
    await expect(headerBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(headerBtn).toContainText('5 files');

    const preview = groupCard.locator('.group-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText(`${files[0]!.name}, ${files[1]!.name} +3 more`);

    const rows = groupCard.getByRole('listitem');
    await expect(rows.first()).toBeHidden();

    const saveAllBtn = groupCard.getByRole('button', { name: 'Save all', exact: true });
    await saveAllBtn.click();
    await expect(headerBtn).toHaveAttribute('aria-expanded', 'false');

    await headerBtn.click();
    await expect(headerBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(rows).toHaveCount(5);
    await expect(rows.nth(4)).toBeVisible();
  });

  test('3. 1 file: renders ungrouped single card with Save and no Save all', async ({ page }) => {
    await openAuthenticatedPhone(page);
    const [single] = makeTempFiles(1, 'solo');
    await pushFilesFromMac([single!.path]);

    await expect(page.locator('#timeline-list [data-group-id]')).toHaveCount(0);
    await expect(page.locator('#timeline-list').getByText(single!.name)).toBeVisible();
    await expect(page.locator('#timeline-list').getByRole('link', { name: 'Save' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Save all|Save remaining/ })).toHaveCount(0);
  });

  test('4. Cancel one file from Mac updates only that row and updates header live count', async ({
    page,
  }) => {
    await openAuthenticatedPhone(page);
    const files = makeTempFiles(3, 'cancel');
    const pushes = await pushFilesFromMac(files.map((f) => f.path));

    const groupCard = page.locator('#timeline-list [data-group-id]');
    const rows = groupCard.getByRole('listitem');
    await expect(rows).toHaveCount(3);
    await expect(groupCard.locator('.group-header-btn')).toContainText('3 files');

    const delRes = await fetch(`${getHarness().baseUrl}/api/push/${pushes[1]!.token}`, {
      method: 'DELETE',
      headers: { 'x-droplan-token': getHarness().localSecret },
    });
    expect(delRes.status).toBe(200);

    await expect(rows.nth(1)).toContainText('Cancelled by Mac');
    await expect(rows.nth(1).getByRole('link')).toHaveCount(0);
    await expect(rows.nth(0).getByRole('link', { name: 'Save', exact: true })).toBeVisible();
    await expect(rows.nth(2).getByRole('link', { name: 'Save', exact: true })).toBeVisible();
    await expect(groupCard.locator('.group-header-btn')).toContainText('2 files');
    await expect(page.locator('#nav-macfiles-badge')).toHaveText('2');
  });

  test('5. Expiry with Playwright clock turns rows Expired and updates header', async ({
    page,
  }) => {
    await page.clock.install({ time: Date.now() });
    await openAuthenticatedPhone(page);

    const files = makeTempFiles(2, 'expire');
    await pushFilesFromMac(files.map((f) => f.path));

    const groupCard = page.locator('#timeline-list [data-group-id]');
    await expect(groupCard).toHaveCount(1);
    await expect(groupCard.getByRole('button', { name: 'Save all', exact: true })).toBeVisible();

    await page.clock.fastForward(16 * 60 * 1000);

    await expect(groupCard).toContainText('Expired');
    await expect(groupCard.getByRole('button', { name: /Save all/ })).toHaveCount(0);
    const rows = groupCard.getByRole('listitem');
    await expect(rows.nth(0)).toContainText('Expired');
    await expect(rows.nth(1)).toContainText('Expired');
    await expect(page.locator('#nav-macfiles-badge')).not.toHaveClass(/visible/);
  });

  test('6. Reconnect preserves group state and user collapse choice with zero duplicate groups', async ({
    context,
    page,
  }) => {
    await openAuthenticatedPhone(page);
    const files = makeTempFiles(4, 'recon');
    await pushFilesFromMac(files.map((f) => f.path));

    const groupCard = page.locator('#timeline-list [data-group-id]');
    const headerBtn = groupCard.locator('.group-header-btn');
    await expect(headerBtn).toHaveAttribute('aria-expanded', 'false');

    await headerBtn.click();
    await expect(headerBtn).toHaveAttribute('aria-expanded', 'true');
    const dlWait = page.waitForEvent('download');
    await groupCard.getByRole('listitem').first().getByRole('link', { name: 'Save' }).click();
    await dlWait;
    await expect(
      groupCard.getByRole('button', { name: 'Save remaining (3)', exact: true })
    ).toBeVisible();

    await context.setOffline(true);
    await expect(page.locator('#conn-text')).toHaveText("Can't reach the Mac");

    await context.setOffline(false);
    await expect(page.locator('#conn-text')).toHaveText('Online');

    await expect(groupCard).toHaveCount(1);
    await expect(headerBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(groupCard.getByRole('listitem')).toHaveCount(4);
    await expect(groupCard.getByRole('listitem').first()).toContainText('Download started');
    await expect(
      groupCard.getByRole('button', { name: 'Save remaining (3)', exact: true })
    ).toBeVisible();
  });

  test('7. Same group appears in Transfers and Mac files and saving in one updates both', async ({
    page,
  }) => {
    await openAuthenticatedPhone(page);
    const files = makeTempFiles(3, 'sync');
    await pushFilesFromMac(files.map((f) => f.path));

    await expect(page.locator('#nav-macfiles-badge')).toHaveText('3');

    await page.locator('#tab-macfiles').click();
    const mfGroup = page.locator('#macfiles-waiting-section [data-group-id]');
    await expect(mfGroup).toHaveCount(1);
    await expect(page.locator('#macfiles-waiting-section')).toContainText('Waiting for you (3)');

    const dlWait = page.waitForEvent('download');
    await mfGroup.getByRole('listitem').first().getByRole('link', { name: 'Save' }).click();
    await dlWait;

    await expect(page.locator('#macfiles-waiting-section')).toContainText('Waiting for you (2)');
    await expect(
      mfGroup.getByRole('button', { name: 'Save remaining (2)', exact: true })
    ).toBeVisible();

    await page.locator('#tab-transfers').click();
    await expect(page.locator('#nav-macfiles-badge')).toHaveText('2');
    const trGroup = page.locator('#timeline-list [data-group-id]');
    await expect(trGroup).toHaveCount(1);
    await expect(trGroup.getByRole('listitem').first()).toContainText('Download started');
    await expect(
      trGroup.getByRole('button', { name: 'Save remaining (2)', exact: true })
    ).toBeVisible();
  });

  test('8. Upload group for > 3 files renders overall progress and expandable per-file rows', async ({
    page,
  }) => {
    await openAuthenticatedPhone(page);
    const uploadFiles = makeTempFiles(4, 'up');

    let releaseUploads: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseUploads = resolve;
    });
    let intercepted = 0;
    await page.route('**/api/upload', async (route) => {
      intercepted += 1;
      await gate;
      await route.continue();
    });

    await page.locator('#files-input').setInputFiles(uploadFiles.map((f) => f.path));

    const upGroup = page.locator('#timeline-list [data-group-id]');
    await expect(upGroup).toHaveCount(1);
    const headerBtn = upGroup.locator('.group-header-btn');
    await expect(headerBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(headerBtn).toContainText('4 files ·');
    await expect(upGroup.getByRole('button', { name: 'Cancel all' })).toBeVisible();

    await headerBtn.click();
    await expect(headerBtn).toHaveAttribute('aria-expanded', 'true');
    const rows = upGroup.getByRole('listitem');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0).getByRole('button', { name: 'Cancel' })).toBeVisible();

    await rows.nth(3).getByRole('button', { name: 'Cancel' }).click();
    await expect(rows).toHaveCount(3);
    await expect.poll(() => intercepted).toBeGreaterThanOrEqual(1);
    releaseUploads();

    await expect(upGroup).toContainText('Delivered');
    await expect(headerBtn).toContainText('3 files · 100%');
  });
});
