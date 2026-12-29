import { useEffect, useRef, useState, type JSX, type MouseEvent as ReactMouseEvent } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Files,
  FolderOpen,
  X,
} from 'lucide-react';
import type { ConnectedDevice, PushSourceRef, ReceivedFile, TransferItem } from '@droplan/types';
import type { TransferGroupEntry } from '../../hooks/useActivityFeed';
import { formatBytes, formatSpeed } from '../../hooks/useDropLanController';
import { formatClockTime, formatEta } from '../../utils/time';
import { FileTypeIcon } from '../FileTypeIcon';
import { ReceivedFileActions } from './ReceivedFileActions';

interface Props {
  group: TransferGroupEntry;
  expanded: boolean;
  devices?: ConnectedDevice[];
  thumbnails: Record<string, string>;
  selectionMode: boolean;
  selectedIds: Set<string>;
  onToggleExpand: (groupId: string) => void;
  onToggleGroupSelect: (fileIds: string[]) => void;
  onSelectFile: (
    fileId: string,
    opts: { shiftKey?: boolean; metaKey?: boolean; fromCheckbox?: boolean }
  ) => void;
  onOpenContextMenu: (file: ReceivedFile) => void;
  onOpenFolder: () => void;
  onSendToTargets: (
    items: PushSourceRef[],
    targetDeviceIds: string[],
    sendAllIfUnattributed: boolean
  ) => void;
  onRequestTrash: (file: ReceivedFile) => void;
  onCancelPush: (token: string) => void;
  onCancelBatch: (tokens: string[]) => void;
  onPreview: (fileId: string) => void;
  onOpenFile: (fileId: string) => void;
  onShowInFinder: (fileId: string) => void;
}

function hasElectron(): boolean {
  return typeof window !== 'undefined' && Boolean(window.electron);
}

function renderSentGroupStatus(group: TransferGroupEntry): JSX.Element {
  if (group.activeCount > 0) {
    return <span className="v2-card-status">Sending · {group.pct}%</span>;
  }
  if (group.waitingCount > 0) {
    return <span className="v2-card-status">Waiting for phone to download</span>;
  }
  if (group.doneCount === group.items.length) {
    return (
      <span className="v2-card-status v2-delivered-badge">
        <Check size={11} strokeWidth={2.5} aria-hidden="true" />
        Delivered
      </span>
    );
  }
  if (group.cancelledCount === group.items.length) {
    return <span className="v2-card-status v2-muted-tag">Cancelled</span>;
  }
  if (group.failedCount === group.items.length) {
    return <span className="v2-card-status v2-error-tag">Failed</span>;
  }
  if (group.doneCount > 0) {
    return (
      <span className="v2-card-status v2-delivered-badge">
        <Check size={11} strokeWidth={2.5} aria-hidden="true" />
        {group.doneCount} Delivered
      </span>
    );
  }
  return <span className="v2-card-status v2-muted-tag">Cancelled</span>;
}

function renderMixedMemberStatus(member: TransferItem): JSX.Element {
  if (member.status === 'done') {
    return (
      <span className="v2-delivered-badge">
        <Check size={11} strokeWidth={2.5} aria-hidden="true" />
        Delivered
      </span>
    );
  }
  if (member.status === 'failed') return <span className="v2-error-tag">Failed</span>;
  if (member.status === 'cancelled') return <span className="v2-muted-tag">Cancelled</span>;
  if (member.status === 'waiting') return <span>Waiting for phone to download</span>;
  return <span>Sending · {member.progress?.pct ?? 0}%</span>;
}

