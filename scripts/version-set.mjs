import { readFileSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '..');

export const VERSION_PACKAGE_PATHS = [
  'package.json',
  'packages/types/package.json',
  'packages/server/package.json',
  'packages/client/package.json',
  'packages/electron/package.json',
];

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function isValidSemver(version) {
  return typeof version === 'string' && SEMVER_RE.test(version.trim());
}

export function setWorkspaceVersions(nextVersion, repoRoot = DEFAULT_REPO_ROOT) {
  const trimmed = String(nextVersion ?? '').trim();
  if (!isValidSemver(trimmed)) {
    throw new Error(`Invalid version "${nextVersion}". Expected semver like 0.16.1.`);
  }

  const updated = [];
  for (const relPath of VERSION_PACKAGE_PATHS) {
    const absPath = resolve(repoRoot, relPath);
    const pkg = JSON.parse(readFileSync(absPath, 'utf8'));
    pkg.version = trimmed;
    writeFileSync(absPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    updated.push(relPath);
  }
  return updated;
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const nextVersion = process.argv[2];
  if (!nextVersion) {
    console.error('Usage: npm run version:set -- <x.y.z>');
    process.exit(1);
  }
  try {
    const updated = setWorkspaceVersions(nextVersion);
    console.log(`[version:set] Set ${nextVersion} across: ${updated.join(', ')}`);
  } catch (err) {
    console.error('[version:set]', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
