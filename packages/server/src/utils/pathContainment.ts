import { lstatSync, realpathSync } from 'fs';
import { sep } from 'path';

export type ContainedPathResult =
  | { ok: true; realRoot: string; realPath: string }
  | {
      ok: false;
      reason: 'invalid_input' | 'missing_or_unreadable' | 'not_regular_file' | 'outside_root';
    };

/**
 * Verify that `candidatePath` exists directly as a non-symlink regular file
 * whose canonical `realpath` lies strictly inside `realpath(rootDir)`.
 */
export function resolveContainedRegularFile(
  rootDir: string,
  candidatePath: string
): ContainedPathResult {
  if (!rootDir || !candidatePath || candidatePath.includes('\0') || rootDir.includes('\0')) {
    return { ok: false, reason: 'invalid_input' };
  }

  let realRoot: string;
  let realPath: string;
  try {
    realRoot = realpathSync(rootDir);
    const lstat = lstatSync(candidatePath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      return { ok: false, reason: 'not_regular_file' };
    }
    realPath = realpathSync(candidatePath);
  } catch {
    return { ok: false, reason: 'missing_or_unreadable' };
  }

  const normalizedPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
  if (!realPath.startsWith(normalizedPrefix)) {
    return { ok: false, reason: 'outside_root' };
  }

  return { ok: true, realRoot, realPath };
}
