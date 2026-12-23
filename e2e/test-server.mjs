import { createServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const dlDir = mkdtempSync(join(tmpdir(), 'droplan-pw-dl-'));
const srcDir = mkdtempSync(join(tmpdir(), 'droplan-pw-src-'));
process.env['DOWNLOAD_FOLDER'] = dlDir;

const { createApp, attachSocketHandlers, createSocketAllowRequest } = await import(
  '../dist/server/server.js'
);
const { SESSION_CODE } = await import('../dist/server/session.js');
const { setUploadDir } = await import('../dist/server/routes/upload.js');
const { clearPushOffers } = await import('../dist/server/store/pushStore.js');

setUploadDir(dlDir);

let handler = null;
const httpServer = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/__e2e/clear-pushes') {
    clearPushOffers();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  handler?.(req, res);
});

const ioServer = new SocketIOServer(httpServer, {
  allowRequest: createSocketAllowRequest(httpServer),
});
const app = createApp(ioServer, httpServer);
handler = app;
attachSocketHandlers(ioServer, httpServer);

function shutdown() {
  ioServer.close(() => {
    httpServer.close(() => {
      rmSync(dlDir, { recursive: true, force: true });
      rmSync(srcDir, { recursive: true, force: true });
      process.exit(0);
    });
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

httpServer.listen(0, '127.0.0.1', () => {
  const port = httpServer.address().port;
  process.stdout.write(
    JSON.stringify({
      baseUrl: `http://127.0.0.1:${port}`,
      pin: SESSION_CODE,
      dlDir,
      srcDir,
    }) + '\n'
  );
});
