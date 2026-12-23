import { execFileSync, spawn } from 'child_process';
import { randomBytes } from 'crypto';
import { dirname, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_VITE_DEV_URL = 'http://127.0.0.1:5173';

/**
 * Build the child-process environment for `npm run dev`.
 * Generates a fresh 32-byte per-launch local secret when none is supplied,
 * without ever printing it to stdout/stderr or writing it to disk.
 */
export function createDevLaunchEnv(baseEnv = process.env) {
  const existingSecret = baseEnv['DROPLAN_LOCAL_SECRET'];
  const secret =
    typeof existingSecret === 'string' && existingSecret.length > 0
      ? existingSecret
      : randomBytes(32).toString('hex');

  const viteUrl = baseEnv['VITE_DEV_SERVER_URL'] || DEFAULT_VITE_DEV_URL;

  return {
    ...baseEnv,
    DROPLAN_LOCAL_SECRET: secret,
    VITE_DEV_SERVER_URL: viteUrl,
  };
}

function runDev() {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const concurrentlyBin = resolve(
    REPO_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'concurrently.cmd' : 'concurrently'
  );

  for (const workspace of ['packages/types', 'packages/electron', 'packages/server']) {
    execFileSync(npmBin, ['run', 'build', `--workspace=${workspace}`], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
  }

  const devEnv = createDevLaunchEnv(process.env);
  const child = spawn(
    concurrentlyBin,
    [
      '-k',
      '-n',
      'server,client,electron',
      '-c',
      'green,cyan,magenta',
      'npm run dev --workspace=packages/server',
      'npm run dev --workspace=packages/client',
      'npm run dev --workspace=packages/electron',
    ],
    {
      cwd: REPO_ROOT,
      env: devEnv,
      stdio: 'inherit',
    }
  );

  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
}

const isDirectExecution =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectExecution) {
  runDev();
}
