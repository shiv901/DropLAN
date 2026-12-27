import { lstatSync, realpathSync } from 'fs';
import { basename, sep } from 'path';
import { isDangerousFileType } from '@droplan/types';

const FILE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export interface ValidatedDownloadFile {
  id: string;
  name: string;
  realPath: string;
}

export type ResolveFileResult =
  ({ ok: true } & ValidatedDownloadFile) | { ok: false; error: string };

export interface FileIpcDeps {
  fetchFileLocation: (fileId: string) => Promise<{ id?: string; diskPath?: string } | null>;
  getDownloadFolder: () => string;
  openPath: (realPath: string) => Promise<string>;
  previewFile: (realPath: string, displayName: string) => void;
  showItemInFolder: (realPath: string) => void;
  copyFile?: (realPath: string) => Promise<void> | void;
  trashItem: (realPath: string) => Promise<void>;
  confirmDangerousOpen: (fileName: string) => Promise<boolean>;
}

/**
 * Resolve a renderer-supplied fileId via server lookup, then immediately re-validate
 * regular-file status, non-symlink status (lstat), and canonical realpath containment inside
 * the configured download folder. Acts strictly on the validated realPath.
 */
export async function resolveAndValidateDownloadFile(
  fileId: unknown,
  deps: Pick<FileIpcDeps, 'fetchFileLocation' | 'getDownloadFolder'>
): Promise<ResolveFileResult> {
  if (typeof fileId !== 'string' || !FILE_ID_RE.test(fileId)) {
    return { ok: false, error: 'Invalid file ID' };
  }

  let location: { id?: string; diskPath?: string } | null;
  try {
    location = await deps.fetchFileLocation(fileId);
  } catch {
    return { ok: false, error: 'Could not look up file' };
  }

  if (!location || typeof location.diskPath !== 'string' || !location.diskPath) {
    return { ok: false, error: 'File not found' };
  }

  const downloadRoot = deps.getDownloadFolder();
  if (!downloadRoot) {
    return { ok: false, error: 'Download folder not configured' };
  }

  try {
    const realRoot = realpathSync(downloadRoot);
    const lstat = lstatSync(location.diskPath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      return { ok: false, error: 'Not a valid regular file' };
    }
    const realPath = realpathSync(location.diskPath);
    const rootPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
    if (!realPath.startsWith(rootPrefix)) {
      return { ok: false, error: 'File is outside the download folder' };
    }
    const finalStat = lstatSync(realPath);
    if (finalStat.isSymbolicLink() || !finalStat.isFile()) {
      return { ok: false, error: 'Not a valid regular file' };
    }
    return {
      ok: true,
      id: location.id ?? fileId,
      name: basename(realPath),
      realPath,
    };
  } catch {
    return { ok: false, error: 'File is missing or inaccessible' };
  }
}

/**
 * Open a received file in its default OS application after running the main-process
 * dangerous-type confirmation check. Passes strictly the validated `realPath` to `shell.openPath`.
 */
export async function openValidatedFileById(
  fileId: unknown,
  deps: Pick<
    FileIpcDeps,
    'fetchFileLocation' | 'getDownloadFolder' | 'confirmDangerousOpen' | 'openPath'
  >
): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> {
  const resolved = await resolveAndValidateDownloadFile(fileId, deps);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }

  if (isDangerousFileType(resolved.name)) {
    const confirmed = await deps.confirmDangerousOpen(resolved.name);
    if (!confirmed) {
      return { ok: false, cancelled: true };
    }
  }

  const errMsg = await deps.openPath(resolved.realPath);
  if (errMsg) {
    return { ok: false, error: errMsg };
  }
  return { ok: true };
}

/** Preview a received file via macOS Quick Look without executing scripts/apps or prompting. */
export async function previewValidatedFileById(
  fileId: unknown,
  deps: Pick<FileIpcDeps, 'fetchFileLocation' | 'getDownloadFolder' | 'previewFile'>
): Promise<{ ok: boolean; error?: string }> {
  const resolved = await resolveAndValidateDownloadFile(fileId, deps);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }
  deps.previewFile(resolved.realPath, resolved.name);
  return { ok: true };
}

/** Highlight a received file in Finder without a confirmation prompt. */
export async function showValidatedFileInFolderById(
  fileId: unknown,
  deps: Pick<FileIpcDeps, 'fetchFileLocation' | 'getDownloadFolder' | 'showItemInFolder'>
): Promise<{ ok: boolean; error?: string }> {
  const resolved = await resolveAndValidateDownloadFile(fileId, deps);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }
  deps.showItemInFolder(resolved.realPath);
  return { ok: true };
}

/** Move a validated received file inside the download folder to macOS Trash. */
export async function trashValidatedFileById(
  fileId: unknown,
  deps: Pick<FileIpcDeps, 'fetchFileLocation' | 'getDownloadFolder' | 'trashItem'>
): Promise<{ ok: boolean; error?: string }> {
  const resolved = await resolveAndValidateDownloadFile(fileId, deps);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }
  try {
    await deps.trashItem(resolved.realPath);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to move to Trash' };
  }
}

/** Copy a validated received file inside the download folder to the OS clipboard. */
export async function copyValidatedFileById(
  fileId: unknown,
  deps: Pick<FileIpcDeps, 'fetchFileLocation' | 'getDownloadFolder' | 'copyFile'>
): Promise<{ ok: boolean; error?: string }> {
  const resolved = await resolveAndValidateDownloadFile(fileId, deps);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }
  if (!deps.copyFile) {
    return { ok: false, error: 'Copy is not supported' };
  }
  try {
    await deps.copyFile(resolved.realPath);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to copy file' };
  }
}
