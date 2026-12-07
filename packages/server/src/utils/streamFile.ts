import type { Request, Response } from 'express';
import { createReadStream, statSync } from 'fs';
import { basename } from 'path';

export interface StreamCompleteInfo {
  isFullOrEnd: boolean;
}

/**
 * Stream a file over HTTP with Range (206 Partial Content) support.
 */
export function streamFileWithRange(
  req: Request,
  res: Response,
  diskPath: string,
  fileName: string,
  onComplete?: (info: StreamCompleteInfo) => void
): void {
  const stat = statSync(diskPath);
  const fileSize = stat.size;
  const range = req.headers['range'];
  const safeFilename = basename(fileName).replace(/[^\w\s. -]/g, '_');

  let start = 0;
  let end = Math.max(0, fileSize - 1);
  let isRange = false;

  if (range && fileSize > 0) {
    const parts = range.replace(/bytes=/, '').split('-');
    const parsedStart = parts[0] ? parseInt(parts[0], 10) : 0;
    const parsedEnd = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

    if (
      Number.isNaN(parsedStart) ||
      Number.isNaN(parsedEnd) ||
      parsedStart < 0 ||
      parsedStart >= fileSize ||
      parsedEnd < parsedStart
    ) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }

    start = parsedStart;
    end = Math.min(parsedEnd, fileSize - 1);
    isRange = true;
  }

  if (isRange) {
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${safeFilename}"`,
    });
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `attachment; filename="${safeFilename}"`,
    });
  }

  if (onComplete) {
    res.on('finish', () => {
      onComplete({ isFullOrEnd: !isRange || end >= fileSize - 1 });
    });
  }

  if (fileSize === 0) {
    res.end();
    return;
  }

  const stream = createReadStream(diskPath, isRange ? { start, end } : undefined);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to read file' });
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}
