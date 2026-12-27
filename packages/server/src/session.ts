/**
 * Session management & authentication security state
 * - SESSION_CODE: 4- or 6-digit PIN (default 6 digits), rotatable on brute-force or live settings change
 * - Single-use QR tokens: 24 random bytes (base64url), 90s TTL, max 5 outstanding
 * - Session tokens: 32-byte hex tokens with 24h absolute TTL, 12h idle TTL, max 10 active sessions
 * - Device approval queue (default ON): new devices start in `pending` state until Mac allows/denies/blocks
 * - Per-source + global brute-force protection with IPv6 /64 normalization and bounded sweepable map
 */

import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import { isIPv4, isIPv6 } from 'net';
import type { PendingApprovalRequest } from '@droplan/types';
import { registerOrReplaceTrustedDevice } from './store/trustedDeviceStore.js';

export const SESSION_ABSOLUTE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const SESSION_IDLE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const SESSION_COOKIE_MAX_AGE_SEC = 24 * 60 * 60; // 24 hours in seconds
export const MAX_ACTIVE_SESSIONS = 10;

export const MAX_AUTH_ATTEMPTS = 5; // per-source threshold
export const BASE_LOCKOUT_MS = 30_000;
export const MAX_LOCKOUT_MS = 15 * 60_000;
export const MAX_AUTH_ATTEMPTS_ENTRIES = 10_000;
export const AUTH_SWEEP_INTERVAL_MS = 5 * 60_000;

export const GLOBAL_FAILURE_SHORT_WINDOW_MS = 10 * 60_000;
export const GLOBAL_FAILURE_SHORT_THRESHOLD = 20; // > 20 failures triggers lockout
export const GLOBAL_LOCKOUT_BASE_MS = 60_000;
export const GLOBAL_LOCKOUT_MAX_MS = 15 * 60_000;
export const GLOBAL_FAILURE_HOUR_WINDOW_MS = 60 * 60_000;
export const GLOBAL_FAILURE_ROTATE_THRESHOLD = 50; // >= 50 failures in 1h rotates PIN

export const QR_TOKEN_BYTES = 24;
export const QR_TOKEN_TTL_MS = 90_000;
export const MAX_QR_TOKENS = 5;

export const PAIRING_TOKEN_BYTES = 24;
export const PAIRING_TOKEN_TTL_MS = 90_000;
export const MAX_PAIRING_TOKENS = 5;

export const MAX_PENDING_REQUESTS = 3;
export const PENDING_REQUEST_TTL_MS = 60_000;
export const PENDING_SOURCE_COOLDOWN_MS = 30_000;
const RESOLVED_RETENTION_MS = 5 * 60_000;

function resolveInitialPinLength(): 4 | 6 {
  const raw = Number(process.env['PIN_LENGTH'] ?? '6');
  return raw === 4 ? 4 : 6;
}

function generateSessionCode(length: 4 | 6): string {
  const min = 10 ** (length - 1);
  const max = 10 ** length;
  return String(randomInt(min, max));
}

export let PIN_LENGTH: 4 | 6 = resolveInitialPinLength();

/** Current PIN displayed in Electron UI (never embedded in QR URLs or production logs) */
export let SESSION_CODE: string = generateSessionCode(PIN_LENGTH);

export function getPinLength(): 4 | 6 {
  return PIN_LENGTH;
}

export function getSessionCode(): string {
  return SESSION_CODE;
}

let requireApproval = process.env['REQUIRE_APPROVAL'] !== 'false';

export function isApprovalRequired(): boolean {
  return requireApproval;
}

export function setRequireApproval(enabled: boolean): boolean {
  requireApproval = Boolean(enabled);
  return requireApproval;
}

/** Per-server-startup HMAC secret signing `droplan_device` cookies for re-auth convenience. */
const DEVICE_COOKIE_SECRET = randomBytes(32);
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const HEX_SIG_RE = /^[a-f0-9]{64}$/;

export type SessionStatus = 'pending' | 'approved';

export interface SessionRecord {
  deviceId: string;
  status: SessionStatus;
  createdAt: number;
  lastSeenAt: number;
  sourceKey?: string;
}

