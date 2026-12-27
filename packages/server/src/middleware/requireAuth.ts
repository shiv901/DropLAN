/**
 * requireAuth middleware (HTTP listener)
 * Validates approved session cookie on all phone-facing browser HTTP routes.
 * Rejects Bearer device tokens unconditionally (credential separation from HTTPS Android listener).
 * Pending sessions receive 403 { pending: true }.
 * Loopback requests are trusted only when carrying the valid per-launch local secret.
 */

import type { Request, Response, NextFunction } from 'express';
import { getSessionFromCookie, isPendingSession, isValidSession } from '../session.js';
import { isAuthorizedLocalRequest, isLocalhost } from '../security/localAccess.js';
import { extractBearerToken } from './requireAndroidBearer.js';

export { isLocalhost, isAuthorizedLocalRequest };

export function createRequireAuth(nowFn: () => number = () => Date.now()) {
  return function requireAuth(req: Request, res: Response, next: NextFunction): void {
    if (extractBearerToken(req.headers) !== null) {
      res.status(401).json({ error: 'Device tokens require the HTTPS listener' });
      return;
    }

    if (isAuthorizedLocalRequest(req)) {
      next();
      return;
    }

    const now = nowFn();
    const token = getSessionFromCookie(req.headers.cookie);
    if (token) {
      if (isValidSession(token, now)) {
        next();
        return;
      }
      if (isPendingSession(token, now)) {
        res.status(403).json({ error: 'Device approval required', pending: true });
        return;
      }
    }

    res.status(401).json({ error: 'Unauthorized', code: 'SESSION_REQUIRED' });
  };
}

export const requireAuth = createRequireAuth();
