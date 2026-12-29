/**
 * FileList — shows received files with Electron-native actions:
 *   - "Reveal" opens the file highlighted in macOS Finder (replaces download)
 *   - "Open Folder" opens ~/Downloads/DropLAN in Finder
 *   - Delete shows an inline confirmation before making the API call
 * Real-time updates via Socket.IO (file:received / file:removed events)
 */

import { useEffect, useState, useCallback, useMemo, useRef, type JSX } from 'react';
import type { PushSourceRef, ReceivedFile } from '@droplan/types';
import {
  CheckSquare,
  Download,
  Eye,
  FolderOpen,
  Inbox,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { FileTypeIcon } from './FileTypeIcon';
import { ipcFetch, type RendererSocket } from '../utils/ipcTransport';

const THUMB_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'heic',
  'heif',
  'bmp',
  'tiff',
  'mp4',
  'mov',
  'm4v',
  'mkv',
  'webm',
  'avi',
]);

/** True when the filename extension can show an image/video thumbnail preview. */
export function isMediaThumbnailSupported(filename: string): boolean {
  const dot = filename.lastIndexOf('.');
  if (dot < 0 || dot === filename.length - 1) return false;
  return THUMB_EXTS.has(filename.slice(dot + 1).toLowerCase());
}

export type FileSortOption =
  'date-desc' | 'date-asc' | 'name-asc' | 'name-desc' | 'size-desc' | 'size-asc';

