import type { Request, Response } from 'express';
import { createReadStream, statSync } from 'fs';
import { basename } from 'path';

export interface StreamCompleteInfo {
  isFullOrEnd: boolean;
}

export interface StreamProgressInfo {
  bytesTransferred: number;
  totalBytes: number;
  pct: number;
}

export interface StreamFileOptions {
  onProgress?: (info: StreamProgressInfo) => void;
  onComplete?: (info: StreamCompleteInfo) => void;
  onAbort?: () => void;
}

/**
 * Stream a file over HTTP with Range (206 Partial Content) support.
 */
export function streamFileWithRange(
  req: Request,
  res: Response,
  diskPath: string,
  fileName: string,
  options?: StreamFileOptions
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
    let parsedStart: number;
    let parsedEnd: number;

    if (!parts[0] && parts[1]) {
      const suffix = parseInt(parts[1], 10);
      if (Number.isNaN(suffix) || suffix <= 0) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }
      parsedStart = Math.max(0, fileSize - suffix);
      parsedEnd = fileSize - 1;
    } else {
      parsedStart = parts[0] ? parseInt(parts[0], 10) : NaN;
      parsedEnd = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
    }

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

  const isFinalRange = !isRange || end >= fileSize - 1;
  const isProbeRange = isRange && !isFinalRange && end - start + 1 <= 64;
  let aborted = false;

  if (fileSize === 0) {
    res.on('finish', () => {
      if (aborted) return;
      options?.onProgress?.({ bytesTransferred: 0, totalBytes: 0, pct: 100 });
      options?.onComplete?.({ isFullOrEnd: true });
    });
    res.end();
    return;
  }

  const stream = createReadStream(diskPath, isRange ? { start, end } : undefined);
  let streamed = 0;
  let lastEmitAt = 0;

  if (options?.onProgress && !isProbeRange) {
    stream.on('data', (chunk: Buffer | string) => {
      const len = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      streamed += len;
      const bytesTransferred = Math.min(fileSize, start + streamed);
      const now = Date.now();
      if (lastEmitAt === 0 || now - lastEmitAt >= 1000) {
        lastEmitAt = now;
        const pct = Math.min(99, Math.round((bytesTransferred / fileSize) * 100));
        options.onProgress?.({ bytesTransferred, totalBytes: fileSize, pct });
      }
    });
  }

  res.on('close', () => {
    if (!res.writableEnded) {
      aborted = true;
      stream.destroy();
      options?.onAbort?.();
    }
  });

  res.on('finish', () => {
    if (aborted) return;
    if (isFinalRange && !isProbeRange) {
      options?.onProgress?.({ bytesTransferred: fileSize, totalBytes: fileSize, pct: 100 });
    }
    options?.onComplete?.({ isFullOrEnd: isFinalRange });
  });

  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to read file' });
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}
