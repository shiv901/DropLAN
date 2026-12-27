import {
  _electron as electron,
  test,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { randomBytes } from 'crypto';
import { execFileSync, spawn, type ChildProcess } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { createServer } from 'net';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  authenticatePhoneHttpWithApproval,
  closeElectronApp,
  openPhoneViaQrWithApproval,
  removeDirWithRetry,
} from './helpers/auth';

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

async function authenticatePhoneHttp(
  baseUrl: string,
  pin: string,
  localSecret: string
): Promise<string> {
  return authenticatePhoneHttpWithApproval(baseUrl, pin, localSecret, 'Mozilla/5.0 (iPhone)');
}

async function startDropLanHarness() {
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
      reject(new Error(`test-server exited (${String(code)}): ${stderrBuf}`));

    child.once('error', onError);
    child.once('exit', onExit);
    child.stderr?.on('data', (c: Buffer) => {
      stderrBuf += c.toString('utf8');
    });
    child.stdout?.on('data', (c: Buffer) => {
      stdoutBuf += c.toString('utf8');
      const nl = stdoutBuf.indexOf('\n');
      if (nl >= 0) {
        child.off('error', onError);
        child.off('exit', onExit);
        resolve(JSON.parse(stdoutBuf.slice(0, nl)));
      }
    });
  });

  return {
    ...bootInfo,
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
      rmSync(bootInfo.dlDir, { recursive: true, force: true });
      rmSync(bootInfo.srcDir, { recursive: true, force: true });
    },
  };
}

