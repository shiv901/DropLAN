import { useMemo, useState, type DragEvent, type JSX } from 'react';
import { ChevronDown, Clipboard, Paperclip, Send, Smartphone, Users } from 'lucide-react';
import type { ConnectedDevice } from '@droplan/types';
import { MAX_MESSAGE_BYTES } from '../MessagesPanel';
import {
  formatDeviceLabel,
  resolveTargetDeviceId,
  resolveTargetDeviceLabel,
} from '../../utils/targetResolver';
import { isExternalFileDrag } from '../DropOverlay';
import { useUIStore } from '../../stores/uiStore';

interface Props {
  devices: ConnectedDevice[];
  disabled: boolean;
  onSendText: (text: string, targetDeviceId: string) => Promise<boolean>;
  onSendClipboard: (targetDeviceId: string) => Promise<void>;
  onPickAndSendFiles: (targetDeviceId: string) => Promise<void>;
  onDropFiles: (e: DragEvent<HTMLElement>, targetDeviceId: string) => void;
}

const NEAR_LIMIT_BYTES = 48 * 1024;

/** Unified bottom composer with remembered target chip, text/clipboard/file attach, and drop target support. */
export function Composer({
  devices,
  disabled,
  onSendText,
  onSendClipboard,
  onPickAndSendFiles,
  onDropFiles,
}: Props): JSX.Element {
  const [text, setText] = useState('');
  const [rememberedTarget, setRememberedTarget] = useState('all');
  const [menuOpen, setMenuOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [dragHover, setDragHover] = useState(false);

  const effectiveTarget = useMemo(
    () => resolveTargetDeviceId(devices, rememberedTarget),
    [devices, rememberedTarget]
  );
  const targetLabel = useMemo(
    () => resolveTargetDeviceLabel(devices, effectiveTarget),
    [devices, effectiveTarget]
  );

  const byteLen = useMemo(() => new TextEncoder().encode(text).length, [text]);
  const isOversize = byteLen > MAX_MESSAGE_BYTES;
  const showByteCounter = byteLen >= NEAR_LIMIT_BYTES;

  const warnNoPhones = (): boolean => {
    if (devices.length > 0) return false;
    useUIStore.getState().addToast({ variant: 'warning', message: 'No phones connected' });
    return true;
  };

  const handleSendText = async () => {
    if (disabled || sending) return;
    if (warnNoPhones()) return;
    if (!text.trim()) return;
    if (isOversize) {
      useUIStore.getState().addToast({
        variant: 'error',
        message: 'Text exceeds 64 KB limit',
      });
      return;
    }
    setSending(true);
    try {
      const ok = await onSendText(text, effectiveTarget || 'all');
      if (ok) setText('');
    } finally {
      setSending(false);
    }
  };

  const handleSendClipboard = async () => {
    if (disabled || sending) return;
    if (warnNoPhones()) return;
    setSending(true);
    try {
      await onSendClipboard(effectiveTarget || 'all');
    } finally {
      setSending(false);
    }
  };

  const handleAttach = async () => {
    if (disabled || sending) return;
    if (warnNoPhones()) return;
    await onPickAndSendFiles(effectiveTarget || 'all');
  };

  return (
    <div
      className={`v2-composer ${dragHover ? 'v2-composer--drag' : ''}`}
      onDragOver={(e) => {
        if (!isExternalFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        if (!dragHover) setDragHover(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragHover(false);
        }
      }}
      onDrop={(e) => {
        if (!isExternalFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        setDragHover(false);
        if (warnNoPhones()) return;
        onDropFiles(e, effectiveTarget || 'all');
      }}
    >
      <div className="v2-target-wrap">
        <button
          type="button"
          className="v2-target-btn"
          disabled={disabled}
          onClick={() => {
            if (warnNoPhones()) return;
            setMenuOpen((prev) => !prev);
          }}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={`Target device: ${targetLabel}`}
          title="Choose target device"
        >
          {effectiveTarget === 'all' || devices.length === 0 ? (
            <Users size={13} strokeWidth={2} />
          ) : (
            <Smartphone size={13} strokeWidth={2} />
          )}
          <span>To: {targetLabel}</span>
          <ChevronDown size={13} strokeWidth={2} />
        </button>

        {menuOpen && devices.length > 0 && (
          <div className="v2-target-menu" role="menu" aria-label="Target devices">
            {devices.length > 1 && (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={effectiveTarget === 'all'}
                className={`v2-target-option ${effectiveTarget === 'all' ? 'v2-target-option--active' : ''}`}
                onClick={() => {
                  setRememberedTarget('all');
                  setMenuOpen(false);
                }}
              >
                <Users size={13} strokeWidth={2} />
                All devices ({devices.length})
              </button>
            )}
            {devices.map((d) => (
              <button
                key={d.id}
                type="button"
                role="menuitemradio"
                aria-checked={effectiveTarget === d.id}
                className={`v2-target-option ${effectiveTarget === d.id ? 'v2-target-option--active' : ''}`}
                onClick={() => {
                  setRememberedTarget(d.id);
                  setMenuOpen(false);
                }}
              >
                <Smartphone size={13} strokeWidth={2} />
                {formatDeviceLabel(d)}
              </button>
            ))}
          </div>
        )}
      </div>

      <textarea
        className="v2-composer-input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void handleSendText();
          }
        }}
        placeholder={`Send text or a link to ${targetLabel}`}
        rows={1}
        disabled={disabled}
        aria-label="Send text or a link, or drop files"
      />

      {showByteCounter && (
        <span className={`v2-byte-counter ${isOversize ? 'v2-byte-counter--over' : ''}`}>
          {(byteLen / 1024).toFixed(1)} / 64 KB
        </span>
      )}

      <div className="v2-composer-actions">
        <button
          type="button"
          className="v2-composer-icon-btn"
          disabled={disabled || sending}
          onClick={() => void handleAttach()}
          aria-label="Attach files to send"
          title="Attach"
        >
          <Paperclip size={15} strokeWidth={2} />
        </button>
        <button
          type="button"
          className="v2-composer-secondary-btn"
          disabled={disabled || sending}
          onClick={() => void handleSendClipboard()}
          aria-label="Paste from Mac clipboard"
          title="Paste clipboard text"
        >
          <Clipboard size={13} strokeWidth={2} />
          <span>Paste</span>
        </button>
        <button
          type="button"
          className="v2-composer-send-btn"
          disabled={disabled || sending}
          onClick={() => void handleSendText()}
          aria-label="Send"
          title="Send (Enter)"
        >
          <Send size={14} strokeWidth={2} />
        </button>
      </div>
    </div>
  );
}
