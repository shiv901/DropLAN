import type { BrowserWindowConstructorOptions } from 'electron';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  FUSE_V1_SENTINEL,
  REQUIRED_SECURITY_SETTINGS,
  evaluateRuntimeSecurity,
  generateSecurityReport,
  readFuseWireStateSync,
  resolveFuseBinaryPath,
  validateSecuritySettings,
  type RuntimeSecurityState,
} from './audit';

function makePassingRuntimeState(overrides?: Partial<RuntimeSecurityState>): RuntimeSecurityState {
  return {
    isPackaged: true,
    appOrigin: 'app://droplan',
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      devTools: false,
    },
    guards: {
      willNavigate: true,
      willRedirect: true,
      windowOpen: true,
      willAttachWebview: true,
      permissionRequest: true,
      permissionCheck: true,
      csp: true,
      devToolsDisabledInPackaged: true,
    },
    fuses: {
      readable: true,
      runAsNodeDisabled: true,
      nodeOptionsDisabled: true,
      inspectArgsDisabled: true,
      asarIntegrityEnabled: true,
      onlyLoadFromAsarEnabled: true,
      grantFileProtocolExtraPrivilegesDisabled: true,
    },
    ...overrides,
  };
}

describe('Electron Security Audit', () => {
  describe('validateSecuritySettings', () => {
    it('validates secure constructor settings', () => {
      const options: BrowserWindowConstructorOptions = {
        webPreferences: {
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
          webviewTag: false,
        },
      };

      const result = validateSecuritySettings(options);
      expect(result.valid).toBe(true);
      expect(result.violations).toHaveLength(0);
    });

    it('detects contextIsolation, sandbox, nodeIntegration, webSecurity, and webview violations', () => {
      const options: BrowserWindowConstructorOptions = {
        webPreferences: {
          contextIsolation: false,
          sandbox: false,
          nodeIntegration: true,
          webSecurity: false,
          allowRunningInsecureContent: true,
          webviewTag: true,
        },
      };

      const result = validateSecuritySettings(options);
      expect(result.valid).toBe(false);
      expect(result.violations).toEqual([
        'contextIsolation must be true',
        'sandbox must be true',
        'nodeIntegration must be false',
        'webSecurity must be true',
        'allowRunningInsecureContent must be false',
        'webviewTag must be false',
      ]);
    });

    it('exposes expected required security baseline', () => {
      expect(REQUIRED_SECURITY_SETTINGS).toEqual({
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
      });
    });
  });

  describe('evaluateRuntimeSecurity', () => {
    it('reports passing packaged audit when all runtime preferences, guards, and fuses hold', () => {
      const report = evaluateRuntimeSecurity(makePassingRuntimeState());
      expect(report.valid).toBe(true);
      expect(report.violations).toHaveLength(0);
      expect(report.checks.every((c) => c.status)).toBe(true);
      expect(report.checks.find((c) => c.id === 'electron-fuses')?.applicable).toBe(true);
    });

    it('fails honestly when runtime sandbox, navigation guards, DevTools, or fuses are insecure', () => {
      const base = makePassingRuntimeState();
      const report = evaluateRuntimeSecurity({
        ...base,
        webPreferences: { ...base.webPreferences, sandbox: false, devTools: true },
        guards: { ...base.guards, willNavigate: false, csp: false },
        fuses: { ...base.fuses, runAsNodeDisabled: false },
      });

      expect(report.valid).toBe(false);
      expect(report.checks.find((c) => c.id === 'sandbox')?.status).toBe(false);
      expect(report.checks.find((c) => c.id === 'navigation-and-windows')?.status).toBe(false);
      expect(report.checks.find((c) => c.id === 'renderer-csp')?.status).toBe(false);
      expect(report.checks.find((c) => c.id === 'dev-tools')?.status).toBe(false);
      expect(report.checks.find((c) => c.id === 'electron-fuses')?.status).toBe(false);
      expect(report.violations).toHaveLength(5);
    });

    it('marks electron-fuses non-applicable in unpacked dev mode', () => {
      const base = makePassingRuntimeState();
      const report = evaluateRuntimeSecurity({
        ...base,
        isPackaged: false,
        fuses: { readable: false },
        webPreferences: { ...base.webPreferences, devTools: true },
      });

      expect(report.valid).toBe(true);
      expect(report.checks.find((c) => c.id === 'electron-fuses')?.applicable).toBe(false);
    });
  });

  describe('readFuseWireStateSync & generateSecurityReport', () => {
    it('resolves macOS Electron Framework binary path from .app executable paths', () => {
      expect(resolveFuseBinaryPath('/Applications/DropLAN.app/Contents/MacOS/DropLAN')).toBe(
        '/Applications/DropLAN.app/Contents/Frameworks/Electron Framework.framework/Electron Framework'
      );
      expect(resolveFuseBinaryPath('/Applications/DropLAN.app')).toBe(
        '/Applications/DropLAN.app/Contents/Frameworks/Electron Framework.framework/Electron Framework'
      );
    });

    it('parses Electron v1 fuse sentinel wire bytes accurately', () => {
      const dir = mkdtempSync(join(tmpdir(), 'droplan-fuse-read-'));
      try {
        const binPath = join(dir, 'fake-electron');
        // Version 1, length 8: [RunAsNode=0, Cookie=1, NodeOptions=0, Inspect=0, AsarIntegrity=1, OnlyAsar=1, V8=0, GrantFile=0]
        const wire = Buffer.from([1, 8, 48, 49, 48, 48, 49, 49, 48, 48]);
        writeFileSync(
          binPath,
          Buffer.concat([Buffer.from('hdr'), Buffer.from(FUSE_V1_SENTINEL), wire])
        );

        const parsed = readFuseWireStateSync(binPath);
        expect(parsed.readable).toBe(true);
        expect(parsed.runAsNodeDisabled).toBe(true);
        expect(parsed.nodeOptionsDisabled).toBe(true);
        expect(parsed.inspectArgsDisabled).toBe(true);
        expect(parsed.asarIntegrityEnabled).toBe(true);
        expect(parsed.onlyLoadFromAsarEnabled).toBe(true);
        expect(parsed.grantFileProtocolExtraPrivilegesDisabled).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('formats passing and failing runtime security reports accurately', () => {
      const passReport = generateSecurityReport(makePassingRuntimeState());
      expect(passReport).toContain('SECURE ✓');
      expect(passReport).toContain('9/9');

      const base = makePassingRuntimeState();
      const failReport = generateSecurityReport({
        ...base,
        guards: { ...base.guards, permissionCheck: false },
      });
      expect(failReport).toContain('VIOLATIONS (1)');
      expect(failReport).toContain('✗ Permission Handlers');
    });
  });
});
