import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Inbox, Search, Send, Trash2 } from 'lucide-react';
import type { ActivityItem, ReceivedFile } from '@droplan/types';
import { formatDaySeparator, getLocalDayKey } from '../../utils/time';
import { isMediaThumbnailSupported } from '../FileList';
import { ActivityItemRow } from './ActivityItemRow';

const PAGE_SIZE = 200;

interface Props {
  items: ActivityItem[];
  totalUnfilteredCount: number;
  connectedDevicesCount: number;
  canSendToPhone: boolean;
  selectionMode: boolean;
  selectedIds: Set<string>;
  allVisibleSelected: boolean;
  onToggleSelectAll: () => void;
  onSelectFile: (
    fileId: string,
    opts: { shiftKey?: boolean; metaKey?: boolean; fromCheckbox?: boolean }
  ) => void;
  onOpenContextMenu: (file: ReceivedFile, selectedPaths: string[]) => void;
  onSendFilePaths: (paths: string[]) => void;
  onDeleteSelected: () => Promise<void>;
  singleTrashTarget?: ReceivedFile | null;
  onConfirmSingleTrash?: (file: ReceivedFile) => Promise<void>;
  onCancelSingleTrash?: () => void;
  onClearSelection: () => void;
  onClearFilters: () => void;
  onCopyText: (text: string) => void;
  onOpenUrl: (url: string) => void;
  onCancelPush: (token: string) => void;
}

const isElectron = typeof window !== 'undefined' && Boolean(window.electron);

