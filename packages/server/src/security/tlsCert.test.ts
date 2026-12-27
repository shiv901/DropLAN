import { createHash, createPrivateKey, X509Certificate } from 'crypto';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { describe, expect, it } from 'vitest';
import { computeSpkiFingerprint, loadOrCreateTlsIdentity } from './tlsCert.js';

describe('TLS Identity (ECDSA P-256 + SPKI Pinning)', () => {
  it('generates ECDSA P-256 key and self-signed cert on first run with owner-only permissions and persists them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-tls-test-'));
    try {
      const id1 = await loadOrCreateTlsIdentity({ tlsDir: dir });

      expect(id1.certRebuiltFromExistingKey).toBe(false);
      expect(id1.keyLostWarning).toBe(false);
      expect(id1.serverId).toMatch(/^[a-zA-Z0-9-]{8,64}$/);
      expect(id1.fingerprint.display).toMatch(/^sha256\/[A-Za-z0-9+/]+={0,2}$/);
      expect(id1.fingerprint.base64url).not.toMatch(/[+/=]/);

      const privKey = createPrivateKey(id1.keyPem);
      expect(privKey.asymmetricKeyType).toBe('ec');
      expect(privKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');

      const cert = new X509Certificate(id1.certPem);
      expect(cert.checkPrivateKey(privKey)).toBe(true);

      // Verify independent SPKI SHA-256 computation matches helper
      const spkiDer = cert.publicKey.export({ type: 'spki', format: 'der' });
      const digest = createHash('sha256').update(spkiDer).digest();
      expect(id1.fingerprint.base64).toBe(digest.toString('base64'));
      expect(id1.fingerprint.base64url).toBe(digest.toString('base64url'));
      expect(computeSpkiFingerprint(id1.certPem)).toEqual(id1.fingerprint);

      // Verify owner-only file permissions (0o700 dir, 0o600 files)
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, 'server-key.pem')).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, 'server-cert.pem')).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, 'server-id.txt')).mode & 0o777).toBe(0o600);

      // Second load across restart preserves everything identically
      const id2 = await loadOrCreateTlsIdentity({ tlsDir: dir });
      expect(id2.keyPem).toBe(id1.keyPem);
      expect(id2.certPem).toBe(id1.certPem);
      expect(id2.serverId).toBe(id1.serverId);
      expect(id2.fingerprint).toEqual(id1.fingerprint);
      expect(id2.certRebuiltFromExistingKey).toBe(false);
      expect(id2.keyLostWarning).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rebuilds a corrupt, missing, or expiring cert from the existing private key without changing SPKI fingerprint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-tls-rebuild-'));
    try {
      const now0 = Date.UTC(2026, 0, 1);
      const id1 = await loadOrCreateTlsIdentity({ tlsDir: dir, now: () => now0 });

      // Case 1: corrupt cert PEM
      writeFileSync(join(dir, 'server-cert.pem'), 'not a valid cert', 'utf8');
      const rebuiltCorrupt = await loadOrCreateTlsIdentity({ tlsDir: dir, now: () => now0 + 1000 });
      expect(rebuiltCorrupt.keyPem).toBe(id1.keyPem);
      expect(rebuiltCorrupt.fingerprint).toEqual(id1.fingerprint);
      expect(rebuiltCorrupt.certRebuiltFromExistingKey).toBe(true);
      expect(rebuiltCorrupt.keyLostWarning).toBe(false);
      expect(
        new X509Certificate(rebuiltCorrupt.certPem).checkPrivateKey(createPrivateKey(id1.keyPem))
      ).toBe(true);

      // Case 2: missing cert PEM
      unlinkSync(join(dir, 'server-cert.pem'));
      const rebuiltMissing = await loadOrCreateTlsIdentity({ tlsDir: dir, now: () => now0 + 2000 });
      expect(rebuiltMissing.keyPem).toBe(id1.keyPem);
      expect(rebuiltMissing.fingerprint).toEqual(id1.fingerprint);
      expect(rebuiltMissing.keyLostWarning).toBe(false);

      // Case 3: near-expiry cert (> 10 years out)
      const nearExpiryMs = now0 + 3650 * 24 * 60 * 60 * 1000;
      const rebuiltExpired = await loadOrCreateTlsIdentity({
        tlsDir: dir,
        now: () => nearExpiryMs,
      });
      expect(rebuiltExpired.keyPem).toBe(id1.keyPem);
      expect(rebuiltExpired.fingerprint).toEqual(id1.fingerprint);
      expect(rebuiltExpired.certRebuiltFromExistingKey).toBe(true);
      expect(rebuiltExpired.keyLostWarning).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never fails silently when private key is lost or corrupt: sets keyLostWarning=true and tightens loose modes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-tls-loss-'));
    try {
      const id1 = await loadOrCreateTlsIdentity({ tlsDir: dir });

      // Corrupt private key
      chmodSync(join(dir, 'server-key.pem'), 0o644);
      writeFileSync(join(dir, 'server-key.pem'), 'BROKEN KEY', 'utf8');
      const afterCorrupt = await loadOrCreateTlsIdentity({ tlsDir: dir, hadTrustedDevices: true });
      expect(afterCorrupt.keyLostWarning).toBe(true);
      expect(afterCorrupt.fingerprint).not.toEqual(id1.fingerprint);
      expect(statSync(join(dir, 'server-key.pem')).mode & 0o777).toBe(0o600);

      // Missing private key while trusted devices exist
      unlinkSync(join(dir, 'server-key.pem'));
      const afterMissing = await loadOrCreateTlsIdentity({ tlsDir: dir, hadTrustedDevices: true });
      expect(afterMissing.keyLostWarning).toBe(true);
      expect(readFileSync(join(dir, 'server-key.pem'), 'utf8')).toContain('BEGIN PRIVATE KEY');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
