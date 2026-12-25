/**
 * Electron Security Configuration Audit
 * Evaluates actual runtime configuration, guards, and Electron binary fuses (no hardcoded claims).
 */

import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import type { BrowserWindowConstructorOptions } from 'electron';

export const FUSE_V1_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';

export const REQUIRED_SECURITY_SETTINGS: Record<string, boolean> = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
};

export interface RuntimeWebPreferencesSnapshot {
  contextIsolation?: boolean;
  sandbox?: boolean;
  nodeIntegration?: boolean;
  webSecurity?: boolean;
  allowRunningInsecureContent?: boolean;
  webviewTag?: boolean;
  devTools?: boolean;
}

export interface RuntimeGuardsSnapshot {
  willNavigate: boolean;
  willRedirect: boolean;
  windowOpen: boolean;
  willAttachWebview: boolean;
  permissionRequest: boolean;
  permissionCheck: boolean;
  csp: boolean;
  devToolsDisabledInPackaged: boolean;
}

export interface FuseWireSnapshot {
  readable: boolean;
  fuseFilePath?: string;
  runAsNodeDisabled?: boolean;
  nodeOptionsDisabled?: boolean;
  inspectArgsDisabled?: boolean;
  asarIntegrityEnabled?: boolean;
  onlyLoadFromAsarEnabled?: boolean;
  grantFileProtocolExtraPrivilegesDisabled?: boolean;
}

export interface RuntimeSecurityState {
  isPackaged: boolean;
  appOrigin: string;
  webPreferences: RuntimeWebPreferencesSnapshot;
  guards: RuntimeGuardsSnapshot;
  fuses: FuseWireSnapshot;
}

export interface AuditCheckItem {
  id: string;
  name: string;
  description: string;
  status: boolean;
  applicable: boolean;
}

export interface RuntimeSecurityReport {
  valid: boolean;
  isPackaged: boolean;
  appOrigin: string;
  checks: AuditCheckItem[];
  violations: string[];
}

export function resolveFuseBinaryPath(execPath: string): string {
  if (execPath.endsWith('.app')) {
    return resolve(
      execPath,
      'Contents',
      'Frameworks',
      'Electron Framework.framework',
      'Electron Framework'
    );
  }
  const appIdx = execPath.indexOf('.app/');
  if (appIdx !== -1) {
    const appBundle = execPath.slice(0, appIdx + 4);
    return resolve(
      appBundle,
      'Contents',
      'Frameworks',
      'Electron Framework.framework',
      'Electron Framework'
    );
  }
  return execPath;
}

/**
 * Read the Electron v1 fuse wire directly from the packaged or dev Electron binary.
 * Uses Node `fs` so `@electron/fuses` stays dev-only and out of runtime `app.asar`.
 */
export function readFuseWireStateSync(execPath: string): FuseWireSnapshot {
  const fuseFilePath = resolveFuseBinaryPath(execPath);
  if (!existsSync(fuseFilePath)) {
    return { readable: false, fuseFilePath };
  }

  let data: Buffer;
  try {
    data = readFileSync(fuseFilePath);
  } catch {
    return { readable: false, fuseFilePath };
  }

  const sentinelIndex = data.indexOf(FUSE_V1_SENTINEL);
  if (sentinelIndex === -1) {
    return { readable: false, fuseFilePath };
  }

  const wirePos = sentinelIndex + FUSE_V1_SENTINEL.length;
  const fuseVersion = data[wirePos];
  const wireLen = data[wirePos + 1] ?? 0;
  if (fuseVersion !== 1 || wireLen < 6) {
    return { readable: false, fuseFilePath };
  }

  const readDisabled = (idx: number): boolean => {
    if (idx >= wireLen) return false;
    const v = data[wirePos + 2 + idx];
    return v === 48 || v === 114; // '0' DISABLE or 'r' REMOVED
  };
  const readEnabled = (idx: number): boolean => {
    if (idx >= wireLen) return false;
    return data[wirePos + 2 + idx] === 49; // '1' ENABLE
  };

  return {
    readable: true,
    fuseFilePath,
    runAsNodeDisabled: readDisabled(0),
    nodeOptionsDisabled: readDisabled(2),
    inspectArgsDisabled: readDisabled(3),
    asarIntegrityEnabled: readEnabled(4),
    onlyLoadFromAsarEnabled: readEnabled(5),
    grantFileProtocolExtraPrivilegesDisabled: wireLen > 7 ? readDisabled(7) : false,
  };
}

/**
 * Validate constructor webPreferences before BrowserWindow creation.
 */
