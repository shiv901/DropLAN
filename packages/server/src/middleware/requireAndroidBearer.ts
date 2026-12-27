/**
 * Android HTTPS Bearer authentication & credential separation helpers.
 * - Accepts strictly `Authorization: Bearer <32-byte token>` on the HTTPS listener.
 * - Rejects browser cookies (`droplan_sess`), `X-DropLAN-Token`, and HTTP requests.
 * - Provides unified request `deviceId` resolution without cross-transport leaks.
 */

import type { IncomingMessage } from 'http';
import type { NextFunction, Request, Response } from 'express';
import { getSessionFromCookie, resolveCookieDeviceId } from '../session.js';
import {
  touchTrustedDeviceLastSeen,
  verifyTrustedDeviceToken,
  type TrustedDeviceRecord,
} from '../store/trustedDeviceStore.js';
import { extractLocalSecret, isHttpsRequest } from '../security/localAccess.js';

const androidRequestIdentities = new WeakMap<IncomingMessage, TrustedDeviceRecord>();

/** Parse raw `Authorization: Bearer <token>` header; returns null for missing/other schemes. */
export function extractBearerToken(headers: IncomingMessage['headers'] | undefined): string | null {
  const raw = headers?.authorization;
  if (typeof raw !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match?.[1] ?? null;
}

/** True when a request carries a forbidden browser/admin credential on the HTTPS listener. */
export function hasHttpCredentialsOnHttps(
  headers: IncomingMessage['headers'] | undefined
): boolean {
  if (!headers) return false;
  if (extractLocalSecret(headers)) return true;
  if (getSessionFromCookie(headers.cookie)) return true;
  return false;
}

export function getAndroidRequestIdentity(req: IncomingMessage): TrustedDeviceRecord | undefined {
  return androidRequestIdentities.get(req);
}

/**
 * Resolve authenticated client deviceId strictly from the current listener's credential:
 * - HTTPS requests -> verified Bearer identity only (never reads cookies)
 * - HTTP requests  -> verified `droplan_sess` session cookie only (never reads Bearer)
 */
export function getAuthenticatedRequestDeviceId(
  req: IncomingMessage,
  now = Date.now()
): string | undefined {
  if (isHttpsRequest(req)) {
    return androidRequestIdentities.get(req)?.id;
  }
  return resolveCookieDeviceId(req.headers.cookie, now);
}

/**
 * Middleware protecting all non-health/non-pairing HTTPS routes for paired Android clients.
 */
export function createRequireAndroidBearer(nowFn: () => number = () => Date.now()) {
  return function requireAndroidBearer(req: Request, res: Response, next: NextFunction): void {
    if (!isHttpsRequest(req)) {
      res.status(403).json({ error: 'HTTPS listener required' });
      return;
    }

    if (hasHttpCredentialsOnHttps(req.headers)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const token = extractBearerToken(req.headers);
    if (!token) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const rec = verifyTrustedDeviceToken(token);
    if (!rec) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    touchTrustedDeviceLastSeen(rec.id, nowFn());
    androidRequestIdentities.set(req, rec);
    next();
  };
}
