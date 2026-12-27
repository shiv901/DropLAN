import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { V1DesktopApp } from '../v1/V1DesktopApp';
import { V2DesktopApp } from './V2DesktopApp';
import { FeedFilters } from './FeedFilters';
import { ActivityFeed } from './ActivityFeed';
import { ActivityItemRow } from './ActivityItemRow';
import { TransferGroupCard } from './TransferGroupCard';
import {
  ReceivedFileActions,
  buildReceivedFileMenuModel,
  resolveMenuArrowIndex,
} from './ReceivedFileActions';
import { SettingsDrawer } from '../SettingsDrawer';
import { ToastRegion } from '../ToastContainer';
import { ConnectPhoneModal } from './ConnectPhoneModal';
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
    pendingRequests: [],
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
    refreshQr: vi.fn(async () => {}),
    clearQrImage: vi.fn(),
    refreshServerInfo: vi.fn(async () => {}),
    approvePendingRequest: vi.fn(async () => {}),
    denyPendingRequest: vi.fn(async () => {}),
    blockPendingRequest: vi.fn(async () => {}),
    disconnectDevice: vi.fn(async () => {}),
    pushFilesToTarget: vi.fn(async () => {}),
    startSendToPhone: vi.fn(),
    handlePickAndSend: vi.fn(async () => {}),
    cancelOrDismissPush: vi.fn(async () => {}),
    cancelPushBatch: vi.fn(async () => {}),
    sendTextMessage: vi.fn(async () => true),
    sendClipboardMessage: vi.fn(async () => {}),
    copyMessageText: vi.fn(async () => true),
    clearAllMessages: vi.fn(async () => {}),
    deleteFiles: vi.fn(async () => ({ total: 0, deletedCount: 0, deletedIds: [], failed: [] })),
    ...overrides,
  };
}

