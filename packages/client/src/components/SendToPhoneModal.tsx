import { useEffect } from 'react';
import type { ConnectedDevice } from '@droplan/types';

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

function deviceIcon(name: string): string {
  if (/iphone|android/i.test(name)) return '📱';
  if (/ipad/i.test(name)) return '📲';
  if (/mac|windows/i.test(name)) return '💻';
  return '📱';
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
            ✕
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
              <span className="device-picker-icon">{deviceIcon(dev.name)}</span>
              <span className="device-picker-info">
                <strong>{dev.name}</strong>
                <small>
                  Connected{' '}
                  {new Date(dev.connectedAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </small>
              </span>
              <span className="device-picker-arrow">→</span>
            </button>
          ))}

          {devices.length > 1 && (
            <button
              className="device-picker-item device-picker-item--all"
              disabled={sending}
              onClick={() => onSelectTarget('all')}
            >
              <span className="device-picker-icon">📡</span>
              <span className="device-picker-info">
                <strong>All Connected Devices ({devices.length})</strong>
                <small>Every connected phone can save</small>
              </span>
              <span className="device-picker-arrow">→</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
