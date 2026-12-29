import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react';
import {
  CheckSquare,
  ChevronDown,
  Inbox,
  RotateCcw,
  Search,
  Send,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { ActivityItem, ConnectedDevice, PushSourceRef, ReceivedFile } from '@droplan/types';
import {
  groupTransferEntries,
  resolveGroupExpanded,
  type TransferFeedEntry,
} from '../../hooks/useActivityFeed';
import { formatDaySeparator, getLocalDayKey } from '../../utils/time';
import { openFileById, previewFileById, showInFinder } from '../../utils/fileActions';
import { isMediaThumbnailSupported } from '../FileList';
import { ActivityItemRow } from './ActivityItemRow';
import { TransferGroupCard } from './TransferGroupCard';

const PAGE_SIZE = 200;

interface Props {
  items: ActivityItem[];
  devices?: ConnectedDevice[];
  entries?: TransferFeedEntry[];
  totalUnfilteredCount: number;
  connectedDevicesCount: number;
  canSendToPhone: boolean;
  selectionMode: boolean;
  selectedIds: Set<string>;
  allVisibleSelected: boolean;
  groupExpandedMap?: ReadonlyMap<string, boolean>;
  onToggleGroupExpand?: (groupId: string, itemCount: number) => void;
  onToggleGroupSelect?: (fileIds: string[]) => void;
  onToggleSelectAll: () => void;
  onSelectFile: (
    fileId: string,
    opts: { shiftKey?: boolean; metaKey?: boolean; fromCheckbox?: boolean }
  ) => void;
  onOpenContextMenu: (file: ReceivedFile, selectedItems: PushSourceRef[]) => void;
  onOpenFolder?: () => void;
  onSendFilePaths: (items: PushSourceRef[]) => void;
  onSendToTargets?: (
    items: PushSourceRef[],
    targetDeviceIds: string[],
    sendAllIfUnattributed: boolean
  ) => void;
  onRequestTrash?: (file: ReceivedFile) => void;
  onDeleteSelected: () => Promise<void>;
  singleTrashTarget?: ReceivedFile | null;
  onConfirmSingleTrash?: (file: ReceivedFile) => Promise<void>;
  onCancelSingleTrash?: () => void;
  onClearSelection: () => void;
  onClearFilters: () => void;
  onCopyText: (text: string) => void;
  onOpenUrl: (url: string) => void;
  onCancelPush: (token: string) => void;
  onCancelBatch?: (tokens: string[]) => void;
}

const isElectron = typeof window !== 'undefined' && Boolean(window.electron);

const useIsomorphicLayoutEffect = typeof document !== 'undefined' ? useLayoutEffect : useEffect;

/** Scrollable newest-first Transfers feed with day separators, group cards, scroll preservation, and 200-cap pagination. */
export function ActivityFeed({
  items,
  devices = [],
  entries: entriesProp,
  totalUnfilteredCount,
  connectedDevicesCount,
  canSendToPhone,
  selectionMode,
  selectedIds,
  allVisibleSelected,
  groupExpandedMap: externalExpandedMap,
  onToggleGroupExpand,
  onToggleGroupSelect,
  onToggleSelectAll,
  onSelectFile,
  onOpenContextMenu,
  onOpenFolder,
  onSendFilePaths,
  onSendToTargets,
  onRequestTrash,
  onDeleteSelected,
  singleTrashTarget = null,
  onConfirmSingleTrash,
  onCancelSingleTrash,
  onClearSelection,
  onClearFilters,
  onCopyText,
  onOpenUrl,
  onCancelPush,
  onCancelBatch,
}: Props): JSX.Element {
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [localExpandedMap, setLocalExpandedMap] = useState<Map<string, boolean>>(() => new Map());

  const expandedMap = externalExpandedMap ?? localExpandedMap;
  const entries = useMemo(() => entriesProp ?? groupTransferEntries(items), [entriesProp, items]);

  const handleToggleExpand = (groupId: string, count: number) => {
    if (onToggleGroupExpand) {
      onToggleGroupExpand(groupId, count);
      return;
    }
    setLocalExpandedMap((prev) => {
      const next = new Map(prev);
      next.set(groupId, !resolveGroupExpanded(groupId, count, prev));
      return next;
    });
  };

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevScrollHeightRef = useRef(0);
  const prevFirstKeyRef = useRef<string | null>(null);
  const lastAnnouncedIdRef = useRef<string | null>(null);
  const lastAnnouncedAtRef = useRef(0);

  const hiddenCount = Math.max(0, entries.length - visibleLimit);
  const visibleEntries = useMemo(
    () => (hiddenCount > 0 ? entries.slice(0, visibleLimit) : entries),
    [entries, visibleLimit, hiddenCount]
  );

  // Preserve viewport scroll position when new transfers prepend at top while scrolled down
  useIsomorphicLayoutEffect(() => {
    const el = scrollRef.current;
    const firstKey = visibleEntries[0]?.key ?? null;
    if (
      el &&
      prevFirstKeyRef.current &&
      firstKey &&
      firstKey !== prevFirstKeyRef.current &&
      el.scrollTop > 40
    ) {
      const delta = el.scrollHeight - prevScrollHeightRef.current;
      if (delta > 0) el.scrollTop += delta;
    }
    if (el) prevScrollHeightRef.current = el.scrollHeight;
    prevFirstKeyRef.current = firstKey;
  }, [visibleEntries]);

  // Lazy-fetch native macOS thumbnails for visible received files (including inside groups)
  useEffect(() => {
    if (!isElectron) return;
    const candidates: ActivityItem[] = [];
    for (const entry of visibleEntries) {
      if (entry.type === 'item') candidates.push(entry.item);
      else candidates.push(...entry.items);
    }
    const pending = candidates.filter(
      (i) =>
        i.sourceType === 'file' &&
        Boolean(i.diskPath) &&
        isMediaThumbnailSupported(i.name ?? '') &&
        !(i.sourceId in thumbnails)
    );
    if (pending.length === 0) return;

    let cancelled = false;
    for (const item of pending) {
      void window.electron?.invoke('app:getFileThumbnail', item.sourceId).then((dataUrl) => {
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
  }, [visibleEntries, thumbnails]);

  // Throttled polite screen-reader announcement strictly for newest finished incoming transfer
  useEffect(() => {
    const newest = entries[0];
    if (!newest) return;
    if (newest.type === 'group') {
      if (newest.direction !== 'received') return;
      if (newest.id === lastAnnouncedIdRef.current) return;
      const now = Date.now();
      if (now - lastAnnouncedAtRef.current < 1500) return;
      lastAnnouncedIdRef.current = newest.id;
      lastAnnouncedAtRef.current = now;
      setLiveAnnouncement(
        `Received ${newest.items.length} files from ${newest.deviceName ?? 'Phone'}`
      );
      return;
    }

    const latest = newest.item;
    if (latest.direction !== 'received' || latest.status !== 'done') return;
    if (latest.id === lastAnnouncedIdRef.current) return;
    const now = Date.now();
    if (now - lastAnnouncedAtRef.current < 1500) return;
    lastAnnouncedIdRef.current = latest.id;
    lastAnnouncedAtRef.current = now;
    const fromDevice = latest.deviceName ? ` from ${latest.deviceName}` : '';
    setLiveAnnouncement(
      latest.kind === 'file'
        ? `Received ${latest.name ?? 'file'}${fromDevice}`
        : `Received text from ${latest.deviceName ?? 'Phone'}`
    );
  }, [entries]);

  const selectedFiles = useMemo(
    () =>
      items
        .filter((i) => i.sourceType === 'file' && selectedIds.has(i.sourceId) && i.fileRecord)
        .map((i) => i.fileRecord)
        .filter((f): f is ReceivedFile => Boolean(f)),
    [items, selectedIds]
  );

  const openContext = (file: ReceivedFile) => {
    const selected: PushSourceRef[] = selectedFiles
      .filter((f) => Boolean(f.diskPath))
      .map((f) => ({ fileId: f.id, name: f.name, size: f.size }));
    onOpenContextMenu(file, selected);
  };

  return (
    <div className="v2-feed-shell">
      <div className="v2-sr-only" aria-live="polite">
        {liveAnnouncement}
      </div>

      <div
        ref={scrollRef}
        className="v2-feed-scroll"
        role="list"
        aria-label="Transfers"
        onScroll={(e) => {
          prevScrollHeightRef.current = e.currentTarget.scrollHeight;
        }}
      >
        {entries.length === 0 ? (
          <div className="v2-feed-empty">
            {totalUnfilteredCount === 0 ? (
              <>
                <span className="empty-icon">
                  <Inbox size={42} strokeWidth={1.5} />
                </span>
                <p>No transfers yet</p>
                <small>
                  {connectedDevicesCount === 0
                    ? 'Scan the QR code or enter the PIN in the sidebar to connect a phone'
                    : 'Drag files here, attach below, or share from your phone'}
                </small>
              </>
            ) : (
              <>
                <span className="empty-icon">
                  <Search size={36} strokeWidth={1.5} />
                </span>
                <p>No transfers match</p>
                <button type="button" className="open-folder-btn" onClick={onClearFilters}>
                  <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
                  Clear filters
                </button>
              </>
            )}
          </div>
        ) : (
          visibleEntries.map((entry, idx) => {
            const dayKey = getLocalDayKey(entry.timestamp);
            const prevEntry = idx > 0 ? visibleEntries[idx - 1] : undefined;
            const prevDayKey = prevEntry ? getLocalDayKey(prevEntry.timestamp) : '';
            const showDay = idx === 0 || (dayKey !== '' && dayKey !== prevDayKey);

            return (
              <div key={entry.key} className="v2-feed-entry">
                {showDay && (
                  <div className="v2-day-sep" role="presentation">
                    <span>{formatDaySeparator(entry.timestamp)}</span>
                  </div>
                )}

                {entry.type === 'group' ? (
                  <TransferGroupCard
                    group={entry}
                    expanded={resolveGroupExpanded(entry.id, entry.items.length, expandedMap)}
                    devices={devices}
                    thumbnails={thumbnails}
                    selectionMode={selectionMode}
                    selectedIds={selectedIds}
                    onToggleExpand={(id) => handleToggleExpand(id, entry.items.length)}
                    onToggleGroupSelect={(ids) => onToggleGroupSelect?.(ids)}
                    onSelectFile={onSelectFile}
                    onOpenContextMenu={openContext}
                    onOpenFolder={() => onOpenFolder?.()}
                    onSendToTargets={(sendItems, targetIds, sendAll) => {
                      if (onSendToTargets) {
                        onSendToTargets(sendItems, targetIds, sendAll);
                      } else if (targetIds.length === 1 && targetIds[0]) {
                        onSendFilePaths(sendItems);
                      }
                    }}
                    onRequestTrash={(file) => onRequestTrash?.(file)}
                    onCancelPush={onCancelPush}
                    onCancelBatch={(tokens) => onCancelBatch?.(tokens)}
                    onPreview={previewFileById}
                    onOpenFile={openFileById}
                    onShowInFinder={showInFinder}
                  />
                ) : (
                  <ActivityItemRow
                    item={entry.item}
                    devices={devices}
                    thumbnailUrl={
                      entry.item.sourceType === 'file' ? thumbnails[entry.item.sourceId] : undefined
                    }
                    selectionMode={selectionMode}
                    isSelected={
                      entry.item.sourceType === 'file' && selectedIds.has(entry.item.sourceId)
                    }
                    onSelectFile={onSelectFile}
                    onOpenContextMenu={openContext}
                    onSendToTargets={(sendItems, targetIds, sendAll) => {
                      if (onSendToTargets) {
                        onSendToTargets(sendItems, targetIds, sendAll);
                      } else {
                        onSendFilePaths(sendItems);
                      }
                    }}
                    onRequestTrash={(file) => onRequestTrash?.(file)}
                    onCopyText={onCopyText}
                    onOpenUrl={onOpenUrl}
                    onCancelPush={onCancelPush}
                  />
                )}
              </div>
            );
          })
        )}

        {hiddenCount > 0 && (
          <div className="v2-feed-load-more">
            <button
              type="button"
              className="v2-chip"
              onClick={() => setVisibleLimit((l) => l + PAGE_SIZE)}
            >
              <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
              Show older ({hiddenCount})
            </button>
          </div>
        )}
      </div>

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
              <Trash2 size={12} strokeWidth={2} aria-hidden="true" />
              Move to Trash
            </button>
            <button
              type="button"
              className="confirm-btn confirm-btn--no"
              onClick={() => onCancelSingleTrash?.()}
            >
              <X size={12} strokeWidth={2} aria-hidden="true" />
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
                  <Trash2 size={12} strokeWidth={2} aria-hidden="true" />
                  {deletingBatch ? 'Moving…' : 'Move to Trash'}
                </button>
                <button
                  type="button"
                  className="confirm-btn confirm-btn--no"
                  disabled={deletingBatch}
                  onClick={() => setConfirmBatchDelete(false)}
                >
                  <X size={12} strokeWidth={2} aria-hidden="true" />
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
                  {allVisibleSelected ? (
                    <Square size={12} strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <CheckSquare size={12} strokeWidth={2} aria-hidden="true" />
                  )}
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
                  <X size={12} strokeWidth={2} aria-hidden="true" />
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
                      const batchItems: PushSourceRef[] = selectedFiles
                        .filter((f) => Boolean(f.diskPath))
                        .map((f) => ({ fileId: f.id, name: f.name, size: f.size }));
                      if (batchItems.length > 0) onSendFilePaths(batchItems);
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
