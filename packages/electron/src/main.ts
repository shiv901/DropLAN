/**
 * Electron Main Process
 * Manages application lifecycle, QR generation, and IPC
 *
 * Architecture: The Express server runs as a separate process (packages/server).
 * Electron discovers its port and exposes server info to the React UI via IPC.
 */

import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  session,
  utilityProcess,
  shell,
  Notification as ElectronNotification,
  dialog,
  powerSaveBlocker,
} from 'electron';
import { extname, join } from 'path';
import { execFile } from 'child_process';
import { get as httpGet } from 'http';
import { randomBytes } from 'crypto';
import { networkInterfaces, hostname, homedir } from 'os';
import { readFileSync, writeFileSync, mkdirSync, chmodSync, realpathSync, existsSync } from 'fs';
import QRCode from 'qrcode';
import type {
  AndroidPairQrInfo,
  AppSettings,
  PickedFileGrant,
  RendererApiRequest,
  RendererPushRequest,
  ServerInfo,
  ServerStatusMessage,
} from '@droplan/types';
import { openSafeExternalUrl } from './externalUrl';
import { isAuthorizedLocalSecretCaller } from './security';
import { syncSettingsToServer } from './settingsSync';
import { issueMainPathGrants } from './pathGrants';
import { createMainTransport } from './mainTransport';
import {
  evaluateRuntimeSecurity,
  readFuseWireStateSync,
  validateSecuritySettings,
  type RuntimeGuardsSnapshot,
  type RuntimeSecurityReport,
} from './audit';
import {
  APP_ENTRY_URL,
  APP_ORIGIN,
  APP_PROTOCOL_SCHEME,
  buildRendererCsp,
  canOpenDevTools,
  isAllowedNavigationUrl,
  resolveAppProtocolAsset,
} from './hardening';
import {
  copyValidatedFileById,
  openValidatedFileById,
  previewValidatedFileById,
  resolveAndValidateDownloadFile,
  showValidatedFileInFolderById,
  trashValidatedFileById,
  type FileIpcDeps,
} from './fileIpc';

let mainWindow: BrowserWindow | null = null;
let powerSaveId: number | null = null;
let powerSaveMode: 'off' | 'sharing' | 'transfer' = 'off';
let shutdownMainTransport: (() => void) | null = null;

interface E2ENativeBridge {
  openPath: (targetPath: string) => Promise<string>;
  previewFile: (filePath: string, displayName: string) => void;
  showItemInFolder: (filePath: string) => void;
  openExternal: (url: string) => Promise<void>;
  showOpenDialog: (
    win: BrowserWindow,
    options: Electron.OpenDialogOptions
  ) => Promise<Electron.OpenDialogReturnValue>;
  showMessageBox: (
    win: BrowserWindow,
    options: Electron.MessageBoxOptions
  ) => Promise<Electron.MessageBoxReturnValue>;
  setWindowSize: (width: number, height: number) => void;
  quitApp: () => void;
  getLastWebPreferences: () => Record<string, unknown> | undefined;
  getSecurityReport: () => RuntimeSecurityReport;
}

const runtimeGuards: RuntimeGuardsSnapshot = {
  willNavigate: false,
  willRedirect: false,
  windowOpen: false,
  willAttachWebview: false,
  permissionRequest: false,
  permissionCheck: false,
  csp: false,
  devToolsDisabledInPackaged: false,
};

let lastAppliedWebPreferences: Record<string, unknown> | undefined;

function readLiveWebPreferences(
  wc: Electron.WebContents | undefined
): Record<string, unknown> | undefined {
  const withInternal = wc as
    (Electron.WebContents & { getLastWebPreferences?: () => Record<string, unknown> }) | undefined;
  if (withInternal && typeof withInternal.getLastWebPreferences === 'function') {
    return withInternal.getLastWebPreferences();
  }
  return lastAppliedWebPreferences;
}

function collectRuntimeSecurityReport(): RuntimeSecurityReport {
  const devUrl = process.env['VITE_DEV_SERVER_URL'];
  const wp = readLiveWebPreferences(mainWindow?.webContents);
  return evaluateRuntimeSecurity({
    isPackaged: app.isPackaged,
    appOrigin: devUrl ? new URL(devUrl).origin : APP_ORIGIN,
    webPreferences: {
      contextIsolation: wp?.['contextIsolation'] as boolean | undefined,
      sandbox: wp?.['sandbox'] as boolean | undefined,
      nodeIntegration: wp?.['nodeIntegration'] as boolean | undefined,
      webSecurity: wp?.['webSecurity'] as boolean | undefined,
      allowRunningInsecureContent: wp?.['allowRunningInsecureContent'] as boolean | undefined,
      webviewTag: wp?.['webviewTag'] as boolean | undefined,
      devTools: wp?.['devTools'] as boolean | undefined,
    },
    guards: {
      ...runtimeGuards,
      devToolsDisabledInPackaged: app.isPackaged ? !canOpenDevTools(app.isPackaged) : true,
    },
    fuses: readFuseWireStateSync(process.execPath),
  });
}

