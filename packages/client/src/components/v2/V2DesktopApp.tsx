import { useEffect, useMemo, useRef, useState, type DragEvent, type JSX } from 'react';
import {
  AlertTriangle,
  CircleAlert,
  FolderOpen,
  Laptop,
  LogOut,
  Settings,
  ShieldAlert,
  Smartphone,
  Square,
  Tablet,
  X,
} from 'lucide-react';
import { StatusBar } from '../StatusBar';
import { DropLANLogo } from '../DropLANLogo';
import { DropOverlay, isExternalFileDrag, resolveDropTarget } from '../DropOverlay';
import { ToastContainer } from '../ToastContainer';
import { useUIStore } from '../../stores/uiStore';
import { applyRowSelection, toggleSelectAllVisible } from '../FileList';
import {
  resolveGroupExpanded,
  useTransferFeed,
  type ActivityKindFilter,
} from '../../hooks/useActivityFeed';
import type { DropLanController } from '../../hooks/useDropLanController';
import { formatMiddleTruncatedPath, openDownloadFolderSafe } from '../../utils/fileActions';
import { formatDeviceLabel, getSendCandidates } from '../../utils/targetResolver';
import type { ClientTransportType, ReceivedFile } from '@droplan/types';
import { CollapsibleQrCard } from './CollapsibleQrCard';
import { FeedFilters } from './FeedFilters';
import { ActivityFeed } from './ActivityFeed';
import { Composer } from './Composer';
import { PairAndroidModal } from './PairAndroidModal';

interface Props {
  controller: DropLanController;
}

const MAX_SEEN_DEVICES = 50;

function formatApprovalTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function renderDeviceIcon(name: string): JSX.Element {
  if (/iPad|Tablet/i.test(name)) return <Tablet size={14} strokeWidth={2} />;
  if (/Mac|Windows|PC/i.test(name)) return <Laptop size={14} strokeWidth={2} />;
  return <Smartphone size={14} strokeWidth={2} />;
}

