import { useState, type JSX } from 'react';
import { ArrowUpFromLine, ChevronDown, ChevronRight } from 'lucide-react';
import { formatBytes, formatSpeed, type UploadProgress } from '../hooks/useDropLanController';

export interface UploadSummary {
  count: number;
  receivedBytes: number;
  totalBytes: number;
  pct: number;
  speedBps: number;
}

/** Compute aggregate progress metrics across all active incoming uploads. */
export function summarizeUploads(uploads: UploadProgress[]): UploadSummary {
  let receivedBytes = 0;
  let totalBytes = 0;
  let speedBps = 0;
  for (const u of uploads) {
    receivedBytes += u.received;
    totalBytes += u.total;
    if (u.speedBps && u.speedBps > 0) speedBps += u.speedBps;
  }
  const pct = totalBytes > 0 ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : 0;
  return { count: uploads.length, receivedBytes, totalBytes, pct, speedBps };
}

interface Props {
  uploads: UploadProgress[];
  variant?: 'v1' | 'v2';
}

/**
 * Compact multi-upload summary with expandable per-file rows when >1 upload runs concurrently.
 */
export function UploadQueueSummary({ uploads, variant = 'v2' }: Props): JSX.Element | null {
  const [expanded, setExpanded] = useState(false);

  if (uploads.length === 0) return null;

  const summary = summarizeUploads(uploads);
  const summarySpeed = formatSpeed(summary.speedBps);

  if (variant === 'v1') {
    if (uploads.length === 1) {
      const u = uploads[0];
      if (!u) return null;
      const speed = formatSpeed(u.speedBps);
      return (
        <div className="active-uploads">
          <div className="active-upload-item">
            <div className="active-upload-header">
              <span className="active-upload-label" title={u.filename}>
                <ArrowUpFromLine size={13} strokeWidth={2} />
                {u.filename}
              </span>
              <span className="active-upload-total">{formatBytes(u.total)}</span>
            </div>
            <div className="active-upload-meta">
              <span className="active-upload-bytes">
                {u.pct}% · {formatBytes(u.received)} / {formatBytes(u.total)}
              </span>
              {speed && <span className="active-upload-speed">{speed}</span>}
            </div>
            <div className="active-upload-bar">
              <div className="active-upload-fill" style={{ width: `${u.pct}%` }} />
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="active-uploads">
        <div className="active-upload-item active-upload-item--summary">
          <div className="active-upload-header">
            <span className="active-upload-label">
              <ArrowUpFromLine size={13} strokeWidth={2} />
              Uploading {summary.count} files
            </span>
            <button
              type="button"
              className="upload-summary-toggle"
              onClick={() => setExpanded((prev) => !prev)}
              aria-expanded={expanded}
            >
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {expanded ? 'Hide' : 'Details'}
            </button>
          </div>
          <div className="active-upload-meta">
            <span className="active-upload-bytes">
              {summary.pct}% · {formatBytes(summary.receivedBytes)} /{' '}
              {formatBytes(summary.totalBytes)}
            </span>
            {summarySpeed && <span className="active-upload-speed">{summarySpeed}</span>}
          </div>
          <div className="active-upload-bar">
            <div className="active-upload-fill" style={{ width: `${summary.pct}%` }} />
          </div>
        </div>
        {expanded &&
          uploads.map((u) => {
            const speed = formatSpeed(u.speedBps);
            return (
              <div key={u.uploadId} className="active-upload-item">
                <div className="active-upload-header">
                  <span className="active-upload-label" title={u.filename}>
                    <ArrowUpFromLine size={13} strokeWidth={2} />
                    {u.filename}
                  </span>
                  <span className="active-upload-total">{formatBytes(u.total)}</span>
                </div>
                <div className="active-upload-meta">
                  <span className="active-upload-bytes">
                    {u.pct}% · {formatBytes(u.received)} / {formatBytes(u.total)}
                  </span>
                  {speed && <span className="active-upload-speed">{speed}</span>}
                </div>
                <div className="active-upload-bar">
                  <div className="active-upload-fill" style={{ width: `${u.pct}%` }} />
                </div>
              </div>
            );
          })}
      </div>
    );
  }

  if (uploads.length === 1) {
    const u = uploads[0];
    if (!u) return null;
    const speed = formatSpeed(u.speedBps);
    return (
      <div className="v2-transfer-row">
        <span className="v2-transfer-dir v2-transfer-dir--in">
          <ArrowUpFromLine size={14} strokeWidth={2} />
        </span>
        <div className="v2-transfer-body">
          <div className="v2-transfer-line">
            <span className="v2-transfer-name" title={u.filename}>
              {u.filename}
            </span>
            <span className="v2-transfer-meta">
              {u.pct}% · {formatBytes(u.received)} / {formatBytes(u.total)}
              {speed ? ` · ${speed}` : ''}
            </span>
          </div>
          <div className="v2-progress-track">
            <div className="v2-progress-fill" style={{ width: `${u.pct}%` }} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="v2-transfer-row v2-transfer-row--summary">
        <span className="v2-transfer-dir v2-transfer-dir--in">
          <ArrowUpFromLine size={14} strokeWidth={2} />
        </span>
        <div className="v2-transfer-body">
          <div className="v2-transfer-line">
            <span className="v2-transfer-name">Uploading {summary.count} files</span>
            <span className="v2-transfer-meta">
              {summary.pct}% · {formatBytes(summary.receivedBytes)} /{' '}
              {formatBytes(summary.totalBytes)}
              {summarySpeed ? ` · ${summarySpeed}` : ''}
            </span>
          </div>
          <div className="v2-progress-track">
            <div className="v2-progress-fill" style={{ width: `${summary.pct}%` }} />
          </div>
        </div>
        <button
          type="button"
          className="upload-summary-toggle"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          aria-label={expanded ? 'Hide individual uploads' : 'Show individual uploads'}
        >
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {expanded ? 'Hide' : `${summary.count}`}
        </button>
      </div>
      {expanded &&
        uploads.map((u) => {
          const speed = formatSpeed(u.speedBps);
          return (
            <div key={u.uploadId} className="v2-transfer-row v2-transfer-row--sub">
              <span className="v2-transfer-dir v2-transfer-dir--in">
                <ArrowUpFromLine size={13} strokeWidth={2} />
              </span>
              <div className="v2-transfer-body">
                <div className="v2-transfer-line">
                  <span className="v2-transfer-name" title={u.filename}>
                    {u.filename}
                  </span>
                  <span className="v2-transfer-meta">
                    {u.pct}% · {formatBytes(u.received)} / {formatBytes(u.total)}
                    {speed ? ` · ${speed}` : ''}
                  </span>
                </div>
                <div className="v2-progress-track">
                  <div className="v2-progress-fill" style={{ width: `${u.pct}%` }} />
                </div>
              </div>
            </div>
          );
        })}
    </>
  );
}
