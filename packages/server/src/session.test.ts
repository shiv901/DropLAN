import { describe, expect, it, beforeEach } from 'vitest';
import {
  GLOBAL_FAILURE_ROTATE_THRESHOLD,
  GLOBAL_FAILURE_SHORT_THRESHOLD,
  MAX_ACTIVE_SESSIONS,
  MAX_AUTH_ATTEMPTS_ENTRIES,
  MAX_PAIRING_TOKENS,
  MAX_QR_TOKENS,
  PAIRING_TOKEN_TTL_MS,
  QR_TOKEN_TTL_MS,
  SESSION_ABSOLUTE_TTL_MS,
  SESSION_CODE,
  SESSION_IDLE_TTL_MS,
  approvePendingRequestById,
  blockPendingRequestById,
  checkAuthRateLimit,
  clearAllSessions,
  clearAuthRateLimits,
  consumeAndroidPairHandover,
  consumePairingToken,
  consumeQrToken,
  createPendingApprovalRequest,
  createSession,
  denyPendingRequestById,
  getActiveSessionCount,
  getAuthAttemptsSize,
  getDeviceIdFromCookie,
  getOutstandingPairingTokenCount,
  getOutstandingQrTokenCount,
  getPendingRequestByPollToken,
  getPinLength,
  getSessionCode,
  getSessionDeviceId,
  isBlockedClient,
  isBlockedPairClient,
  isDeviceApproved,
  isPendingSession,
  isValidCode,
  isValidSession,
  mintPairingToken,
  mintQrToken,
  normalizeSourceKey,
  pruneAuthAttempts,
  recordAuthFailure,
  resetApprovalAndSessionState,
  resetAuthFailures,
  resolveCookieDeviceId,
  rotateSessionPin,
  rotateSessionToken,
  signDeviceId,
  unapproveDevice,
} from './session.js';

