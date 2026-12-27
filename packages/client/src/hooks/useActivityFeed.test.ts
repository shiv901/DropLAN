import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectedDevice, ReceivedFile, SharedMessage } from '@droplan/types';
import {
  RECEIVED_GROUP_WINDOW_MS,
  buildTransferFeed,
  collectFeedDevices,
  filterActivityFeed,
  groupTransferEntries,
  isGroupDefaultExpanded,
  resolveGroupExpanded,
} from './useActivityFeed';
import {
  computeUnreadAfterIncoming,
  createReceiveNotifier,
  type OutgoingPush,
  type UploadProgress,
} from './useDropLanController';

const DEVICES: ConnectedDevice[] = [
  { id: 'd1', socketId: 's1', name: 'iPhone', connectedAt: '2026-01-01T00:00:00.000Z' },
  { id: 'd2', socketId: 's2', name: 'Pixel', connectedAt: '2026-01-01T00:01:00.000Z' },
];

describe('useActivityFeed helpers', () => {
  it('merges, dedupes, sorts newest-first, and preserves unattributed files', () => {
    const files: ReceivedFile[] = [
      {
        id: 'f1',
        name: 'IMG_2041.heic',
        size: 4200,
        receivedAt: '2026-01-01T10:00:00.000Z',
        deviceId: 'd1',
        deviceName: 'iPhone',
      },
      {
        id: 'f-mac',
        name: 'seeded.txt',
        size: 120,
        receivedAt: '2026-01-01T08:00:00.000Z',
      },
    ];

    const messages: SharedMessage[] = [
      {
        id: 'm1',
        text: 'https://maps.app.goo.gl/x9K2',
        sender: 'phone',
        deviceId: 'd2',
        deviceName: 'Pixel',
        targetDeviceId: 'mac',
        createdAt: '2026-01-01T10:02:00.000Z',
      },
      {
        id: 'm2',
        text: 'Meeting moved to 4pm',
        sender: 'mac',
        deviceId: 'mac',
        deviceName: 'Mac',
        targetDeviceId: 'all',
        createdAt: '2026-01-01T10:05:00.000Z',
      },
    ];

    const pushes: OutgoingPush[] = [
      {
        token: 'tok-1',
        name: 'Q4-deck.pdf',
        size: 1000,
        targetDeviceId: 'd1',
        createdAt: '2026-01-01T10:03:00.000Z',
        expiresAt: '2026-01-01T10:18:00.000Z',
        downloadUrl: '/api/push/tok-1',
        status: 'sending',
        pct: 50,
        sent: 500,
        speedBps: 250,
      },
    ];

    const uploads: UploadProgress[] = [
      {
        uploadId: 'up1',
        filename: 'done.png',
        pct: 100,
        received: 100,
        total: 100,
        startedAt: '2026-01-01T09:59:00.000Z',
      },
      {
        uploadId: 'up2',
        filename: 'video.mov',
        pct: 40,
        received: 400,
        total: 1000,
        speedBps: 200,
        startedAt: '2026-01-01T10:04:00.000Z',
      },
    ];

    const feed = buildTransferFeed({ files, messages, pushes, uploads, devices: DEVICES });
    // Newest -> oldest; completed upload (up1 pct=100) omitted
    expect(feed.map((i) => i.sourceId)).toEqual(['m2', 'up2', 'tok-1', 'm1', 'f1', 'f-mac']);

    const unattributed = feed[5];
    expect(unattributed?.deviceId).toBeUndefined();
    expect(unattributed?.deviceName).toBeUndefined();

    const sendingPush = feed[2];
    expect(sendingPush?.status).toBe('sending');
    expect(sendingPush?.progress).toEqual({
      pct: 50,
      speedBps: 250,
      etaSec: 2,
      sentBytes: 500,
      totalBytes: 1000,
    });
  });

  it('maps push status transitions cleanly (sending -> waiting -> downloaded)', () => {
    const basePush: OutgoingPush = {
      token: 't1',
      name: 'deck.pdf',
      size: 2000,
      targetDeviceId: 'd1',
      createdAt: '2026-01-01T10:00:00.000Z',
      expiresAt: '2026-01-01T10:15:00.000Z',
      downloadUrl: '/api/push/t1',
      status: 'sending',
      pct: 30,
      sent: 600,
    };
    expect(
      buildTransferFeed({
        files: [],
        messages: [],
        pushes: [basePush],
        uploads: [],
        devices: DEVICES,
      })[0]?.status
    ).toBe('sending');

    expect(
      buildTransferFeed({
        files: [],
        messages: [],
        pushes: [{ ...basePush, status: 'waiting', pct: undefined, sent: undefined }],
        uploads: [],
        devices: DEVICES,
      })[0]?.status
    ).toBe('waiting');

    const doneItem = buildTransferFeed({
      files: [],
      messages: [],
      pushes: [
        { ...basePush, status: 'downloaded', downloadedBy: 'iPhone', downloadedByDeviceId: 'd1' },
      ],
      uploads: [],
      devices: DEVICES,
    })[0];
    expect(doneItem?.status).toBe('done');
    expect(doneItem?.timestamp).toBe('2026-01-01T10:00:00.000Z');
  });

  it('combines kind, device, and search filters and lists offline feed devices', () => {
    const files: ReceivedFile[] = [
      {
        id: 'f1',
        name: 'report.pdf',
        size: 10,
        receivedAt: '2026-01-01T10:00:00.000Z',
        deviceId: 'old-ipad',
        deviceName: 'iPad',
      },
    ];
    const messages: SharedMessage[] = [
      {
        id: 'm1',
        text: 'hello report',
        sender: 'phone',
        deviceId: 'd1',
        deviceName: 'iPhone',
        targetDeviceId: 'mac',
        createdAt: '2026-01-01T10:01:00.000Z',
      },
    ];
    const iphone = DEVICES[0];
    if (!iphone) throw new Error('Expected device fixture');
    const items = buildTransferFeed({
      files,
      messages,
      pushes: [],
      uploads: [],
      devices: [iphone],
    });

    const devs = collectFeedDevices(items, [iphone], [{ id: 'seen-only', name: 'Galaxy' }]);
    expect(devs).toEqual([
      { id: 'd1', name: 'iPhone', online: true },
      { id: 'seen-only', name: 'Galaxy', online: false },
      { id: 'old-ipad', name: 'iPad', online: false },
    ]);

    expect(
      filterActivityFeed(items, {
        kindFilter: 'file',
        deviceFilter: 'old-ipad',
        searchQuery: 'REP',
      })
    ).toHaveLength(1);
    expect(
      filterActivityFeed(items, { kindFilter: 'text', deviceFilter: 'old-ipad', searchQuery: '' })
    ).toHaveLength(0);

    // Forgotten/re-paired devices leave the sidebar immediately while past transfers stay in items
    const devsWithoutForgotten = collectFeedDevices(
      items,
      [iphone],
      [{ id: 'seen-only', name: 'Galaxy' }],
      new Set(['seen-only', 'old-ipad'])
    );
    expect(devsWithoutForgotten).toEqual([{ id: 'd1', name: 'iPhone', online: true }]);
    expect(items.some((item) => item.deviceId === 'old-ipad')).toBe(true);
  });

  it('unifies unread counters for V2 while preserving V1 tab split', () => {
    expect(
      computeUnreadAfterIncoming({
        fileUnread: 1,
        messageUnread: 0,
        eventKind: 'message',
        hasFocus: false,
        uiVersion: 'v2',
        activeTab: 'files',
      })
    ).toEqual({ fileUnread: 2, messageUnread: 0 });

    expect(
      computeUnreadAfterIncoming({
        fileUnread: 1,
        messageUnread: 0,
        eventKind: 'message',
        hasFocus: true,
        uiVersion: 'v2',
        activeTab: 'files',
      })
    ).toEqual({ fileUnread: 1, messageUnread: 0 });

    expect(
      computeUnreadAfterIncoming({
        fileUnread: 1,
        messageUnread: 0,
        eventKind: 'message',
        hasFocus: true,
        uiVersion: 'v1',
        activeTab: 'files',
      })
    ).toEqual({ fileUnread: 1, messageUnread: 1 });
  });

  it('groups consecutive received files within 5s, groups sent batches by batchId, and never groups texts or singles', () => {
    expect(RECEIVED_GROUP_WINDOW_MS).toBe(5000);
    const files: ReceivedFile[] = [
      {
        id: 'r1',
        name: 'a1.jpg',
        size: 100,
        receivedAt: '2026-01-01T10:00:10.000Z',
        deviceId: 'd1',
        deviceName: 'iPhone',
      },
      {
        id: 'r2',
        name: 'a2.jpg',
        size: 200,
        receivedAt: '2026-01-01T10:00:13.000Z',
        deviceId: 'd1',
        deviceName: 'iPhone',
      },
      {
        id: 'r-gap',
        name: 'a-gap.jpg',
        size: 50,
        receivedAt: '2026-01-01T10:00:25.000Z',
        deviceId: 'd1',
        deviceName: 'iPhone',
      },
      {
        id: 'r-mac1',
        name: 'folder1.txt',
        size: 10,
        receivedAt: '2026-01-01T10:00:01.000Z',
      },
      {
        id: 'r-mac2',
        name: 'folder2.txt',
        size: 20,
        receivedAt: '2026-01-01T10:00:02.000Z',
      },
    ];
    const messages: SharedMessage[] = [
      {
        id: 't1',
        text: 'one',
        sender: 'phone',
        deviceId: 'd1',
        deviceName: 'iPhone',
        targetDeviceId: 'mac',
        createdAt: '2026-01-01T10:00:11.000Z',
      },
      {
        id: 't2',
        text: 'two',
        sender: 'phone',
        deviceId: 'd1',
        deviceName: 'iPhone',
        targetDeviceId: 'mac',
        createdAt: '2026-01-01T10:00:11.500Z',
      },
    ];
    const pushes: OutgoingPush[] = [
      {
        token: 'p1',
        name: 's1.pdf',
        size: 1000,
        targetDeviceId: 'd2',
        batchId: 'b-sent',
        createdAt: '2026-01-01T10:01:00.000Z',
        expiresAt: '2026-01-01T10:16:00.000Z',
        downloadUrl: '/api/push/p1',
        status: 'sending',
        pct: 50,
        sent: 500,
        speedBps: 500,
      },
      {
        token: 'p2',
        name: 's2.pdf',
        size: 1000,
        targetDeviceId: 'd2',
        batchId: 'b-sent',
        createdAt: '2026-01-01T10:01:00.000Z',
        expiresAt: '2026-01-01T10:16:00.000Z',
        downloadUrl: '/api/push/p2',
        status: 'waiting',
      },
      {
        token: 'p-single',
        name: 'single.pdf',
        size: 200,
        targetDeviceId: 'd2',
        batchId: 'b-single',
        createdAt: '2026-01-01T10:02:00.000Z',
        expiresAt: '2026-01-01T10:17:00.000Z',
        downloadUrl: '/api/push/p-single',
        status: 'waiting',
      },
    ];

    const feed = buildTransferFeed({ files, messages, pushes, uploads: [], devices: DEVICES });
    const entries = groupTransferEntries(feed);

    // Single push stays ungrouped; batch push groups with aggregate 25% & 3s ETA; gap file ungrouped;
    // texts stay ungrouped even though adjacent in timestamp; r2 + r1 group (3s apart), folder files stay ungrouped
    expect(entries.map((e) => e.type)).toEqual([
      'item', // p-single
      'group', // b-sent
      'item', // r-gap
      'item', // r2 (10:00:13 - separated from r1 by texts t1/t2 at 10:00:11)
      'item', // t2
      'item', // t1
      'item', // r1 (alone because t1/t2 sit between r2 and r1)
      'item', // r-mac2
      'item', // r-mac1
    ]);

    const onlyFiles = groupTransferEntries(feed.filter((x) => x.kind === 'file'));
    expect(onlyFiles[0]?.type).toBe('item'); // p-single
    expect(onlyFiles[1]).toMatchObject({
      type: 'group',
      id: 'sgrp:b-sent',
      direction: 'sent',
      pct: 25,
      activeCount: 1,
      waitingCount: 1,
    });
    expect(onlyFiles[2]?.type).toBe('item'); // r-gap
    expect(onlyFiles[3]).toMatchObject({
      type: 'group',
      id: 'rgrp:r1',
      direction: 'received',
      totalSize: 300,
    });
  });

  it('uses <=3 expanded / >=4 collapsed default and preserves session expand toggles', () => {
    expect(isGroupDefaultExpanded(2)).toBe(true);
    expect(isGroupDefaultExpanded(3)).toBe(true);
    expect(isGroupDefaultExpanded(4)).toBe(false);

    const toggled = new Map<string, boolean>();
    expect(resolveGroupExpanded('rgrp:1', 5, toggled)).toBe(false);
    toggled.set('rgrp:1', true);
    expect(resolveGroupExpanded('rgrp:1', 5, toggled)).toBe(true);
    expect(resolveGroupExpanded('rgrp:2', 3, toggled)).toBe(true);
    toggled.set('rgrp:2', false);
    expect(resolveGroupExpanded('rgrp:2', 3, toggled)).toBe(false);
  });
});