/** V2 Clean Desktop Presentation Shell */
export function V2DesktopApp({ controller }: Props): JSX.Element {
  const [urlCopied, setUrlCopied] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [kindFilter, setKindFilter] = useState<ActivityKindFilter>('all');
  const [deviceFilter, setDeviceFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [singleTrashTarget, setSingleTrashTarget] = useState<ReceivedFile | null>(null);
  const [groupExpandedMap, setGroupExpandedMap] = useState<Map<string, boolean>>(() => new Map());
  const [seenDevices, setSeenDevices] = useState<
    Array<{ id: string; name: string; clientType?: ClientTransportType }>
  >([]);
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [pairLoading, setPairLoading] = useState(false);

  const {
    serverInfo,
    status,
    devices,
    connectedDevices,
    removedDeviceIds = [],
    pendingRequests = [],
    pairQr = null,
    mintAndroidPairQr,
    clearPairQr,
    files,
    activeUploads,
    pushHistory,
    messages,
    setSettingsOpen,
    downloadFolder,
    errorToast,
    clearError,
    isStopped,
    stopSharing,
    refreshQr,
    clearQrImage,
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
  } = controller;

  const removedDeviceSet = useMemo(() => new Set(removedDeviceIds), [removedDeviceIds]);

  useEffect(() => {
    setSeenDevices((prev) => {
      let changed = false;
      const next = prev.filter((d) => {
        if (removedDeviceSet.has(d.id)) {
          changed = true;
          return false;
        }
        return true;
      });
      if (devices.length === 0) return changed ? next : prev;
      const map = new Map(next.map((d, idx) => [d.id, idx]));
      for (const dev of devices) {
        const idx = map.get(dev.id);
        if (idx === undefined) {
          next.unshift({ id: dev.id, name: dev.name, clientType: dev.clientType });
          changed = true;
        } else if (next[idx]?.name !== dev.name || next[idx]?.clientType !== dev.clientType) {
          next[idx] = { id: dev.id, name: dev.name, clientType: dev.clientType };
          changed = true;
        }
      }
      if (next.length > MAX_SEEN_DEVICES) {
        const onlineIds = new Set(devices.map((d) => d.id));
        const online = next.filter((d) => onlineIds.has(d.id));
        const offline = next.filter((d) => !onlineIds.has(d.id));
        const capped = [...online, ...offline].slice(0, MAX_SEEN_DEVICES);
        return capped;
      }
      return changed ? next : prev;
    });
  }, [devices, removedDeviceSet]);

  useEffect(() => {
    if (deviceFilter !== 'all' && removedDeviceSet.has(deviceFilter)) {
      setDeviceFilter('all');
    }
  }, [deviceFilter, removedDeviceSet]);

  const filters = useMemo(
    () => ({ kindFilter, deviceFilter, searchQuery }),
    [kindFilter, deviceFilter, searchQuery]
  );

  const { items, filteredItems, entries, feedDevices } = useTransferFeed({
    files,
    messages,
    pushes: pushHistory,
    uploads: activeUploads,
    devices,
    seenDevices,
    removedDeviceIds: removedDeviceSet,
    filters,
  });

  // Prune deleted IDs while keeping selection intact across filters
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const present = new Set(files.map((f) => f.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (present.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [files]);

  const visibleFileIds = useMemo(
    () => filteredItems.filter((i) => i.sourceType === 'file').map((i) => i.sourceId),
    [filteredItems]
  );
  const allVisibleSelected =
    visibleFileIds.length > 0 && visibleFileIds.every((id) => selectedIds.has(id));

  const reportDeleteSummary = (res: {
    total: number;
    deletedCount: number;
    failed: Array<{ name: string }>;
  }) => {
    if (res.failed.length > 0) {
      const names = res.failed.map((f) => f.name).join(', ');
      useUIStore.getState().addToast({
        variant: 'error',
        message: `Moved ${res.deletedCount} of ${res.total} files to Trash. Failed: ${names}`,
        durationMs: 6500,
      });
    } else if (res.deletedCount > 0) {
      useUIStore.getState().addToast({
        variant: 'success',
        message:
          res.total === 1 ? 'Moved 1 file to Trash' : `Moved ${res.deletedCount} files to Trash`,
      });
    }
  };

  const handleOpenExternalUrl = async (url: string) => {
    const res = (await window.electron?.invoke('app:openExternal', url)) as
      { ok?: boolean; cancelled?: boolean; error?: string } | undefined;
    if (res && !res.ok && !res.cancelled) {
      useUIStore
        .getState()
        .addToast({ variant: 'error', message: res.error ?? "Can't open this link type" });
    }
  };

  const handleSendToTargets = (
    filePaths: string[],
    targetDeviceIds: string[],
    sendAllIfUnattributed: boolean
  ) => {
    if (filePaths.length === 0 || targetDeviceIds.length === 0) return;
    if (sendAllIfUnattributed && targetDeviceIds.length > 1) {
      void pushFilesToTarget(filePaths, 'all');
      return;
    }
    for (const targetId of targetDeviceIds) {
      void pushFilesToTarget(filePaths, targetId);
    }
  };

  const handleFileContextMenu = async (file: ReceivedFile, selectedPaths: string[]) => {
    if (!window.electron || !file.diskPath) return;
    const isBatch = selectionMode && selectedIds.has(file.id) && selectedIds.size > 1;
    const candidates = isBatch ? devices : getSendCandidates(devices, file.deviceId);
    const action = await window.electron.invoke('app:showFileContextMenu', {
      fileId: file.id,
      name: file.name,
      canSendToPhone: candidates.length > 0,
      selectedCount: isBatch ? selectedIds.size : 1,
    });
    if (action === 'send') {
      if (isBatch && selectedPaths.length > 0) startSendToPhone(selectedPaths);
      else if (candidates.length === 1 && candidates[0]) {
        void pushFilesToTarget([file.diskPath], candidates[0].id);
      } else {
        startSendToPhone([file.diskPath]);
      }
    } else if (action === 'delete') {
      if (isBatch) {
        const targets = files.filter((f) => selectedIds.has(f.id));
        const res = await deleteFiles(targets);
        setSelectedIds(new Set());
        setAnchorId(null);
        setSelectionMode(false);
        reportDeleteSummary(res);
      } else {
        setSingleTrashTarget(file);
      }
    }
  };

  useEffect(() => {
    const resetDrop = () => setDropActive(false);
    window.addEventListener('dragend', resetDrop);
    window.addEventListener('drop', resetDrop);
    return () => {
      window.removeEventListener('dragend', resetDrop);
      window.removeEventListener('drop', resetDrop);
    };
  }, []);

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    setDropActive(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!dropActive) return;
    e.preventDefault();
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDropActive(false);
    }
  };

  const handleDroppedFiles = async (e: DragEvent<HTMLElement>, explicitTargetId?: string) => {
    setDropActive(false);
    if (isStopped) {
      useUIStore.getState().addToast({ variant: 'error', message: 'Server is stopped' });
      return;
    }

    const rawFiles = Array.from(e.dataTransfer?.files ?? []);
    if (rawFiles.length === 0) return;

    const target = resolveDropTarget(devices, explicitTargetId);
    if (target.mode === 'no-devices') {
      useUIStore
        .getState()
        .addToast({ variant: 'warning', message: 'Connect a phone first to send dropped files' });
      return;
    }

    const resolvedPaths = rawFiles
      .map(
        // Use || so empty string from contextBridge proxy falls back to Electron 27's renderer File.path
        (f) => window.electron?.getPathForFile?.(f) || (f as File & { path?: string }).path || ''
      )
      .filter((p) => p.length > 0);

    if (resolvedPaths.length === 0) {
      useUIStore
        .getState()
        .addToast({ variant: 'error', message: 'Could not read file path from drop' });
      return;
    }

    let validPaths = resolvedPaths;
    let rejectedNames: string[] = [];
    if (window.electron) {
      try {
        const check = (await window.electron.invoke('app:validateDropPaths', resolvedPaths)) as
          { validPaths?: string[]; rejectedNames?: string[] } | undefined;
        validPaths = check?.validPaths ?? [];
        rejectedNames = check?.rejectedNames ?? [];
      } catch (err) {
        useUIStore.getState().addToast({
          variant: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Drop validation failed — restart DropLAN to load updated app',
        });
        return;
      }
    }

    if (rejectedNames.length > 0) {
      const label =
        rejectedNames.length === 1
          ? `Folders are not supported ("${rejectedNames[0]}") — compress to .zip and share`
          : `Folders are not supported (${rejectedNames.length} skipped) — compress to .zip and share`;
      useUIStore.getState().addToast({ variant: 'warning', message: label, durationMs: 6000 });
    }
    if (validPaths.length === 0) return;

    if (target.mode === 'send') {
      void pushFilesToTarget(validPaths, target.targetDeviceId);
    } else {
      startSendToPhone(validPaths);
    }
  };

  const hadPairQrRef = useRef(false);

  useEffect(() => {
    if (pairQr) {
      hadPairQrRef.current = true;
      return;
    }
    if (pairModalOpen && hadPairQrRef.current) {
      hadPairQrRef.current = false;
      setPairModalOpen(false);
    }
  }, [pairModalOpen, pairQr]);

  const handleOpenPairAndroid = async () => {
    hadPairQrRef.current = false;
    setPairModalOpen(true);
    setPairLoading(true);
    try {
      const minted = await mintAndroidPairQr?.();
      if (!minted) setPairModalOpen(false);
    } finally {
      setPairLoading(false);
    }
  };

  const handleCopyUrl = async () => {
    if (!serverInfo?.lanUrl) return;
    const ok = await copyMessageText(serverInfo.lanUrl);
    if (ok) {
      setUrlCopied(true);
      setTimeout(() => setUrlCopied(false), 1800);
    }
  };

  return (
    <div
      className="app app--v2"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => {
        if (!isExternalFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        void handleDroppedFiles(e);
      }}
    >
      <DropOverlay
        visible={dropActive}
        devices={devices}
        onDropFiles={(e, targetId) => void handleDroppedFiles(e, targetId)}
      />
      {/* Compact Titlebar */}
      <header className="titlebar v2-titlebar">
        <div className="titlebar-drag" />
        <div className="titlebar-logo">
          <DropLANLogo size={20} />
          <span className="titlebar-name">DropLAN</span>
        </div>
        <div className="titlebar-actions">
          <StatusBar status={status} port={serverInfo?.port ?? null} />
          {status === 'connected' && (
            <button
              id="stop-sharing-btn"
              className="stop-btn"
              onClick={() => void stopSharing()}
              title="Stop sharing"
            >
              <Square size={10} fill="currentColor" strokeWidth={2} />
              Stop
            </button>
          )}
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
      </header>

      {isStopped && (
        <div className="stopped-banner">
          <CircleAlert size={16} strokeWidth={2} />
          <span>Server stopped</span>
          <button
            onClick={() => void window.electron?.invoke('app:quit')}
            className="stop-btn stop-btn-quit"
          >
            Quit
          </button>
        </div>
      )}

      <div className="v2-layout">
        {/* Left: Primary Connection Sidebar */}
        <aside className="v2-sidebar">
          <CollapsibleQrCard
            serverInfo={serverInfo}
            devices={devices}
            connectedDevices={connectedDevices}
            urlCopied={urlCopied}
            onCopyUrl={() => void handleCopyUrl()}
            onRefreshQr={refreshQr}
            onClearQr={clearQrImage}
            onOpenPairAndroid={mintAndroidPairQr ? () => handleOpenPairAndroid() : undefined}
          />

          {/* Connected & Session-Seen Devices (click toggles feed filter) */}
          <div className="v2-devices-block">
            <div className="v2-block-head">
              <span className="v2-section-kicker">Devices</span>
            </div>

            {pendingRequests.length > 0 && (
              <div className="v2-approval-list" role="region" aria-label="Pending device approvals">
                {pendingRequests.map((req) => (
                  <div key={req.id} className="v2-approval-card">
                    <div className="v2-approval-head">
                      <ShieldAlert size={14} strokeWidth={2} className="v2-approval-icon" />
                      <span className="v2-approval-title">
                        {req.kind === 'android_pair'
                          ? 'Android app pairing request'
                          : 'Connection request'}
                      </span>
                    </div>
                    <div className="v2-approval-device">{req.deviceName}</div>
                    <div className="v2-approval-meta">
                      <span>{req.sourceIp}</span>
                      <span>·</span>
                      <span>{formatApprovalTime(req.createdAt)}</span>
                    </div>
                    <div className="v2-approval-actions">
                      <button
                        type="button"
                        className="v2-approval-btn v2-approval-btn--allow"
                        onClick={() => void approvePendingRequest?.(req.id)}
                      >
                        Allow
                      </button>
                      <button
                        type="button"
                        className="v2-approval-btn"
                        onClick={() => void denyPendingRequest?.(req.id)}
                      >
                        Deny
                      </button>
                      <button
                        type="button"
                        className="v2-approval-btn v2-approval-btn--block"
                        onClick={() => void blockPendingRequest?.(req.id)}
                      >
                        Block
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {feedDevices.length === 0 ? (
              pendingRequests.length === 0 ? (
                <div className="v2-empty-devices">
                  <p className="v2-empty-title">No phones connected</p>
                  <p className="v2-muted-note">Scan the QR code or enter the PIN above</p>
                </div>
              ) : null
            ) : (
              <ul className="v2-device-list" aria-label="Filter transfers by device">
                {feedDevices.map((d) => {
                  const selected = deviceFilter === d.id;
                  return (
                    <li key={d.id} className="v2-device-item">
                      <button
                        type="button"
                        className={`v2-device-row ${selected ? 'v2-device-row--active' : ''} ${d.online ? '' : 'v2-device-row--offline'}`}
                        aria-pressed={selected}
                        onClick={() => setDeviceFilter((prev) => (prev === d.id ? 'all' : d.id))}
                        title={
                          d.online
                            ? `Filter transfers for ${formatDeviceLabel(d)}`
                            : `${formatDeviceLabel(d)} (offline) — click to filter`
                        }
                      >
                        <span className="v2-device-icon">{renderDeviceIcon(d.name)}</span>
                        <span className="v2-device-name">{formatDeviceLabel(d)}</span>
                        {!d.online && <span className="v2-device-offline-tag">Offline</span>}
                        <span
                          className="v2-device-status"
                          title={d.online ? 'Connected' : 'Offline'}
                        >
                          <span
                            className={`v2-status-dot ${d.online ? '' : 'v2-status-dot--off'}`}
                          />
                        </span>
                      </button>
                      {d.online && (
                        <button
                          type="button"
                          className="v2-device-disconnect-btn"
                          aria-label={`Disconnect ${d.name}`}
                          title={`Disconnect ${d.name}`}
                          onClick={() => void disconnectDevice?.(d.id)}
                        >
                          <LogOut size={13} strokeWidth={2} aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Compact Host & Clickable Folder Row */}
          <div className="v2-sidebar-foot">
            {serverInfo && (
              <div className="v2-foot-row">
                <span className="v2-meta-label">Host</span>
                <span className="v2-foot-val">{serverInfo.hostname}</span>
              </div>
            )}
            <button
              type="button"
              className="v2-folder-btn"
              onClick={() => {
                void (async () => {
                  const res = await openDownloadFolderSafe();
                  if (!res.ok) {
                    useUIStore.getState().addToast({
                      variant: 'error',
                      message: res.error ?? 'Could not open download folder',
                    });
                  }
                })();
              }}
              aria-label="Open download folder in Finder"
              title={downloadFolder ?? serverInfo?.downloadFolder ?? '~/Downloads/DropLAN'}
            >
              <FolderOpen size={14} strokeWidth={2} className="v2-folder-icon" aria-hidden="true" />
              <span className="v2-folder-label">Folder</span>
              <span className="v2-folder-path">
                {formatMiddleTruncatedPath(
                  downloadFolder ?? serverInfo?.downloadFolder ?? '~/Downloads/DropLAN'
                )}
              </span>
            </button>
          </div>
        </aside>

        {/* Right: Uncluttered Workspace */}
        <main className="v2-main">
          {errorToast && (
            <div className="upload-error-banner" role="alert">
              <span className="upload-error-icon">
                <AlertTriangle size={15} strokeWidth={2} />
              </span>
              <span className="upload-error-msg">{errorToast}</span>
              <button
                type="button"
                className="upload-error-dismiss"
                onClick={clearError}
                aria-label="Dismiss error"
              >
                <X size={13} strokeWidth={2} />
              </button>
            </div>
          )}

          {/* Unified Chronological Transfers Workspace */}
          <h1 className="v2-workspace-title">Transfers</h1>

          <FeedFilters
            filters={filters}
            hasMessages={messages.length > 0}
            hasFiles={files.length > 0}
            selectionMode={selectionMode}
            onChangeKind={setKindFilter}
            onChangeSearch={setSearchQuery}
            onToggleSelectionMode={() => {
              setSelectionMode((prev) => {
                if (prev) {
                  setSelectedIds(new Set());
                  setAnchorId(null);
                }
                return !prev;
              });
            }}
            onClearMessages={clearAllMessages}
          />

          <ActivityFeed
            items={filteredItems}
            devices={devices}
            entries={entries}
            totalUnfilteredCount={items.length}
            connectedDevicesCount={connectedDevices}
            canSendToPhone={connectedDevices > 0}
            selectionMode={selectionMode}
            selectedIds={selectedIds}
            allVisibleSelected={allVisibleSelected}
            groupExpandedMap={groupExpandedMap}
            onToggleGroupExpand={(groupId, count) => {
              setGroupExpandedMap((prev) => {
                const next = new Map(prev);
                next.set(groupId, !resolveGroupExpanded(groupId, count, prev));
                return next;
              });
            }}
            onToggleGroupSelect={(fileIds) =>
              setSelectedIds((prev) => toggleSelectAllVisible(fileIds, prev))
            }
            onToggleSelectAll={() =>
              setSelectedIds((prev) => toggleSelectAllVisible(visibleFileIds, prev))
            }
            onSelectFile={(fileId, opts) => {
              const next = applyRowSelection({
                orderedIds: visibleFileIds,
                selectedIds,
                anchorId,
                clickedId: fileId,
                shiftKey: opts.shiftKey,
                metaKey: opts.metaKey,
                fromCheckbox: opts.fromCheckbox,
              });
              setSelectedIds(next.selectedIds);
              setAnchorId(next.anchorId);
            }}
            onOpenContextMenu={(file, paths) => void handleFileContextMenu(file, paths)}
            onOpenFolder={() => {
              void (async () => {
                const res = await openDownloadFolderSafe();
                if (!res.ok) {
                  useUIStore.getState().addToast({
                    variant: 'error',
                    message: res.error ?? 'Could not open download folder',
                  });
                }
              })();
            }}
            onSendFilePaths={(paths) => startSendToPhone(paths)}
            onSendToTargets={handleSendToTargets}
            onRequestTrash={(file) => setSingleTrashTarget(file)}
            onDeleteSelected={async () => {
              const targets = files.filter((f) => selectedIds.has(f.id));
              const res = await deleteFiles(targets);
              setSelectedIds(new Set());
              setAnchorId(null);
              setSelectionMode(false);
              reportDeleteSummary(res);
            }}
            singleTrashTarget={singleTrashTarget}
            onConfirmSingleTrash={async (file) => {
              setSingleTrashTarget(null);
              const res = await deleteFiles([file]);
              reportDeleteSummary(res);
            }}
            onCancelSingleTrash={() => setSingleTrashTarget(null)}
            onClearSelection={() => {
              setSelectedIds(new Set());
              setAnchorId(null);
            }}
            onClearFilters={() => {
              setKindFilter('all');
              setDeviceFilter('all');
              setSearchQuery('');
            }}
            onCopyText={(t) => void copyMessageText(t)}
            onOpenUrl={(u) => void handleOpenExternalUrl(u)}
            onCancelPush={(token) => {
              const target = pushHistory.find((p) => p.token === token);
              if (target) void cancelOrDismissPush(target);
            }}
            onCancelBatch={(tokens) => void cancelPushBatch(tokens)}
          />

          <Composer
            devices={devices}
            disabled={isStopped}
            onSendText={sendTextMessage}
            onSendClipboard={sendClipboardMessage}
            onPickAndSendFiles={handlePickAndSend}
            onDropFiles={(e, targetId) => void handleDroppedFiles(e, targetId)}
          />
        </main>
      </div>
      <ToastContainer />
      <PairAndroidModal
        open={pairModalOpen}
        pairQr={pairQr}
        loading={pairLoading}
        pendingPairRequests={pendingRequests.filter((r) => r.kind === 'android_pair')}
        onApprovePair={(id) => approvePendingRequest?.(id)}
        onDenyPair={(id) => denyPendingRequest?.(id)}
        onBlockPair={(id) => blockPendingRequest?.(id)}
        onRefresh={async () => {
          setPairLoading(true);
          try {
            await mintAndroidPairQr?.();
          } finally {
            setPairLoading(false);
          }
        }}
        onClose={() => {
          setPairModalOpen(false);
          clearPairQr?.();
        }}
      />
    </div>
  );
}
