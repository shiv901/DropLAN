import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DISCONNECT_NOTICE_GRACE_MS,
  createDeviceConnectionNotifier,
  type ConnectionNotice,
} from './connectionNotifier';

describe('createDeviceConnectionNotifier', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('seeds initial devices silently and avoids duplicate connect notices', () => {
    const notices: ConnectionNotice[] = [];
    const notifier = createDeviceConnectionNotifier({
      onNotice: (n) => notices.push(n),
    });

    notifier.seed([{ id: 'd1', name: 'Pixel 9' }]);
    notifier.update([{ id: 'd1', name: 'Pixel 9' }]);
    notifier.update([
      { id: 'd1', name: 'Pixel 9' },
      { id: 'd2', name: 'iPhone 16', clientType: 'browser' },
    ]);
    // Duplicate snapshot must not repeat connected notice
    notifier.update([
      { id: 'd1', name: 'Pixel 9' },
      { id: 'd2', name: 'iPhone 16', clientType: 'browser' },
    ]);

    expect(notices).toEqual([
      {
        variant: 'info',
        title: 'iPhone 16 connected',
        detail: 'Browser',
        message: 'iPhone 16 connected',
      },
    ]);
    notifier.clear();
  });

  it('holds passive disconnects for the 4s grace window so brief reconnects stay silent', () => {
    const notices: ConnectionNotice[] = [];
    const notifier = createDeviceConnectionNotifier({
      onNotice: (n) => notices.push(n),
    });
    expect(DISCONNECT_NOTICE_GRACE_MS).toBe(4000);

    notifier.seed([{ id: 'd1', name: 'OnePlus 11R', clientType: 'android' }]);

    // Drops briefly and returns within 2s -> stays completely silent
    notifier.update([]);
    vi.advanceTimersByTime(2000);
    expect(notices).toEqual([]);

    notifier.update([{ id: 'd1', name: 'OnePlus 11R', clientType: 'android' }]);
    vi.advanceTimersByTime(5000);
    expect(notices).toEqual([]);

    // Sustained drop -> fires once after 4s grace window
    notifier.update([]);
    vi.advanceTimersByTime(3999);
    expect(notices).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(notices).toEqual([
      {
        variant: 'info',
        title: 'OnePlus 11R disconnected',
        detail: 'Android app',
        message: 'OnePlus 11R disconnected',
      },
    ]);

    // Subsequent reconnect announces again once
    notifier.update([{ id: 'd1', name: 'OnePlus 11R', clientType: 'android' }]);
    expect(notices).toEqual([
      {
        variant: 'info',
        title: 'OnePlus 11R disconnected',
        detail: 'Android app',
        message: 'OnePlus 11R disconnected',
      },
      {
        variant: 'info',
        title: 'OnePlus 11R connected',
        detail: 'Android app',
        message: 'OnePlus 11R connected',
      },
    ]);
    notifier.clear();
  });

  it('emits intentional Mac disconnect once immediately and suppresses notice on Forget', () => {
    const notices: ConnectionNotice[] = [];
    const notifier = createDeviceConnectionNotifier({
      onNotice: (n) => notices.push(n),
    });

    notifier.seed([
      { id: 'd1', name: 'OnePlus 11R', clientType: 'android' },
      { id: 'd2', name: 'Pixel 8', clientType: 'browser' },
    ]);

    notifier.markIntentionalDisconnect('d1', false);
    notifier.update([{ id: 'd2', name: 'Pixel 8', clientType: 'browser' }]);
    expect(notices).toEqual([
      {
        variant: 'info',
        title: 'OnePlus 11R disconnected',
        detail: 'Android app',
        message: 'OnePlus 11R disconnected',
      },
    ]);

    notifier.markIntentionalDisconnect('d2', true);
    notifier.update([]);
    vi.advanceTimersByTime(5000);
    expect(notices).toEqual([
      {
        variant: 'info',
        title: 'OnePlus 11R disconnected',
        detail: 'Android app',
        message: 'OnePlus 11R disconnected',
      },
    ]);
    notifier.clear();
  });
});
