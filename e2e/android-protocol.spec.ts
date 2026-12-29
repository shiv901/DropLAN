import { _electron as electron, test, expect, type ElectronApplication } from '@playwright/test';
import { createHash, randomBytes, X509Certificate } from 'crypto';
import { Agent as HttpsAgent, request as httpsRequest } from 'https';
import { createServer } from 'net';
import { connect as tlsConnect, type ConnectionOptions } from 'tls';
import { createRequire } from 'module';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { io as connectSocket, type Socket } from 'socket.io-client';
import { closeElectronApp, mintQrToken, removeDirWithRetry } from './helpers/auth';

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

function createSpkiPinnedAgent(expectedFpBase64Url: string): HttpsAgent {
  const agent = new HttpsAgent({
    keepAlive: false,
    rejectUnauthorized: false,
  });
  const origCreateConnection = (
    agent as unknown as {
      createConnection: (opts: ConnectionOptions, cb?: () => void) => NodeJS.ReadWriteStream;
    }
  ).createConnection;
  (
    agent as unknown as {
      createConnection: (opts: ConnectionOptions, cb?: () => void) => NodeJS.ReadWriteStream;
    }
  ).createConnection = function (opts: ConnectionOptions, cb?: () => void) {
    const tlsOpts: ConnectionOptions = { ...opts, rejectUnauthorized: false };
    const sock = tlsConnect(tlsOpts, cb);
    sock.once('secureConnect', () => {
      try {
        const peer = sock.getPeerCertificate(true) as { raw?: Buffer };
        if (!peer?.raw || peer.raw.length === 0) {
          sock.destroy(new Error('Missing server certificate DER'));
          return;
        }
        const spki = new X509Certificate(peer.raw).publicKey.export({
          type: 'spki',
          format: 'der',
        });
        const actualFp = createHash('sha256').update(spki).digest('base64url');
        if (actualFp !== expectedFpBase64Url) {
          sock.destroy(
            new Error(`SPKI pin mismatch: expected ${expectedFpBase64Url}, got ${actualFp}`)
          );
        }
      } catch (err) {
        sock.destroy(err instanceof Error ? err : new Error('SPKI check failed'));
      }
    });
    void origCreateConnection;
    return sock;
  };
  return agent;
}

async function pinnedHttpsCall(opts: {
  port: number;
  expectedFpBase64Url: string;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
}): Promise<{ status: number; body: Buffer }> {
  const agent = createSpkiPinnedAgent(opts.expectedFpBase64Url);
  try {
    return await new Promise((resolve, reject) => {
      const req = httpsRequest(
        {
          hostname: '127.0.0.1',
          port: opts.port,
          path: opts.path,
          method: opts.method,
          agent,
          headers: {
            Host: `127.0.0.1:${opts.port}`,
            ...(opts.headers ?? {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks),
            });
          });
        }
      );
      req.once('error', reject);
      if (opts.body !== undefined) {
        req.write(opts.body);
      }
      req.end();
    });
  } finally {
    agent.destroy();
  }
}

