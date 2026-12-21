import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { V1DesktopApp } from '../v1/V1DesktopApp';
import { V2DesktopApp } from './V2DesktopApp';
import { FeedFilters } from './FeedFilters';
import { ActivityFeed } from './ActivityFeed';
import { ToastRegion } from '../ToastContainer';
import { useUIStore } from '../../stores/uiStore';
import { formatMiddleTruncatedPath, openDownloadFolderSafe } from '../../utils/fileActions';
import type { DropLanController } from '../../hooks/useDropLanController';

function makeController(overrides: Partial<DropLanController> = {}): DropLanController {
  return {
    serverInfo: {
      port: 3000,
      lanUrl: 'http://192.168.1.50:3000',
      qrDataUrl: 'data:image/png;base64,AA==',
      hostname: 'MacBook-Pro',
      sessionCode: '4829',
      downloadFolder: '/Users/dev/Downloads/DropLAN',
    },
    status: 'connected',
    socket: null,
    devices: [
      { id: 'd1', socketId: 's1', name: 'Pixel 9', connectedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'd2', socketId: 's2', name: 'iPhone 16', connectedAt: '2026-01-01T00:01:00.000Z' },
    ],
    connectedDevices: 2,
    files: [],
    filesLoading: false,
    activeUploads: [],
    activePushes: [],
    pushHistory: [],
    pickerPaths: null,
    setPickerPaths: vi.fn(),
    pushSending: false,
    activeTab: 'files',
    selectTab: vi.fn(),
    messages: [],
    unreadMessages: 0,
    unifiedUnread: 0,
    settingsOpen: false,
    setSettingsOpen: vi.fn(),
    downloadFolder: '/Users/dev/Downloads/DropLAN',
    setDownloadFolder: vi.fn(),
    uiVersion: 'v2',
    setUiVersion: vi.fn(),
    errorToast: null,
    clearError: vi.fn(),
    showError: vi.fn(),
    isStopped: false,
    stopSharing: vi.fn(async () => {}),
    pushFilesToTarget: vi.fn(async () => {}),
    startSendToPhone: vi.fn(),
    handlePickAndSend: vi.fn(async () => {}),
    cancelOrDismissPush: vi.fn(async () => {}),
    sendTextMessage: vi.fn(async () => true),
    sendClipboardMessage: vi.fn(async () => {}),
    copyMessageText: vi.fn(async () => true),
    clearAllMessages: vi.fn(async () => {}),
    deleteFiles: vi.fn(async () => ({ total: 0, deletedCount: 0, deletedIds: [], failed: [] })),
    ...overrides,
  };
}

