import { useEffect, useMemo, useRef, type JSX, type KeyboardEvent } from 'react';
import { Check, Copy, QrCode, Smartphone } from 'lucide-react';
import type { ConnectedDevice, ServerInfo } from '@droplan/types';
import { useUIStore } from '../../stores/uiStore';

interface Props {
  serverInfo: ServerInfo | null;
  devices: ConnectedDevice[];
  connectedDevices: number;
  urlCopied: boolean;
  onCopyUrl: () => void;
  onRefreshQr?: () => void | Promise<void>;
  onClearQr?: () => void;
  onOpenPairAndroid?: () => void | Promise<void>;
}

interface ViewProps extends Props {
  expanded: boolean;
  secondsLeft: number | null;
  onToggle: () => void;
  onCollapse: () => void;
}

/** Pure Escape-key check for collapsing an expanded QR drawer. */
export function shouldCollapseOnQrKey(key: string, expanded: boolean): boolean {
  return expanded && key === 'Escape';
}

/** Presentational V2 sidebar connection card with collapsible QR drawer. */
export function CollapsibleQrCardView({
  serverInfo,
  connectedDevices,
  urlCopied,
  onCopyUrl,
  expanded,
  secondsLeft,
  onToggle,
  onCollapse,
  onOpenPairAndroid,
}: ViewProps): JSX.Element {
  const toggleBtnRef = useRef<HTMLButtonElement | null>(null);

  const handleCardKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (shouldCollapseOnQrKey(e.key, expanded)) {
      e.preventDefault();
      onCollapse();
      toggleBtnRef.current?.focus();
    }
  };

  return (
    <div className="v2-connect-card" onKeyDown={handleCardKeyDown}>
      <div className="v2-connect-top">
        <span className="v2-section-kicker">Connect</span>
        <span className={`v2-count-pill ${connectedDevices > 0 ? 'v2-count-pill--on' : ''}`}>
          {connectedDevices} online
        </span>
      </div>

      <div className="v2-connect-compact">
        <button
          ref={toggleBtnRef}
          type="button"
          className={`v2-qr-tile ${expanded ? 'v2-qr-tile--open' : ''}`}
          aria-expanded={expanded}
          aria-label="Show QR code"
          title={expanded ? 'Hide QR code' : 'Show QR code'}
          onClick={onToggle}
        >
          <QrCode size={30} strokeWidth={2.2} aria-hidden="true" />
        </button>

        {serverInfo?.sessionCode && (
          <div className="v2-connect-pin-col" aria-label={`PIN ${serverInfo.sessionCode}`}>
            <span className="v2-meta-label">PIN</span>
            <div className="v2-pin-digits">
              {serverInfo.sessionCode.split('').map((digit, i) => (
                <span key={i} className="v2-pin-digit-plain">
                  {digit}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className={`v2-qr-collapse-wrap ${expanded ? 'v2-qr-collapse-wrap--open' : ''}`}>
        <div className="v2-qr-collapse-inner">
          {expanded && (
            <div className="v2-qr-expanded-area">
              <button
                type="button"
                className="v2-qr-frame v2-qr-frame-btn"
                onClick={onCollapse}
                aria-label="Hide QR code"
                title="Click to hide QR code"
              >
                {serverInfo?.qrDataUrl ? (
                  <img src={serverInfo.qrDataUrl} alt="Connect QR Code" className="v2-qr-img" />
                ) : (
                  <div className="qr-placeholder">
                    <div className="qr-spinner" />
                  </div>
                )}
              </button>
              <p className="v2-qr-caption">Scan with your phone&apos;s camera</p>
              <div className="v2-qr-meta-row">
                {secondsLeft !== null && (
                  <span className="v2-qr-countdown">Hides in {secondsLeft}s</span>
                )}
                <button type="button" className="v2-qr-hide-btn" onClick={onCollapse}>
                  Hide
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {serverInfo?.lanUrl && (
        <div className="v2-url-row">
          <span className="v2-url-text" title={serverInfo.lanUrl}>
            {serverInfo.lanUrl}
          </span>
          <button
            type="button"
            className="v2-icon-btn"
            onClick={onCopyUrl}
            aria-label="Copy network URL"
            title="Copy URL"
          >
            {urlCopied ? (
              <Check size={14} strokeWidth={2.2} />
            ) : (
              <Copy size={14} strokeWidth={1.9} />
            )}
          </button>
        </div>
      )}

      {onOpenPairAndroid && (
        <button
          type="button"
          className="v2-pair-android-btn"
          onClick={() => void onOpenPairAndroid()}
        >
          <Smartphone size={13} strokeWidth={2} aria-hidden="true" />
          <span>Pair Android app</span>
        </button>
      )}
    </div>
  );
}

/** Connected V2 sidebar connection card driven by uiStore QR panel state. */
export function CollapsibleQrCard(props: Props): JSX.Element {
  const { devices, serverInfo, onRefreshQr, onClearQr } = props;
  const qrInitialized = useUIStore((s) => s.qrInitialized);
  const qrExpandedStore = useUIStore((s) => s.qrExpanded);
  const qrSecondsLeft = useUIStore((s) => s.qrSecondsLeft);
  const syncQrDevices = useUIStore((s) => s.syncQrDevices);
  const toggleQr = useUIStore((s) => s.toggleQr);
  const collapseQr = useUIStore((s) => s.collapseQr);
  const clearQrTimers = useUIStore((s) => s.clearQrTimers);

  const deviceIds = useMemo(() => devices.map((d) => d.id), [devices]);
  const expanded = qrInitialized ? qrExpandedStore : devices.length === 0;
  const prevExpandedRef = useRef<boolean>(expanded);
  const hasQrRef = useRef<boolean>(Boolean(serverInfo?.qrDataUrl));
  hasQrRef.current = Boolean(serverInfo?.qrDataUrl);

  useEffect(() => {
    syncQrDevices(devices);
  }, [devices, syncQrDevices]);

  useEffect(() => {
    const wasExpanded = prevExpandedRef.current;
    prevExpandedRef.current = expanded;

    if (expanded) {
      if (!wasExpanded || !hasQrRef.current) {
        void onRefreshQr?.();
      }
      const rotateTimer = setInterval(() => {
        void onRefreshQr?.();
      }, 60_000);
      return () => clearInterval(rotateTimer);
    }

    if (wasExpanded) {
      onClearQr?.();
    }
    return undefined;
  }, [expanded, onRefreshQr, onClearQr]);

  useEffect(() => () => clearQrTimers(), [clearQrTimers]);

  return (
    <CollapsibleQrCardView
      {...props}
      expanded={expanded}
      secondsLeft={qrSecondsLeft}
      onToggle={() => toggleQr(deviceIds)}
      onCollapse={collapseQr}
    />
  );
}
