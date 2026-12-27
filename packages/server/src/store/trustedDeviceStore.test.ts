import { mkdtempSync, readFileSync, rmSync, statSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  forgetTrustedDevice,
  getTrustedDevice,
  hasAnyTrustedDevices,
  initTrustedDeviceStore,
  listTrustedDevices,
  registerOrReplaceTrustedDevice,
  resetTrustedDeviceStoreForTests,
  touchTrustedDeviceLastSeen,
  verifyTrustedDeviceToken,
} from './trustedDeviceStore.js';

describe('TrustedDeviceStore (paired Android apps)', () => {
  afterEach(() => {
    resetTrustedDeviceStoreForTests();
  });

  it('stores only SHA-256 hashes on disk with 0o600 perms and authenticates via timing-safe verification', () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-trusted-'));
    try {
      initTrustedDeviceStore(dir);
      expect(hasAnyTrustedDevices()).toBe(false);

      const t0 = 1_700_000_000_000;
      const { record, rawToken } = registerOrReplaceTrustedDevice({
        installId: 'android-install-1234',
        name: 'Pixel 8',
        now: t0,
      });

      expect(hasAnyTrustedDevices()).toBe(true);
      expect(record.id).toMatch(/^android-/);
      // 32 random bytes base64url encoded => 43 chars
      expect(rawToken.length).toBeGreaterThanOrEqual(42);
      expect(record.tokenHash).toMatch(/^[a-f0-9]{64}$/);

      // File on disk must NEVER contain rawToken and must be 0o600
      const storePath = join(dir, 'trusted-devices.json');
      const rawDisk = readFileSync(storePath, 'utf8');
      expect(rawDisk).not.toContain(rawToken);
      expect(rawDisk).toContain(record.tokenHash);
      expect(statSync(storePath).mode & 0o777).toBe(0o600);

      // Verification accepts exact token and rejects wrong/malformed tokens
      expect(verifyTrustedDeviceToken(rawToken)?.id).toBe(record.id);
      expect(verifyTrustedDeviceToken(`${rawToken}x`)).toBeNull();
      expect(verifyTrustedDeviceToken('short')).toBeNull();
      expect(verifyTrustedDeviceToken(undefined)).toBeNull();

      // Reload across server restart preserves entry and still authenticates rawToken
      resetTrustedDeviceStoreForTests();
      initTrustedDeviceStore(dir);
      expect(hasAnyTrustedDevices()).toBe(true);
      expect(verifyTrustedDeviceToken(rawToken)?.id).toBe(record.id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('deduplicates re-pairing with the same installId and revokes tokens cleanly on Forget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-trusted-dedup-'));
    try {
      initTrustedDeviceStore(dir);
      const t0 = 1_700_000_000_000;

      const first = registerOrReplaceTrustedDevice({
        installId: 'stable-install-abc',
        name: 'Pixel 8',
        now: t0,
      });
      const second = registerOrReplaceTrustedDevice({
        installId: 'stable-install-abc',
        name: 'Pixel 8 Pro',
        now: t0 + 10_000,
      });

      expect(second.replacedDeviceId).toBe(first.record.id);
      expect(second.record.id).toBe(first.record.id);
      expect(second.rawToken).not.toBe(first.rawToken);
      // Old token immediately invalidated; only new token works
      expect(verifyTrustedDeviceToken(first.rawToken)).toBeNull();
      expect(verifyTrustedDeviceToken(second.rawToken)?.name).toBe('Pixel 8 Pro');
      expect(listTrustedDevices().length).toBe(1);

      // Throttled lastSeenAt update persists after interval
      touchTrustedDeviceLastSeen(second.record.id, t0 + 15_000);
      touchTrustedDeviceLastSeen(second.record.id, t0 + 45_000);
      expect(getTrustedDevice(second.record.id)?.lastSeenAt).toBe(
        new Date(t0 + 45_000).toISOString()
      );

      // Forget removes record and persists revocation across restart
      expect(forgetTrustedDevice(second.record.id)).toBe(true);
      expect(forgetTrustedDevice(second.record.id)).toBe(false);
      expect(verifyTrustedDeviceToken(second.rawToken)).toBeNull();
      expect(listTrustedDevices()).toEqual([]);

      resetTrustedDeviceStoreForTests();
      initTrustedDeviceStore(dir);
      expect(verifyTrustedDeviceToken(second.rawToken)).toBeNull();
      expect(hasAnyTrustedDevices()).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
