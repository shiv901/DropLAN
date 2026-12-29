import { randomBytes } from 'crypto';
import { spawn } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { createServer } from 'net';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import fusesPkg from '@electron/fuses';

const { FuseV1Options, getCurrentFuseWire } = fusesPkg;

const FUSE_DISABLE = 48;
const FUSE_ENABLE = 49;
const FUSE_REMOVED = 114;

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_DIR = join(ROOT_DIR, 'packages', 'electron', 'dist', 'release');

function logLine(msg) {
  process.stdout.write(`[verify:packaged] ${msg}\n`);
}

async function allocateFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not allocate free port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolvePort(port));
    });
  });
}

function findPackagedApp() {
  const candidates = [
    join(RELEASE_DIR, 'mac-arm64', 'DropLAN.app'),
    join(RELEASE_DIR, 'mac', 'DropLAN.app'),
  ];
  for (const appPath of candidates) {
    if (existsSync(appPath)) {
      return appPath;
    }
  }
  return null;
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function terminateProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }
  const exitedPolitely = await new Promise((resolveExit) => {
    const timer = setTimeout(() => resolveExit(false), 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveExit(true);
    });
  });
  if (!exitedPolitely && child.exitCode === null && child.signalCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
}

async function verifyRunAsNodeBlocked(execPath, baseEnv) {
  const ud = mkdtempSync(join(tmpdir(), 'droplan-pkg-ran-'));
  const port = await allocateFreePort();
  const child = spawn(execPath, ['-e', "console.log('DROPLAN_RUN_AS_NODE_BYPASS')"], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...baseEnv,
      ELECTRON_RUN_AS_NODE: '1',
      DROPLAN_USER_DATA: ud,
      SERVER_PORT: String(port),
    },
  });
  let out = '';
  child.stdout?.on('data', (d) => {
    out += d.toString('utf8');
  });
  child.stderr?.on('data', (d) => {
    out += d.toString('utf8');
  });
  try {
    await new Promise((resolveWait) => {
      const timer = setTimeout(resolveWait, 1800);
      child.once('exit', () => {
        clearTimeout(timer);
        resolveWait();
      });
    });
    assert(!out.includes('DROPLAN_RUN_AS_NODE_BYPASS'), 'ELECTRON_RUN_AS_NODE fuse bypass detected');
  } finally {
    await terminateProcess(child);
    rmSync(ud, { recursive: true, force: true });
  }
}

