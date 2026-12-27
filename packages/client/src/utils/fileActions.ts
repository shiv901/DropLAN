import { localFetch } from './localAuth';

export interface FileDeleteTarget {
  id: string;
  name: string;
  diskPath?: string;
}

export interface BatchDeleteResult {
  total: number;
  deletedIds: string[];
  failed: Array<{ id: string; name: string; error: string }>;
}

const isElectron = (): boolean => typeof window !== 'undefined' && Boolean(window.electron);

/** Move file to macOS Trash (when in Electron) then remove from server registry without double-unlinking. */
export async function trashAndRemoveOne(
  baseUrl: string,
  target: FileDeleteTarget
): Promise<{ ok: boolean; error?: string }> {
  const useTrashIpc = isElectron() && Boolean(target.id);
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

  try {
    const qs = useTrashIpc ? '?registryOnly=1' : '';
    const res = await localFetch(`${baseUrl}/api/files/${target.id}${qs}`, { method: 'DELETE' });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: body.error ?? `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

/** Execute batch file deletions independently, continuing past individual failures. */
export async function deleteFilesBatch(
  targets: FileDeleteTarget[],
  deleteOne: (target: FileDeleteTarget) => Promise<{ ok: boolean; error?: string }>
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

export function openFileById(fileId: string): void {
  void window.electron?.invoke('app:openFile', fileId);
}

export function previewFileById(fileId: string): void {
  void window.electron?.invoke('app:previewFile', fileId);
}

export function showInFinder(fileId: string): void {
  void window.electron?.invoke('app:showItemInFolder', fileId);
}

export async function copyFileById(fileId: string): Promise<{ ok: boolean; error?: string }> {
  if (!window.electron) return { ok: false, error: 'Not running in desktop app' };
  try {
    const res = (await window.electron.invoke('app:copyFile', fileId)) as
      { ok?: boolean; error?: string } | undefined;
    return res?.ok ? { ok: true } : { ok: false, error: res?.error ?? 'Failed to copy file' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to copy file' };
  }
}

/** Collapse /Users/<user> to ~ and middle-truncate long paths cleanly with an ellipsis. */
export function formatMiddleTruncatedPath(rawPath: string, maxLen = 28): string {
  const short = rawPath.startsWith('/Users/') ? rawPath.replace(/^\/Users\/[^/]+/, '~') : rawPath;
  if (short.length <= maxLen || maxLen < 6) return short;
  const keep = maxLen - 1;
  const head = Math.ceil(keep * 0.55);
  const tail = Math.floor(keep * 0.45);
  return `${short.slice(0, head)}…${short.slice(short.length - tail)}`;
}

/** Invoke app:openDownloadFolder IPC and return failure reason when folder is missing or Finder fails. */
export async function openDownloadFolderSafe(
  invokeFn: (channel: 'app:openDownloadFolder') => Promise<unknown> | undefined = (channel) =>
    window.electron?.invoke(channel)
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = (await invokeFn('app:openDownloadFolder')) as
      { ok?: boolean; error?: string } | undefined;
    if (res && res.ok === false) {
      return { ok: false, error: res.error ?? 'Could not open download folder' };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not open download folder',
    };
  }
}