const e2eNativeBridge: E2ENativeBridge | null = process.env['DROPLAN_USER_DATA']
  ? {
      openPath: (targetPath) => shell.openPath(targetPath),
      previewFile: (filePath, displayName) => mainWindow?.previewFile?.(filePath, displayName),
      showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
      openExternal: (url) => shell.openExternal(url),
      showOpenDialog: (win, options) => dialog.showOpenDialog(win, options),
      showMessageBox: (win, options) => dialog.showMessageBox(win, options),
      setWindowSize: (width, height) => mainWindow?.setSize(width, height),
      quitApp: () => app.quit(),
      getLastWebPreferences: () => readLiveWebPreferences(mainWindow?.webContents),
      getSecurityReport: () => collectRuntimeSecurityReport(),
    }
  : null;

if (e2eNativeBridge) {
  (globalThis as Record<string, unknown>)['__droplanE2E'] = e2eNativeBridge;
}

function setPowerSaveMode(mode: 'off' | 'sharing' | 'transfer'): void {
  if (mode === powerSaveMode) return;
  if (powerSaveId !== null && powerSaveBlocker.isStarted(powerSaveId)) {
    powerSaveBlocker.stop(powerSaveId);
  }
  powerSaveId = null;
  powerSaveMode = mode;
  if (mode === 'sharing') {
    powerSaveId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (mode === 'transfer') {
    powerSaveId = powerSaveBlocker.start('prevent-display-sleep');
  }
}

/** Port where the Express server is running (set via env or default 3000) */
const SERVER_PORT = parseInt(process.env['SERVER_PORT'] ?? '3000', 10);
/** Port where the native Android HTTPS listener runs (set via env or default 3443) */
const HTTPS_PORT = parseInt(process.env['HTTPS_PORT'] ?? '3443', 10);

/**
 * Per-app-launch local authentication secret shared with the server subprocess
 * and the main renderer window only. Rotates strictly on app restart; never logged.
 */
const LOCAL_SECRET =
  process.env['DROPLAN_LOCAL_SECRET'] && process.env['DROPLAN_LOCAL_SECRET'].length > 0
    ? process.env['DROPLAN_LOCAL_SECRET']
    : randomBytes(32).toString('hex');

function getExpectedClientDistDir(): string {
  const candidate = app.isPackaged
    ? join(process.resourcesPath, 'client')
    : join(__dirname, '..', '..', 'packages', 'client', 'dist');
  try {
    return existsSync(candidate) ? realpathSync(candidate) : candidate;
  } catch {
    return candidate;
  }
}

/* ------------------------------------------------------------------ */
/*  Settings persistence                                                 */
/* ------------------------------------------------------------------ */

const DEFAULT_SETTINGS: AppSettings = {
  downloadFolder: join(homedir(), 'Downloads', 'DropLAN'),
  launchAtLogin: false,
  pinLength: 6,
  requireApproval: true,
  uiVersion: 'v2',
  toastPosition: 'bottom-right',
};

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json');
}

function tightenSettingsPermissions(): void {
  try {
    const dir = app.getPath('userData');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const file = settingsPath();
    if (existsSync(file)) {
      chmodSync(file, 0o600);
    }
  } catch {
    // Ignore permission errors on filesystems without POSIX modes
  }
}

function loadSettings(): AppSettings {
  tightenSettingsPermissions();
  try {
    const raw = readFileSync(settingsPath(), 'utf-8');
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      pinLength: parsed.pinLength === 4 ? 4 : 6,
      requireApproval: parsed.requireApproval !== false,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadSettings();
  const next: AppSettings = { ...current, ...patch };
  try {
    const dir = app.getPath('userData');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const file = settingsPath();
    writeFileSync(file, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
    chmodSync(file, 0o600);
  } catch (err) {
    console.error('[electron] Failed to save settings:', err);
  }
  return next;
}

/* ------------------------------------------------------------------ */
/*  LAN IP detection                                                    */
/* ------------------------------------------------------------------ */

/**
 * Find the first non-loopback IPv4 address — what other devices use to reach this machine
 */
function getLanIp(): string {
  const nets = networkInterfaces();
  for (const ifaces of Object.values(nets)) {
    if (!ifaces) continue;
    for (const iface of ifaces) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

/* ------------------------------------------------------------------ */
/*  Vite readiness check (dev mode only)                                */
/* ------------------------------------------------------------------ */

/**
 * Poll a URL until it responds successfully.
 * Uses Node's built-in http module (always available in Electron main process),
 * not global fetch which may be unavailable or behave differently.
 */
async function waitForUrl(url: string, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await new Promise<boolean>((resolve) => {
      const req = httpGet(url, (res) => {
        res.resume();
        resolve((res.statusCode ?? 500) < 500);
      });
      req.on('error', () => resolve(false));
      req.setTimeout(1500, () => {
        req.destroy();
        resolve(false);
      });
    });
    if (ready) return true;
    await new Promise<void>((resolve) => setTimeout(resolve, 300));
  }
  return false;
}

/** Fetch the session PIN from the local server, retrying until the server is ready */
async function fetchSessionCode(): Promise<string> {
  const maxAttempts = 5; // quick per-call probe; QRPanel polls until sessionCode is non-empty

  const tryOnce = (): Promise<string> =>
    new Promise((resolve) => {
      // Use 127.0.0.1 explicitly — 'localhost' on macOS resolves to ::1 (IPv6)
      // but the server binds to 0.0.0.0 (IPv4 only), causing ECONNREFUSED.
      const req = httpGet(
        `http://127.0.0.1:${SERVER_PORT}/api/session-code`,
        { headers: { 'x-droplan-token': LOCAL_SECRET } },
        (res) => {
          let data = '';
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data) as { code?: string };
              resolve(/^\d{4,6}$/.test(parsed.code ?? '') ? (parsed.code as string) : '');
            } catch {
              resolve('');
            }
          });
        }
      );
      req.on('error', () => resolve(''));
      req.setTimeout(800, () => {
        req.destroy();
        resolve('');
      });
    });

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const code = await tryOnce();
    if (code) return code;
    await new Promise<void>((r) => setTimeout(r, 300));
  }

  return '';
}

