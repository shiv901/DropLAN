/**
 * Local access trust boundary:
 * - Per-launch local secret validation (timing-safe via fixed-length SHA-256 digests)
 * - HTTP Host header allowlist (IPv4/IPv6 literals, localhost, <hostname>.local + exact port)
 * - Origin & CORS validation (no wildcard CORS; scoped to same-origin phones and Electron renderer)
 */

import { createHash, timingSafeEqual } from 'crypto';
import type { IncomingMessage } from 'http';
import { isIPv4, isIPv6 } from 'net';
import { hostname as osHostname } from 'os';
import type { Request, Response } from 'express';

export const LOCAL_SECRET_HEADER = 'x-droplan-token';

const httpsRequestSet = new WeakSet<IncomingMessage>();

/** Explicitly tag requests arriving on the Android HTTPS listener. */
export function markHttpsRequest(req: IncomingMessage): void {
  httpsRequestSet.add(req);
}

/** True if the request arrived on the HTTPS listener or over a TLS socket. */
export function isHttpsRequest(req: IncomingMessage | undefined): boolean {
  if (!req) return false;
  if (httpsRequestSet.has(req)) return true;
  return Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
}

/** Returns true only when the socket peer IP is a loopback address. */
export function isLocalhost(ip: string | undefined): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

/** Read the configured per-launch secret from env without caching empty values. */
export function getConfiguredLocalSecret(): string {
  const raw = process.env['DROPLAN_LOCAL_SECRET'];
  return typeof raw === 'string' && raw.length > 0 ? raw : '';
}

/**
 * Constant-time comparison of a caller-supplied local secret against the server secret.
 * Hashes both inputs to fixed 32-byte digests first so unequal lengths never throw or leak length.
 * Always returns false if the server has no configured secret (fail-closed).
 */
export function isValidLocalSecret(
  provided: unknown,
  expected: string = getConfiguredLocalSecret()
): boolean {
  if (!expected || typeof provided !== 'string' || provided.length === 0) {
    return false;
  }
  const digestA = createHash('sha256').update(provided, 'utf8').digest();
  const digestB = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(digestA, digestB);
}

/** Extract single string X-DropLAN-Token header (arrays rejected). */
export function extractLocalSecret(headers: IncomingMessage['headers'] | undefined): string {
  const raw = headers?.[LOCAL_SECRET_HEADER];
  return typeof raw === 'string' ? raw : '';
}

/** True strictly when request arrived over loopback HTTP (never HTTPS) AND carries the valid per-launch secret. */
export function isAuthorizedLocalRequest(req: Request): boolean {
  if (isHttpsRequest(req)) return false;
  return isLocalhost(req.ip) && isValidLocalSecret(extractLocalSecret(req.headers));
}

/**
 * Enforce Mac-only admin access on a route.
 * Blocked unconditionally on HTTPS (`403`), off-loopback (`403`), or without valid per-launch secret (`401`).
 */
export function requireLocalAdmin(req: Request, res: Response): boolean {
  if (isHttpsRequest(req) || !isLocalhost(req.ip)) {
    res.status(403).json({ error: 'Forbidden' });
    return false;
  }
  if (!isValidLocalSecret(extractLocalSecret(req.headers))) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

export interface HostValidationOptions {
  expectedPort: number;
  mdnsHostname?: string;
}

export interface HostValidationResult {
  valid: boolean;
  normalizedHost?: string;
  hostname?: string;
  port?: number;
}

function normalizeMdnsBase(rawHostName: string): string {
  return rawHostName
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/\.local$/i, '');
}

/**
 * Validate HTTP Host header to defeat DNS rebinding.
 * Accepts IPv4/IPv6 literals, `localhost`, and `<os.hostname()>.local` at `expectedPort`.
 */
