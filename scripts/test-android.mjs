#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const ANDROID_DIR = join(REPO_ROOT, 'android');
const SDK_ROOT =
  process.env.ANDROID_HOME ||
  process.env.ANDROID_SDK_ROOT ||
  join(process.env.HOME, 'Library/Android/sdk');
const JAVA_HOME = process.env.JAVA_HOME || '/opt/homebrew/opt/openjdk@17';
const AVD_NAME = process.env.DROPLAN_ANDROID_AVD || 'droplan_e2e';

const adbBin = join(SDK_ROOT, 'platform-tools/adb');
const emulatorBin = join(SDK_ROOT, 'emulator/emulator');
const avdmanagerBin = '/opt/homebrew/bin/avdmanager';

function log(message) {
  process.stdout.write(`${message}\n`);
}

function runSync(cmd, args, opts = {}) {
  const { env: extraEnv, ...restOpts } = opts;
  const env = {
    ...process.env,
    JAVA_HOME,
    ANDROID_HOME: SDK_ROOT,
    ANDROID_SDK_ROOT: SDK_ROOT,
    ...(extraEnv || {}),
  };
  const res = spawnSync(cmd, args, { stdio: 'inherit', env, ...restOpts });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function runAsync(cmd, args, opts = {}) {
  const { env: extraEnv, ...restOpts } = opts;
  const env = {
    ...process.env,
    JAVA_HOME,
    ANDROID_HOME: SDK_ROOT,
    ANDROID_SDK_ROOT: SDK_ROOT,
    ...(extraEnv || {}),
  };
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, { stdio: 'inherit', env, ...restOpts });
    child.on('error', rejectPromise);
    child.on('exit', (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`Command failed (${code}): ${cmd} ${args.join(' ')}`));
    });
  });
}

function getBootedSerial() {
  const res = spawnSync(adbBin, ['devices'], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  for (const line of res.stdout.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('emulator-') && trimmed.endsWith('\tdevice')) {
      return trimmed.split('\t')[0];
    }
  }
  return null;
}

async function waitForEmulatorBoot(timeoutMs = 180_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const serial = getBootedSerial();
    if (serial) {
      const prop = spawnSync(adbBin, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], {
        encoding: 'utf8',
      });
      if (prop.status === 0 && prop.stdout.trim() === '1') {
        return serial;
      }
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('Timed out waiting for Android emulator to boot');
}

function ensureAvdExists() {
  const avdEnv = {
    ...process.env,
    JAVA_HOME,
    ANDROID_HOME: SDK_ROOT,
    ANDROID_SDK_ROOT: SDK_ROOT,
    AVDMANAGER_OPTS: `-Dcom.android.sdkmanager.toolsdir=${join(SDK_ROOT, 'cmdline-tools', 'latest')}`,
  };
  const list = spawnSync(avdmanagerBin, ['list', 'avd'], {
    encoding: 'utf8',
    env: avdEnv,
  });
  if (list.stdout && list.stdout.includes(`Name: ${AVD_NAME}`)) return;

  log(`[android-test] Creating AVD ${AVD_NAME}...`);
  const create = spawnSync(
    avdmanagerBin,
    [
      'create',
      'avd',
      '-n',
      AVD_NAME,
      '-k',
      'system-images;android-37.0;google_apis;arm64-v8a',
      '--device',
      'pixel_6',
      '--force',
    ],
    {
      input: 'no\n',
      stdio: ['pipe', 'inherit', 'inherit'],
      env: avdEnv,
    }
  );
  if (create.status !== 0) {
    throw new Error('Failed to create AVD');
  }
}

