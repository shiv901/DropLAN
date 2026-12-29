import { randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';
import {
  isValidLocalSecret,
  readRouteParam,
  validateHostHeader,
  validateOrigin,
} from './localAccess.js';

describe('localAccess security validators', () => {
  describe('validateHostHeader', () => {
    const opts = { expectedPort: 3000, mdnsHostname: 'MacBook-Pro.local' };

    const cases: Array<{ name: string; host: unknown; expected: boolean }> = [
      { name: 'loopback IPv4 with port', host: '127.0.0.1:3000', expected: true },
      { name: 'DHCP LAN IPv4 with port', host: '192.168.1.42:3000', expected: true },
      { name: 'localhost with port', host: 'localhost:3000', expected: true },
      { name: 'uppercase LOCALHOST with port', host: 'LOCALHOST:3000', expected: true },
      { name: 'own .local mDNS name', host: 'macbook-pro.local:3000', expected: true },
      { name: 'uppercase .local mDNS name', host: 'MacBook-Pro.LOCAL:3000', expected: true },
      { name: 'IPv6 loopback literal', host: '[::1]:3000', expected: true },
      { name: 'IPv6 LAN literal uppercase', host: '[FE80::1]:3000', expected: true },
      { name: 'foreign domain', host: 'evil.example:3000', expected: false },
      { name: 'localhost prefix hijack domain', host: 'localhost.evil.com:3000', expected: false },
      { name: 'IP prefix hijack domain', host: '127.0.0.1.evil.com:3000', expected: false },
      { name: 'other .local hostname', host: 'attacker.local:3000', expected: false },
      { name: 'trailing dot on localhost', host: 'localhost.:3000', expected: false },
      { name: 'trailing dot on mDNS', host: 'macbook-pro.local.:3000', expected: false },
      { name: 'trailing dot on IPv4', host: '127.0.0.1.:3000', expected: false },
      { name: 'port mismatch', host: 'localhost:3001', expected: false },
      { name: 'missing port when server is on 3000', host: 'localhost', expected: false },
      { name: 'IPv6 missing port when server is on 3000', host: '[::1]', expected: false },
      { name: 'punycode domain', host: 'xn--bcher-kva.local:3000', expected: false },
      { name: 'empty Host header', host: '', expected: false },
      { name: 'undefined Host header', host: undefined, expected: false },
      { name: 'userinfo smuggling', host: 'user@localhost:3000', expected: false },
      { name: 'whitespace in Host', host: 'localhost :3000', expected: false },
      { name: 'unbracketed IPv6', host: '::1:3000', expected: false },
    ];

    it.each(cases)('$name -> valid=$expected', ({ host, expected }) => {
      const result = validateHostHeader(host, opts);
      expect(result.valid).toBe(expected);
    });

    it('accepts omitted port only when expectedPort is 80', () => {
      expect(
        validateHostHeader('macbook-pro.local', { expectedPort: 80, mdnsHostname: 'MacBook-Pro' })
          .valid
      ).toBe(true);
    });
  });

  describe('validateOrigin', () => {
    const base = {
      hostHeader: '127.0.0.1:3000',
      expectedPort: 3000,
      mdnsHostname: 'MacBook-Pro',
      devOrigin: 'http://127.0.0.1:5173',
    };

    const cases: Array<{
      name: string;
      origin: string | undefined;
      hostHeader?: string;
      remoteIp?: string;
      devOrigin?: string;
      allowedForNonGet: boolean;
      corsOrigin: string | null;
    }> = [
      {
        name: 'omitted Origin header (curl/Node/direct navigation)',
        origin: undefined,
        remoteIp: '192.168.1.50',
        allowedForNonGet: true,
        corsOrigin: null,
      },
      {
        name: 'same-origin LAN phone sends no CORS header',
        origin: 'http://192.168.1.5:3000',
        hostHeader: '192.168.1.5:3000',
        remoteIp: '192.168.1.50',
        allowedForNonGet: true,
        corsOrigin: null,
      },
      {
        name: 'same-origin mDNS phone (case-insensitive Host)',
        origin: 'http://macbook-pro.local:3000',
        hostHeader: 'MacBook-Pro.local:3000',
        remoteIp: '192.168.1.50',
        allowedForNonGet: true,
        corsOrigin: null,
      },
      {
        name: 'packaged Electron renderer Origin: app://droplan on loopback rejected under Zero-CORS',
        origin: 'app://droplan',
        remoteIp: '127.0.0.1',
        devOrigin: undefined,
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'packaged Electron renderer Origin: app://droplan on ::1 rejected under Zero-CORS',
        origin: 'app://droplan',
        hostHeader: '[::1]:3000',
        remoteIp: '::1',
        devOrigin: undefined,
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'Origin: app://droplan off loopback is rejected',
        origin: 'app://droplan',
        hostHeader: '192.168.1.5:3000',
        remoteIp: '192.168.1.50',
        devOrigin: undefined,
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'Origin: null on loopback is rejected (sandboxed iframe defense)',
        origin: 'null',
        remoteIp: '127.0.0.1',
        devOrigin: undefined,
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'Origin: file:// on loopback is rejected',
        origin: 'file://',
        hostHeader: '[::1]:3000',
        remoteIp: '::1',
        devOrigin: undefined,
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'Origin: null off loopback is rejected',
        origin: 'null',
        hostHeader: '192.168.1.5:3000',
        remoteIp: '192.168.1.50',
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'Vite dev origin on loopback rejected under Zero-CORS',
        origin: 'http://127.0.0.1:5173',
        remoteIp: '::ffff:127.0.0.1',
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'Vite dev origin off loopback is rejected',
        origin: 'http://127.0.0.1:5173',
        hostHeader: '192.168.1.5:3000',
        remoteIp: '192.168.1.50',
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'foreign website origin on loopback',
        origin: 'http://evil.example',
        remoteIp: '127.0.0.1',
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'foreign port on localhost',
        origin: 'http://localhost:5174',
        hostHeader: 'localhost:3000',
        remoteIp: '127.0.0.1',
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'https scheme mismatch against http server',
        origin: 'https://127.0.0.1:3000',
        remoteIp: '127.0.0.1',
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'Origin with path suffix',
        origin: 'http://127.0.0.1:3000/bad',
        remoteIp: '127.0.0.1',
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'empty Origin string',
        origin: '',
        remoteIp: '127.0.0.1',
        allowedForNonGet: false,
        corsOrigin: null,
      },
      {
        name: 'same-origin blocked when Host itself is invalid',
        origin: 'http://evil.example:3000',
        hostHeader: 'evil.example:3000',
        remoteIp: '127.0.0.1',
        allowedForNonGet: false,
        corsOrigin: null,
      },
    ];

    it.each(cases)('$name', (testCase) => {
      const { origin, hostHeader, remoteIp, allowedForNonGet, corsOrigin } = testCase;
      const devOrigin = Object.prototype.hasOwnProperty.call(testCase, 'devOrigin')
        ? testCase.devOrigin
        : base.devOrigin;
      const res = validateOrigin({
        origin,
        hostHeader: hostHeader ?? base.hostHeader,
        remoteIp: remoteIp ?? '127.0.0.1',
        expectedPort: base.expectedPort,
        mdnsHostname: base.mdnsHostname,
        devOrigin,
      });
      expect(res.allowedForNonGet).toBe(allowedForNonGet);
      expect(res.corsOrigin).toBe(corsOrigin);
    });
  });

  describe('isValidLocalSecret', () => {
    const secret = randomBytes(32).toString('hex');

    it('rejects missing, empty, short, long, and wrong tokens without throwing', () => {
      expect(isValidLocalSecret(undefined, secret)).toBe(false);
      expect(isValidLocalSecret(null, secret)).toBe(false);
      expect(isValidLocalSecret('', secret)).toBe(false);
      expect(isValidLocalSecret('short', secret)).toBe(false);
      expect(isValidLocalSecret('x'.repeat(256), secret)).toBe(false);
      expect(isValidLocalSecret('a'.repeat(secret.length), secret)).toBe(false);
      expect(
        isValidLocalSecret(secret.slice(0, -1) + (secret.endsWith('0') ? '1' : '0'), secret)
      ).toBe(false);
    });

    it('accepts the matching secret', () => {
      expect(isValidLocalSecret(secret, secret)).toBe(true);
    });

    it('fails closed when server secret is missing', () => {
      expect(isValidLocalSecret('', '')).toBe(false);
      expect(isValidLocalSecret(secret, '')).toBe(false);
    });
  });

  describe('readRouteParam', () => {
    it('returns strings as-is and coerces undefined or arrays to empty string', () => {
      expect(readRouteParam('abc123')).toBe('abc123');
      expect(readRouteParam(undefined)).toBe('');
      expect(readRouteParam(['a', 'b'])).toBe('');
    });
  });
});