/** Collapsible group card for received batches (5s window) and sent push batches. */
export function TransferGroupCard({
  group,
  expanded,
  devices = [],
  thumbnails,
  selectionMode,
  selectedIds,
  onToggleExpand,
  onToggleGroupSelect,
  onSelectFile,
  onOpenContextMenu,
  onOpenFolder,
  onSendToTargets,
  onRequestTrash,
  onCancelPush,
  onCancelBatch,
  onPreview,
  onOpenFile,
  onShowInFinder,
}: Props): JSX.Element {
  const headerCheckboxRef = useRef<HTMLInputElement | null>(null);
  const previewTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const [openMenuItemId, setOpenMenuItemId] = useState<string | null>(null);
  const isElectron = hasElectron();
  const isReceived = group.direction === 'received';
  const bodyId = `v2-grp-body-${group.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  const receivedFileIds = isReceived ? group.items.map((i) => i.sourceId).filter(Boolean) : [];
  const selectedMemberCount = receivedFileIds.filter((id) => selectedIds.has(id)).length;
  const allMembersSelected =
    receivedFileIds.length > 0 && selectedMemberCount === receivedFileIds.length;
  const someMembersSelected = selectedMemberCount > 0 && !allMembersSelected;

  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = someMembersSelected;
    }
  }, [someMembersSelected]);

  const activePushTokens = !isReceived
    ? group.items
        .filter((i) => i.status === 'sending' || i.status === 'waiting')
        .map((i) => i.sourceId)
    : [];

  const titleText = `${group.items.length} files · ${formatBytes(group.totalSize)}`;
  const timeStr = formatClockTime(group.timestamp);
  const dirLabel = isReceived
    ? `From ${group.deviceName ?? 'Phone'}${timeStr ? ` · ${timeStr}` : ''}`
    : `To ${group.deviceName ?? 'Phone'}${timeStr ? ` · ${timeStr}` : ''}`;

  const previewNames = group.items
    .slice(0, 2)
    .map((i) => i.name ?? '')
    .filter(Boolean);
  const extraCount = Math.max(0, group.items.length - 2);
  const previewLine =
    extraCount > 0 ? `${previewNames.join(', ')} +${extraCount} more` : previewNames.join(', ');

  const allSentDone = !isReceived && group.doneCount === group.items.length;

  return (
    <div
      className={`v2-feed-row ${isReceived ? 'v2-feed-row--received' : 'v2-feed-row--sent'} ${
        openMenuItemId ? 'v2-feed-row--menu-open' : ''
      }`}
      role="listitem"
    >
      <div
        data-group-id={group.id}
        className={`v2-feed-card v2-group-card v2-feed-card--responsive ${
          isReceived ? 'v2-feed-card--received' : 'v2-feed-card--sent'
        } ${allMembersSelected ? 'v2-feed-card--selected' : ''}`}
      >
        <div className="v2-card-header">
          <span className="v2-card-header-left">
            {isReceived ? (
              <ArrowDownLeft
                size={12}
                strokeWidth={2.2}
                className="v2-dir-arrow--in"
                aria-hidden="true"
              />
            ) : (
              <ArrowUpRight
                size={12}
                strokeWidth={2.2}
                className="v2-dir-arrow--out"
                aria-hidden="true"
              />
            )}
            <span>{dirLabel}</span>
          </span>
          {!isReceived && renderSentGroupStatus(group)}
        </div>

        <div className="v2-group-header-row">
          {selectionMode && isReceived && (
            <input
              ref={headerCheckboxRef}
              type="checkbox"
              className="file-checkbox"
              checked={allMembersSelected}
              onChange={() => onToggleGroupSelect(receivedFileIds)}
              aria-label={`Select all ${group.items.length} files from ${group.deviceName ?? 'Phone'}`}
            />
          )}

          <button
            type="button"
            className="v2-group-header-btn"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={() => onToggleExpand(group.id)}
          >
            <span
              className={`v2-group-chevron ${expanded ? 'v2-group-chevron--open' : ''}`}
              aria-hidden="true"
            >
              <ChevronRight size={15} strokeWidth={2.2} />
            </span>
            <span
              className={`v2-feed-badge ${
                isReceived ? 'v2-feed-badge--file' : 'v2-feed-badge--msg-out'
              }`}
            >
              <Files size={16} strokeWidth={1.9} />
            </span>
            <span className="v2-feed-main">
              <span className="v2-feed-title" title={titleText}>
                {titleText}
              </span>
            </span>
          </button>

          {isReceived && isElectron && (
            <button
              type="button"
              className="v2-group-secondary-btn"
              onClick={(e) => {
                e.stopPropagation();
                onOpenFolder();
              }}
              aria-label="Open folder"
              title="Open DropLAN folder"
            >
              <FolderOpen size={13} strokeWidth={2} aria-hidden="true" />
              Open folder
            </button>
          )}

          {!isReceived && activePushTokens.length > 0 && (
            <button
              type="button"
              className="v2-group-secondary-btn"
              onClick={(e) => {
                e.stopPropagation();
                onCancelBatch(activePushTokens);
              }}
              aria-label="Cancel all files in group"
              title="Cancel all transfers in this batch"
            >
              <X size={13} strokeWidth={2} aria-hidden="true" />
              Cancel all
            </button>
          )}
        </div>

        {!isReceived && group.activeCount > 0 && (
          <>
            <div className="v2-progress-track">
              <div className="v2-progress-fill" style={{ width: `${group.pct}%` }} />
            </div>
            <div className="v2-feed-progress-foot">
              <span>{group.pct}%</span>
              <span>
                {[formatSpeed(group.speedBps), formatEta(group.etaSec)]
                  .filter(Boolean)
                  .join(' · ') || 'Sending…'}
              </span>
            </div>
          </>
        )}

        {!expanded && previewLine && (
          <div className="v2-group-preview" title={previewLine}>
            {previewLine}
          </div>
        )}

        <div
          id={bodyId}
          className={`v2-group-collapse ${expanded ? 'v2-group-collapse--open' : ''}`}
          aria-hidden={!expanded}
        >
          <div className="v2-group-collapse-inner">
            <div className="v2-group-list" role="list">
              {group.items.map((member) => {
                if (isReceived && member.fileRecord) {
                  const fileRecord = member.fileRecord;
                  const thumbUrl = thumbnails[fileRecord.id];
                  const isSel = selectedIds.has(fileRecord.id);
                  const canPreview = isElectron && Boolean(fileRecord.diskPath) && !selectionMode;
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
                    const fileId = fileRecord.id;
                    const timer = setTimeout(() => {
                      previewTimersRef.current.delete(timer);
                      onPreview(fileId);
                    }, 200);
                    previewTimersRef.current.add(timer);
                  };
                  const openFile = () => {
                    if (!canPreview) return;
                    clearPendingPreviews();
                    onOpenFile(fileRecord.id);
                  };
                  const rowMenuOpen = openMenuItemId === member.id;

                  return (
                    <div
                      key={member.id}
                      role="listitem"
                      className={`v2-group-row ${canPreview ? 'v2-group-row--interactive' : ''} ${
                        isSel ? 'v2-group-row--selected' : ''
                      } ${rowMenuOpen ? 'v2-group-row--menu-open' : ''}`}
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
                      {selectionMode && (
                        <input
                          type="checkbox"
                          className="file-checkbox"
                          checked={isSel}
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
                        className={`v2-group-row-icon ${canPreview ? 'v2-preview-trigger' : ''}`}
                        title={canPreview ? 'Preview' : undefined}
                        onClick={canPreview ? schedulePreview : undefined}
                      >
                        {thumbUrl ? (
                          <img src={thumbUrl} alt="" className="file-item-thumb" loading="lazy" />
                        ) : (
                          <FileTypeIcon name={fileRecord.name} />
                        )}
                      </span>
                      <div className="v2-group-row-info">
                        <div
                          className={`v2-group-row-name ${canPreview ? 'v2-preview-trigger' : ''}`}
                          title={fileRecord.name}
                          onClick={canPreview ? schedulePreview : undefined}
                        >
                          {fileRecord.name}
                        </div>
                        <div className="v2-feed-meta">{formatBytes(fileRecord.size)}</div>
                      </div>
                      {isElectron && fileRecord.diskPath && (
                        <ReceivedFileActions
                          file={fileRecord}
                          devices={devices}
                          iconSize={13}
                          onPreview={onPreview}
                          onOpenFile={onOpenFile}
                          onShowInFinder={onShowInFinder}
                          onSendToTargets={onSendToTargets}
                          onRequestTrash={onRequestTrash}
                          onMenuOpenChange={(isOpen) =>
                            setOpenMenuItemId((prev) =>
                              isOpen ? member.id : prev === member.id ? null : prev
                            )
                          }
                        />
                      )}
                    </div>
                  );
                }

                const canCancelMember = member.status === 'sending' || member.status === 'waiting';
                return (
                  <div key={member.id} role="listitem" className="v2-group-row">
                    <span className="v2-group-row-icon">
                      <FileTypeIcon name={member.name ?? ''} />
                    </span>
                    <div className="v2-group-row-info">
                      <div className="v2-group-row-name" title={member.name}>
                        {member.name}
                      </div>
                      <div className="v2-feed-meta">
                        <span>{formatBytes(member.size ?? 0)}</span>
                        {!allSentDone && (
                          <>
                            <span>·</span>
                            {renderMixedMemberStatus(member)}
                          </>
                        )}
                      </div>
                      {member.status === 'failed' && member.error && (
                        <div className="v2-error-reason">{member.error}</div>
                      )}
                    </div>
                    {canCancelMember && (
                      <button
                        type="button"
                        className="v2-row-action-btn"
                        onClick={() => onCancelPush(member.sourceId)}
                        aria-label={`Cancel sending ${member.name ?? 'file'}`}
                        title="Cancel"
                      >
                        <X size={13} strokeWidth={2} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
