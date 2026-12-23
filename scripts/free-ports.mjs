import { execFileSync } from 'child_process';
import { realpathSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '..');

/** Parse unique positive PIDs from `lsof -nP -iTCP:<port> -sTCP:LISTEN -Fp` stdout. */
export function parseLsofPids(stdout) {
  const pids = new Set();
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    if (!line.startsWith('p')) continue;
    const pid = Number.parseInt(line.slice(1).trim(), 10);
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return Array.from(pids);
}

/** True strictly when `text` references `root` on a valid path boundary (never matching sibling prefixes like `DropLAN-old`). */
function containsRepoPathBoundary(text, root) {
  if (!text || !root) return false;
  let idx = text.indexOf(root);
  while (idx !== -1) {
    const before = idx === 0 ? '' : text[idx - 1];
    const afterIdx = idx + root.length;
    const after = afterIdx >= text.length ? '' : text[afterIdx];
    const beforeOk = before === '' || /[\s"'=:,]/.test(before);
    const afterOk = after === '' || after === '/' || after === '\\' || /[\s"'`:,;)]/.test(after);
    if (beforeOk && afterOk) return true;
    idx = text.indexOf(root, idx + 1);
  }
  return false;
}

/** True when `dirPath` equals `root` or sits inside `root/` on a path boundary. */
function isInsideOrEqualRepo(dirPath, root) {
  if (!dirPath || !root) return false;
  return dirPath === root || dirPath.startsWith(`${root}/`) || dirPath.startsWith(`${root}\\`);
}

/**
 * True strictly when `commandLine` (or a resolved argument relative to `cwd`) belongs
 * to this DropLAN checkout or packaged `DropLAN.app`. Never uses hardcoded folder names.
 */
export function isDropLanProcess(commandLine, repoRoot, realRepoRoot = repoRoot, cwd = '') {
  const cmd = String(commandLine ?? '').trim();
  if (!cmd) return false;
  if (containsRepoPathBoundary(cmd, repoRoot)) return true;
  if (containsRepoPathBoundary(cmd, realRepoRoot)) return true;
  if (/(?:^|[\\/])DropLAN\.app(?:[\\/]|$)/.test(cmd)) return true;

  if (cwd) {
    const insideRepo = isInsideOrEqualRepo(cwd, repoRoot) || isInsideOrEqualRepo(cwd, realRepoRoot);
    if (insideRepo) {
      for (const token of cmd.split(/\s+/)) {
        if (!token || token.startsWith('-')) continue;
        if (!token.includes('/') && !token.includes('\\')) continue;
        const resolved = resolve(cwd, token);
        if (
          isInsideOrEqualRepo(resolved, repoRoot) ||
          isInsideOrEqualRepo(resolved, realRepoRoot)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Partition inspected port occupants into DropLAN-owned PIDs vs foreign processes.
 * Foreign processes on any port block cleanup so external apps are never terminated.
 */
export function classifyPortOccupants(occupants, repoRoot, realRepoRoot = repoRoot) {
  const own = [];
  const foreign = [];
  for (const item of occupants) {
    if (isDropLanProcess(item.command, repoRoot, realRepoRoot, item.cwd)) {
      own.push(item);
    } else {
      foreign.push(item);
    }
  }
  return { own, foreign };
}

function queryPidCwd(pid) {
  try {
    const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of out.split(/\r?\n/)) {
      if (line.startsWith('n')) return line.slice(1).trim();
    }
  } catch {
    /* ignore */
  }
  return '';
}

function queryPortListeners(port) {
  let pidOut = '';
  try {
    pidOut = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return [];
  }

  const pids = parseLsofPids(pidOut);
  return pids.map((pid) => {
    let command = '';
    try {
      command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      command = '';
    }
    const cwd = queryPidCwd(pid);
    return { port, pid, command: command || '(unknown command)', cwd };
  });
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function stopPidGracefully(pid, signalFn, aliveFn, waitMs = 1500) {
  try {
    signalFn(pid, 'SIGTERM');
  } catch (err) {
    if (err && err.code === 'ESRCH') return 'exited';
    throw err;
  }

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (!aliveFn(pid)) return 'sigterm';
    await sleep(50);
  }

  if (!aliveFn(pid)) return 'sigterm';
  try {
    signalFn(pid, 'SIGKILL');
  } catch (err) {
    if (err && err.code === 'ESRCH') return 'sigterm';
    throw err;
  }
  await sleep(100);
  return 'sigkill';
}

export async function runFreePorts(ports, options = {}) {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  let realRepoRoot = repoRoot;
  try {
    realRepoRoot = realpathSync(repoRoot);
  } catch {
    /* keep repoRoot when nonexistent in tests */
  }
  const inspectPort = options.inspectPort ?? queryPortListeners;
  const signalFn = options.signalFn ?? ((pid, sig) => process.kill(pid, sig));
  const aliveFn = options.aliveFn ?? isPidAlive;
  const waitMs = options.waitMs ?? 1500;
  const log = options.log ?? console.log;
  const error = options.error ?? console.error;

  const occupants = [];
  for (const port of ports) {
    occupants.push(...inspectPort(port));
  }
  if (occupants.length === 0) return { ok: true, killed: [], foreign: [] };

  const { own, foreign } = classifyPortOccupants(occupants, repoRoot, realRepoRoot);
  if (foreign.length > 0) {
    for (const item of foreign) {
      error(
        `[free-ports] Port ${item.port} is in use by non-DropLAN process PID ${item.pid}: ${item.command}`
      );
    }
    error('[free-ports] Refusing to kill external processes. Free those port(s) and retry.');
    return { ok: false, killed: [], foreign };
  }

  const seenPids = new Set();
  const killed = [];
  for (const item of own) {
    if (seenPids.has(item.pid)) continue;
    seenPids.add(item.pid);
    const method = await stopPidGracefully(item.pid, signalFn, aliveFn, waitMs);
    log(`[free-ports] Stopped DropLAN PID ${item.pid} on port ${item.port} (${method})`);
    killed.push({ ...item, method });
  }
  return { ok: true, killed, foreign: [] };
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const ports = process.argv
    .slice(2)
    .map((p) => Number.parseInt(p, 10))
    .filter((p) => Number.isInteger(p) && p > 0 && p <= 65535);
  if (ports.length === 0) {
    console.error('Usage: node scripts/free-ports.mjs <port...>');
    process.exit(1);
  }
  runFreePorts(ports)
    .then((res) => {
      process.exit(res.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error('[free-ports] Failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
