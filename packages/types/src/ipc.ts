/**
 * IPC Message Types
 * Type-safe communication between Electron main process and React renderer
 */

import type { AppSettings } from './settings';

export interface PickedFileGrant {
  grantId: string;
  name: string;
  size?: number;
}

export interface PushSourceRef {
  grantId?: string;
  fileId?: string;
  name: string;
  size?: number;
}

export interface RendererApiRequest {
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  body?: unknown;
}

export interface RendererApiResponse {
  ok: boolean;
  status: number;
  data: unknown;
}

export interface RendererPushRequest {
  targetDeviceIds: string[] | 'all';
  grantIds?: string[];
  fileIds?: string[];
}

export interface RendererPushResponse {
  ok: boolean;
  pushes?: Array<{
    token: string;
    name: string;
    size: number;
    targetDeviceId: string;
    createdAt: string;
    expiresAt: string;
    downloadUrl: string;
  }>;
  error?: string;
}

export interface RendererSocketEvent {
  event: string;
  payload?: unknown;
}

/**
 * Server status - sent from main process when server starts
 */
export interface ServerStatusMessage {
  port: number;
  bindAddress: string;
  ready: boolean;
  pid?: number;
}

/**
 * All IPC channel types that can be invoked from renderer
 */
export interface IpcInvokeChannels {
  'server:status': void;
  'app:quit': void;
  'app:getVersion': void;
  'app:openDevTools': void;
  'app:getServerInfo': { mintQr?: boolean; lightBg?: boolean } | void;
  /** Mint a fresh single-use QR token and return updated server info */
  'app:refreshQr': { lightBg?: boolean } | void;
  /** Mint a single-use 90s Android pairing QR code + SPKI fingerprint */
  'app:mintAndroidPairQr': void;
  /** Restore and focus the main desktop window */
  'app:focusWindow': void;
  /** Proxy an authenticated loopback HTTP API request through the Electron main process (Zero-CORS) */
  'app:apiRequest': RendererApiRequest;
  /** Push granted picked/dropped files or received file IDs through Electron main (no raw paths in renderer) */
  'app:pushFiles': RendererPushRequest;
  /** Start/ensure the main-process renderer Socket.IO connection */
  'app:socketConnect': void;
  /** Disconnect the main-process renderer Socket.IO connection */
  'app:socketDisconnect': void;
  /** Open a received file from the download folder by file ID (prompts if dangerous executable/script type) */
  'app:openFile': string;
  /** Preview a received file from the download folder by file ID via macOS Quick Look (no execution prompt) */
  'app:previewFile': string;
  /** Open ~/Downloads/DropLAN in Finder */
  'app:openDownloadFolder': void;
  /** Show a native macOS notification */
  'app:notify': { title: string; body: string; openApproval?: boolean };
  /** Update the Dock icon badge with a count (empty string clears it) */
  'app:setDockBadge': string;
  /** Control macOS power-save assertion ('off' | 'sharing' | 'transfer') */
  'app:setPowerSave': 'off' | 'sharing' | 'transfer';
  /** Get current persisted settings */
  'app:getSettings': void;
  /** Save (partial) settings — returns the new full settings object */
  'app:saveSettings': Partial<AppSettings>;
  /** Open native folder picker — returns absolute path or null if cancelled */
  'app:selectFolder': void;
  /** Open native multi-file picker — returns selected absolute paths */
  'app:selectFiles': void;
  /** Read plain text from the system clipboard */
  'app:readClipboard': void;
  /** Write plain text to the system clipboard */
  'app:writeClipboard': string;
  /** Returns whether "Open at Login" is currently enabled */
  'app:getLoginItemEnabled': void;
  /** Open a native right-click context menu for a received file (or batch selection) using fileId */
  'app:showFileContextMenu': {
    fileId: string;
    name?: string;
    canSendToPhone?: boolean;
    selectedCount?: number;
  };
  /** Generate or fetch a small cached thumbnail data URL for an image/video fileId */
  'app:getFileThumbnail': string;
  /** Validate dropped filesystem paths from user drag-and-drop (exempt: Send to Phone source files) */
  'app:validateDropPaths': string[];
  /** Move a received file to macOS Trash by file ID */
  'app:trashFile': string;
  /** Highlight a received file in macOS Finder by file ID */
  'app:showItemInFolder': string;
  /** Copy a validated received file inside the download folder to the OS clipboard by file ID */
  'app:copyFile': string;
  /** Safely open an http/https external URL after main-process scheme & prompt validation */
  'app:openExternal': string;
}

/**
 * All IPC channel types that are sent from main process
 */
export interface IpcSendChannels {
  'server:status': ServerStatusMessage;
  'transfer:progress': TransferProgressMessage;
  'transfer:complete': TransferCompleteMessage;
  'error:fatal': ErrorMessage;
  'file:received': ReceivedFile;
  'notification:open-approval': { requestId?: string };
  'server:event': RendererSocketEvent;
}

/**
 * Transfer progress update
 */
export interface TransferProgressMessage {
  transferId: string;
  bytesTransferred: number;
  totalBytes: number;
  speed: number;
  eta: number;
}

/**
 * Transfer completion notification
 */
export interface TransferCompleteMessage {
  transferId: string;
  success: boolean;
  message?: string;
}

/**
 * Error notification from main process
 */
export interface ErrorMessage {
  code: string;
  message: string;
  severity: 'warning' | 'error' | 'critical';
}

/**
 * Server info — returned by app:getServerInfo IPC call
 */
export interface ServerInfo {
  port: number;
  lanUrl: string;
  qrDataUrl: string;
  qrExpiresAt?: string;
  hostname: string;
  /** Session PIN (4 or 6 digits) — displayed in Mac UI only; QR encodes single-use ?q= token */
  sessionCode: string;
  /** HTTPS listener port for paired Android apps */
  httpsPort?: number;
  /** Non-secret persistent server ID advertised over mDNS */
  serverId?: string;
  /** SPKI SHA-256 fingerprint formatted as sha256/<base64> */
  fingerprintDisplay?: string;
  /** True if TLS private key was missing on startup and had to be regenerated */
  tlsKeyLostWarning?: boolean;
  /** mDNS hostname — e.g. http://Shivs-MacBook.local:3000 */
  mdnsUrl?: string;
  /** Absolute path where received files are saved (from settings) */
  downloadFolder?: string;
}

/**
 * A file that has been received via upload
 */
export interface ReceivedFile {
  id: string;
  name: string;
  size: number;
  receivedAt: string; // ISO 8601
  /** Absolute disk path — only present in Electron context, used for Reveal in Finder */
  diskPath?: string;
  /** Originating phone device ID — only included on localhost renderer responses/events */
  deviceId?: string;
  /** Originating phone device name — only included on localhost renderer responses/events */
  deviceName?: string;
}

/**
 * Type-safe IPC invoke wrapper
 */
export type IpcInvoke = <K extends keyof IpcInvokeChannels>(
  channel: K,
  args: IpcInvokeChannels[K]
) => Promise<unknown>;

/**
 * Type-safe IPC send wrapper
 */
export type IpcSend = <K extends keyof IpcSendChannels>(
  channel: K,
  args: IpcSendChannels[K]
) => void;

/**
 * Type-safe IPC on wrapper
 */
export type IpcOn = <K extends keyof IpcSendChannels>(
  channel: K,
  listener: (event: { sender: unknown }, args: IpcSendChannels[K]) => void
) => void;