/* ------------------------------------------------------------------ */
/*  Window                                                              */
/* ------------------------------------------------------------------ */

function configureSessionHardening(devUrl?: string): void {
  if (!devUrl) {
    const clientDistRoot = getExpectedClientDistDir();
    protocol.handle(APP_PROTOCOL_SCHEME, (request) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405 });
      }
      const resolved = resolveAppProtocolAsset(request.url, clientDistRoot);
      if (!resolved.ok) {
        return new Response(resolved.status === 403 ? 'Forbidden' : 'Not Found', {
          status: resolved.status,
        });
      }
      const body =
        request.method === 'HEAD' ? null : new Uint8Array(readFileSync(resolved.filePath));
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': resolved.contentType,
          'Cache-Control': 'no-store',
        },
      });
    });
  }

  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  runtimeGuards.permissionRequest = true;

  session.defaultSession.setPermissionCheckHandler(() => false);
  runtimeGuards.permissionCheck = true;

  let devOrigin: string | undefined;
  if (devUrl) {
    try {
      devOrigin = new URL(devUrl).origin;
    } catch {
      devOrigin = undefined;
    }
  }
  const rendererOriginPrefix = `${devOrigin ?? APP_ORIGIN}/`;
  const cspHeader = buildRendererCsp({
    serverPort: SERVER_PORT,
    devOrigin,
    allowInlineStyle: Boolean(devOrigin),
  });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (
      !details.url.startsWith(rendererOriginPrefix) &&
      details.url !== (devOrigin ?? APP_ORIGIN)
    ) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    const headers: Record<string, string | string[]> = { ...(details.responseHeaders ?? {}) };
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'content-security-policy') {
        delete headers[key];
      }
    }
    headers['Content-Security-Policy'] = [cspHeader];
    callback({ responseHeaders: headers });
  });
  runtimeGuards.csp = true;
}

function installPackagedAppMenu(): void {
  if (!app.isPackaged) return;
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow(): Promise<void> {
  const devUrl = process.env['VITE_DEV_SERVER_URL'];
  const windowOptions: Electron.BrowserWindowConstructorOptions = {
    width: 1100,
    height: 720,
    minWidth: 800,
    minHeight: 580,
    titleBarStyle: 'hiddenInset',
    // Position macOS traffic lights so they sit neatly in the 48px titlebar
    // and don't overlap the header content (which has 80px left padding).
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      devTools: canOpenDevTools(app.isPackaged),
      preload: join(__dirname, 'preload.js'),
    },
  };
  const precheck = validateSecuritySettings(windowOptions);
  if (!precheck.valid) {
    throw new Error(`Unsafe BrowserWindow configuration: ${precheck.violations.join('; ')}`);
  }
  lastAppliedWebPreferences = windowOptions.webPreferences as Record<string, unknown>;

  mainWindow = new BrowserWindow(windowOptions);

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  runtimeGuards.windowOpen = true;

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedNavigationUrl(targetUrl, { devUrl })) {
      event.preventDefault();
    }
  });
  runtimeGuards.willNavigate = true;

  mainWindow.webContents.on('will-redirect', (event, targetUrl) => {
    if (!isAllowedNavigationUrl(targetUrl, { devUrl })) {
      event.preventDefault();
    }
  });
  runtimeGuards.willRedirect = true;

  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  runtimeGuards.willAttachWebview = true;

  // In dev: load Vite dev server. In production / E2E: load custom app://droplan protocol.
  if (devUrl) {
    let retries = 0;
    mainWindow.webContents.on('did-fail-load', (_e, errorCode, _desc, validatedURL) => {
      if (errorCode === -3 || !mainWindow || retries >= 30) return; // -3 = ERR_ABORTED
      if (validatedURL === devUrl || validatedURL.startsWith(devUrl)) {
        retries++;
        setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            void mainWindow.loadURL(devUrl);
          }
        }, 500);
      }
    });
    await waitForUrl(devUrl);
    void mainWindow.loadURL(devUrl);
    if (canOpenDevTools(app.isPackaged)) {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    void mainWindow.loadURL(APP_ENTRY_URL);
  }

  mainWindow.on('closed', () => {
    shutdownMainTransport?.();
    mainWindow = null;
  });
}

/* ------------------------------------------------------------------ */
/*  IPC handlers                                                        */
/* ------------------------------------------------------------------ */