describe('Session & Auth Rate Limiting', () => {
  beforeEach(() => {
    clearAuthRateLimits();
    resetApprovalAndSessionState();
  });

  it('defaults to 6-digit PIN, supports live 4/6 PIN rotation, and binds deviceId to session tokens', () => {
    expect(getPinLength()).toBe(6);
    expect(SESSION_CODE).toMatch(/^\d{6}$/);
    expect(isValidCode(SESSION_CODE)).toBe(true);
    expect(isValidCode(`  ${SESSION_CODE} `)).toBe(true);
    expect(isValidCode('0000')).toBe(false);
    expect(isValidCode('123')).toBe(false);

    const prevPin = getSessionCode();
    const token = createSession('dev-xyz', 'approved');
    const rotated = rotateSessionPin(4);
    expect(rotated.pinLength).toBe(4);
    expect(getSessionCode()).toMatch(/^\d{4}$/);
    expect(getSessionCode()).not.toBe(prevPin);
    // Existing approved session survives PIN rotation
    expect(isValidSession(token)).toBe(true);
    rotateSessionPin(6);
    expect(getPinLength()).toBe(6);

    expect(getSessionDeviceId(token)).toBe('dev-xyz');
    expect(getSessionDeviceId('nonexistent')).toBeUndefined();
  });

  it('applies exponential lockout after 5 failures and resets on success', () => {
    const ip = '::ffff:192.168.1.77';
    const t0 = 1_000_000;

    for (let i = 0; i < 4; i++) {
      recordAuthFailure(ip, t0);
      expect(checkAuthRateLimit('192.168.1.77', t0).allowed).toBe(true);
    }

    // 5th failure triggers 30s lockout
    recordAuthFailure(ip, t0);
    const l1 = checkAuthRateLimit('192.168.1.77', t0 + 1000);
    expect(l1.allowed).toBe(false);
    if (!l1.allowed) expect(l1.retryAfterSec).toBe(29);

    // After lockout expires, next 5 failures trigger 60s lockout
    const t1 = t0 + 31_000;
    expect(checkAuthRateLimit(ip, t1).allowed).toBe(true);
    for (let i = 0; i < 5; i++) recordAuthFailure(ip, t1);
    const l2 = checkAuthRateLimit(ip, t1 + 1000);
    expect(l2.allowed).toBe(false);
    if (!l2.allowed) expect(l2.retryAfterSec).toBe(59);

    resetAuthFailures(ip);
    expect(checkAuthRateLimit(ip, t1 + 1000).allowed).toBe(true);
  });

  it('signs droplan_device cookies with HMAC-SHA256, rejects forged/tampered cookies, and binds resolveCookieDeviceId strictly to session', () => {
    const devId = 'dev-valid-1234';
    const signed = signDeviceId(devId);
    expect(signed.startsWith(`${devId}.`)).toBe(true);

    // Valid signed cookie reuses id at login/QR re-issue
    expect(getDeviceIdFromCookie(`droplan_device=${signed}`)).toBe(devId);

    // Unsigned or forged device IDs rejected
    expect(getDeviceIdFromCookie(`droplan_device=${devId}`)).toBeUndefined();
    expect(
      getDeviceIdFromCookie(`droplan_device=attacker-id.${signed.split('.')[1]}`)
    ).toBeUndefined();

    // Tampered signature rejected
    const badSig = signed.slice(0, -1) + (signed.endsWith('0') ? '1' : '0');
    expect(getDeviceIdFromCookie(`droplan_device=${badSig}`)).toBeUndefined();

    // resolveCookieDeviceId ignores droplan_device completely — uses droplan_sess only
    expect(resolveCookieDeviceId(`droplan_device=${signed}`)).toBeUndefined();
    const sess = createSession('dev-from-session');
    expect(resolveCookieDeviceId(`droplan_sess=${sess}; droplan_device=${signed}`)).toBe(
      'dev-from-session'
    );
  });

  it('collapses IPv6 to /64 prefix, caps authAttempts at 10,000, and prunes stale entries', () => {
    expect(normalizeSourceKey('::ffff:192.168.1.5')).toBe('192.168.1.5');
    expect(normalizeSourceKey('2001:0db8:000a:000b::1')).toBe('2001:db8:a:b::/64');
    expect(normalizeSourceKey('2001:db8:a:b:ff:ee::42')).toBe('2001:db8:a:b::/64');

    const t0 = 5_000_000;
    for (let i = 0; i < MAX_AUTH_ATTEMPTS_ENTRIES + 50; i++) {
      const a = Math.floor(i / 256) % 256;
      const b = i % 256;
      recordAuthFailure(`10.0.${a}.${b}`, t0);
    }
    expect(getAuthAttemptsSize()).toBeLessThanOrEqual(MAX_AUTH_ATTEMPTS_ENTRIES);
    pruneAuthAttempts(t0 + 2 * 60 * 60 * 1000);
    expect(getAuthAttemptsSize()).toBe(0);
  });

  it('triggers global lockout after >20 failures in 10m (doubling) and rotates PIN after 50 failures in 1h across many IPs', () => {
    let t = 10_000_000;
    const initialPin = getSessionCode();
    const qr = mintQrToken(t);

    // 20 failures from distinct /64s: no global lockout yet
    for (let i = 0; i < GLOBAL_FAILURE_SHORT_THRESHOLD; i++) {
      const out = recordAuthFailure(`192.168.10.${i + 1}`, t);
      expect(out.globalLockedOut).toBe(false);
    }
    expect(checkAuthRateLimit('192.168.99.99', t).allowed).toBe(true);

    // 21st failure triggers 60s global lockout
    const o21 = recordAuthFailure('192.168.10.250', t);
    expect(o21.globalLockedOut).toBe(true);
    expect(o21.retryAfterSec).toBe(60);
    const blocked = checkAuthRateLimit('192.168.99.99', t + 5_000);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) expect(blocked.retryAfterSec).toBe(55);

    // Advance past 60s global lockout, next failure inside 10m doubles lockout to 120s
    t += 61_000;
    const o22 = recordAuthFailure('192.168.10.251', t);
    expect(o22.globalLockedOut).toBe(true);
    expect(o22.retryAfterSec).toBe(120);

    // Continue failures across unique sources up to 50 total within 1h -> PIN rotates & QR invalidated
    let rotated = false;
    for (let i = 22; i < GLOBAL_FAILURE_ROTATE_THRESHOLD; i++) {
      t += 121_000;
      const out = recordAuthFailure(`172.16.${Math.floor(i / 200)}.${(i % 200) + 1}`, t);
      if (out.pinRotated) rotated = true;
    }
    expect(rotated).toBe(true);
    expect(getSessionCode()).not.toBe(initialPin);
    expect(consumeQrToken(qr.token, t)).toBe(false);
    expect(checkAuthRateLimit('192.168.99.99', t).allowed).toBe(true);
  });

  it('mints single-use 90s QR tokens capped at 5 outstanding', () => {
    const t0 = 20_000_000;
    const issued: string[] = [];
    for (let i = 0; i < MAX_QR_TOKENS + 2; i++) {
      issued.push(mintQrToken(t0).token);
    }
    expect(getOutstandingQrTokenCount(t0)).toBe(MAX_QR_TOKENS);
    // Oldest tokens were evicted when cap exceeded
    expect(consumeQrToken(issued[0]!, t0)).toBe(false);

    // Latest token works once and is consumed immediately
    const latest = issued[issued.length - 1]!;
    expect(Buffer.from(latest, 'base64url').length).toBe(24);
    expect(consumeQrToken(latest, t0 + 1000)).toBe(true);
    expect(consumeQrToken(latest, t0 + 1000)).toBe(false);

    // Expired token is rejected
    const expToken = mintQrToken(t0).token;
    expect(consumeQrToken(expToken, t0 + QR_TOKEN_TTL_MS + 1)).toBe(false);
  });

  it('enforces 24h absolute TTL, 12h idle TTL, max 10 sessions, and approval token rotation', () => {
    const t0 = 30_000_000;
    const tok = createSession('dev-idle', 'approved', t0);
    // Active touch before 12h keeps alive
    expect(isValidSession(tok, t0 + 6 * 60 * 60_000)).toBe(true);
    // Idle > 12h expires
    expect(isValidSession(tok, t0 + 6 * 60 * 60_000 + SESSION_IDLE_TTL_MS + 1)).toBe(false);

    // Active touches up to 24h still terminate at 24h absolute TTL
    const absTok = createSession('dev-abs', 'approved', t0);
    expect(isValidSession(absTok, t0 + 10 * 60 * 60_000)).toBe(true);
    expect(isValidSession(absTok, t0 + 20 * 60 * 60_000)).toBe(true);
    expect(isValidSession(absTok, t0 + SESSION_ABSOLUTE_TTL_MS + 1)).toBe(false);

    // Session cap at 10 evicts oldest
    clearAllSessions();
    const tokens: string[] = [];
    for (let i = 0; i < MAX_ACTIVE_SESSIONS + 3; i++) {
      tokens.push(createSession(`dev-${i}`, 'approved', t0 + i));
    }
    expect(getActiveSessionCount(t0 + 20)).toBe(MAX_ACTIVE_SESSIONS);
    expect(isValidSession(tokens[0]!, t0 + 20)).toBe(false);
    expect(isValidSession(tokens[tokens.length - 1]!, t0 + 20)).toBe(true);

    // Pending approval limits: max 3 pending, 30s source cooldown, rotation on allow, block
    const r1 = createPendingApprovalRequest({
      deviceId: 'p1',
      deviceName: 'iPhone, Safari',
      sourceIp: '192.168.1.10',
      now: t0,
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(isPendingSession(r1.request.sessionToken, t0)).toBe(true);
    expect(isValidSession(r1.request.sessionToken, t0)).toBe(false);

    // Same source within 30s rejected with cooldown
    const cooldownRes = createPendingApprovalRequest({
      deviceId: 'p1b',
      deviceName: 'iPhone, Safari',
      sourceIp: '192.168.1.10',
      now: t0 + 5_000,
    });
    expect(cooldownRes.ok).toBe(false);
    if (!cooldownRes.ok) expect(cooldownRes.code).toBe('COOLDOWN');

    const r2 = createPendingApprovalRequest({
      deviceId: 'p2',
      deviceName: 'Pixel, Chrome',
      sourceIp: '192.168.1.11',
      now: t0,
    });
    const r3 = createPendingApprovalRequest({
      deviceId: 'p3',
      deviceName: 'iPad, Safari',
      sourceIp: '192.168.1.12',
      now: t0,
    });
    expect(r2.ok && r3.ok).toBe(true);

    // 4th pending request rejected
    const r4 = createPendingApprovalRequest({
      deviceId: 'p4',
      deviceName: 'Android, Chrome',
      sourceIp: '192.168.1.13',
      now: t0,
    });
    expect(r4.ok).toBe(false);
    if (!r4.ok) expect(r4.code).toBe('TOO_MANY_PENDING');

    // Approve r1 rotates session token and marks device approved
    const oldToken = r1.request.sessionToken;
    const approved = approvePendingRequestById(r1.request.id, t0 + 1000);
    expect(approved).not.toBeNull();
    expect(approved!.newSessionToken).toBeDefined();
    expect(approved!.newSessionToken).not.toBe(oldToken);
    expect(isValidSession(oldToken, t0 + 1000)).toBe(false);
    expect(isValidSession(approved!.newSessionToken!, t0 + 1000)).toBe(true);
    expect(isDeviceApproved('p1')).toBe(true);
    unapproveDevice('p1');
    expect(isDeviceApproved('p1')).toBe(false);

    // Deny & Block r2, r3
    if (r2.ok) {
      expect(denyPendingRequestById(r2.request.id, t0 + 1000)?.status).toBe('denied');
    }
    if (r3.ok) {
      expect(blockPendingRequestById(r3.request.id, t0 + 1000)?.status).toBe('denied');
      expect(isBlockedClient('p3', '192.168.1.12')).toBe(true);
      expect(isBlockedClient('other-dev', '192.168.1.12')).toBe(true);
    }

    const rotatedDirect = rotateSessionToken(approved!.newSessionToken!, 'approved', t0 + 2000);
    expect(rotatedDirect).toBeDefined();
    expect(rotatedDirect).not.toBe(approved!.newSessionToken);
  });

  it('mints single-use 90s Android pairing tokens (max 5), enforces android_pair handover & separates browser vs android blocks', async () => {
    const { mkdtempSync, rmSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');
    const { initTrustedDeviceStore, resetTrustedDeviceStoreForTests } =
      await import('./store/trustedDeviceStore.js');

    const dir = mkdtempSync(join(tmpdir(), 'droplan-sess-pair-'));
    try {
      initTrustedDeviceStore(dir);
      const t0 = 5_000_000;

      // Single-use pairing token
      const pt = mintPairingToken(t0);
      expect(pt.token.length).toBeGreaterThanOrEqual(24);
      expect(consumePairingToken(pt.token, t0 + 1000)).toBe(true);
      expect(consumePairingToken(pt.token, t0 + 1000)).toBe(false);

      // Expiry after 90s
      const ptExp = mintPairingToken(t0);
      expect(consumePairingToken(ptExp.token, t0 + PAIRING_TOKEN_TTL_MS)).toBe(false);

      // Bounded at MAX_PAIRING_TOKENS (5)
      const tokens: string[] = [];
      for (let i = 0; i < MAX_PAIRING_TOKENS + 2; i++) {
        tokens.push(mintPairingToken(t0 + i).token);
      }
      expect(getOutstandingPairingTokenCount(t0 + 10)).toBe(MAX_PAIRING_TOKENS);
      expect(consumePairingToken(tokens[0]!, t0 + 10)).toBe(false);
      expect(consumePairingToken(tokens[tokens.length - 1]!, t0 + 10)).toBe(true);

      // Android pairing pending approval + one-time handover + stable installId deduplication
      const reqRes = createPendingApprovalRequest({
        kind: 'android_pair',
        deviceId: 'pair-install-1',
        installId: 'pair-install-1',
        deviceName: 'Pixel 8',
        sourceIp: '192.168.1.44',
        now: t0,
      });
      expect(reqRes.ok).toBe(true);
      if (!reqRes.ok) return;
      expect(reqRes.request.pollToken).toBeDefined();
      expect(getPendingRequestByPollToken(reqRes.request.pollToken, t0 + 100)?.id).toBe(
        reqRes.request.id
      );

      const approved = approvePendingRequestById(reqRes.request.id, t0 + 200);
      expect(approved?.androidPaired?.deviceId).toMatch(/^android-/);
      expect(approved?.androidPaired?.deviceToken.length).toBeGreaterThanOrEqual(42);

      const firstHandover = consumeAndroidPairHandover(approved!.request);
      expect(firstHandover?.deviceId).toBe(approved!.androidPaired!.deviceId);
      expect(firstHandover?.deviceToken).toBe(approved!.androidPaired!.deviceToken);
      // One-time handover only
      expect(consumeAndroidPairHandover(approved!.request)).toBeUndefined();
      expect(getPendingRequestByPollToken(reqRes.request.pollToken, t0 + 300)).toBeUndefined();

      // Blocking a browser IP does not block Android pairing on that same IP, and vice versa
      const browserReq = createPendingApprovalRequest({
        kind: 'browser',
        deviceId: 'browser-dev',
        deviceName: 'Chrome Mobile',
        sourceIp: '192.168.1.77',
        now: t0,
      });
      expect(browserReq.ok).toBe(true);
      if (browserReq.ok) {
        blockPendingRequestById(browserReq.request.id, t0 + 100);
        expect(isBlockedClient('browser-dev', '192.168.1.77')).toBe(true);
        expect(isBlockedPairClient('install-77', '192.168.1.77')).toBe(false);
      }
    } finally {
      resetTrustedDeviceStoreForTests();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
