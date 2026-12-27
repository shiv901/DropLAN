import { useEffect, useRef, useState, type JSX, type RefObject } from 'react';
import { Check, Copy, Globe, RefreshCw, Smartphone, X } from 'lucide-react';
import type { AndroidPairQrInfo, ServerInfo } from '@droplan/types';

export type ConnectTab = 'browser' | 'android';

export const BROWSER_QR_ROTATE_MS = 60_000;

interface Props {
  open: boolean;
  initialTab?: ConnectTab;
  serverInfo: ServerInfo | null;
  pairQr: AndroidPairQrInfo | null;
  loadingAndroid: boolean;
  androidEnabled: boolean;
  onRequestBrowserQr: () => void | Promise<unknown>;
  onRequestAndroidQr: () => void | Promise<unknown>;
  onClearBrowserQr?: () => void;
  onClearAndroidQr?: () => void;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
}

async function copyText(text: string): Promise<boolean> {
  try {
    const electronBridge = (
      window as unknown as {
        electron?: { invoke?: (ch: string, arg?: unknown) => Promise<void> };
      }
    ).electron;
    if (electronBridge?.invoke) {
      await electronBridge.invoke('app:writeClipboard', text);
      return true;
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard may be unavailable in restricted contexts
  }
  return false;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector =
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll<HTMLElement>(selector));
}

/**
 * Unified "Connect a phone" modal with Browser and Android app tabs.
 * Only renders and mints the QR token for the active tab.
 */
