import { create } from 'zustand';
import type { ToastPosition } from '@droplan/types';

export type ToastVariant = 'info' | 'success' | 'warning' | 'error';
export type ToastActionIcon = 'reveal' | 'folder' | 'retry';

const VALID_TOAST_POSITIONS = new Set<ToastPosition>([
  'top-right',
  'top-left',
  'bottom-right',
  'bottom-left',
]);

export function isToastPosition(pos: unknown): pos is ToastPosition {
  return typeof pos === 'string' && VALID_TOAST_POSITIONS.has(pos as ToastPosition);
}

export interface ToastAction {
  label: string;
  icon?: ToastActionIcon;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  title: string;
  detail?: string;
  message: string;
  variant: ToastVariant;
  action?: ToastAction;
  durationMs: number;
}

export interface AddToastInput {
  title?: string;
  detail?: string;
  message?: string;
  variant?: ToastVariant;
  action?: ToastAction;
  durationMs?: number;
}

const MAX_TOASTS = 4;
const DEFAULT_TOAST_MS = 4500;
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearToastTimer(id: string): void {
  const timer = toastTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    toastTimers.delete(id);
  }
}

/**
 * UI state management (modals, panels, notifications / toasts)
 */
interface UIState {
  sidebarOpen: boolean;
  activeView: 'send' | 'receive' | 'transfers' | 'settings';
  showSettingsModal: boolean;
  toastPosition: ToastPosition;
  toasts: ToastItem[];
  setSidebarOpen: (open: boolean) => void;
  setActiveView: (view: 'send' | 'receive' | 'transfers' | 'settings') => void;
  setShowSettingsModal: (show: boolean) => void;
  setToastPosition: (position: ToastPosition) => void;
  addToast: (input: AddToastInput) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
}

let toastSeq = 0;

export const useUIStore = create<UIState>((set, get) => ({
  sidebarOpen: true,
  activeView: 'send',
  showSettingsModal: false,
  toastPosition: 'bottom-right',
  toasts: [],
  setSidebarOpen: (open: boolean) => set({ sidebarOpen: open }),
  setActiveView: (view: 'send' | 'receive' | 'transfers' | 'settings') => set({ activeView: view }),
  setShowSettingsModal: (show: boolean) => set({ showSettingsModal: show }),
  setToastPosition: (position: ToastPosition) => {
    if (isToastPosition(position)) set({ toastPosition: position });
  },
  addToast: (input: AddToastInput) => {
    toastSeq += 1;
    const id = `toast-${Date.now()}-${toastSeq}`;
    const durationMs = input.durationMs ?? DEFAULT_TOAST_MS;
    const title = input.title ?? input.message ?? '';
    const item: ToastItem = {
      id,
      title,
      detail: input.detail,
      message: input.message ?? title,
      variant: input.variant ?? 'info',
      action: input.action,
      durationMs,
    };

    set((state) => {
      const next = [...state.toasts, item];
      while (next.length > MAX_TOASTS) {
        const evicted = next.shift();
        if (evicted) clearToastTimer(evicted.id);
      }
      return { toasts: next };
    });

    if (durationMs > 0) {
      const timer = setTimeout(() => {
        get().dismissToast(id);
      }, durationMs);
      toastTimers.set(id, timer);
    }
    return id;
  },
  dismissToast: (id: string) => {
    clearToastTimer(id);
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
  },
  clearToasts: () => {
    for (const id of Array.from(toastTimers.keys())) {
      clearToastTimer(id);
    }
    set({ toasts: [] });
  },
}));