async function launchElectronForBatch2(
  userDataDir: string,
  port: number
): Promise<{
  app: ElectronApplication;
  win: Page;
  pin: string;
  baseUrl: string;
  localSecret: string;
}> {
  const localSecret = randomBytes(32).toString('hex');
  const httpsPort = await allocateFreePort();
  const cleanEnv = { ...process.env };
  delete cleanEnv['VITE_DEV_SERVER_URL'];
  const app = await electron.launch({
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

  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Transfers' })).toBeVisible();
  const baseUrl = `http://127.0.0.1:${port}`;

  await expect
    .poll(async () => {
      try {
        const res = await fetch(`${baseUrl}/api/session-code`, {
          headers: { 'x-droplan-token': localSecret },
        });
        if (!res.ok) return '';
        const d = (await res.json()) as { code?: string };
        return /^\d{4,6}$/.test(d.code ?? '') ? (d.code as string) : '';
      } catch {
        return '';
      }
    })
    .toMatch(/^\d{4,6}$/);

  const codeRes = await fetch(`${baseUrl}/api/session-code`, {
    headers: { 'x-droplan-token': localSecret },
  });
  const codeData = (await codeRes.json()) as { code: string };
  await expect(win.getByText(new RegExp(`Running on :${port}`))).toBeVisible();
  return { app, win, pin: codeData.code, baseUrl, localSecret };
}

test.describe('Security Batch 2 E2E (F-06 & F-08)', () => {
  test('F-06 desktop: sets quarantine xattr, guards dangerous Open in V2 & V1 (without prompting Quick Look/Finder), and preserves V1 open/reveal/trash', async () => {
    test.setTimeout(60_000);
    const userDataDir = mkdtempSync(join(tmpdir(), 'droplan-b2-ud-'));
    const dlDir = mkdtempSync(join(tmpdir(), 'droplan-b2-dl-'));
    const outsideDir = mkdtempSync(join(tmpdir(), 'droplan-b2-out-'));
    mkdirSync(dlDir, { recursive: true });
    writeFileSync(
      join(userDataDir, 'settings.json'),
      JSON.stringify({
        downloadFolder: dlDir,
        launchAtLogin: false,
        pinLength: 4,
        uiVersion: 'v2',
        toastPosition: 'top-right',
      })
    );

    let electronApp: ElectronApplication | null = null;
    try {
      const port = await allocateFreePort();
      const boot = await launchElectronForBatch2(userDataDir, port);
      electronApp = boot.app;
      const { win, pin, baseUrl, localSecret } = boot;

      const phoneCookie = await authenticatePhoneHttp(baseUrl, pin, localSecret);

      const form = new FormData();
      form.append('files', new Blob(['hello safe text'], { type: 'text/plain' }), 'safe-note.txt');
      form.append(
        'files',
        new Blob(['#!/bin/sh\necho benign\n'], { type: 'text/plain' }),
        'launch.command'
      );
      const upRes = await fetch(`${baseUrl}/api/upload`, {
        method: 'POST',
        headers: { Cookie: phoneCookie },
        body: form,
      });
      expect(upRes.status).toBe(200);

      // Verify com.apple.quarantine xattr on macOS for received files
      if (process.platform === 'darwin') {
        const qSafe = execFileSync(
          'xattr',
          ['-p', 'com.apple.quarantine', join(dlDir, 'safe-note.txt')],
          {
            encoding: 'utf8',
          }
        ).trim();
        const qCmd = execFileSync(
          'xattr',
          ['-p', 'com.apple.quarantine', join(dlDir, 'launch.command')],
          {
            encoding: 'utf8',
          }
        ).trim();
        expect(qSafe).toMatch(/^0081;[0-9a-f]+;DropLAN;$/);
        expect(qCmd).toMatch(/^0081;[0-9a-f]+;DropLAN;$/);
      }

      // Instrument Electron native bridge to capture openPath, previewFile, showItemInFolder, and showMessageBox prompts
      await boot.app.evaluate(() => {
        const recorder = {
          openedPaths: [] as string[],
          previewPaths: [] as string[],
          revealedPaths: [] as string[],
          dangerousPrompts: [] as Array<{ title?: string; detail?: string }>,
          nextDangerOpenAnyway: false,
        };
        (globalThis as Record<string, unknown>)['__b2Rec'] = recorder;
        const bridge = (globalThis as Record<string, unknown>)['__droplanE2E'] as {
          openPath: (p: string) => Promise<string>;
          previewFile: (p: string, name: string) => void;
          showItemInFolder: (p: string) => void;
          showMessageBox: (
            _win: unknown,
            opts: { title?: string; detail?: string }
          ) => Promise<{ response: number; checkboxChecked: boolean }>;
        };
        bridge.openPath = async (p: string) => {
          recorder.openedPaths.push(p);
          return '';
        };
        bridge.previewFile = (p: string) => {
          recorder.previewPaths.push(p);
        };
        bridge.showItemInFolder = (p: string) => {
          recorder.revealedPaths.push(p);
        };
        bridge.showMessageBox = async (
          _win: unknown,
          opts: { title?: string; detail?: string }
        ) => {
          recorder.dangerousPrompts.push({ title: opts?.title, detail: opts?.detail });
          return {
            response: recorder.nextDangerOpenAnyway ? 1 : 0,
            checkboxChecked: false,
          };
        };
      });

      const cmdCard = win.locator('.v2-group-row', { hasText: 'launch.command' }).first();
      const safeCard = win.locator('.v2-group-row', { hasText: 'safe-note.txt' }).first();
      await expect(cmdCard).toBeVisible();
      await expect(safeCard).toBeVisible();

      // Quick Look Preview + Reveal in Finder on dangerous file MUST NOT prompt
      await cmdCard.getByRole('button', { name: 'Preview' }).click();
      await cmdCard.getByRole('button', { name: 'More actions' }).click();
      await cmdCard.getByRole('menuitem', { name: 'Reveal in Finder' }).click();

      await expect
        .poll(async () => {
          return boot.app.evaluate(() => {
            const r = (globalThis as Record<string, unknown>)['__b2Rec'] as {
              previewPaths: string[];
              revealedPaths: string[];
              dangerousPrompts: unknown[];
            };
            return {
              previews: r.previewPaths.length,
              reveals: r.revealedPaths.length,
              prompts: r.dangerousPrompts.length,
            };
          });
        })
        .toEqual({ previews: 1, reveals: 1, prompts: 0 });

      // Double-clicking the title of safe-note.txt opens ONLY via shell.openPath (never both Preview + Open)
      await safeCard.locator('.v2-group-row-name').dblclick();
      await expect
        .poll(async () =>
          boot.app.evaluate(
            () =>
              (
                (globalThis as Record<string, unknown>)['__b2Rec'] as {
                  openedPaths: string[];
                }
              ).openedPaths.length
          )
        )
        .toBe(1);

      // Single-clicking the title afterwards produces strictly 1 Preview total (confirming dblclick triggered 0 Previews)
      await safeCard.locator('.v2-group-row-name').click();
      await expect
        .poll(async () =>
          boot.app.evaluate(
            () =>
              (
                (globalThis as Record<string, unknown>)['__b2Rec'] as {
                  previewPaths: string[];
                }
              ).previewPaths.filter((p) => p.endsWith('safe-note.txt')).length
          )
        )
        .toBe(1);

      // Opening launch.command -> "This file can run code" prompt -> Cancel blocks openPath
      await cmdCard.getByRole('button', { name: 'More actions' }).click();
      await cmdCard.getByRole('menuitem', { name: 'Open' }).click();
      await expect
        .poll(async () =>
          boot.app.evaluate(
            () =>
              (
                (globalThis as Record<string, unknown>)['__b2Rec'] as {
                  dangerousPrompts: Array<{ title?: string }>;
                  openedPaths: string[];
                }
              ).dangerousPrompts.length
          )
        )
        .toBe(1);

      let recState = await boot.app.evaluate(
        () =>
          (globalThis as Record<string, unknown>)['__b2Rec'] as {
            dangerousPrompts: Array<{ title?: string; detail?: string }>;
            openedPaths: string[];
          }
      );
      expect(recState.dangerousPrompts[0]?.title).toBe('This file can run code');
      expect(recState.openedPaths.some((p) => p.endsWith('launch.command'))).toBe(false);

      // Open anyway -> proceeds to openPath with real path
      await boot.app.evaluate(() => {
        const r = (globalThis as Record<string, unknown>)['__b2Rec'] as {
          nextDangerOpenAnyway: boolean;
        };
        r.nextDangerOpenAnyway = true;
      });
      await cmdCard.dblclick();
      await expect
        .poll(async () =>
          boot.app.evaluate(() =>
            (
              (globalThis as Record<string, unknown>)['__b2Rec'] as {
                openedPaths: string[];
              }
            ).openedPaths.some((p) => p.endsWith('launch.command'))
          )
        )
        .toBe(true);

      // Reject raw-path / outside-folder attempts directly via main IPC by fileId
      const outsideSecret = join(outsideDir, 'outside.txt');
      writeFileSync(outsideSecret, 'nope');
      const rawPathIpcRes = await win.evaluate(async (badId) => {
        const w = window as unknown as {
          electron?: { invoke: (c: string, a: unknown) => Promise<unknown> };
        };
        return w.electron?.invoke('app:openFile', badId);
      }, outsideSecret);
      expect(rawPathIpcRes).toEqual({ ok: false, error: 'Invalid file ID' });

      // V1 regression check (Amendment #1): switch UI version via Settings -> V1 — Classic
      await win.getByRole('button', { name: 'Open settings' }).click();
      await win.locator('label', { hasText: 'V1 — Classic' }).click();
      await win.getByRole('button', { name: 'Close settings' }).click();

      await expect(win.locator('.file-item', { hasText: 'launch.command' })).toBeVisible();
      await expect(win.locator('.file-item', { hasText: 'safe-note.txt' })).toBeVisible();

      // V1 row open button on launch.command respects dangerous-file confirmation (Cancel)
      await boot.app.evaluate(() => {
        const r = (globalThis as Record<string, unknown>)['__b2Rec'] as {
          nextDangerOpenAnyway: boolean;
          dangerousPrompts: unknown[];
        };
        r.nextDangerOpenAnyway = false;
        r.dangerousPrompts.length = 0;
      });
      const v1CmdRow = win.locator('.file-item', { hasText: 'launch.command' });
      await v1CmdRow.getByRole('button', { name: 'Open in default app' }).click();
      await expect
        .poll(async () =>
          boot.app.evaluate(
            () =>
              (
                (globalThis as Record<string, unknown>)['__b2Rec'] as {
                  dangerousPrompts: Array<{ title?: string }>;
                }
              ).dangerousPrompts.length
          )
        )
        .toBe(1);

      // V1 reveal via ID works cleanly
      const safeRowId = await win.evaluate(() => {
        const el = Array.from(document.querySelectorAll('.file-item')).find((n) =>
          n.textContent?.includes('safe-note.txt')
        );
        const btn = el?.querySelector('button[id^="open-"]');
        return btn?.id.replace(/^open-/, '') ?? '';
      });
      expect(safeRowId.length).toBeGreaterThan(0);
      await win.evaluate(async (id) => {
        const w = window as unknown as {
          electron?: { invoke: (c: string, a: unknown) => Promise<unknown> };
        };
        await w.electron?.invoke('app:showItemInFolder', id);
      }, safeRowId);

      recState = await boot.app.evaluate(
        () =>
          (globalThis as Record<string, unknown>)['__b2Rec'] as {
            dangerousPrompts: Array<{ title?: string; detail?: string }>;
            openedPaths: string[];
          }
      );
      expect(recState.dangerousPrompts[0]?.title).toBe('This file can run code');

      // V1 Delete (app:trashFile by ID + /api/files/:id?registryOnly=1) moves safe-note.txt to Trash cleanly
      const v1SafeRow = win.locator('.file-item', { hasText: 'safe-note.txt' });
      await v1SafeRow.getByRole('button', { name: 'Delete file' }).click();
      await v1SafeRow.getByRole('button', { name: 'Move to Trash' }).click();
      await expect(win.locator('.file-item', { hasText: 'safe-note.txt' })).toHaveCount(0);
      expect(existsSync(join(dlDir, 'safe-note.txt'))).toBe(false);
    } finally {
      await closeElectronApp(electronApp);
      removeDirWithRetry(userDataDir);
      removeDirWithRetry(dlDir);
      removeDirWithRetry(outsideDir);
    }
  });

  test('F-06 & F-08 phone/server: rejects symlinks, rejects chunks past totalSize (413), and surfaces 507 insufficient disk space on phone UI with Retry', async ({
    page,
  }) => {
    const droplan = await startDropLanHarness();
    try {
      // Place a symlink pointing outside dlDir and a real file inside dlDir
      const outsideTarget = join(droplan.srcDir, 'host-secret.txt');
      writeFileSync(outsideTarget, 'SECRET_DATA');
      symlinkSync(outsideTarget, join(droplan.dlDir, 'symlink-escape.txt'));
      writeFileSync(join(droplan.dlDir, 'normal.txt'), 'hello');

      // Authenticate phone browser cleanly via single-use QR + approval flow
      await openPhoneViaQrWithApproval(page, droplan.baseUrl, droplan.localSecret);
      await expect(page.getByRole('tab', { name: 'Transfers' })).toBeVisible();

      // Open Mac files tab: normal.txt is visible, symlink-escape.txt MUST NOT appear
      await page.getByRole('tab', { name: 'Mac files' }).click();
      await expect(page.locator('#panel-macfiles')).toContainText('normal.txt');
      await expect(page.locator('#panel-macfiles')).not.toContainText('symlink-escape.txt');
      await page.getByRole('tab', { name: 'Transfers' }).click();

      const cookieStr = (await page.context().cookies())
        .map((c) => `${c.name}=${c.value}`)
        .join('; ');

      // Chunk overshoot past declared totalSize returns 413
      const overRes = await fetch(`${droplan.baseUrl}/api/upload/chunk`, {
        method: 'POST',
        headers: {
          Cookie: cookieStr,
          'Content-Type': 'application/octet-stream',
          'X-Upload-Id': 'up_e2e_over_1',
          'X-File-Name': 'bounded.bin',
          'X-File-Size': '10',
          'X-Chunk-Offset': '0',
        },
        body: Buffer.alloc(25, 1),
      });
      expect(overRes.status).toBe(413);

      // Simulate low disk space (40 KiB free < 1 GiB margin) -> phone UI upload displays "Not enough free space on the Mac"
      await fetch(`${droplan.baseUrl}/__e2e/set-free-blocks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bavail: 10 }),
      });

      await page.setInputFiles('#files-input', {
        name: 'disk-check.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('upload-space-check'),
      });

      await expect(page.locator('#panel-transfers')).toContainText(
        'Not enough free space on the Mac'
      );
      const retryBtn = page.locator('#panel-transfers').getByRole('button', { name: 'Retry' });
      await expect(retryBtn).toBeVisible();

      // Restore normal free space and click Retry -> completes cleanly
      await fetch(`${droplan.baseUrl}/__e2e/set-free-blocks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bavail: null }),
      });
      await retryBtn.click();
      await expect(page.locator('#panel-transfers')).toContainText('Delivered');

      // Composer matches Android without browser clipboard button: icon-only Send button height-aligned with text input
      const sendBtnBox = await page.locator('#composer-dock #text-send-btn').boundingBox();
      const inputWrapBox = await page.locator('#composer-dock .composer-input-wrap').boundingBox();
      expect(sendBtnBox).not.toBeNull();
      expect(inputWrapBox).not.toBeNull();
      if (sendBtnBox && inputWrapBox) {
        expect(Math.abs(sendBtnBox.height - inputWrapBox.height)).toBeLessThanOrEqual(2);
      }
      await expect(page.locator('#composer-dock #paste-action-btn')).toHaveCount(0);
      await expect(page.locator('#text-send-btn')).toHaveText('');
      await expect(page.locator('#text-send-btn')).toHaveAttribute('aria-label', 'Send');

      // One-tap Send while keyboard-open keeps #text-input focused AND keeps #v2-bottom-nav visible
      const textInput = page.locator('#text-input');
      await textInput.focus();
      await expect(page.locator('body')).toHaveClass(/keyboard-open/);
      await expect(page.locator('#v2-bottom-nav')).toBeVisible();
      await textInput.fill('one-tap send test');
      await page.locator('#text-send-btn').click();
      await expect(page.locator('#timeline-list')).toContainText('one-tap send test');
      await expect(textInput).toHaveValue('');
      await expect(textInput).toBeFocused();
    } finally {
      await droplan.close();
    }
  });
});