async function main() {
  log('[android-test] 1/4 Running Android JVM unit tests...');
  runSync('./gradlew', ['testDebugUnitTest', '--no-daemon'], { cwd: ANDROID_DIR });

  if (process.env.ANDROID_UNIT_ONLY === '1') {
    log('[android-test] ANDROID_UNIT_ONLY=1 set; skipping emulator E2E.');
    return;
  }

  log('[android-test] 2/4 Building DropLAN server workspace...');
  runSync('npm', ['run', 'build', '--workspace=packages/types'], { cwd: REPO_ROOT });
  runSync('npm', ['run', 'build', '--workspace=packages/server'], { cwd: REPO_ROOT });

  const tempRoot = join(tmpdir(), `droplan-android-e2e-${randomBytes(6).toString('hex')}`);
  const uploadDir = join(tempRoot, 'downloads');
  const pushSourceDir = join(tempRoot, 'push-src');
  const dataDir = join(tempRoot, 'data');
  const tlsDir = join(tempRoot, 'tls');
  mkdirSync(uploadDir, { recursive: true });
  mkdirSync(pushSourceDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(tlsDir, { recursive: true });

  const localSecret = randomBytes(32).toString('hex');
  const ctrlSecret = randomBytes(24).toString('hex');
  process.env.PORT = '0';
  process.env.DROPLAN_LOCAL_SECRET = localSecret;
  process.env.DROPLAN_DATA_DIR = dataDir;
  process.env.DOWNLOAD_FOLDER = uploadDir;

  const { startServer } = await import(join(REPO_ROOT, 'dist/server/server.js'));
  const { setUploadDir, cleanupTempDir } = await import(
    join(REPO_ROOT, 'dist/server/routes/upload.js')
  );
  setUploadDir(uploadDir);

  let srv;
  let ctrlServer;
  let startedEmulatorProc = null;

  try {
    srv = await startServer({
      port: 0,
      httpsPort: 0,
      tlsDir,
      hostName: 'Test Mac',
    });

    // Deterministically slow down chunk #1 of any file containing "slow-cancel"
    // so Android UI tests can reliably click Cancel while the upload is in flight.
    const origListeners = srv.httpsServer.listeners('request').slice();
    srv.httpsServer.removeAllListeners('request');
    srv.httpsServer.on('request', (req, res) => {
      const xFileName = String(req.headers['x-file-name'] || '');
      let decoded = xFileName;
      try {
        decoded = decodeURIComponent(xFileName);
      } catch {
        // ignore decode error
      }
      if (req.url === '/api/upload/chunk' && decoded.includes('slow-cancel')) {
        setTimeout(() => {
          for (const listener of origListeners) listener.call(srv.httpsServer, req, res);
        }, 1200);
        return;
      }
      for (const listener of origListeners) listener.call(srv.httpsServer, req, res);
    });

    const httpsPort = srv.httpsPort;
    const httpPort = srv.port;
    const fp = srv.tlsIdentity.fingerprint.base64url;

    async function callMacLocal(method, path, body) {
      const headers = { 'x-droplan-token': localSecret };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const resp = await fetch(`http://127.0.0.1:${httpPort}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await resp.text();
      if (!resp.ok) throw new Error(`Local API ${method} ${path} failed: ${resp.status} ${text}`);
      return text ? JSON.parse(text) : {};
    }

    ctrlServer = https.createServer(
      { key: srv.tlsIdentity.keyPem, cert: srv.tlsIdentity.certPem },
      async (req, res) => {
        try {
          if (req.headers['x-test-secret'] !== ctrlSecret) {
            res.writeHead(401).end('Unauthorized');
            return;
          }
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const body = rawBody ? JSON.parse(rawBody) : {};

          if (req.method === 'POST' && req.url === '/test/mint-qr') {
            const minted = await callMacLocal('POST', '/api/admin/android/pair-qr', {});
            const uri = `droplan://pair?host=127.0.0.1&port=${httpsPort}&fp=${encodeURIComponent(fp)}&token=${encodeURIComponent(minted.token)}&name=Test%20Mac&sid=${encodeURIComponent(srv.tlsIdentity.serverId)}`;
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ uri, token: minted.token }));
            return;
          }

          if (req.method === 'POST' && req.url === '/test/approve-latest') {
            const { pending } = await callMacLocal('GET', '/api/devices/pending');
            const target = (pending || []).find((p) => p.kind === 'android_pair');
            if (!target) {
              res.writeHead(404).end(JSON.stringify({ error: 'No pending android pair request' }));
              return;
            }
            const out = await callMacLocal('POST', `/api/devices/${target.id}/approve`, {});
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(out));
            return;
          }

          if (req.method === 'GET' && req.url === '/test/uploaded-files') {
            const { files } = await callMacLocal('GET', '/api/files');
            const enriched = (files || []).map((f) => {
              const buf = f.diskPath && existsSync(f.diskPath) ? readFileSync(f.diskPath) : Buffer.alloc(0);
              const sha256 = createHash('sha256').update(buf).digest('hex');
              return { name: f.name, size: f.size, sha256 };
            });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ files: enriched }));
            return;
          }

          if (req.method === 'POST' && req.url === '/test/send-text') {
            const out = await callMacLocal('POST', '/api/messages', {
              text: body.text,
              targetDeviceId: 'all',
            });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(out));
            return;
          }

          if (req.method === 'GET' && req.url === '/test/messages') {
            const out = await callMacLocal('GET', '/api/messages');
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(out));
            return;
          }

          if (req.method === 'POST' && req.url === '/test/push-file') {
            const p = join(pushSourceDir, body.name);
            writeFileSync(p, body.content, 'utf8');
            const minted = await callMacLocal('POST', '/api/admin/push-grants', {
              filePaths: [p],
            });
            const grantIds = (minted.grants || []).map((g) => g.grantId);
            const out = await callMacLocal('POST', '/api/push', {
              grantIds,
              targetDeviceId: 'all',
            });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(out));
            return;
          }

          if (req.method === 'POST' && req.url === '/test/disconnect-all') {
            const { devices } = await callMacLocal('GET', '/api/devices');
            for (const d of devices || []) {
              if (d.clientType === 'android') {
                await callMacLocal('POST', `/api/devices/${encodeURIComponent(d.id)}/disconnect`);
              }
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ disconnected: (devices || []).length }));
            return;
          }

          if (req.method === 'POST' && req.url === '/test/forget-all') {
            const { devices } = await callMacLocal('GET', '/api/devices/trusted');
            for (const d of devices || []) {
              await callMacLocal('DELETE', `/api/devices/trusted/${d.id}`);
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ forgotten: (devices || []).length }));
            return;
          }

          res.writeHead(404).end('Not found');
        } catch (err) {
          res.writeHead(500).end(String(err));
        }
      }
    );

    await new Promise((resolveListen) => ctrlServer.listen(0, '127.0.0.1', resolveListen));
    ctrlServer.on('tlsClientError', (err) => log(`[ctrl tlsClientError] ${err?.message || err}`));
    srv.httpsServer.on('tlsClientError', (err) =>
      log(`[https tlsClientError] ${err?.message || err}`)
    );
    const ctrlPort = ctrlServer.address().port;

    log(`[android-test] Server ready on httpsPort=${httpsPort}, ctrlPort=${ctrlPort}`);
    log('[android-test] 3/4 Ensuring headless Android emulator is booted...');
    let serial = getBootedSerial();
    if (!serial) {
      ensureAvdExists();
      startedEmulatorProc = spawn(
        emulatorBin,
        [
          '-avd',
          AVD_NAME,
          '-no-window',
          '-no-audio',
          '-no-boot-anim',
          '-gpu',
          'swiftshader_indirect',
        ],
        {
          detached: true,
          stdio: 'ignore',
          env: { ...process.env, ANDROID_HOME: SDK_ROOT, ANDROID_SDK_ROOT: SDK_ROOT },
        }
      );
      serial = await waitForEmulatorBoot();
    }
    log(`[android-test] Using emulator ${serial}`);
    runSync(adbBin, ['-s', serial, 'reverse', `tcp:${httpsPort}`, `tcp:${httpsPort}`]);
    runSync(adbBin, ['-s', serial, 'reverse', `tcp:${ctrlPort}`, `tcp:${ctrlPort}`]);

    log('[android-test] 4/4 Running instrumented DropLanE2ETest...');
    await runAsync(
      './gradlew',
      [
        'connectedDebugAndroidTest',
        '--no-daemon',
        `-Pandroid.testInstrumentationRunnerArguments.droplanHost=127.0.0.1`,
        `-Pandroid.testInstrumentationRunnerArguments.droplanCtrlPort=${ctrlPort}`,
        `-Pandroid.testInstrumentationRunnerArguments.droplanFingerprint=${fp}`,
        `-Pandroid.testInstrumentationRunnerArguments.droplanCtrlSecret=${ctrlSecret}`,
      ],
      { cwd: ANDROID_DIR, env: { ANDROID_SERIAL: serial } }
    );
    log('[android-test] All Android unit & emulator E2E tests PASSED.');
  } catch (err) {
    const serial = getBootedSerial();
    if (serial) {
      const logcat = spawnSync(
        adbBin,
        [
          '-s',
          serial,
          'logcat',
          '-d',
          '-s',
          'DropLanE2E',
          'DropLanRepo',
          'DropLanSocket',
          'TestRunner',
          'AndroidRuntime',
          'ActivityScenario',
          'MonitoringInstrumentation',
          'ActivityTaskManager',
        ],
        { encoding: 'utf8' }
      );
      if (logcat.stdout) log(`[emulator logcat tail]\n${logcat.stdout}`);
    }
    throw err;
  } finally {
    if (ctrlServer) await new Promise((r) => ctrlServer.close(r));
    if (srv) await srv.close();
    cleanupTempDir();
    rmSync(tempRoot, { recursive: true, force: true });
    if (startedEmulatorProc) {
      const serial = getBootedSerial();
      if (serial) {
        spawnSync(adbBin, ['-s', serial, 'emu', 'kill'], { stdio: 'ignore' });
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
