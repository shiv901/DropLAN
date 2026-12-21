import { create } from 'zustand';
import type { ConnectedDevice, ToastPosition } from '@droplan/types';

export type ToastVariant = 'info' | 'success' | 'warning' | 'error';

const VALID_TOAST_POSITIONS = new Set<ToastPosition>([
  'top-right',
  'top-left',
  'bottom-right',
  'bottom-left',
]);

export function isToastPosition(pos: unknown): pos is ToastPosition {
  return typeof pos === 'string' && VALID_TOAST_POSITIONS.has(pos as ToastPosition);
}

export const QR_AUTO_HIDE_SECONDS = 30;

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  message: string;
  variant: ToastVariant;
  action?: ToastAction;
  durationMs: number;
}

export interface AddToastInput {
  message: string;
  variant?: ToastVariant;
  action?: ToastAction;
  durationMs?: number;
}

const MAX_TOASTS = 4;
const DEFAULT_TOAST_MS = 4500;
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

let qrCollapseTimer: ReturnType<typeof setTimeout> | null = null;
let qrCountdownTimer: ReturnType<typeof setInterval> | null = null;
let qrInitialized = false;
let qrPrevDeviceIds = new Set<string>();
let qrExpandedDeviceIds: Set<string> | null = null;

function stopQrTimers(): void {
  if (qrCollapseTimer) {
    clearTimeout(qrCollapseTimer);
    qrCollapseTimer = null;
  }
  if (qrCountdownTimer) {
    clearInterval(qrCountdownTimer);
    qrCountdownTimer = null;
  }
}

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
  qrInitialized: boolean;
  qrExpanded: boolean;
  qrSecondsLeft: number | null;
  setSidebarOpen: (open: boolean) => void;
  setActiveView: (view: 'send' | 'receive' | 'transfers' | 'settings') => void;
  setShowSettingsModal: (show: boolean) => void;
  setToastPosition: (position: ToastPosition) => void;
  addToast: (input: AddToastInput) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
  expandQr: (deviceIds: string[]) => void;
  collapseQr: () => void;
  toggleQr: (deviceIds: string[]) => void;
  syncQrDevices: (devices: ConnectedDevice[]) => void;
  clearQrTimers: () => void;
  resetQrState: (expanded?: boolean) => void;
}

let toastSeq = 0;

export const useUIStore = create<UIState>((set, get) => ({
  sidebarOpen: true,
  activeView: 'send',
  showSettingsModal: false,
  toastPosition: 'top-right',
  toasts: [],
  qrInitialized: false,
  qrExpanded: true,
  qrSecondsLeft: null,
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
    const item: ToastItem = {
      id,
      message: input.message,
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
  expandQr: (deviceIds: string[]) => {
    stopQrTimers();
    qrInitialized = true;
    qrExpandedDeviceIds = new Set(deviceIds);
    if (deviceIds.length === 0) {
      set({ qrInitialized: true, qrExpanded: true, qrSecondsLeft: null });
      return;
    }

    set({ qrInitialized: true, qrExpanded: true, qrSecondsLeft: QR_AUTO_HIDE_SECONDS });
    qrCountdownTimer = setInterval(() => {
      set((state) => {
        if (!state.qrExpanded || state.qrSecondsLeft === null) return state;
        return { qrSecondsLeft: Math.max(1, state.qrSecondsLeft - 1) };
      });
    }, 1000);
    qrCollapseTimer = setTimeout(() => {
      get().collapseQr();
    }, QR_AUTO_HIDE_SECONDS * 1000);
  },
  collapseQr: () => {
    stopQrTimers();
    qrInitialized = true;
    qrExpandedDeviceIds = null;
    set({ qrInitialized: true, qrExpanded: false, qrSecondsLeft: null });
  },
  toggleQr: (deviceIds: string[]) => {
    if (get().qrExpanded) get().collapseQr();
    else get().expandQr(deviceIds);
  },
  syncQrDevices: (devices: ConnectedDevice[]) => {
    const currentIds = devices.map((d) => d.id);
    if (!qrInitialized) {
      qrInitialized = true;
      qrPrevDeviceIds = new Set(currentIds);
      if (currentIds.length === 0) {
        stopQrTimers();
        qrExpandedDeviceIds = new Set();
        set({ qrInitialized: true, qrExpanded: true, qrSecondsLeft: null });
      } else {
        get().collapseQr();
      }
      return;
    }

    const prevCount = qrPrevDeviceIds.size;
    const hasNewConnection =
      currentIds.length > prevCount ||
      currentIds.some((id) => !qrPrevDeviceIds.has(id)) ||
      (qrExpandedDeviceIds !== null && currentIds.some((id) => !qrExpandedDeviceIds?.has(id)));
    qrPrevDeviceIds = new Set(currentIds);

    if (currentIds.length === 0) {
      stopQrTimers();
      // Auto-expand with no timer when the last device disconnects
      if (prevCount > 0) {
        qrExpandedDeviceIds = new Set();
        set({ qrInitialized: true, qrExpanded: true, qrSecondsLeft: null });
      } else if (get().qrSecondsLeft !== null) {
        set({ qrSecondsLeft: null });
      }
      return;
    }

    if (hasNewConnection && get().qrExpanded) {
      get().collapseQr();
    }
  },
  clearQrTimers: () => {
    stopQrTimers();
  },
  resetQrState: (expanded = true) => {
    stopQrTimers();
    qrInitialized = false;
    qrPrevDeviceIds = new Set();
    qrExpandedDeviceIds = null;
    set({ qrInitialized: false, qrExpanded: expanded, qrSecondsLeft: null });
  },
}));
