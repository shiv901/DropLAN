import { useEffect, useState, type DragEvent } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  CircleAlert,
  Copy,
  FolderOpen,
  Laptop,
  MessageSquare,
  Send,
  Settings,
  Smartphone,
  Square,
  Tablet,
  X,
} from 'lucide-react';
import { FileList } from '../FileList';
import { StatusBar } from '../StatusBar';
import { MessagesPanel } from '../MessagesPanel';
import { DropLANLogo } from '../DropLANLogo';
import { UploadQueueSummary } from '../UploadQueueSummary';
import { DropOverlay, isExternalFileDrag, resolveDropTarget } from '../DropOverlay';
import { ToastContainer } from '../ToastContainer';
import { useUIStore } from '../../stores/uiStore';
import { formatSpeed, shortenPath, type DropLanController } from '../../hooks/useDropLanController';

interface Props {
  controller: DropLanController;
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

  const {
    serverInfo,
    status,
    socket,
    devices,
    connectedDevices,
    activeUploads,
    activePushes,
    activeTab,
    selectTab,
    messages,
    unreadMessages,
    setSettingsOpen,
    downloadFolder,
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
  } = controller;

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
          | { validPaths?: string[]; rejectedNames?: string[] }
          | undefined;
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

  const handleCopyUrl = async () => {
    if (!serverInfo?.lanUrl) return;
    const ok = await copyMessageText(serverInfo.lanUrl);
    if (ok) {
      setUrlCopied(true);
      setTimeout(() => setUrlCopied(false), 1800);
    }
  };

  const hasTransfers = activePushes.length > 0 || activeUploads.length > 0;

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
          <div className="v2-connect-card">
            <div className="v2-connect-top">
              <span className="v2-section-kicker">Connect</span>
              <span className={`v2-count-pill ${connectedDevices > 0 ? 'v2-count-pill--on' : ''}`}>
                <span className="v2-count-dot" />
                {connectedDevices} online
              </span>
            </div>

            <div className="v2-qr-frame">
              {serverInfo?.qrDataUrl ? (
                <img src={serverInfo.qrDataUrl} alt="Connect QR Code" className="v2-qr-img" />
              ) : (
                <div className="qr-placeholder">
                  <div className="qr-spinner" />
                </div>
              )}
            </div>

