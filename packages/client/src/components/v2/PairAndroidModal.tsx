import { useEffect, useRef, useState, type JSX } from 'react';
import { Check, Copy, RefreshCw, Smartphone, X } from 'lucide-react';
import type { AndroidPairQrInfo, PendingApprovalRequest } from '@droplan/types';

interface Props {
  open: boolean;
  pairQr: AndroidPairQrInfo | null;
  loading: boolean;
  pendingPairRequests?: PendingApprovalRequest[];
  onApprovePair?: (id: string) => void | Promise<unknown>;
  onDenyPair?: (id: string) => void | Promise<unknown>;
  onBlockPair?: (id: string) => void | Promise<unknown>;
  onRefresh: () => void | Promise<unknown>;
  onClose: () => void;
}

/**
 * Single-use 90s pairing QR modal for the optional DropLAN Android app.
 * Encodes the pinned ECDSA P-256 SPKI SHA-256 fingerprint (`fp`) and pairing
 * secret solely inside the QR payload while displaying the LAN HTTPS endpoint.
 */
export function PairAndroidModal({
  open,
  pairQr,
  loading,
  pendingPairRequests = [],
  onApprovePair,
  onDenyPair,
  onBlockPair,
  onRefresh,
  onClose,
}: Props): JSX.Element | null {
  const [secondsLeft, setSecondsLeft] = useState<number>(90);
  const [linkCopied, setLinkCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setLinkCopied(false);
  }, [open, pairQr?.pairUrl]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyPairUrl = async () => {
    const url = pairQr?.pairUrl;
    if (!url) return;
    let copied = false;
    try {
      const electronBridge = (
        window as unknown as {
          electron?: { invoke?: (ch: string, arg?: unknown) => Promise<void> };
        }
      ).electron;
      if (electronBridge?.invoke) {
        await electronBridge.invoke('app:writeClipboard', url);
        copied = true;
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        copied = true;
      }
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
    if (copied) {
      setLinkCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setLinkCopied(false), 2000);
    }
  };

  useEffect(() => {
    if (!open || !pairQr?.expiresAt) {
      setSecondsLeft(90);
      return;
    }
    const update = () => {
      const remaining = Math.max(0, Math.ceil((Date.parse(pairQr.expiresAt) - Date.now()) / 1000));
      setSecondsLeft(Number.isNaN(remaining) ? 0 : remaining);
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [open, pairQr?.expiresAt]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const expired = Boolean(pairQr) && secondsLeft <= 0;

  return (
    <div className="device-picker-backdrop" onClick={onClose}>
      <div
        className="device-picker-modal pair-android-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Pair Android app"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="device-picker-header">
          <div className="pair-android-head-title">
            <span className="pair-android-icon">
              <Smartphone size={18} strokeWidth={2} />
            </span>
            <div>
              <h3>Pair Android app</h3>
              <p className="device-picker-file">Scan with DropLAN for Android over Wi-Fi</p>
            </div>
          </div>
          <button className="settings-close-btn" onClick={onClose} aria-label="Close">
            <X size={14} strokeWidth={2} />
          </button>
        </div>

        <div className="pair-android-body">
          {pendingPairRequests.length > 0 ? (
            <div
              className="v2-approval-list"
              role="region"
              aria-label="Android pairing confirmation"
            >
              {pendingPairRequests.map((req) => (
                <div key={req.id} className="v2-approval-card">
                  <div className="v2-approval-head">
                    <span className="v2-approval-title">Confirm Android app pairing</span>
                  </div>
                  <div className="v2-approval-device">{req.deviceName}</div>
                  <div className="v2-approval-meta">
                    <span>{req.sourceIp}</span>
                  </div>
                  <div className="v2-approval-actions">
                    <button
                      type="button"
                      className="v2-approval-btn v2-approval-btn--allow"
                      onClick={() => void onApprovePair?.(req.id)}
                    >
                      Allow
                    </button>
                    <button
                      type="button"
                      className="v2-approval-btn"
                      onClick={() => void onDenyPair?.(req.id)}
                    >
                      Deny
                    </button>
                    <button
                      type="button"
                      className="v2-approval-btn v2-approval-btn--block"
                      onClick={() => void onBlockPair?.(req.id)}
                    >
                      Block
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="v2-qr-frame pair-android-qr-frame">
              {pairQr?.qrDataUrl && !expired ? (
                <img src={pairQr.qrDataUrl} alt="Android Pairing QR Code" className="v2-qr-img" />
              ) : expired ? (
                <div className="pair-android-expired">
                  <p>Code expired</p>
                  <button
                    type="button"
                    className="pair-android-refresh-btn"
                    onClick={() => void onRefresh()}
                    disabled={loading}
                  >
                    <RefreshCw size={14} strokeWidth={2} />
                    Generate new code
                  </button>
                </div>
              ) : (
                <div className="qr-placeholder">
                  <div className="qr-spinner" />
                </div>
              )}
            </div>
          )}

          {pairQr && (
            <>
              <div className="pair-android-meta-row">
                <span className="pair-android-expiry">
                  {expired ? 'Single-use code expired' : `Expires in ${secondsLeft}s · Single-use`}
                </span>
                {!expired && (
                  <button
                    type="button"
                    className="v2-qr-hide-btn"
                    onClick={() => void onRefresh()}
                    disabled={loading}
                  >
                    New code
                  </button>
                )}
              </div>

              <div className="pair-android-details">
                <div className="pair-android-detail-row pair-android-detail-row--inline">
                  <div className="pair-android-detail-text">
                    <span className="v2-meta-label">HTTPS</span>
                    <span className="pair-android-mono">
                      {pairQr.host}:{pairQr.httpsPort}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="pair-android-copy-btn"
                    onClick={() => void handleCopyPairUrl()}
                    disabled={expired}
                  >
                    {linkCopied ? (
                      <>
                        <Check size={13} strokeWidth={2.2} />
                        Copied link
                      </>
                    ) : (
                      <>
                        <Copy size={13} strokeWidth={2} />
                        Copy pairing link
                      </>
                    )}
                  </button>
                </div>
              </div>
            </>
          )}

          <p className="pair-android-hint">
            You&apos;ll confirm the pairing request on this Mac once your phone scans the code.
          </p>
        </div>
      </div>
    </div>
  );
}
