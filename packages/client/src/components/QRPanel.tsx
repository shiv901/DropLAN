/**
 * QRPanel — displays the QR code, LAN URL, and connected device count
 * Fetches server info via Electron IPC with retry logic
 */

import { useEffect, useState, useCallback, type JSX } from 'react';
import { AlertTriangle, Check, Copy } from 'lucide-react';
import type { ServerInfo } from '@droplan/types';

interface Props {
  connectedDevices?: number;
}

export function QRPanel({ connectedDevices = 0 }: Props): JSX.Element {
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);

  const refreshInfo = useCallback(async (): Promise<boolean> => {
    try {
      const result = (await window.electron?.invoke('app:getServerInfo')) as ServerInfo | undefined;
      if (result?.qrDataUrl && result?.sessionCode) {
        setInfo((prev) =>
          prev?.lanUrl === result.lanUrl &&
          prev?.sessionCode === result.sessionCode &&
          prev?.qrDataUrl === result.qrDataUrl
            ? prev
            : result
        );
        setError(false);
        return true;
      }
    } catch {
      /* IPC not ready yet */
    }
    return false;
  }, []);

  useEffect(() => {
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 60;

    const tryFetch = async () => {
      if (cancelled) return;
      attempts++;
      const ok = await refreshInfo();
      if (ok || cancelled) return;

      if (attempts < maxAttempts) {
        setTimeout(tryFetch, 500);
      } else {
        setError(true);
      }
    };

    void tryFetch();

    const onNetworkOrFocus = () => {
      void refreshInfo();
    };
    window.addEventListener('focus', onNetworkOrFocus);
    window.addEventListener('online', onNetworkOrFocus);
    const refreshTimer = setInterval(() => {
      void refreshInfo();
    }, 60_000);

    return () => {
      cancelled = true;
      clearInterval(refreshTimer);
      window.removeEventListener('focus', onNetworkOrFocus);
      window.removeEventListener('online', onNetworkOrFocus);
    };
  }, [refreshInfo]);

  const copyUrl = async () => {
    if (!info?.lanUrl) return;
    try {
      await navigator.clipboard.writeText(info.lanUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  };
  return (
    <div className="qr-panel">
      <div className="qr-header">
        <h2>Scan to Connect</h2>
        <p className="qr-subtitle">Any device on this network</p>
      </div>

      <div className="qr-code-wrap">
        {info?.qrDataUrl ? (
          <img src={info.qrDataUrl} alt="QR Code" className="qr-image" />
        ) : error ? (
          <div className="qr-placeholder qr-error">
            <AlertTriangle size={24} strokeWidth={1.8} />
            <p>Server not ready</p>
          </div>
        ) : (
          <div className="qr-placeholder">
            <div className="qr-spinner" />
          </div>
        )}
      </div>

      {/* Connected device count badge */}
      <div className={`device-badge ${connectedDevices > 0 ? 'device-badge--active' : ''}`}>
        <span className="device-badge-dot" />
        {connectedDevices > 0
          ? `${connectedDevices} device${connectedDevices !== 1 ? 's' : ''} connected`
          : 'No devices connected'}
      </div>

      {info && (
        <div className="qr-url-row">
          <span className="qr-url">{info.lanUrl}</span>
          <button className="copy-btn" onClick={copyUrl} title="Copy URL" aria-label="Copy URL">
            {copied ? <Check size={14} strokeWidth={2.2} /> : <Copy size={14} strokeWidth={1.9} />}
          </button>
        </div>
      )}

      {/* Manual entry PIN — shown when server info is available */}
      {info?.sessionCode && (
        <div className="pin-display">
          <span className="pin-display-label">No camera? Enter this code at the URL above</span>
          <div className="pin-display-boxes">
            {info.sessionCode.split('').map((digit, i) => (
              <span key={i} className="pin-display-box">
                {digit}
              </span>
            ))}
          </div>
        </div>
      )}

      {!info && !error && (
        <div className="qr-url-row">
          <span className="qr-url qr-url-loading">Starting server…</span>
        </div>
      )}
    </div>
  );
}
