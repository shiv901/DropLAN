import { useCallback, useMemo, useState } from 'react';
import { Check, Clipboard, Copy, MessageSquare, Send, Smartphone, Trash2 } from 'lucide-react';
import type { ConnectedDevice, SharedMessage } from '@droplan/types';

export const MAX_MESSAGE_BYTES = 64 * 1024;

export interface MessagesPanelProps {
  messages: SharedMessage[];
  devices: ConnectedDevice[];
  disabled: boolean;
  onSend: (text: string, targetDeviceId: string) => Promise<boolean>;
  onSendClipboard: (targetDeviceId: string) => Promise<void>;
  onCopy: (text: string) => Promise<boolean>;
  onClear: () => Promise<void>;
  onError: (msg: string) => void;
}

function getUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function resolveTargetId(devices: ConnectedDevice[], selectedTargetId: string): string {
  if (devices.length === 0) return '';
  if (devices.length === 1 && devices[0]) return devices[0].id;
  if (selectedTargetId === 'all' || devices.some((d) => d.id === selectedTargetId)) {
    return selectedTargetId;
  }
  return 'all';
}

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatTargetLabel(msg: SharedMessage, devices: ConnectedDevice[]): string {
  if (msg.sender === 'phone') return `From ${msg.deviceName}`;
  if (msg.targetDeviceId === 'all') return 'Sent to All Devices';
  const match = devices.find((d) => d.id === msg.targetDeviceId);
  return `Sent to ${match ? match.name : 'Phone'}`;
}

function selectElementContents(el: Element | null): void {
  if (!el) return;
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
  if (el instanceof HTMLElement) {
    el.focus({ preventScroll: true });
  }
}

