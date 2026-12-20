/**
 * FileList — shows received files with Electron-native actions:
 *   - "Reveal" opens the file highlighted in macOS Finder (replaces download)
 *   - "Open Folder" opens ~/Downloads/DropLAN in Finder
 *   - Delete shows an inline confirmation before making the API call
 * Real-time updates via Socket.IO (file:received / file:removed events)
 */

import { useEffect, useState, useCallback, useMemo } from 'react';
import type { Socket } from 'socket.io-client';
import type { ReceivedFile } from '@droplan/types';
import { Download, Eye, FolderOpen, Inbox, Search, Send, X } from 'lucide-react';
import { FileTypeIcon } from './FileTypeIcon';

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
  | 'date-desc'
  | 'date-asc'
  | 'name-asc'
  | 'name-desc'
  | 'size-desc'
  | 'size-asc';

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
  socket: Socket | null;
  disabled?: boolean;
  canSendToPhone?: boolean;
  /** Called when user clicks Open Folder — fires app:openDownloadFolder IPC */
  onOpenFolder?: () => void;
  /** Called when user clicks Send to Phone on a file row */
  onSendToPhone?: (diskPath: string) => void;
}

export function FileList({
  serverPort,
  socket,
  disabled = false,
  canSendToPhone = false,
  onOpenFolder,
  onSendToPhone,
}: Props): JSX.Element {
  const [files, setFiles] = useState<ReceivedFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<FileSortOption>('date-desc');
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});

  const visibleFiles = useMemo(
    () => filterAndSortFiles(files, searchQuery, sortBy),
    [files, searchQuery, sortBy]
  );

  // Lazy-fetch macOS QuickLook/native thumbnails for visible media files in Electron
  useEffect(() => {
    if (!isElectron) return;
    const pending = visibleFiles.filter(
      (f) => f.diskPath && isMediaThumbnailSupported(f.name) && !(f.id in thumbnails)
    );
    if (pending.length === 0) return;

    let cancelled = false;
    for (const file of pending) {
      if (!file.diskPath) continue;
      void window.electron?.invoke('app:getFileThumbnail', file.diskPath).then((dataUrl) => {
        if (cancelled) return;
        const resolved = typeof dataUrl === 'string' ? dataUrl : '';
        setThumbnails((prev) => (file.id in prev ? prev : { ...prev, [file.id]: resolved }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [visibleFiles, thumbnails]);

  const baseUrl = `http://localhost:${serverPort}`;

  const fetchFiles = useCallback(async () => {
    try {
      const res = await fetch(`${baseUrl}/api/files`);
      const data = (await res.json()) as { files: ReceivedFile[] };
      setFiles(data.files ?? []);
    } catch {
      /* server may not be ready yet */
    } finally {
      setLoading(false);
    }
  }, [baseUrl]);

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

  const revealInFinder = (diskPath: string) => {
    void window.electron?.invoke('app:revealFile', diskPath);
  };

  const openContextMenu = async (file: ReceivedFile) => {
    if (!isElectron || disabled || !file.diskPath) return;
    const action = await window.electron?.invoke('app:showFileContextMenu', {
      name: file.name,
      diskPath: file.diskPath,
      canSendToPhone: Boolean(canSendToPhone && onSendToPhone),
    });
    if (action === 'send' && onSendToPhone && file.diskPath) {
      onSendToPhone(file.diskPath);
    } else if (action === 'delete') {
      confirmDelete(file.id);
    }
  };

  const confirmDelete = (id: string) => setConfirmDeleteId(id);
  const cancelDelete = () => setConfirmDeleteId(null);

  const executeDelete = async (id: string) => {
    setConfirmDeleteId(null);
    try {
      await fetch(`${baseUrl}/api/files/${id}`, { method: 'DELETE' });
      setFiles((prev) => prev.filter((f) => f.id !== id));
    } catch {
      /* ignore */
    }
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
      {/* Header row with file count + filter/sort controls + open folder button */}
      <div className="file-list-toolbar">
        <span className="file-list-count">
          {files.length === 0
            ? 'No files yet'
            : visibleFiles.length === files.length
              ? `${files.length} file${files.length !== 1 ? 's' : ''}`
              : `${visibleFiles.length} of ${files.length} files`}
        </span>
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
          <p>No files received yet</p>
          <small>Scan the QR code to start uploading</small>
        </div>
      ) : visibleFiles.length === 0 ? (
        <div className="file-list-empty" style={{ flex: 1 }}>
          <span className="empty-icon">
            <Search size={36} strokeWidth={1.5} />
          </span>
          <p>No matching files</p>
          <button type="button" className="open-folder-btn" onClick={() => setSearchQuery('')}>
            Clear filter
          </button>
        </div>
      ) : (
        <div className="file-list">
          {visibleFiles.map((file) => {
            const isPendingDelete = confirmDeleteId === file.id;
            const thumbUrl = thumbnails[file.id];
            return (
              <div
                key={file.id}
                className={`file-item${isPendingDelete ? ' file-item--confirm' : ''}`}
                onContextMenu={(e) => {
                  if (!isElectron || disabled || !file.diskPath) return;
                  e.preventDefault();
                  void openContextMenu(file);
                }}
              >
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
                    <span className="confirm-label">Delete this file?</span>
                    <button
                      id={`confirm-delete-${file.id}`}
                      className="confirm-btn confirm-btn--yes"
                      onClick={() => void executeDelete(file.id)}
                    >
                      Delete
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
                          if (file.diskPath) onSendToPhone(file.diskPath);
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
                          if (file.diskPath) revealInFinder(file.diskPath);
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
    </>
  );
}
