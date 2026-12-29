import { existsSync, readFileSync, writeFileSync } from 'fs';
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

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function isValidSemver(version) {
  return typeof version === 'string' && SEMVER_RE.test(version.trim());
}

export function parseSemverParts(version) {
  const trimmed = String(version ?? '').trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    hasSuffix: trimmed.includes('-') || trimmed.includes('+'),
    raw: trimmed,
  };
}

export function computeNextSemver(currentVersion, bumpOrVersion) {
  const target = String(bumpOrVersion ?? '').trim();
  if (target === 'major' || target === 'minor' || target === 'patch') {
    const parts = parseSemverParts(currentVersion);
    if (!parts) {
      throw new Error(`Cannot apply "${target}" bump to invalid version "${currentVersion}".`);
    }
    if (target === 'major') {
      return `${parts.major + 1}.0.0`;
    }
    if (target === 'minor') {
      return `${parts.major}.${parts.minor + 1}.0`;
    }
    return `${parts.major}.${parts.minor}.${parts.patch + 1}`;
  }
  if (!isValidSemver(target)) {
    throw new Error(
      `Invalid version "${bumpOrVersion}". Expected semver like 0.17.0 or major|minor|patch.`
    );
  }
  return target;
}

export function computeAndroidVersionCode(version) {
  const parts = parseSemverParts(version);
  if (!parts) {
    throw new Error(`Invalid version "${version}" for Android versionCode.`);
  }
  return Math.max(1, parts.major * 10000 + parts.minor * 100 + parts.patch);
}

export function isMajorOrMinorVersion(version) {
  const parts = parseSemverParts(version);
  return Boolean(parts && !parts.hasSuffix && parts.patch === 0);
}

export function shouldAutoRelease(previousVersion, currentVersion, options = {}) {
  const cur = String(currentVersion ?? '').trim();
  if (!isMajorOrMinorVersion(cur)) {
    return false;
  }
  if (options.releaseExists === false) {
    return true;
  }
  const prev = previousVersion == null ? '' : String(previousVersion).trim();
  if (!prev || prev === cur) {
    return false;
  }
  return true;
}

export function setWorkspaceVersions(nextVersion, repoRoot = DEFAULT_REPO_ROOT) {
  const trimmed = String(nextVersion ?? '').trim();
  if (!isValidSemver(trimmed)) {
    throw new Error(`Invalid version "${nextVersion}". Expected semver like 0.17.0.`);
  }

  const updated = [];
  for (const relPath of VERSION_PACKAGE_PATHS) {
    const absPath = resolve(repoRoot, relPath);
    const pkg = JSON.parse(readFileSync(absPath, 'utf8'));
    pkg.version = trimmed;
    writeFileSync(absPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    updated.push(relPath);
  }

  const gradleRel = 'android/app/build.gradle.kts';
  const gradlePath = resolve(repoRoot, gradleRel);
  if (existsSync(gradlePath)) {
    const rawGradle = readFileSync(gradlePath, 'utf8');
    const nextCode = computeAndroidVersionCode(trimmed);
    const nextGradle = rawGradle
      .replace(/(versionCode\s*=\s*)\d+/, `$1${nextCode}`)
      .replace(/(versionName\s*=\s*)"[^"]+"/, `$1"${trimmed}"`);
    if (nextGradle !== rawGradle) {
      writeFileSync(gradlePath, nextGradle, 'utf8');
      updated.push(gradleRel);
    }
  }

  const readmeRel = 'README.md';
  const readmePath = resolve(repoRoot, readmeRel);
  if (existsSync(readmePath)) {
    const rawReadme = readFileSync(readmePath, 'utf8');
    const nextReadme = rawReadme.replace(
      /(https:\/\/img\.shields\.io\/badge\/Version-)[^-]+(-blue)/g,
      `$1${trimmed.replace(/-/g, '--')}$2`
    );
    if (nextReadme !== rawReadme) {
      writeFileSync(readmePath, nextReadme, 'utf8');
      updated.push(readmeRel);
    }
  }

  return updated;
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const arg = process.argv[2];
  if (!arg) {
    console.error('Usage: npm run version:set -- <major|minor|patch|x.y.z>');
    process.exit(1);
  }
  try {
    const rootPkg = JSON.parse(readFileSync(resolve(DEFAULT_REPO_ROOT, 'package.json'), 'utf8'));
    const nextVersion = computeNextSemver(rootPkg.version, arg);
    const updated = setWorkspaceVersions(nextVersion);
    console.log(`[version:set] Set ${nextVersion} across: ${updated.join(', ')}`);
  } catch (err) {
    console.error('[version:set]', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
