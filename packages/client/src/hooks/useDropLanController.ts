import { useCallback, useEffect, useRef, useState } from 'react';
import { io as connectSocket, type Socket } from 'socket.io-client';
import type {
  AndroidPairQrInfo,
  AppSettings,
  ConnectedDevice,
  DeviceRemovedEvent,
  PendingApprovalRequest,
  PinChangedEvent,
  PushOfferSummary,
  PushProgressEvent,
  PushStatusEvent,
  ReceivedFile,
  ServerInfo,
  SharedMessage,
  TrustedDeviceSummary,
  UiVersion,
} from '@droplan/types';
import { MAX_MESSAGE_BYTES } from '../components/MessagesPanel';
import { useUIStore } from '../stores/uiStore';
import {
  createDeviceConnectionNotifier,
  type DeviceConnectionNotifier,
} from '../utils/connectionNotifier';
import { deleteFilesBatch, trashAndRemoveOne, type FileDeleteTarget } from '../utils/fileActions';
import { localFetch, refreshLocalSecret } from '../utils/localAuth';

function isWindowFocused(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof document.hasFocus === 'function' &&
    document.hasFocus()
  );
}

export interface OutgoingPush extends PushOfferSummary {
  status: 'waiting' | 'sending' | 'downloaded' | 'cancelled' | 'failed';
  error?: string;
  batchId?: string;
  downloadedBy?: string;
  downloadedByDeviceId?: string;
  pct?: number;
  sent?: number;
  speedBps?: number;
  updatedAt?: number;
}

export interface UploadProgress {
  uploadId: string;
  filename: string;
  pct: number;
  received: number;
  total: number;
  speedBps?: number;
  startedAt?: string;
  updatedAt?: number;
}

export interface SpeedTracker {
  samples: Array<{ t: number; bytes: number }>;
  emaSpeed: number;
  lastUiAt: number;
}

const UI_VERSION_STORAGE_KEY = 'droplan_ui_version';

export function readCachedUiVersion(): UiVersion {
  if (typeof window === 'undefined') return 'v2';
  try {
    return window.localStorage.getItem(UI_VERSION_STORAGE_KEY) === 'v1' ? 'v1' : 'v2';
  } catch {
    return 'v2';
  }
}

export function writeCachedUiVersion(ver: UiVersion): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(UI_VERSION_STORAGE_KEY, ver);
  } catch {
    /* ignore storage errors */
  }
}

export function updateSpeedTracker(tracker: SpeedTracker, bytes: number, now: number): number {
  const { samples } = tracker;
  const last = samples[samples.length - 1];
  if (last && bytes < last.bytes) {
    samples.length = 0;
    tracker.emaSpeed = 0;
  }
  samples.push({ t: now, bytes });
  while (samples.length > 2 && samples[0] && now - samples[0].t > 4000) {
    samples.shift();
  }
  const first = samples[0];
  if (samples.length < 2 || !first) return tracker.emaSpeed;
  const dt = (now - first.t) / 1000;
  if (dt < 0.8) return tracker.emaSpeed;
  const inst = Math.max(0, (bytes - first.bytes) / dt);
  tracker.emaSpeed = tracker.emaSpeed > 0 ? tracker.emaSpeed * 0.4 + inst * 0.6 : inst;
  return tracker.emaSpeed;
}

