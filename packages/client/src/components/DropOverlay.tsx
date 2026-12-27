import { useState, type DragEvent, type JSX } from 'react';
import { Send, Smartphone, Users, WifiOff } from 'lucide-react';
import type { ConnectedDevice } from '@droplan/types';
import { formatDeviceLabel } from '../utils/targetResolver';

export type DropTargetResolution =
  | { mode: 'no-devices' }
  | { mode: 'send'; targetDeviceId: string; targetLabel: string }
  | { mode: 'choose-target' };

/** True only when DataTransfer carries external OS files (ignores in-app text drags). */
export function isExternalFileDrag(
  dataTransfer: Pick<DataTransfer, 'types'> | null | undefined
): boolean {
  if (!dataTransfer?.types) return false;
  return Array.from(dataTransfer.types).includes('Files');
}

/** Resolve target device for dropped files given 0/1/many devices and optional hovered chip ID. */
export function resolveDropTarget(
  devices: ConnectedDevice[],
  chipTargetId?: string | null
): DropTargetResolution {
  if (devices.length === 0) return { mode: 'no-devices' };
  if (devices.length === 1 && devices[0]) {
    return { mode: 'send', targetDeviceId: devices[0].id, targetLabel: devices[0].name };
  }
  if (chipTargetId === 'all') {
    return { mode: 'send', targetDeviceId: 'all', targetLabel: 'All devices' };
  }
  if (chipTargetId) {
    const match = devices.find((d) => d.id === chipTargetId);
    if (match) return { mode: 'send', targetDeviceId: match.id, targetLabel: match.name };
  }
  return { mode: 'choose-target' };
}

interface DropOverlayProps {
  visible: boolean;
  devices: ConnectedDevice[];
  onDropFiles: (e: DragEvent<HTMLElement>, targetDeviceId?: string) => void;
}

/** Full-window Finder drop overlay for V2 Mac shell with 0/1/N target handling. */
export function DropOverlay({
  visible,
  devices,
  onDropFiles,
}: DropOverlayProps): JSX.Element | null {
  const [hoverTarget, setHoverTarget] = useState<string | null>(null);

  if (!visible) return null;

  const isMulti = devices.length > 1;
  const single = devices.length === 1 ? devices[0] : undefined;

  return (
    <div
      className="v2-drop-overlay"
      role="region"
      aria-label="Drop files to send"
      onDragOver={(e) => {
        if (!isExternalFileDrag(e.dataTransfer)) return;
        e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setHoverTarget(null);
        onDropFiles(e);
      }}
    >
      <div className={`v2-drop-card ${devices.length === 0 ? 'v2-drop-card--disabled' : ''}`}>
        <div className="v2-drop-icon">
          {devices.length === 0 ? (
            <WifiOff size={28} strokeWidth={1.8} />
          ) : (
            <Send size={28} strokeWidth={1.8} />
          )}
        </div>
        <h2 className="v2-drop-title">
          {devices.length === 0
            ? 'No phone connected'
            : single
              ? `Drop to send to ${formatDeviceLabel(single)}`
              : 'Drop onto a device to send'}
        </h2>
        <p className="v2-drop-subtitle">
          {devices.length === 0
            ? 'Scan the QR code or connect a phone first'
            : single
              ? 'Release to send files immediately'
              : 'Drop on a chip below, or drop anywhere to choose'}
        </p>

        {isMulti && (
          <div className="v2-drop-chips">
            {devices.map((d) => (
              <div
                key={d.id}
                className={`v2-drop-chip ${hoverTarget === d.id ? 'v2-drop-chip--active' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setHoverTarget(d.id);
                }}
                onDragLeave={() => setHoverTarget((curr) => (curr === d.id ? null : curr))}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setHoverTarget(null);
                  onDropFiles(e, d.id);
                }}
              >
                <Smartphone size={14} strokeWidth={2} />
                <span>{formatDeviceLabel(d)}</span>
              </div>
            ))}
            <div
              className={`v2-drop-chip v2-drop-chip--all ${hoverTarget === 'all' ? 'v2-drop-chip--active' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setHoverTarget('all');
              }}
              onDragLeave={() => setHoverTarget((curr) => (curr === 'all' ? null : curr))}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setHoverTarget(null);
                onDropFiles(e, 'all');
              }}
            >
              <Users size={14} strokeWidth={2} />
              <span>All devices</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
