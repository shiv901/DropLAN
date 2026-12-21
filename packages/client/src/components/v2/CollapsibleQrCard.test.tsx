import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectedDevice, ServerInfo } from '@droplan/types';
import { useUIStore } from '../../stores/uiStore';
import {
  CollapsibleQrCard,
  CollapsibleQrCardView,
  shouldCollapseOnQrKey,
} from './CollapsibleQrCard';

const DEVICES: ConnectedDevice[] = [
  { id: 'd1', socketId: 's1', name: 'iPhone', connectedAt: '2026-01-01T00:00:00.000Z' },
  { id: 'd2', socketId: 's2', name: 'Pixel', connectedAt: '2026-01-01T00:01:00.000Z' },
];

const SERVER_INFO: ServerInfo = {
  port: 3000,
  lanUrl: 'http://192.168.1.5:3000',
  qrDataUrl: 'data:image/png;base64,AA==',
  hostname: 'MacBook-Pro',
  sessionCode: '9141',
  downloadFolder: '/Users/dev/Downloads/DropLAN',
};

describe('CollapsibleQrCard & QR panel state machine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useUIStore.getState().resetQrState();
  });

  afterEach(() => {
    useUIStore.getState().resetQrState();
    vi.useRealTimers();
  });

  it('auto-collapses 30s after expanding when phones are connected', () => {
    const store = useUIStore.getState();
    const first = DEVICES[0];
    if (!first) throw new Error('Expected device fixture');

    store.syncQrDevices([first]);
    expect(useUIStore.getState().qrExpanded).toBe(false);

    store.expandQr([first.id]);
    expect(useUIStore.getState().qrExpanded).toBe(true);
    expect(useUIStore.getState().qrSecondsLeft).toBe(30);

    vi.advanceTimersByTime(6000);
    expect(useUIStore.getState().qrExpanded).toBe(true);
    expect(useUIStore.getState().qrSecondsLeft).toBe(24);

    vi.advanceTimersByTime(24_000);
    expect(useUIStore.getState().qrExpanded).toBe(false);
    expect(useUIStore.getState().qrSecondsLeft).toBeNull();
  });

  it('collapses immediately when a new device connects', () => {
    const store = useUIStore.getState();
    const [d1, d2] = DEVICES;
    if (!d1 || !d2) throw new Error('Expected device fixtures');

    store.syncQrDevices([d1]);
    store.expandQr([d1.id]);
    expect(useUIStore.getState().qrExpanded).toBe(true);

    store.syncQrDevices([d1, d2]);
    expect(useUIStore.getState().qrExpanded).toBe(false);
    expect(useUIStore.getState().qrSecondsLeft).toBeNull();
  });

  it('never collapses or expands on partial disconnect', () => {
    const store = useUIStore.getState();
    const [d1] = DEVICES;
    if (!d1) throw new Error('Expected device fixture');

    store.syncQrDevices(DEVICES);
    expect(useUIStore.getState().qrExpanded).toBe(false);

    // Partial disconnect while collapsed -> stays collapsed
    store.syncQrDevices([d1]);
    expect(useUIStore.getState().qrExpanded).toBe(false);

    // Partial disconnect while expanded -> stays expanded
    store.syncQrDevices(DEVICES);
    store.expandQr(DEVICES.map((d) => d.id));
    expect(useUIStore.getState().qrExpanded).toBe(true);

    store.syncQrDevices([d1]);
    expect(useUIStore.getState().qrExpanded).toBe(true);
  });

  it('auto-expands without a timer when zero devices are connected and collapses on first connect', () => {
    const store = useUIStore.getState();
    const [d1] = DEVICES;
    if (!d1) throw new Error('Expected device fixture');

    // Launch with 0 devices
    store.syncQrDevices([]);
    expect(useUIStore.getState().qrExpanded).toBe(true);
    expect(useUIStore.getState().qrSecondsLeft).toBeNull();

    vi.advanceTimersByTime(60_000);
    expect(useUIStore.getState().qrExpanded).toBe(true);

    // First device connects -> collapses
    store.syncQrDevices([d1]);
    expect(useUIStore.getState().qrExpanded).toBe(false);

    // Last device leaves -> auto-expands with no timer
    store.syncQrDevices([]);
    expect(useUIStore.getState().qrExpanded).toBe(true);
    expect(useUIStore.getState().qrSecondsLeft).toBeNull();

    vi.advanceTimersByTime(60_000);
    expect(useUIStore.getState().qrExpanded).toBe(true);
  });

  it('restarts the full 30s timer when collapsed and re-expanded', () => {
    const store = useUIStore.getState();
    const [d1] = DEVICES;
    if (!d1) throw new Error('Expected device fixture');

    store.syncQrDevices([d1]);
    store.expandQr([d1.id]);

    vi.advanceTimersByTime(20_000);
    expect(useUIStore.getState().qrSecondsLeft).toBe(10);

    store.collapseQr();
    store.expandQr([d1.id]);
    expect(useUIStore.getState().qrSecondsLeft).toBe(30);

    // Should still be open 20s later (old timer would have fired after 10s)
    vi.advanceTimersByTime(20_000);
    expect(useUIStore.getState().qrExpanded).toBe(true);
    expect(useUIStore.getState().qrSecondsLeft).toBe(10);

    vi.advanceTimersByTime(10_000);
    expect(useUIStore.getState().qrExpanded).toBe(false);
  });

  it('supports keyboard toggling, Escape helper, and accessible markup in collapsed and expanded states', () => {
    const store = useUIStore.getState();
    store.syncQrDevices(DEVICES);

    const collapsedHtml = renderToStaticMarkup(
      <CollapsibleQrCard
        serverInfo={SERVER_INFO}
        devices={DEVICES}
        connectedDevices={2}
        urlCopied={false}
        onCopyUrl={vi.fn()}
      />
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain('aria-label="Show QR code"');
    expect(collapsedHtml).toContain('9</span>');
    expect(collapsedHtml).not.toContain('Scan with your phone&#x27;s camera');

    // Toggle open (simulating button Enter / Space / Click activation)
    store.toggleQr(DEVICES.map((d) => d.id));
    expect(useUIStore.getState().qrExpanded).toBe(true);

    const expandedHtml = renderToStaticMarkup(
      <CollapsibleQrCardView
        serverInfo={SERVER_INFO}
        devices={DEVICES}
        connectedDevices={2}
        urlCopied={false}
        onCopyUrl={vi.fn()}
        expanded={true}
        secondsLeft={30}
        onToggle={vi.fn()}
        onCollapse={vi.fn()}
      />
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('Scan with your phone&#x27;s camera');
    expect(expandedHtml).toContain('Hides in 30s');
    expect(expandedHtml).toContain('>Hide<');

    expect(shouldCollapseOnQrKey('Escape', true)).toBe(true);
    expect(shouldCollapseOnQrKey('Escape', false)).toBe(false);
    expect(shouldCollapseOnQrKey('Enter', true)).toBe(false);
  });
});
