import { existsSync, lstatSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getAppVersion } from '../version.js';

export interface AndroidApkInfo {
  path: string;
  size: number;
  version: string;
  filename: string;
}

function validateRegularApkFile(candidate: string): { path: string; size: number } | null {
  try {
    if (!candidate.toLowerCase().endsWith('.apk') || !existsSync(candidate)) {
      return null;
    }
    const lst = lstatSync(candidate);
    if (!lst.isFile() || lst.isSymbolicLink()) {
      return null;
    }
    const resolved = realpathSync(candidate);
    const st = lstatSync(resolved);
    if (!st.isFile() || st.size <= 0) {
      return null;
    }
    return { path: resolved, size: st.size };
  } catch {
    return null;
  }
}

export function resolveAndroidApkInfo(options?: {
  serverDir?: string;
  env?: NodeJS.ProcessEnv;
  tempDir?: string;
  version?: string;
  explicitPath?: string;
}): AndroidApkInfo | null {
  const env = options?.env ?? process.env;
  const serverDir = options?.serverDir;
  const tempDir = options?.tempDir ?? tmpdir();
  const version = options?.version ?? getAppVersion();
  const safeVer = version.replace(/[^a-zA-Z0-9._-]/g, '') || '0.16.1';

  const explicit =
    options?.explicitPath !== undefined ? options.explicitPath : env['DROPLAN_ANDROID_APK_PATH'];
  if (explicit !== undefined) {
    const trimmed = explicit.trim();
    if (!trimmed) {
      return null;
    }
    const validated = validateRegularApkFile(trimmed);
    if (!validated) {
      return null;
    }
    return {
      path: validated.path,
      size: validated.size,
      version: safeVer,
      filename: `DropLAN-${safeVer}.apk`,
    };
  }

  const candidates: string[] = [];
  if (serverDir) {
    candidates.push(join(serverDir, 'assets', 'droplan-android.apk'));
    candidates.push(join(serverDir, '..', '..', 'build', 'android', 'droplan-android.apk'));
  }
  candidates.push(
    join(tempDir, 'droplan-android-build', 'app', 'outputs', 'apk', 'release', 'app-release.apk')
  );

  for (const candidate of candidates) {
    const validated = validateRegularApkFile(candidate);
    if (validated) {
      return {
        path: validated.path,
        size: validated.size,
        version: safeVer,
        filename: `DropLAN-${safeVer}.apk`,
      };
    }
  }

  return null;
}
