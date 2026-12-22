import { existsSync, readdirSync, rmSync } from 'fs';
import { dirname, relative, resolve } from 'path';
import { fileURLToPath } from 'url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '..');

const STATIC_TARGETS = [
  'dist',
  'build',
  'coverage',
  'packages/types/dist',
  'packages/server/dist',
  'packages/client/dist',
  'packages/electron/dist',
];

const TSBUILDINFO_DIRS = [
  '.',
  'packages/types',
  'packages/server',
  'packages/client',
  'packages/electron',
  'e2e',
];

/** Verify target stays strictly inside repoRoot and never points at node_modules, src, or Electron build assets. */
export function isSafeCleanTarget(relPath, repoRoot = DEFAULT_REPO_ROOT) {
  if (!relPath || typeof relPath !== 'string') return false;
  const full = resolve(repoRoot, relPath);
  const rel = relative(repoRoot, full);
  if (!rel || rel === '.' || rel.startsWith('..')) return false;
  const segments = rel.split(/[/\\]/);
  if (segments.includes('node_modules') || segments.includes('src')) return false;
  if (rel === 'packages/electron/build' || rel.startsWith('packages/electron/build/')) {
    return false;
  }
  return true;
}

/** Enumerate all safe build-output paths relative to repoRoot. */
export function getCleanTargets(repoRoot = DEFAULT_REPO_ROOT) {
  const targets = [...STATIC_TARGETS];
  for (const dirRel of TSBUILDINFO_DIRS) {
    const dirAbs = resolve(repoRoot, dirRel);
    if (!existsSync(dirAbs)) continue;
    for (const entry of readdirSync(dirAbs)) {
      if (entry.endsWith('.tsbuildinfo')) {
        targets.push(dirRel === '.' ? entry : `${dirRel}/${entry}`);
      }
    }
  }
  return targets.filter((rel) => isSafeCleanTarget(rel, repoRoot));
}

export function runClean(repoRoot = DEFAULT_REPO_ROOT, rmFn = rmSync) {
  const removed = [];
  for (const rel of getCleanTargets(repoRoot)) {
    const abs = resolve(repoRoot, rel);
    if (!existsSync(abs)) continue;
    rmFn(abs, { recursive: true, force: true });
    removed.push(rel);
  }
  return removed;
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const removed = runClean();
  console.log(removed.length > 0 ? `[clean] Removed: ${removed.join(', ')}` : '[clean] Already clean');
}
