import { describe, expect, it, vi } from 'vitest';
import type { ReceivedFile } from '@droplan/types';
import {
  applyRowSelection,
  deleteFilesBatch,
  filterAndSortFiles,
  isMediaThumbnailSupported,
  toggleSelectAllVisible,
} from './FileList';
import {
  openFileById,
  previewFileById,
  showInFinder,
  trashAndRemoveOne,
} from '../utils/fileActions';

const SAMPLE_FILES: ReceivedFile[] = [
  {
    id: '1',
    name: 'zeta.pdf',
    size: 500,
    receivedAt: '2026-01-01T10:00:00.000Z',
    diskPath: '/tmp/zeta.pdf',
  },
  {
    id: '2',
    name: 'Alpha.png',
    size: 3000,
    receivedAt: '2026-01-03T10:00:00.000Z',
    diskPath: '/tmp/Alpha.png',
  },
  {
    id: '3',
    name: 'beta-report.csv',
    size: 1200,
    receivedAt: '2026-01-02T10:00:00.000Z',
    diskPath: '/tmp/beta-report.csv',
  },
];

describe('filterAndSortFiles', () => {
  it('filters case-insensitively by substring', () => {
    const res = filterAndSortFiles(SAMPLE_FILES, '  ALP ', 'date-desc');
    expect(res.map((f) => f.name)).toEqual(['Alpha.png']);
  });

  it('sorts by date, name, and size in both directions', () => {
    expect(filterAndSortFiles(SAMPLE_FILES, '', 'date-desc').map((f) => f.id)).toEqual([
      '2',
      '3',
      '1',
    ]);
    expect(filterAndSortFiles(SAMPLE_FILES, '', 'date-asc').map((f) => f.id)).toEqual([
      '1',
      '3',
      '2',
    ]);
    expect(filterAndSortFiles(SAMPLE_FILES, '', 'name-asc').map((f) => f.name)).toEqual([
      'Alpha.png',
      'beta-report.csv',
      'zeta.pdf',
    ]);
    expect(filterAndSortFiles(SAMPLE_FILES, '', 'name-desc').map((f) => f.name)).toEqual([
      'zeta.pdf',
      'beta-report.csv',
      'Alpha.png',
    ]);
    expect(filterAndSortFiles(SAMPLE_FILES, '', 'size-desc').map((f) => f.size)).toEqual([
      3000, 1200, 500,
    ]);
    expect(filterAndSortFiles(SAMPLE_FILES, '', 'size-asc').map((f) => f.size)).toEqual([
      500, 1200, 3000,
    ]);
  });

  it('detects image and video extensions eligible for thumbnails', () => {
    expect(isMediaThumbnailSupported('photo.HEIC')).toBe(true);
    expect(isMediaThumbnailSupported('clip.mov')).toBe(true);
    expect(isMediaThumbnailSupported('report.pdf')).toBe(false);
    expect(isMediaThumbnailSupported('noext')).toBe(false);
  });
});

describe('multi-select and batch delete helpers', () => {
  const ORDER = ['1', '2', '3', '4'];

  it('supports plain click, Cmd-toggle, Shift range select, and Select All', () => {
    const s1 = applyRowSelection({
      orderedIds: ORDER,
      selectedIds: new Set(),
      anchorId: null,
      clickedId: '1',
    });
    expect([...s1.selectedIds]).toEqual(['1']);
    expect(s1.anchorId).toBe('1');

    const s2 = applyRowSelection({
      orderedIds: ORDER,
      selectedIds: s1.selectedIds,
      anchorId: s1.anchorId,
      clickedId: '3',
      shiftKey: true,
    });
    expect([...s2.selectedIds]).toEqual(['1', '2', '3']);

    const s3 = applyRowSelection({
      orderedIds: ORDER,
      selectedIds: s2.selectedIds,
      anchorId: s2.anchorId,
      clickedId: '2',
      metaKey: true,
    });
    expect([...s3.selectedIds]).toEqual(['1', '3']);

    const all = toggleSelectAllVisible(ORDER, s3.selectedIds);
    expect([...all]).toEqual(['1', '3', '2', '4']);
    const none = toggleSelectAllVisible(ORDER, all);
    expect([...none]).toEqual([]);
  });

  it('continues batch delete past failures and returns partial counts', async () => {
    const res = await deleteFilesBatch(
      [
        { id: '1', name: 'a.txt' },
        { id: '2', name: 'locked.txt' },
        { id: '3', name: 'c.txt' },
      ],
      async (t) => (t.id === '2' ? { ok: false, error: 'Permission denied' } : { ok: true })
    );
    expect(res.total).toBe(3);
    expect(res.deletedIds).toEqual(['1', '3']);
    expect(res.failed).toEqual([{ id: '2', name: 'locked.txt', error: 'Permission denied' }]);
  });

  it('invokes ID-based Electron IPC channels instead of passing raw paths', async () => {
    const g = globalThis as unknown as {
      window?: { electron?: { invoke: (c: string, a?: unknown) => Promise<unknown> } };
    };
    const prevWin = g.window;
    const invoke = vi.fn(async () => ({ ok: true }));
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 })) as typeof fetch;
    g.window = { electron: { invoke } };

    try {
      openFileById('file-id-1');
      previewFileById('file-id-1');
      showInFinder('file-id-1');
      await trashAndRemoveOne('http://127.0.0.1:3000', {
        id: 'file-id-1',
        name: 'demo.pdf',
        diskPath: '/Users/demo/Downloads/DropLAN/demo.pdf',
      });

      expect(invoke).toHaveBeenCalledWith('app:openFile', 'file-id-1');
      expect(invoke).toHaveBeenCalledWith('app:previewFile', 'file-id-1');
      expect(invoke).toHaveBeenCalledWith('app:showItemInFolder', 'file-id-1');
      expect(invoke).toHaveBeenCalledWith('app:trashFile', 'file-id-1');
      expect(invoke).toHaveBeenCalledWith('app:apiRequest', {
        method: 'DELETE',
        path: '/api/files/file-id-1?registryOnly=1',
        body: undefined,
      });
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalledWith(
        expect.anything(),
        '/Users/demo/Downloads/DropLAN/demo.pdf'
      );
    } finally {
      g.window = prevWin;
      globalThis.fetch = origFetch;
    }
  });
});
