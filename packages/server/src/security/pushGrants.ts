import { randomBytes } from 'crypto';
import { realpathSync, statSync } from 'fs';
import { basename } from 'path';

export const SERVER_PUSH_GRANT_TTL_MS = 5 * 60 * 1000;
const MAX_SERVER_PUSH_GRANTS = 200;

interface ServerPushGrantRecord {
  realPath: string;
  name: string;
  size: number;
  expiresAt: number;
}

const grants = new Map<string, ServerPushGrantRecord>();

function pruneGrants(now: number): void {
  for (const [id, rec] of grants) {
    if (rec.expiresAt <= now) {
      grants.delete(id);
    }
  }
}

/**
 * Validate regular local files and mint single-use opaque grant IDs for POST /api/push.
 * Rejects the whole batch if any path is missing or not a regular file.
 */
export function issueServerPushGrants(
  filePaths: string[],
  now = Date.now()
): Array<{ grantId: string; name: string; size: number }> {
  pruneGrants(now);

  const verified: Array<{ realPath: string; name: string; size: number }> = [];
  for (const rawPath of filePaths) {
    if (typeof rawPath !== 'string' || !rawPath) {
      throw new Error('Each filePath must be a non-empty string');
    }
    let resolved: string;
    try {
      resolved = realpathSync(rawPath);
    } catch {
      throw new Error(`File not found: ${basename(rawPath) || 'unknown'}`);
    }
    const stat = statSync(resolved);
    if (!stat.isFile()) {
      throw new Error(`Not a regular file: ${basename(resolved)}`);
    }
    verified.push({ realPath: resolved, name: basename(resolved), size: stat.size });
  }

  const out: Array<{ grantId: string; name: string; size: number }> = [];
  for (const item of verified) {
    while (grants.size >= MAX_SERVER_PUSH_GRANTS) {
      const oldest = grants.keys().next().value;
      if (oldest === undefined) break;
      grants.delete(oldest);
    }
    const grantId = `pg_${randomBytes(24).toString('base64url')}`;
    grants.set(grantId, {
      realPath: item.realPath,
      name: item.name,
      size: item.size,
      expiresAt: now + SERVER_PUSH_GRANT_TTL_MS,
    });
    out.push({ grantId, name: item.name, size: item.size });
  }
  return out;
}

/**
 * Consume a single-use server push grant and re-verify regular-file status before push creation.
 */
export function consumeServerPushGrant(grantId: string, now = Date.now()): string {
  pruneGrants(now);
  if (typeof grantId !== 'string' || !grantId.startsWith('pg_')) {
    throw new Error('Invalid push grant');
  }
  const rec = grants.get(grantId);
  if (!rec) {
    throw new Error('Invalid or expired push grant');
  }
  grants.delete(grantId);
  if (rec.expiresAt <= now) {
    throw new Error('Expired push grant');
  }
  const resolved = realpathSync(rec.realPath);
  const stat = statSync(resolved);
  if (!stat.isFile()) {
    throw new Error('Granted path is not a regular file');
  }
  return resolved;
}

export function resetServerPushGrantsForTests(): void {
  grants.clear();
}