export function MessagesPanel({
  messages,
  devices,
  disabled,
  onSend,
  onSendClipboard,
  onCopy,
  onClear,
  onError,
}: MessagesPanelProps): JSX.Element {
  const [text, setText] = useState('');
  const [selectedTargetId, setSelectedTargetId] = useState('all');
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const effectiveTargetId = useMemo(
    () => resolveTargetId(devices, selectedTargetId),
    [devices, selectedTargetId]
  );

  const byteLength = useMemo(() => getUtf8ByteLength(text), [text]);
  const isOversize = byteLength > MAX_MESSAGE_BYTES;
  const hasDevices = devices.length > 0;
  const canSend = !disabled && hasDevices && !sending && text.trim().length > 0 && !isOversize;

  const handleSend = useCallback(async () => {
    if (!hasDevices) {
      onError('Connect a phone first to send messages');
      return;
    }
    if (!text.trim()) return;
    if (isOversize) {
      onError('Message exceeds 64 KB size limit');
      return;
    }

    setSending(true);
    try {
      const ok = await onSend(text, effectiveTargetId);
      if (ok) setText('');
    } finally {
      setSending(false);
    }
  }, [effectiveTargetId, hasDevices, isOversize, onError, onSend, text]);

  const handleSendClipboard = useCallback(async () => {
    if (!hasDevices) {
      onError('Connect a phone first to send clipboard text');
      return;
    }
    setSending(true);
    try {
      await onSendClipboard(effectiveTargetId);
    } finally {
      setSending(false);
    }
  }, [effectiveTargetId, hasDevices, onError, onSendClipboard]);

  const handleCopy = useCallback(
    async (msg: SharedMessage) => {
      const ok = await onCopy(msg.text);
      if (!ok) {
        onError('Failed to copy text to clipboard');
        return;
      }
      setCopiedId(msg.id);
      setTimeout(() => {
        setCopiedId((curr) => (curr === msg.id ? null : curr));
      }, 1500);
    },
    [onCopy, onError]
  );

  return (
    <section className="content-section content-section--messages msg-panel">
      <div className="section-header-row">
        <div className="section-title-group">
          <h2 className="content-title">
            <MessageSquare size={15} strokeWidth={2} className="section-title-icon" />
            Messages &amp; Clipboard
          </h2>
          <span className="content-subtitle">
            Share text snippets and clipboard between your Mac and connected devices
          </span>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            className="msg-clear-btn"
            onClick={() => void onClear()}
            disabled={disabled}
            title="Clear message history"
          >
            <Trash2 size={13} strokeWidth={2} />
            Clear
          </button>
        )}
      </div>

      {/* Composer */}
      <div className="msg-composer">
        <div className="msg-composer-top">
          {devices.length > 1 ? (
            <label className="msg-target-label">
              <Smartphone size={13} strokeWidth={2} />
              <span>To:</span>
              <select
                className="msg-target-select"
                value={effectiveTargetId}
                onChange={(e) => setSelectedTargetId(e.target.value)}
                disabled={disabled || sending}
                aria-label="Target device"
              >
                <option value="all">All connected devices ({devices.length})</option>
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
          ) : devices.length === 1 && devices[0] ? (
            <span className="msg-target-chip">
              <Smartphone size={13} strokeWidth={2} />
              To: {devices[0].name}
            </span>
          ) : (
            <span className="msg-target-chip msg-target-chip--offline">No devices connected</span>
          )}
          <span className={`msg-byte-count ${isOversize ? 'msg-byte-count--over' : ''}`}>
            {byteLength > 0 ? `${(byteLength / 1024).toFixed(1)} / 64 KB` : 'Max 64 KB'}
          </span>
        </div>

        <textarea
          className="msg-textarea"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSend) {
              e.preventDefault();
              void handleSend();
            }
          }}
          placeholder={
            hasDevices
              ? 'Type or paste text to send to phone… (⌘+Enter to send)'
              : 'Connect a phone via QR or PIN to share text…'
          }
          rows={3}
          disabled={disabled}
          aria-label="Message text"
        />

        <div className="msg-composer-actions">
          <button
            type="button"
            className="msg-clipboard-btn"
            onClick={() => void handleSendClipboard()}
            disabled={disabled || !hasDevices || sending}
            title="Read Mac clipboard and send directly to phone"
          >
            <Clipboard size={14} strokeWidth={2} />
            Send Clipboard
          </button>
          <button
            type="button"
            className="send-btn"
            onClick={() => void handleSend()}
            disabled={!canSend}
          >
            <Send size={14} strokeWidth={2} />
            {sending ? 'Sending…' : 'Send Text'}
          </button>
        </div>
      </div>

      {/* Message feed */}
      {messages.length === 0 ? (
        <div className="section-empty-hint msg-empty">
          No messages yet. Type above, click Send Clipboard, or send text from your phone.
        </div>
      ) : (
        <div className="msg-feed" role="list">
          {messages.map((msg) => {
            const isSent = msg.sender === 'mac';
            const isCopied = copiedId === msg.id;
            return (
              <article
                key={msg.id}
                role="listitem"
                className={`msg-card ${isSent ? 'msg-card--sent' : 'msg-card--received'}`}
              >
                <div className="msg-card-header">
                  <div className="msg-card-meta">
                    <span
                      className={`msg-dir-badge ${isSent ? 'msg-dir-badge--sent' : 'msg-dir-badge--received'}`}
                    >
                      {formatTargetLabel(msg, devices)}
                    </span>
                    <span className="msg-time">{formatMessageTime(msg.createdAt)}</span>
                    {isSent && (
                      <span className="msg-status">
                        <Check size={11} strokeWidth={2.5} />
                        Sent
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className={`msg-copy-btn ${isCopied ? 'msg-copy-btn--copied' : ''}`}
                    onClick={() => void handleCopy(msg)}
                    aria-label="Copy message"
                    title="Copy message"
                  >
                    {isCopied ? (
                      <Check size={12} strokeWidth={2.5} />
                    ) : (
                      <Copy size={12} strokeWidth={2} />
                    )}
                    {isCopied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre
                  className="msg-body"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
                      e.preventDefault();
                      selectElementContents(e.currentTarget);
                    }
                  }}
                >
                  {msg.text}
                </pre>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
