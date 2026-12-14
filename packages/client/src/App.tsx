/**
 * DropLAN — Main dashboard
 *
 * Status logic:
 *  - 'connecting'   → waiting for Electron IPC to become ready
 *  - 'connected'    → IPC responded; server info received; Socket.IO connected
 *  - 'disconnected' → IPC failed after 30 retries
 *  - 'stopped'      → user stopped the server via the Stop Sharing button
 */

import { useEffect, useState, useCallback, useRef } from 'react';
import { io as connectSocket, type Socket } from 'socket.io-client';
import {
  AlertTriangle,
  ArrowUpFromLine,
  Check,
  CircleAlert,
  Send,
  Settings,
  Smartphone,
  Square,
  X,
} from 'lucide-react';
import { QRPanel } from './components/QRPanel';
import { FileList } from './components/FileList';
import { StatusBar } from './components/StatusBar';
import { SettingsDrawer } from './components/SettingsDrawer';
import { SendToPhoneModal } from './components/SendToPhoneModal';
import { DropLANLogo } from './components/DropLANLogo';
import type {
  ConnectedDevice,
  PushOfferSummary,
  PushStatusEvent,
  ServerInfo,
} from '@droplan/types';

interface OutgoingPush extends PushOfferSummary {
  status: 'waiting' | 'downloaded';
  downloadedBy?: string;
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

export default function App(): JSX.Element {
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
  // Unread count: increments per file received, resets when window regains focus
  const [unreadCount, setUnreadCount] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [downloadFolder, setDownloadFolder] = useState<string | null>(null);
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const speedTrackersRef = useRef<Map<string, SpeedTracker>>(new Map());
  const connectedDevices = devices.length;

  // ── IPC: get server info ──────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 30; // 30 × 500ms = 15 seconds

    const tryConnect = async () => {
      if (cancelled) return;
      attempts++;
      try {
        const info = (await window.electron?.invoke('app:getServerInfo')) as ServerInfo | undefined;
        if (info?.port && !cancelled) {
          setServerInfo(info);
          setDownloadFolder(info.downloadFolder ?? null);
          setStatus('connected');
          return;
        }
      } catch {
        /* IPC not ready yet — will retry */
      }

      if (cancelled) return;
      if (attempts < maxAttempts) {
        setTimeout(tryConnect, 500);
      } else {
        setStatus('disconnected');
      }
    };

    tryConnect();
    return () => {
      cancelled = true;
    };
  }, []);

  // ── Socket.IO: connect once we know the port ──────────────────────────────
  useEffect(() => {
    if (!serverInfo?.port) return;

    // Tag this connection as the Electron renderer so the server excludes it from phone count
    const sock = connectSocket(`http://localhost:${serverInfo.port}`, {
      reconnectionAttempts: 10,
      transports: ['websocket', 'polling'],
      query: { type: 'renderer' },
    });

    // Real-time upload progress (throttled to 1s with 4s rolling speed avg)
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

    // New file arrived — native notification when window is not the frontmost app (B1 fix)
    sock.on('file:received', (file: { name: string }) => {
      setUnreadCount((n) => n + 1); // B4: increment unread badge
      if (!document.hasFocus() && window.electron) {
        void (window.electron.invoke as (ch: string, arg: unknown) => Promise<unknown>)(
          'app:notify',
          { title: 'DropLAN — File Received', body: file.name }
        );
      }
    });

    // Live phone count & device list (server only counts type=phone sockets)
    sock.on(
      'server:connections',
      ({ devices: nextDevices }: { count: number; devices?: ConnectedDevice[] }) => {
        if (Array.isArray(nextDevices)) {
          setDevices(nextDevices);
        }
      }
    );

    sock.on('push:status', ({ token, status: nextStatus, deviceName }: PushStatusEvent) => {
      if (nextStatus !== 'downloaded') return;
      setActivePushes((prev) =>
        prev.map((p) =>
          p.token === token ? { ...p, status: 'downloaded', downloadedBy: deviceName } : p
        )
      );
    });

    // Hydrate current devices and active pushes on socket init
    void fetch(`http://localhost:${serverInfo.port}/api/devices`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { devices?: ConnectedDevice[] } | null) => {
        if (d?.devices) setDevices(d.devices);
      })
      .catch(() => {});

    void fetch(`http://localhost:${serverInfo.port}/api/pushes`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { pushes?: PushOfferSummary[] } | null) => {
        if (d?.pushes) {
          setActivePushes(d.pushes.map((p) => ({ ...p, status: 'waiting' })));
        }
      })
      .catch(() => {});

    // Download folder changed mid-session — server reseeded its file list
    sock.on('files:reset', () => {
      // FileList will refetch from /api/files automatically via its own effect
      // triggering a re-mount is enough — we signal it by bumping a key via socket
    });

    // Server stopping (triggered by stop-sharing button or process exit)
    sock.on('server:stopping', () => {
      setStatus('stopped');
    });

    // Upload error (disk full, permission denied etc.) — show dismissible banner
    sock.on('upload:error', ({ message, uploadId }: { message: string; uploadId?: string }) => {
      if (uploadId) {
        speedTrackersRef.current.delete(uploadId);
        setActiveUploads((prev) => prev.filter((u) => u.uploadId !== uploadId));
      }
      setErrorToast(message);
      // Auto-dismiss after 8 seconds
      setTimeout(() => setErrorToast(null), 8000);
    });

    setSocket(sock);
    return () => {
      sock.disconnect();
      setSocket(null);
    };
  }, [serverInfo?.port]);

  // ── Stop sharing ──────────────────────────────────────────────────────────
  const stopSharing = useCallback(async () => {
    if (!serverInfo?.port) return;
    try {
      await fetch(`http://localhost:${serverInfo.port}/api/shutdown`, { method: 'POST' });
      // server:stopping Socket.IO event will set status to 'stopped'
    } catch {
      // Server may already be gone — update UI anyway
      setStatus('stopped');
    }
  }, [serverInfo?.port]);

  const isStopped = status === 'stopped';

  const showError = useCallback((msg: string) => {
    setErrorToast(msg);
    setTimeout(() => setErrorToast(null), 8000);
  }, []);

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
          showError(data.error ?? 'Failed to send file to phone');
          return;
        }
        const created = (data.pushes ?? []).map((p) => ({ ...p, status: 'waiting' as const }));
        setActivePushes((prev) => [...created, ...prev]);
        setPickerPaths(null);
      } catch {
        showError('Failed to reach server while sending file');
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
      setActivePushes((prev) => prev.filter((p) => p.token !== push.token));
      if (push.status === 'waiting' && serverInfo?.port) {
        await fetch(`http://localhost:${serverInfo.port}/api/push/${push.token}`, {
          method: 'DELETE',
        }).catch(() => {});
      }
    },
    [serverInfo?.port]
  );

  // B4: Reset unread count when window regains focus; sync Dock badge
  useEffect(() => {
    const handleFocus = () => {
      setUnreadCount(0);
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, []);

  // B4: Update Dock badge whenever unreadCount changes
  useEffect(() => {
    if (window.electron) {
      void (window.electron.invoke as (ch: string, arg: unknown) => Promise<unknown>)(
        'app:setDockBadge',
        unreadCount > 0 ? String(unreadCount) : ''
      );
    }
  }, [unreadCount]);

  // Keep Mac awake while sharing ('sharing') and prevent display sleep during active transfers ('transfer')
  useEffect(() => {
    if (!window.electron) return;
    const mode = status === 'stopped' ? 'off' : activeUploads.length > 0 ? 'transfer' : 'sharing';
    void window.electron.invoke('app:setPowerSave', mode);
  }, [status, activeUploads.length]);

  // Prune stale upload bars if a phone disconnects mid-upload without sending pct=100
  useEffect(() => {
    if (activeUploads.length === 0) return;
    const timer = setInterval(() => {
      const cutoff = Date.now() - 60_000;
      setActiveUploads((prev) => prev.filter((u) => (u.updatedAt ?? Date.now()) > cutoff));
    }, 15_000);
    return () => clearInterval(timer);
  }, [activeUploads.length]);

  return (
    <div className="app">
      {/* Titlebar */}
      <div className="titlebar">
        <div className="titlebar-drag" />
        <div className="titlebar-logo">
          <DropLANLogo size={20} />
          <span className="titlebar-name">DropLAN</span>
        </div>
        <div className="titlebar-actions">
          <StatusBar status={status} port={serverInfo?.port ?? null} />
          <button
            id="settings-btn"
            className="settings-btn"
            onClick={() => setSettingsOpen(true)}
            title="Settings"
            aria-label="Open settings"
          >
            <Settings size={15} strokeWidth={2} />
          </button>
        </div>
      </div>

      {/* Stopped banner */}
      {isStopped && (
        <div className="stopped-banner">
          <CircleAlert size={16} strokeWidth={2} />
          <span>Server stopped — no further uploads or downloads accepted.</span>
          <button
            onClick={() => window.electron?.invoke('app:quit')}
            className="stop-btn stop-btn-quit"
          >
            Quit DropLAN
          </button>
        </div>
      )}

      {/* Main content */}
      <div className="layout">
        {/* Left: QR + connection info */}
        <aside className="sidebar">
          <QRPanel connectedDevices={connectedDevices} />

          <div className="sidebar-info">
            <div className="info-row">
              <span className="info-label">Save location</span>
              <button
                className="info-value info-value--link"
                onClick={() => void window.electron?.invoke('app:openDownloadFolder')}
                title={downloadFolder ?? serverInfo?.downloadFolder ?? '~/Downloads/DropLAN'}
              >
                {shortenPath(downloadFolder ?? serverInfo?.downloadFolder ?? '~/Downloads/DropLAN')}
              </button>
            </div>
            {serverInfo && (
              <div className="info-row">
                <span className="info-label">Host</span>
                <span className="info-value">{serverInfo.hostname}</span>
              </div>
            )}
          </div>
        </aside>

        {/* Right: active uploads + received files */}
        <main className="content">
          {/* Upload error banner */}
          {errorToast && (
            <div className="upload-error-banner" role="alert">
              <span className="upload-error-icon">
                <AlertTriangle size={16} strokeWidth={2} />
              </span>
              <span className="upload-error-msg">{errorToast}</span>
              <button
                className="upload-error-dismiss"
                onClick={() => setErrorToast(null)}
                aria-label="Dismiss error"
              >
                <X size={13} strokeWidth={2} />
              </button>
            </div>
          )}
          {status === 'connected' && (
            <div className="content-actions">
              <button
                id="send-to-phone-btn"
                className="send-btn"
                disabled={connectedDevices === 0}
                onClick={() => void handlePickAndSend()}
                title={
                  connectedDevices > 0
                    ? 'Select files on your Mac to send to a connected phone'
                    : 'Connect a phone first'
                }
              >
                <Send size={13} strokeWidth={2} />
                Send to Phone
              </button>
              <button
                id="stop-sharing-btn"
                className="stop-btn"
                onClick={() => stopSharing()}
                title="Stop accepting uploads and shut down the server"
              >
                <Square size={11} fill="currentColor" strokeWidth={2} />
                Stop Sharing
              </button>
            </div>
          )}
          <div className="content-header">
            <h2 className="content-title">Received Files</h2>
            <span className="content-subtitle">
              Files dropped here from any device on your network
            </span>
          </div>

          {/* Outgoing pushes to connected phone(s) */}
          {activePushes.length > 0 && (
            <div className="active-pushes">
              {activePushes.map((p) => {
                const targetName =
                  p.targetDeviceId === 'all'
                    ? 'all devices'
                    : (devices.find((d) => d.id === p.targetDeviceId)?.name ?? 'phone');
                return (
                  <div
                    key={p.token}
                    className={`push-item${p.status === 'downloaded' ? ' push-item--done' : ''}`}
                  >
                    <span className="push-item-icon">
                      {p.status === 'downloaded' ? (
                        <Check size={16} strokeWidth={2.2} />
                      ) : (
                        <Smartphone size={16} strokeWidth={1.9} />
                      )}
                    </span>
                    <div className="push-item-info">
                      <div className="push-item-name" title={p.name}>
                        {p.name}
                      </div>
                      <div className="push-item-meta">
                        {formatBytes(p.size)} ·{' '}
                        {p.status === 'downloaded'
                          ? `Saved by ${p.downloadedBy ?? targetName}`
                          : `Waiting for ${targetName}…`}
                      </div>
                    </div>
                    <button
                      className="push-item-dismiss"
                      onClick={() => void cancelOrDismissPush(p)}
                      title={p.status === 'waiting' ? 'Cancel send' : 'Dismiss'}
                      aria-label={p.status === 'waiting' ? 'Cancel send' : 'Dismiss'}
                    >
                      <X size={13} strokeWidth={2} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Active uploads progress */}
          {activeUploads.length > 0 && (
            <div className="active-uploads">
              {activeUploads.map((u) => {
                const speed = formatSpeed(u.speedBps);
                return (
                  <div key={u.uploadId} className="active-upload-item">
                    <div className="active-upload-header">
                      <span className="active-upload-label" title={u.filename}>
                        <ArrowUpFromLine size={13} strokeWidth={2} />
                        {u.filename}
                      </span>
                      <span className="active-upload-total">{formatBytes(u.total)}</span>
                    </div>
                    <div className="active-upload-meta">
                      <span className="active-upload-bytes">
                        {u.pct}% · {formatBytes(u.received)} / {formatBytes(u.total)}
                      </span>
                      {speed && <span className="active-upload-speed">{speed}</span>}
                    </div>
                    <div className="active-upload-bar">
                      <div className="active-upload-fill" style={{ width: `${u.pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <FileList
            serverPort={serverInfo?.port ?? 3000}
            socket={socket}
            disabled={isStopped}
            canSendToPhone={connectedDevices > 0}
            onOpenFolder={() => void window.electron?.invoke('app:openDownloadFolder')}
            onSendToPhone={(diskPath) => startSendToPhone([diskPath])}
          />
        </main>
      </div>

      {/* Device picker modal for Send to Phone */}
      <SendToPhoneModal
        open={pickerPaths !== null}
        filePaths={pickerPaths ?? []}
        devices={devices}
        sending={pushSending}
        onSelectTarget={(targetId) => {
          if (pickerPaths) void pushFilesToTarget(pickerPaths, targetId);
        }}
        onClose={() => setPickerPaths(null)}
      />

      {/* Settings drawer */}
      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onSettingsChange={(s) => {
          setDownloadFolder(s.downloadFolder);
        }}
      />
    </div>
  );
}

function shortenPath(p: string): string {
  return p.startsWith('/Users/') ? p.replace(/^\/Users\/[^/]+/, '~') : p;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}