/** Active session tokens — cleared when the server restarts */
const activeSessions = new Map<string, SessionRecord>();

/* ------------------------------------------------------------------ */
/*  Source address normalization (IPv4 exact, IPv6 collapsed to /64)  */
/* ------------------------------------------------------------------ */

function expandIpv6Hextets(addr: string): number[] | null {
  const noZone = addr.split('%')[0] ?? addr;
  const halves = noZone.split('::');
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (!t) return null;
      if (t.includes('.')) {
        if (i !== tokens.length - 1 || !isIPv4(t)) return null;
        const octets = t.split('.').map((o) => Number.parseInt(o, 10));
        if (octets.some((n) => n === undefined || Number.isNaN(n))) return null;
        out.push((((octets[0] ?? 0) << 8) | (octets[1] ?? 0)) & 0xffff);
        out.push((((octets[2] ?? 0) << 8) | (octets[3] ?? 0)) & 0xffff);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(t)) return null;
        out.push(Number.parseInt(t, 16));
      }
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parsePart(halves[0] ?? '');
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parsePart(halves[0] ?? '');
  const right = parsePart(halves[1] ?? '');
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Normalize an address into a rate-limit/blocking bucket:
 * - IPv4-mapped IPv6 (`::ffff:x.x.x.x`) -> IPv4 string
 * - IPv6 -> `/64` prefix (`a:b:c:d::/64`)
 */
export function normalizeSourceKey(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const trimmed = ip.trim().split('%')[0] ?? '';
  if (!trimmed) return 'unknown';
  const mapped = trimmed.toLowerCase().startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  if (isIPv4(mapped)) return mapped;
  if (isIPv6(mapped)) {
    const hextets = expandIpv6Hextets(mapped);
    if (hextets && hextets.length >= 4) {
      return `${(hextets[0] ?? 0).toString(16)}:${(hextets[1] ?? 0).toString(16)}:${(hextets[2] ?? 0).toString(16)}:${(hextets[3] ?? 0).toString(16)}::/64`;
    }
  }
  return mapped.toLowerCase();
}

/* ------------------------------------------------------------------ */
/*  QR single-use tokens (90s TTL, max 5 outstanding)                 */
/* ------------------------------------------------------------------ */

interface QrTokenRecord {
  createdAt: number;
  expiresAt: number;
}

const qrTokens = new Map<string, QrTokenRecord>();

export function pruneQrTokens(now = Date.now()): void {
  for (const [token, rec] of qrTokens) {
    if (rec.expiresAt <= now) qrTokens.delete(token);
  }
}

export function mintQrToken(now = Date.now()): { token: string; expiresAt: string } {
  pruneQrTokens(now);
  while (qrTokens.size >= MAX_QR_TOKENS) {
    const oldest = qrTokens.keys().next().value;
    if (oldest === undefined) break;
    qrTokens.delete(oldest);
  }
  const token = randomBytes(QR_TOKEN_BYTES).toString('base64url');
  const expiresAtMs = now + QR_TOKEN_TTL_MS;
  qrTokens.set(token, { createdAt: now, expiresAt: expiresAtMs });
  return { token, expiresAt: new Date(expiresAtMs).toISOString() };
}

export function isQrTokenValid(token: string, now = Date.now()): boolean {
  if (!token || typeof token !== 'string') return false;
  const rec = qrTokens.get(token);
  if (!rec) return false;
  if (rec.expiresAt <= now) {
    qrTokens.delete(token);
    return false;
  }
  return true;
}

export function consumeQrToken(token: string, now = Date.now()): boolean {
  if (!token || typeof token !== 'string') return false;
  const rec = qrTokens.get(token);
  if (!rec) return false;
  // Single use: always consume on first redemption attempt
  qrTokens.delete(token);
  return rec.expiresAt > now;
}

export function invalidateAllQrTokens(): void {
  qrTokens.clear();
}

export function getOutstandingQrTokenCount(now = Date.now()): number {
  pruneQrTokens(now);
  return qrTokens.size;
}

/* ------------------------------------------------------------------ */
/*  Android pairing single-use tokens (90s TTL, max 5 outstanding)     */
/* ------------------------------------------------------------------ */

const pairingTokens = new Map<string, QrTokenRecord>();