describe('V1 and V2 Desktop Shells', () => {
  it('renders V2 connection sidebar with collapsible QR tile, PIN, URL, interactive device buttons, and folder row', () => {
    useUIStore.getState().resetQrState();
    const html = renderToStaticMarkup(<V2DesktopApp controller={makeController()} />);
    expect(html).toContain('app--v2');
    expect(html).toContain('http://192.168.1.50:3000');
    expect(html).toContain('2 online');
    expect(html).toContain('aria-label="Show QR code"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Pixel 9');
    expect(html).toContain('iPhone 16');
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain('v2-filter-devices');
    expect(html).toContain('aria-label="Open download folder in Finder"');
    expect(html).toContain('~/Downloads/DropLAN');
    expect(html).toContain('MacBook-Pro');
    expect(html).toContain('role="log"');
    expect(html).toContain('Type, paste, or drop files here...');
    expect(html).not.toContain('class="file-checkbox"');
  });

  it('keeps offline session devices dimmed and filterable in the sidebar without chips in feed filters', () => {
    useUIStore.getState().resetQrState();
    const html = renderToStaticMarkup(
      <V2DesktopApp
        controller={makeController({
          devices: [],
          connectedDevices: 0,
          files: [
            {
              id: 'f-offline',
              name: 'notes.pdf',
              size: 1024,
              receivedAt: new Date().toISOString(),
              deviceId: 'old-pixel',
              deviceName: 'Pixel 8',
            },
          ],
        })}
      />
    );
    expect(html).toContain('Pixel 8');
    expect(html).toContain('v2-device-row--offline');
    expect(html).toContain('v2-status-dot--off');
    expect(html).toContain('>Offline<');
    expect(html).not.toContain('v2-filter-devices');
  });

  it('middle-truncates long folder paths and returns failure errors from openDownloadFolderSafe', async () => {
    expect(formatMiddleTruncatedPath('/Users/alice/Downloads/DropLAN')).toBe('~/Downloads/DropLAN');
    const truncated = formatMiddleTruncatedPath(
      '/Users/alice/Documents/Archives/Work/2026/DropLAN-Shared-Exports',
      28
    );
    expect(truncated).toContain('…');
    expect(truncated.startsWith('~/Documents')).toBe(true);
    expect(truncated.endsWith('Exports')).toBe(true);
    expect(truncated.length).toBeLessThanOrEqual(28);

    expect(
      await openDownloadFolderSafe(async () => ({
        ok: false,
        error: 'Download folder no longer exists',
      }))
    ).toEqual({
      ok: false,
      error: 'Download folder no longer exists',
    });
    expect(
      await openDownloadFolderSafe(async () => {
        throw new Error('Finder unavailable');
      })
    ).toEqual({
      ok: false,
      error: 'Finder unavailable',
    });
  });

  it('places Done selecting in FeedFilters and Select/Clear on left of selection detail bar', () => {
    const filtersHtml = renderToStaticMarkup(
      <FeedFilters
        filters={{ kindFilter: 'all', deviceFilter: 'all', searchQuery: '' }}
        hasMessages={false}
        hasFiles={true}
        selectionMode={true}
        onChangeKind={vi.fn()}
        onChangeSearch={vi.fn()}
        onToggleSelectionMode={vi.fn()}
        onClearMessages={vi.fn(async () => {})}
      />
    );
    expect(filtersHtml).toContain('Done selecting');
    expect(filtersHtml).not.toContain('Select all');

    const feedHtml = renderToStaticMarkup(
      <ActivityFeed
        items={[]}
        totalUnfilteredCount={0}
        connectedDevicesCount={1}
        canSendToPhone={true}
        selectionMode={true}
        selectedIds={new Set(['f1'])}
        allVisibleSelected={false}
        onToggleSelectAll={vi.fn()}
        onSelectFile={vi.fn()}
        onOpenContextMenu={vi.fn()}
        onSendFilePaths={vi.fn()}
        onDeleteSelected={vi.fn(async () => {})}
        onClearSelection={vi.fn()}
        onClearFilters={vi.fn()}
        onCopyText={vi.fn()}
        onOpenUrl={vi.fn()}
        onCancelPush={vi.fn()}
      />
    );
    expect(feedHtml).toContain('file-batch-left');
    expect(feedHtml).toContain('Select all');
    expect(feedHtml).toContain('Clear');
  });

  it('renders V2 unified activity feed workspace and keeps unread count clean', () => {
    const html = renderToStaticMarkup(
      <V2DesktopApp
        controller={makeController({
          messages: [
            {
              id: 'm1',
              text: 'https://maps.app.goo.gl/x9K2',
              sender: 'phone',
              deviceId: 'd2',
              deviceName: 'Pixel',
              targetDeviceId: 'mac',
              createdAt: new Date().toISOString(),
            },
          ],
        })}
      />
    );
    expect(html).toContain('All devices');
    expect(html).toContain('https://maps.app.goo.gl/x9K2');
    expect(html).toContain('Open');
  });

  it('keeps V1 classic shell rendering identically from the same controller', () => {
    const html = renderToStaticMarkup(
      <V1DesktopApp controller={makeController({ uiVersion: 'v1' })} />
    );
    expect(html).toContain('Send to Phone');
    expect(html).toContain('Received Files');
  });

  it('shows truthful Devices empty state with QR/PIN hint in V2', () => {
    const html = renderToStaticMarkup(
      <V2DesktopApp controller={makeController({ devices: [], connectedDevices: 0 })} />
    );
    expect(html).toContain('No phones connected');
    expect(html).toContain('Scan the QR code or enter the PIN above');
  });

  it('positions ToastRegion in top-right by default and honors toastPosition changes', () => {
    const defaultPos = useUIStore.getState().toastPosition;
    expect(defaultPos).toBe('top-right');

    const sampleToasts = [
      { id: 't1', message: 'Connected to Pixel', variant: 'info' as const, durationMs: 0 },
    ];
    const defaultHtml = renderToStaticMarkup(
      <ToastRegion toasts={sampleToasts} position={defaultPos} onDismiss={vi.fn()} />
    );
    expect(defaultHtml).toContain('v2-toast-region--top-right');

    const movedHtml = renderToStaticMarkup(
      <ToastRegion toasts={sampleToasts} position="bottom-left" onDismiss={vi.fn()} />
    );
    expect(movedHtml).toContain('v2-toast-region--bottom-left');
  });
});