/** Scrollable chronological feed with day separators, smart auto-scroll, 200-cap pagination, and batch actions. */
export function ActivityFeed({
  items,
  totalUnfilteredCount,
  connectedDevicesCount,
  canSendToPhone,
  selectionMode,
  selectedIds,
  allVisibleSelected,
  onToggleSelectAll,
  onSelectFile,
  onOpenContextMenu,
  onSendFilePaths,
  onDeleteSelected,
  singleTrashTarget = null,
  onConfirmSingleTrash,
  onCancelSingleTrash,
  onClearSelection,
  onClearFilters,
  onCopyText,
  onOpenUrl,
  onCancelPush,
}: Props): JSX.Element {
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [newBelowCount, setNewBelowCount] = useState(0);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const prevLengthRef = useRef(items.length);
  const lastAnnouncedIdRef = useRef<string | null>(null);
  const lastAnnouncedAtRef = useRef(0);

  const hiddenCount = Math.max(0, items.length - visibleLimit);
  const visibleItems = useMemo(
    () => (hiddenCount > 0 ? items.slice(hiddenCount) : items),
    [items, hiddenCount]
  );

  // Lazy-fetch native macOS thumbnails for visible received files
  useEffect(() => {
    if (!isElectron) return;
    const pending = visibleItems.filter(
      (i) =>
        i.sourceType === 'file' &&
        Boolean(i.diskPath) &&
        isMediaThumbnailSupported(i.name ?? '') &&
        !(i.sourceId in thumbnails)
    );
    if (pending.length === 0) return;

    let cancelled = false;
    for (const item of pending) {
      if (!item.diskPath) continue;
      void window.electron?.invoke('app:getFileThumbnail', item.diskPath).then((dataUrl) => {
        if (cancelled) return;
        const resolved = typeof dataUrl === 'string' ? dataUrl : '';
        setThumbnails((prev) =>
          item.sourceId in prev ? prev : { ...prev, [item.sourceId]: resolved }
        );
      });
    }
    return () => {
      cancelled = true;
    };
  }, [visibleItems, thumbnails]);

  // Auto-scroll when near bottom; otherwise show "N new" pill
  useEffect(() => {
    const delta = items.length - prevLengthRef.current;
    prevLengthRef.current = items.length;
    if (delta <= 0) return;

    if (isNearBottomRef.current) {
      setNewBelowCount(0);
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    } else {
      setNewBelowCount((c) => c + delta);
    }
  }, [items.length]);

  // Initial scroll to bottom
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  // Throttled polite screen-reader announcement strictly for finished incoming items
  useEffect(() => {
    const latest = items[items.length - 1];
    if (!latest || latest.direction !== 'received' || latest.status !== 'done') return;
    if (latest.id === lastAnnouncedIdRef.current) return;
    const now = Date.now();
    if (now - lastAnnouncedAtRef.current < 1500) return;
    lastAnnouncedIdRef.current = latest.id;
    lastAnnouncedAtRef.current = now;
    setLiveAnnouncement(
      latest.kind === 'file'
        ? `Received file ${latest.name ?? ''}`
        : `Received message from ${latest.deviceName ?? 'Phone'}`
    );
  }, [items]);

  const selectedFiles = useMemo(
    () =>
      items
        .filter((i) => i.sourceType === 'file' && selectedIds.has(i.sourceId) && i.fileRecord)
        .map((i) => i.fileRecord)
        .filter((f): f is ReceivedFile => Boolean(f)),
    [items, selectedIds]
  );

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    isNearBottomRef.current = true;
    setNewBelowCount(0);
  };

  return (
    <div className="v2-feed-shell">
      <div className="v2-sr-only" aria-live="polite">
        {liveAnnouncement}
      </div>

      <div
        ref={scrollRef}
        className="v2-feed-scroll"
        role="log"
        aria-label="Activity feed"
        onScroll={(e) => {
          const el = e.currentTarget;
          const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          isNearBottomRef.current = near;
          if (near && newBelowCount > 0) setNewBelowCount(0);
        }}
      >
        {hiddenCount > 0 && (
          <div className="v2-feed-load-more">
            <button
              type="button"
              className="v2-chip"
              onClick={() => setVisibleLimit((l) => l + PAGE_SIZE)}
            >
              Load earlier ({hiddenCount} older)
            </button>
          </div>
        )}

        {items.length === 0 ? (
          <div className="v2-feed-empty">
            {totalUnfilteredCount === 0 ? (
              <>
                <span className="empty-icon">
                  <Inbox size={42} strokeWidth={1.5} />
                </span>
                <p>No activity yet</p>
                <small>
                  {connectedDevicesCount === 0
                    ? 'Scan the QR code or enter the PIN in the sidebar to connect a phone'
                    : 'Drag files here, pick files below, or share from your phone'}
                </small>
              </>
            ) : (
              <>
                <span className="empty-icon">
                  <Search size={36} strokeWidth={1.5} />
                </span>
                <p>No matching items</p>
                <button type="button" className="open-folder-btn" onClick={onClearFilters}>
                  Clear filters
                </button>
              </>
            )}
          </div>
        ) : (
          visibleItems.map((item, idx) => {
            const dayKey = getLocalDayKey(item.timestamp);
            const prevItem = idx > 0 ? visibleItems[idx - 1] : undefined;
            const prevDayKey = prevItem ? getLocalDayKey(prevItem.timestamp) : '';
            const showDay = idx === 0 || (dayKey !== '' && dayKey !== prevDayKey);

            return (
              <div key={item.id} className="v2-feed-entry">
                {showDay && (
                  <div className="v2-day-sep">
                    <span>{formatDaySeparator(item.timestamp)}</span>
                  </div>
                )}
                <ActivityItemRow
                  item={item}
                  thumbnailUrl={item.sourceType === 'file' ? thumbnails[item.sourceId] : undefined}
                  canSendToPhone={canSendToPhone}
                  selectionMode={selectionMode}
                  isSelected={item.sourceType === 'file' && selectedIds.has(item.sourceId)}
                  onSelectFile={onSelectFile}
                  onOpenContextMenu={(file) => {
                    const paths = selectedFiles
                      .map((f) => f.diskPath)
                      .filter((p): p is string => Boolean(p));
                    onOpenContextMenu(file, paths);
                  }}
                  onSendFile={(diskPath) => onSendFilePaths([diskPath])}
                  onCopyText={onCopyText}
                  onOpenUrl={onOpenUrl}
                  onCancelPush={onCancelPush}
                />
              </div>
            );
          })
        )}
      </div>

      {newBelowCount > 0 && (
        <button type="button" className="v2-new-pill" onClick={scrollToBottom}>
          <ArrowDown size={13} strokeWidth={2.2} />
          {newBelowCount} new
        </button>
      )}

      {singleTrashTarget && !selectionMode && (
        <div className="file-batch-bar" role="region" aria-label="Confirm move to Trash">
          <span className="file-batch-count">
            Move &ldquo;{singleTrashTarget.name}&rdquo; to Trash?
          </span>
          <div className="file-batch-actions">
            <button
              type="button"
              className="confirm-btn confirm-btn--yes"
              disabled={deletingBatch}
              onClick={async () => {
                if (onConfirmSingleTrash) {
                  setDeletingBatch(true);
                  try {
                    await onConfirmSingleTrash(singleTrashTarget);
                  } finally {
                    setDeletingBatch(false);
                  }
                }
              }}
            >
              Move to Trash
            </button>
            <button
              type="button"
              className="confirm-btn confirm-btn--no"
              onClick={() => onCancelSingleTrash?.()}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {selectionMode && (
        <div className="file-batch-bar" role="region" aria-label="Selected files actions">
          {confirmBatchDelete && selectedFiles.length > 0 ? (
            <>
              <span className="file-batch-count">
                Move {selectedFiles.length} {selectedFiles.length === 1 ? 'file' : 'files'} to
                Trash?
              </span>
              <div className="file-batch-actions">
                <button
                  type="button"
                  className="confirm-btn confirm-btn--yes"
                  disabled={deletingBatch}
                  onClick={async () => {
                    setConfirmBatchDelete(false);
                    setDeletingBatch(true);
                    try {
                      await onDeleteSelected();
                    } finally {
                      setDeletingBatch(false);
                    }
                  }}
                >
                  {deletingBatch ? 'Moving…' : 'Move to Trash'}
                </button>
                <button
                  type="button"
                  className="confirm-btn confirm-btn--no"
                  disabled={deletingBatch}
                  onClick={() => setConfirmBatchDelete(false)}
                >
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="file-batch-left">
                <span className="file-batch-count">{selectedFiles.length} selected</span>
                <button
                  type="button"
                  className="file-batch-link"
                  disabled={deletingBatch}
                  onClick={onToggleSelectAll}
                  title={allVisibleSelected ? 'Deselect visible files' : 'Select all visible files'}
                >
                  {allVisibleSelected ? 'Deselect all' : 'Select all'}
                </button>
                <button
                  type="button"
                  className="file-batch-link"
                  disabled={selectedFiles.length === 0 || deletingBatch}
                  onClick={() => {
                    setConfirmBatchDelete(false);
                    onClearSelection();
                  }}
                  title="Clear current selection"
                >
                  Clear
                </button>
              </div>
              <div className="file-batch-actions">
                {isElectron && (
                  <button
                    type="button"
                    className="file-batch-btn file-batch-btn--primary"
                    disabled={
                      !canSendToPhone ||
                      selectedFiles.length === 0 ||
                      selectedFiles.every((f) => !f.diskPath) ||
                      deletingBatch
                    }
                    onClick={() => {
                      const paths = selectedFiles
                        .map((f) => f.diskPath)
                        .filter((p): p is string => Boolean(p));
                      if (paths.length > 0) onSendFilePaths(paths);
                    }}
                    title={
                      canSendToPhone ? 'Send selected files to phone' : 'Connect a phone first'
                    }
                  >
                    <Send size={13} strokeWidth={2} />
                    Send to Phone
                  </button>
                )}
                <button
                  type="button"
                  className="file-batch-btn file-batch-btn--danger"
                  disabled={selectedFiles.length === 0 || deletingBatch}
                  onClick={() => setConfirmBatchDelete(true)}
                  title="Move selected files to Trash"
                >
                  <Trash2 size={13} strokeWidth={2} />
                  Delete
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
