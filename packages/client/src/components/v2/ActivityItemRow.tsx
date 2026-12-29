import { useRef, useState, type JSX, type MouseEvent as ReactMouseEvent } from 'react';
import type { ActivityItem, ConnectedDevice, PushSourceRef, ReceivedFile } from '@droplan/types';
import { ArrowDownLeft, ArrowUpRight, Check, Copy, ExternalLink, X } from 'lucide-react';
import { FileTypeIcon } from '../FileTypeIcon';
import { formatBytes, formatSpeed } from '../../hooks/useDropLanController';
import { formatClockTime, formatEta, formatRelativeTime } from '../../utils/time';
import { findValidHttpUrls, splitTextForUrls } from '../../utils/url';
import { openFileById, previewFileById, showInFinder } from '../../utils/fileActions';
import { ReceivedFileActions } from './ReceivedFileActions';

interface Props {
  item: ActivityItem;
  devices?: ConnectedDevice[];
  thumbnailUrl?: string;
  selectionMode: boolean;
  isSelected: boolean;
  onSelectFile: (
    fileId: string,
    opts: { shiftKey?: boolean; metaKey?: boolean; fromCheckbox?: boolean }
  ) => void;
  onOpenContextMenu: (file: ReceivedFile) => void;
  onSendToTargets: (
    items: PushSourceRef[],
    targetDeviceIds: string[],
    sendAllIfUnattributed: boolean
  ) => void;
  onRequestTrash: (file: ReceivedFile) => void;
  onCopyText: (text: string) => void;
  onOpenUrl: (url: string) => void;
  onCancelPush: (token: string) => void;
}

function hasElectron(): boolean {
  return typeof window !== 'undefined' && Boolean(window.electron);
}