function setupIpcHandlers(): void {
  // Legacy: server status
  ipcMain.handle('server:status', async (): Promise<ServerStatusMessage> => {
    return {
      port: SERVER_PORT,
      bindAddress: '0.0.0.0',
      ready: true,
      pid: process.pid,
    };
  });

  let devSettingsSynced = false;

  async function ensureServerSettingsSynced(settings: AppSettings): Promise<void> {
    const targetPinLength: 4 | 6 = settings.pinLength === 4 ? 4 : 6;
    let needsSync = Boolean(process.env['VITE_DEV_SERVER_URL']) && !devSettingsSynced;
    if (!needsSync) {
      try {
        const cfgRes = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/auth/config`);
        if (cfgRes.ok) {
          const cfg = (await cfgRes.json()) as { pinLength?: number };
          if (cfg.pinLength !== targetPinLength) {
            needsSync = true;
          }
        }
      } catch {
        // Server not ready yet
      }
    }
    if (!needsSync) return;
    const ok = await syncSettingsToServer(settings, {
      serverPort: SERVER_PORT,
      localSecret: LOCAL_SECRET,
    });
    if (ok) {
      devSettingsSynced = true;
    }
  }

  async function buildServerInfo(mintQr: boolean, lightBg = false): Promise<ServerInfo> {
    const settings = loadSettings();
    await ensureServerSettingsSynced(settings);
    const currentLanUrl = `http://${getLanIp()}:${SERVER_PORT}`;
    const sessionCode = await fetchSessionCode();
    let qrDataUrl = '';
    let qrExpiresAt: string | undefined;

    // Mint single-use ?q= token via local-secret-gated server route; never embed PIN in URL
    if (sessionCode && mintQr) {
      try {
        const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/admin/qr`, {
          method: 'POST',
          headers: { 'x-droplan-token': LOCAL_SECRET },
        });
        if (res.ok) {
          const data = (await res.json()) as { token?: string; expiresAt?: string };
          if (data.token) {
            qrExpiresAt = data.expiresAt;
            qrDataUrl = await QRCode.toDataURL(
              `${currentLanUrl}/?q=${encodeURIComponent(data.token)}`,
              lightBg
                ? {
                    width: 240,
                    margin: 2,
                    color: { dark: '#11111a', light: '#ffffff' },
                  }
                : {
                    width: 200,
                    margin: 2,
                    color: { dark: '#ffffff', light: '#00000000' },
                  }
            );
          }
        }
      } catch {
        // Server may not be ready yet
      }
    }
    let androidInfo: {
      httpsPort?: number;
      serverId?: string;
      fingerprintDisplay?: string;
      tlsKeyLostWarning?: boolean;
    } = {};
    try {
      const aRes = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/admin/android/info`, {
        headers: { 'x-droplan-token': LOCAL_SECRET },
      });
      if (aRes.ok) {
        androidInfo = (await aRes.json()) as typeof androidInfo;
      }
    } catch {
      // Server may not be ready yet
    }
    const mdnsUrl = `http://${hostname()}.local:${SERVER_PORT}`;
    return {
      port: SERVER_PORT,
      lanUrl: currentLanUrl, // clean URL shown in sidebar (never includes token or PIN)
      qrDataUrl,
      ...(qrExpiresAt ? { qrExpiresAt } : {}),
      hostname: hostname(),
      sessionCode,
      mdnsUrl,
      downloadFolder: settings.downloadFolder,
      ...(typeof androidInfo.httpsPort === 'number' ? { httpsPort: androidInfo.httpsPort } : {}),
      ...(androidInfo.serverId ? { serverId: androidInfo.serverId } : {}),
      ...(androidInfo.fingerprintDisplay
        ? { fingerprintDisplay: androidInfo.fingerprintDisplay }
        : {}),
      ...(typeof androidInfo.tlsKeyLostWarning === 'boolean'
        ? { tlsKeyLostWarning: androidInfo.tlsKeyLostWarning }
        : {}),
    };
  }

  // Server info including QR code as data URL (only mints a ?q= token when requested or in V1 mode)
  ipcMain.handle(
    'app:getServerInfo',
    async (_event, args?: { mintQr?: boolean; lightBg?: boolean }): Promise<ServerInfo> => {
      const settings = loadSettings();
      const shouldMint =
        typeof args?.mintQr === 'boolean' ? args.mintQr : settings.uiVersion === 'v1';
      return buildServerInfo(shouldMint, Boolean(args?.lightBg));
    }
  );

  // Explicit QR refresh channel for V2 "Connect a phone" Browser tab (lightBg) & rotation
  ipcMain.handle(
    'app:refreshQr',
    async (_event, args?: { lightBg?: boolean }): Promise<ServerInfo> => {
      return buildServerInfo(true, Boolean(args?.lightBg));
    }
  );

  // Mint single-use 90s Android pairing QR (droplan://pair?... with SPKI base64url fingerprint)
  ipcMain.handle('app:mintAndroidPairQr', async (): Promise<AndroidPairQrInfo> => {
    const res = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/admin/android/pair-qr`, {
      method: 'POST',
      headers: { 'x-droplan-token': LOCAL_SECRET },
    });
    const data = (await res.json().catch(() => ({}))) as {
      token?: string;
      expiresAt?: string;
      httpsPort?: number;
      serverId?: string;
      fingerprintDisplay?: string;
      fingerprintBase64Url?: string;
      error?: string;
    };
    if (
      !res.ok ||
      !data.token ||
      !data.expiresAt ||
      typeof data.httpsPort !== 'number' ||
      !data.serverId ||
      !data.fingerprintDisplay ||
      !data.fingerprintBase64Url
    ) {
      throw new Error(data.error ?? 'Failed to mint Android pairing QR');
    }

    const host = getLanIp();
    const pairUrl =
      `droplan://pair?host=${encodeURIComponent(host)}` +
      `&port=${encodeURIComponent(String(data.httpsPort))}` +
      `&fp=${encodeURIComponent(data.fingerprintBase64Url)}` +
      `&token=${encodeURIComponent(data.token)}` +
      `&name=${encodeURIComponent(hostname())}` +
      `&sid=${encodeURIComponent(data.serverId)}`;

    const qrDataUrl = await QRCode.toDataURL(pairUrl, {
      width: 260,
      margin: 2,
      color: { dark: '#11111a', light: '#ffffff' },
    });

    return {
      pairUrl,
      qrDataUrl,
      expiresAt: data.expiresAt,
      fingerprintDisplay: data.fingerprintDisplay,
      httpsPort: data.httpsPort,
      host,
      serverId: data.serverId,
    };
  });

  ipcMain.handle('app:focusWindow', (): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  ipcMain.handle('app:quit', () => {
    app.quit();
  });

  ipcMain.handle('app:getVersion', () => {
    return app.getVersion();
  });

  function assertAuthorizedMainFrame(event: Electron.IpcMainInvokeEvent): void {
    const win = mainWindow;
    const devUrl = process.env['VITE_DEV_SERVER_URL'];
    const authorized = isAuthorizedLocalSecretCaller({
      hasMainWindow: Boolean(win),
      mainWindowDestroyed: Boolean(win?.isDestroyed()),
      senderId: event.sender?.id,
      mainWebContentsId: win?.webContents?.id,
      hasSenderFrame: Boolean(event.senderFrame),
      senderFrameEqualsMainFrame: Boolean(win && event.senderFrame === win.webContents.mainFrame),
      senderFrameUrl: event.senderFrame?.url,
      devOrigin: devUrl,
      expectedAppUrl: devUrl ? undefined : APP_ENTRY_URL,
    });
    if (!authorized) {
      throw new Error('Unauthorized IPC caller');
    }
  }

  ipcMain.handle('app:openDevTools', () => {
    if (!canOpenDevTools(app.isPackaged)) {
      throw new Error('DevTools are disabled in packaged builds');
    }
    if (mainWindow?.webContents) {
      mainWindow.webContents.toggleDevTools();
    }
  });

  const THUMB_CACHE_LIMIT = 150;
  const THUMBNAIL_EXTS = new Set([
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.webp',
    '.heic',
    '.heif',
    '.bmp',
    '.tiff',
    '.mp4',
    '.mov',
    '.m4v',
    '.mkv',
    '.webm',
    '.avi',
  ]);
  const thumbnailCache = new Map<string, string>();

  const fileIpcDeps: FileIpcDeps = {
    fetchFileLocation: (fileId) =>
      new Promise((resolve) => {
        const req = httpGet(
          `http://127.0.0.1:${SERVER_PORT}/api/files/${encodeURIComponent(fileId)}/location`,
          { headers: { 'x-droplan-token': LOCAL_SECRET } },
          (res) => {
            if (res.statusCode !== 200) {
              res.resume();
              resolve(null);
              return;
            }
            let data = '';
            res.on('data', (chunk: Buffer) => {
              data += chunk.toString();
            });
            res.on('end', () => {
              try {
                resolve(JSON.parse(data) as { id?: string; diskPath?: string });
              } catch {
                resolve(null);
              }
            });
          }
        );
        req.on('error', () => resolve(null));
        req.setTimeout(1500, () => {
          req.destroy();
          resolve(null);
        });
      }),
    getDownloadFolder: () => loadSettings().downloadFolder,
    openPath: (realPath) =>
      e2eNativeBridge ? e2eNativeBridge.openPath(realPath) : shell.openPath(realPath),
    previewFile: (realPath, displayName) => {
      if (e2eNativeBridge) {
        e2eNativeBridge.previewFile(realPath, displayName);
      } else if (typeof mainWindow?.previewFile === 'function') {
        mainWindow.previewFile(realPath, displayName);
      } else {
        void shell.openPath(realPath);
      }
    },
    showItemInFolder: (realPath) => {
      if (e2eNativeBridge) e2eNativeBridge.showItemInFolder(realPath);
      else shell.showItemInFolder(realPath);
    },
    copyFile: async (realPath) => {
      if (process.platform === 'darwin') {
        await new Promise<void>((resolve, reject) => {
          execFile(
            'osascript',
            [
              '-e',
              'on run argv',
              '-e',
              'set the clipboard to (POSIX file (item 1 of argv))',
              '-e',
              'end run',
              realPath,
            ],
            (err) => (err ? reject(err) : resolve())
          );
        });
        return;
      }
      await clipboard.writeText(realPath);
    },
    trashItem: (realPath) => shell.trashItem(realPath),
    confirmDangerousOpen: async (fileName) => {
      if (!mainWindow) return false;
      const boxOpts: Electron.MessageBoxOptions = {
        type: 'warning',
        title: 'This file can run code',
        message: 'This file can run code',
        detail: `${fileName}\n\nOpening this file may run code on your Mac. Use Reveal in Finder instead to inspect it safely.`,
        buttons: ['Cancel', 'Open anyway'],
        defaultId: 0,
        cancelId: 0,
      };
      const result = await (e2eNativeBridge
        ? e2eNativeBridge.showMessageBox(mainWindow, boxOpts)
        : dialog.showMessageBox(mainWindow, boxOpts));
      return result.response === 1;
    },
  };

  // Open a received file in its default OS app (resolved by ID, prompt if dangerous)
  ipcMain.handle('app:openFile', (_event, fileId: string) =>
    openValidatedFileById(fileId, fileIpcDeps)
  );

  // Preview a received file via macOS Quick Look (resolved by ID, no execution prompt)
  ipcMain.handle('app:previewFile', (_event, fileId: string) =>
    previewValidatedFileById(fileId, fileIpcDeps)
  );

  // Highlight a specific file inside macOS Finder (resolved by ID)
  ipcMain.handle('app:showItemInFolder', (_event, fileId: string) =>
    showValidatedFileInFolderById(fileId, fileIpcDeps)
  );

  // Copy a validated received file inside the download folder to macOS clipboard (resolved by ID)
  ipcMain.handle('app:copyFile', (_event, fileId: string) =>
    copyValidatedFileById(fileId, fileIpcDeps)
  );

  ipcMain.handle(
    'app:showFileContextMenu',
    async (
      _event,
      args: { fileId: string; name?: string; canSendToPhone?: boolean; selectedCount?: number }
    ) => {
      if (!mainWindow || !args?.fileId) return null;
      const resolved = await resolveAndValidateDownloadFile(args.fileId, fileIpcDeps);
      if (!resolved.ok) return null;
      const win = mainWindow;
      const count =
        typeof args.selectedCount === 'number' && args.selectedCount > 1 ? args.selectedCount : 1;
      const canSend = Boolean(args.canSendToPhone);
      return new Promise<'send' | 'delete' | null>((resolve) => {
        let settled = false;
        const settle = (val: 'send' | 'delete' | null) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };

        const template: Electron.MenuItemConstructorOptions[] =
          count > 1
            ? [
                {
                  label: `Send ${count} Files to Phone`,
                  enabled: canSend,
                  click: () => settle('send'),
                },
                { type: 'separator' },
                {
                  label: `Move ${count} Files to Trash`,
                  click: () => settle('delete'),
                },
              ]
            : [
                {
                  label: 'Open',
                  click: () => {
                    void openValidatedFileById(resolved.id, fileIpcDeps);
                    settle(null);
                  },
                },
                {
                  label: 'Reveal in Finder',
                  click: () => {
                    fileIpcDeps.showItemInFolder(resolved.realPath);
                    settle(null);
                  },
                },
                {
                  label: 'Copy',
                  click: () => {
                    void copyValidatedFileById(resolved.id, fileIpcDeps);
                    settle(null);
                  },
                },
                ...(canSend
                  ? ([
                      { type: 'separator' },
                      {
                        label: 'Send to Phone',
                        click: () => settle('send'),
                      },
                    ] as Electron.MenuItemConstructorOptions[])
                  : []),
                { type: 'separator' },
                {
                  label: 'Move to Trash',
                  click: () => settle('delete'),
                },
              ];

        const menu = Menu.buildFromTemplate(template);

        menu.popup({
          window: win,
          callback: () => setTimeout(() => settle(null), 50),
        });
      });
    }
  );

  ipcMain.handle('app:trashFile', (_event, fileId: string) =>
    trashValidatedFileById(fileId, fileIpcDeps)
  );

  ipcMain.handle('app:getFileThumbnail', async (_event, fileId: string): Promise<string | null> => {
    const resolved = await resolveAndValidateDownloadFile(fileId, fileIpcDeps);
    if (!resolved.ok) return null;
    const ext = extname(resolved.realPath).toLowerCase();
    if (!THUMBNAIL_EXTS.has(ext)) return null;

    const cached = thumbnailCache.get(resolved.realPath);
    if (cached) return cached;

    try {
      const thumb = await nativeImage.createThumbnailFromPath(resolved.realPath, {
        width: 72,
        height: 72,
      });
      if (thumb.isEmpty()) return null;
      const dataUrl = thumb.toDataURL();
      if (thumbnailCache.size >= THUMB_CACHE_LIMIT) {
        const oldestKey = thumbnailCache.keys().next().value;
        if (oldestKey) thumbnailCache.delete(oldestKey);
      }
      thumbnailCache.set(resolved.realPath, dataUrl);
      return dataUrl;
    } catch {
      return null;
    }
  });

  const mainTransport = createMainTransport({
    getServerPort: () => SERVER_PORT,
    getLocalSecret: () => LOCAL_SECRET,
    fetchFileLocation: fileIpcDeps.fetchFileLocation,
    getDownloadFolder: fileIpcDeps.getDownloadFolder,
    emitToRenderer: (evt) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('server:event', evt);
      }
    },
  });
  shutdownMainTransport = () => mainTransport.disconnectSocket();

  ipcMain.handle('app:apiRequest', async (event, req: RendererApiRequest) => {
    assertAuthorizedMainFrame(event);
    return mainTransport.handleApiRequest(req);
  });

  ipcMain.handle('app:pushFiles', async (event, req: RendererPushRequest) => {
    assertAuthorizedMainFrame(event);
    return mainTransport.handlePushFiles(req);
  });

  ipcMain.handle('app:socketConnect', (event) => {
    assertAuthorizedMainFrame(event);
    return mainTransport.ensureSocketConnected();
  });

  ipcMain.handle('app:socketDisconnect', (event) => {
    assertAuthorizedMainFrame(event);
    mainTransport.disconnectSocket();
  });

  // Exempt from download-folder containment: validates explicit user-dropped Send to Phone sources and issues single-use opaque grants.
  ipcMain.handle(
    'app:validateDropPaths',
    (_event, rawPaths: string[]): { validFiles: PickedFileGrant[]; rejectedNames: string[] } => {
      return issueMainPathGrants(rawPaths);
    }
  );

  // Open the DropLAN downloads folder in Finder
  ipcMain.handle('app:openDownloadFolder', async (): Promise<{ ok: boolean; error?: string }> => {
    const settings = loadSettings();
    if (!existsSync(settings.downloadFolder)) {
      return { ok: false, error: 'Download folder no longer exists' };
    }
    const errMsg = await (e2eNativeBridge
      ? e2eNativeBridge.openPath(settings.downloadFolder)
      : shell.openPath(settings.downloadFolder));
    if (errMsg) {
      return { ok: false, error: errMsg };
    }
    return { ok: true };
  });

  ipcMain.handle('app:openExternal', async (_event, rawUrl: string) => {
    return openSafeExternalUrl(rawUrl, {
      openExternal: (url) =>
        e2eNativeBridge ? e2eNativeBridge.openExternal(url) : shell.openExternal(url),
      confirmUnencrypted: async (url) => {
        if (!mainWindow) return { confirmed: false, dontAskAgain: false };
        const boxOpts: Electron.MessageBoxOptions = {
          type: 'warning',
          title: 'Open unencrypted link?',
          message: 'Open unencrypted link?',
          detail: url,
          buttons: ['Open', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
          checkboxLabel: "Don't ask again this session",
          checkboxChecked: false,
        };
        const result = await (e2eNativeBridge
          ? e2eNativeBridge.showMessageBox(mainWindow, boxOpts)
          : dialog.showMessageBox(mainWindow, boxOpts));
        return {
          confirmed: result.response === 0,
          dontAskAgain: result.checkboxChecked,
        };
      },
    });
  });

  // Show a native macOS notification (called by renderer on file:received / approval)
  ipcMain.handle(
    'app:notify',
    (
      _event,
      { title, body, openApproval }: { title: string; body: string; openApproval?: boolean }
    ) => {
      if (ElectronNotification.isSupported()) {
        const notif = new ElectronNotification({ title, body, silent: false });
        if (openApproval) {
          notif.on('click', () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              if (mainWindow.isMinimized()) mainWindow.restore();
              mainWindow.show();
              mainWindow.focus();
              mainWindow.webContents.send('notification:open-approval', {});
            }
          });
        }
        notif.show();
      }
    }
  );

  // Update the Dock icon badge (file count). Empty string clears the badge.
  ipcMain.handle('app:setDockBadge', (_event, label: string) => {
    app.dock?.setBadge(label);
  });

  ipcMain.handle('app:setPowerSave', (_event, mode: 'off' | 'sharing' | 'transfer') => {
    setPowerSaveMode(mode);
  });

  // ── Settings IPC ─────────────────────────────────────────────────────────

  ipcMain.handle('app:getSettings', (): AppSettings => {
    return loadSettings();
  });

  ipcMain.handle('app:getLoginItemEnabled', (): boolean => {
    return app.getLoginItemSettings().openAtLogin;
  });

  ipcMain.handle(
    'app:saveSettings',
    async (_event, patch: Partial<AppSettings>): Promise<AppSettings> => {
      const next = saveSettings(patch);

      // Apply loginItem change immediately
      if ('launchAtLogin' in patch) {
        app.setLoginItemSettings({ openAtLogin: next.launchAtLogin });
      }

      // Apply download folder change immediately — notify the server
      if ('downloadFolder' in patch && patch.downloadFolder) {
        try {
          await fetch(`http://127.0.0.1:${SERVER_PORT}/api/admin/set-download-folder`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-droplan-token': LOCAL_SECRET,
            },
            body: JSON.stringify({ folder: patch.downloadFolder }),
          });
        } catch {
          // Server may not be running yet — folder will be picked up on next start
        }
      }

      // Apply UI version change immediately without restarting server or resetting sessions
      if ('uiVersion' in patch && patch.uiVersion) {
        try {
          await fetch(`http://127.0.0.1:${SERVER_PORT}/api/admin/set-ui-version`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-droplan-token': LOCAL_SECRET,
            },
            body: JSON.stringify({ uiVersion: patch.uiVersion }),
          });
        } catch {
          // Server may not be running yet — synced when Electron connects
        }
      }

      // Apply PIN length change immediately — rotates server PIN without disconnecting active sessions
      if ('pinLength' in patch && (patch.pinLength === 4 || patch.pinLength === 6)) {
        try {
          await fetch(`http://127.0.0.1:${SERVER_PORT}/api/admin/pin-length`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-droplan-token': LOCAL_SECRET,
            },
            body: JSON.stringify({ pinLength: next.pinLength }),
          });
        } catch {
          // Server may not be running yet — picked up on next start
        }
      }

      // Apply device approval toggle immediately
      if ('requireApproval' in patch && typeof patch.requireApproval === 'boolean') {
        try {
          await fetch(`http://127.0.0.1:${SERVER_PORT}/api/admin/require-approval`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-droplan-token': LOCAL_SECRET,
            },
            body: JSON.stringify({ requireApproval: next.requireApproval }),
          });
        } catch {
          // Server may not be running yet — synced when server starts
        }
      }

      return next;
    }
  );

  ipcMain.handle('app:selectFolder', async (): Promise<string | null> => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Download Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle('app:selectFiles', async (): Promise<PickedFileGrant[]> => {
    if (!mainWindow) return [];
    const dialogOpts: Electron.OpenDialogOptions = {
      title: 'Select Files to Send',
      properties: ['openFile', 'multiSelections'],
    };
    const result = await (e2eNativeBridge
      ? e2eNativeBridge.showOpenDialog(mainWindow, dialogOpts)
      : dialog.showOpenDialog(mainWindow, dialogOpts));
    if (result.canceled) return [];
    return issueMainPathGrants(result.filePaths).validFiles;
  });

  ipcMain.handle('app:readClipboard', async (): Promise<string> => {
    return await clipboard.readText();
  });

  ipcMain.handle('app:writeClipboard', async (_event, text: string): Promise<void> => {
    await clipboard.writeText(typeof text === 'string' ? text : '');
  });
}

