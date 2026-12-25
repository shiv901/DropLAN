import { existsSync, realpathSync, statSync } from 'fs';
import { extname, resolve, sep } from 'path';

export const APP_PROTOCOL_SCHEME = 'app';
export const APP_PROTOCOL_HOST = 'droplan';
export const APP_ORIGIN = `${APP_PROTOCOL_SCHEME}://${APP_PROTOCOL_HOST}`;
export const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

export interface RendererCspOptions {
  serverPort: number;
  devOrigin?: string;
  allowInlineStyle?: boolean;
}

/**
 * Build the strict Content-Security-Policy header enforced on the Electron renderer.
 */
export function buildRendererCsp(opts: RendererCspOptions): string {
  const port = Number.isInteger(opts.serverPort) && opts.serverPort > 0 ? opts.serverPort : 3000;
  const connectSources = ["'self'", `http://127.0.0.1:${port}`, `ws://127.0.0.1:${port}`];

  let validDevOrigin = false;
  if (opts.devOrigin) {
    try {
      const parsed = new URL(opts.devOrigin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        validDevOrigin = true;
        connectSources.push(parsed.origin);
        const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
        connectSources.push(`${wsProto}//${parsed.host}`);
      }
    } catch {
      // Ignore invalid dev origin
    }
  }

  // Dev mode (@vitejs/plugin-react + HMR) requires inline module preamble & injected <style>; production stays strict.
  const scriptSrc = validDevOrigin ? "'self' 'unsafe-inline'" : "'self'";
  const styleSrc = opts.allowInlineStyle || validDevOrigin ? "'self' 'unsafe-inline'" : "'self'";

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    `style-src ${styleSrc}`,
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSources.join(' ')}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
  ].join('; ');
}

/**
 * Return true only for the renderer's own app URL (Vite dev origin in dev, app://droplan otherwise).
 */
export function isAllowedNavigationUrl(rawUrl: string, opts: { devUrl?: string }): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (opts.devUrl) {
    try {
      const expected = new URL(opts.devUrl);
      return (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        parsed.origin.toLowerCase() === expected.origin.toLowerCase()
      );
    } catch {
      return false;
    }
  }

  return (
    parsed.protocol === `${APP_PROTOCOL_SCHEME}:` &&
    parsed.hostname.toLowerCase() === APP_PROTOCOL_HOST &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === ''
  );
}

/**
 * Resolve a custom `app://droplan/...` asset safely inside `clientDistRoot`.
 */
export function resolveAppProtocolAsset(
  requestUrl: string,
  clientDistRoot: string
): { ok: true; filePath: string; contentType: string } | { ok: false; status: number } {
  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return { ok: false, status: 400 };
  }

  if (
    parsed.protocol !== `${APP_PROTOCOL_SCHEME}:` ||
    parsed.hostname.toLowerCase() !== APP_PROTOCOL_HOST ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return { ok: false, status: 403 };
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return { ok: false, status: 400 };
  }

  if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
    return { ok: false, status: 400 };
  }

  // Reject dot segments both before and after WHATWG URL normalization so `app://droplan/../../` returns 403.
  const schemeEnd = requestUrl.indexOf('://');
  if (schemeEnd !== -1) {
    const afterAuth = requestUrl.slice(schemeEnd + 3);
    const slashIdx = afterAuth.indexOf('/');
    const rawPathPart = slashIdx === -1 ? '' : (afterAuth.slice(slashIdx).split(/[?#]/)[0] ?? '');
    try {
      const rawDecoded = decodeURIComponent(rawPathPart);
      if (rawDecoded.split('/').some((seg) => seg === '..')) {
        return { ok: false, status: 403 };
      }
    } catch {
      return { ok: false, status: 400 };
    }
  }

  const normalized =
    decodedPath === '/' || decodedPath === '' ? 'index.html' : decodedPath.slice(1);
  if (!normalized || normalized.split('/').some((seg) => seg === '..' || seg === '.')) {
    return { ok: false, status: 403 };
  }

  if (!existsSync(clientDistRoot)) {
    return { ok: false, status: 404 };
  }

  let rootReal: string;
  let candidateReal: string;
  try {
    rootReal = realpathSync(clientDistRoot);
    const candidate = resolve(rootReal, normalized);
    if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${sep}`)) {
      return { ok: false, status: 403 };
    }
    if (!existsSync(candidate)) {
      return { ok: false, status: 404 };
    }
    candidateReal = realpathSync(candidate);
    if (candidateReal !== rootReal && !candidateReal.startsWith(`${rootReal}${sep}`)) {
      return { ok: false, status: 403 };
    }
    if (!statSync(candidateReal).isFile()) {
      return { ok: false, status: 404 };
    }
  } catch {
    return { ok: false, status: 404 };
  }

  const ext = extname(candidateReal).toLowerCase();
  return {
    ok: true,
    filePath: candidateReal,
    contentType: MIME_BY_EXT[ext] ?? 'application/octet-stream',
  };
}

export function canOpenDevTools(isPackaged: boolean): boolean {
  return !isPackaged;
}
