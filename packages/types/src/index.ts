/**
 * @droplan/types - Shared TypeScript type definitions
 * Exports all IPC messages, configurations, and domain types
 */

export * from './ipc';
export * from './config';
export * from './settings';
export * from './safety';

// Domain types
export interface Transfer {
  transferId: string;
  fileName: string;
  fileSize: number;
  bytesTransferred: number;
  startedAt: Date;
  completedAt?: Date;
  status: 'pending' | 'uploading' | 'paused' | 'completed' | 'failed' | 'cancelled';
}

export interface File {
  id: string;
  name: string;
  path: string;
  size: number;
  mimeType: string;
  checksum?: string;
}

export interface Session {
  id: string;
  token: string;
  ipAddress: string;
  userAgent?: string;
  createdAt: Date;
  expiresAt: Date;
  isValid: boolean;
}

export type ClientTransportType = 'browser' | 'android';

export interface ConnectedDevice {
  id: string;
  socketId: string;
  connectedAt: string;
  name: string;
  clientType?: ClientTransportType;
}

export interface PendingApprovalRequest {
  id: string;
  deviceId: string;
  deviceName: string;
  sourceIp: string;
  createdAt: string;
  expiresAt: string;
  kind?: 'browser' | 'android_pair';
}

export interface TrustedDeviceSummary {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string;
  connected: boolean;
}

export interface AndroidPairQrInfo {
  pairUrl: string;
  qrDataUrl: string;
  expiresAt: string;
  fingerprintDisplay: string;
  httpsPort: number;
  host: string;
  serverId: string;
}

export interface PinChangedEvent {
  reason: 'brute_force' | 'settings';
}

export interface SessionExpiredEvent {
  reason: 'disconnected' | 'blocked' | 'expired' | 'forgotten';
  message?: string;
}

export interface PushOfferSummary {
  token: string;
  name: string;
  size: number;
  targetDeviceId: string;
  createdAt: string;
  expiresAt: string;
  downloadUrl: string;
}

export interface PushStatusEvent {
  token: string;
  status: 'waiting' | 'downloaded';
  deviceId?: string;
  deviceName?: string;
}

export interface PushProgressEvent {
  token: string;
  name: string;
  pct: number;
  sent: number;
  total: number;
  deviceId?: string;
  deviceName?: string;
}

export interface DeviceRemovedEvent {
  deviceId: string;
  reason: 'forgotten' | 'replaced';
}

export const MAX_MESSAGE_BYTES = 64 * 1024;

export interface SharedMessage {
  id: string;
  text: string;
  sender: 'mac' | 'phone';
  deviceId: string;
  deviceName: string;
  targetDeviceId: string;
  createdAt: string;
}

export interface SendMessagePayload {
  id?: string;
  text: string;
  targetDeviceId?: string;
}

export type ActivityItemStatus = 'sending' | 'done' | 'failed' | 'waiting' | 'cancelled';

export interface ActivityProgress {
  pct: number;
  speedBps?: number;
  etaSec?: number;
  sentBytes?: number;
  totalBytes?: number;
}

export interface ActivityItem {
  id: string;
  kind: 'file' | 'text';
  direction: 'received' | 'sent';
  name?: string;
  text?: string;
  size?: number;
  deviceId?: string;
  deviceName?: string;
  timestamp: string;
  status: ActivityItemStatus;
  error?: string;
  progress?: ActivityProgress;
  /** Source record reference (file id, message id, push token, upload id) */
  sourceId: string;
  sourceType: 'file' | 'message' | 'push' | 'upload';
  batchId?: string;
  diskPath?: string;
  downloadedBy?: string;
  fileRecord?: import('./ipc').ReceivedFile;
}

export type TransferItemStatus = ActivityItemStatus;
export type TransferProgress = ActivityProgress;
export type TransferItem = ActivityItem;

/**
 * Generic IPC message wrapper
 */
export interface IPCMessage<T = unknown> {
  type: string;
  data: T;
}