/* ------------------------------------------------------------------ */
/*  Production server                                                    */
/* ------------------------------------------------------------------ */

/**
 * In production (packaged app), fork the Express server as an Electron
 * utility process. utilityProcess runs with Electron's built-in Node.js
 * and supports ESM — no external `node` binary required.
 */
async function startProductionServer(): Promise<void> {
  const serverMain = app.isPackaged
    ? join(process.resourcesPath, 'server', 'server.cjs')
    : join(__dirname, '..', 'server', 'server.cjs');

  const settings = loadSettings();

  const proc = utilityProcess.fork(serverMain, [], {
    env: {
      ...process.env,
      PORT: String(SERVER_PORT),
      HTTPS_PORT: String(HTTPS_PORT),
      DROPLAN_DATA_DIR: app.getPath('userData'),
      DOWNLOAD_FOLDER: settings.downloadFolder,
      PIN_LENGTH: String(settings.pinLength === 4 ? 4 : 6),
      REQUIRE_APPROVAL: String(settings.requireApproval !== false),
      UI_VERSION: settings.uiVersion,
      DROPLAN_APP_VERSION: app.getVersion(),
      DROPLAN_LOCAL_SECRET: LOCAL_SECRET,
    },
    stdio: 'pipe',
  });

  proc.stdout?.on('data', (d: Buffer) => process.stdout.write(d));
  proc.stderr?.on('data', (d: Buffer) => process.stderr.write(d));

  // Wait for the server to accept connections before opening the window
  await waitForUrl(`http://127.0.0.1:${SERVER_PORT}/api/health`);

  app.on('before-quit', () => {
    proc.kill();
  });
}