async function connectPinnedAndroidSocket(opts: {
  httpsPort: number;
  expectedFpBase64Url: string;
  deviceToken: string;
}): Promise<Socket> {
  const agent = createSpkiPinnedAgent(opts.expectedFpBase64Url);
  return await new Promise((resolve, reject) => {
    const sock = connectSocket(`https://127.0.0.1:${opts.httpsPort}`, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: {
        Authorization: `Bearer ${opts.deviceToken}`,
      },
      auth: { token: opts.deviceToken },
      transportOptions: {
        websocket: {
          agent,
        },
      },
    } as Record<string, unknown>);

    const timer = setTimeout(() => {
      sock.disconnect();
      agent.destroy();
      reject(new Error('Timed out connecting pinned Android WSS socket'));
    }, 8000);

    sock.once('connect', () => {
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once('connect_error', (err) => {
      clearTimeout(timer);
      sock.disconnect();
      agent.destroy();
      reject(err);
    });
  });
}

test.describe('Android Pinned HTTPS & Pairing Protocol E2E', () => {
  test('SPKI pinning fails on wrong pin, pairs via Mac approval, transfers files & text over HTTPS/WSS, survives restart, and cuts off on Forget', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const userDataDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-and-ud-'));
    const dlDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-and-dl-'));
    const pushSrcDir = mkdtempSync(join(tmpdir(), 'droplan-e2e-and-push-'));
    mkdirSync(dlDir, { recursive: true });
    mkdirSync(pushSrcDir, { recursive: true });

    const localSecret = randomBytes(32).toString('hex');
    const cleanEnv = { ...process.env };
    delete cleanEnv['VITE_DEV_SERVER_URL'];
    delete cleanEnv['NODE_ENV'];

    let electronApp: ElectronApplication | null = null;
    let androidSock: Socket | null = null;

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

      const win = await electronApp.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await expect(win.getByRole('heading', { name: 'Transfers' })).toBeVisible();

      // Configure download folder to isolated temp dir & set browser requireApproval=false
      // so we prove Android pairing STILL requires approval on the Mac.
      const baseUrl = `http://127.0.0.1:${port}`;
      await expect
        .poll(async () => {
          const r = await fetch(`${baseUrl}/api/health`).catch(() => null);
          return r?.status ?? 0;
        })
        .toBe(200);

      await fetch(`${baseUrl}/api/admin/set-download-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
        body: JSON.stringify({ folder: dlDir }),
      });
      await win.evaluate(
        async ({ folder }) => {
          const bridge = (
            window as unknown as {
              electron?: { invoke: (c: string, a?: unknown) => Promise<unknown> };
            }
          ).electron;
          await bridge?.invoke('app:saveSettings', {
            downloadFolder: folder,
            requireApproval: false,
            pinLength: 6,
            uiVersion: 'v2',
          });
        },
        { folder: dlDir }
      );

      // 1. Click "Connect a phone" in V2 sidebar -> switch to Android app tab (no visible fingerprint or HTTPS port)
      await expect(win.getByText('No phones connected')).toBeVisible();
      await win.getByRole('button', { name: 'Connect a phone' }).click();
      const pairDialog = win.getByRole('dialog', { name: 'Connect a phone' });
      await expect(pairDialog).toBeVisible();
      await pairDialog.getByRole('tab', { name: 'Android app' }).click();
      await expect(pairDialog.getByAltText('Android Pairing QR Code')).toBeVisible();
      await expect(pairDialog.getByRole('button', { name: 'Copy link' })).toBeVisible();
      await expect(pairDialog.getByRole('button', { name: 'New code' })).toBeVisible();
      await expect(pairDialog).not.toContainText('sha256/');
      await expect(pairDialog).not.toContainText(`:${httpsPort}`);

      // Also retrieve structured payload directly from main IPC to simulate scanning QR
      const qrInfo = (await win.evaluate(async () => {
        const bridge = (
          window as unknown as { electron?: { invoke: (c: string) => Promise<unknown> } }
        ).electron;
        return (await bridge?.invoke('app:mintAndroidPairQr')) as {
          pairUrl: string;
          fingerprintDisplay: string;
          httpsPort: number;
          serverId: string;
        };
      }))!;

      const parsedUri = new URL(qrInfo.pairUrl);
      expect(parsedUri.protocol).toBe('droplan:');
      expect(parsedUri.hostname).toBe('pair');
      expect(parsedUri.searchParams.get('port')).toBe(String(httpsPort));
      const expectedFp = parsedUri.searchParams.get('fp')!;
      const pairToken = parsedUri.searchParams.get('token')!;
      expect(expectedFp).toBeTruthy();
      expect(expectedFp).not.toMatch(/[+/=]/);
      expect(pairToken).toBeTruthy();

      // 2. Wrong SPKI fingerprint MUST fail TLS handshake
      await expect(
        pinnedHttpsCall({
          port: httpsPort,
          expectedFpBase64Url: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          method: 'GET',
          path: '/api/health',
        })
      ).rejects.toThrow(/SPKI pin mismatch/i);

      // 3. Correct SPKI pin works for /api/health, refuses protected routes pre-pairing
      const healthRes = await pinnedHttpsCall({
        port: httpsPort,
        expectedFpBase64Url: expectedFp,
        method: 'GET',
        path: '/api/health',
      });
      expect(healthRes.status).toBe(200);

      const prePairFiles = await pinnedHttpsCall({
        port: httpsPort,
        expectedFpBase64Url: expectedFp,
        method: 'GET',
        path: '/api/files',
      });
      expect(prePairFiles.status).toBe(401);

      // 4. Pair over HTTPS -> always pending (202), single-use token replay refused (401)
      const installId = 'pixel8-e2e-install-9999';
      const pairReq = await pinnedHttpsCall({
        port: httpsPort,
        expectedFpBase64Url: expectedFp,
        method: 'POST',
        path: '/api/pair',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: pairToken,
          installId,
          deviceName: 'Pixel 8',
        }),
      });
      expect(pairReq.status).toBe(202);
      const { pollToken } = JSON.parse(pairReq.body.toString('utf8')) as {
        requestId: string;
        pollToken: string;
      };
      expect(pollToken).toBeTruthy();

      const replayReq = await pinnedHttpsCall({
        port: httpsPort,
        expectedFpBase64Url: expectedFp,
        method: 'POST',
        path: '/api/pair',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: pairToken,
          installId: 'another-install',
          deviceName: 'Impostor',
        }),
      });
      expect(replayReq.status).toBe(401);

      // 5. Pending pairing hides "No phones connected" empty state; universal top-center approval popup appears -> click Allow
      await expect(win.getByText('No phones connected')).toHaveCount(0);
      const approvalCard = win.locator('.v2-approval-card').first();
      await expect(approvalCard).toContainText('Android app pairing request');
      await expect(approvalCard).toContainText('Pixel 8');
      await approvalCard.getByRole('button', { name: 'Allow' }).click();
      await expect(pairDialog).toBeHidden();

      // Poll receives deviceToken ONCE
      const pollDone = await pinnedHttpsCall({
        port: httpsPort,
        expectedFpBase64Url: expectedFp,
        method: 'POST',
        path: '/api/pair/status',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pollToken }),
      });
      expect(pollDone.status).toBe(200);
      const handover = JSON.parse(pollDone.body.toString('utf8')) as {
        status: string;
        deviceId: string;
        deviceToken: string;
      };
      expect(handover.status).toBe('approved');
      expect(handover.deviceToken.length).toBeGreaterThanOrEqual(42);

      // Credential separation: Bearer token rejected on HTTP listener
      const httpBearerRes = await fetch(`${baseUrl}/api/files`, {
        headers: { Authorization: `Bearer ${handover.deviceToken}` },
      });
      expect(httpBearerRes.status).toBe(401);

      // 6. Connect Android WSS socket AND a mobile browser tab -> Mac labels both · App and · Browser
      androidSock = await connectPinnedAndroidSocket({
        httpsPort,
        expectedFpBase64Url: expectedFp,
        deviceToken: handover.deviceToken,
      });

      const qrBrowserTok = await mintQrToken(baseUrl, localSecret);
      const ctxBrowser = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const phonePage = await ctxBrowser.newPage();
      await phonePage.goto(`${baseUrl}/?q=${encodeURIComponent(qrBrowserTok)}`, {
        waitUntil: 'domcontentloaded',
      });
      await expect(phonePage.locator('#conn-text')).toHaveText('Online', { timeout: 10_000 });

      const deviceSidebar = win.getByRole('list', { name: 'Filter transfers by device' });
      await expect(deviceSidebar).toContainText('Pixel 8 · App');
      await expect(deviceSidebar).toContainText('· Browser');

      // 7. Bidirectional text & chunked file upload + Mac-to-Android push over HTTPS/WSS
      const sendTextRes = await pinnedHttpsCall({
        port: httpsPort,
        expectedFpBase64Url: expectedFp,
        method: 'POST',
        path: '/api/messages',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${handover.deviceToken}`,
        },
        body: JSON.stringify({ text: 'Hello from pinned Android HTTPS' }),
      });
      expect(sendTextRes.status).toBe(200);
      await expect(win.getByText('Hello from pinned Android HTTPS', { exact: true })).toBeVisible();

      const incomingPushPromise = new Promise<{ token: string; name: string }>((resolve) => {
        androidSock!.once('file:push', (offer: { token: string; name: string }) => resolve(offer));
      });
      const pushFile = join(pushSrcDir, 'from-mac-note.txt');
      writeFileSync(pushFile, 'mac-to-android-tls-payload', 'utf8');
      const grantRes = await fetch(`${baseUrl}/api/admin/push-grants`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
        body: JSON.stringify({ filePaths: [pushFile] }),
      });
      expect(grantRes.status).toBe(200);
      const { grants } = (await grantRes.json()) as { grants: Array<{ grantId: string }> };
      const pushRes = await fetch(`${baseUrl}/api/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-droplan-token': localSecret },
        body: JSON.stringify({
          grantIds: grants.map((g) => g.grantId),
          targetDeviceId: handover.deviceId,
        }),
      });
      expect(pushRes.status).toBe(200);

      const pushOffer = await incomingPushPromise;
      expect(pushOffer.name).toBe('from-mac-note.txt');
      const dlRes = await pinnedHttpsCall({
        port: httpsPort,
        expectedFpBase64Url: expectedFp,
        method: 'GET',
        path: `/api/push/${pushOffer.token}`,
        headers: { Authorization: `Bearer ${handover.deviceToken}` },
      });
      expect(dlRes.status).toBe(200);
      expect(dlRes.body.toString('utf8')).toBe('mac-to-android-tls-payload');

      // Chunked upload from Android over HTTPS
      const upPayload = Buffer.from('chunked-upload-via-android-https-tls-payload');
      const uploadId = `up-${randomBytes(8).toString('hex')}`;
      const chunkUp = await pinnedHttpsCall({
        port: httpsPort,
        expectedFpBase64Url: expectedFp,
        method: 'POST',
        path: '/api/upload/chunk',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(upPayload.length),
          'x-upload-id': uploadId,
          'x-file-name': encodeURIComponent('android-note.txt'),
          'x-file-size': String(upPayload.length),
          'x-chunk-offset': '0',
          Authorization: `Bearer ${handover.deviceToken}`,
        },
        body: upPayload,
      });
      expect(chunkUp.status).toBe(200);

      const completeUp = await pinnedHttpsCall({
        port: httpsPort,
        expectedFpBase64Url: expectedFp,
        method: 'POST',
        path: '/api/upload/complete',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${handover.deviceToken}`,
        },
        body: JSON.stringify({ uploadId }),
      });
      expect(completeUp.status).toBe(200);
      expect(readFileSync(join(dlDir, 'android-note.txt'), 'utf8')).toBe(
        upPayload.toString('utf8')
      );
      await expect(win.getByText('android-note.txt', { exact: true })).toBeVisible();

      // Clean up phone browser context before restart
      await ctxBrowser.close();
      androidSock.disconnect();
      androidSock = null;

      // 8. Restart Mac app with SAME userDataDir -> cert/SPKI preserved & paired Android reconnects WITHOUT re-pairing
      await closeElectronApp(electronApp);
      electronApp = null;

      const port2 = await allocateFreePort();
      const httpsPort2 = await allocateFreePort();
      electronApp = await electron.launch({
        executablePath: electronExecutablePath,
        args: [join(process.cwd(), 'dist', 'electron', 'main.js')],
        env: {
          ...cleanEnv,
          SERVER_PORT: String(port2),
          HTTPS_PORT: String(httpsPort2),
          DROPLAN_USER_DATA: userDataDir,
          DROPLAN_LOCAL_SECRET: localSecret,
        },
      });
      const win2 = await electronApp.firstWindow();
      await win2.waitForLoadState('domcontentloaded');
      const baseUrl2 = `http://127.0.0.1:${port2}`;
      await expect
        .poll(async () => {
          const r = await fetch(`${baseUrl2}/api/health`).catch(() => null);
          return r?.status ?? 0;
        })
        .toBe(200);

      const resAfterRestart = await pinnedHttpsCall({
        port: httpsPort2,
        expectedFpBase64Url: expectedFp,
        method: 'GET',
        path: '/api/files',
        headers: { Authorization: `Bearer ${handover.deviceToken}` },
      });
      expect(resAfterRestart.status).toBe(200);

      // 8b. Pending pairing hides "No phones connected", and Deny brings it back when no devices exist
      await expect(win2.getByText('No phones connected')).toBeVisible();
      const denyMintRes = await fetch(`${baseUrl2}/api/admin/android/pair-qr`, {
        method: 'POST',
        headers: { 'x-droplan-token': localSecret },
      });
      expect(denyMintRes.status).toBe(200);
      const { token: denyPairToken } = (await denyMintRes.json()) as { token: string };
      const denyPairReq = await pinnedHttpsCall({
        port: httpsPort2,
        expectedFpBase64Url: expectedFp,
        method: 'POST',
        path: '/api/pair',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: denyPairToken,
          installId: 'deny-check-install-9',
          deviceName: 'Pixel 9',
        }),
      });
      expect(denyPairReq.status).toBe(202);
      const denyCard = win2.locator('.v2-approval-card').first();
      await expect(denyCard).toContainText('Pixel 9');
      await expect(win2.getByText('No phones connected')).toHaveCount(0);
      await denyCard.getByRole('button', { name: 'Deny' }).click();
      await expect(denyCard).toHaveCount(0);
      await expect(win2.getByText('No phones connected')).toBeVisible();

      androidSock = await connectPinnedAndroidSocket({
        httpsPort: httpsPort2,
        expectedFpBase64Url: expectedFp,
        deviceToken: handover.deviceToken,
      });

      // Send a text from Pixel 8 so it has a live feed item before Forget
      const keepMsgRes = await pinnedHttpsCall({
        port: httpsPort2,
        expectedFpBase64Url: expectedFp,
        method: 'POST',
        path: '/api/messages',
        headers: {
          Authorization: `Bearer ${handover.deviceToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ id: 'keep-after-forget-1', text: 'keep-feed-after-forget' }),
      });
      expect(keepMsgRes.status).toBe(200);
      await expect(win2.locator('.v2-feed-scroll')).toContainText('keep-feed-after-forget');
      await expect(win2.locator('.v2-device-list')).toContainText('Pixel 8');

      const forgottenPromise = new Promise<string>((resolve) => {
        androidSock!.once('session:expired', (payload: { reason?: string }) =>
          resolve(payload?.reason ?? '')
        );
        androidSock!.once('disconnect', (reason: string) => resolve(reason));
      });

      // 9. Open Settings -> Forget "Pixel 8" -> cuts off socket, revokes token, and removes device from sidebar immediately (feed item stays)
      await win2.getByRole('button', { name: 'Open settings' }).click();
      const settingsDialog = win2.getByRole('dialog', { name: 'Settings' });
      await expect(settingsDialog.getByText('Pixel 8')).toBeVisible();
      await settingsDialog.getByRole('button', { name: 'Forget Pixel 8' }).click();

      const discReason = await forgottenPromise;
      expect(discReason).toBeTruthy();

      await settingsDialog.getByRole('button', { name: 'Close' }).click();
      await expect(win2.locator('.v2-device-list')).toHaveCount(0);
      await expect(win2.getByText('No phones connected')).toBeVisible();
      await expect(win2.locator('.v2-feed-scroll')).toContainText('keep-feed-after-forget');

      const afterForget = await pinnedHttpsCall({
        port: httpsPort2,
        expectedFpBase64Url: expectedFp,
        method: 'GET',
        path: '/api/files',
        headers: { Authorization: `Bearer ${handover.deviceToken}` },
      });
      expect(afterForget.status).toBe(401);
    } finally {
      androidSock?.disconnect();
      await closeElectronApp(electronApp);
      removeDirWithRetry(userDataDir);
      removeDirWithRetry(dlDir);
      removeDirWithRetry(pushSrcDir);
    }
  });
});
