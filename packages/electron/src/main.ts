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
  utilityProcess,
  shell,
  Notification as ElectronNotification,
  dialog,
  powerSaveBlocker,
} from 'electron';
import { basename, extname, join } from 'path';
import { get as httpGet } from 'http';
import { randomBytes } from 'crypto';
import { networkInterfaces, hostname, homedir } from 'os';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
  realpathSync,
  statSync,
  existsSync,
} from 'fs';
import { pathToFileURL } from 'url';
import QRCode from 'qrcode';
import type { ServerStatusMessage, ServerInfo, AppSettings } from '@droplan/types';
import { openSafeExternalUrl } from './externalUrl';
import { isAuthorizedLocalSecretCaller } from './security';
import { syncSettingsToServer } from './settingsSync';
import {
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

/**
 * Per-app-launch local authentication secret shared with the server subprocess
 * and the main renderer window only. Rotates strictly on app restart; never logged.
 */
const LOCAL_SECRET =
  process.env['DROPLAN_LOCAL_SECRET'] && process.env['DROPLAN_LOCAL_SECRET'].length > 0
    ? process.env['DROPLAN_LOCAL_SECRET']
    : randomBytes(32).toString('hex');

function getExpectedClientFilePath(): string {
  const candidate = app.isPackaged
    ? join(process.resourcesPath, 'client', 'index.html')
    : join(__dirname, '..', '..', 'packages', 'client', 'dist', 'index.html');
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
  toastPosition: 'top-right',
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

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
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
      // sandbox:false is required so the preload's require('./security') resolves correctly.
      // Security is maintained by contextIsolation:true + nodeIntegration:false.
      sandbox: false,
      nodeIntegration: false,
      webSecurity: true,
      preload: join(__dirname, 'preload.js'),
    },
  });

  // In dev: load Vite dev server. In production: load from extraResources.
  const devUrl = process.env['VITE_DEV_SERVER_URL'];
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
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    // extraResources puts the client build at Resources/client/
    void mainWindow.loadFile(getExpectedClientFilePath());
  }

  mainWindow.on('closed', () => {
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

  async function buildServerInfo(mintQr: boolean): Promise<ServerInfo> {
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
              {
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
    };
  }

  // Server info including QR code as data URL (recomputed dynamically for Wi-Fi changes)
  ipcMain.handle('app:getServerInfo', async (): Promise<ServerInfo> => {
    return buildServerInfo(true);
  });

  // Explicit QR refresh channel for collapsible QR panel expand & 60s rotation
  ipcMain.handle('app:refreshQr', async (): Promise<ServerInfo> => {
    return buildServerInfo(true);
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

  ipcMain.handle('app:getLocalSecret', (event): string => {
    const win = mainWindow;
    const devUrl = process.env['VITE_DEV_SERVER_URL'];
    const expectedFileUrl = devUrl ? undefined : pathToFileURL(getExpectedClientFilePath()).href;
    const authorized = isAuthorizedLocalSecretCaller({
      hasMainWindow: Boolean(win),
      mainWindowDestroyed: Boolean(win?.isDestroyed()),
      senderId: event.sender?.id,
      mainWebContentsId: win?.webContents?.id,
      hasSenderFrame: Boolean(event.senderFrame),
      senderFrameEqualsMainFrame: Boolean(win && event.senderFrame === win.webContents.mainFrame),
      senderFrameUrl: event.senderFrame?.url,
      devOrigin: devUrl,
      expectedClientFileUrl: expectedFileUrl,
    });
    if (!authorized) {
      throw new Error('Unauthorized IPC caller');
    }
    return LOCAL_SECRET;
  });

  ipcMain.handle('app:openDevTools', () => {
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

  // Exempt from download-folder containment: validates explicit user-dropped Send to Phone sources are real regular files.
  ipcMain.handle(
    'app:validateDropPaths',
    (_event, rawPaths: string[]): { validPaths: string[]; rejectedNames: string[] } => {
      const validPaths: string[] = [];
      const rejectedNames: string[] = [];
      if (!Array.isArray(rawPaths)) return { validPaths, rejectedNames };

      for (const rawPath of rawPaths) {
        if (typeof rawPath !== 'string' || !rawPath) continue;
        try {
          const resolved = realpathSync(rawPath);
          const stat = statSync(resolved);
          if (stat.isFile()) {
            validPaths.push(resolved);
          } else {
            rejectedNames.push(basename(rawPath) || rawPath);
          }
        } catch {
          rejectedNames.push(basename(rawPath) || rawPath);
        }
      }
      return { validPaths, rejectedNames };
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

  ipcMain.handle('app:selectFiles', async (): Promise<string[]> => {
    if (!mainWindow) return [];
    const dialogOpts: Electron.OpenDialogOptions = {
      title: 'Select Files to Send',
      properties: ['openFile', 'multiSelections'],
    };
    const result = await (e2eNativeBridge
      ? e2eNativeBridge.showOpenDialog(mainWindow, dialogOpts)
      : dialog.showOpenDialog(mainWindow, dialogOpts));
    if (result.canceled) return [];
    return result.filePaths;
  });

  ipcMain.handle('app:readClipboard', (): string => {
    return clipboard.readText();
  });

  ipcMain.handle('app:writeClipboard', (_event, text: string): void => {
    clipboard.writeText(typeof text === 'string' ? text : '');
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
    setPowerSaveMode('sharing');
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
    };
    startup().catch((err: unknown) => {
      console.error('[electron] Startup failed:', err);
    });
  });

  app.on('before-quit', () => {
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

setupEventHandlers();

export { mainWindow };
