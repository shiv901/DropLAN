import { describe, expect, it } from 'vitest';
import type { ReceivedFile } from '@droplan/types';
import { filterAndSortFiles, isMediaThumbnailSupported } from './FileList';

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