export function validateSecuritySettings(options: BrowserWindowConstructorOptions): {
  valid: boolean;
  violations: string[];
} {
  const violations: string[] = [];
  const wp = options.webPreferences;

  if (wp?.contextIsolation !== true) {
    violations.push('contextIsolation must be true');
  }
  if (wp?.sandbox !== true) {
    violations.push('sandbox must be true');
  }
  if (wp?.nodeIntegration !== false) {
    violations.push('nodeIntegration must be false');
  }
  if (wp?.webSecurity !== true) {
    violations.push('webSecurity must be true');
  }
  if (wp?.allowRunningInsecureContent === true) {
    violations.push('allowRunningInsecureContent must be false');
  }
  if (wp?.webviewTag === true) {
    violations.push('webviewTag must be false');
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}

/**
 * Evaluate live runtime Electron security state accurately (never hardcoded true).
 */
export function evaluateRuntimeSecurity(state: RuntimeSecurityState): RuntimeSecurityReport {
  const { webPreferences: wp, guards, fuses, isPackaged, appOrigin } = state;

  const fusesOk =
    Boolean(fuses.readable) &&
    Boolean(fuses.runAsNodeDisabled) &&
    Boolean(fuses.nodeOptionsDisabled) &&
    Boolean(fuses.inspectArgsDisabled) &&
    Boolean(fuses.asarIntegrityEnabled) &&
    Boolean(fuses.onlyLoadFromAsarEnabled) &&
    Boolean(fuses.grantFileProtocolExtraPrivilegesDisabled);

  const checks: AuditCheckItem[] = [
    {
      id: 'context-isolation',
      name: 'Context Isolation',
      description: 'Renderer process cannot access Node.js or preload scopes',
      status: wp.contextIsolation === true,
      applicable: true,
    },
    {
      id: 'sandbox',
      name: 'Sandbox Mode',
      description: 'Renderer process runs in OS sandbox with bundled preload',
      status: wp.sandbox === true,
      applicable: true,
    },
    {
      id: 'node-integration',
      name: 'Node Integration Disabled',
      description: 'Renderer does not have require() or Node access',
      status: wp.nodeIntegration === false,
      applicable: true,
    },
    {
      id: 'web-security',
      name: 'Web Security & Hardened WebPreferences',
      description: 'webSecurity enabled; insecure content & webviews disabled',
      status:
        wp.webSecurity === true &&
        wp.allowRunningInsecureContent !== true &&
        wp.webviewTag !== true,
      applicable: true,
    },
    {
      id: 'navigation-and-windows',
      name: 'Navigation, Redirect, Window Open & Webview Guards',
      description: 'Off-origin navigation/redirects, window.open, and webviews blocked',
      status:
        guards.willNavigate && guards.willRedirect && guards.windowOpen && guards.willAttachWebview,
      applicable: true,
    },
    {
      id: 'permissions-denied',
      name: 'Permission Handlers',
      description: 'All permission requests and checks denied by default',
      status: guards.permissionRequest && guards.permissionCheck,
      applicable: true,
    },
    {
      id: 'renderer-csp',
      name: 'Renderer CSP',
      description: 'Strict Content-Security-Policy enforced via response headers',
      status: guards.csp,
      applicable: true,
    },
    {
      id: 'dev-tools',
      name: 'DevTools Guard',
      description: isPackaged
        ? 'DevTools disabled and IPC rejected in packaged build'
        : 'DevTools permitted only in unpacked dev session',
      status: isPackaged ? guards.devToolsDisabledInPackaged && wp.devTools === false : true,
      applicable: true,
    },
    {
      id: 'electron-fuses',
      name: 'Electron Fuses',
      description: isPackaged
        ? 'Packaged binary fuses lock down RunAsNode, NODE_OPTIONS, inspect, ASAR integrity & file:// privileges'
        : 'Skipped in unpacked dev build (verified on packaged binary)',
      status: isPackaged ? fusesOk : true,
      applicable: isPackaged,
    },
  ];

  const violations = checks
    .filter((c) => c.applicable && !c.status)
    .map((c) => `${c.name}: failed (${c.description})`);

  return {
    valid: violations.length === 0,
    isPackaged,
    appOrigin,
    checks,
    violations,
  };
}

/**
 * Format a human-readable Electron security report from actual runtime state.
 */
export function generateSecurityReport(state?: RuntimeSecurityState): string {
  if (!state) {
    return '=== Electron Security Report ===\nRuntime state not collected yet.';
  }

  const report = evaluateRuntimeSecurity(state);
  const applicable = report.checks.filter((c) => c.applicable);
  const passedCount = applicable.filter((c) => c.status).length;

  return [
    '=== Electron Security Report ===',
    `Packaged: ${String(report.isPackaged)} | Origin: ${report.appOrigin}`,
    `Checks Passed: ${passedCount}/${applicable.length}`,
    '',
    ...report.checks.map((c) => {
      const marker = !c.applicable ? '-' : c.status ? '✓' : '✗';
      return `${marker} ${c.name}: ${c.description}`;
    }),
    '',
    `Overall Status: ${report.valid ? 'SECURE ✓' : `VIOLATIONS (${report.violations.length})`}`,
  ].join('\n');
}
