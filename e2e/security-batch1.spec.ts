import { test, expect } from '@playwright/test';
import { randomBytes } from 'crypto';
import { spawn, type ChildProcess } from 'child_process';
import { createServer, type Server as HttpServer } from 'http';
import { readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { openPhoneViaQrWithApproval } from './helpers/auth';

interface ServerHarness {
  baseUrl: string;
  pin: string;
  localSecret: string;
  dlDir: string;
  srcDir: string;
  close: () => Promise<void>;
}

async function startDropLanHarness(): Promise<ServerHarness> {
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
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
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

test.describe('Security Batch 1 E2E (F-01, F-02, F-03)', () => {
  test('F-01: hostile second-origin static page cannot read PIN, push outside files, or open renderer Socket.IO', async ({
    page,
  }) => {
    const droplan = await startDropLanHarness();
    const outsideFile = join(droplan.srcDir, 'host-secret.txt');
    writeFileSync(outsideFile, 'TOP-SECRET-CONTENT');

    let attackerServer: HttpServer | null = null;
    try {
      const targetOrigin = droplan.baseUrl;
      const sioBundle = readFileSync(
        join(process.cwd(), 'dist', 'server', 'browser-ui', 'socket.io.min.js'),
        'utf8'
      );

      const attackerHtml = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><script src="/sio.js"></script></head>
<body>
<script>
window.__attackResult = (async () => {
  const target = ${JSON.stringify(targetOrigin)};
  const outsideFile = ${JSON.stringify(outsideFile)};
  const out = {};

  try {
    const res = await fetch(target + '/api/session-code');
    out.sessionCodeReadable = res.ok;
    out.sessionCodeBody = await res.text();
  } catch (err) {
    out.sessionCodeBlocked = true;
  }

  try {
    const res = await fetch(target + '/api/files');
    out.filesReadable = res.ok;
  } catch (err) {
    out.filesBlocked = true;
  }

  try {
    const res = await fetch(target + '/api/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePaths: [outsideFile], targetDeviceId: 'all' })
    });
    out.pushOk = res.ok;
    out.pushStatus = res.status;
  } catch (err) {
    out.pushBlocked = true;
  }

  out.socketConnected = await new Promise((resolve) => {
    const sock = window.io(target, {
      query: { type: 'renderer' },
      transports: ['polling', 'websocket'],
      reconnection: false,
      timeout: 2000
    });
    const timer = setTimeout(() => { sock.close(); resolve(false); }, 2500);
    sock.on('connect', () => { clearTimeout(timer); sock.close(); resolve(true); });
    sock.on('connect_error', () => { clearTimeout(timer); sock.close(); resolve(false); });
  });

  return out;
})();
</script>
</body>
</html>`;

      attackerServer = createServer((req, res) => {
        if (req.url === '/sio.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript' });
          res.end(sioBundle);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(attackerHtml);
      });

      const srv = attackerServer;
      await new Promise<void>((resolve) => {
        srv.listen(0, '127.0.0.1', () => resolve());
      });
      const attackerPort = (attackerServer.address() as { port: number }).port;

      await page.goto(`http://127.0.0.1:${attackerPort}/attack.html`);
      const result = await page.evaluate(
        () =>
          (window as unknown as { __attackResult: Promise<Record<string, unknown>> }).__attackResult
      );

      expect(result['sessionCodeReadable']).toBeUndefined();
      expect(result['sessionCodeBlocked']).toBe(true);
      expect(result['filesReadable']).toBeUndefined();
      expect(result['filesBlocked']).toBe(true);
      expect(result['pushOk']).toBeUndefined();
      expect(result['pushBlocked']).toBe(true);
      expect(result['socketConnected']).toBe(false);

      // Confirm on the DropLAN server itself that zero pushes were created
      const pushesRes = await fetch(`${droplan.baseUrl}/api/pushes`, {
        headers: { 'x-droplan-token': droplan.localSecret },
      });
      expect(pushesRes.status).toBe(200);
      const pushesJson = (await pushesRes.json()) as { pushes: unknown[] };
      expect(pushesJson.pushes).toHaveLength(0);
    } finally {
      await new Promise<void>((resolve) => {
        if (attackerServer) attackerServer.close(() => resolve());
        else resolve();
      });
      await droplan.close();
    }
  });

  test('F-02 & F-03: malformed %ZZ multipart filename succeeds cleanly and V1 renders XSS payload filename without executing JS', async ({
    page,
  }) => {
    const droplan = await startDropLanHarness();
    const dialogs: string[] = [];
    page.on('dialog', async (d) => {
      dialogs.push(d.message());
      await d.dismiss();
    });

    try {
      // Authenticate via single-use QR URL + approval and upload both payloads before opening V1 UI
      await openPhoneViaQrWithApproval(page, droplan.baseUrl, droplan.localSecret);

      const cookieStr = (await page.context().cookies())
        .map((c) => `${c.name}=${c.value}`)
        .join('; ');

      // F-02: Upload malformed %ZZ filename via POST /api/upload
      const formBadPct = new FormData();
      formBadPct.append('files', new Blob(['pct-body'], { type: 'text/plain' }), 'bad%ZZname.txt');
      const upBadPct = await fetch(`${droplan.baseUrl}/api/upload`, {
        method: 'POST',
        headers: { Cookie: cookieStr },
        body: formBadPct,
      });
      expect(upBadPct.status).toBe(200);

      // F-03: Upload payload crafted for old inline onclick="downloadFile('${f.id}', '${escHtml(f.name)}')" (no '/', so basename preserves it verbatim)
      const xssName = "a');alert(1);'.txt";
      const formXss = new FormData();
      formXss.append('files', new Blob(['xss-safe-payload'], { type: 'text/plain' }), xssName);
      const upXss = await fetch(`${droplan.baseUrl}/api/upload`, {
        method: 'POST',
        headers: { Cookie: cookieStr },
        body: formXss,
      });
      expect(upXss.status).toBe(200);

      await page.goto(`${droplan.baseUrl}/?ui=v1`);
      await expect(page.locator('#file-list')).toBeVisible();

      // Both files render cleanly in V1 #file-list with zero dialog alerts
      const xssItem = page.locator('#file-list .file-item', { hasText: xssName });
      await expect(
        page.locator('#file-list .file-item', { hasText: 'bad%ZZname.txt' })
      ).toBeVisible();
      await expect(xssItem).toBeVisible();
      expect(dialogs).toEqual([]);

      // Clicking the V1 file item triggers file download cleanly and STILL triggers zero JS dialogs
      const dlPromise = page.waitForEvent('download');
      await xssItem.click();
      const download = await dlPromise;
      expect(download.suggestedFilename()).toBe('a___alert_1___.txt');
      expect(dialogs).toEqual([]);
    } finally {
      await droplan.close();
    }
  });
});
