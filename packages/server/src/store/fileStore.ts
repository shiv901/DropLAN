/**
 * In-memory file registry, seeded from disk on startup.
 * Persistence model: files live on disk in ~/Downloads/DropLAN/.
 * On server start we scan that directory so the list survives restarts.
 * An fs.watch() watcher keeps the registry in sync with any external changes
 * (files added / deleted from Finder, airdrop, rsync, etc.)
 */

import { randomUUID } from 'crypto';
import { lstatSync, mkdirSync, readdirSync, watch, type Stats } from 'fs';
import { join } from 'path';
import { sanitizeFileName, type ReceivedFile } from '@droplan/types';
import type { Server as SocketIOServer } from 'socket.io';
import { AUTH_PHONES_ROOM, RENDERER_ROOM, emitToRooms } from '../utils/socketRooms.js';
import { resolveContainedRegularFile } from '../utils/pathContainment.js';

export interface StoredFile extends ReceivedFile {
  /** Absolute path on disk */
  diskPath: string;
}

const files = new Map<string, StoredFile>();

/**
 * Paths of files currently being written by multer.
 * The fs.watch watcher skips these so it doesn't emit 'file:received'
 * for a partial/in-progress upload. The upload route removes the path
 * once multer finishes (success) or aborts (cleanup).
 */
const activeUploads = new Set<string>();

export function markUploading(diskPath: string): void {
  activeUploads.add(diskPath);
}

export function unmarkUploading(diskPath: string): void {
  activeUploads.delete(diskPath);
}

export function isUploading(diskPath: string): boolean {
  return activeUploads.has(diskPath);
}

/* ------------------------------------------------------------------ */
/*  Read helpers                                                        */
/* ------------------------------------------------------------------ */

/** Find a file by its disk path — used by the watcher to avoid double-registration */
function findByDiskPath(diskPath: string): StoredFile | undefined {
  for (const file of files.values()) {
    if (file.diskPath === diskPath) return file;
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/*  Startup: seed from disk                                             */
/* ------------------------------------------------------------------ */

export function resolveSeedTimestamp(
  stat: Pick<Stats, 'birthtimeMs' | 'birthtime' | 'mtime'>
): string {
  if (
    typeof stat.birthtimeMs === 'number' &&
    Number.isFinite(stat.birthtimeMs) &&
    stat.birthtimeMs > 0
  ) {
    return stat.birthtime.toISOString();
  }
  return stat.mtime.toISOString();
}

/**
 * Populate the registry from files already on disk.
 * Call once at server startup so the list survives process restarts.
 * Uses birthtime (arrival in folder) with mtime fallback when birthtime is missing or epoch (<= 0).
 */
export function seedFromDisk(dir: string): void {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      // Skip hidden files, symlinks, directories, FIFOs, sockets, and devices
      if (entry.isSymbolicLink() || !entry.isFile() || entry.name.startsWith('.')) continue;
      const diskPath = join(dir, entry.name);
      try {
        const contained = resolveContainedRegularFile(dir, diskPath);
        if (!contained.ok) continue;
        const stat = lstatSync(contained.realPath);
        if (stat.isSymbolicLink() || !stat.isFile()) continue;
        const file: StoredFile = {
          id: randomUUID(),
          name: sanitizeFileName(entry.name, entry.name),
          size: stat.size,
          diskPath: contained.realPath,
          receivedAt: resolveSeedTimestamp(stat),
        };
        files.set(file.id, file);
      } catch {
        // Skip unreadable files
      }
    }
  } catch {
    // Upload dir doesn't exist yet — first upload will create it
  }
}

/* ------------------------------------------------------------------ */
/*  Live watcher: external file adds / deletes                         */
/* ------------------------------------------------------------------ */

/** Active watcher — closed and replaced when watchUploadDir / changeWatchDir is called */
let activeWatcher: ReturnType<typeof watch> | null = null;

/**
 * Watch the upload directory with Node's built-in fs.watch (uses macOS FSEvents).
 */
