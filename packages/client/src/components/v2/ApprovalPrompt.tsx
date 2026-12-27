import type { JSX } from 'react';
import { Ban, Check, ShieldAlert, X } from 'lucide-react';
import type { PendingApprovalRequest } from '@droplan/types';

interface Props {
  pendingRequests: PendingApprovalRequest[];
  onApprove?: (id: string) => void | Promise<unknown>;
  onDeny?: (id: string) => void | Promise<unknown>;
  onBlock?: (id: string) => void | Promise<unknown>;
}

function formatApprovalTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Universal top-center floating approval prompt rendered above all modals and panels
 * so incoming browser connection or Android pairing requests never distort layouts.
 */
export function ApprovalPrompt({
  pendingRequests,
  onApprove,
  onDeny,
  onBlock,
}: Props): JSX.Element | null {
  if (pendingRequests.length === 0) return null;

  return (
    <div
      className="v2-approval-overlay"
      role="region"
      aria-label="Pending device approvals"
      aria-live="assertive"
    >
      {pendingRequests.map((req) => (
        <div key={req.id} className="v2-approval-card">
          <div className="v2-approval-head">
            <ShieldAlert
              size={14}
              strokeWidth={2}
              className="v2-approval-icon"
              aria-hidden="true"
            />
            <span className="v2-approval-title">
              {req.kind === 'android_pair' ? 'Android app pairing request' : 'Connection request'}
            </span>
          </div>
          <div className="v2-approval-device">{req.deviceName}</div>
          <div className="v2-approval-meta">
            <span>{req.sourceIp}</span>
            <span>·</span>
            <span>{formatApprovalTime(req.createdAt)}</span>
          </div>
          <div className="v2-approval-actions">
            <button
              type="button"
              className="v2-approval-btn v2-approval-btn--allow"
              onClick={() => void onApprove?.(req.id)}
            >
              <Check size={13} strokeWidth={2.2} aria-hidden="true" />
              Allow
            </button>
            <button type="button" className="v2-approval-btn" onClick={() => void onDeny?.(req.id)}>
              <X size={13} strokeWidth={2} aria-hidden="true" />
              Deny
            </button>
            <button
              type="button"
              className="v2-approval-btn v2-approval-btn--block"
              onClick={() => void onBlock?.(req.id)}
            >
              <Ban size={13} strokeWidth={2} aria-hidden="true" />
              Block
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
