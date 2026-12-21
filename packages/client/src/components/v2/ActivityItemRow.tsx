import type { ActivityItem, ReceivedFile } from '@droplan/types';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  Copy,
  ExternalLink,
  Eye,
  Folder,
  MessageSquare,
  Send,
  X,
} from 'lucide-react';
import { FileTypeIcon } from '../FileTypeIcon';
import { formatBytes, formatSpeed } from '../../hooks/useDropLanController';
import { formatClockTime, formatEta, formatRelativeTime } from '../../utils/time';
import { findValidHttpUrls, splitTextForUrls } from '../../utils/url';
import { revealInDefaultApp, showInFinder } from '../../utils/fileActions';

interface Props {
  item: ActivityItem;
  thumbnailUrl?: string;
  canSendToPhone: boolean;
  selectionMode: boolean;
  isSelected: boolean;
  onSelectFile: (
    fileId: string,
    opts: { shiftKey?: boolean; metaKey?: boolean; fromCheckbox?: boolean }
  ) => void;
  onOpenContextMenu: (file: ReceivedFile) => void;
  onSendFile: (diskPath: string) => void;
  onCopyText: (text: string) => void;
  onOpenUrl: (url: string) => void;
  onCancelPush: (token: string) => void;
}

const isElectron = typeof window !== 'undefined' && Boolean(window.electron);

function renderSafeMessageBody(text: string): JSX.Element {
  const segments = splitTextForUrls(text);
  return (
    <span className="v2-feed-text-body">
      {segments.map((seg, i) =>
        seg.isUrl ? (
          <span key={i} className="v2-feed-url">
            {seg.text}
          </span>
        ) : (
          <span key={i}>{seg.text}</span>
        )
      )}
    </span>
  );
}

