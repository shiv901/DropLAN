/**
 * Persistent Trusted Device Store (paired native Android apps).
 * - Generates 32-byte random device tokens delivered once over HTTPS after Mac approval.
 * - Stores strictly SHA-256 hashes of tokens on disk in an owner-only file (`0o600` in `0o700` dir).
 * - Supports stable `installId` deduplication so re-pairing replaces the old entry cleanly.
 * - Updates `lastSeenAt` throttled and supports instant `Forget` revocation.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import { dirname, join } from 'path';
import type { TrustedDeviceSummary } from '@droplan/types';

export interface TrustedDeviceRecord {
  id: string;
  installId: string;
  name: string;
  tokenHash: string; // sha256 hex digest (32 bytes = 64 hex chars)
  createdAt: string;
  lastSeenAt: string;
}

interface PersistedTrustedDevicesFile {
  version: 1;
  devices: TrustedDeviceRecord[];
}

const TOUCH_FLUSH_INTERVAL_MS = 30_000;
const HEX_64_RE = /^[a-f0-9]{64}$/;

let storeFilePath: string | null = null;
const recordsById = new Map<string, TrustedDeviceRecord>();
const recordIdByInstallId = new Map<string, string>();
let lastFlushAtById = new Map<string, number>();

export function hashDeviceToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function generateDeviceToken(): string {
  return randomBytes(32).toString('base64url');
}

function ensureOwnerDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dirPath, 0o700);
  } catch {
    /* ignore */
  }
}

function persistSync(): void {
  if (!storeFilePath) return;
  const dir = dirname(storeFilePath);
  ensureOwnerDir(dir);
  const payload: PersistedTrustedDevicesFile = {
    version: 1,
    devices: Array.from(recordsById.values()),
  };
  const tmpPath = `${storeFilePath}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    /* ignore */
  }
  renameSync(tmpPath, storeFilePath);
  try {
    chmodSync(storeFilePath, 0o600);
  } catch {
    /* ignore */
  }
}

export function initTrustedDeviceStore(dataDir: string): void {
  recordsById.clear();
  recordIdByInstallId.clear();
  lastFlushAtById = new Map<string, number>();

  ensureOwnerDir(dataDir);
  storeFilePath = join(dataDir, 'trusted-devices.json');
  if (!existsSync(storeFilePath)) return;

  try {
    chmodSync(storeFilePath, 0o600);
  } catch {
    /* ignore */
  }

  try {
    const raw = readFileSync(storeFilePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedTrustedDevicesFile>;
    if (!Array.isArray(parsed.devices)) return;

    for (const item of parsed.devices) {
      if (
        item &&
        typeof item.id === 'string' &&
        typeof item.installId === 'string' &&
        typeof item.name === 'string' &&
        typeof item.tokenHash === 'string' &&
        HEX_64_RE.test(item.tokenHash) &&
        typeof item.createdAt === 'string' &&
        typeof item.lastSeenAt === 'string'
      ) {
        const rec: TrustedDeviceRecord = {
          id: item.id,
          installId: item.installId,
          name: item.name.slice(0, 80),
          tokenHash: item.tokenHash.toLowerCase(),
          createdAt: item.createdAt,
          lastSeenAt: item.lastSeenAt,
        };
        recordsById.set(rec.id, rec);
        recordIdByInstallId.set(rec.installId, rec.id);
      }
    }
  } catch {
    // Keep empty in-memory set on corrupt JSON
  }
}

export function hasAnyTrustedDevices(): boolean {
  return recordsById.size > 0;
}

/**
 * Create a newly paired trusted Android entry, or replace an existing entry sharing `installId`.
 * Returns the stored record plus the plaintext 32-byte `rawToken` for one-time HTTPS handover.
 */
export function registerOrReplaceTrustedDevice(params: {
  installId: string;
  name: string;
  now?: number;
}): { record: TrustedDeviceRecord; rawToken: string; replacedDeviceId?: string } {
  const nowIso = new Date(params.now ?? Date.now()).toISOString();
  const cleanName = params.name.trim().slice(0, 80) || 'Android app';
  const existingId = recordIdByInstallId.get(params.installId);

  const rawToken = generateDeviceToken();
  const tokenHash = hashDeviceToken(rawToken);
  const id = existingId ?? `android-${randomUUID()}`;

  const record: TrustedDeviceRecord = {
    id,
    installId: params.installId,
    name: cleanName,
    tokenHash,
    createdAt: nowIso,
    lastSeenAt: nowIso,
  };

  recordsById.set(id, record);
  recordIdByInstallId.set(params.installId, id);
  lastFlushAtById.set(id, params.now ?? Date.now());
  persistSync();

  return {
    record: { ...record },
    rawToken,
    ...(existingId ? { replacedDeviceId: existingId } : {}),
  };
}

/**
 * Constant-time lookup verifying a raw `Authorization: Bearer` device token against stored hashes.
 */
export function verifyTrustedDeviceToken(rawToken: unknown): TrustedDeviceRecord | null {
  if (typeof rawToken !== 'string' || rawToken.length < 16 || rawToken.length > 512) {
    return null;
  }
  const candidateHashBuf = createHash('sha256').update(rawToken, 'utf8').digest();

  let matched: TrustedDeviceRecord | null = null;
  for (const rec of recordsById.values()) {
    const storedBuf = Buffer.from(rec.tokenHash, 'hex');
    if (
      storedBuf.length === candidateHashBuf.length &&
      timingSafeEqual(candidateHashBuf, storedBuf)
    ) {
      matched = rec;
    }
  }
  return matched ? { ...matched } : null;
}

export function touchTrustedDeviceLastSeen(id: string, nowMs = Date.now()): boolean {
  const rec = recordsById.get(id);
  if (!rec) return false;
  rec.lastSeenAt = new Date(nowMs).toISOString();
  const lastFlush = lastFlushAtById.get(id) ?? 0;
  if (nowMs - lastFlush >= TOUCH_FLUSH_INTERVAL_MS) {
    lastFlushAtById.set(id, nowMs);
    persistSync();
  }
  return true;
}

export function getTrustedDevice(id: string): TrustedDeviceRecord | undefined {
  const rec = recordsById.get(id);
  return rec ? { ...rec } : undefined;
}

export function forgetTrustedDevice(id: string): boolean {
  const rec = recordsById.get(id);
  if (!rec) return false;
  recordsById.delete(id);
  if (recordIdByInstallId.get(rec.installId) === id) {
    recordIdByInstallId.delete(rec.installId);
  }
  lastFlushAtById.delete(id);
  persistSync();
  return true;
}

export function listTrustedDevices(isOnlineFn?: (id: string) => boolean): TrustedDeviceSummary[] {
  return Array.from(recordsById.values())
    .map((rec) => ({
      id: rec.id,
      name: rec.name,
      createdAt: rec.createdAt,
      lastSeenAt: rec.lastSeenAt,
      connected: Boolean(isOnlineFn?.(rec.id)),
    }))
    .sort((a, b) => new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime());
}

export function resetTrustedDeviceStoreForTests(): void {
  recordsById.clear();
  recordIdByInstallId.clear();
  lastFlushAtById.clear();
  storeFilePath = null;
}
