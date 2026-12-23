/**
 * requireAuth middleware
 * Validates session cookie on all phone-facing API routes.
 * Loopback requests are trusted only when carrying the valid per-launch local secret.
 */

import type { Request, Response, NextFunction } from 'express';
import { getSessionFromCookie, isValidSession } from '../session.js';
import { isAuthorizedLocalRequest, isLocalhost } from '../security/localAccess.js';

export { isLocalhost, isAuthorizedLocalRequest };

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (isAuthorizedLocalRequest(req)) {
    next();
    return;
  }

  const token = getSessionFromCookie(req.headers.cookie);
  if (token && isValidSession(token)) {
    next();
    return;
  }

  res.status(401).json({ error: 'Unauthorized', code: 'SESSION_REQUIRED' });
}
