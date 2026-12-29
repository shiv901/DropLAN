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
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { io as connectSocket, type Socket as ClientSocket } from 'socket.io-client';
import {
  authenticatePhoneHttpWithApproval,
  closeElectronApp,
  removeDirWithRetry,
} from './helpers/auth';

const require = createRequire(__filename);
const electronExecutablePath = require('electron') as unknown as string;

interface PhoneClient {
  cookieHeader: string;
  socket: ClientSocket;
  close: () => void;
}

async function setElectronWindowSize(
  app: ElectronApplication,
  win: Page,
  width: number,
  height: number
): Promise<void> {
  await app.evaluate(
    (_electron, { w, h }) => {
      const bridge = (globalThis as Record<string, unknown>)['__droplanE2E'] as
        { setWindowSize?: (width: number, height: number) => void } | undefined;
      bridge?.setWindowSize?.(w, h);
    },
    { w: width, h: height }
  );
  await expect.poll(() => win.evaluate(() => window.innerWidth)).toBe(width);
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

async function authenticatePhone(
  baseUrl: string,
  pin: string,
  userAgent: string,
  localSecret: string
): Promise<PhoneClient> {
  const cookieHeader = await authenticatePhoneHttpWithApproval(
    baseUrl,
    pin,
    localSecret,
    userAgent
  );

  const sock = connectSocket(baseUrl, {
    transports: ['polling', 'websocket'],
    query: { type: 'phone' },
    extraHeaders: {
      Cookie: cookieHeader,
      'User-Agent': userAgent,
    },
    reconnection: false,
  });

  await new Promise<void>((resolve, reject) => {
    sock.once('connect', () => resolve());
    sock.once('connect_error', reject);
  });

  return {
    cookieHeader,
    socket: sock,
    close: () => {
      sock.disconnect();
    },
  };
}

async function uploadFilesAsPhone(
  baseUrl: string,
  phone: PhoneClient,
  userAgent: string,
  files: Array<{ name: string; content: string }>
): Promise<void> {
  const form = new FormData();
  for (const f of files) {
    form.append('files', new Blob([f.content], { type: 'text/plain' }), f.name);
  }
  const res = await fetch(`${baseUrl}/api/upload`, {
    method: 'POST',
    headers: {
      Cookie: phone.cookieHeader,
      'User-Agent': userAgent,
    },
    body: form,
  });
  expect(res.status).toBe(200);
}

async function sendTextAsPhone(
  baseUrl: string,
  phone: PhoneClient,
  userAgent: string,
  text: string
): Promise<void> {
  const res = await fetch(`${baseUrl}/api/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: phone.cookieHeader,
      'User-Agent': userAgent,
    },
    body: JSON.stringify({ text }),
  });
  expect(res.status).toBe(200);
}

async function launchDesktopApp(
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
        return d.code ?? '';
      } catch {
        return '';
      }
    })
    .toMatch(/^\d{4,6}$/);

  const codeRes = await fetch(`${baseUrl}/api/session-code`, {
    headers: { 'x-droplan-token': localSecret },
  });
  const codeData = (await codeRes.json()) as { code: string };
  await expect(win.locator('.v2-pin-digits')).toBeVisible();
  await expect(win.getByText(`Running on :${port}`)).toBeVisible();

  return { app, win, pin: codeData.code, baseUrl, localSecret };
}

test.describe('Mac Desktop V2 Transfers Feed (Electron + Real Server)', () => {
  test('covers attribution, card alignment & narrow fallback, 5s/batch groups, composer, QR timers, folder/link IPCs, and restart', async () => {
    test.setTimeout(60_000);
    const userDataDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-ud-'));
    const dlDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-dl-'));
    const srcDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-src-'));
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

    const phones: PhoneClient[] = [];
    let electronApp: ElectronApplication | null = null;

    try {
      const port = await allocateFreePort();
      const boot = await launchDesktopApp(userDataDir, port);
      electronApp = boot.app;
      const { win, pin, baseUrl, localSecret } = boot;

      // 1) Compact Connect card always shows QR trigger & PIN without inline QR image, URL row, or Android button
      const connectBtn = win.getByRole('button', { name: 'Connect a phone' });
      await expect(connectBtn).toBeVisible();
      await expect(win.locator('.v2-sidebar img')).toHaveCount(0);
      await expect(win.locator('.v2-sidebar')).not.toContainText(baseUrl);
      await expect(win.getByRole('button', { name: 'Pair Android app' })).toHaveCount(0);

      // Connect Phone A (iPhone)
      const iphoneUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';
      const phoneA = await authenticatePhone(baseUrl, pin, iphoneUa, localSecret);
      phones.push(phoneA);
      await expect(win.locator('.v2-count-pill')).toHaveText('1 online');

      // 2) File from Phone A -> "From iPhone" on left-aligned rectangular card <= 80% width, exactly 3 buttons (Preview + Copy + More actions), no "Send to" w/ 1 phone connected
      await uploadFilesAsPhone(baseUrl, phoneA, iphoneUa, [
        { name: 'hello-iphone.txt', content: 'from iphone' },
      ]);
      const receivedCard = win
        .locator('.v2-feed-card--received')
        .filter({ hasText: 'hello-iphone.txt' })
        .first();
      await expect(receivedCard).toContainText('From iPhone');
      await expect(receivedCard.locator('.v2-feed-actions > button')).toHaveCount(3);

      // Stub openPath, previewFile, showItemInFolder, openExternal, and showMessageBox early so Preview/Finder/Open checks record every call
      await boot.app.evaluate(() => {
        const recorder = {
          openedPaths: [] as string[],
          previewPaths: [] as string[],
          revealedInFinderPaths: [] as string[],
          openedUrls: [] as string[],
          httpPrompts: [] as string[],
          nextPromptConfirmed: false,
        };
        (globalThis as Record<string, unknown>)['__e2eIpcRecorder'] = recorder;
        const bridge = (globalThis as Record<string, unknown>)['__droplanE2E'] as {
          openPath: (p: string) => Promise<string>;
          previewFile: (p: string, name: string) => void;
          showItemInFolder: (p: string) => void;
          openExternal: (u: string) => Promise<void>;
          showMessageBox: (
            _win: unknown,
            opts: { detail?: string }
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
          recorder.revealedInFinderPaths.push(p);
        };
        bridge.openExternal = async (u: string) => {
          recorder.openedUrls.push(u);
        };
        bridge.showMessageBox = async (_win: unknown, opts: { detail?: string }) => {
          recorder.httpPrompts.push(opts?.detail ?? '');
          return {
            response: recorder.nextPromptConfirmed ? 0 : 1,
            checkboxChecked: false,
          };
        };
      });

      // Preview opens via Quick Look IPC on button, thumbnail, and file name (without shell.openPath)
      await receivedCard.getByRole('button', { name: 'Preview' }).click();
      await receivedCard.locator('.v2-feed-badge--file').click();
      await receivedCard.locator('.v2-feed-title').click();
      await expect
        .poll(async () => {
          const rec = await boot.app.evaluate(
            () =>
              (globalThis as Record<string, unknown>)['__e2eIpcRecorder'] as {
                previewPaths: string[];
              }
          );
          return rec.previewPaths.filter((p) => p.endsWith('hello-iphone.txt')).length;
        })
        .toBe(3);

      // Keyboard menu check w/ only 1 phone connected: Enter opens ⋯, no "Send to", ArrowDown moves focus, Escape returns focus to ⋯
      const moreBtnHello = receivedCard.getByRole('button', { name: 'More actions' });
      await moreBtnHello.focus();
      await win.keyboard.press('Enter');
      const helloMenu = receivedCard.getByRole('menu');
      await expect(helloMenu).toBeVisible();
      await expect(helloMenu.getByRole('menuitem')).toHaveText([
        'Open',
        'Reveal in Finder',
        'Move to Trash',
      ]);
      await win.keyboard.press('ArrowDown');
      await expect(helloMenu.getByRole('menuitem', { name: 'Reveal in Finder' })).toBeFocused();
      await win.keyboard.press('Escape');
      await expect(helloMenu).toHaveCount(0);
      await expect(moreBtnHello).toBeFocused();

      // Visible Copy button copies file and shows toast
      await receivedCard.getByRole('button', { name: 'Copy' }).click();
      await expect(
        win.locator('.v2-toast', { hasText: 'Copied hello-iphone.txt to clipboard' })
      ).toBeVisible();

      await setElectronWindowSize(boot.app, win, 1200, 720);
      expect(
        await win.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      ).toBe(true);
      const feedScroll = win.locator('.v2-feed-scroll');
      await expect
        .poll(async () => (await feedScroll.boundingBox())?.width ?? 0)
        .toBeGreaterThan(720);
      const feedBoxWide = await feedScroll.boundingBox();
      const recBoxWide = await receivedCard.boundingBox();
      expect(feedBoxWide).not.toBeNull();
      expect(recBoxWide).not.toBeNull();
      if (feedBoxWide && recBoxWide) {
        expect(Math.abs(recBoxWide.x - feedBoxWide.x)).toBeLessThanOrEqual(20);
        expect(recBoxWide.width).toBeLessThanOrEqual(feedBoxWide.width * 0.8 + 2);
      }

      // 3) Connect Phone B (Android) -> 2 online + sidebar device filter
      const androidUa = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36';
      const phoneB = await authenticatePhone(baseUrl, pin, androidUa, localSecret);
      phones.push(phoneB);
      await expect(win.locator('.v2-count-pill')).toHaveText('2 online');

      await uploadFilesAsPhone(baseUrl, phoneB, androidUa, [
        { name: 'android-note.txt', content: 'from pixel' },
      ]);
      await expect(win.locator('.v2-feed-scroll')).toContainText('android-note.txt');

      const androidFilterBtn = win.locator('.v2-device-row', { hasText: 'Android' });
      await androidFilterBtn.click();
      await expect(androidFilterBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(win.locator('.v2-feed-scroll')).toContainText('android-note.txt');
      await expect(win.locator('.v2-feed-scroll')).not.toContainText('hello-iphone.txt');
      await androidFilterBtn.click();
      await expect(win.locator('.v2-feed-scroll')).toContainText('hello-iphone.txt');

      // With 2nd phone (Android) connected, hello-iphone.txt ⋯ menu shows "Send to Android" & sends ONLY to Android
      await moreBtnHello.click();
      await expect(helloMenu.getByRole('menuitem', { name: 'Send to Android' })).toBeVisible();
      await helloMenu.getByRole('menuitem', { name: 'Send to Android' }).click();

      const phoneBPendingRes = await fetch(`${baseUrl}/api/push/pending`, {
        headers: { Cookie: phoneB.cookieHeader, 'User-Agent': androidUa },
      });
      const phoneBPending = (await phoneBPendingRes.json()) as {
        pushes: Array<{ token: string; name: string; downloadUrl: string }>;
      };
      const pushedToAndroid = phoneBPending.pushes.find((p) => p.name === 'hello-iphone.txt');
      expect(pushedToAndroid).toBeTruthy();

      const phoneAPendingRes = await fetch(`${baseUrl}/api/push/pending`, {
        headers: { Cookie: phoneA.cookieHeader, 'User-Agent': iphoneUa },
      });
      const phoneAPending = (await phoneAPendingRes.json()) as {
        pushes: Array<{ name: string }>;
      };
      expect(phoneAPending.pushes.some((p) => p.name === 'hello-iphone.txt')).toBe(false);

      // Android downloads the pushed file -> single sent file card shows "Delivered" exactly once
      if (pushedToAndroid) {
        const dlRes = await fetch(`${baseUrl}${pushedToAndroid.downloadUrl}`, {
          headers: { Cookie: phoneB.cookieHeader, 'User-Agent': androidUa },
        });
        expect(dlRes.status).toBe(200);
        await dlRes.arrayBuffer();
      }
      const sentFileCard = win
        .locator('.v2-feed-card--sent')
        .filter({ hasText: 'hello-iphone.txt' })
        .first();
      await expect(sentFileCard).toContainText('Delivered');
      expect(await sentFileCard.locator(':text-is("Delivered")').count()).toBe(1);

      // 4) 5 files from Phone A after Phone B's upload (breaks consecutive streak from hello-iphone.txt) -> collapsed "5 files · ..." (no device name in title)
      const batch5 = Array.from({ length: 5 }, (_, idx) => ({
        name: `burst-${idx + 1}.txt`,
        content: `burst item ${idx + 1}`,
      }));
      await uploadFilesAsPhone(baseUrl, phoneA, iphoneUa, batch5);
      const batch5Group = win.locator('[data-group-id^="rgrp:"]').first();
      await expect(batch5Group).toContainText('From iPhone');
      await expect(batch5Group.locator('.v2-feed-title')).toContainText('5 files ·');
      await expect(batch5Group.locator('.v2-feed-title')).not.toContainText('iPhone');

      // Group header "Open folder" triggers openPath(dlDir)
      await batch5Group.getByRole('button', { name: 'Open folder' }).click();
      await expect
        .poll(async () => {
          const rec = await boot.app.evaluate(
            () =>
              (globalThis as Record<string, unknown>)['__e2eIpcRecorder'] as {
                openedPaths: string[];
              }
          );
          return rec.openedPaths.includes(dlDir);
        })
        .toBe(true);

      const batch5Btn = batch5Group.locator('.v2-group-header-btn');
      await expect(batch5Btn).toHaveAttribute('aria-expanded', 'false');
      await batch5Btn.click();
      await expect(batch5Btn).toHaveAttribute('aria-expanded', 'true');
      const burstRows = batch5Group.getByRole('listitem');
      await expect(burstRows).toHaveCount(5);

      // Group row has 3 buttons (Preview + Copy + More actions), NO per-row Reveal button; row menu Reveal in Finder triggers showItemInFolder with right path
      const burstOneRow = burstRows.filter({ hasText: 'burst-1.txt' });
      await expect(burstOneRow.locator('.v2-feed-actions > button')).toHaveCount(3);
      await burstOneRow.getByRole('button', { name: 'More actions' }).click();
      await burstOneRow.getByRole('menuitem', { name: 'Reveal in Finder' }).click();
      await expect
        .poll(async () => {
          const rec = await boot.app.evaluate(
            () =>
              (globalThis as Record<string, unknown>)['__e2eIpcRecorder'] as {
                revealedInFinderPaths: string[];
              }
          );
          return rec.revealedInFinderPaths.some((p) => p.endsWith('burst-1.txt'));
        })
        .toBe(true);

      // Row menu "Move to Trash" keeps confirmation flow cleanly
      await burstOneRow.getByRole('button', { name: 'More actions' }).click();
      await burstOneRow.getByRole('menuitem', { name: 'Move to Trash' }).click();
      await expect(win.getByRole('region', { name: 'Confirm move to Trash' })).toBeVisible();
      await win
        .getByRole('region', { name: 'Confirm move to Trash' })
        .getByRole('button', { name: 'Cancel' })
        .click();
      await expect(win.getByRole('region', { name: 'Confirm move to Trash' })).toHaveCount(0);

      // 5) Send to Phone for 3 files: native file dialogs & OS drag-and-drop cannot be automated in Playwright,
      // so we stub dialog.showOpenDialog in Electron main to return temp files and click Composer Attach -> real POST /api/push.
      const pushPaths: string[] = [];
      for (let i = 1; i <= 3; i++) {
        const p = join(srcDir, `send-${i}.txt`);
        writeFileSync(p, `outgoing ${i}`);
        pushPaths.push(p);
      }
      await boot.app.evaluate((_el, paths) => {
        const bridge = (globalThis as Record<string, unknown>)['__droplanE2E'] as {
          showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }>;
        };
        bridge.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
      }, pushPaths);

      await win.getByRole('button', { name: 'Attach files to send' }).click();
      const sentGroup = win.locator('[data-group-id^="sgrp:"]');
      await expect(sentGroup).toHaveCount(1);
      await expect(sentGroup).toContainText('3 files');
      await expect(sentGroup).toContainText('Waiting for phone to download');

      // Assert right-aligned bounding box <= 80% of feed width on sent group card
      const sentBoxWide = await sentGroup.boundingBox();
      if (feedBoxWide && sentBoxWide) {
        const feedRight = feedBoxWide.x + feedBoxWide.width;
        const sentRight = sentBoxWide.x + sentBoxWide.width;
        expect(Math.abs(sentRight - feedRight)).toBeLessThanOrEqual(20);
        expect(sentBoxWide.width).toBeLessThanOrEqual(feedBoxWide.width * 0.8 + 2);
      }

      // Narrow real BrowserWindow so feed container <= 720px -> assert 100% card width fallback
      await setElectronWindowSize(boot.app, win, 820, 720);
      await expect
        .poll(async () => {
          const fb = await feedScroll.boundingBox();
          const sb = await sentGroup.boundingBox();
          return fb && sb ? sb.width / fb.width : 0;
        })
        .toBeGreaterThan(0.92);

      // Restore 1200px wide real BrowserWindow and Cancel all on the sent group
      await setElectronWindowSize(boot.app, win, 1200, 720);
      await sentGroup.getByRole('button', { name: 'Cancel all files in group' }).click();
      await expect(sentGroup).toContainText('Cancelled');

      // 6) Incoming texts + sending text to one phone & to all + link Open IPC checks
      await sendTextAsPhone(baseUrl, phoneA, iphoneUa, 'https://example.com/docs');
      await sendTextAsPhone(baseUrl, phoneA, iphoneUa, 'http://192.168.1.9:8080/info');
      await sendTextAsPhone(baseUrl, phoneB, androidUa, 'javascript:alert(1)');

      await expect(win.locator('.v2-feed-scroll')).toContainText('https://example.com/docs');
      await expect(win.locator('.v2-feed-scroll')).toContainText('http://192.168.1.9:8080/info');
      await expect(win.locator('.v2-feed-scroll')).toContainText('javascript:alert(1)');
      await expect(win.getByRole('button', { name: 'Open javascript:alert(1)' })).toHaveCount(0);

      // Sidebar Folder button calls shell.openPath with dlDir
      await win.getByRole('button', { name: 'Open download folder in Finder' }).click();
      // Link Open: https opens directly; http prompts Cancel -> blocked then Open -> allowed; non-http rejected
      await win.getByRole('button', { name: 'Open https://example.com/docs' }).click();
      await win.getByRole('button', { name: 'Open http://192.168.1.9:8080/info' }).click(); // Cancel

      await boot.app.evaluate(() => {
        const r = (globalThis as Record<string, unknown>)['__e2eIpcRecorder'] as {
          nextPromptConfirmed: boolean;
        };
        r.nextPromptConfirmed = true;
      });
      await win.getByRole('button', { name: 'Open http://192.168.1.9:8080/info' }).click(); // Open

      const badUrlRes = await win.evaluate(async () => {
        const w = window as unknown as {
          electron?: { invoke: (ch: string, ...args: unknown[]) => Promise<unknown> };
        };
        return w.electron?.invoke('app:openExternal', 'javascript:alert(1)');
      });
      expect(badUrlRes).toEqual({ ok: false, error: "Can't open this link type" });

      const ipcRecorder = await boot.app.evaluate(() => {
        return (globalThis as Record<string, unknown>)['__e2eIpcRecorder'] as {
          openedPaths: string[];
          openedUrls: string[];
          httpPrompts: string[];
        };
      });
      expect(ipcRecorder.openedPaths).toContain(dlDir);
      expect(ipcRecorder.httpPrompts).toEqual([
        'http://192.168.1.9:8080/info',
        'http://192.168.1.9:8080/info',
      ]);
      expect(ipcRecorder.openedUrls).toEqual([
        'https://example.com/docs',
        'http://192.168.1.9:8080/info',
      ]);

      // Send text to Android specifically, then to All devices -> sent text shows "Delivered" exactly once
      await win.locator('.v2-target-btn').click();
      await win.getByRole('menuitemradio', { name: 'Android' }).click();
      const composerInput = win.locator('.v2-composer-input');
      await composerInput.fill('note for android only');
      await win.getByRole('button', { name: 'Send', exact: true }).click();
      const sentTextCard = win
        .locator('.v2-feed-card--sent')
        .filter({ hasText: 'note for android only' })
        .first();
      await expect(sentTextCard).toBeVisible();
      expect(await sentTextCard.locator(':text-is("Delivered")').count()).toBe(1);

      await win.locator('.v2-target-btn').click();
      await win.getByRole('menuitemradio', { name: /All devices/ }).click();
      await composerInput.fill('note for everyone');
      await win.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(win.locator('.v2-feed-scroll')).toContainText('note for everyone');

      // 7) Search & Type filter + "No transfers match"
      await win.getByRole('button', { name: 'Text', exact: true }).click();
      await expect(win.locator('.v2-feed-scroll')).not.toContainText('hello-iphone.txt');
      await expect(win.locator('.v2-feed-scroll')).toContainText('note for everyone');

      await win.getByRole('button', { name: 'Files', exact: true }).click();
      await expect(win.locator('.v2-feed-scroll')).toContainText('hello-iphone.txt');
      await expect(win.locator('.v2-feed-scroll')).not.toContainText('note for everyone');

      await win.getByRole('button', { name: 'All', exact: true }).click();
      const searchBox = win.getByLabel('Search transfers');
      await searchBox.fill('no-such-item-xyz');
      await expect(win.getByText('No transfers match')).toBeVisible();
      await win.getByRole('button', { name: 'Clear filters' }).click();
      await expect(win.locator('.v2-feed-scroll')).toContainText('hello-iphone.txt');

      // 8) Disconnect all phones -> composer shows "No phones connected" toast
      phoneA.close();
      phoneB.close();
      await expect(win.locator('.v2-count-pill')).toHaveText('0 online');
      await expect(connectBtn).toBeVisible();
      await expect(win.locator('.v2-device-offline-tag').first()).toBeVisible();
      await composerInput.fill('offline attempt');
      await win.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(win.locator('.v2-toast', { hasText: 'No phones connected' })).toBeVisible();

      // 9) Restart behavior: quit and relaunch same userDataDir on new port -> text/sent gone, received file remains as "In DropLAN folder"
      await closeElectronApp(electronApp);
      electronApp = null;

      const port2 = await allocateFreePort();
      const reboot = await launchDesktopApp(userDataDir, port2);
      electronApp = reboot.app;
      const win2 = reboot.win;

      await expect(win2.locator('.v2-feed-scroll')).toContainText('hello-iphone.txt');
      await expect(
        win2.locator('.v2-feed-card--received', { hasText: 'hello-iphone.txt' })
      ).toContainText('In DropLAN folder');
      await expect(win2.locator('.v2-feed-scroll')).not.toContainText('note for everyone');
      await expect(win2.locator('.v2-feed-scroll')).not.toContainText('send-1.txt');
    } finally {
      for (const p of phones) p.close();
      await closeElectronApp(electronApp);
      removeDirWithRetry(userDataDir);
      removeDirWithRetry(dlDir);
      removeDirWithRetry(srcDir);
    }
  });

  test('Connect a phone popup (tabs, 60s Browser rotation, focus trap, Esc) and plain bottom-right toast above composer', async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-qr-ud-'));
    const dlDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-qr-dl-'));
    mkdirSync(dlDir, { recursive: true });
    writeFileSync(
      join(userDataDir, 'settings.json'),
      JSON.stringify({
        downloadFolder: dlDir,
        launchAtLogin: false,
        pinLength: 4,
        uiVersion: 'v2',
      })
    );

    const phones: PhoneClient[] = [];
    let electronApp: ElectronApplication | null = null;

    try {
      const port = await allocateFreePort();
      const boot = await launchDesktopApp(userDataDir, port);
      electronApp = boot.app;
      const { win, pin, baseUrl, localSecret } = boot;

      const connectBtn = win.getByRole('button', { name: 'Connect a phone' });
      await expect(connectBtn).toBeVisible();

      // Install fake clock before opening modal so 60s Browser QR rotation timer is controlled
      await win.clock.install({ time: Date.now() });
      await connectBtn.click();

      const dialog = win.getByRole('dialog', { name: 'Connect a phone' });
      await expect(dialog).toBeVisible();

      const browserTab = dialog.getByRole('tab', { name: 'Browser' });
      const androidTab = dialog.getByRole('tab', { name: 'Android app' });
      await expect(browserTab).toHaveAttribute('aria-selected', 'true');
      await expect(androidTab).toHaveAttribute('aria-selected', 'false');

      const browserQr = dialog.getByAltText('Browser Connection QR Code');
      await expect(browserQr).toBeVisible();
      const firstQrSrc = await browserQr.getAttribute('src');
      expect(firstQrSrc).toContain('data:image/png');
      await expect(dialog).toContainText(`PIN ${pin}`);
      await expect(dialog.getByRole('button', { name: 'Copy address' })).toBeVisible();
      await expect(dialog.getByAltText('Android Pairing QR Code')).toHaveCount(0);

      // Focus trap keeps Tab and Shift+Tab inside the dialog
      for (let i = 0; i < 6; i++) {
        await win.keyboard.press('Tab');
        const inside = await win.evaluate(() => {
          const dlg = document.querySelector('[role="dialog"]');
          return Boolean(dlg && document.activeElement && dlg.contains(document.activeElement));
        });
        expect(inside).toBe(true);
      }
      await win.keyboard.press('Shift+Tab');
      const insideShift = await win.evaluate(() => {
        const dlg = document.querySelector('[role="dialog"]');
        return Boolean(dlg && document.activeElement && dlg.contains(document.activeElement));
      });
      expect(insideShift).toBe(true);

      // Fast-forward 61s -> Browser QR rotates automatically
      await win.clock.fastForward(61_000);
      await expect.poll(async () => await browserQr.getAttribute('src')).not.toBe(firstQrSrc);

      // Switch to Android app tab -> mints single-use QR, hides Browser QR & fingerprint
      await androidTab.click();
      await expect(androidTab).toHaveAttribute('aria-selected', 'true');
      await expect(dialog.getByAltText('Browser Connection QR Code')).toHaveCount(0);
      const androidQr = dialog.getByAltText('Android Pairing QR Code');
      await expect(androidQr).toBeVisible();
      const androidSrc1 = await androidQr.getAttribute('src');
      await expect(dialog).toContainText('single use');
      await expect(dialog.getByRole('button', { name: 'Copy link' })).toBeVisible();
      await expect(dialog).toContainText('Expires in');
      await expect(dialog).not.toContainText('sha256/');

      await dialog.getByRole('button', { name: 'New code' }).click();
      await expect.poll(async () => await androidQr.getAttribute('src')).not.toBe(androidSrc1);

      // Escape closes modal and returns focus to the sidebar Connect button
      await win.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(connectBtn).toBeFocused();

      // Default toast position is bottom-right above the composer with plain title + detail
      const phone = await authenticatePhone(baseUrl, pin, 'Mozilla/5.0 (iPhone)', localSecret);
      phones.push(phone);

      const toastRegion = win.locator('.v2-toast-region--bottom-right');
      await expect(toastRegion).toBeVisible();
      const toast = toastRegion.locator('.v2-toast', { hasText: 'iPhone connected' }).first();
      await expect(toast).toBeVisible();
      await expect(toast).toContainText('Browser');

      const toastBox = await toast.boundingBox();
      const composerBox = await win.locator('.v2-composer').boundingBox();
      expect(toastBox).not.toBeNull();
      expect(composerBox).not.toBeNull();
      if (toastBox && composerBox) {
        expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(composerBox.y);
      }
    } finally {
      for (const p of phones) p.close();
      await closeElectronApp(electronApp);
      removeDirWithRetry(userDataDir);
      removeDirWithRetry(dlDir);
    }
  });

  test('deduplicates connect/disconnect toasts, suppresses brief <4s drops, and fires single toast on Mac Disconnect', async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-toast-ud-'));
    const dlDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-toast-dl-'));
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

    const phones: PhoneClient[] = [];
    let electronApp: ElectronApplication | null = null;

    try {
      const port = await allocateFreePort();
      const boot = await launchDesktopApp(userDataDir, port);
      electronApp = boot.app;
      const { win, pin, baseUrl, localSecret } = boot;

      // Ensure Electron window holds macOS focus on CI runners so in-app connection toasts fire instead of native notifications
      await electronApp.evaluate(({ BrowserWindow, app }) => {
        app.focus({ steal: true });
        const bw = BrowserWindow.getAllWindows()[0];
        bw?.show();
        bw?.focus();
      });
      await win.bringToFront();
      await win.locator('body').click();
      await expect.poll(() => win.evaluate(() => document.hasFocus())).toBe(true);

      const phone = await authenticatePhone(baseUrl, pin, 'Mozilla/5.0 (iPhone)', localSecret);
      phones.push(phone);

      // Connect notice fires exactly once
      await expect(win.locator('.v2-toast', { hasText: 'iPhone connected' })).toHaveCount(1);
      await win.locator('.v2-toast-dismiss').first().click();

      // Brief disconnect + reconnect within 4s grace stays silent
      phone.socket.disconnect();
      await expect(win.locator('.v2-count-pill')).toHaveText('0 online');
      const sock2 = connectSocket(baseUrl, {
        transports: ['polling', 'websocket'],
        query: { type: 'phone' },
        extraHeaders: {
          Cookie: phone.cookieHeader,
          'User-Agent': 'Mozilla/5.0 (iPhone)',
        },
        reconnection: false,
      });
      await new Promise<void>((resolve, reject) => {
        sock2.once('connect', () => resolve());
        sock2.once('connect_error', reject);
      });
      phones.push({
        cookieHeader: phone.cookieHeader,
        socket: sock2,
        close: () => sock2.disconnect(),
      });
      await expect(win.locator('.v2-count-pill')).toHaveText('1 online');
      await expect(win.locator('.v2-toast', { hasText: 'iPhone disconnected' })).toHaveCount(0);
      await expect(win.locator('.v2-toast', { hasText: 'iPhone connected' })).toHaveCount(0);

      // Intentional Disconnect from Mac sidebar emits "${name} disconnected" once (no duplicate "Device disconnected")
      await win.getByRole('button', { name: 'Disconnect iPhone' }).click();
      await expect(win.locator('.v2-toast', { hasText: 'iPhone disconnected' })).toHaveCount(1);
      await expect(win.locator('.v2-toast', { hasText: 'Device disconnected' })).toHaveCount(0);
    } finally {
      for (const p of phones) p.close();
      await closeElectronApp(electronApp);
      removeDirWithRetry(userDataDir);
      removeDirWithRetry(dlDir);
    }
  });
});