const SORT_COMPARATORS: Record<FileSortOption, (a: ReceivedFile, b: ReceivedFile) => number> = {
  'date-desc': (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime(),
  'date-asc': (a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime(),
  'name-asc': (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  'name-desc': (a, b) => b.name.localeCompare(a.name, undefined, { sensitivity: 'base' }),
  'size-desc': (a, b) => b.size - a.size,
  'size-asc': (a, b) => a.size - b.size,
};

/** Filter files by filename query and apply chosen sort order without mutating source array. */
export function filterAndSortFiles(
  files: ReceivedFile[],
  query: string,
  sortBy: FileSortOption
): ReceivedFile[] {
  const normalized = query.trim().toLowerCase();
  const filtered = normalized
    ? files.filter((f) => f.name.toLowerCase().includes(normalized))
    : files;
  return [...filtered].sort(SORT_COMPARATORS[sortBy]);
}

export interface SelectionState {
  selectedIds: Set<string>;
  anchorId: string | null;
}

/** Finder-style row selection supporting plain click, Cmd/Meta toggle, checkbox toggle, and Shift range. */
export function applyRowSelection(params: {
  orderedIds: string[];
  selectedIds: Set<string>;
  anchorId: string | null;
  clickedId: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  fromCheckbox?: boolean;
}): SelectionState {
  const { orderedIds, selectedIds, anchorId, clickedId, shiftKey, metaKey, fromCheckbox } = params;
  if (shiftKey && anchorId) {
    const startIdx = orderedIds.indexOf(anchorId);
    const endIdx = orderedIds.indexOf(clickedId);
    if (startIdx >= 0 && endIdx >= 0) {
      const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
      const next = new Set(metaKey ? selectedIds : []);
      for (let i = lo; i <= hi; i++) {
        const id = orderedIds[i];
        if (id) next.add(id);
      }
      return { selectedIds: next, anchorId };
    }
  }

  if (metaKey || fromCheckbox) {
    const next = new Set(selectedIds);
    if (next.has(clickedId)) next.delete(clickedId);
    else next.add(clickedId);
    return { selectedIds: next, anchorId: clickedId };
  }

  return { selectedIds: new Set([clickedId]), anchorId: clickedId };
}

/** Toggle selection across currently visible rows while preserving hidden selected rows if adding. */
export function toggleSelectAllVisible(
  visibleIds: string[],
  selectedIds: Set<string>
): Set<string> {
  const next = new Set(selectedIds);
  if (visibleIds.length === 0) return next;
  const allVisibleSelected = visibleIds.every((id) => next.has(id));
  for (const id of visibleIds) {
    if (allVisibleSelected) next.delete(id);
    else next.add(id);
  }
  return next;
}

export interface BatchDeleteResult {
  total: number;
  deletedIds: string[];
  failed: Array<{ id: string; name: string; error: string }>;
}

/** Execute batch file deletions independently, continuing past individual failures. */
export async function deleteFilesBatch(
  targets: Array<{ id: string; name: string; diskPath?: string }>,
  deleteOne: (target: { id: string; name: string; diskPath?: string }) => Promise<{
    ok: boolean;
    error?: string;
  }>
): Promise<BatchDeleteResult> {
  const deletedIds: string[] = [];
  const failed: Array<{ id: string; name: string; error: string }> = [];
  for (const target of targets) {
    try {
      const res = await deleteOne(target);
      if (res.ok) deletedIds.push(target.id);
      else failed.push({ id: target.id, name: target.name, error: res.error ?? 'Delete failed' });
    } catch (err) {
      failed.push({
        id: target.id,
        name: target.name,
        error: err instanceof Error ? err.message : 'Delete failed',
      });
    }
  }
  return { total: targets.length, deletedIds, failed };
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function timeAgo(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

/** True when running inside the Electron shell (contextBridge exposed) */
const isElectron = typeof window !== 'undefined' && !!window.electron;

interface Props {
  serverPort: number;
  socket: RendererSocket | null;
  disabled?: boolean;
  canSendToPhone?: boolean;
  enableMultiSelect?: boolean;
  /** Called when user clicks Open Folder — fires app:openDownloadFolder IPC */
  onOpenFolder?: () => void;
  /** Called when user clicks Send to Phone on a file row */
  onSendToPhone?: (item: PushSourceRef) => void;
  /** Called when sending multiple selected files to phone */
  onSendManyToPhone?: (items: PushSourceRef[]) => void;
  /** Called with batch/single delete summary */
  onDeleteResult?: (summary: {
    total: number;
    deletedCount: number;
    failed: Array<{ id: string; name: string; error: string }>;
  }) => void;
}

export function FileList({
  serverPort,
  socket,
  disabled = false,
  canSendToPhone = false,
  enableMultiSelect = false,
  onOpenFolder,
  onSendToPhone,
  onSendManyToPhone,
  onDeleteResult,
}: Props): JSX.Element {
  const [files, setFiles] = useState<ReceivedFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<FileSortOption>('date-desc');
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const selectAllRef = useRef<HTMLInputElement | null>(null);

  const visibleFiles = useMemo(
    () => filterAndSortFiles(files, searchQuery, sortBy),
    [files, searchQuery, sortBy]
  );

  // Prune only deleted/missing IDs while keeping selection intact across filter/sort changes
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

  const visibleIds = useMemo(() => visibleFiles.map((f) => f.id), [visibleFiles]);
  const selectedFiles = useMemo(
    () => files.filter((f) => selectedIds.has(f.id)),
    [files, selectedIds]
  );
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
  const someVisibleSelected = visibleIds.some((id) => selectedIds.has(id));

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected && !allVisibleSelected;
    }
  }, [someVisibleSelected, allVisibleSelected]);

  // Lazy-fetch macOS QuickLook/native thumbnails for visible media files in Electron
  useEffect(() => {
    if (!isElectron) return;
    const pending = visibleFiles.filter(
      (f) => f.diskPath && isMediaThumbnailSupported(f.name) && !(f.id in thumbnails)
    );
    if (pending.length === 0) return;

    let cancelled = false;
    for (const file of pending) {
      void window.electron?.invoke('app:getFileThumbnail', file.id).then((dataUrl) => {
        if (cancelled) return;
        const resolved = typeof dataUrl === 'string' ? dataUrl : '';
        setThumbnails((prev) => (file.id in prev ? prev : { ...prev, [file.id]: resolved }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [visibleFiles, thumbnails]);

  const baseUrl = `http://127.0.0.1:${serverPort}`;

  const fetchFiles = useCallback(async () => {
    try {
      const res = await ipcFetch('/api/files');
      const data = (await res.json()) as { files: ReceivedFile[] };
      setFiles(data.files ?? []);
    } catch {
      /* server may not be ready yet */
    } finally {
      setLoading(false);
    }
  }, []);

  // Polling fallback
  useEffect(() => {
    fetchFiles();
    const interval = setInterval(fetchFiles, 5000);
    return () => clearInterval(interval);
  }, [fetchFiles]);

  // Real-time updates via Socket.IO
  useEffect(() => {
    if (!socket) return;

    const onReceived = (file: ReceivedFile) => {
      setFiles((prev) => [file, ...prev.filter((f) => f.id !== file.id)]);
    };

    const onRemoved = ({ id }: { id: string }) => {
      setFiles((prev) => prev.filter((f) => f.id !== id));
    };

    // Download folder changed: server reseeded its registry, refetch full list
    const onReset = ({ files: newFiles }: { files: ReceivedFile[] }) => {
      setFiles(newFiles ?? []);
    };

    socket.on('file:received', onReceived);
    socket.on('file:removed', onRemoved);
    socket.on('files:reset', onReset);

    return () => {
      socket.off('file:received', onReceived);
      socket.off('file:removed', onRemoved);
      socket.off('files:reset', onReset);
    };
  }, [socket]);

  const openInDefaultApp = (fileId: string) => {
    void window.electron?.invoke('app:openFile', fileId);
  };

  const trashAndRemoveOne = async (target: {
    id: string;
    name: string;
    diskPath?: string;
  }): Promise<{ ok: boolean; error?: string }> => {
    const useTrashIpc = isElectron && Boolean(target.id);
    if (useTrashIpc) {
      try {
        const trashRes = (await window.electron?.invoke('app:trashFile', target.id)) as
          { ok?: boolean; error?: string } | undefined;
        if (trashRes && !trashRes.ok) {
          return { ok: false, error: trashRes.error ?? 'Could not move to Trash' };
        }
      } catch (err) {
        return {
          ok: false,
          error:
            err instanceof Error ? err.message : 'Trash failed (restart DropLAN if just updated)',
        };
      }
    }
    const qs = useTrashIpc ? '?registryOnly=1' : '';
    const res = await ipcFetch(`/api/files/${target.id}${qs}`, { method: 'DELETE' });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: body.error ?? `HTTP ${res.status}` };
    }
    return { ok: true };
  };

  const openContextMenu = async (file: ReceivedFile) => {
    if (!isElectron || disabled || !file.diskPath) return;
    const isBatchMenu = enableMultiSelect && selectedIds.has(file.id) && selectedIds.size > 1;
    const selectedItems: PushSourceRef[] = selectedFiles
      .filter((f) => Boolean(f.diskPath))
      .map((f) => ({ fileId: f.id, name: f.name, size: f.size }));

    const action = await window.electron?.invoke('app:showFileContextMenu', {
      fileId: file.id,
      name: file.name,
      canSendToPhone: Boolean(canSendToPhone && (onSendManyToPhone ?? onSendToPhone)),
      selectedCount: isBatchMenu ? selectedFiles.length : 1,
    });
    if (action === 'send') {
      if (isBatchMenu && onSendManyToPhone && selectedItems.length > 0) {
        onSendManyToPhone(selectedItems);
      } else if (onSendToPhone && file.diskPath) {
        onSendToPhone({ fileId: file.id, name: file.name, size: file.size });
      }
    } else if (action === 'delete') {
      if (isBatchMenu) setConfirmBatchDelete(true);
      else confirmDelete(file.id);
    }
  };

  const confirmDelete = (id: string) => setConfirmDeleteId(id);
  const cancelDelete = () => setConfirmDeleteId(null);

  const executeDelete = async (file: ReceivedFile) => {
    setConfirmDeleteId(null);
    const res = await trashAndRemoveOne(file);
    if (res.ok) {
      setFiles((prev) => prev.filter((f) => f.id !== file.id));
    }
    onDeleteResult?.({
      total: 1,
      deletedCount: res.ok ? 1 : 0,
      failed: res.ok ? [] : [{ id: file.id, name: file.name, error: res.error ?? 'Delete failed' }],
    });
  };

  const executeBatchDelete = async () => {
    if (selectedFiles.length === 0) return;
    setConfirmBatchDelete(false);
    setDeletingBatch(true);
    try {
      const targets = selectedFiles;
      const result = await deleteFilesBatch(targets, trashAndRemoveOne);
      const deletedSet = new Set(result.deletedIds);
      if (deletedSet.size > 0) {
        setFiles((prev) => prev.filter((f) => !deletedSet.has(f.id)));
      }
      setSelectedIds(new Set());
      setAnchorId(null);
      setSelectionMode(false);
      onDeleteResult?.({
        total: result.total,
        deletedCount: result.deletedIds.length,
        failed: result.failed,
      });
    } finally {
      setDeletingBatch(false);
    }
  };

  const toggleSelectionMode = () => {
    setSelectionMode((prev) => {
      if (prev) {
        setSelectedIds(new Set());
        setAnchorId(null);
        setConfirmBatchDelete(false);
      }
      return !prev;
    });
  };

  const handleRowSelect = (
    fileId: string,
    opts: { shiftKey?: boolean; metaKey?: boolean; fromCheckbox?: boolean }
  ) => {
    if (!enableMultiSelect || !selectionMode || disabled) return;
    const next = applyRowSelection({
      orderedIds: visibleIds,
      selectedIds,
      anchorId,
      clickedId: fileId,
      shiftKey: opts.shiftKey,
      metaKey: opts.metaKey,
      fromCheckbox: opts.fromCheckbox,
    });
    setSelectedIds(next.selectedIds);
    setAnchorId(next.anchorId);
    if (next.selectedIds.size === 0) setConfirmBatchDelete(false);
  };

  if (loading) {
    return (
      <div className="file-list-empty">
        <div className="spinner" />
      </div>
    );
  }

  return (
    <>
      {/* Header row with Select All + file count + filter/sort controls + open folder button */}
      <div className="file-list-toolbar">
        <div className="file-list-toolbar-left">
          {enableMultiSelect && selectionMode && files.length > 0 && !disabled && (
            <label className="file-select-all" title="Select all visible files">
              <input
                ref={selectAllRef}
                type="checkbox"
                className="file-checkbox"
                checked={allVisibleSelected}
                onChange={() => setSelectedIds((prev) => toggleSelectAllVisible(visibleIds, prev))}
                aria-label="Select all visible files"
              />
            </label>
          )}
          <span className="file-list-count">
            {files.length === 0
              ? 'No files yet'
              : visibleFiles.length === files.length
                ? `${files.length} file${files.length !== 1 ? 's' : ''}`
                : `${visibleFiles.length} of ${files.length} files`}
          </span>
        </div>
        <div className="file-list-controls">
          {files.length > 0 && (
            <>
              <div className="file-search-wrap">
                <Search size={13} strokeWidth={2} className="file-search-icon" />
                <input
                  type="text"
                  className="file-search-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter files..."
                  aria-label="Filter files by name"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="file-search-clear"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear filter"
                  >
                    <X size={12} strokeWidth={2} />
                  </button>
                )}
              </div>
              <select
                className="file-sort-select"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as FileSortOption)}
                aria-label="Sort files"
              >
                <option value="date-desc">Newest</option>
                <option value="date-asc">Oldest</option>
                <option value="name-asc">Name A–Z</option>
                <option value="name-desc">Name Z–A</option>
                <option value="size-desc">Largest</option>
                <option value="size-asc">Smallest</option>
              </select>
            </>
          )}
          {enableMultiSelect && files.length > 0 && !disabled && (
            <button
              type="button"
              className={`open-folder-btn ${selectionMode ? 'file-select-btn--active' : ''}`}
              onClick={toggleSelectionMode}
              title={selectionMode ? 'Exit selection mode' : 'Select multiple files'}
              aria-pressed={selectionMode}
            >
              <CheckSquare size={14} strokeWidth={2} />
              {selectionMode ? 'Done' : 'Select'}
            </button>
          )}
          {isElectron && onOpenFolder && (
            <button
              id="open-folder-btn"
              className="open-folder-btn"
              onClick={onOpenFolder}
              title="Open download folder in Finder"
            >
              <FolderOpen size={14} strokeWidth={2} />
              Open Folder
            </button>
          )}
        </div>
      </div>

      {files.length === 0 ? (
        <div className="file-list-empty" style={{ flex: 1 }}>
          <span className="empty-icon">
            <Inbox size={44} strokeWidth={1.5} />
          </span>
          <p>{enableMultiSelect ? 'No files yet' : 'No files received yet'}</p>
          <small>
            {enableMultiSelect
              ? 'Drag files here or send from your phone'
              : 'Scan the QR code to start uploading'}
          </small>
        </div>
      ) : visibleFiles.length === 0 ? (
        <div className="file-list-empty" style={{ flex: 1 }}>
          <span className="empty-icon">
            <Search size={36} strokeWidth={1.5} />
          </span>
          <p>No matching files</p>
          <button
            type="button"
            className="open-folder-btn"
            onClick={() => setSearchQuery('')}
            title="Clear filename filter"
            aria-label="Clear filter"
          >
            Clear filter
          </button>
        </div>
      ) : (
        <div className="file-list">
          {visibleFiles.map((file) => {
            const isPendingDelete = confirmDeleteId === file.id;
            const isSelected = enableMultiSelect && selectedIds.has(file.id);
            const thumbUrl = thumbnails[file.id];
            return (
              <div
                key={file.id}
                className={`file-item${isPendingDelete ? ' file-item--confirm' : ''}${isSelected ? ' file-item--selected' : ''}`}
                tabIndex={
                  !disabled && !selectionMode && isElectron && file.diskPath ? 0 : undefined
                }
                onClick={(e) => {
                  if (!enableMultiSelect || !selectionMode || disabled) return;
                  if ((e.target as HTMLElement).closest('button, a, input')) return;
                  handleRowSelect(file.id, {
                    shiftKey: e.shiftKey,
                    metaKey: e.metaKey || e.ctrlKey,
                  });
                }}
                onDoubleClick={(e) => {
                  if (disabled || selectionMode || !isElectron || !file.diskPath) return;
                  if ((e.target as HTMLElement).closest('button, a, input')) return;
                  openInDefaultApp(file.id);
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.target !== e.currentTarget) return;
                  if (disabled || selectionMode || !isElectron || !file.diskPath) return;
                  openInDefaultApp(file.id);
                }}
                onContextMenu={(e) => {
                  if (!isElectron || disabled || !file.diskPath) return;
                  e.preventDefault();
                  void openContextMenu(file);
                }}
              >
                {enableMultiSelect && selectionMode && !disabled && (
                  <input
                    type="checkbox"
                    className="file-checkbox"
                    checked={isSelected}
                    onChange={(e) =>
                      handleRowSelect(file.id, {
                        shiftKey: (e.nativeEvent as MouseEvent).shiftKey,
                        fromCheckbox: true,
                      })
                    }
                    onClick={(e) => e.stopPropagation()}
                    aria-label={`Select ${file.name}`}
                  />
                )}
                <span className="file-item-icon">
                  {thumbUrl ? (
                    <img src={thumbUrl} alt="" className="file-item-thumb" loading="lazy" />
                  ) : (
                    <FileTypeIcon name={file.name} />
                  )}
                </span>
                <div className="file-item-info">
                  <div className="file-item-name" title={file.name}>
                    {file.name}
                  </div>
                  <div className="file-item-meta">
                    {formatBytes(file.size)} · {timeAgo(file.receivedAt)}
                  </div>
                </div>

                {isPendingDelete ? (
                  <div className="file-item-confirm">
                    <span className="confirm-label">Move to Trash?</span>
                    <button
                      id={`confirm-delete-${file.id}`}
                      className="confirm-btn confirm-btn--yes"
                      onClick={() => void executeDelete(file)}
                    >
                      Move to Trash
                    </button>
                    <button
                      id={`cancel-delete-${file.id}`}
                      className="confirm-btn confirm-btn--no"
                      onClick={cancelDelete}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="file-item-actions">
                    {!disabled && isElectron && file.diskPath && onSendToPhone && (
                      <button
                        id={`send-${file.id}`}
                        className="file-action-btn file-action-send"
                        disabled={!canSendToPhone}
                        onClick={() => {
                          if (file.diskPath) {
                            onSendToPhone({ fileId: file.id, name: file.name, size: file.size });
                          }
                        }}
                        title={
                          canSendToPhone ? 'Send to connected phone' : 'Connect a phone to send'
                        }
                        aria-label="Send to connected phone"
                      >
                        <Send size={14} strokeWidth={2} />
                      </button>
                    )}
                    {!disabled && isElectron && file.diskPath && (
                      <button
                        id={`open-${file.id}`}
                        className="file-action-btn file-action-reveal"
                        onClick={() => {
                          openInDefaultApp(file.id);
                        }}
                        title="Open in default app"
                        aria-label="Open in default app"
                      >
                        <Eye size={14} strokeWidth={2} />
                      </button>
                    )}
                    {!disabled && !isElectron && (
                      <a
                        href={`${baseUrl}/api/files/${file.id}/download`}
                        download={file.name}
                        className="file-action-btn file-action-download"
                        title="Download"
                        aria-label="Download"
                      >
                        <Download size={14} strokeWidth={2} />
                      </a>
                    )}
                    {!disabled && (
                      <button
                        id={`delete-${file.id}`}
                        className="file-action-btn file-action-delete"
                        onClick={() => confirmDelete(file.id)}
                        title="Delete file"
                        aria-label="Delete file"
                      >
                        <X size={14} strokeWidth={2} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {enableMultiSelect && selectedFiles.length > 0 && !disabled && (
        <div className="file-batch-bar" role="region" aria-label="Selected files actions">
          {confirmBatchDelete ? (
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
                  onClick={() => void executeBatchDelete()}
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
              <span className="file-batch-count">{selectedFiles.length} selected</span>
              <div className="file-batch-actions">
                {isElectron && onSendManyToPhone && (
                  <button
                    type="button"
                    className="file-batch-btn file-batch-btn--primary"
                    disabled={
                      !canSendToPhone || selectedFiles.every((f) => !f.diskPath) || deletingBatch
                    }
                    onClick={() => {
                      const items: PushSourceRef[] = selectedFiles
                        .filter((f) => Boolean(f.diskPath))
                        .map((f) => ({ fileId: f.id, name: f.name, size: f.size }));
                      if (items.length > 0) onSendManyToPhone(items);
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
                  disabled={deletingBatch}
                  onClick={() => setConfirmBatchDelete(true)}
                  title="Move selected files to Trash"
                >
                  <Trash2 size={13} strokeWidth={2} />
                  Delete
                </button>
                <button
                  type="button"
                  className="file-batch-btn"
                  disabled={deletingBatch}
                  onClick={() => {
                    setSelectedIds(new Set());
                    setAnchorId(null);
                    setConfirmBatchDelete(false);
                    setSelectionMode(false);
                  }}
                >
                  Clear
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
