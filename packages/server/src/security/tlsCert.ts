/**
 * Persistent self-signed TLS identity for the dedicated Android HTTPS listener.
 * - Uses `@peculiar/x509` + Node WebCrypto to generate ECDSA P-256 certificates.
 * - Never silently replaces an existing valid private key: rebuilds a missing/corrupt/expired
 *   certificate from the persisted private key so SPKI pinning remains intact.
 * - Tracks key-loss events (`keyLostWarning`) when an existing paired installation loses its key.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  webcrypto,
  X509Certificate,
  type KeyObject,
} from 'crypto';
import { x509 } from './x509Lib.js';
import { logger } from '../logger.js';

type X509Crypto = Parameters<typeof x509.cryptoProvider.set>[0];
type X509CryptoKey = Awaited<ReturnType<typeof webcrypto.subtle.importKey>>;
x509.cryptoProvider.set(webcrypto as unknown as X509Crypto);

const ECDSA_ALG = {
  name: 'ECDSA',
  namedCurve: 'P-256',
  hash: 'SHA-256',
} as const;

const CERT_VALIDITY_DAYS = 3650; // ~10 years; SPKI pinned rather than IP SANs
const CERT_RENEW_BUFFER_MS = 7 * 24 * 60 * 60 * 1000;

export interface SpkiFingerprint {
  base64: string;
  base64url: string;
  display: string; // sha256/<base64>
}

export interface TlsIdentity {
  keyPem: string;
  certPem: string;
  serverId: string;
  fingerprint: SpkiFingerprint;
  certRebuiltFromExistingKey: boolean;
  keyLostWarning: boolean;
}

export interface LoadTlsOptions {
  tlsDir: string;
  hadTrustedDevices?: boolean;
  now?: () => number;
}

function ensurePrivateDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dirPath, 0o700);
  } catch {
    /* ignore on filesystems without POSIX permissions */
  }
}

function writePrivateFile(filePath: string, content: string): void {
  writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    /* ignore on filesystems without POSIX permissions */
  }
}

function tightenFileMode(filePath: string): void {
  try {
    if (existsSync(filePath)) chmodSync(filePath, 0o600);
  } catch {
    /* ignore */
  }
}

export function computeSpkiFingerprint(certPem: string): SpkiFingerprint {
  const parsed = new X509Certificate(certPem);
  const spkiDer = parsed.publicKey.export({ type: 'spki', format: 'der' });
  const digest = createHash('sha256').update(spkiDer).digest();
  const base64 = digest.toString('base64');
  return {
    base64,
    base64url: digest.toString('base64url'),
    display: `sha256/${base64}`,
  };
}

async function signSelfSignedFromKeyPair(privateKeyObj: KeyObject, nowMs: number): Promise<string> {
  const publicKeyObj = createPublicKey(privateKeyObj);
  const pkcs8Der = privateKeyObj.export({ type: 'pkcs8', format: 'der' });
  const spkiDer = publicKeyObj.export({ type: 'spki', format: 'der' });

  const privateCryptoKey = await webcrypto.subtle.importKey('pkcs8', pkcs8Der, ECDSA_ALG, false, [
    'sign',
  ]);
  const publicCryptoKey = await webcrypto.subtle.importKey('spki', spkiDer, ECDSA_ALG, true, [
    'verify',
  ]);

  // Serial number must be positive non-zero DER integer
  const serialBytes = randomBytes(16);
  serialBytes[0] = (serialBytes[0] ?? 1) & 0x7f;
  if (serialBytes[0] === 0) serialBytes[0] = 0x01;

  const notBefore = new Date(nowMs - 5 * 60 * 1000);
  const notAfter = new Date(nowMs + CERT_VALIDITY_DAYS * 24 * 60 * 60 * 1000);

  const generated = await x509.X509CertificateGenerator.createSelfSigned(
    {
      serialNumber: serialBytes.toString('hex'),
      name: 'CN=DropLAN',
      notBefore,
      notAfter,
      signingAlgorithm: ECDSA_ALG,
      keys: {
        privateKey: privateCryptoKey as unknown as X509CryptoKey,
        publicKey: publicCryptoKey as unknown as X509CryptoKey,
      },
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      ],
    },
    webcrypto as unknown as X509Crypto
  );

  return generated.toString('pem');
}

