import { randomBytes } from 'crypto';
import { realpathSync, statSync } from 'fs';
import { basename } from 'path';
import type { PickedFileGrant } from '@droplan/types';

export const MAIN_PATH_GRANT_TTL_MS = 15 * 60 * 1000;
const MAX_MAIN_PATH_GRANTS = 200;

interface MainPathGrantRecord {
  realPath: string;
  name: string;
  size: number;
  expiresAt: number;
}

const mainPathGrants = new Map<string, MainPathGrantRecord>();

function pruneMainPathGrants(now: number): void {
  for (const [id, rec] of mainPathGrants) {
    if (rec.expiresAt <= now) {
      mainPathGrants.delete(id);
    }
  }
}

/**
 * Validate user-selected or user-dropped regular OS files in main process and mint
 * opaque single-use grant tokens (`mp_...`) so raw filesystem paths stay out of the renderer.
 */
export function issueMainPathGrants(
  rawPaths: unknown,
  now = Date.now()
): { validFiles: PickedFileGrant[]; rejectedNames: string[] } {
  pruneMainPathGrants(now);
  const validFiles: PickedFileGrant[] = [];
  const rejectedNames: string[] = [];

  if (!Array.isArray(rawPaths)) {
    return { validFiles, rejectedNames };
  }

  for (const rawPath of rawPaths) {
    if (typeof rawPath !== 'string' || !rawPath) continue;
    try {
      const resolved = realpathSync(rawPath);
      const stat = statSync(resolved);
      if (stat.isFile()) {
        while (mainPathGrants.size >= MAX_MAIN_PATH_GRANTS) {
          const oldest = mainPathGrants.keys().next().value;
          if (oldest === undefined) break;
          mainPathGrants.delete(oldest);
        }
        const grantId = `mp_${randomBytes(24).toString('base64url')}`;
        const name = basename(resolved) || resolved;
        mainPathGrants.set(grantId, {
          realPath: resolved,
          name,
          size: stat.size,
          expiresAt: now + MAIN_PATH_GRANT_TTL_MS,
        });
        validFiles.push({ grantId, name, size: stat.size });
      } else {
        rejectedNames.push(basename(rawPath) || rawPath);
      }
    } catch {
      rejectedNames.push(basename(rawPath) || rawPath);
    }
  }

  return { validFiles, rejectedNames };
}

/**
 * Consume a single-use main-process path grant and re-verify regular-file status right before pushing.
 */
export function consumeMainPathGrant(grantId: string, now = Date.now()): string {
  pruneMainPathGrants(now);
  if (typeof grantId !== 'string' || !grantId.startsWith('mp_')) {
    throw new Error('Invalid file grant');
  }
  const rec = mainPathGrants.get(grantId);
  if (!rec) {
    throw new Error('File grant expired or already used');
  }
  mainPathGrants.delete(grantId);
  if (rec.expiresAt <= now) {
    throw new Error('File grant expired');
  }
  const resolved = realpathSync(rec.realPath);
  const stat = statSync(resolved);
  if (!stat.isFile()) {
    throw new Error('Granted item is no longer a regular file');
  }
  return resolved;
}

export function resetMainPathGrantsForTests(): void {
  mainPathGrants.clear();
}
