import { useCallback, useEffect, useRef, useState } from 'react';
import { io as connectSocket, type Socket } from 'socket.io-client';
import type {
  AppSettings,
  ConnectedDevice,
  PushOfferSummary,
  PushProgressEvent,
  PushStatusEvent,
  ServerInfo,
  SharedMessage,
  UiVersion,
} from '@droplan/types';
import { MAX_MESSAGE_BYTES } from '../components/MessagesPanel';
import { useUIStore } from '../stores/uiStore';

function isWindowFocused(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof document.hasFocus === 'function' &&
    document.hasFocus()
  );
}

export interface OutgoingPush extends PushOfferSummary {
  status: 'waiting' | 'sending' | 'downloaded';
  downloadedBy?: string;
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
  activeUploads: UploadProgress[];
  activePushes: OutgoingPush[];
  pickerPaths: string[] | null;
  setPickerPaths: (paths: string[] | null) => void;
  pushSending: boolean;
  activeTab: 'files' | 'messages';
  selectTab: (tab: 'files' | 'messages') => void;
  messages: SharedMessage[];
  unreadMessages: number;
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
  pushFilesToTarget: (filePaths: string[], targetDeviceId: string) => Promise<void>;
  startSendToPhone: (filePaths: string[]) => void;
  handlePickAndSend: () => Promise<void>;
  cancelOrDismissPush: (push: OutgoingPush) => Promise<void>;
  sendTextMessage: (text: string, targetDeviceId: string) => Promise<boolean>;
  sendClipboardMessage: (targetDeviceId: string) => Promise<void>;
  copyMessageText: (text: string) => Promise<boolean>;
  clearAllMessages: () => Promise<void>;
}

