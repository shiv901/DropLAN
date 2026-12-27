import { useEffect, type JSX } from 'react';
import { ArrowRight, Laptop, Radio, Smartphone, Tablet, X } from 'lucide-react';
import type { ConnectedDevice } from '@droplan/types';
import { formatDeviceLabel } from '../utils/targetResolver';

interface Props {
  open: boolean;
  filePaths: string[];
  devices: ConnectedDevice[];
  sending: boolean;
  onSelectTarget: (targetDeviceId: string) => void;
  onClose: () => void;
}

function fileBasename(p: string): string {
  const parts = p.split(/[/\\]/);
  return parts[parts.length - 1] ?? p;
}

function DeviceIcon({ name }: { name: string }): JSX.Element {
  if (/ipad/i.test(name)) return <Tablet size={18} strokeWidth={1.9} />;
  if (/mac|windows/i.test(name)) return <Laptop size={18} strokeWidth={1.9} />;
  return <Smartphone size={18} strokeWidth={1.9} />;
}

/**
 * Modal for picking which connected device should receive pushed file(s).
 */
export function SendToPhoneModal({
  open,
  filePaths,
  devices,
  sending,
  onSelectTarget,
  onClose,
}: Props): JSX.Element | null {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sending) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, sending, onClose]);

  if (!open) return null;

  const summary =
    filePaths.length === 1
      ? fileBasename(filePaths[0] ?? '')
      : `${filePaths.length} files selected`;

  return (
    <div
      className="device-picker-backdrop"
      onClick={() => {
        if (!sending) onClose();
      }}
    >
      <div
        className="device-picker-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Send to Phone"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="device-picker-header">
          <div>
            <h3>Send to Phone</h3>
            <p className="device-picker-file" title={summary}>
              {summary}
            </p>
          </div>
          <button
            className="settings-close-btn"
            onClick={onClose}
            disabled={sending}
            aria-label="Close"
          >
            <X size={14} strokeWidth={2} />
          </button>
        </div>

        <div className="device-picker-list">
          {devices.map((dev) => (
            <button
              key={dev.id}
              className="device-picker-item"
              disabled={sending}
              onClick={() => onSelectTarget(dev.id)}
            >
              <span className="device-picker-icon">
                <DeviceIcon name={dev.name} />
              </span>
              <span className="device-picker-info">
                <strong>{formatDeviceLabel(dev)}</strong>
                <small>
                  Connected{' '}
                  {new Date(dev.connectedAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </small>
              </span>
              <span className="device-picker-arrow">
                <ArrowRight size={15} strokeWidth={2} />
              </span>
            </button>
          ))}

          {devices.length > 1 && (
            <button
              className="device-picker-item device-picker-item--all"
              disabled={sending}
              onClick={() => onSelectTarget('all')}
            >
              <span className="device-picker-icon">
                <Radio size={18} strokeWidth={1.9} />
              </span>
              <span className="device-picker-info">
                <strong>All Connected Devices ({devices.length})</strong>
                <small>Every connected phone can save</small>
              </span>
              <span className="device-picker-arrow">
                <ArrowRight size={15} strokeWidth={2} />
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
