/**
 * Electron IPC Security Layer
 * Validates and sanitizes all IPC communication
 */

import type { IpcInvokeChannels, IpcSendChannels } from '@droplan/types';

/**
 * Allowed IPC invoke channels
 */
const ALLOWED_INVOKE_CHANNELS: Set<keyof IpcInvokeChannels> = new Set([
  'server:status',
  'app:quit',
  'app:getVersion',
  'app:openDevTools',
  'app:getServerInfo',
  'app:refreshQr',
  'app:mintAndroidPairQr',
  'app:focusWindow',
  'app:apiRequest',
  'app:pushFiles',
  'app:socketConnect',
  'app:socketDisconnect',
  'app:openFile',
  'app:previewFile',
  'app:openDownloadFolder',
  'app:notify',
  'app:setDockBadge',
  'app:setPowerSave',
  'app:getSettings',
  'app:saveSettings',
  'app:selectFolder',
  'app:selectFiles',
  'app:readClipboard',
  'app:writeClipboard',
  'app:getLoginItemEnabled',
  'app:showFileContextMenu',
  'app:getFileThumbnail',
  'app:validateDropPaths',
  'app:trashFile',
  'app:showItemInFolder',
  'app:copyFile',
  'app:openExternal',
]);

/**
 * Allowed IPC send channels
 */
const ALLOWED_SEND_CHANNELS: Set<keyof IpcSendChannels> = new Set([
  'server:status',
  'transfer:progress',
  'transfer:complete',
  'error:fatal',
  'file:received',
  'notification:open-approval',
  'server:event',
]);

/**
 * Validate if a channel is allowed for invocation
 */
export function isAllowedInvokeChannel(channel: unknown): channel is keyof IpcInvokeChannels {
  return (
    typeof channel === 'string' && ALLOWED_INVOKE_CHANNELS.has(channel as keyof IpcInvokeChannels)
  );
}

/**
 * Validate if a channel is allowed for listening
 */
export function isAllowedSendChannel(channel: unknown): channel is keyof IpcSendChannels {
  return typeof channel === 'string' && ALLOWED_SEND_CHANNELS.has(channel as keyof IpcSendChannels);
}

/**
 * Get all allowed channels for debugging
 */
export function getAllowedChannels(): {
  invoke: string[];
  send: string[];
} {
  return {
    invoke: Array.from(ALLOWED_INVOKE_CHANNELS),
    send: Array.from(ALLOWED_SEND_CHANNELS),
  };
}

export interface LocalSecretCallerCheck {
  hasMainWindow: boolean;
  mainWindowDestroyed: boolean;
  senderId: number | undefined;
  mainWebContentsId: number | undefined;
  hasSenderFrame: boolean;
  senderFrameEqualsMainFrame: boolean;
  senderFrameUrl: string | undefined;
  devOrigin?: string;
  expectedAppUrl?: string;
}

/**
 * Authorize callers of `app:getLocalSecret`:
 * restricts access exclusively to the main window's active main frame at the app's own URL.
 * Rejects child windows, subframes/iframes, file://, and unexpected origins or paths.
 */
export function isAuthorizedLocalSecretCaller(input: LocalSecretCallerCheck): boolean {
  if (!input.hasMainWindow || input.mainWindowDestroyed) {
    return false;
  }
  if (input.senderId === undefined || input.senderId !== input.mainWebContentsId) {
    return false;
  }
  if (!input.hasSenderFrame || !input.senderFrameEqualsMainFrame || !input.senderFrameUrl) {
    return false;
  }

  let frameUrl: URL;
  try {
    frameUrl = new URL(input.senderFrameUrl);
  } catch {
    return false;
  }

  if (input.devOrigin) {
    try {
      const expectedDev = new URL(input.devOrigin);
      return (
        (frameUrl.protocol === 'http:' || frameUrl.protocol === 'https:') &&
        frameUrl.origin.toLowerCase() === expectedDev.origin.toLowerCase()
      );
    } catch {
      return false;
    }
  }

  if (input.expectedAppUrl) {
    try {
      const expectedApp = new URL(input.expectedAppUrl);
      return (
        expectedApp.protocol === 'app:' &&
        frameUrl.protocol === 'app:' &&
        frameUrl.hostname.toLowerCase() === expectedApp.hostname.toLowerCase() &&
        frameUrl.pathname === expectedApp.pathname &&
        frameUrl.search === '' &&
        frameUrl.hash === ''
      );
    } catch {
      return false;
    }
  }

  return false;
}
