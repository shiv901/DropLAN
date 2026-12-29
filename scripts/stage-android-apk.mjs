import { copyFileSync, existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

export function resolveStagedSourceApk(options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const env = options.env ?? process.env;
  const candidates = [];
  const explicit = env['DROPLAN_ANDROID_APK_PATH'];
  if (explicit && explicit.trim()) {
    candidates.push(explicit.trim());
  }
  candidates.push(join(repoRoot, 'build', 'android', 'droplan-android.apk'));

  for (const candidate of candidates) {
    try {
      if (!candidate.toLowerCase().endsWith('.apk') || !existsSync(candidate)) continue;
      const lst = lstatSync(candidate);
      if (!lst.isFile() || lst.isSymbolicLink()) continue;
      const resolved = realpathSync(candidate);
      const st = lstatSync(resolved);
      if (st.isFile() && st.size > 0) {
        return resolved;
      }
    } catch {
      // ignore invalid candidate
    }
  }
  return null;
}

export function stageAndroidApkForServer(options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const destDir = join(repoRoot, 'dist', 'server', 'assets');
  const destApk = join(destDir, 'droplan-android.apk');
  mkdirSync(destDir, { recursive: true });

  const source = resolveStagedSourceApk(options);
  if (!source) {
    rmSync(destApk, { force: true });
    return null;
  }
  copyFileSync(source, destApk);
  return destApk;
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const staged = stageAndroidApkForServer();
  if (staged) {
    process.stdout.write(`[stage-android-apk] Bundled Android APK at ${staged}\n`);
  }
}