export function watchUploadDir(dir: string, io: SocketIOServer): ReturnType<typeof watch> {
  activeWatcher?.close();
  const debounce = new Map<string, ReturnType<typeof setTimeout>>();

  const watcher = watch(dir, { persistent: false }, (_eventType, filename) => {
    if (!filename) return;

    // Debounce: macOS FSEvents can fire several times per file write
    clearTimeout(debounce.get(filename));
    debounce.set(
      filename,
      setTimeout(() => {
        debounce.delete(filename);
        const diskPath = join(dir, filename);
        try {
          const stat = lstatSync(diskPath);
          if (stat.isSymbolicLink() || !stat.isFile()) {
            const existing = findByDiskPath(diskPath);
            if (existing) {
              removeFile(existing.id);
              emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'file:removed', {
                id: existing.id,
              });
            }
            return;
          }

          // Skip hidden files created by macOS (.DS_Store, .com.apple.timemachine.donotpresent …)
          if (filename.startsWith('.')) return;

          const contained = resolveContainedRegularFile(dir, diskPath);
          if (!contained.ok) return;

          // Already registered (uploaded through the server) → skip
          if (findByDiskPath(contained.realPath) || findByDiskPath(diskPath)) return;

          // Currently being written by multer → skip (will be registered by route handler on completion)
          if (isUploading(contained.realPath) || isUploading(diskPath)) return;

          // New file dropped externally — register and notify authorized clients
          const file = registerFile({
            name: sanitizeFileName(filename, filename),
            size: stat.size,
            diskPath: contained.realPath,
          });
          emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'file:received', {
            id: file.id,
            name: file.name,
            size: file.size,
            receivedAt: file.receivedAt,
          });
        } catch {
          // lstat failed → file was deleted (or moved out)
          const existing = findByDiskPath(diskPath);
          if (existing) {
            removeFile(existing.id);
            emitToRooms(io, [RENDERER_ROOM, AUTH_PHONES_ROOM], 'file:removed', {
              id: existing.id,
            });
          }
        }
      }, 250) // 250ms debounce — long enough for large writes to finish renaming
    );
  });

  // Clean up on process exit
  process.on('exit', () => watcher.close());
  activeWatcher = watcher;

  return watcher;
}

/**
 * Switch the watched directory at runtime.
 * - Stops the old watcher
 * - Clears the in-memory file registry
 * - Seeds the registry from the new directory
 * - Starts a new watcher on the new directory
 *
 * Called by the server's admin endpoint when the user changes the download folder.
 */
export function changeWatchDir(newDir: string, io: SocketIOServer): void {
  // Ensure the new directory exists synchronously
  mkdirSync(newDir, { recursive: true });

  // Close the old watcher if running
  activeWatcher?.close();
  activeWatcher = null;

  // Clear current registry
  files.clear();

  // Reseed from new directory
  seedFromDisk(newDir);

  // Start fresh watcher and store reference
  activeWatcher = watchUploadDir(newDir, io);

  // Notify renderer with full metadata and authenticated phones without local paths/attribution
  const allFiles = listFiles();
  emitToRooms(io, RENDERER_ROOM, 'files:reset', { files: allFiles });
  emitToRooms(io, AUTH_PHONES_ROOM, 'files:reset', {
    files: allFiles.map(({ id, name, size, receivedAt }) => ({ id, name, size, receivedAt })),
  });
}

/* ------------------------------------------------------------------ */
/*  CRUD                                                                */
/* ------------------------------------------------------------------ */

/**
 * Register a newly uploaded file.
 * If the diskPath is already registered (e.g. the watcher picked it up mid-write),
 * update the entry with the final size/name instead of creating a duplicate.
 */
export function registerFile(params: {
  name: string;
  size: number;
  diskPath: string;
  deviceId?: string;
  deviceName?: string;
}): StoredFile {
  // Upsert: same path = same file; update rather than duplicate
  const existing = findByDiskPath(params.diskPath);
  if (existing) {
    const updated: StoredFile = {
      ...existing,
      name: params.name,
      size: params.size,
      deviceId: params.deviceId ?? existing.deviceId,
      deviceName: params.deviceName ?? existing.deviceName,
    };
    files.set(existing.id, updated);
    return updated;
  }

  const file: StoredFile = {
    id: randomUUID(),
    name: params.name,
    size: params.size,
    diskPath: params.diskPath,
    receivedAt: new Date().toISOString(),
    ...(params.deviceId ? { deviceId: params.deviceId } : {}),
    ...(params.deviceName ? { deviceName: params.deviceName } : {}),
  };
  files.set(file.id, file);
  return file;
}

/**
 * List all received files, newest first
 */
export function listFiles(): StoredFile[] {
  return Array.from(files.values()).sort(
    (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
  );
}

/**
 * Get a single file by ID
 */
export function getFile(id: string): StoredFile | undefined {
  return files.get(id);
}

/**
 * Remove a file from the registry (does NOT delete from disk)
 */
export function removeFile(id: string): boolean {
  return files.delete(id);
}
