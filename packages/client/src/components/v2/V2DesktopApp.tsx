import { useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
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
import {
  formatBytes,
  formatSpeed,
  shortenPath,
  type DropLanController,
} from '../../hooks/useDropLanController';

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
    startSendToPhone,
    handlePickAndSend,
    cancelOrDismissPush,
    sendTextMessage,
    sendClipboardMessage,
    copyMessageText,
    clearAllMessages,
  } = controller;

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
    <div className="app app--v2">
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
              <p className="v2-muted-note">Scan QR or open URL to pair</p>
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
                        >
                          <X size={12} strokeWidth={2} />
                        </button>
                      </div>
                    );
                  })}

                  {activeUploads.map((u) => {
                    const speed = formatSpeed(u.speedBps);
                    return (
                      <div key={u.uploadId} className="v2-transfer-row">
                        <span className="v2-transfer-dir v2-transfer-dir--in">
                          <ArrowUpFromLine size={14} strokeWidth={2} />
                        </span>
                        <div className="v2-transfer-body">
                          <div className="v2-transfer-line">
                            <span className="v2-transfer-name" title={u.filename}>
                              {u.filename}
                            </span>
                            <span className="v2-transfer-meta">
                              {u.pct}% · {formatBytes(u.received)} / {formatBytes(u.total)}
                              {speed ? ` · ${speed}` : ''}
                            </span>
                          </div>
                          <div className="v2-progress-track">
                            <div className="v2-progress-fill" style={{ width: `${u.pct}%` }} />
                          </div>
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
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