/** Shared DropLAN desktop controller — preserves sockets, transfers & state across V1/V2 UI switches */
export function useDropLanController(): DropLanController {
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [status, setStatus] = useState<'disconnected' | 'connecting' | 'connected' | 'stopped'>(
    'connecting'
  );
  const [activeUploads, setActiveUploads] = useState<UploadProgress[]>([]);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [activePushes, setActivePushes] = useState<OutgoingPush[]>([]);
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
  const speedTrackersRef = useRef<Map<string, SpeedTracker>>(new Map());
  const pushSpeedTrackersRef = useRef<Map<string, SpeedTracker>>(new Map());
  const prevDevicesRef = useRef<ConnectedDevice[] | null>(null);
  const pushMetaRef = useRef<Map<string, { name: string; status: string; notifiedDone?: boolean }>>(
    new Map()
  );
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
      try {
        const s = (await window.electron?.invoke('app:getSettings')) as AppSettings | undefined;
        if (!cancelled && (s?.uiVersion === 'v1' || s?.uiVersion === 'v2')) {
          setUiVersion(s.uiVersion);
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
          setStatus('connected');
          if (info.sessionCode && info.qrDataUrl) return;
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
          const info = (await window.electron?.invoke('app:getServerInfo')) as
            | ServerInfo
            | undefined;
          if (info?.port && !cancelled) {
            setServerInfo(info);
          }
        } catch {
          /* ignore */
        }
      })();
    };
    window.addEventListener('focus', refreshOnWake);
    window.addEventListener('online', refreshOnWake);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', refreshOnWake);
      window.removeEventListener('online', refreshOnWake);
    };
  }, [setUiVersion]);

  // Keep server's mobile UI version synced when dev server or settings updates
  useEffect(() => {
    if (!serverInfo?.port) return;
    void fetch(`http://localhost:${serverInfo.port}/api/admin/set-ui-version`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uiVersion }),
    }).catch(() => {});
  }, [serverInfo?.port, uiVersion]);

  // Socket.IO connection
  useEffect(() => {
    if (!serverInfo?.port) return;

    const sock = connectSocket(`http://localhost:${serverInfo.port}`, {
      reconnectionAttempts: Infinity,
      reconnectionDelayMax: 5000,
      transports: ['websocket', 'polling'],
      query: { type: 'renderer' },
    });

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
        if (!existing) return [...prev, entry];
        return prev.map((u) => (u.uploadId === data.uploadId ? entry : u));
      });
      if (isTerminal) {
        speedTrackersRef.current.delete(data.uploadId);
        setTimeout(() => {
          setActiveUploads((prev) => prev.filter((u) => u.uploadId !== data.uploadId));
        }, 2000);
      }
    });

    sock.on('file:received', (file: { id?: string; name: string }) => {
      setUnreadCount((n) => n + 1);
      if (!isWindowFocused()) {
        if (window.electron) {
          void (window.electron.invoke as (ch: string, arg: unknown) => Promise<unknown>)(
            'app:notify',
            { title: 'DropLAN — File Received', body: file.name }
          );
        }
        return;
      }

      const revealReceived = async () => {
        try {
          const res = await fetch(`http://localhost:${serverInfo.port}/api/files`);
          if (res.ok) {
            const data = (await res.json()) as {
              files?: Array<{ id: string; diskPath?: string }>;
            };
            const match = data.files?.find((f) => f.id === file.id);
            if (match?.diskPath) {
              void window.electron?.invoke('app:showItemInFolder', match.diskPath);
              return;
            }
          }
        } catch {
          /* fallback below */
        }
        void window.electron?.invoke('app:openDownloadFolder');
      };

      useUIStore.getState().addToast({
        variant: 'success',
        message: `Received ${file.name}`,
        action: window.electron
          ? {
              label: 'Reveal in Finder',
              onClick: () => void revealReceived(),
            }
          : undefined,
      });
    });

    sock.on(
      'server:connections',
      ({ devices: nextDevices }: { count: number; devices?: ConnectedDevice[] }) => {
        if (!Array.isArray(nextDevices)) return;
        const prev = prevDevicesRef.current;
        if (prev && isWindowFocused()) {
          const prevIds = new Set(prev.map((d) => d.id));
          const nextIds = new Set(nextDevices.map((d) => d.id));
          const toastApi = useUIStore.getState();
          for (const d of nextDevices) {
            if (!prevIds.has(d.id)) {
              toastApi.addToast({ variant: 'success', message: `${d.name} connected` });
            }
          }
          for (const d of prev) {
            if (!nextIds.has(d.id)) {
              toastApi.addToast({ variant: 'info', message: `${d.name} disconnected` });
            }
          }
        }
        prevDevicesRef.current = nextDevices;
        setDevices(nextDevices);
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

      setActivePushes((prev) =>
        prev.map((p) =>
          p.token === data.token
            ? {
                ...p,
                status: isTerminal ? 'downloaded' : 'sending',
                pct: data.pct,
                sent: data.sent,
                speedBps,
                downloadedBy: data.deviceName ?? p.downloadedBy,
                updatedAt: now,
              }
            : p
        )
      );

      if (isTerminal) {
        pushSpeedTrackersRef.current.delete(data.token);
      }
    });

    sock.on('push:status', ({ token, status: nextStatus, deviceName }: PushStatusEvent) => {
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
        });
      } else {
        if (meta?.status === 'sending' && isWindowFocused()) {
          useUIStore.getState().addToast({
            variant: 'warning',
            message: `Send failed or paused: ${pushName}`,
          });
        }
        pushMetaRef.current.set(token, { name: pushName, status: 'waiting', notifiedDone: false });
      }
      setActivePushes((prev) =>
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
    });

    void fetch(`http://localhost:${serverInfo.port}/api/devices`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { devices?: ConnectedDevice[] } | null) => {
        if (d?.devices) {
          prevDevicesRef.current = d.devices;
          setDevices(d.devices);
        }
      })
      .catch(() => {});

    void fetch(`http://localhost:${serverInfo.port}/api/pushes`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { pushes?: PushOfferSummary[] } | null) => {
        if (d?.pushes) {
          for (const p of d.pushes) {
            pushMetaRef.current.set(p.token, { name: p.name, status: 'waiting' });
          }
          setActivePushes(d.pushes.map((p) => ({ ...p, status: 'waiting' })));
        }
      })
      .catch(() => {});

    void fetch(`http://localhost:${serverInfo.port}/api/messages`)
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
        if (!document.hasFocus() || activeTabRef.current !== 'messages') {
          setUnreadMessages((n) => n + 1);
        }
        if (!document.hasFocus()) {
          void window.electron?.invoke('app:notify', {
            title: `Message from ${msg.deviceName}`,
            body: msg.text.length > 120 ? `${msg.text.slice(0, 120)}…` : msg.text,
          });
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
      sock.disconnect();
      setSocket(null);
    };
  }, [serverInfo?.port, showError]);

  const stopSharing = useCallback(async () => {
    if (!serverInfo?.port) return;
    try {
      await fetch(`http://localhost:${serverInfo.port}/api/shutdown`, { method: 'POST' });
    } catch {
      setStatus('stopped');
    }
  }, [serverInfo?.port]);

  const isStopped = status === 'stopped';

  const pushFilesToTarget = useCallback(
    async (filePaths: string[], targetDeviceId: string) => {
      if (!serverInfo?.port || filePaths.length === 0) return;
      setPushSending(true);
      try {
        const res = await fetch(`http://localhost:${serverInfo.port}/api/push`, {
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
          return;
        }
        const created = (data.pushes ?? []).map((p) => {
          pushMetaRef.current.set(p.token, { name: p.name, status: 'waiting' });
          return { ...p, status: 'waiting' as const };
        });
        setActivePushes((prev) => [...created, ...prev]);
        setPickerPaths(null);
      } catch {
        useUIStore.getState().addToast({
          variant: 'error',
          message: 'Failed to reach server while sending file',
        });
      } finally {
        setPushSending(false);
      }
    },
    [serverInfo?.port, showError]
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

  const handlePickAndSend = useCallback(async () => {
    if (devices.length === 0) {
      showError('Connect a phone first to send files');
      return;
    }
    const paths = (await window.electron?.invoke('app:selectFiles')) as string[] | undefined;
    if (paths && paths.length > 0) {
      startSendToPhone(paths);
    }
  }, [devices.length, showError, startSendToPhone]);

  const cancelOrDismissPush = useCallback(
    async (push: OutgoingPush) => {
      pushSpeedTrackersRef.current.delete(push.token);
      pushMetaRef.current.delete(push.token);
      setActivePushes((prev) => prev.filter((p) => p.token !== push.token));
      if (push.status !== 'downloaded' && serverInfo?.port) {
        await fetch(`http://localhost:${serverInfo.port}/api/push/${push.token}`, {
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
        const res = await fetch(`http://localhost:${serverInfo.port}/api/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, text, targetDeviceId }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          message?: SharedMessage;
          error?: string;
        };
        if (!res.ok) {
          showError(data.error ?? 'Failed to send message');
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
        showError('Failed to reach server while sending message');
        return false;
      }
    },
    [serverInfo?.port, showError]
  );

  const sendClipboardMessage = useCallback(
    async (targetDeviceId: string) => {
      try {
        const clip = window.electron
          ? ((await window.electron.invoke('app:readClipboard')) as string)
          : await navigator.clipboard.readText();
        if (!clip || !clip.trim()) {
          showError('Clipboard is empty');
          return;
        }
        if (new TextEncoder().encode(clip).length > MAX_MESSAGE_BYTES) {
          showError('Clipboard text exceeds 64 KB limit');
          return;
        }
        await sendTextMessage(clip, targetDeviceId);
      } catch {
        showError('Unable to read clipboard');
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

  const clearAllMessages = useCallback(async () => {
    if (!serverInfo?.port) return;
    await fetch(`http://localhost:${serverInfo.port}/api/messages`, { method: 'DELETE' }).catch(
      () => {}
    );
    setMessages([]);
    setUnreadMessages(0);
  }, [serverInfo?.port]);

  useEffect(() => {
    const handleFocus = () => {
      setUnreadCount(0);
      if (activeTabRef.current === 'messages') setUnreadMessages(0);
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, []);

  useEffect(() => {
    const totalUnread = unreadCount + unreadMessages;
    if (window.electron) {
      void (window.electron.invoke as (ch: string, arg: unknown) => Promise<unknown>)(
        'app:setDockBadge',
        totalUnread > 0 ? String(totalUnread) : ''
      );
    }
  }, [unreadCount, unreadMessages]);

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
    activeUploads,
    activePushes,
    pickerPaths,
    setPickerPaths,
    pushSending,
    activeTab,
    selectTab,
    messages,
    unreadMessages,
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
    pushFilesToTarget,
    startSendToPhone,
    handlePickAndSend,
    cancelOrDismissPush,
    sendTextMessage,
    sendClipboardMessage,
    copyMessageText,
    clearAllMessages,
  };
}