function renderSafeTextBody(text: string): JSX.Element {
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

function renderSentStatus(status: ActivityItem['status'], pct?: number): JSX.Element {
  if (status === 'sending') {
    return <span className="v2-card-status">Sending · {pct ?? 0}%</span>;
  }
  if (status === 'waiting') {
    return <span className="v2-card-status">Waiting for phone to download</span>;
  }
  if (status === 'done') {
    return (
      <span className="v2-card-status v2-delivered-badge">
        <Check size={11} strokeWidth={2.5} aria-hidden="true" />
        Delivered
      </span>
    );
  }
  if (status === 'cancelled') {
    return <span className="v2-card-status v2-muted-tag">Cancelled</span>;
  }
  return <span className="v2-card-status v2-error-tag">Failed</span>;
}

/** Single chronological feed row handling received/sent files, text transfers, and live transfers. */
export function ActivityItemRow({
  item,
  devices = [],
  thumbnailUrl,
  selectionMode,
  isSelected,
  onSelectFile,
  onOpenContextMenu,
  onSendToTargets,
  onRequestTrash,
  onCopyText,
  onOpenUrl,
  onCancelPush,
}: Props): JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const previewTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const isReceived = item.direction === 'received';
  const dirIcon = isReceived ? (
    <ArrowDownLeft size={12} strokeWidth={2.2} className="v2-dir-arrow--in" aria-hidden="true" />
  ) : (
    <ArrowUpRight size={12} strokeWidth={2.2} className="v2-dir-arrow--out" aria-hidden="true" />
  );

  // 1) In-flight Upload (Phone -> Mac)
  if (item.sourceType === 'upload') {
    const pct = item.progress?.pct ?? 0;
    const speed = formatSpeed(item.progress?.speedBps);
    const eta = formatEta(item.progress?.etaSec);
    const timeStr = formatClockTime(item.timestamp);
    return (
      <div className="v2-feed-row v2-feed-row--received" role="listitem">
        <div className="v2-feed-card v2-feed-card--received v2-feed-card--responsive v2-feed-card--progress">
          <div className="v2-card-header">
            <span className="v2-card-header-left">
              {dirIcon}
              <span>
                From {item.deviceName ?? 'Phone'}
                {timeStr ? ` · ${timeStr}` : ''}
              </span>
            </span>
            <span className="v2-card-status">Receiving · {pct}%</span>
          </div>
          <div className="v2-feed-top">
            <span className="v2-feed-badge v2-feed-badge--file">
              <FileTypeIcon name={item.name ?? ''} />
            </span>
            <div className="v2-feed-main">
              <div className="v2-feed-title" title={item.name}>
                {item.name}
              </div>
              <div className="v2-feed-meta">{formatBytes(item.size ?? 0)}</div>
            </div>
          </div>
          <div className="v2-progress-track">
            <div className="v2-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="v2-feed-progress-foot">
            <span>{pct}%</span>
            <span>{[speed, eta].filter(Boolean).join(' · ') || 'Receiving…'}</span>
          </div>
        </div>
      </div>
    );
  }

  // 2) File Received (done on disk)
  if (item.sourceType === 'file' && item.fileRecord) {
    const fileRecord = item.fileRecord;
    const isElectron = hasElectron();
    const canPreview = isElectron && Boolean(fileRecord.diskPath) && !selectionMode;
    const timeStr = formatClockTime(fileRecord.receivedAt);
    const sourceLabel = item.deviceName
      ? `From ${item.deviceName}${timeStr ? ` · ${timeStr}` : ''}`
      : 'In DropLAN folder';

    const clearPendingPreviews = () => {
      for (const timer of previewTimersRef.current) {
        clearTimeout(timer);
      }
      previewTimersRef.current.clear();
    };

    const schedulePreview = (e: ReactMouseEvent) => {
      if (!canPreview) return;
      if (e.detail >= 2) {
        clearPendingPreviews();
        return;
      }
      const timer = setTimeout(() => {
        previewTimersRef.current.delete(timer);
        previewFileById(fileRecord.id);
      }, 200);
      previewTimersRef.current.add(timer);
    };

    const openFile = () => {
      if (!canPreview) return;
      clearPendingPreviews();
      openFileById(fileRecord.id);
    };

    return (
      <div
        className={`v2-feed-row v2-feed-row--received ${menuOpen ? 'v2-feed-row--menu-open' : ''}`}
        role="listitem"
      >
        <div
          className={`v2-feed-card v2-feed-card--received v2-feed-card--responsive ${
            canPreview ? 'v2-feed-card--interactive' : ''
          } ${isSelected ? 'v2-feed-card--selected' : ''}`}
          tabIndex={canPreview ? 0 : undefined}
          onClick={(e) => {
            if (!selectionMode) return;
            if ((e.target as HTMLElement).closest('button, input')) return;
            onSelectFile(fileRecord.id, {
              shiftKey: e.shiftKey,
              metaKey: e.metaKey || e.ctrlKey,
            });
          }}
          onDoubleClick={(e) => {
            if (!canPreview) return;
            if ((e.target as HTMLElement).closest('button, input')) return;
            openFile();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.target === e.currentTarget && canPreview) {
              openFile();
            }
          }}
          onContextMenu={(e) => {
            if (!isElectron || !fileRecord.diskPath) return;
            e.preventDefault();
            onOpenContextMenu(fileRecord);
          }}
        >
          <div className="v2-card-header">
            <span className="v2-card-header-left">
              {dirIcon}
              <span>{sourceLabel}</span>
            </span>
          </div>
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
            <span
              className={`v2-feed-badge v2-feed-badge--file ${canPreview ? 'v2-preview-trigger' : ''}`}
              title={canPreview ? 'Preview' : undefined}
              onClick={canPreview ? schedulePreview : undefined}
            >
              {thumbnailUrl ? (
                <img src={thumbnailUrl} alt="" className="file-item-thumb" loading="lazy" />
              ) : (
                <FileTypeIcon name={fileRecord.name} />
              )}
            </span>
            <div className="v2-feed-main">
              <div
                className={`v2-feed-title ${canPreview ? 'v2-preview-trigger' : ''}`}
                title={fileRecord.name}
                onClick={canPreview ? schedulePreview : undefined}
              >
                {fileRecord.name}
              </div>
              <div className="v2-feed-meta">
                <span>
                  {formatBytes(fileRecord.size)} · {formatRelativeTime(fileRecord.receivedAt)}
                </span>
              </div>
            </div>
            {isElectron && fileRecord.diskPath && (
              <ReceivedFileActions
                file={fileRecord}
                devices={devices}
                iconSize={14}
                onPreview={previewFileById}
                onOpenFile={openFileById}
                onShowInFinder={showInFinder}
                onSendToTargets={onSendToTargets}
                onRequestTrash={onRequestTrash}
                onMenuOpenChange={setMenuOpen}
              />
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
    const timeStr = formatClockTime(item.timestamp);

    return (
      <div className="v2-feed-row v2-feed-row--sent" role="listitem">
        <div className="v2-feed-card v2-feed-card--sent v2-feed-card--responsive v2-feed-card--progress">
          <div className="v2-card-header">
            <span className="v2-card-header-left">
              {dirIcon}
              <span>
                To {item.deviceName ?? 'Phone'}
                {timeStr ? ` · ${timeStr}` : ''}
              </span>
            </span>
            {renderSentStatus(item.status, pct)}
          </div>
          <div className="v2-feed-top">
            <span className="v2-feed-badge v2-feed-badge--file">
              <FileTypeIcon name={item.name ?? ''} />
            </span>
            <div className="v2-feed-main">
              <div className="v2-feed-title" title={item.name}>
                {item.name}
              </div>
              <div className="v2-feed-meta">
                <span>{formatBytes(item.size ?? 0)}</span>
              </div>
              {item.status === 'failed' && item.error && (
                <div className="v2-error-reason">{item.error}</div>
              )}
            </div>
            {(isSending || isWaiting) && (
              <button
                type="button"
                className="v2-row-action-btn"
                onClick={() => onCancelPush(item.sourceId)}
                aria-label={`Cancel sending ${item.name ?? 'file'}`}
                title="Cancel"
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
        </div>
      </div>
    );
  }

  // 4) Text Transfer (Received or Sent) — no leading icon tile, icon-only ghost actions
  const text = item.text ?? '';
  const urls = findValidHttpUrls(text);
  const firstUrl = urls[0];
  const timeStr = formatClockTime(item.timestamp);

  return (
    <div
      className={`v2-feed-row ${isReceived ? 'v2-feed-row--received' : 'v2-feed-row--sent'}`}
      role="listitem"
    >
      <div
        className={`v2-feed-card v2-feed-card--responsive ${
          isReceived ? 'v2-feed-card--received' : 'v2-feed-card--sent'
        }`}
      >
        <div className="v2-card-header">
          <span className="v2-card-header-left">
            {dirIcon}
            <span>
              {isReceived
                ? `From ${item.deviceName ?? 'Phone'}${timeStr ? ` · ${timeStr}` : ''}`
                : `To ${item.deviceName ?? 'Phone'}${timeStr ? ` · ${timeStr}` : ''}`}
            </span>
          </span>
          {!isReceived && renderSentStatus('done')}
        </div>
        <div className="v2-feed-top v2-feed-top--text">
          <div className="v2-feed-main">{renderSafeTextBody(text)}</div>
          <div className="v2-feed-actions">
            {isReceived && firstUrl && (
              <button
                type="button"
                className="v2-text-icon-btn"
                onClick={() => onOpenUrl(firstUrl)}
                aria-label={`Open ${firstUrl}`}
                title={firstUrl}
              >
                <ExternalLink size={14} strokeWidth={2} />
              </button>
            )}
            <button
              type="button"
              className="v2-text-icon-btn"
              onClick={() => onCopyText(text)}
              aria-label="Copy"
              title="Copy"
            >
              <Copy size={14} strokeWidth={2} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