describe('V1 and V2 Desktop Shells', () => {
  it('renders compact V2 connection sidebar with Connect trigger, online count, PIN, interactive device buttons, icons on all buttons, and folder row', () => {
    const html = renderToStaticMarkup(<V2DesktopApp controller={makeController()} />);
    expect(html).toContain('app--v2');
    expect(html).not.toContain('http://192.168.1.50:3000');
    expect(html).not.toContain('Pair Android app');
    expect(html).toContain('2 online');
    expect(html).toContain('aria-label="Connect a phone"');
    expect(html).toContain('4');
    expect(html).toContain('Pixel 9');
    expect(html).toContain('iPhone 16');
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain('v2-filter-devices');
    expect(html).toContain('aria-label="Open download folder in Finder"');
    expect(html).toContain('~/Downloads/DropLAN');
    expect(html).toContain('MacBook-Pro');
    expect(html).toContain('Transfers');
    expect(html).toContain('role="list"');
    expect(html).toContain('Send text or a link to All devices');
    expect(html).not.toContain('class="file-checkbox"');

    const buttons = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    for (const btn of buttons) {
      expect(btn).toContain('<svg');
    }
  });

  it('keeps offline session devices dimmed and filterable in the sidebar without chips in feed filters', () => {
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

  it('positions ToastRegion in bottom-right by default with plain title/detail/action/dismiss surface and honors toastPosition changes', () => {
    const defaultPos = useUIStore.getState().toastPosition;
    expect(defaultPos).toBe('bottom-right');

    const sampleToasts = [
      {
        id: 't1',
        title: 'OnePlus 11R connected',
        detail: 'Android app',
        message: 'OnePlus 11R connected',
        variant: 'info' as const,
        action: { label: 'Open folder', icon: 'folder' as const, onClick: vi.fn() },
        durationMs: 0,
      },
    ];
    const defaultHtml = renderToStaticMarkup(
      <ToastRegion toasts={sampleToasts} position={defaultPos} onDismiss={vi.fn()} />
    );
    expect(defaultHtml).toContain('v2-toast-region--bottom-right');
    expect(defaultHtml).toContain('v2-toast-title');
    expect(defaultHtml).toContain('OnePlus 11R connected');
    expect(defaultHtml).toContain('v2-toast-detail');
    expect(defaultHtml).toContain('Android app');
    expect(defaultHtml).toContain('Open folder');

    const toastButtons = defaultHtml.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    expect(toastButtons).toHaveLength(2);
    for (const btn of toastButtons) {
      expect(btn).toContain('<svg');
    }

    const movedHtml = renderToStaticMarkup(
      <ToastRegion toasts={sampleToasts} position="top-right" onDismiss={vi.fn()} />
    );
    expect(movedHtml).toContain('v2-toast-region--top-right');
  });

  it('renders received left-aligned green-edge cards, sent right-aligned purple-edge cards, unattributed folder labels, group cards, and narrow container CSS fallback', () => {
    const now = new Date('2026-06-01T12:00:00.000Z').toISOString();
    const g = globalThis as { window?: unknown };
    const prevWin = g.window;
    g.window = { electron: { invoke: vi.fn(async () => null) } };
    let html: string;
    try {
      html = renderToStaticMarkup(
        <V2DesktopApp
          controller={makeController({
            files: [
              {
                id: 'f-folder',
                name: 'local.txt',
                size: 100,
                receivedAt: '2026-06-01T11:00:00.000Z',
                diskPath: '/tmp/local.txt',
              },
              {
                id: 'f-g1',
                name: 'a1.jpg',
                size: 200,
                receivedAt: '2026-06-01T12:00:00.000Z',
                deviceId: 'd1',
                deviceName: 'Pixel 9',
                diskPath: '/tmp/a1.jpg',
              },
              {
                id: 'f-g2',
                name: 'a2.jpg',
                size: 300,
                receivedAt: '2026-06-01T12:00:01.000Z',
                deviceId: 'd1',
                deviceName: 'Pixel 9',
                diskPath: '/tmp/a2.jpg',
              },
              {
                id: 'f-g3',
                name: 'a3.jpg',
                size: 400,
                receivedAt: '2026-06-01T12:00:02.000Z',
                deviceId: 'd1',
                deviceName: 'Pixel 9',
                diskPath: '/tmp/a3.jpg',
              },
              {
                id: 'f-g4',
                name: 'a4.jpg',
                size: 500,
                receivedAt: '2026-06-01T12:00:03.000Z',
                deviceId: 'd1',
                deviceName: 'Pixel 9',
                diskPath: '/tmp/a4.jpg',
              },
            ],
            pushHistory: [
              {
                token: 'tok-a',
                name: 's1.pdf',
                size: 500,
                targetDeviceId: 'd2',
                batchId: 'b1',
                createdAt: now,
                expiresAt: now,
                downloadUrl: '/api/push/tok-a',
                status: 'sending',
                pct: 60,
                sent: 300,
              },
              {
                token: 'tok-b',
                name: 's2.pdf',
                size: 500,
                targetDeviceId: 'd2',
                batchId: 'b1',
                createdAt: now,
                expiresAt: now,
                downloadUrl: '/api/push/tok-b',
                status: 'waiting',
              },
            ],
          })}
        />
      );
    } finally {
      g.window = prevWin;
    }

    expect(html).toContain('In DropLAN folder');
    expect(html).toContain('v2-feed-row--received');
    expect(html).toContain('v2-feed-card--received');
    expect(html).toContain('v2-feed-row--sent');
    expect(html).toContain('v2-feed-card--sent');
    expect(html).toContain('v2-feed-card--responsive');
    expect(html).toContain('aria-label="More actions"');
    // 4-file received group defaults collapsed with preview & Open folder (no device name in group title)
    expect(html).toContain('4 files · 1.4 KB');
    expect(html).not.toContain('From Pixel 9 · 4 files');
    expect(html).toContain('Open folder');
    expect(html).toContain('+2 more');
    // 2-file sent group defaults expanded with Cancel all (no duplicate status in group title)
    expect(html).toContain('2 files · 1000 B');
    expect(html).toContain('To iPhone 16');
    expect(html).toContain('30%');
    expect(html).toContain('Cancel all');

    const css = readFileSync(resolve(__dirname, '../../index.css'), 'utf8');
    expect(css).toContain('container-type: inline-size');
    expect(css).toContain('@container v2feed (max-width: 720px)');
    expect(css).toContain('max-width: 80%');
    expect(css).toContain('border-left: 3px solid var(--v2-status)');
    expect(css).toContain('border-right: 3px solid var(--v2-primary)');
    expect(css).toContain('text-overflow: ellipsis');
    expect(css).not.toContain('.v2-feed-card--sent .v2-feed-meta--dir');
  });

  it('enforces three row buttons (Preview + Copy + More actions), conditional Send-to order, no per-row folder button in groups, single Delivered status, and icon-only Copy on text cards', () => {
    const now = new Date('2026-06-01T12:00:00.000Z').toISOString();
    const g = globalThis as { window?: unknown };
    const prevWin = g.window;
    g.window = { electron: { invoke: vi.fn(async () => null) } };

    try {
      const longName =
        'very-long-file-name-that-should-truncate-cleanly-with-ellipsis-and-tooltip.pdf';
      const receivedRowHtml = renderToStaticMarkup(
        <ActivityItemRow
          item={{
            id: 'file:f1',
            kind: 'file',
            direction: 'received',
            name: longName,
            size: 2048,
            deviceId: 'd1',
            deviceName: 'Pixel 9',
            timestamp: now,
            status: 'done',
            sourceId: 'f1',
            sourceType: 'file',
            diskPath: '/tmp/f1.pdf',
            fileRecord: {
              id: 'f1',
              name: longName,
              size: 2048,
              receivedAt: now,
              deviceId: 'd1',
              deviceName: 'Pixel 9',
              diskPath: '/tmp/f1.pdf',
            },
          }}
          devices={[
            { id: 'd1', socketId: 's1', name: 'Pixel 9', connectedAt: now },
            { id: 'd2', socketId: 's2', name: 'iPhone 16', connectedAt: now },
          ]}
          selectionMode={false}
          isSelected={false}
          onSelectFile={vi.fn()}
          onOpenContextMenu={vi.fn()}
          onSendToTargets={vi.fn()}
          onRequestTrash={vi.fn()}
          onCopyText={vi.fn()}
          onOpenUrl={vi.fn()}
          onCancelPush={vi.fn()}
        />
      );
      expect((receivedRowHtml.match(/<button\b/g) ?? []).length).toBe(3);
      expect(receivedRowHtml).toContain('aria-label="Preview"');
      expect(receivedRowHtml).toContain('aria-label="Copy"');
      expect(receivedRowHtml).toContain('aria-label="More actions"');
      expect(receivedRowHtml).not.toContain('aria-label="Reveal');
      expect(receivedRowHtml).toContain(`title="${longName}"`);
      expect(receivedRowHtml).toContain('v2-feed-title v2-preview-trigger');

      // Menu model: 0 candidates (only sender online) hides Send-to cleanly
      const onePhoneOnly = [{ id: 'd1', socketId: 's1', name: 'Pixel 9', connectedAt: now }];
      expect(buildReceivedFileMenuModel({ deviceId: 'd1' }, onePhoneOnly).orderedLabels).toEqual([
        'Open',
        'Reveal in Finder',
        'Move to Trash',
      ]);

      // 1 candidate -> Send to {device}
      const twoPhones = [
        { id: 'd1', socketId: 's1', name: 'Pixel 9', connectedAt: now },
        { id: 'd2', socketId: 's2', name: 'iPhone 16', connectedAt: now },
      ];
      expect(buildReceivedFileMenuModel({ deviceId: 'd1' }, twoPhones).orderedLabels).toEqual([
        'Open',
        'Reveal in Finder',
        'Send to iPhone 16',
        'Move to Trash',
      ]);

      // Unattributed file includes ALL online devices
      expect(buildReceivedFileMenuModel({}, twoPhones).candidates.map((d) => d.name)).toEqual([
        'Pixel 9',
        'iPhone 16',
      ]);

      // Live device add/remove reflected in rendered menu + 2+ candidates opens submenu w/ All other devices
      const threePhones = [
        ...twoPhones,
        { id: 'd3', socketId: 's3', name: 'iPad Air', connectedAt: now },
      ];
      const openSubMenuHtml = renderToStaticMarkup(
        <ReceivedFileActions
          file={{
            id: 'f1',
            name: 'photo.jpg',
            size: 100,
            receivedAt: now,
            deviceId: 'd1',
            deviceName: 'Pixel 9',
            diskPath: '/tmp/photo.jpg',
          }}
          devices={threePhones}
          initialOpen={true}
          initialSubOpen={true}
          onPreview={vi.fn()}
          onOpenFile={vi.fn()}
          onShowInFinder={vi.fn()}
          onSendToTargets={vi.fn()}
          onRequestTrash={vi.fn()}
        />
      );
      expect(openSubMenuHtml).toContain('Send to…');
      expect(openSubMenuHtml).toContain('iPhone 16');
      expect(openSubMenuHtml).toContain('iPad Air');
      expect(openSubMenuHtml).not.toContain('<span>Pixel 9</span>');
      expect(openSubMenuHtml).toContain('All other devices');
      expect(openSubMenuHtml).toContain('v2-row-menu-item--danger');

      // Keyboard arrow wrapping helper
      expect(resolveMenuArrowIndex(-1, 4, 'ArrowDown')).toBe(0);
      expect(resolveMenuArrowIndex(3, 4, 'ArrowDown')).toBe(0);
      expect(resolveMenuArrowIndex(0, 4, 'ArrowUp')).toBe(3);

      // Expanded received group keeps header "Open folder" & omits per-row Reveal/Send buttons
      const groupHtml = renderToStaticMarkup(
        <TransferGroupCard
          group={{
            type: 'group',
            key: 'rgrp:1',
            id: 'rgrp:1',
            direction: 'received',
            deviceId: 'd1',
            deviceName: 'Pixel 9',
            timestamp: now,
            totalSize: 300,
            activeCount: 0,
            waitingCount: 0,
            doneCount: 2,
            failedCount: 0,
            cancelledCount: 0,
            pct: 100,
            items: [
              {
                id: 'file:a',
                kind: 'file',
                direction: 'received',
                name: 'a.jpg',
                size: 100,
                timestamp: now,
                status: 'done',
                sourceId: 'a',
                sourceType: 'file',
                diskPath: '/tmp/a.jpg',
                fileRecord: {
                  id: 'a',
                  name: 'a.jpg',
                  size: 100,
                  receivedAt: now,
                  deviceId: 'd1',
                  diskPath: '/tmp/a.jpg',
                },
              },
              {
                id: 'file:b',
                kind: 'file',
                direction: 'received',
                name: 'b.jpg',
                size: 200,
                timestamp: now,
                status: 'done',
                sourceId: 'b',
                sourceType: 'file',
                diskPath: '/tmp/b.jpg',
                fileRecord: {
                  id: 'b',
                  name: 'b.jpg',
                  size: 200,
                  receivedAt: now,
                  deviceId: 'd1',
                  diskPath: '/tmp/b.jpg',
                },
              },
            ],
          }}
          expanded={true}
          devices={twoPhones}
          thumbnails={{}}
          selectionMode={false}
          selectedIds={new Set()}
          onToggleExpand={vi.fn()}
          onToggleGroupSelect={vi.fn()}
          onSelectFile={vi.fn()}
          onOpenContextMenu={vi.fn()}
          onOpenFolder={vi.fn()}
          onSendToTargets={vi.fn()}
          onRequestTrash={vi.fn()}
          onCancelPush={vi.fn()}
          onCancelBatch={vi.fn()}
          onPreview={vi.fn()}
          onOpenFile={vi.fn()}
          onShowInFinder={vi.fn()}
        />
      );
      expect(groupHtml).toContain('2 files · 300 B');
      expect(groupHtml).toContain('aria-label="Open folder"');
      expect(groupHtml).not.toContain('Reveal in Finder'); // closed menus -> no per-row folder button

      // Sent file & sent text each render "Delivered" strictly once; failed shows error reason; text has no icon tile & icon-only Copy
      const sentFileHtml = renderToStaticMarkup(
        <ActivityItemRow
          item={{
            id: 'push:p1',
            kind: 'file',
            direction: 'sent',
            name: 'deck.pdf',
            size: 1024,
            deviceId: 'd2',
            deviceName: 'iPhone 16',
            timestamp: now,
            status: 'done',
            sourceId: 'p1',
            sourceType: 'push',
          }}
          selectionMode={false}
          isSelected={false}
          onSelectFile={vi.fn()}
          onOpenContextMenu={vi.fn()}
          onSendToTargets={vi.fn()}
          onRequestTrash={vi.fn()}
          onCopyText={vi.fn()}
          onOpenUrl={vi.fn()}
          onCancelPush={vi.fn()}
        />
      );
      expect((sentFileHtml.match(/Delivered/g) ?? []).length).toBe(1);

      const failedFileHtml = renderToStaticMarkup(
        <ActivityItemRow
          item={{
            id: 'push:p2',
            kind: 'file',
            direction: 'sent',
            name: 'broken.zip',
            size: 512,
            deviceId: 'd2',
            deviceName: 'iPhone 16',
            timestamp: now,
            status: 'failed',
            error: 'Target device is not connected',
            sourceId: 'p2',
            sourceType: 'push',
          }}
          selectionMode={false}
          isSelected={false}
          onSelectFile={vi.fn()}
          onOpenContextMenu={vi.fn()}
          onSendToTargets={vi.fn()}
          onRequestTrash={vi.fn()}
          onCopyText={vi.fn()}
          onOpenUrl={vi.fn()}
          onCancelPush={vi.fn()}
        />
      );
      expect(failedFileHtml).toContain('v2-error-reason');
      expect(failedFileHtml).toContain('Target device is not connected');

      const sentTextHtml = renderToStaticMarkup(
        <ActivityItemRow
          item={{
            id: 'msg:m1',
            kind: 'text',
            direction: 'sent',
            text: 'hello pixel',
            deviceId: 'd1',
            deviceName: 'Pixel 9',
            timestamp: now,
            status: 'done',
            sourceId: 'm1',
            sourceType: 'message',
          }}
          selectionMode={false}
          isSelected={false}
          onSelectFile={vi.fn()}
          onOpenContextMenu={vi.fn()}
          onSendToTargets={vi.fn()}
          onRequestTrash={vi.fn()}
          onCopyText={vi.fn()}
          onOpenUrl={vi.fn()}
          onCancelPush={vi.fn()}
        />
      );
      expect((sentTextHtml.match(/Delivered/g) ?? []).length).toBe(1);
      expect(sentTextHtml).not.toContain('v2-feed-badge');
      expect(sentTextHtml).toContain('aria-label="Copy"');
      expect(sentTextHtml).not.toContain('>Copy<');

      // Pending approval card & Disconnect button render cleanly in V2 sidebar
      const approvalHtml = renderToStaticMarkup(
        <V2DesktopApp
          controller={makeController({
            pendingRequests: [
              {
                id: 'req-1',
                deviceId: 'd-new',
                deviceName: 'iPhone, Safari',
                sourceIp: '192.168.1.88',
                createdAt: now,
                expiresAt: now,
              },
            ],
          })}
        />
      );
      expect(approvalHtml).toContain('Connection request');
      expect(approvalHtml).toContain('iPhone, Safari');
      expect(approvalHtml).toContain('192.168.1.88');
      expect(approvalHtml).toContain('>Allow<');
      expect(approvalHtml).toContain('>Deny<');
      expect(approvalHtml).toContain('>Block<');
      expect(approvalHtml).toContain('aria-label="Disconnect Pixel 9"');

      // Empty devices state: visible with no devices/pending, hidden while a browser or pairing request is pending
      const noDevicesIdleHtml = renderToStaticMarkup(
        <V2DesktopApp controller={makeController({ devices: [], pendingRequests: [] })} />
      );
      expect(noDevicesIdleHtml).toContain('No phones connected');
      expect(noDevicesIdleHtml).toContain('Scan the QR code or enter the PIN above');

      for (const kind of ['browser', 'android_pair'] as const) {
        const pendingOnlyHtml = renderToStaticMarkup(
          <V2DesktopApp
            controller={makeController({
              devices: [],
              pendingRequests: [
                {
                  id: `req-${kind}`,
                  kind,
                  deviceId: 'd-pending',
                  deviceName: 'Pixel 8',
                  sourceIp: '192.168.1.99',
                  createdAt: now,
                  expiresAt: now,
                },
              ],
            })}
          />
        );
        expect(pendingOnlyHtml).not.toContain('No phones connected');
        expect(pendingOnlyHtml).not.toContain('Scan the QR code or enter the PIN above');
      }

      // Android pairing button, modal, · Browser / · App separation, and Android pairing request
      const dualDevicesHtml = renderToStaticMarkup(
        <V2DesktopApp
          controller={makeController({
            devices: [
              {
                id: 'browser-p8',
                socketId: 'sb',
                name: 'Pixel 8',
                clientType: 'browser',
                connectedAt: now,
              },
              {
                id: 'android-p8',
                socketId: 'sa',
                name: 'Pixel 8',
                clientType: 'android',
                connectedAt: now,
              },
            ],
            pendingRequests: [
              {
                id: 'req-android',
                kind: 'android_pair',
                deviceId: 'install-1',
                deviceName: 'Pixel 8 Pro',
                sourceIp: '192.168.1.99',
                createdAt: now,
                expiresAt: now,
              },
            ],
            mintAndroidPairQr: vi.fn().mockResolvedValue(null),
          })}
        />
      );
      expect(dualDevicesHtml).toContain('aria-label="Connect a phone"');
      expect(dualDevicesHtml).toContain('v2-approval-overlay');
      expect(dualDevicesHtml).toContain('Pixel 8 · Browser');
      expect(dualDevicesHtml).toContain('Pixel 8 · App');
      expect(dualDevicesHtml).toContain('Android app pairing request');
      expect(dualDevicesHtml).not.toContain('No phones connected');

      const pairModalHtml = renderToStaticMarkup(
        <ConnectPhoneModal
          open={true}
          initialTab="android"
          serverInfo={makeController().serverInfo}
          loadingAndroid={false}
          androidEnabled={true}
          pairQr={{
            pairUrl: 'droplan://pair?host=192.168.1.5&port=3443&fp=abc&token=tok',
            qrDataUrl: 'data:image/png;base64,ZmFrZQ==',
            expiresAt: new Date(Date.now() + 90_000).toISOString(),
            fingerprintDisplay: 'sha256/TESTFP1234==',
            httpsPort: 3443,
            host: '192.168.1.5',
            serverId: 'srv-1',
          }}
          onRequestBrowserQr={vi.fn()}
          onRequestAndroidQr={vi.fn()}
          onClose={vi.fn()}
        />
      );
      expect(pairModalHtml).toContain('Connect a phone');
      expect(pairModalHtml).toContain('Copy link');
      expect(pairModalHtml).toContain('New code');
      expect(pairModalHtml).not.toContain('sha256/');
      expect(pairModalHtml).not.toContain('192.168.1.5:3443');

      const settingsTrustedHtml = renderToStaticMarkup(
        <SettingsDrawer
          open={true}
          onClose={vi.fn()}
          tlsKeyLostWarning={true}
          initialSettings={{
            downloadFolder: '/Users/dev/Downloads/DropLAN',
            launchAtLogin: false,
            pinLength: 6,
            requireApproval: true,
            uiVersion: 'v1',
            toastPosition: 'top-right',
          }}
          trustedDevices={[
            {
              id: 'android-1',
              name: 'Pixel 8 App',
              createdAt: now,
              lastSeenAt: now,
              connected: true,
            },
          ]}
          onForgetTrustedDevice={vi.fn()}
        />
      );
      expect(settingsTrustedHtml).toContain('Trusted Android Devices');
      expect(settingsTrustedHtml).toContain('Pairing key was reset');
      expect(settingsTrustedHtml).toContain(
        'Switch to V2 — Clean interface to pair new Android apps'
      );
      expect(settingsTrustedHtml).toContain('Pixel 8 App');
      expect(settingsTrustedHtml).toContain('Forget');
      expect(settingsTrustedHtml).toContain('aria-label="Close settings"');
    } finally {
      g.window = prevWin;
    }
  });
});