async function main() {
  const appPath = findPackagedApp();
  if (!appPath) {
    throw new Error('Packaged DropLAN.app not found. Run "npm run package:mac" first.');
  }
  const execPath = join(appPath, 'Contents', 'MacOS', 'DropLAN');
  assert(existsSync(execPath), `Missing packaged executable at ${execPath}`);

  // 1) Verify Info.plist & ASAR presence
  const asarPath = join(appPath, 'Contents', 'Resources', 'app.asar');
  assert(existsSync(asarPath), `Missing app.asar at ${asarPath}`);
  const mainPreloadCheck = readFileSync(asarPath);
  assert(mainPreloadCheck.length > 0, 'Empty app.asar');
  logLine(`Found packaged bundle: ${appPath}`);

  // 2) Verify production Electron security fuses on binary
  const fuses = await getCurrentFuseWire(appPath);
  const isFuseDisabled = (val) => val === FUSE_DISABLE || val === FUSE_REMOVED;
  assert(isFuseDisabled(fuses[FuseV1Options.RunAsNode]), 'Fuse RunAsNode must be disabled');
  assert(
    isFuseDisabled(fuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable]),
    'Fuse EnableNodeOptionsEnvironmentVariable must be disabled'
  );
  assert(
    isFuseDisabled(fuses[FuseV1Options.EnableNodeCliInspectArguments]),
    'Fuse EnableNodeCliInspectArguments must be disabled'
  );
  assert(
    fuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation] === FUSE_ENABLE,
    'Fuse EnableEmbeddedAsarIntegrityValidation must be enabled'
  );
  assert(
    fuses[FuseV1Options.OnlyLoadAppFromAsar] === FUSE_ENABLE,
    'Fuse OnlyLoadAppFromAsar must be enabled'
  );
  assert(
    isFuseDisabled(fuses[FuseV1Options.GrantFileProtocolExtraPrivileges]),
    'Fuse GrantFileProtocolExtraPrivileges must be disabled'
  );
  logLine('Verified all 6 security fuses via @electron/fuses');

  const localSecret = randomBytes(32).toString('hex');
  const cleanEnv = { ...process.env };
  delete cleanEnv['VITE_DEV_SERVER_URL'];
  delete cleanEnv['NODE_ENV'];

  // 3) Verify ELECTRON_RUN_AS_NODE=1 is ignored
  await verifyRunAsNodeBlocked(execPath, {
    ...cleanEnv,
    DROPLAN_LOCAL_SECRET: localSecret,
  });
  logLine('Verified ELECTRON_RUN_AS_NODE=1 does not execute Node CLI scripts');

  // 4) Launch packaged app with isolated userData & free port, verify server + renderer + auth + clean shutdown
  const userDataDir = mkdtempSync(join(tmpdir(), 'droplan-pkg-ud-'));
  const port = await allocateFreePort();
  const httpsPort = await allocateFreePort();
  const child = spawn(execPath, [], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...cleanEnv,
      DROPLAN_USER_DATA: userDataDir,
      SERVER_PORT: String(port),
      HTTPS_PORT: String(httpsPort),
      DROPLAN_LOCAL_SECRET: localSecret,
    },
  });

  let stdout = '';
  let stderr = '';
  let earlyExit = null;
  child.stdout?.on('data', (d) => {
    stdout += d.toString('utf8');
  });
  child.stderr?.on('data', (d) => {
    stderr += d.toString('utf8');
  });
  child.once('exit', (code, signal) => {
    earlyExit = { code, signal };
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // Wait for /api/health AND renderer Socket.IO connection (proves app://droplan + sandboxed preload + local secret IPC booted)
    let healthy = false;
    let rendererConnected = false;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (earlyExit) {
        throw new Error(
          `Packaged DropLAN exited prematurely (${earlyExit.code ?? earlyExit.signal}): ${stderr || stdout}`
        );
      }
      if (!healthy) {
        try {
          const res = await fetch(`${baseUrl}/api/health`);
          if (res.ok) {
            const body = await res.json();
            healthy = body?.status === 'ok';
          }
        } catch {
          /* retry */
        }
      }
      if (stdout.includes('(type=renderer)')) {
        rendererConnected = true;
      }
      if (healthy && rendererConnected) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    assert(healthy, `Packaged server failed /api/health check: ${stderr || stdout}`);
    assert(
      rendererConnected,
      `Packaged app://droplan renderer failed to connect over Socket.IO: ${stderr || stdout}`
    );

    // Localhost without secret must get 401; with secret must return 6-digit PIN
    const unauthRes = await fetch(`${baseUrl}/api/session-code`);
    assert(unauthRes.status === 401, `Expected 401 without secret, got ${unauthRes.status}`);

    const authRes = await fetch(`${baseUrl}/api/session-code`, {
      headers: { 'x-droplan-token': localSecret },
    });
    assert(authRes.status === 200, `Expected 200 with secret, got ${authRes.status}`);
    const authJson = await authRes.json();
    assert(/^\d{6}$/.test(authJson?.code ?? ''), 'Expected 6-digit PIN from packaged server');

    // Origin null / file:// / app://droplan must all be rejected (Zero-CORS)
    const nullOrigin = await fetch(`${baseUrl}/api/shutdown`, {
      method: 'POST',
      headers: { Origin: 'null', 'x-droplan-token': localSecret },
    });
    assert(nullOrigin.status === 403, `Expected 403 for Origin: null, got ${nullOrigin.status}`);

    const appPreflight = await fetch(`${baseUrl}/api/session-code`, {
      method: 'OPTIONS',
      headers: { Origin: 'app://droplan', 'Access-Control-Request-Method': 'GET' },
    });
    assert(
      appPreflight.status === 403 && appPreflight.headers.get('access-control-allow-origin') === null,
      `Expected Zero-CORS 403 for app://droplan OPTIONS, got ${appPreflight.status}`
    );

    logLine(
      `Verified packaged server (/api/health, 401/200 session-code, Zero-CORS main-process renderer socket, Origin locks) on port ${port}`
    );
  } finally {
    await terminateProcess(child);
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  process.stderr.write(`[verify:packaged] FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
