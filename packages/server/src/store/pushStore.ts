import { randomBytes } from 'crypto';
import { realpathSync, statSync } from 'fs';
import { basename } from 'path';
import type { PushOfferSummary } from '@droplan/types';

export const PUSH_TTL_MS = 15 * 60 * 1000;
export const MAX_PUSH_OFFERS = 500;
const PUSH_PRUNE_INTERVAL_MS = 5 * 60 * 1000;

export interface PushOffer {
  token: string;
  name: string;
  filePath: string;
  size: number;
  targetDeviceId: string;
  createdAt: string;
  expiresAt: string;
  expiresAtMs: number;
  downloadedBy: Set<string>;
}

const offers = new Map<string, PushOffer>();

function pruneExpired(now = Date.now()): void {
  for (const [token, offer] of offers) {
    if (offer.expiresAtMs <= now) {
      offers.delete(token);
    }
  }
}

const pushPruneTimer = setInterval(() => {
  pruneExpired();
}, PUSH_PRUNE_INTERVAL_MS);
pushPruneTimer.unref();

export function toPushSummary(offer: PushOffer): PushOfferSummary {
  return {
    token: offer.token,
    name: offer.name,
    size: offer.size,
    targetDeviceId: offer.targetDeviceId,
    createdAt: offer.createdAt,
    expiresAt: offer.expiresAt,
    downloadUrl: `/api/push/${offer.token}`,
  };
}

/**
 * Create an in-memory push offer for an existing regular file on disk.
 */
export function createPushOffer(params: {
  filePath: string;
  targetDeviceId?: string;
  ttlMs?: number;
}): PushOffer {
  pruneExpired();
  while (offers.size >= MAX_PUSH_OFFERS) {
    const oldest = offers.keys().next().value;
    if (oldest === undefined) break;
    offers.delete(oldest);
  }
  const resolved = realpathSync(params.filePath);
  const stat = statSync(resolved);
  if (!stat.isFile()) {
    throw new Error('Only regular files can be pushed');
  }

  const now = Date.now();
  const ttl = params.ttlMs ?? PUSH_TTL_MS;
  const expiresAtMs = now + ttl;
  const token = randomBytes(24).toString('hex');

  const offer: PushOffer = {
    token,
    name: basename(resolved),
    filePath: resolved,
    size: stat.size,
    targetDeviceId: params.targetDeviceId || 'all',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    expiresAtMs,
    downloadedBy: new Set<string>(),
  };

  offers.set(token, offer);
  return offer;
}

export function getPushOffer(token: string, now = Date.now()): PushOffer | undefined {
  const offer = offers.get(token);
  if (!offer) return undefined;
  if (offer.expiresAtMs <= now) {
    offers.delete(token);
    return undefined;
  }
  return offer;
}

export function markPushDownloaded(token: string, deviceKey: string): void {
  const offer = offers.get(token);
  if (offer) {
    offer.downloadedBy.add(deviceKey);
  }
}

export function listActivePushes(): PushOfferSummary[] {
  pruneExpired();
  return Array.from(offers.values())
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map(toPushSummary);
}

export function listPendingForDevice(deviceId: string | undefined): PushOffer[] {
  pruneExpired();
  const results: PushOffer[] = [];
  for (const offer of offers.values()) {
    const matchesTarget =
      offer.targetDeviceId === 'all' || (Boolean(deviceId) && offer.targetDeviceId === deviceId);
    const alreadyDownloaded = Boolean(deviceId && offer.downloadedBy.has(deviceId));
    if (matchesTarget && !alreadyDownloaded) {
      results.push(offer);
    }
  }
  return results.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function revokePushOffer(token: string): PushOffer | undefined {
  const offer = offers.get(token);
  if (!offer) return undefined;
  offers.delete(token);
  return offer;
}

export function clearPushOffers(): void {
  offers.clear();
}
