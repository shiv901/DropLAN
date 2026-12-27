import type { JSX, RefObject } from 'react';
import { QrCode } from 'lucide-react';
import type { ServerInfo } from '@droplan/types';

interface Props {
  serverInfo: ServerInfo | null;
  connectedDevices: number;
  onOpenConnectModal: () => void;
  connectBtnRef?: RefObject<HTMLButtonElement | null>;
}

/**
 * Compact V2 sidebar Connect card: always shows the online count, small QR trigger
 * button (opens "Connect a phone"), and the numeric PIN.
 */
export function ConnectCard({
  serverInfo,
  connectedDevices,
  onOpenConnectModal,
  connectBtnRef,
}: Props): JSX.Element {
  return (
    <section className="v2-connect-card" aria-label="Connect">
      <div className="v2-connect-top">
        <span className="v2-section-kicker">Connect</span>
        <span className={`v2-count-pill ${connectedDevices > 0 ? 'v2-count-pill--on' : ''}`}>
          {connectedDevices} online
        </span>
      </div>

      <div className="v2-connect-compact">
        <button
          ref={connectBtnRef}
          type="button"
          id="v2-connect-qr-btn"
          className="v2-qr-tile"
          aria-label="Connect a phone"
          title="Connect a phone"
          onClick={onOpenConnectModal}
        >
          <QrCode size={28} strokeWidth={2.2} aria-hidden="true" />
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
    </section>
  );
}

export const CollapsibleQrCard = ConnectCard;