/** Single chronological feed row handling received/sent files, text messages, and live transfers. */
export function ActivityItemRow({
  item,
  thumbnailUrl,
  canSendToPhone,
  selectionMode,
  isSelected,
  onSelectFile,
  onOpenContextMenu,
  onSendFile,
  onCopyText,
  onOpenUrl,
  onCancelPush,
}: Props): JSX.Element {
  const isReceived = item.direction === 'received';
  const dirIcon = isReceived ? (
    <ArrowDownLeft size={12} strokeWidth={2.2} className="v2-dir-arrow v2-dir-arrow--in" />
  ) : (
    <ArrowUpRight size={12} strokeWidth={2.2} className="v2-dir-arrow v2-dir-arrow--out" />
  );

  // 1) In-flight Upload (Phone -> Mac)
  if (item.sourceType === 'upload') {
    const pct = item.progress?.pct ?? 0;
    const speed = formatSpeed(item.progress?.speedBps);
    const eta = formatEta(item.progress?.etaSec);
    return (
      <div className="v2-feed-row v2-feed-row--received">
        <div className="v2-feed-card v2-feed-card--received v2-feed-card--progress">
          <div className="v2-feed-top">
            <span className="v2-feed-badge v2-feed-badge--file">
              <FileTypeIcon name={item.name ?? ''} />
            </span>
            <div className="v2-feed-main">
              <div className="v2-feed-title" title={item.name}>
                {item.name}
              </div>
              <div className="v2-feed-meta">
                {dirIcon}
                <span>receiving · {formatBytes(item.size ?? 0)}</span>
              </div>
            </div>
          </div>
          <div className="v2-progress-track">
            <div className="v2-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="v2-feed-progress-foot">
            <span>{pct}%</span>
            <span>{[speed, eta].filter(Boolean).join(' · ') || 'Transferring…'}</span>
          </div>
        </div>
      </div>
    );
  }

  // 2) File Received (done on disk)
  if (item.sourceType === 'file' && item.fileRecord) {
    const fileRecord = item.fileRecord;
    const fromLabel = item.deviceName ? `from ${item.deviceName}` : 'Mac folder';
    return (
      <div className="v2-feed-row v2-feed-row--received">
        <div
          className={`v2-feed-card v2-feed-card--received ${isSelected ? 'v2-feed-card--selected' : ''}`}
          onClick={(e) => {
            if (!selectionMode) return;
            if ((e.target as HTMLElement).closest('button, input')) return;
            onSelectFile(fileRecord.id, {
              shiftKey: e.shiftKey,
              metaKey: e.metaKey || e.ctrlKey,
            });
          }}
          onContextMenu={(e) => {
            if (!isElectron || !fileRecord.diskPath) return;
            e.preventDefault();
            onOpenContextMenu(fileRecord);
          }}
        >
          <div className="v2-feed-top">
            {selectionMode && (
              <input
                type="checkbox"
                className="file-checkbox"
                checked={isSelected}
                onChange={(e) =>
                  onSelectFile(fileRecord.id, {
                    shiftKey: (e.nativeEvent as MouseEvent).shiftKey,
                    fromCheckbox: true,
                  })
                }
                onClick={(e) => e.stopPropagation()}
                aria-label={`Select ${fileRecord.name}`}
              />
            )}
            <span className="v2-feed-badge v2-feed-badge--file">
              {thumbnailUrl ? (
                <img src={thumbnailUrl} alt="" className="file-item-thumb" loading="lazy" />
              ) : (
                <FileTypeIcon name={fileRecord.name} />
              )}
            </span>
            <div className="v2-feed-main">
              <div className="v2-feed-title" title={fileRecord.name}>
                {fileRecord.name}
              </div>
              <div className="v2-feed-meta">
                {dirIcon}
                <span>
                  {fromLabel} · {formatBytes(fileRecord.size)} ·{' '}
                  {formatRelativeTime(fileRecord.receivedAt)}
                </span>
              </div>
            </div>
            {isElectron && fileRecord.diskPath && (
              <div className="v2-feed-actions">
                <button
                  type="button"
                  className="v2-row-action-btn"
                  onClick={() => {
                    if (fileRecord.diskPath) revealInDefaultApp(fileRecord.diskPath);
                  }}
                  aria-label={`Preview ${fileRecord.name}`}
                  title="Preview file"
                >
                  <Eye size={14} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  className="v2-row-action-btn"
                  onClick={() => {
                    if (fileRecord.diskPath) showInFinder(fileRecord.diskPath);
                  }}
                  aria-label={`Reveal ${fileRecord.name} in Finder`}
                  title="Reveal in Finder"
                >
                  <Folder size={14} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  className="v2-row-action-btn"
                  disabled={!canSendToPhone}
                  onClick={() => {
                    if (fileRecord.diskPath) onSendFile(fileRecord.diskPath);
                  }}
                  aria-label={`Send ${fileRecord.name} to phone`}
                  title={canSendToPhone ? 'Send to device' : 'Connect a phone first'}
                >
                  <Send size={14} strokeWidth={2} />
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 3) Outgoing File Push (Mac -> Phone)
  if (item.sourceType === 'push') {
    const isSending = item.status === 'sending';
    const isWaiting = item.status === 'waiting';
    const pct = item.progress?.pct ?? 0;
    const speed = formatSpeed(item.progress?.speedBps);
    const eta = formatEta(item.progress?.etaSec);
    return (
      <div className="v2-feed-row v2-feed-row--sent">
        <div className="v2-feed-card v2-feed-card--sent v2-feed-card--progress">
          <div className="v2-feed-top">
            <span className="v2-feed-badge v2-feed-badge--file">
              <FileTypeIcon name={item.name ?? ''} />
            </span>
            <div className="v2-feed-main">
              <div className="v2-feed-title" title={item.name}>
                {item.name}
              </div>
              <div className="v2-feed-meta">
                {dirIcon}
                <span>
                  to {item.deviceName ?? 'Phone'} · {formatBytes(item.size ?? 0)}
                </span>
                {item.status === 'done' && (
                  <span className="v2-delivered-badge">
                    <Check size={11} strokeWidth={2.5} />
                    downloaded
                  </span>
                )}
                {item.status === 'cancelled' && <span className="v2-muted-tag">cancelled</span>}
                {item.status === 'failed' && <span className="v2-error-tag">failed</span>}
              </div>
            </div>
            {(isSending || isWaiting) && (
              <button
                type="button"
                className="v2-row-action-btn"
                onClick={() => onCancelPush(item.sourceId)}
                aria-label={`Cancel sending ${item.name ?? 'file'}`}
                title="Cancel transfer"
              >
                <X size={14} strokeWidth={2} />
              </button>
            )}
          </div>
          {isSending && (
            <>
              <div className="v2-progress-track">
                <div className="v2-progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <div className="v2-feed-progress-foot">
                <span>{pct}%</span>
                <span>{[speed, eta].filter(Boolean).join(' · ') || 'Sending…'}</span>
              </div>
            </>
          )}
          {isWaiting && <div className="v2-feed-wait-hint">Waiting for phone to download…</div>}
        </div>
      </div>
    );
  }

  // 4) Text Message (Received or Sent)
  const text = item.text ?? '';
  const urls = findValidHttpUrls(text);
  const firstUrl = urls[0];

  return (
    <div className={`v2-feed-row ${isReceived ? 'v2-feed-row--received' : 'v2-feed-row--sent'}`}>
      <div
        className={`v2-feed-card ${isReceived ? 'v2-feed-card--received' : 'v2-feed-card--sent'}`}
      >
        <div className="v2-feed-top v2-feed-top--text">
          <span
            className={`v2-feed-badge ${isReceived ? 'v2-feed-badge--msg-in' : 'v2-feed-badge--msg-out'}`}
          >
            <MessageSquare size={15} strokeWidth={2} />
          </span>
          <div className="v2-feed-main">
            <div className="v2-feed-meta">
              {dirIcon}
              <span>
                {isReceived
                  ? `from ${item.deviceName ?? 'Phone'} · ${formatClockTime(item.timestamp)}`
                  : `to ${item.deviceName ?? 'Phone'} ·`}
              </span>
              {!isReceived && (
                <span className="v2-delivered-badge">
                  <Check size={11} strokeWidth={2.5} />
                  delivered
                </span>
              )}
            </div>
            {renderSafeMessageBody(text)}
          </div>
          <div className="v2-feed-actions">
            <button
              type="button"
              className="v2-text-action-btn"
              onClick={() => onCopyText(text)}
              aria-label="Copy message text"
              title="Copy text"
            >
              <Copy size={13} strokeWidth={2} />
              {isReceived && <span>Copy</span>}
            </button>
            {isReceived && firstUrl && (
              <button
                type="button"
                className="v2-text-action-btn"
                onClick={() => onOpenUrl(firstUrl)}
                aria-label={`Open ${firstUrl}`}
                title="Open link in browser"
              >
                <ExternalLink size={13} strokeWidth={2} />
                <span>Open</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
