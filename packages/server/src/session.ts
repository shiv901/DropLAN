/**
 * Session management
 * - SESSION_CODE: 4- or 6-digit PIN generated once at server startup
 * - Session tokens: opaque hex strings bound to deviceId, in-memory, invalidated on restart
 * - Signed droplan_device cookies (`id.hmacHex`): validated with timingSafeEqual at login/QR only
 * - Per-IP auth rate limiting with exponential backoff
 */

import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'crypto';

function resolvePinLength(): 4 | 6 {
  const raw = Number(process.env['PIN_LENGTH'] ?? '4');
  return raw === 6 ? 6 : 4;
}

function generateSessionCode(length: 4 | 6): string {
  const min = 10 ** (length - 1);
  const max = 10 ** length;
  return String(randomInt(min, max));
}

export const PIN_LENGTH = resolvePinLength();

/** PIN displayed in Electron UI and embedded in QR code URL */
export const SESSION_CODE = generateSessionCode(PIN_LENGTH);

/** Per-server-startup HMAC secret signing `droplan_device` cookies for re-auth convenience. */
const DEVICE_COOKIE_SECRET = randomBytes(32);
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const HEX_SIG_RE = /^[a-f0-9]{64}$/;

interface SessionRecord {
  deviceId: string;
}

/** Active session tokens — cleared when the server restarts */
const activeSessions = new Map<string, SessionRecord>();

interface RateLimitEntry {
  failures: number;
  lockedUntil: number;
  lockouts: number;
}

const MAX_AUTH_ATTEMPTS = 5;
const BASE_LOCKOUT_MS = 30_000;
const MAX_LOCKOUT_MS = 15 * 60_000;
const authAttempts = new Map<string, RateLimitEntry>();

function normalizeIp(ip: string | undefined): string {
  if (!ip) return 'unknown';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/** Check if an IP is currently locked out from PIN attempts */
export function checkAuthRateLimit(
  ip: string | undefined,
  now = Date.now()
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  const key = normalizeIp(ip);
  const entry = authAttempts.get(key);
  if (!entry || entry.lockedUntil <= now) {
    return { allowed: true };
  }
  return {
    allowed: false,
    retryAfterSec: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)),
  };
}

/** Record a failed PIN attempt and apply exponential lockout after MAX_AUTH_ATTEMPTS */
export function recordAuthFailure(ip: string | undefined, now = Date.now()): void {
  const key = normalizeIp(ip);
  const entry = authAttempts.get(key) ?? { failures: 0, lockedUntil: 0, lockouts: 0 };
  if (entry.lockedUntil > now) return;

  entry.failures += 1;
  if (entry.failures >= MAX_AUTH_ATTEMPTS) {
    entry.failures = 0;
    entry.lockouts += 1;
    const backoff = Math.min(MAX_LOCKOUT_MS, BASE_LOCKOUT_MS * 2 ** (entry.lockouts - 1));
    entry.lockedUntil = now + backoff;
  }
  authAttempts.set(key, entry);
}

/** Clear rate limit state on successful authentication */
export function resetAuthFailures(ip: string | undefined): void {
  authAttempts.delete(normalizeIp(ip));
}

/** Clear all rate limit entries (for tests) */
export function clearAuthRateLimits(): void {
  authAttempts.clear();
}

/** Constant-time check whether the given code matches the session PIN */
export function isValidCode(code: string): boolean {
  const a = Buffer.from(code.trim(), 'utf8');
  const b = Buffer.from(SESSION_CODE, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Generate a new session token bound to a deviceId */
export function createSession(deviceId = 'unknown'): string {
  const token = randomBytes(32).toString('hex');
  activeSessions.set(token, { deviceId });
  return token;
}

/** Returns true if the token is a currently active session */
export function isValidSession(token: string): boolean {
  return activeSessions.has(token);
}

/** Returns the server-bound deviceId for a session token */
export function getSessionDeviceId(token: string | undefined): string | undefined {
  if (!token) return undefined;
  return activeSessions.get(token)?.deviceId;
}

/** Parse droplan_sess from a raw Cookie header string */
export function getSessionFromCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  const m = /droplan_sess=([^;]+)/.exec(cookieHeader);
  return m?.[1];
}

/** Produce signed cookie value `deviceId.hmacHex` using HMAC-SHA256. */
export function signDeviceId(deviceId: string): string {
  const sig = createHmac('sha256', DEVICE_COOKIE_SECRET).update(deviceId, 'utf8').digest('hex');
  return `${deviceId}.${sig}`;
}

/**
 * Extract and verify a signed `droplan_device` cookie (`id.signature`).
 * Strictly returns undefined for missing, unsigned, forged, or signature-tampered cookies.
 * Intended only for login/QR re-issue; authenticated APIs must use `resolveCookieDeviceId`.
 */
export function getDeviceIdFromCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  const m = /(?:^|;\s*)droplan_device=([^;]+)/.exec(cookieHeader);
  const raw = m?.[1]?.trim();
  if (!raw) return undefined;

  const dotIdx = raw.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === raw.length - 1) {
    return undefined;
  }

  const deviceId = raw.slice(0, dotIdx);
  const sigHex = raw.slice(dotIdx + 1).toLowerCase();
  if (!DEVICE_ID_RE.test(deviceId) || !HEX_SIG_RE.test(sigHex)) {
    return undefined;
  }

  const expectedBuf = createHmac('sha256', DEVICE_COOKIE_SECRET).update(deviceId, 'utf8').digest();
  const providedBuf = Buffer.from(sigHex, 'hex');
  if (expectedBuf.length !== providedBuf.length) {
    return undefined;
  }
  return timingSafeEqual(expectedBuf, providedBuf) ? deviceId : undefined;
}

/**
 * Resolve deviceId strictly from the server-side authenticated session (`droplan_sess`).
 * Never honors client-supplied `droplan_device` cookies on authenticated APIs.
 */
export function resolveCookieDeviceId(cookieHeader: string | undefined): string | undefined {
  const sessToken = getSessionFromCookie(cookieHeader);
  return getSessionDeviceId(sessToken);
}