export function validateHostHeader(
  hostHeader: unknown,
  options: HostValidationOptions
): HostValidationResult {
  if (typeof hostHeader !== 'string' || hostHeader.length === 0) {
    return { valid: false };
  }
  if (
    /[\s/@\\?#,]/.test(hostHeader) ||
    Array.from(hostHeader).some((ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    return { valid: false };
  }

  let port = 80;

  if (hostHeader.startsWith('[')) {
    const match = /^\[([^\]]+)\](?::(\d+))?$/.exec(hostHeader);
    if (!match?.[1]) {
      return { valid: false };
    }
    const ipv6 = match[1];
    if (!isIPv6(ipv6)) {
      return { valid: false };
    }
    if (match[2] !== undefined) {
      if (!/^\d+$/.test(match[2])) return { valid: false };
      port = Number.parseInt(match[2], 10);
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535 || port !== options.expectedPort) {
      return { valid: false };
    }
    const parsedHostname = `[${ipv6.toLowerCase()}]`;
    return {
      valid: true,
      hostname: ipv6.toLowerCase(),
      port,
      normalizedHost: `${parsedHostname}:${port}`,
    };
  }

  if (hostHeader.includes('[') || hostHeader.includes(']')) {
    return { valid: false };
  }

  const colonIdx = hostHeader.indexOf(':');
  let rawHostname = hostHeader;
  if (colonIdx !== -1) {
    if (hostHeader.indexOf(':', colonIdx + 1) !== -1) {
      return { valid: false };
    }
    rawHostname = hostHeader.slice(0, colonIdx);
    const portStr = hostHeader.slice(colonIdx + 1);
    if (!/^\d+$/.test(portStr)) {
      return { valid: false };
    }
    port = Number.parseInt(portStr, 10);
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535 || port !== options.expectedPort) {
    return { valid: false };
  }

  if (!rawHostname || rawHostname.endsWith('.')) {
    return { valid: false };
  }

  const lower = rawHostname.toLowerCase();
  if (lower.includes('xn--') || !/^[a-z0-9.-]+$/.test(lower)) {
    return { valid: false };
  }

  const mdnsBase = normalizeMdnsBase(options.mdnsHostname ?? osHostname());
  const allowedMdns = mdnsBase ? `${mdnsBase}.local` : '';

  const isAllowed =
    isIPv4(lower) || lower === 'localhost' || (allowedMdns !== '' && lower === allowedMdns);
  if (!isAllowed) {
    return { valid: false };
  }

  return {
    valid: true,
    hostname: lower,
    port,
    normalizedHost: `${lower}:${port}`,
  };
}

export interface OriginValidationInput {
  origin: string | string[] | undefined;
  hostHeader: string | undefined;
  remoteIp: string | undefined;
  expectedPort: number;
  mdnsHostname?: string;
  devOrigin?: string;
}

export interface OriginValidationResult {
  allowedForNonGet: boolean;
  corsOrigin: string | null;
  isSameOrigin: boolean;
  isRendererOrigin: boolean;
}

/** Normalize an optional Vite dev URL to its strict `http://<host>` origin string, or undefined. */
export function normalizeDevOrigin(rawUrl: string | undefined): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.origin.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * Evaluate request Origin against Host and known Electron renderer origins.
 * Never returns `*`; same-origin phones get `corsOrigin: null`; loopback `null`/`file://` get `'null'`.
 */
export function validateOrigin(input: OriginValidationInput): OriginValidationResult {
  const hostResult = validateHostHeader(input.hostHeader, {
    expectedPort: input.expectedPort,
    mdnsHostname: input.mdnsHostname,
  });
  if (!hostResult.valid || !hostResult.normalizedHost) {
    return {
      allowedForNonGet: false,
      corsOrigin: null,
      isSameOrigin: false,
      isRendererOrigin: false,
    };
  }

  if (input.origin === undefined) {
    return {
      allowedForNonGet: true,
      corsOrigin: null,
      isSameOrigin: false,
      isRendererOrigin: false,
    };
  }

  if (typeof input.origin !== 'string' || input.origin.length === 0) {
    return {
      allowedForNonGet: false,
      corsOrigin: null,
      isSameOrigin: false,
      isRendererOrigin: false,
    };
  }

  const loopback = isLocalhost(input.remoteIp);

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(input.origin);
  } catch {
    return {
      allowedForNonGet: false,
      corsOrigin: null,
      isSameOrigin: false,
      isRendererOrigin: false,
    };
  }

  const canonicalProtocol = parsedOrigin.protocol.toLowerCase();
  const isHttp = canonicalProtocol === 'http:';
  const isAppOrigin = canonicalProtocol === 'app:';
  const validPath = isAppOrigin
    ? parsedOrigin.pathname === '' || parsedOrigin.pathname === '/'
    : parsedOrigin.pathname === '/';

  if (
    (!isHttp && !isAppOrigin) ||
    parsedOrigin.username !== '' ||
    parsedOrigin.password !== '' ||
    !validPath ||
    parsedOrigin.search !== '' ||
    parsedOrigin.hash !== ''
  ) {
    return {
      allowedForNonGet: false,
      corsOrigin: null,
      isSameOrigin: false,
      isRendererOrigin: false,
    };
  }

  const canonicalOrigin = `${canonicalProtocol}//${parsedOrigin.host}`.toLowerCase();
  if (input.origin.toLowerCase() !== canonicalOrigin) {
    return {
      allowedForNonGet: false,
      corsOrigin: null,
      isSameOrigin: false,
      isRendererOrigin: false,
    };
  }

  // Packaged / custom-protocol Electron renderer origin (`app://droplan`) — strictly loopback-only
  if (isAppOrigin) {
    if (loopback && canonicalOrigin === 'app://droplan') {
      return {
        allowedForNonGet: true,
        corsOrigin: 'app://droplan',
        isSameOrigin: false,
        isRendererOrigin: true,
      };
    }
    return {
      allowedForNonGet: false,
      corsOrigin: null,
      isSameOrigin: false,
      isRendererOrigin: false,
    };
  }

  // Known Vite dev server origin on loopback
  const allowedDevOrigin = normalizeDevOrigin(input.devOrigin);
  if (loopback && allowedDevOrigin && canonicalOrigin === allowedDevOrigin) {
    return {
      allowedForNonGet: true,
      corsOrigin: parsedOrigin.origin,
      isSameOrigin: false,
      isRendererOrigin: true,
    };
  }

  // Same-origin with validated Host header (e.g. phone browser over LAN HTTP)
  let hostAsUrl: URL;
  try {
    hostAsUrl = new URL(`http://${input.hostHeader}`);
  } catch {
    return {
      allowedForNonGet: false,
      corsOrigin: null,
      isSameOrigin: false,
      isRendererOrigin: false,
    };
  }

  if (parsedOrigin.host.toLowerCase() === hostAsUrl.host.toLowerCase()) {
    return {
      allowedForNonGet: true,
      corsOrigin: null,
      isSameOrigin: true,
      isRendererOrigin: false,
    };
  }

  return {
    allowedForNonGet: false,
    corsOrigin: null,
    isSameOrigin: false,
    isRendererOrigin: false,
  };
}

/**
 * Safely extract a single string route parameter under Express 5 (`string | string[]`).
 * Array-typed params return `''` so callers fail validation rather than guessing.
 */
export function readRouteParam(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : '';
}
