import { describe, expect, it } from 'vitest';
import type { ConnectedDevice, ReceivedFile, SharedMessage } from '@droplan/types';
import { buildActivityFeed, collectFeedDevices, filterActivityFeed } from './useActivityFeed';
import {
  computeUnreadAfterIncoming,
  type OutgoingPush,
  type UploadProgress,
} from './useDropLanController';

const DEVICES: ConnectedDevice[] = [
  { id: 'd1', socketId: 's1', name: 'iPhone', connectedAt: '2026-01-01T00:00:00.000Z' },
  { id: 'd2', socketId: 's2', name: 'Pixel', connectedAt: '2026-01-01T00:01:00.000Z' },
];

describe('useActivityFeed helpers', () => {
  it('merges, dedupes, sorts oldest-to-newest, and preserves unattributed files', () => {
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

    const feed = buildActivityFeed({ files, messages, pushes, uploads, devices: DEVICES });
    // Oldest -> newest; completed upload (up1 pct=100) omitted
    expect(feed.map((i) => i.sourceId)).toEqual(['f-mac', 'f1', 'm1', 'tok-1', 'up2', 'm2']);

    const unattributed = feed[0];
    expect(unattributed?.deviceId).toBeUndefined();
    expect(unattributed?.deviceName).toBeUndefined();

    const sendingPush = feed[3];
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
      buildActivityFeed({
        files: [],
        messages: [],
        pushes: [basePush],
        uploads: [],
        devices: DEVICES,
      })[0]?.status
    ).toBe('sending');

    expect(
      buildActivityFeed({
        files: [],
        messages: [],
        pushes: [{ ...basePush, status: 'waiting', pct: undefined, sent: undefined }],
        uploads: [],
        devices: DEVICES,
      })[0]?.status
    ).toBe('waiting');

    const doneItem = buildActivityFeed({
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
    const items = buildActivityFeed({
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
});
