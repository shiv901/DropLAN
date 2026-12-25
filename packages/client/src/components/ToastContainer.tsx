import type { JSX } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { ToastPosition } from '@droplan/types';
import { useUIStore, type ToastItem, type ToastVariant } from '../stores/uiStore';

function renderToastIcon(variant: ToastVariant): JSX.Element {
  if (variant === 'success') return <CheckCircle2 size={15} strokeWidth={2.2} />;
  if (variant === 'error') return <AlertCircle size={15} strokeWidth={2.2} />;
  if (variant === 'warning') return <AlertTriangle size={15} strokeWidth={2.2} />;
  return <Info size={15} strokeWidth={2.2} />;
}

interface ToastRegionProps {
  toasts: ToastItem[];
  position: ToastPosition;
  onDismiss: (id: string) => void;
}

/** Presentational stackable toast region anchored by corner position. */
export function ToastRegion({ toasts, position, onDismiss }: ToastRegionProps): JSX.Element | null {
  if (toasts.length === 0) return null;

  return (
    <div
      className={`v2-toast-region v2-toast-region--${position}`}
      role="region"
      aria-live="polite"
      aria-label="Notifications"
    >
      {toasts.map((t) => (
        <div key={t.id} className={`v2-toast v2-toast--${t.variant}`}>
          <span className="v2-toast-icon" aria-hidden="true">
            {renderToastIcon(t.variant)}
          </span>
          <span className="v2-toast-msg">{t.message}</span>
          {t.action && (
            <button
              type="button"
              className="v2-toast-action"
              onClick={() => {
                t.action?.onClick();
                onDismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button
            type="button"
            className="v2-toast-dismiss"
            onClick={() => onDismiss(t.id)}
            aria-label="Dismiss notification"
            title="Dismiss"
          >
            <X size={13} strokeWidth={2} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Accessible stackable toast region driven by useUIStore. */
export function ToastContainer(): JSX.Element | null {
  const toasts = useUIStore((s) => s.toasts);
  const toastPosition = useUIStore((s) => s.toastPosition);
  const dismissToast = useUIStore((s) => s.dismissToast);
  return <ToastRegion toasts={toasts} position={toastPosition} onDismiss={dismissToast} />;
}