describe('createReceiveNotifier coalescing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces 5 rapid files from one phone into a single toast when focused or single notification when unfocused', () => {
    const focusedBatches: Array<{ count: number; device?: string }> = [];
    const unfocusedBatches: Array<{ count: number; device?: string }> = [];
    let focused = true;

    const notifier = createReceiveNotifier({
      settleMs: 350,
      maxWindowMs: 5000,
      isFocused: () => focused,
      onFocusedFlush: (files, deviceName) =>
        focusedBatches.push({ count: files.length, device: deviceName }),
      onUnfocusedFlush: (files, deviceName) =>
        unfocusedBatches.push({ count: files.length, device: deviceName }),
    });

    for (let i = 1; i <= 5; i++) {
      notifier.push({
        id: `f-${i}`,
        name: `img-${i}.jpg`,
        size: 100,
        receivedAt: '2026-01-01T10:00:00.000Z',
        deviceId: 'd1',
        deviceName: 'iPhone',
      });
      vi.advanceTimersByTime(100);
    }

    vi.advanceTimersByTime(400);
    expect(focusedBatches).toEqual([{ count: 5, device: 'iPhone' }]);
    expect(unfocusedBatches).toEqual([]);

    focused = false;
    for (let i = 1; i <= 3; i++) {
      notifier.push({
        id: `u-${i}`,
        name: `doc-${i}.pdf`,
        size: 200,
        receivedAt: '2026-01-01T10:01:00.000Z',
        deviceId: 'd2',
        deviceName: 'Pixel',
      });
      vi.advanceTimersByTime(50);
    }
    vi.advanceTimersByTime(400);
    expect(unfocusedBatches).toEqual([{ count: 3, device: 'Pixel' }]);
  });
});