export function ConnectPhoneModal({
  open,
  initialTab = 'browser',
  serverInfo,
  pairQr,
  loadingAndroid,
  androidEnabled,
  onRequestBrowserQr,
  onRequestAndroidQr,
  onClearBrowserQr,
  onClearAndroidQr,
  onClose,
  returnFocusRef,
}: Props): JSX.Element | null {
  const [tab, setTab] = useState<ConnectTab>(initialTab);
  const [secondsLeft, setSecondsLeft] = useState<number>(90);
  const [copiedKey, setCopiedKey] = useState<'address' | 'link' | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);

  const requestBrowserRef = useRef(onRequestBrowserQr);
  const requestAndroidRef = useRef(onRequestAndroidQr);
  const clearBrowserRef = useRef(onClearBrowserQr);
  const clearAndroidRef = useRef(onClearAndroidQr);
  requestBrowserRef.current = onRequestBrowserQr;
  requestAndroidRef.current = onRequestAndroidQr;
  clearBrowserRef.current = onClearBrowserQr;
  clearAndroidRef.current = onClearAndroidQr;

  // Reset tab when opening cleanly and restore focus on close
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setTab(initialTab);
      setCopiedKey(null);
      wasOpenRef.current = true;
      requestAnimationFrame(() => {
        const container = modalRef.current;
        if (!container) return;
        const focusables = getFocusableElements(container);
        const firstTab = container.querySelector<HTMLElement>('[role="tab"]');
        (firstTab ?? focusables[0])?.focus();
      });
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      clearBrowserRef.current?.();
      clearAndroidRef.current?.();
      returnFocusRef?.current?.focus();
    }
  }, [open, initialTab, returnFocusRef]);

  // Mint only the active tab's QR token, and auto-rotate Browser QR every 60s
  useEffect(() => {
    if (!open) return;
    if (tab === 'browser') {
      clearAndroidRef.current?.();
      void requestBrowserRef.current();
      const timer = setInterval(() => {
        void requestBrowserRef.current();
      }, BROWSER_QR_ROTATE_MS);
      return () => clearInterval(timer);
    }
    if (tab === 'android' && androidEnabled) {
      clearBrowserRef.current?.();
      void requestAndroidRef.current();
    }
    return undefined;
  }, [open, tab, androidEnabled]);

  useEffect(() => {
    setCopiedKey(null);
  }, [open, tab, pairQr?.pairUrl, serverInfo?.lanUrl]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Countdown for Android single-use pairing QR
  useEffect(() => {
    if (!open || tab !== 'android' || !pairQr?.expiresAt) {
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
  }, [open, tab, pairQr?.expiresAt]);

  // Keyboard trap + Escape close
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const container = modalRef.current;
      if (!container) return;
      const focusables = getFocusableElements(container);
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) return;
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!active || active === first || !container.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !container.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const browserAddress = serverInfo?.lanUrl || '';
  const androidExpired = Boolean(pairQr) && secondsLeft <= 0;

  const handleCopy = async (kind: 'address' | 'link', value: string) => {
    if (!value) return;
    if (await copyText(value)) {
      setCopiedKey(kind);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  return (
    <div className="device-picker-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        className="device-picker-modal connect-phone-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Connect a phone"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="connect-modal-header">
          <h3 className="connect-modal-title">Connect a phone</h3>
          <button
            type="button"
            className="settings-close-btn"
            onClick={onClose}
            aria-label="Close"
            title="Close"
          >
            <X size={15} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        <div className="connect-tabs" role="tablist" aria-label="Connection method">
          <button
            type="button"
            role="tab"
            id="connect-tab-browser"
            aria-selected={tab === 'browser'}
            aria-controls="connect-panel-browser"
            className={`connect-tab ${tab === 'browser' ? 'connect-tab--active' : ''}`}
            onClick={() => setTab('browser')}
          >
            <Globe size={15} strokeWidth={2} aria-hidden="true" />
            Browser
          </button>
          {androidEnabled && (
            <button
              type="button"
              role="tab"
              id="connect-tab-android"
              aria-selected={tab === 'android'}
              aria-controls="connect-panel-android"
              className={`connect-tab ${tab === 'android' ? 'connect-tab--active' : ''}`}
              onClick={() => setTab('android')}
            >
              <Smartphone size={15} strokeWidth={2} aria-hidden="true" />
              Android app
            </button>
          )}
        </div>

        {tab === 'browser' ? (
          <div
            role="tabpanel"
            id="connect-panel-browser"
            aria-labelledby="connect-tab-browser"
            className="connect-modal-body"
          >
            <div className="connect-qr-frame">
              {serverInfo?.qrDataUrl ? (
                <img
                  src={serverInfo.qrDataUrl}
                  alt="Browser Connection QR Code"
                  className="connect-qr-img"
                />
              ) : (
                <div className="qr-placeholder">
                  <div className="qr-spinner" />
                </div>
              )}
            </div>

            <p className="connect-modal-hint">
              Scan with your phone&apos;s camera or open the address in any browser.
            </p>

            {(browserAddress || serverInfo?.sessionCode) && (
              <div className="connect-browser-meta">
                {browserAddress && <span className="connect-mono-value">{browserAddress}</span>}
                {serverInfo?.sessionCode && (
                  <span className="connect-pin-inline">PIN {serverInfo.sessionCode}</span>
                )}
              </div>
            )}

            <div className="connect-modal-actions">
              <button
                type="button"
                className="connect-action-btn"
                onClick={() => void handleCopy('address', browserAddress)}
                disabled={!browserAddress}
              >
                {copiedKey === 'address' ? (
                  <>
                    <Check size={14} strokeWidth={2.2} aria-hidden="true" />
                    Copied address
                  </>
                ) : (
                  <>
                    <Copy size={14} strokeWidth={2} aria-hidden="true" />
                    Copy address
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <div
            role="tabpanel"
            id="connect-panel-android"
            aria-labelledby="connect-tab-android"
            className="connect-modal-body"
          >
            <div className="connect-qr-frame">
              {pairQr?.qrDataUrl && !androidExpired ? (
                <img
                  src={pairQr.qrDataUrl}
                  alt="Android Pairing QR Code"
                  className="connect-qr-img"
                />
              ) : androidExpired ? (
                <div className="pair-android-expired">
                  <p>Code expired</p>
                </div>
              ) : (
                <div className="qr-placeholder">
                  <div className="qr-spinner" />
                </div>
              )}
            </div>

            <p className="connect-modal-hint">
              Scan inside the DropLAN Android app. You approve it once on this Mac.
            </p>

            {pairQr && (
              <div className="connect-modal-countdown">
                {androidExpired
                  ? 'Single-use code expired'
                  : `Expires in ${secondsLeft}s · single use`}
              </div>
            )}

            <div className="connect-modal-actions">
              <button
                type="button"
                className="connect-action-btn"
                onClick={() => void handleCopy('link', pairQr?.pairUrl ?? '')}
                disabled={!pairQr?.pairUrl || androidExpired}
              >
                {copiedKey === 'link' ? (
                  <>
                    <Check size={14} strokeWidth={2.2} aria-hidden="true" />
                    Copied link
                  </>
                ) : (
                  <>
                    <Copy size={14} strokeWidth={2} aria-hidden="true" />
                    Copy link
                  </>
                )}
              </button>
              <button
                type="button"
                className="connect-action-btn"
                onClick={() => void onRequestAndroidQr()}
                disabled={loadingAndroid}
              >
                <RefreshCw size={14} strokeWidth={2} aria-hidden="true" />
                New code
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