export function prunePairingTokens(now = Date.now()): void {
  for (const [token, rec] of pairingTokens) {
    if (rec.expiresAt <= now) pairingTokens.delete(token);
  }
}

export function mintPairingToken(now = Date.now()): { token: string; expiresAt: string } {
  prunePairingTokens(now);
  while (pairingTokens.size >= MAX_PAIRING_TOKENS) {
    const oldest = pairingTokens.keys().next().value;
    if (oldest === undefined) break;
    pairingTokens.delete(oldest);
  }
  const token = randomBytes(PAIRING_TOKEN_BYTES).toString('base64url');
  const expiresAtMs = now + PAIRING_TOKEN_TTL_MS;
  pairingTokens.set(token, { createdAt: now, expiresAt: expiresAtMs });
  return { token, expiresAt: new Date(expiresAtMs).toISOString() };
}

export function isPairingTokenValid(token: string, now = Date.now()): boolean {
  if (!token || typeof token !== 'string') return false;
  const rec = pairingTokens.get(token);
  if (!rec) return false;
  if (rec.expiresAt <= now) {
    pairingTokens.delete(token);
    return false;
  }
  return true;
}

export function consumePairingToken(token: string, now = Date.now()): boolean {
  if (!token || typeof token !== 'string') return false;
  const rec = pairingTokens.get(token);
  if (!rec) return false;
  pairingTokens.delete(token);
  return rec.expiresAt > now;
}

export function invalidateAllPairingTokens(): void {
  pairingTokens.clear();
}

export function getOutstandingPairingTokenCount(now = Date.now()): number {
  prunePairingTokens(now);
  return pairingTokens.size;
}

/* ------------------------------------------------------------------ */
/*  PIN brute-force protection (per-source + global budget)           */
/* ------------------------------------------------------------------ */

interface RateLimitEntry {
  failures: number;
  lockedUntil: number;
  lockouts: number;
  lastActivityAt: number;
}

const authAttempts = new Map<string, RateLimitEntry>();
let globalShortFailures: number[] = [];
let globalHourFailures: number[] = [];
let globalLockedUntil = 0;
let globalLockouts = 0;

/** Prune expired / idle rate-limit entries so memory stays bounded. */
export function pruneAuthAttempts(now = Date.now()): void {
  for (const [key, entry] of authAttempts) {
    const lockedExpired = entry.lockedUntil <= now;
    const stale = now - entry.lastActivityAt > GLOBAL_FAILURE_HOUR_WINDOW_MS;
    if (lockedExpired && stale) {
      authAttempts.delete(key);
    }
  }
}

const authSweepTimer = setInterval(() => {
  pruneAuthAttempts();
}, AUTH_SWEEP_INTERVAL_MS);
authSweepTimer.unref();

export function getAuthAttemptsSize(): number {
  return authAttempts.size;
}

function pruneGlobalFailureWindows(now: number): void {
  const shortCutoff = now - GLOBAL_FAILURE_SHORT_WINDOW_MS;
  while (globalShortFailures.length > 0 && (globalShortFailures[0] ?? 0) <= shortCutoff) {
    globalShortFailures.shift();
  }
  const hourCutoff = now - GLOBAL_FAILURE_HOUR_WINDOW_MS;
  while (globalHourFailures.length > 0 && (globalHourFailures[0] ?? 0) <= hourCutoff) {
    globalHourFailures.shift();
  }
}

/** Check if an IP (or global lockout) blocks authentication attempts */
export function checkAuthRateLimit(
  ip: string | undefined,
  now = Date.now()
): { allowed: true } | { allowed: false; retryAfterSec: number; scope: 'global' | 'source' } {
  let maxUntil = 0;
  let scope: 'global' | 'source' = 'source';

  if (globalLockedUntil > now) {
    maxUntil = globalLockedUntil;
    scope = 'global';
  }

  const key = normalizeSourceKey(ip);
  const entry = authAttempts.get(key);
  if (entry && entry.lockedUntil > now && entry.lockedUntil > maxUntil) {
    maxUntil = entry.lockedUntil;
    scope = 'source';
  }

  if (maxUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((maxUntil - now) / 1000)),
      scope,
    };
  }
  return { allowed: true };
}