            {serverInfo?.sessionCode && (
              <div className="v2-pin-row" aria-label={`PIN ${serverInfo.sessionCode}`}>
                <span className="v2-meta-label">PIN</span>
                <div className="v2-pin-digits">
                  {serverInfo.sessionCode.split('').map((digit, i) => (
                    <span key={i} className="v2-pin-digit">
                      {digit}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {serverInfo?.lanUrl && (
              <div className="v2-url-row">
                <span className="v2-url-text" title={serverInfo.lanUrl}>
                  {serverInfo.lanUrl}
                </span>
                <button
                  type="button"
                  className="v2-icon-btn"
                  onClick={() => void handleCopyUrl()}
                  aria-label="Copy network URL"
                  title="Copy URL"
                >
                  {urlCopied ? (
                    <Check size={14} strokeWidth={2.2} />
                  ) : (
                    <Copy size={14} strokeWidth={1.9} />
                  )}
                </button>
              </div>
            )}
          </div>

          {/* Connected Devices & Status */}
          <div className="v2-devices-block">
            <div className="v2-block-head">
              <span className="v2-section-kicker">Devices</span>
            </div>
            {devices.length === 0 ? (
              <div className="v2-empty-devices">
                <p className="v2-empty-title">No phones connected</p>
                <p className="v2-muted-note">Scan the QR code or enter the PIN above</p>
              </div>
            ) : (
              <ul className="v2-device-list">
                {devices.map((d) => (
                  <li key={d.id} className="v2-device-row">
                    <span className="v2-device-icon">{renderDeviceIcon(d.name)}</span>
                    <span className="v2-device-name">{d.name}</span>
                    <span className="v2-device-status" title="Connected">
                      <span className="v2-status-dot" />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Compact Host & Save Path */}
          <div className="v2-sidebar-foot">
            {serverInfo && (
              <div className="v2-foot-row">
                <span className="v2-meta-label">Host</span>
                <span className="v2-foot-val">{serverInfo.hostname}</span>
              </div>
            )}
            <div className="v2-foot-row">
              <span className="v2-meta-label">Folder</span>
              <button
                type="button"
                className="v2-foot-link"
                onClick={() => void window.electron?.invoke('app:openDownloadFolder')}
                title={downloadFolder ?? serverInfo?.downloadFolder ?? '~/Downloads/DropLAN'}
              >
                {shortenPath(downloadFolder ?? serverInfo?.downloadFolder ?? '~/Downloads/DropLAN')}
              </button>
            </div>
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

          {/* Top Nav + Primary Action */}
          <div className="v2-workspace-bar">
            <div className="v2-nav" role="tablist" aria-label="Workspace">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'files'}
                className={`v2-nav-btn ${activeTab === 'files' ? 'v2-nav-btn--active' : ''}`}
                onClick={() => selectTab('files')}
              >
                <FolderOpen size={15} strokeWidth={2} />
                Files
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'messages'}
                className={`v2-nav-btn ${activeTab === 'messages' ? 'v2-nav-btn--active' : ''}`}
                onClick={() => selectTab('messages')}
              >
                <MessageSquare size={15} strokeWidth={2} />
                Messages
                {unreadMessages > 0 && <span className="tab-badge">{unreadMessages}</span>}
              </button>
            </div>

            {activeTab === 'files' && status === 'connected' && (
              <div className="v2-bar-actions">
                <button
                  type="button"
                  id="send-to-phone-btn"
                  className="send-btn"
                  disabled={connectedDevices === 0}
                  onClick={() => void handlePickAndSend()}
                  title={connectedDevices > 0 ? 'Send files to device' : 'Connect a device first'}
                >
                  <Send size={13} strokeWidth={2} />
                  Send Files
                </button>
              </div>
            )}
          </div>

          {activeTab === 'messages' ? (
            <div className="v2-messages-wrap">
              <MessagesPanel
                messages={messages}
                devices={devices}
                disabled={isStopped}
                onSend={sendTextMessage}
                onSendClipboard={sendClipboardMessage}
                onCopy={copyMessageText}
                onClear={clearAllMessages}
                onError={showError}
              />
            </div>
          ) : (
            <div className="v2-files-wrap">
              {hasTransfers && (
                <div className="v2-transfers">
                  {activePushes.map((p) => {
                    const targetName =
                      p.targetDeviceId === 'all'
                        ? 'all'
                        : (devices.find((d) => d.id === p.targetDeviceId)?.name ?? 'device');
                    const isSending = p.status === 'sending';
                    const speed = formatSpeed(p.speedBps);
                    return (
                      <div
                        key={p.token}
                        className={`v2-transfer-row ${p.status === 'downloaded' ? 'v2-transfer-row--done' : ''}`}
                      >
                        <span className="v2-transfer-dir">
                          {p.status === 'downloaded' ? (
                            <Check size={14} strokeWidth={2.2} />
                          ) : (
                            <ArrowDownToLine size={14} strokeWidth={2} />
                          )}
                        </span>
                        <div className="v2-transfer-body">
                          <div className="v2-transfer-line">
                            <span className="v2-transfer-name" title={p.name}>
                              {p.name}
                            </span>
                            <span className="v2-transfer-meta">
                              {isSending
                                ? `${p.pct ?? 0}%${speed ? ` · ${speed}` : ''}`
                                : p.status === 'downloaded'
                                  ? `${p.downloadedBy ?? targetName}`
                                  : `Ready (${targetName})`}
                            </span>
                          </div>
                          {isSending && (
                            <div className="v2-progress-track">
                              <div
                                className="v2-progress-fill"
                                style={{ width: `${p.pct ?? 0}%` }}
                              />
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          className="v2-dismiss-btn"
                          onClick={() => void cancelOrDismissPush(p)}
                          aria-label={p.status === 'downloaded' ? 'Dismiss' : 'Cancel'}
                          title={p.status === 'downloaded' ? 'Dismiss' : 'Cancel'}
                        >
                          <X size={12} strokeWidth={2} />
                        </button>
                      </div>
                    );
                  })}

                  <UploadQueueSummary uploads={activeUploads} variant="v2" />
                </div>
              )}

              <FileList
                serverPort={serverInfo?.port ?? 3000}
                socket={socket}
                disabled={isStopped}
                canSendToPhone={connectedDevices > 0}
                enableMultiSelect={true}
                onOpenFolder={() => void window.electron?.invoke('app:openDownloadFolder')}
                onSendToPhone={(diskPath) => startSendToPhone([diskPath])}
                onSendManyToPhone={(diskPaths) => startSendToPhone(diskPaths)}
                onDeleteResult={({ total, deletedCount, failed }) => {
                  if (failed.length > 0) {
                    const names = failed.map((f) => f.name).join(', ');
                    useUIStore.getState().addToast({
                      variant: 'error',
                      message: `Moved ${deletedCount} of ${total} files to Trash. Failed: ${names}`,
                      durationMs: 6500,
                    });
                  } else if (deletedCount > 0) {
                    useUIStore.getState().addToast({
                      variant: 'success',
                      message:
                        total === 1
                          ? 'Moved 1 file to Trash'
                          : `Moved ${deletedCount} files to Trash`,
                    });
                  }
                }}
              />
            </div>
          )}
        </main>
      </div>
      <ToastContainer />
    </div>
  );
}