export function formatSpeed(bps?: number): string {
  if (!bps || bps < 1024) return '';
  const k = 1024;
  const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s'];
  const i = Math.max(1, Math.min(sizes.length - 1, Math.floor(Math.log(bps) / Math.log(k))));
  return `${parseFloat((bps / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

export function shortenPath(p: string): string {
  return p.startsWith('/Users/') ? p.replace(/^\/Users\/[^/]+/, '~') : p;
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

export interface DropLanController {
  serverInfo: ServerInfo | null;
  status: 'disconnected' | 'connecting' | 'connected' | 'stopped';
  socket: Socket | null;
  devices: ConnectedDevice[];
  connectedDevices: number;
  removedDeviceIds?: string[];
  pendingRequests: PendingApprovalRequest[];
  trustedDevices?: TrustedDeviceSummary[];
  tlsKeyLostWarning?: boolean;
  pairQr?: AndroidPairQrInfo | null;
  mintAndroidPairQr?: () => Promise<AndroidPairQrInfo | null>;
  clearPairQr?: () => void;
  forgetTrustedDevice?: (id: string) => Promise<void>;
  files: ReceivedFile[];
  filesLoading: boolean;
  activeUploads: UploadProgress[];
  activePushes: OutgoingPush[];
  pushHistory: OutgoingPush[];
  pickerPaths: string[] | null;
  setPickerPaths: (paths: string[] | null) => void;
  pushSending: boolean;
  activeTab: 'files' | 'messages';
  selectTab: (tab: 'files' | 'messages') => void;
  messages: SharedMessage[];
  unreadMessages: number;
  unifiedUnread: number;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  downloadFolder: string | null;
  setDownloadFolder: (folder: string | null) => void;
  uiVersion: UiVersion;
  setUiVersion: (ver: UiVersion) => void;
  errorToast: string | null;
  clearError: () => void;
  showError: (msg: string) => void;
  isStopped: boolean;
  stopSharing: () => Promise<void>;
  refreshQr: () => Promise<void>;
  clearQrImage: () => void;
  refreshServerInfo: () => Promise<void>;
  approvePendingRequest: (id: string) => Promise<void>;
  denyPendingRequest: (id: string) => Promise<void>;
  blockPendingRequest: (id: string) => Promise<void>;
  disconnectDevice: (deviceId: string) => Promise<void>;
  pushFilesToTarget: (filePaths: string[], targetDeviceId: string) => Promise<void>;
  startSendToPhone: (filePaths: string[]) => void;
  handlePickAndSend: (targetDeviceId?: string) => Promise<void>;
  cancelOrDismissPush: (push: OutgoingPush) => Promise<void>;
  cancelPushBatch: (tokens: string[]) => Promise<void>;
  sendTextMessage: (text: string, targetDeviceId: string) => Promise<boolean>;
  sendClipboardMessage: (targetDeviceId: string) => Promise<void>;
  copyMessageText: (text: string) => Promise<boolean>;
  clearAllMessages: () => Promise<void>;
  deleteFiles: (targets: FileDeleteTarget[]) => Promise<{
    total: number;
    deletedCount: number;
    deletedIds: string[];
    failed: Array<{ id: string; name: string; error: string }>;
  }>;
}

/** Pure helper computing updated unread counters for unified V2 dock badge and V1 tabs. */
export function computeUnreadAfterIncoming(params: {
  fileUnread: number;
  messageUnread: number;
  eventKind: 'file' | 'message';
  hasFocus: boolean;
  uiVersion: UiVersion;
  activeTab: 'files' | 'messages';
}): { fileUnread: number; messageUnread: number } {
  const { fileUnread, messageUnread, eventKind, hasFocus, uiVersion, activeTab } = params;
  if (uiVersion === 'v2') {
    return hasFocus
      ? { fileUnread, messageUnread: 0 }
      : { fileUnread: fileUnread + 1, messageUnread: 0 };
  }
  if (eventKind === 'file') {
    return {
      fileUnread: hasFocus ? fileUnread : fileUnread + 1,
      messageUnread,
    };
  }
  const incMsg = !hasFocus || activeTab !== 'messages' ? 1 : 0;
  return { fileUnread, messageUnread: messageUnread + incMsg };
}

export interface ReceiveCoalescerOptions {
  settleMs?: number;
  maxWindowMs?: number;
  isFocused: () => boolean;
  onFocusedFlush: (files: ReceivedFile[], deviceName?: string) => void;
  onUnfocusedFlush: (files: ReceivedFile[], deviceName?: string) => void;
}

/**
 * Coalesce rapid multi-file arrivals from the same sender within maxWindowMs (5s)
 * into a single focused toast OR a single unfocused OS notification.
 */
export function createReceiveNotifier(opts: ReceiveCoalescerOptions): {
  push: (file: ReceivedFile) => void;
  flushAll: () => void;
  clear: () => void;
} {
  const settleMs = opts.settleMs ?? 350;
  const maxWindowMs = opts.maxWindowMs ?? 5000;
  const buckets = new Map<
    string,
    {
      focused: boolean;
      deviceName?: string;
      files: ReceivedFile[];
      startedAt: number;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();

  const flushBucket = (key: string) => {
    const b = buckets.get(key);
    if (!b) return;
    if (b.timer) clearTimeout(b.timer);
    buckets.delete(key);
    if (b.focused) opts.onFocusedFlush(b.files, b.deviceName);
    else opts.onUnfocusedFlush(b.files, b.deviceName);
  };

  return {
    push(file: ReceivedFile) {
      const focused = opts.isFocused();
      const key = `${focused ? '1' : '0'}:${file.deviceId ?? 'folder'}`;
      let b = buckets.get(key);
      const now = Date.now();
      if (b && now - b.startedAt >= maxWindowMs) {
        flushBucket(key);
        b = undefined;
      }
      if (!b) {
        b = {
          focused,
          deviceName: file.deviceName,
          files: [file],
          startedAt: now,
          timer: null,
        };
        buckets.set(key, b);
      } else {
        b.files.push(file);
        if (!b.deviceName && file.deviceName) b.deviceName = file.deviceName;
      }
      if (b.timer) clearTimeout(b.timer);
      const remainingWindow = Math.max(10, maxWindowMs - (now - b.startedAt));
      b.timer = setTimeout(() => flushBucket(key), Math.min(settleMs, remainingWindow));
    },
    flushAll() {
      for (const key of Array.from(buckets.keys())) flushBucket(key);
    },
    clear() {
      for (const b of buckets.values()) {
        if (b.timer) clearTimeout(b.timer);
      }
      buckets.clear();
    },
  };
}

const MAX_PUSH_HISTORY = 200;

function pruneAndCapPushHistory(items: OutgoingPush[], now = Date.now()): OutgoingPush[] {
  return items
    .filter((p) => {
      if (p.status !== 'waiting') return true;
      const exp = Date.parse(p.expiresAt);
      return Number.isNaN(exp) || exp > now;
    })
    .slice(0, MAX_PUSH_HISTORY);
}

/** Shared DropLAN desktop controller — preserves sockets, transfers & state across V1/V2 UI switches */
export function useDropLanController(): DropLanController {
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [status, setStatus] = useState<'disconnected' | 'connecting' | 'connected' | 'stopped'>(
    'connecting'
  );
  const [activeUploads, setActiveUploads] = useState<UploadProgress[]>([]);
  const [files, setFiles] = useState<ReceivedFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(true);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [removedDeviceIds, setRemovedDeviceIds] = useState<string[]>([]);
  const [pendingRequests, setPendingRequests] = useState<PendingApprovalRequest[]>([]);
  const [trustedDevices, setTrustedDevices] = useState<TrustedDeviceSummary[]>([]);
  const [tlsKeyLostWarning, setTlsKeyLostWarning] = useState(false);
  const keyLostWarnedRef = useRef(false);
  const [pairQr, setPairQr] = useState<AndroidPairQrInfo | null>(null);
  const [pushHistory, setPushHistoryState] = useState<OutgoingPush[]>([]);
  const setPushHistory = useCallback(
    (updater: OutgoingPush[] | ((prev: OutgoingPush[]) => OutgoingPush[])) => {
      setPushHistoryState((prev) =>
        pruneAndCapPushHistory(typeof updater === 'function' ? updater(prev) : updater)
      );
    },
    []
  );
  const [pickerPaths, setPickerPaths] = useState<string[] | null>(null);
  const [pushSending, setPushSending] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [activeTab, setActiveTab] = useState<'files' | 'messages'>('files');
  const [messages, setMessages] = useState<SharedMessage[]>([]);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [downloadFolder, setDownloadFolder] = useState<string | null>(null);
  const [uiVersion, setUiVersionState] = useState<UiVersion>(() => readCachedUiVersion());
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const activeTabRef = useRef<'files' | 'messages'>('files');
  activeTabRef.current = activeTab;
  const uiVersionRef = useRef<UiVersion>(uiVersion);
  uiVersionRef.current = uiVersion;
  const speedTrackersRef = useRef<Map<string, SpeedTracker>>(new Map());
  const pushSpeedTrackersRef = useRef<Map<string, SpeedTracker>>(new Map());
  const connectionNotifierRef = useRef<DeviceConnectionNotifier | null>(null);
  const pushMetaRef = useRef<
    Map<
      string,
      {
        name: string;
        status: string;
        notifiedDone?: boolean;
        deviceId?: string;
        deviceName?: string;
      }
    >
  >(new Map());
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectedDevices = devices.length;

  const setUiVersion = useCallback((ver: UiVersion) => {
    writeCachedUiVersion(ver);
    setUiVersionState(ver);
  }, []);

  const showError = useCallback((msg: string) => {
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    setErrorToast(msg);
    errorTimerRef.current = setTimeout(() => setErrorToast(null), 8000);
  }, []);

  const clearError = useCallback(() => setErrorToast(null), []);

  // Load persisted UI version + server info
  useEffect(() => {
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 30;

    void (async () => {
      void refreshLocalSecret();
      try {
        const s = (await window.electron?.invoke('app:getSettings')) as AppSettings | undefined;
        if (!cancelled && (s?.uiVersion === 'v1' || s?.uiVersion === 'v2')) {
          setUiVersion(s.uiVersion);
        }
        if (!cancelled && s?.toastPosition) {
          useUIStore.getState().setToastPosition(s.toastPosition);
        }
      } catch {
        /* ignore settings read error */
      }
    })();

    const tryConnect = async () => {
      if (cancelled) return;
      attempts++;
      try {
        const info = (await window.electron?.invoke('app:getServerInfo')) as ServerInfo | undefined;
        if (info?.port && !cancelled) {
          setServerInfo(info);
          setDownloadFolder(info.downloadFolder ?? null);
          if (info.tlsKeyLostWarning) {
            setTlsKeyLostWarning(true);
            if (!keyLostWarnedRef.current) {
              keyLostWarnedRef.current = true;
              useUIStore.getState().addToast({
                variant: 'warning',
                message: 'Pairing key was reset — paired Android apps must pair again',
                durationMs: 10000,
              });
            }
          }
          setStatus('connected');
          if (info.sessionCode) return;
        }
      } catch {
        /* IPC not ready yet */
      }

      if (cancelled) return;
      if (attempts < maxAttempts) {
        setTimeout(tryConnect, 500);
      } else {
        setStatus((prev) => (prev === 'connected' ? prev : 'disconnected'));
      }
    };

    tryConnect();

    const refreshOnWake = () => {
      void (async () => {
        try {
          const info = (await window.electron?.invoke('app:getServerInfo', {
            mintQr: uiVersionRef.current === 'v1',
          })) as ServerInfo | undefined;
          if (info?.port && !cancelled) {
            setServerInfo((prev) =>
              prev && !info.qrDataUrl && uiVersionRef.current === 'v2'
                ? { ...info, qrDataUrl: prev.qrDataUrl, qrExpiresAt: prev.qrExpiresAt }
                : info
            );
          }
        } catch {
          /* ignore */
        }
      })();
    };
    window.addEventListener('focus', refreshOnWake);
    window.addEventListener('online', refreshOnWake);

    const onOpenApproval = () => {
      void window.electron?.invoke('app:focusWindow');
    };
    window.electron?.on?.('notification:open-approval', onOpenApproval);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', refreshOnWake);
      window.removeEventListener('online', refreshOnWake);
      window.electron?.removeListener?.('notification:open-approval', onOpenApproval);
    };
  }, [setUiVersion]);

  const refreshServerInfo = useCallback(async () => {
    try {
      const info = (await window.electron?.invoke('app:getServerInfo', {
        mintQr: uiVersionRef.current === 'v1',
      })) as ServerInfo | undefined;
      if (info?.port) {
        setServerInfo(info);
        setDownloadFolder(info.downloadFolder ?? null);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const refreshQr = useCallback(async () => {
    try {
      const info = (await window.electron?.invoke('app:refreshQr', { lightBg: true })) as
        ServerInfo | undefined;
      if (info?.port) {
        setServerInfo(info);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const clearQrImage = useCallback(() => {
    setServerInfo((prev) => (prev && prev.qrDataUrl ? { ...prev, qrDataUrl: '' } : prev));
  }, []);

  // Keep server's mobile UI version synced when dev server or settings updates
  useEffect(() => {
    if (!serverInfo?.port) return;
    void localFetch(`http://127.0.0.1:${serverInfo.port}/api/admin/set-ui-version`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uiVersion }),
    }).catch(() => {});
  }, [serverInfo?.port, uiVersion]);

  // Socket.IO connection
  useEffect(() => {
    if (!serverInfo?.port) return;

    let cancelled = false;
    const connectionNotifier = createDeviceConnectionNotifier({
      onNotice: (notice) => {
        if (!cancelled && isWindowFocused()) {
          useUIStore.getState().addToast(notice);
        }
      },
    });
    connectionNotifierRef.current = connectionNotifier;

    const sock = connectSocket(`http://127.0.0.1:${serverInfo.port}`, {
      forceNew: true,
      reconnectionAttempts: Infinity,
      reconnectionDelayMax: 5000,
      transports: ['websocket', 'polling'],
      query: { type: 'renderer' },
      auth: (cb) => {
        void refreshLocalSecret().then((token) => {
          if (!cancelled) cb({ token });
        });
      },
    });
    const handleReconnect = () => {
      if (!cancelled) void refreshLocalSecret();
    };
    sock.io.on('reconnect', handleReconnect);

    sock.on('upload:progress', (data: UploadProgress) => {
      const now = Date.now();
      let tracker = speedTrackersRef.current.get(data.uploadId);
      if (!tracker) {
        tracker = { samples: [], emaSpeed: 0, lastUiAt: 0 };
        speedTrackersRef.current.set(data.uploadId, tracker);
      }

      const speedBps = updateSpeedTracker(tracker, data.received, now);
      const isTerminal = data.pct >= 100;
      if (!isTerminal && tracker.lastUiAt > 0 && now - tracker.lastUiAt < 1000) {
        return;
      }
      tracker.lastUiAt = now;

      const entry: UploadProgress = { ...data, speedBps, updatedAt: now };
      setActiveUploads((prev) => {
        const existing = prev.find((u) => u.uploadId === data.uploadId);
        if (!existing) {
          return [...prev, { ...entry, startedAt: new Date(now).toISOString() }];
        }
        return prev.map((u) =>
          u.uploadId === data.uploadId
            ? { ...entry, startedAt: existing.startedAt ?? new Date(now).toISOString() }
            : u
        );
      });
      if (isTerminal) {
        speedTrackersRef.current.delete(data.uploadId);
        setTimeout(() => {
          setActiveUploads((prev) => prev.filter((u) => u.uploadId !== data.uploadId));
        }, 2000);
      }
    });

    const revealSingleReceived = (file: ReceivedFile) => {
      if (file.id) {
        void window.electron?.invoke('app:showItemInFolder', file.id);
        return;
      }
      void window.electron?.invoke('app:openDownloadFolder');
    };

    const receiveNotifier = createReceiveNotifier({
      settleMs: 350,
      maxWindowMs: 5000,
      isFocused: isWindowFocused,
      onFocusedFlush: (batch, deviceName) => {
        if (batch.length === 1 && batch[0]) {
          const file = batch[0];
          useUIStore.getState().addToast({
            variant: 'success',
            title: 'File received',
            detail: deviceName ? `From ${deviceName} · ${file.name}` : file.name,
            action: window.electron
              ? {
                  label: 'Reveal in Finder',
                  icon: 'reveal',
                  onClick: () => void revealSingleReceived(file),
                }
              : undefined,
          });
          return;
        }
        useUIStore.getState().addToast({
          variant: 'success',
          title: `${batch.length} files received`,
          detail: deviceName ? `From ${deviceName}` : 'Saved to DropLAN folder',
          action: window.electron
            ? {
                label: 'Open folder',
                icon: 'folder',
                onClick: () => void window.electron?.invoke('app:openDownloadFolder'),
              }
            : undefined,
        });
      },
      onUnfocusedFlush: (batch, deviceName) => {
        if (!window.electron) return;
        const fromSuffix = deviceName ? ` from ${deviceName}` : '';
        const body =
          batch.length === 1 && batch[0]
            ? `Received ${batch[0].name}${fromSuffix}`
            : `Received ${batch.length} files${fromSuffix}`;
        void (window.electron.invoke as (ch: string, arg: unknown) => Promise<unknown>)(
          'app:notify',
          { title: 'DropLAN', body }
        );
      },
    });

    sock.on('file:received', (file: ReceivedFile) => {
      setFiles((prev) => [file, ...prev.filter((f) => f.id !== file.id)]);
      if (!isWindowFocused()) {
        setUnreadCount((n) => n + 1);
      }
      receiveNotifier.push(file);
    });

    sock.on('file:removed', ({ id }: { id: string }) => {
      setFiles((prev) => prev.filter((f) => f.id !== id));
    });

    sock.on('files:reset', ({ files: nextFiles }: { files?: ReceivedFile[] }) => {
      setFiles(nextFiles ?? []);
    });

    void localFetch(`http://127.0.0.1:${serverInfo.port}/api/files`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { files?: ReceivedFile[] } | null) => {
        if (d?.files) setFiles(d.files);
      })
      .catch(() => {})
      .finally(() => setFilesLoading(false));

    sock.on(
      'server:connections',
      ({ devices: nextDevices }: { count: number; devices?: ConnectedDevice[] }) => {
        if (cancelled || !Array.isArray(nextDevices)) return;
        connectionNotifier.update(nextDevices);
        setDevices(nextDevices);
        if (nextDevices.length > 0) {
          const onlineIds = new Set(nextDevices.map((d) => d.id));
          setRemovedDeviceIds((prev) =>
            prev.some((id) => onlineIds.has(id)) ? prev.filter((id) => !onlineIds.has(id)) : prev
          );
        }
      }
    );

    sock.on('push:progress', (data: PushProgressEvent) => {
      const now = Date.now();
      let tracker = pushSpeedTrackersRef.current.get(data.token);
      if (!tracker) {
        tracker = { samples: [], emaSpeed: 0, lastUiAt: 0 };
        pushSpeedTrackersRef.current.set(data.token, tracker);
      }

      const speedBps = updateSpeedTracker(tracker, data.sent, now);
      const isTerminal = data.pct >= 100;
      if (!isTerminal && tracker.lastUiAt > 0 && now - tracker.lastUiAt < 1000) {
        return;
      }
      tracker.lastUiAt = now;

      const meta = pushMetaRef.current.get(data.token);
      pushMetaRef.current.set(data.token, {
        name: data.name,
        status: isTerminal ? 'downloaded' : 'sending',
        notifiedDone: meta?.notifiedDone,
      });

      setPushHistory((prev) =>
        prev.map((p) =>
          p.token === data.token
            ? {
                ...p,
                status: isTerminal ? 'downloaded' : 'sending',
                pct: data.pct,
                sent: data.sent,
                speedBps,
                downloadedBy: data.deviceName ?? p.downloadedBy,
                downloadedByDeviceId: data.deviceId ?? p.downloadedByDeviceId,
                updatedAt: now,
              }
            : p
        )
      );

      if (isTerminal) {
        pushSpeedTrackersRef.current.delete(data.token);
      }
    });

    sock.on(
      'push:status',
      ({ token, status: nextStatus, deviceId, deviceName }: PushStatusEvent) => {
        pushSpeedTrackersRef.current.delete(token);
        const meta = pushMetaRef.current.get(token);
        const pushName = meta?.name ?? 'File';
        if (nextStatus === 'downloaded') {
          if (!meta?.notifiedDone && isWindowFocused()) {
            useUIStore.getState().addToast({
              variant: 'success',
              message: `Sent ${pushName} to ${deviceName ?? 'phone'}`,
            });
          }
          pushMetaRef.current.set(token, {
            name: pushName,
            status: 'downloaded',
            notifiedDone: true,
            deviceId,
            deviceName,
          });
        } else {
          if (meta?.status === 'sending' && isWindowFocused()) {
            useUIStore.getState().addToast({
              variant: 'warning',
              message: `Send failed or paused: ${pushName}`,
            });
          }
          pushMetaRef.current.set(token, {
            name: pushName,
            status: 'waiting',
            notifiedDone: false,
          });
        }
        setPushHistory((prev) =>
          prev.map((p) => {
            if (p.token !== token) return p;
            if (nextStatus === 'downloaded') {
              return {
                ...p,
                status: 'downloaded',
                pct: 100,
                sent: p.size,
                speedBps: undefined,
                downloadedBy: deviceName ?? p.downloadedBy,
                downloadedByDeviceId: deviceId ?? p.downloadedByDeviceId,
              };
            }
            return {
              ...p,
              status: 'waiting',
              pct: undefined,
              sent: undefined,
              speedBps: undefined,
            };
          })
        );
      }
    );

    void localFetch(`http://127.0.0.1:${serverInfo.port}/api/devices`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { devices?: ConnectedDevice[] } | null) => {
        if (!cancelled && d?.devices) {
          connectionNotifier.seed(d.devices);
          setDevices(d.devices);
        }
      })
      .catch(() => {});

    void localFetch(`http://127.0.0.1:${serverInfo.port}/api/devices/pending`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { pending?: PendingApprovalRequest[] } | null) => {
        if (!cancelled && Array.isArray(d?.pending)) {
          setPendingRequests(d.pending);
        }
      })
      .catch(() => {});

    void localFetch(`http://127.0.0.1:${serverInfo.port}/api/devices/trusted`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { devices?: TrustedDeviceSummary[] } | null) => {
        if (!cancelled && Array.isArray(d?.devices)) {
          setTrustedDevices(d.devices);
        }
      })
      .catch(() => {});

    sock.on('devices:trusted', ({ devices: nextTrusted }: { devices?: TrustedDeviceSummary[] }) => {
      if (!cancelled && Array.isArray(nextTrusted)) {
        setTrustedDevices(nextTrusted);
      }
    });

    sock.on('device:removed', ({ deviceId }: DeviceRemovedEvent) => {
      if (cancelled || !deviceId) return;
      connectionNotifier.markIntentionalDisconnect(deviceId, true);
      setRemovedDeviceIds((prev) => (prev.includes(deviceId) ? prev : [...prev, deviceId]));
    });

    sock.on('device:pending', (req: PendingApprovalRequest) => {
      setPendingRequests((prev) => (prev.some((p) => p.id === req.id) ? prev : [...prev, req]));
      if (!isWindowFocused()) {
        const title =
          req.kind === 'android_pair'
            ? 'DropLAN — Android app wants to pair'
            : 'DropLAN — New device wants to connect';
        void (window.electron?.invoke as (ch: string, arg: unknown) => Promise<unknown>)(
          'app:notify',
          {
            title,
            body: `${req.deviceName} (${req.sourceIp})`,
            openApproval: true,
          }
        );
      }
    });

    sock.on('device:pending:resolved', ({ id, status }: { id: string; status?: string }) => {
      setPendingRequests((prev) => prev.filter((p) => p.id !== id));
      if (status === 'approved') {
        setPairQr((prev) => (prev ? null : prev));
      }
    });

    sock.on('session:pin-changed', (evt?: PinChangedEvent) => {
      void refreshServerInfo();
      if (evt?.reason === 'brute_force') {
        useUIStore.getState().addToast({
          variant: 'warning',
          message: 'PIN changed after repeated wrong attempts',
          durationMs: 7000,
        });
        void (window.electron?.invoke as (ch: string, arg: unknown) => Promise<unknown>)(
          'app:notify',
          {
            title: 'DropLAN Security',
            body: 'PIN changed after repeated wrong attempts',
          }
        );
      }
    });

    void localFetch(`http://127.0.0.1:${serverInfo.port}/api/pushes`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { pushes?: PushOfferSummary[] } | null) => {
        if (d?.pushes) {
          for (const p of d.pushes) {
            pushMetaRef.current.set(p.token, { name: p.name, status: 'waiting' });
          }
          setPushHistory(d.pushes.map((p) => ({ ...p, status: 'waiting' })));
        }
      })
      .catch(() => {});

    void localFetch(`http://127.0.0.1:${serverInfo.port}/api/messages`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { messages?: SharedMessage[] } | null) => {
        if (d?.messages) setMessages(d.messages);
      })
      .catch(() => {});

    sock.on('message:received', (msg: SharedMessage) => {
      setMessages((prev) =>
        prev.some((m) => m.id === msg.id) ? prev : [msg, ...prev].slice(0, 100)
      );
      if (msg.sender === 'phone') {
        const focused = isWindowFocused();
        if (uiVersionRef.current === 'v2') {
          if (!focused) {
            setUnreadCount((n) => n + 1);
            void window.electron?.invoke('app:notify', {
              title: `Received text from ${msg.deviceName}`,
              body: msg.text.length > 120 ? `${msg.text.slice(0, 120)}…` : msg.text,
            });
          } else {
            const snippet = msg.text.length > 48 ? `${msg.text.slice(0, 48)}…` : msg.text;
            useUIStore.getState().addToast({
              variant: 'info',
              message: `${msg.deviceName}: ${snippet}`,
            });
          }
        } else {
          if (!focused || activeTabRef.current !== 'messages') {
            setUnreadMessages((n) => n + 1);
          }
          if (!focused) {
            void window.electron?.invoke('app:notify', {
              title: `Message from ${msg.deviceName}`,
              body: msg.text.length > 120 ? `${msg.text.slice(0, 120)}…` : msg.text,
            });
          }
        }
      }
    });

    sock.on('messages:cleared', () => {
      setMessages([]);
      setUnreadMessages(0);
    });

    sock.on('server:stopping', () => {
      setStatus('stopped');
    });

    sock.on('upload:error', ({ message, uploadId }: { message: string; uploadId?: string }) => {
      if (uploadId) {
        speedTrackersRef.current.delete(uploadId);
        setActiveUploads((prev) => prev.filter((u) => u.uploadId !== uploadId));
      }
      showError(message);
    });

    setSocket(sock);
    return () => {
      cancelled = true;
      sock.io.off('reconnect', handleReconnect);
      receiveNotifier.clear();
      connectionNotifier.clear();
      if (connectionNotifierRef.current === connectionNotifier) {
        connectionNotifierRef.current = null;
      }
      sock.disconnect();
      setSocket(null);
    };
  }, [serverInfo?.port, showError, refreshServerInfo]);

  const stopSharing = useCallback(async () => {
    if (!serverInfo?.port) return;
    try {
      await localFetch(`http://127.0.0.1:${serverInfo.port}/api/shutdown`, { method: 'POST' });
    } catch {
      setStatus('stopped');
    }
  }, [serverInfo?.port]);

  const approvePendingRequest = useCallback(
    async (id: string) => {
      if (!serverInfo?.port) return;
      const res = await localFetch(
        `http://127.0.0.1:${serverInfo.port}/api/devices/${encodeURIComponent(id)}/approve`,
        { method: 'POST' }
      ).catch(() => null);
      setPendingRequests((prev) => prev.filter((p) => p.id !== id));
      if (res?.ok) {
        useUIStore.getState().addToast({ variant: 'success', message: 'Device approved' });
      }
    },
    [serverInfo?.port]
  );

  const denyPendingRequest = useCallback(
    async (id: string) => {
      if (!serverInfo?.port) return;
      await localFetch(
        `http://127.0.0.1:${serverInfo.port}/api/devices/${encodeURIComponent(id)}/deny`,
        { method: 'POST' }
      ).catch(() => null);
      setPendingRequests((prev) => prev.filter((p) => p.id !== id));
    },
    [serverInfo?.port]
  );

  const blockPendingRequest = useCallback(
    async (id: string) => {
      if (!serverInfo?.port) return;
      const res = await localFetch(
        `http://127.0.0.1:${serverInfo.port}/api/devices/${encodeURIComponent(id)}/block`,
        { method: 'POST' }
      ).catch(() => null);
      setPendingRequests((prev) => prev.filter((p) => p.id !== id));
      if (res?.ok) {
        useUIStore
          .getState()
          .addToast({ variant: 'info', message: 'Device blocked for this session' });
      }
    },
    [serverInfo?.port]
  );

  const disconnectDevice = useCallback(
    async (deviceId: string) => {
      if (!serverInfo?.port) return;
      connectionNotifierRef.current?.markIntentionalDisconnect(deviceId, false);
      await localFetch(
        `http://127.0.0.1:${serverInfo.port}/api/devices/${encodeURIComponent(deviceId)}/disconnect`,
        { method: 'POST' }
      ).catch(() => null);
    },
    [serverInfo?.port]
  );

  const isStopped = status === 'stopped';

  const pushFilesToTarget = useCallback(
    async (filePaths: string[], targetDeviceId: string) => {
      if (!serverInfo?.port || filePaths.length === 0) return;
      setPushSending(true);
      const batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      try {
        const res = await localFetch(`http://127.0.0.1:${serverInfo.port}/api/push`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePaths, targetDeviceId }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          pushes?: PushOfferSummary[];
          error?: string;
        };
        if (!res.ok) {
          const msg = data.error ?? 'Failed to send file to phone';
          useUIStore.getState().addToast({ variant: 'error', message: msg });
          const nowIso = new Date().toISOString();
          const failedEntries: OutgoingPush[] = filePaths.map((p, idx) => ({
            token: `failed-${Date.now()}-${idx}`,
            name: p.split(/[/\\]/).pop() || p,
            size: 0,
            targetDeviceId,
            createdAt: nowIso,
            expiresAt: nowIso,
            downloadUrl: '',
            status: 'failed',
            error: msg,
            batchId,
          }));
          setPushHistory((prev) => [...failedEntries, ...prev]);
          return;
        }
        const created = (data.pushes ?? []).map((p) => {
          const existingMeta = pushMetaRef.current.get(p.token);
          if (existingMeta?.status === 'downloaded') {
            pushMetaRef.current.set(p.token, { ...existingMeta, name: p.name });
            return {
              ...p,
              status: 'downloaded' as const,
              pct: 100,
              sent: p.size,
              downloadedBy: existingMeta.deviceName,
              downloadedByDeviceId: existingMeta.deviceId,
              batchId,
            };
          }
          pushMetaRef.current.set(p.token, { name: p.name, status: 'waiting' });
          return { ...p, status: 'waiting' as const, batchId };
        });
        setPushHistory((prev) => [...created, ...prev]);
        setPickerPaths(null);
      } catch {
        useUIStore.getState().addToast({
          variant: 'error',
          message: 'Failed to reach server while sending file',
        });
        const nowIso = new Date().toISOString();
        const failedEntries: OutgoingPush[] = filePaths.map((p, idx) => ({
          token: `failed-${Date.now()}-${idx}`,
          name: p.split(/[/\\]/).pop() || p,
          size: 0,
          targetDeviceId,
          createdAt: nowIso,
          expiresAt: nowIso,
          downloadUrl: '',
          status: 'failed',
          error: 'Failed to reach server while sending file',
          batchId,
        }));
        setPushHistory((prev) => [...failedEntries, ...prev]);
      } finally {
        setPushSending(false);
      }
    },
    [serverInfo?.port]
  );

  const startSendToPhone = useCallback(
    (filePaths: string[]) => {
      if (filePaths.length === 0) return;
      if (devices.length === 0) {
        showError('Connect a phone first to send files');
        return;
      }
      if (devices.length === 1 && devices[0]) {
        void pushFilesToTarget(filePaths, devices[0].id);
        return;
      }
      setPickerPaths(filePaths);
    },
    [devices, pushFilesToTarget, showError]
  );

  const handlePickAndSend = useCallback(
    async (targetDeviceId?: string) => {
      if (devices.length === 0) {
        if (uiVersionRef.current === 'v2') {
          useUIStore.getState().addToast({ variant: 'warning', message: 'No phones connected' });
        } else {
          showError('Connect a phone first to send files');
        }
        return;
      }
      const paths = (await window.electron?.invoke('app:selectFiles')) as string[] | undefined;
      if (paths && paths.length > 0) {
        if (targetDeviceId) {
          void pushFilesToTarget(paths, targetDeviceId);
        } else {
          startSendToPhone(paths);
        }
      }
    },
    [devices.length, pushFilesToTarget, showError, startSendToPhone]
  );

  const cancelOrDismissPush = useCallback(
    async (push: OutgoingPush) => {
      pushSpeedTrackersRef.current.delete(push.token);
      pushMetaRef.current.delete(push.token);
      if (push.status === 'downloaded' || push.status === 'cancelled' || push.status === 'failed') {
        setPushHistory((prev) => prev.filter((p) => p.token !== push.token));
        return;
      }
      setPushHistory((prev) =>
        prev.map((p) =>
          p.token === push.token ? { ...p, status: 'cancelled', speedBps: undefined } : p
        )
      );
      if (serverInfo?.port) {
        await localFetch(`http://127.0.0.1:${serverInfo.port}/api/push/${push.token}`, {
          method: 'DELETE',
        }).catch(() => {});
        useUIStore.getState().addToast({
          variant: 'info',
          message: `Cancelled sending ${push.name}`,
        });
      }
    },
    [serverInfo?.port]
  );

  const cancelPushBatch = useCallback(
    async (tokens: string[]) => {
      if (tokens.length === 0) return;
      const tokenSet = new Set(tokens);
      for (const t of tokens) {
        pushSpeedTrackersRef.current.delete(t);
        pushMetaRef.current.delete(t);
      }
      setPushHistory((prev) =>
        prev.map((p) =>
          tokenSet.has(p.token) && (p.status === 'waiting' || p.status === 'sending')
            ? { ...p, status: 'cancelled', speedBps: undefined }
            : p
        )
      );
      if (serverInfo?.port) {
        await Promise.all(
          tokens.map((token) =>
            localFetch(`http://127.0.0.1:${serverInfo.port}/api/push/${token}`, {
              method: 'DELETE',
            }).catch(() => {})
          )
        );
        useUIStore.getState().addToast({
          variant: 'info',
          message:
            tokens.length === 1 ? 'Cancelled transfer' : `Cancelled sending ${tokens.length} files`,
        });
      }
    },
    [serverInfo?.port]
  );

  const deleteFiles = useCallback(
    async (targets: FileDeleteTarget[]) => {
      if (!serverInfo?.port || targets.length === 0) {
        return { total: 0, deletedCount: 0, deletedIds: [], failed: [] };
      }
      const baseUrl = `http://127.0.0.1:${serverInfo.port}`;
      const res = await deleteFilesBatch(targets, (t) => trashAndRemoveOne(baseUrl, t));
      const deletedSet = new Set(res.deletedIds);
      if (deletedSet.size > 0) {
        setFiles((prev) => prev.filter((f) => !deletedSet.has(f.id)));
      }
      return {
        total: res.total,
        deletedCount: res.deletedIds.length,
        deletedIds: res.deletedIds,
        failed: res.failed,
      };
    },
    [serverInfo?.port]
  );

  const selectTab = useCallback((tab: 'files' | 'messages') => {
    setActiveTab(tab);
    if (tab === 'messages') setUnreadMessages(0);
  }, []);

  const sendTextMessage = useCallback(
    async (text: string, targetDeviceId: string): Promise<boolean> => {
      if (!serverInfo?.port) return false;
      const id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        const res = await localFetch(`http://127.0.0.1:${serverInfo.port}/api/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, text, targetDeviceId }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          message?: SharedMessage;
          error?: string;
        };
        if (!res.ok) {
          const friendly =
            res.status === 409
              ? 'No phones connected'
              : res.status === 404
                ? 'That device went offline'
                : (data.error ?? 'Failed to send message');
          if (uiVersionRef.current === 'v2') {
            useUIStore.getState().addToast({
              variant: res.status === 409 || res.status === 404 ? 'warning' : 'error',
              message: friendly,
            });
          } else {
            showError(friendly);
          }
          return false;
        }
        const sent = data.message;
        if (sent) {
          setMessages((prev) =>
            prev.some((m) => m.id === sent.id) ? prev : [sent, ...prev].slice(0, 100)
          );
        }
        return true;
      } catch {
        if (uiVersionRef.current === 'v2') {
          useUIStore.getState().addToast({
            variant: 'error',
            message: 'Failed to reach server while sending message',
          });
        } else {
          showError('Failed to reach server while sending message');
        }
        return false;
      }
    },
    [serverInfo?.port, showError]
  );

  const sendClipboardMessage = useCallback(
    async (targetDeviceId: string) => {
      const reportClipError = (msg: string) => {
        if (uiVersionRef.current === 'v2') {
          useUIStore.getState().addToast({ variant: 'warning', message: msg });
        } else {
          showError(msg);
        }
      };
      try {
        const clip = window.electron
          ? ((await window.electron.invoke('app:readClipboard')) as string)
          : await navigator.clipboard.readText();
        if (!clip || !clip.trim()) {
          reportClipError('Clipboard is empty');
          return;
        }
        if (new TextEncoder().encode(clip).length > MAX_MESSAGE_BYTES) {
          reportClipError('Clipboard text exceeds 64 KB limit');
          return;
        }
        await sendTextMessage(clip, targetDeviceId);
      } catch {
        reportClipError('Unable to read clipboard');
      }
    },
    [sendTextMessage, showError]
  );

  const copyMessageText = useCallback(async (text: string): Promise<boolean> => {
    try {
      if (window.electron) {
        await window.electron.invoke('app:writeClipboard', text);
        useUIStore.getState().addToast({
          variant: 'success',
          message: 'Copied to clipboard',
          durationMs: 2500,
        });
        return true;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        useUIStore.getState().addToast({
          variant: 'success',
          message: 'Copied to clipboard',
          durationMs: 2500,
        });
        return true;
      }
      return false;
    } catch {
      useUIStore.getState().addToast({ variant: 'error', message: 'Failed to copy to clipboard' });
      return false;
    }
  }, []);

  const mintAndroidPairQr = useCallback(async (): Promise<AndroidPairQrInfo | null> => {
    try {
      const qr = (await window.electron?.invoke('app:mintAndroidPairQr')) as
        AndroidPairQrInfo | undefined;
      if (qr) {
        setPairQr(qr);
        return qr;
      }
      return null;
    } catch (err) {
      useUIStore.getState().addToast({
        variant: 'error',
        message: err instanceof Error ? err.message : 'Failed to generate pairing QR',
      });
      return null;
    }
  }, []);

  const clearPairQr = useCallback(() => setPairQr(null), []);

  const forgetTrustedDevice = useCallback(
    async (id: string) => {
      if (!serverInfo?.port) return;
      try {
        const res = await localFetch(
          `http://127.0.0.1:${serverInfo.port}/api/devices/trusted/${encodeURIComponent(id)}`,
          { method: 'DELETE' }
        );
        if (res.ok) {
          connectionNotifierRef.current?.markIntentionalDisconnect(id, true);
          setRemovedDeviceIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
          setTrustedDevices((prev) => prev.filter((d) => d.id !== id));
          useUIStore.getState().addToast({
            variant: 'info',
            message: 'Android device forgotten',
          });
        } else {
          useUIStore.getState().addToast({
            variant: 'error',
            message: 'Failed to forget Android device',
          });
        }
      } catch {
        useUIStore.getState().addToast({
          variant: 'error',
          message: 'Failed to forget Android device',
        });
      }
    },
    [serverInfo?.port]
  );

  const clearAllMessages = useCallback(async () => {
    if (!serverInfo?.port) return;
    await localFetch(`http://127.0.0.1:${serverInfo.port}/api/messages`, {
      method: 'DELETE',
    }).catch(() => {});
    setMessages([]);
    setUnreadMessages(0);
  }, [serverInfo?.port]);

  useEffect(() => {
    const handleFocus = () => {
      setUnreadCount(0);
      if (uiVersionRef.current === 'v2' || activeTabRef.current === 'messages') {
        setUnreadMessages(0);
      }
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, []);

  const unifiedUnread = uiVersion === 'v2' ? unreadCount : unreadCount + unreadMessages;

  useEffect(() => {
    if (window.electron) {
      void (window.electron.invoke as (ch: string, arg: unknown) => Promise<unknown>)(
        'app:setDockBadge',
        unifiedUnread > 0 ? String(unifiedUnread) : ''
      );
    }
  }, [unifiedUnread]);

  const activePushes = pushHistory.filter(
    (p) => p.status === 'waiting' || p.status === 'sending' || p.status === 'downloaded'
  );
  const hasActivePush = activePushes.some((p) => p.status === 'sending');
  useEffect(() => {
    if (!window.electron) return;
    const mode =
      status === 'stopped'
        ? 'off'
        : activeUploads.length > 0 || hasActivePush
          ? 'transfer'
          : 'sharing';
    void window.electron.invoke('app:setPowerSave', mode);
  }, [status, activeUploads.length, hasActivePush]);

  useEffect(() => {
    if (activeUploads.length === 0) return;
    const timer = setInterval(() => {
      const cutoff = Date.now() - 60_000;
      setActiveUploads((prev) => prev.filter((u) => (u.updatedAt ?? Date.now()) > cutoff));
    }, 15_000);
    return () => clearInterval(timer);
  }, [activeUploads.length]);

  return {
    serverInfo,
    status,
    socket,
    devices,
    connectedDevices,
    removedDeviceIds,
    pendingRequests,
    trustedDevices,
    tlsKeyLostWarning,
    pairQr,
    mintAndroidPairQr,
    clearPairQr,
    forgetTrustedDevice,
    files,
    filesLoading,
    activeUploads,
    activePushes,
    pushHistory,
    pickerPaths,
    setPickerPaths,
    pushSending,
    activeTab,
    selectTab,
    messages,
    unreadMessages,
    unifiedUnread,
    settingsOpen,
    setSettingsOpen,
    downloadFolder,
    setDownloadFolder,
    uiVersion,
    setUiVersion,
    errorToast,
    clearError,
    showError,
    isStopped,
    stopSharing,
    refreshQr,
    clearQrImage,
    refreshServerInfo,
    approvePendingRequest,
    denyPendingRequest,
    blockPendingRequest,
    disconnectDevice,
    pushFilesToTarget,
    startSendToPhone,
    handlePickAndSend,
    cancelOrDismissPush,
    cancelPushBatch,
    sendTextMessage,
    sendClipboardMessage,
    copyMessageText,
    clearAllMessages,
    deleteFiles,
  };
}