export interface AuthFailureOutcome {
  globalLockedOut: boolean;
  pinRotated: boolean;
  retryAfterSec?: number;
}

/** Rotate PIN and revoke QR tokens + pending sessions (preserving approved sessions) */
export function rotateSessionPin(newLength?: 4 | 6): { pinLength: 4 | 6 } {
  if (newLength === 4 || newLength === 6) {
    PIN_LENGTH = newLength;
  }
  SESSION_CODE = generateSessionCode(PIN_LENGTH);
  invalidateAllQrTokens();
  revokePendingSessions();
  return { pinLength: PIN_LENGTH };
}

/** Record a failed PIN/QR attempt and enforce per-source + global budgets */
export function recordAuthFailure(ip: string | undefined, now = Date.now()): AuthFailureOutcome {
  const key = normalizeSourceKey(ip);

  // Maintain bounded LRU-ordered per-source tracking
  const existing = authAttempts.get(key);
  if (existing) {
    authAttempts.delete(key);
  } else if (authAttempts.size >= MAX_AUTH_ATTEMPTS_ENTRIES) {
    pruneAuthAttempts(now);
    while (authAttempts.size >= MAX_AUTH_ATTEMPTS_ENTRIES) {
      const oldestKey = authAttempts.keys().next().value;
      if (oldestKey === undefined) break;
      authAttempts.delete(oldestKey);
    }
  }

  const entry: RateLimitEntry = existing ?? {
    failures: 0,
    lockedUntil: 0,
    lockouts: 0,
    lastActivityAt: now,
  };
  entry.lastActivityAt = now;
  if (entry.lockedUntil <= now) {
    entry.failures += 1;
    if (entry.failures >= MAX_AUTH_ATTEMPTS) {
      entry.failures = 0;
      entry.lockouts += 1;
      const backoff = Math.min(MAX_LOCKOUT_MS, BASE_LOCKOUT_MS * 2 ** (entry.lockouts - 1));
      entry.lockedUntil = now + backoff;
    }
  }
  authAttempts.set(key, entry);

  // Global failure budget tracking
  pruneGlobalFailureWindows(now);
  globalShortFailures.push(now);
  globalHourFailures.push(now);

  let pinRotated = false;
  let globalLockedOut = false;
  let retryAfterSec: number | undefined;

  if (globalHourFailures.length >= GLOBAL_FAILURE_ROTATE_THRESHOLD) {
    rotateSessionPin();
    globalShortFailures = [];
    globalHourFailures = [];
    globalLockedUntil = 0;
    globalLockouts = 0;
    pinRotated = true;
    return { globalLockedOut: false, pinRotated };
  }

  if (globalShortFailures.length > GLOBAL_FAILURE_SHORT_THRESHOLD && globalLockedUntil <= now) {
    globalLockouts += 1;
    const globalDuration = Math.min(
      GLOBAL_LOCKOUT_MAX_MS,
      GLOBAL_LOCKOUT_BASE_MS * 2 ** (globalLockouts - 1)
    );
    globalLockedUntil = now + globalDuration;
    globalLockedOut = true;
    retryAfterSec = Math.ceil(globalDuration / 1000);
  }

  return { globalLockedOut, pinRotated, retryAfterSec };
}

/** Clear per-source rate limit state on successful authentication */
export function resetAuthFailures(ip: string | undefined): void {
  authAttempts.delete(normalizeSourceKey(ip));
}

/** Clear all rate limit entries & global failure counters (for tests) */
export function clearAuthRateLimits(): void {
  authAttempts.clear();
  globalShortFailures = [];
  globalHourFailures = [];
  globalLockedUntil = 0;
  globalLockouts = 0;
}

