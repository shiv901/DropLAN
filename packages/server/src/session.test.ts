import { describe, expect, it, beforeEach } from 'vitest';
import {
  SESSION_CODE,
  checkAuthRateLimit,
  clearAuthRateLimits,
  createSession,
  getDeviceIdFromCookie,
  getSessionDeviceId,
  isValidCode,
  isValidSession,
  recordAuthFailure,
  resetAuthFailures,
  resolveCookieDeviceId,
  signDeviceId,
} from './session.js';

describe('Session & Auth Rate Limiting', () => {
  beforeEach(() => {
    clearAuthRateLimits();
  });

  it('validates PIN in constant time and binds deviceId to session tokens', () => {
    expect(isValidCode(SESSION_CODE)).toBe(true);
    expect(isValidCode(`  ${SESSION_CODE} `)).toBe(true);
    expect(isValidCode('0000')).toBe(false);
    expect(isValidCode('123')).toBe(false);

    const token = createSession('dev-xyz');
    expect(isValidSession(token)).toBe(true);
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
});
