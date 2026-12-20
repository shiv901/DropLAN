import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  CircleAlert,
  FolderOpen,
  Inbox,
  MessageSquare,
  Send,
  Settings,
  Smartphone,
  Square,
  X,
} from 'lucide-react';
import { QRPanel } from '../QRPanel';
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

/** V1 Classic Desktop Presentation Shell */
export function V1DesktopApp({ controller }: Props): JSX.Element {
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
          {status === 'connected' && (
            <button
              id="stop-sharing-btn"
              className="stop-btn"
              onClick={() => void stopSharing()}
              title="Stop accepting uploads and shut down the server"
            >
              <Square size={11} fill="currentColor" strokeWidth={2} />
              Stop Sharing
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

        {/* Right: Send to Phone + Received Files sections */}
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
                onClick={clearError}
                aria-label="Dismiss error"
              >
                <X size={13} strokeWidth={2} />
              </button>
            </div>
          )}

          {/* Section switcher */}
          <div className="content-tabs" role="tablist" aria-label="Workspace sections">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'files'}
              className={`content-tab ${activeTab === 'files' ? 'content-tab--active' : ''}`}
              onClick={() => selectTab('files')}
            >
              <FolderOpen size={14} strokeWidth={2} />
              Files
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'messages'}
              className={`content-tab ${activeTab === 'messages' ? 'content-tab--active' : ''}`}
              onClick={() => selectTab('messages')}
            >
              <MessageSquare size={14} strokeWidth={2} />
              Messages
              {unreadMessages > 0 && <span className="tab-badge">{unreadMessages}</span>}
            </button>
          </div>

          {activeTab === 'messages' ? (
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
          ) : (
            <>
              {/* Section 1: Send to Phone */}
              <section className="content-section content-section--push">
                <div className="section-header-row">
                  <div className="section-title-group">
                    <h2 className="content-title">
                      <Send size={15} strokeWidth={2} className="section-title-icon" />
                      Send to Phone
                    </h2>
                    <span className="content-subtitle">
                      Push files from your Mac to any connected device
                    </span>
                  </div>
                  {status === 'connected' && (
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
                      Send Files
                    </button>
                  )}
                </div>

                {activePushes.length > 0 ? (
                  <div className="active-pushes">
                    {activePushes.map((p) => {
                      const targetName =
                        p.targetDeviceId === 'all'
                          ? 'all devices'
                          : (devices.find((d) => d.id === p.targetDeviceId)?.name ?? 'phone');
                      const isSending = p.status === 'sending';
                      const speed = formatSpeed(p.speedBps);
                      return (
                        <div
                          key={p.token}
                          className={`push-item${p.status === 'downloaded' ? ' push-item--done' : ''}${isSending ? ' push-item--sending' : ''}`}
                        >
                          <div className="push-item-main">
                            <span className="push-item-icon">
                              {p.status === 'downloaded' ? (
                                <Check size={16} strokeWidth={2.2} />
                              ) : isSending ? (
                                <ArrowDownToLine size={16} strokeWidth={2} />
                              ) : (
                                <Smartphone size={16} strokeWidth={1.9} />
                              )}
                            </span>
                            <div className="push-item-info">
                              <div className="push-item-header">
                                <span className="push-item-name" title={p.name}>
                                  {p.name}
                                </span>
                                <span className="push-item-total">{formatBytes(p.size)}</span>
                              </div>
                              {isSending ? (
                                <div className="active-upload-meta push-item-progress-meta">
                                  <span className="active-upload-bytes">
                                    {p.pct ?? 0}% · {formatBytes(p.sent ?? 0)} /{' '}
                                    {formatBytes(p.size)}
                                  </span>
                                  {speed && <span className="active-upload-speed">{speed}</span>}
                                </div>
                              ) : (
                                <div className="push-item-meta">
                                  {p.status === 'downloaded'
                                    ? `Saved by ${p.downloadedBy ?? targetName}`
                                    : `Waiting for ${targetName}…`}
                                </div>
                              )}
                            </div>
                            <button
                              className="push-item-dismiss"
                              onClick={() => void cancelOrDismissPush(p)}
                              title={p.status === 'downloaded' ? 'Dismiss' : 'Cancel send'}
                              aria-label={p.status === 'downloaded' ? 'Dismiss' : 'Cancel send'}
                            >
                              <X size={13} strokeWidth={2} />
                            </button>
                          </div>
                          {isSending && (
                            <div className="active-upload-bar">
                              <div
                                className="active-upload-fill"
                                style={{ width: `${p.pct ?? 0}%` }}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="section-empty-hint">
                    {connectedDevices > 0
                      ? 'Select files above or click Send on any received file below.'
                      : 'Connect a device via QR or PIN to send files.'}
                  </div>
                )}
              </section>

              {/* Section 2: Received Files */}
              <section className="content-section content-section--received">
                <div className="section-header-row">
                  <div className="section-title-group">
                    <h2 className="content-title">
                      <Inbox size={15} strokeWidth={2} className="section-title-icon" />
                      Received Files
                    </h2>
                    <span className="content-subtitle">
                      Files dropped here from any device on your network
                    </span>
                  </div>
                </div>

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
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