/* ------------------------------------------------------------------ */
/*  App lifecycle                                                        */
/* ------------------------------------------------------------------ */

function setupEventHandlers(): void {
  if (process.env['DROPLAN_USER_DATA']) {
    app.setPath('userData', process.env['DROPLAN_USER_DATA']);
  }

  app.on('ready', () => {
    if (process.platform === 'darwin' && !app.isPackaged) {
      const dockIconPath = join(__dirname, '..', '..', 'packages', 'electron', 'build', 'icon.png');
      if (existsSync(dockIconPath)) {
        const dockIcon = nativeImage.createFromPath(dockIconPath);
        if (!dockIcon.isEmpty()) {
          app.dock?.setIcon(dockIcon);
        }
      }
    }
    setPowerSaveMode('sharing');
    configureSessionHardening(process.env['VITE_DEV_SERVER_URL']);
    installPackagedAppMenu();
    setupIpcHandlers();
    const startup = async () => {
      // In production (no Vite URL), start the Express server via utilityProcess;
      // in dev mode, wait briefly for the external server and sync persisted settings before opening UI.
      if (!process.env['VITE_DEV_SERVER_URL']) {
        await startProductionServer();
      } else if (await waitForUrl(`http://127.0.0.1:${SERVER_PORT}/api/health`, 10_000)) {
        await syncSettingsToServer(loadSettings(), {
          serverPort: SERVER_PORT,
          localSecret: LOCAL_SECRET,
        });
      }
      await createWindow();
      runtimeGuards.devToolsDisabledInPackaged = app.isPackaged
        ? !canOpenDevTools(app.isPackaged)
        : true;
    };
    startup().catch((err: unknown) => {
      console.error('[electron] Startup failed:', err);
    });
  });

  app.on('before-quit', () => {
    shutdownMainTransport?.();
    setPowerSaveMode('off');
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (mainWindow === null) {
      createWindow().catch((err: unknown) => {
        console.error('[electron] Failed to recreate window:', err);
      });
    }
  });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_PROTOCOL_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

app.enableSandbox();
setupEventHandlers();

export { mainWindow };
