import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { UploadProgress } from '../hooks/useDropLanController';
import { UploadQueueSummary, summarizeUploads } from './UploadQueueSummary';

const UPLOADS: UploadProgress[] = [
  { uploadId: 'u1', filename: 'photo-1.jpg', pct: 50, received: 500, total: 1000, speedBps: 200 },
  { uploadId: 'u2', filename: 'video-2.mp4', pct: 25, received: 500, total: 2000, speedBps: 400 },
];

describe('UploadQueueSummary', () => {
  it('computes aggregate totals and combined speed', () => {
    expect(summarizeUploads(UPLOADS)).toEqual({
      count: 2,
      receivedBytes: 1000,
      totalBytes: 3000,
      pct: 33,
      speedBps: 600,
    });
  });

  it('renders single file row when 1 upload is active', () => {
    const first = UPLOADS[0];
    if (!first) throw new Error('Expected fixture item');
    const html = renderToStaticMarkup(<UploadQueueSummary uploads={[first]} variant="v2" />);
    expect(html).toContain('photo-1.jpg');
    expect(html).not.toContain('Uploading 1 files');
  });

  it('renders compact summary row when multiple uploads are active', () => {
    const html = renderToStaticMarkup(<UploadQueueSummary uploads={UPLOADS} variant="v2" />);
    expect(html).toContain('Uploading 2 files');
    expect(html).toContain('33%');
  });
});
