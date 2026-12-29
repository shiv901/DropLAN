import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  APP_ENTRY_URL,
  buildRendererCsp,
  canOpenDevTools,
  isAllowedNavigationUrl,
  resolveAppProtocolAsset,
} from './hardening';

describe('Electron runtime hardening helpers', () => {
  describe('buildRendererCsp', () => {
    it('builds strict CSP without unsafe-inline or remote origins in production', () => {
      const csp = buildRendererCsp({ serverPort: 3456 });
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("style-src 'self'");
      expect(csp).not.toContain("'unsafe-inline'");
      expect(csp).not.toContain("'unsafe-eval'");
      expect(csp).toContain("img-src 'self' data: blob:");
      expect(csp).toContain("font-src 'self' data:");
      expect(csp).toContain("connect-src 'self';");
      expect(csp).not.toContain('127.0.0.1');
      expect(csp).not.toContain('ws://');
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("form-action 'none'");
      expect(csp).toContain("frame-src 'none'");
    });

    it('includes Vite dev origin, ws://, and dev inline script/style allowance only when valid devOrigin is provided', () => {
      const csp = buildRendererCsp({
        serverPort: 3000,
        devOrigin: 'http://127.0.0.1:5173',
      });
      expect(csp).toContain("script-src 'self' 'unsafe-inline'");
      expect(csp).toContain("style-src 'self' 'unsafe-inline'");
      expect(csp).toContain("connect-src 'self' http://127.0.0.1:5173 ws://127.0.0.1:5173;");
      expect(csp).not.toContain('127.0.0.1:3000');

      const invalid = buildRendererCsp({
        serverPort: 3000,
        devOrigin: 'file:///Users/test',
      });
      expect(invalid).toContain("script-src 'self'");
      expect(invalid).not.toContain("'unsafe-inline'");
    });
  });

  describe('isAllowedNavigationUrl', () => {
    it('allows only app://droplan URLs in production', () => {
      expect(isAllowedNavigationUrl(APP_ENTRY_URL, {})).toBe(true);
      expect(isAllowedNavigationUrl('app://droplan/assets/main.js', {})).toBe(true);
      expect(isAllowedNavigationUrl('https://example.com/', {})).toBe(false);
      expect(isAllowedNavigationUrl('http://127.0.0.1:3000/', {})).toBe(false);
      expect(isAllowedNavigationUrl('file:///etc/passwd', {})).toBe(false);
      expect(isAllowedNavigationUrl('app://evil/index.html', {})).toBe(false);
      expect(isAllowedNavigationUrl('javascript:alert(1)', {})).toBe(false);
    });

    it('allows only the exact Vite dev origin in dev mode', () => {
      const opts = { devUrl: 'http://127.0.0.1:5173' };
      expect(isAllowedNavigationUrl('http://127.0.0.1:5173/', opts)).toBe(true);
      expect(isAllowedNavigationUrl('http://127.0.0.1:5174/', opts)).toBe(false);
      expect(isAllowedNavigationUrl('https://attacker.example/', opts)).toBe(false);
    });
  });

  describe('resolveAppProtocolAsset', () => {
    it('serves contained dist files cleanly and blocks path traversal, wrong hosts, and symlinks outside root', () => {
      const root = mkdtempSync(join(tmpdir(), 'droplan-proto-'));
      const outside = mkdtempSync(join(tmpdir(), 'droplan-proto-out-'));
      try {
        mkdirSync(join(root, 'assets'));
        writeFileSync(join(root, 'index.html'), '<!doctype html>');
        writeFileSync(join(root, 'assets', 'app.js'), 'console.log(1);');
        writeFileSync(join(outside, 'secret.txt'), 'secret');
        symlinkSync(join(outside, 'secret.txt'), join(root, 'leak.txt'));

        expect(resolveAppProtocolAsset('app://droplan/', root)).toMatchObject({
          ok: true,
          contentType: 'text/html; charset=utf-8',
        });
        expect(resolveAppProtocolAsset('app://droplan/assets/app.js', root)).toMatchObject({
          ok: true,
          contentType: 'application/javascript; charset=utf-8',
        });
        expect(resolveAppProtocolAsset('app://droplan/../../etc/passwd', root)).toEqual({
          ok: false,
          status: 403,
        });
        expect(resolveAppProtocolAsset('app://droplan/%2e%2e/secret', root)).toEqual({
          ok: false,
          status: 403,
        });
        expect(resolveAppProtocolAsset('app://other/index.html', root)).toEqual({
          ok: false,
          status: 403,
        });
        expect(resolveAppProtocolAsset('app://droplan/leak.txt', root)).toEqual({
          ok: false,
          status: 403,
        });
        expect(resolveAppProtocolAsset('app://droplan/missing.js', root)).toEqual({
          ok: false,
          status: 404,
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    });
  });

  it('disables DevTools when packaged', () => {
    expect(canOpenDevTools(false)).toBe(true);
    expect(canOpenDevTools(true)).toBe(false);
  });
});