function isCertificateValidForKey(certPem: string, privateKey: KeyObject, nowMs: number): boolean {
  try {
    const cert = new X509Certificate(certPem);
    if (!cert.checkPrivateKey(privateKey)) {
      return false;
    }
    const validFrom = cert.validFromDate.getTime();
    const validTo = cert.validToDate.getTime();
    return nowMs >= validFrom && nowMs + CERT_RENEW_BUFFER_MS < validTo;
  } catch {
    return false;
  }
}

function loadOrCreateServerId(serverIdPath: string): string {
  if (existsSync(serverIdPath)) {
    tightenFileMode(serverIdPath);
    const existing = readFileSync(serverIdPath, 'utf8').trim();
    if (/^[a-zA-Z0-9-]{8,64}$/.test(existing)) {
      return existing;
    }
  }
  const serverId = randomUUID();
  writePrivateFile(serverIdPath, `${serverId}\n`);
  return serverId;
}

/**
 * Load or initialize the Mac's persistent ECDSA P-256 TLS keypair, certificate, and serverId.
 */
export async function loadOrCreateTlsIdentity(options: LoadTlsOptions): Promise<TlsIdentity> {
  const { tlsDir, hadTrustedDevices = false, now = () => Date.now() } = options;
  const nowMs = now();
  ensurePrivateDir(tlsDir);

  const keyPath = join(tlsDir, 'server-key.pem');
  const certPath = join(tlsDir, 'server-cert.pem');
  const serverIdPath = join(tlsDir, 'server-id.txt');

  const serverId = loadOrCreateServerId(serverIdPath);
  const certExistedBefore = existsSync(certPath);
  const keyExistedBefore = existsSync(keyPath);

  let privateKeyObj: KeyObject | null = null;
  let keyPem = '';

  if (keyExistedBefore) {
    tightenFileMode(keyPath);
    try {
      const candidatePem = readFileSync(keyPath, 'utf8');
      const parsedKey = createPrivateKey(candidatePem);
      if (parsedKey.asymmetricKeyType === 'ec') {
        privateKeyObj = parsedKey;
        keyPem = candidatePem;
      } else {
        logger.warn('Persisted TLS private key has unexpected algorithm; regenerating keypair');
      }
    } catch {
      logger.warn('Persisted TLS private key is corrupt or unreadable; regenerating keypair');
    }
  }

  let keyLostWarning = false;
  if (!privateKeyObj) {
    if (keyExistedBefore || certExistedBefore || hadTrustedDevices) {
      keyLostWarning = true;
      logger.warn(
        'TLS private key was missing or invalid; generated a new keypair. Previously paired Android apps must pair again.'
      );
    }
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    privateKeyObj = privateKey;
    keyPem = privateKeyObj.export({ type: 'pkcs8', format: 'pem' }).toString();
    writePrivateFile(keyPath, keyPem);
  }

  let certPem = '';
  let certValid = false;
  if (certExistedBefore && !keyLostWarning) {
    tightenFileMode(certPath);
    try {
      const candidateCert = readFileSync(certPath, 'utf8');
      if (isCertificateValidForKey(candidateCert, privateKeyObj, nowMs)) {
        certPem = candidateCert;
        certValid = true;
      }
    } catch {
      certValid = false;
    }
  }

  let certRebuiltFromExistingKey = false;
  if (!certValid) {
    certPem = await signSelfSignedFromKeyPair(privateKeyObj, nowMs);
    writePrivateFile(certPath, certPem);
    if (keyExistedBefore && !keyLostWarning && certExistedBefore) {
      certRebuiltFromExistingKey = true;
      logger.warn('Rebuilt TLS certificate from existing persisted private key (SPKI unchanged)');
    }
  }

  return {
    keyPem,
    certPem,
    serverId,
    fingerprint: computeSpkiFingerprint(certPem),
    certRebuiltFromExistingKey,
    keyLostWarning,
  };
}
