import { describe, it, expect } from 'vitest';
import { useAppStore } from './appStore';
import { useTransferStore } from './transferStore';
import { useUIStore } from './uiStore';

describe('Zustand Stores', () => {
  describe('useAppStore', () => {
    it('should initialize with correct defaults', () => {
      const store = useAppStore.getState();
      expect(store.serverPort).toBeNull();
      expect(store.serverStatus).toBe('disconnected');
    });

    it('should update server port', () => {
      useAppStore.setState({ serverPort: 3000 });
      expect(useAppStore.getState().serverPort).toBe(3000);
    });

    it('should update server status', () => {
      useAppStore.setState({ serverStatus: 'connected' });
      expect(useAppStore.getState().serverStatus).toBe('connected');
    });
  });

  describe('useTransferStore', () => {
    it('should initialize with empty transfers', () => {
      const store = useTransferStore.getState();
      expect(store.transfers.size).toBe(0);
    });

    it('should add and retrieve transfer', () => {
      const transfer = {
        transferId: 'test-1',
        fileName: 'test.txt',
        fileSize: 1024,
        bytesTransferred: 0,
        startedAt: new Date(),
        completedAt: undefined,
        status: 'pending' as const,
      };

      useTransferStore.getState().addTransfer(transfer);
      expect(useTransferStore.getState().getTransfer('test-1')).toEqual(transfer);
    });
  });

  describe('useUIStore', () => {
    it('should initialize with correct defaults', () => {
      const store = useUIStore.getState();
      expect(store.sidebarOpen).toBe(true);
      expect(store.activeView).toBe('send');
      expect(store.showSettingsModal).toBe(false);
    });

    it('should toggle sidebar', () => {
      useUIStore.getState().setSidebarOpen(false);
      expect(useUIStore.getState().sidebarOpen).toBe(false);
    });

    it('should change active view', () => {
      useUIStore.getState().setActiveView('receive');
      expect(useUIStore.getState().activeView).toBe('receive');
    });

    it('manages stackable toasts with title/detail/action and bounded capacity', () => {
      const store = useUIStore.getState();
      store.clearToasts();

      const ids = ['a', 'b', 'c', 'd', 'e'].map((label) =>
        store.addToast({
          title: `Msg ${label}`,
          detail: `Detail ${label}`,
          variant: 'success',
          action: { label: 'Open', icon: 'folder', onClick: () => {} },
          durationMs: 0,
        })
      );

      // Bounded to 4 (oldest 'a' evicted)
      const current = useUIStore.getState().toasts;
      expect(current).toHaveLength(4);
      expect(current.map((t) => t.title)).toEqual(['Msg b', 'Msg c', 'Msg d', 'Msg e']);
      expect(current[0]?.detail).toBe('Detail b');
      expect(current[0]?.action?.icon).toBe('folder');

      if (ids[1]) store.dismissToast(ids[1]);
      expect(useUIStore.getState().toasts.map((t) => t.message)).toEqual([
        'Msg c',
        'Msg d',
        'Msg e',
      ]);

      store.clearToasts();
      expect(useUIStore.getState().toasts).toHaveLength(0);
    });

    it('defaults toastPosition to bottom-right and ignores invalid values', () => {
      expect(useUIStore.getState().toastPosition).toBe('bottom-right');

      useUIStore.getState().setToastPosition('bottom-left');
      expect(useUIStore.getState().toastPosition).toBe('bottom-left');

      // @ts-expect-error runtime guard against malformed persisted value
      useUIStore.getState().setToastPosition('center-invalid');
      expect(useUIStore.getState().toastPosition).toBe('bottom-left');

      useUIStore.getState().setToastPosition('bottom-right');
    });
  });
});
