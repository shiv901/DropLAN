/**
 * Preload Script
 * Safe bridge between React renderer and Electron main process
 * Exposes only necessary IPC methods via contextBridge
 */

import * as electron from 'electron';
import { contextBridge, ipcRenderer } from 'electron';
import type { IpcInvokeChannels } from '@droplan/types';
import { isAllowedInvokeChannel, isAllowedSendChannel } from './security';

interface WebUtilsLike {
  getPathForFile?: (file: File) => string;
}

/** Resolve local filesystem path from a dropped File, supporting Electron 32+ webUtils and Electron <=31 File.path */
export function resolveDroppedFilePath(file: File, webUtilsOverride?: WebUtilsLike): string {
  let wu = webUtilsOverride;
  if (!wu) {
    try {
      wu = (electron as unknown as { webUtils?: WebUtilsLike }).webUtils;
    } catch {
      wu = undefined;
    }
  }
  if (wu && typeof wu.getPathForFile === 'function') {
    try {
      const p = wu.getPathForFile(file);
      if (p) return p;
    } catch {
      // Fallback to legacy File.path below
    }
  }
  const legacyPath = (file as File & { path?: unknown }).path;
  return typeof legacyPath === 'string' ? legacyPath : '';
}

// Define the API object that will be exposed to the renderer
interface ElectronAPI {
  invoke: <K extends keyof IpcInvokeChannels>(
    channel: K,
    args?: IpcInvokeChannels[K]
  ) => Promise<unknown>;
  on: (channel: string, callback: (event: unknown, data: unknown) => void) => void;
  removeListener: (channel: string, callback: (event: unknown, data: unknown) => void) => void;
  getPathForFile: (file: File) => string;
}

// Create safe wrapper functions
const safeInvoke = async <K extends keyof IpcInvokeChannels>(
  channel: K,
  args?: IpcInvokeChannels[K]
): Promise<unknown> => {
  if (!isAllowedInvokeChannel(channel)) {
    throw new Error(`IPC channel "${String(channel)}" is not allowed`);
  }
  return ipcRenderer.invoke(channel, args);
};

const safeOn = (channel: string, callback: (event: unknown, data: unknown) => void): void => {
  if (!isAllowedSendChannel(channel)) {
    throw new Error(`IPC channel "${channel}" is not allowed for listening`);
  }
  ipcRenderer.on(channel, callback);
};

const safeRemoveListener = (
  channel: string,
  callback: (event: unknown, data: unknown) => void
): void => {
  if (!isAllowedSendChannel(channel)) {
    throw new Error(`IPC channel "${channel}" is not allowed`);
  }
  ipcRenderer.removeListener(channel, callback);
};

// Create the API object
const api: ElectronAPI = {
  invoke: safeInvoke,
  on: safeOn,
  removeListener: safeRemoveListener,
  getPathForFile: (file: File) => resolveDroppedFilePath(file),
};

// Expose the API to the renderer process
try {
  contextBridge.exposeInMainWorld('electron', api);
} catch (error) {
  // eslint-disable-next-line no-console
  console.error('Failed to expose electron API:', error);
}