/** Constant-time check whether the given code matches the current session PIN */
export function isValidCode(code: string): boolean {
  const a = Buffer.from(code.trim(), 'utf8');
  const b = Buffer.from(SESSION_CODE, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/* ------------------------------------------------------------------ */
/*  Session tokens (24h absolute, 12h idle, max 10 active)            */
/* ------------------------------------------------------------------ */

export function pruneExpiredSessions(now = Date.now()): void {
  for (const [token, rec] of activeSessions) {
    if (
      now - rec.createdAt > SESSION_ABSOLUTE_TTL_MS ||
      now - rec.lastSeenAt > SESSION_IDLE_TTL_MS
    ) {
      activeSessions.delete(token);
    }
  }
}

/** Generate a new session token bound to a deviceId */
export function createSession(
  deviceId = 'unknown',
  status: SessionStatus = 'approved',
  now = Date.now(),
  sourceKey?: string
): string {
  pruneExpiredSessions(now);
  while (activeSessions.size >= MAX_ACTIVE_SESSIONS) {
    const oldestToken = activeSessions.keys().next().value;
    if (oldestToken === undefined) break;
    activeSessions.delete(oldestToken);
  }
  const token = randomBytes(32).toString('hex');
  activeSessions.set(token, {
    deviceId,
    status,
    createdAt: now,
    lastSeenAt: now,
    sourceKey,
  });
  return token;
}

export function getSessionRecord(
  token: string | undefined,
  now = Date.now()
): SessionRecord | undefined {
  if (!token) return undefined;
  const rec = activeSessions.get(token);
  if (!rec) return undefined;
  if (now - rec.createdAt > SESSION_ABSOLUTE_TTL_MS || now - rec.lastSeenAt > SESSION_IDLE_TTL_MS) {
    activeSessions.delete(token);
    return undefined;
  }
  return rec;
}

/** Returns true ONLY if the token is an active APPROVED session within TTLs (and touches idle clock) */
export function isValidSession(token: string, now = Date.now()): boolean {
  const rec = getSessionRecord(token, now);
  if (!rec || rec.status !== 'approved') return false;
  rec.lastSeenAt = now;
  return true;
}

/** Returns true if the token is an active PENDING session within TTLs */
export function isPendingSession(token: string | undefined, now = Date.now()): boolean {
  const rec = getSessionRecord(token, now);
  if (!rec || rec.status !== 'pending') return false;
  rec.lastSeenAt = now;
  return true;
}

/** Replace an existing session token with a fresh rotated token */
export function rotateSessionToken(
  oldToken: string,
  newStatus: SessionStatus = 'approved',
  now = Date.now()
): string | undefined {
  const rec = getSessionRecord(oldToken, now);
  if (!rec) return undefined;
  activeSessions.delete(oldToken);
  return createSession(rec.deviceId, newStatus, now, rec.sourceKey);
}

/** Revoke all sessions (or optionally only pending sessions) matching deviceId / sourceKey */
export function revokeSessionsForDevice(deviceId: string, sourceKey?: string): number {
  let count = 0;
  for (const [token, rec] of activeSessions) {
    if (rec.deviceId === deviceId || (sourceKey && rec.sourceKey === sourceKey)) {
      activeSessions.delete(token);
      count += 1;
    }
  }
  return count;
}

export function revokePendingSessions(): number {
  let count = 0;
  for (const [token, rec] of activeSessions) {
    if (rec.status === 'pending') {
      activeSessions.delete(token);
      count += 1;
    }
  }
  for (const [, req] of pendingRequests) {
    if (req.status === 'pending') {
      req.status = 'expired';
      req.resolvedAt = Date.now();
    }
  }
  return count;
}

export function getActiveSessionCount(now = Date.now()): number {
  pruneExpiredSessions(now);
  return activeSessions.size;
}

export function clearAllSessions(): void {
  activeSessions.clear();
}

/** Returns the server-bound deviceId for an active (approved) session token */
export function getSessionDeviceId(
  token: string | undefined,
  now = Date.now()
): string | undefined {
  const rec = getSessionRecord(token, now);
  if (!rec || rec.status !== 'approved') return undefined;
  return rec.deviceId;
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
export function resolveCookieDeviceId(
  cookieHeader: string | undefined,
  now = Date.now()
): string | undefined {
  const sessToken = getSessionFromCookie(cookieHeader);
  return getSessionDeviceId(sessToken, now);
}

/* ------------------------------------------------------------------ */
/*  Device approval & block lists (server-run lifetime)               */
/* ------------------------------------------------------------------ */

export type PendingResolutionStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled';

export type PendingRequestKind = 'browser' | 'android_pair';

export interface InternalPendingRequest {
  id: string;
  kind: PendingRequestKind;
  deviceId: string;
  installId?: string;
  deviceName: string;
  sourceIp: string;
  sourceKey: string;
  sessionToken: string;
  pollToken?: string;
  rotatedToken?: string;
  pairedHandover?: {
    deviceId: string;
    deviceToken: string;
    replacedDeviceId?: string;
  };
  status: PendingResolutionStatus;
  createdAtMs: number;
  expiresAtMs: number;
  resolvedAt?: number;
}

const approvedDevices = new Set<string>();
const blockedDevices = new Set<string>();
const blockedSources = new Set<string>();
const blockedPairInstallIds = new Set<string>();
const blockedPairSources = new Set<string>();
const pendingRequests = new Map<string, InternalPendingRequest>();
const pendingBySessionToken = new Map<string, string>(); // token -> requestId
const pendingByPollToken = new Map<string, string>(); // pollToken -> requestId
const sourcePendingCooldown = new Map<string, number>();

export function isDeviceApproved(deviceId: string | undefined): boolean {
  return Boolean(deviceId && approvedDevices.has(deviceId));
}

export function approveDevice(deviceId: string): void {
  if (deviceId) approvedDevices.add(deviceId);
}

export function unapproveDevice(deviceId: string): void {
  approvedDevices.delete(deviceId);
}

export function isBlockedClient(deviceId: string | undefined, ip: string | undefined): boolean {
  if (deviceId && blockedDevices.has(deviceId)) return true;
  const key = normalizeSourceKey(ip);
  return blockedSources.has(key);
}

export function isBlockedPairClient(
  installId: string | undefined,
  ip: string | undefined
): boolean {
  if (installId && blockedPairInstallIds.has(installId)) return true;
  const key = normalizeSourceKey(ip);
  return blockedPairSources.has(key);
}

export function blockClient(deviceId: string | undefined, ip: string | undefined): void {
  if (deviceId) {
    blockedDevices.add(deviceId);
    approvedDevices.delete(deviceId);
  }
  const key = normalizeSourceKey(ip);
  if (key && key !== 'unknown') {
    blockedSources.add(key);
  }
  if (deviceId) {
    revokeSessionsForDevice(deviceId, key !== 'unknown' ? key : undefined);
  }
}

export function blockPairClient(installId: string | undefined, ip: string | undefined): void {
  if (installId) {
    blockedPairInstallIds.add(installId);
  }
  const key = normalizeSourceKey(ip);
  if (key && key !== 'unknown') {
    blockedPairSources.add(key);
  }
}

export function toPublicPendingRequest(rec: InternalPendingRequest): PendingApprovalRequest {
  return {
    id: rec.id,
    kind: rec.kind,
    deviceId: rec.deviceId,
    deviceName: rec.deviceName,
    sourceIp: rec.sourceIp,
    createdAt: new Date(rec.createdAtMs).toISOString(),
    expiresAt: new Date(rec.expiresAtMs).toISOString(),
  };
}

export function prunePendingRequests(now = Date.now()): PendingApprovalRequest[] {
  const newlyExpired: PendingApprovalRequest[] = [];
  for (const [id, rec] of pendingRequests) {
    if (rec.status === 'pending' && rec.expiresAtMs <= now) {
      rec.status = 'expired';
      rec.resolvedAt = now;
      if (rec.sessionToken) activeSessions.delete(rec.sessionToken);
      newlyExpired.push(toPublicPendingRequest(rec));
    } else if (
      rec.status !== 'pending' &&
      rec.resolvedAt &&
      now - rec.resolvedAt > RESOLVED_RETENTION_MS
    ) {
      pendingRequests.delete(id);
      if (rec.sessionToken) pendingBySessionToken.delete(rec.sessionToken);
      if (rec.pollToken) pendingByPollToken.delete(rec.pollToken);
    }
  }
  for (const [src, at] of sourcePendingCooldown) {
    if (now - at > RESOLVED_RETENTION_MS) {
      sourcePendingCooldown.delete(src);
    }
  }
  return newlyExpired;
}

export type CreatePendingOutcome =
  | { ok: true; request: InternalPendingRequest }
  | { ok: false; code: 'TOO_MANY_PENDING' | 'COOLDOWN'; retryAfterSec: number };

export type PendingCapacityCheck =
  { ok: true } | { ok: false; code: 'TOO_MANY_PENDING' | 'COOLDOWN'; retryAfterSec: number };

export function canCreatePendingApprovalRequest(
  sourceIp: string | undefined,
  now = Date.now()
): PendingCapacityCheck {
  prunePendingRequests(now);
  const sourceKey = normalizeSourceKey(sourceIp);

  // Enforce per-source 30s cooldown on creating a new pending request
  const lastAt = sourcePendingCooldown.get(sourceKey);
  if (lastAt !== undefined && now - lastAt < PENDING_SOURCE_COOLDOWN_MS) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((PENDING_SOURCE_COOLDOWN_MS - (now - lastAt)) / 1000)
    );
    return { ok: false, code: 'COOLDOWN', retryAfterSec };
  }

  // Enforce max 3 concurrent active pending requests
  let activeCount = 0;
  for (const rec of pendingRequests.values()) {
    if (rec.status === 'pending') activeCount += 1;
  }
  if (activeCount >= MAX_PENDING_REQUESTS) {
    return { ok: false, code: 'TOO_MANY_PENDING', retryAfterSec: 15 };
  }
  return { ok: true };
}

export function clearPendingSourceCooldown(sourceIp?: string): void {
  if (!sourceIp) {
    sourcePendingCooldown.clear();
    return;
  }
  sourcePendingCooldown.delete(normalizeSourceKey(sourceIp));
}

export function createPendingApprovalRequest(params: {
  kind?: PendingRequestKind;
  deviceId: string;
  installId?: string;
  deviceName: string;
  sourceIp: string;
  now?: number;
}): CreatePendingOutcome {
  const now = params.now ?? Date.now();
  const kind: PendingRequestKind = params.kind ?? 'browser';
  const check = canCreatePendingApprovalRequest(params.sourceIp, now);
  if (!check.ok) return check;
  const sourceKey = normalizeSourceKey(params.sourceIp);

  const id = randomBytes(16).toString('hex');
  const sessionToken =
    kind === 'browser' ? createSession(params.deviceId, 'pending', now, sourceKey) : '';
  const pollToken = kind === 'android_pair' ? randomBytes(32).toString('hex') : undefined;

  const rec: InternalPendingRequest = {
    id,
    kind,
    deviceId: params.deviceId,
    ...(params.installId ? { installId: params.installId } : {}),
    deviceName: params.deviceName,
    sourceIp: sourceKey,
    sourceKey,
    sessionToken,
    ...(pollToken ? { pollToken } : {}),
    status: 'pending',
    createdAtMs: now,
    expiresAtMs: now + PENDING_REQUEST_TTL_MS,
  };
  pendingRequests.set(id, rec);
  if (sessionToken) pendingBySessionToken.set(sessionToken, id);
  if (pollToken) pendingByPollToken.set(pollToken, id);
  sourcePendingCooldown.set(sourceKey, now);
  return { ok: true, request: rec };
}

export function listActivePendingRequests(now = Date.now()): PendingApprovalRequest[] {
  prunePendingRequests(now);
  const out: PendingApprovalRequest[] = [];
  for (const rec of pendingRequests.values()) {
    if (rec.status === 'pending') {
      out.push(toPublicPendingRequest(rec));
    }
  }
  return out.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}

export function getPendingRequestById(
  id: string,
  now = Date.now()
): InternalPendingRequest | undefined {
  prunePendingRequests(now);
  return pendingRequests.get(id);
}

export function getPendingRequestBySessionToken(
  token: string | undefined,
  now = Date.now()
): InternalPendingRequest | undefined {
  if (!token) return undefined;
  prunePendingRequests(now);
  const reqId = pendingBySessionToken.get(token);
  if (!reqId) return undefined;
  return pendingRequests.get(reqId);
}

export function getPendingRequestByPollToken(
  pollToken: string | undefined,
  now = Date.now()
): InternalPendingRequest | undefined {
  if (!pollToken) return undefined;
  prunePendingRequests(now);
  const reqId = pendingByPollToken.get(pollToken);
  if (!reqId) return undefined;
  return pendingRequests.get(reqId);
}

export function approvePendingRequestById(
  id: string,
  now = Date.now()
): {
  request: InternalPendingRequest;
  newSessionToken?: string;
  androidPaired?: { deviceId: string; deviceToken: string; replacedDeviceId?: string };
} | null {
  prunePendingRequests(now);
  const rec = pendingRequests.get(id);
  if (!rec || rec.status !== 'pending') return null;

  sourcePendingCooldown.delete(rec.sourceKey);

  if (rec.kind === 'android_pair') {
    const trusted = registerOrReplaceTrustedDevice({
      installId: rec.installId || rec.deviceId,
      name: rec.deviceName,
      now,
    });
    const pairedHandover = {
      deviceId: trusted.record.id,
      deviceToken: trusted.rawToken,
      ...(trusted.replacedDeviceId ? { replacedDeviceId: trusted.replacedDeviceId } : {}),
    };
    rec.deviceId = trusted.record.id;
    rec.pairedHandover = pairedHandover;
    rec.status = 'approved';
    rec.resolvedAt = now;
    return { request: rec, androidPaired: pairedHandover };
  }

  approvedDevices.add(rec.deviceId);
  const newToken =
    rotateSessionToken(rec.sessionToken, 'approved', now) ??
    createSession(rec.deviceId, 'approved', now, rec.sourceKey);
  rec.status = 'approved';
  rec.rotatedToken = newToken;
  rec.resolvedAt = now;
  return { request: rec, newSessionToken: newToken };
}

export function denyPendingRequestById(
  id: string,
  now = Date.now()
): InternalPendingRequest | null {
  prunePendingRequests(now);
  const rec = pendingRequests.get(id);
  if (!rec || rec.status !== 'pending') return null;

  if (rec.sessionToken) activeSessions.delete(rec.sessionToken);
  rec.status = 'denied';
  rec.resolvedAt = now;
  return rec;
}

export function blockPendingRequestById(
  id: string,
  now = Date.now()
): InternalPendingRequest | null {
  prunePendingRequests(now);
  const rec = pendingRequests.get(id);
  if (!rec || rec.status !== 'pending') return null;

  if (rec.kind === 'android_pair') {
    blockPairClient(rec.installId ?? rec.deviceId, rec.sourceKey);
  } else {
    blockClient(rec.deviceId, rec.sourceKey);
  }
  rec.status = 'denied';
  rec.resolvedAt = now;
  return rec;
}

export function cancelPendingRequestBySessionToken(
  token: string | undefined,
  now = Date.now()
): InternalPendingRequest | null {
  if (!token) return null;
  prunePendingRequests(now);
  const rec = getPendingRequestBySessionToken(token, now);
  if (!rec || rec.status !== 'pending') return null;

  if (rec.sessionToken) activeSessions.delete(rec.sessionToken);
  rec.status = 'cancelled';
  rec.resolvedAt = now;
  return rec;
}

export function consumeApprovedPollHandover(rec: InternalPendingRequest): string | undefined {
  const tok = rec.rotatedToken;
  if (!tok) return undefined;
  rec.rotatedToken = undefined;
  if (rec.sessionToken) pendingBySessionToken.delete(rec.sessionToken);
  return tok;
}

export function consumeAndroidPairHandover(
  rec: InternalPendingRequest
): { deviceId: string; deviceToken: string } | undefined {
  const handover = rec.pairedHandover;
  if (!handover) return undefined;
  rec.pairedHandover = undefined;
  if (rec.pollToken) pendingByPollToken.delete(rec.pollToken);
  return { deviceId: handover.deviceId, deviceToken: handover.deviceToken };
}

/** Reset approval/block/QR/session state (used in tests) */
export function resetApprovalAndSessionState(): void {
  activeSessions.clear();
  qrTokens.clear();
  pairingTokens.clear();
  approvedDevices.clear();
  blockedDevices.clear();
  blockedSources.clear();
  blockedPairInstallIds.clear();
  blockedPairSources.clear();
  pendingRequests.clear();
  pendingBySessionToken.clear();
  pendingByPollToken.clear();
  sourcePendingCooldown.clear();
}
