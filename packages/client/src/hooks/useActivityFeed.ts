import { useMemo } from 'react';
import type {
  ActivityItem,
  ActivityItemStatus,
  ConnectedDevice,
  ReceivedFile,
  SharedMessage,
} from '@droplan/types';
import type { OutgoingPush, UploadProgress } from './useDropLanController';

export type ActivityKindFilter = 'all' | 'file' | 'text';

export interface FeedDeviceOption {
  id: string;
  name: string;
  online: boolean;
}

export interface ActivityFeedFilters {
  kindFilter: ActivityKindFilter;
  deviceFilter: 'all' | string;
  searchQuery: string;
}

function mapPushStatus(status: OutgoingPush['status']): ActivityItemStatus {
  if (status === 'downloaded') return 'done';
  if (status === 'sending') return 'sending';
  if (status === 'cancelled') return 'cancelled';
  if (status === 'failed') return 'failed';
  return 'waiting';
}

function resolvePushDeviceLabel(push: OutgoingPush, devices: ConnectedDevice[]): string {
  if (push.downloadedBy) return push.downloadedBy;
  if (push.targetDeviceId === 'all') return 'All devices';
  return devices.find((d) => d.id === push.targetDeviceId)?.name ?? 'Phone';
}

function resolveSentMessageDeviceLabel(msg: SharedMessage, devices: ConnectedDevice[]): string {
  if (msg.targetDeviceId === 'all') return 'All devices';
  return devices.find((d) => d.id === msg.targetDeviceId)?.name ?? 'Phone';
}

function computeEtaSec(total: number, sent: number, speedBps?: number): number | undefined {
  if (!speedBps || speedBps <= 0 || sent >= total) return undefined;
  return Math.max(1, Math.ceil((total - sent) / speedBps));
}

function safeTimeMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Merge files, messages, outgoing pushes, and active uploads into one sorted feed without mutation. */
export function buildActivityFeed(params: {
  files: ReceivedFile[];
  messages: SharedMessage[];
  pushes: OutgoingPush[];
  uploads: UploadProgress[];
  devices: ConnectedDevice[];
}): ActivityItem[] {
  const { files, messages, pushes, uploads, devices } = params;
  const deduped = new Map<string, ActivityItem>();

  for (const f of files) {
    const id = `file:${f.id}`;
    deduped.set(id, {
      id,
      kind: 'file',
      direction: 'received',
      name: f.name,
      size: f.size,
      ...(f.deviceId ? { deviceId: f.deviceId } : {}),
      ...(f.deviceName ? { deviceName: f.deviceName } : {}),
      timestamp: f.receivedAt,
      status: 'done',
      sourceId: f.id,
      sourceType: 'file',
      fileRecord: f,
      ...(f.diskPath ? { diskPath: f.diskPath } : {}),
    });
  }

  for (const m of messages) {
    const id = `msg:${m.id}`;
    const isReceived = m.sender === 'phone';
    const targetDeviceId = isReceived ? m.deviceId : m.targetDeviceId;
    const deviceLabel = isReceived ? m.deviceName : resolveSentMessageDeviceLabel(m, devices);

    deduped.set(id, {
      id,
      kind: 'text',
      direction: isReceived ? 'received' : 'sent',
      text: m.text,
      deviceId: targetDeviceId,
      deviceName: deviceLabel,
      timestamp: m.createdAt,
      status: 'done',
      sourceId: m.id,
      sourceType: 'message',
    });
  }

  for (const p of pushes) {
    const id = `push:${p.token}`;
    const sentBytes = p.sent ?? 0;
    const pct = p.pct ?? (p.status === 'downloaded' ? 100 : 0);
    const status = mapPushStatus(p.status);
    deduped.set(id, {
      id,
      kind: 'file',
      direction: 'sent',
      name: p.name,
      size: p.size,
      deviceId: p.downloadedByDeviceId ?? p.targetDeviceId,
      deviceName: resolvePushDeviceLabel(p, devices),
      timestamp: p.createdAt,
      status,
      ...(status === 'sending' || status === 'waiting'
        ? {
            progress: {
              pct,
              speedBps: p.speedBps,
              etaSec: computeEtaSec(p.size, sentBytes, p.speedBps),
              sentBytes,
              totalBytes: p.size,
            },
          }
        : {}),
      sourceId: p.token,
      sourceType: 'push',
      downloadedBy: p.downloadedBy,
    });
  }

  for (const u of uploads) {
    if (u.pct >= 100) continue;
    const id = `upload:${u.uploadId}`;
    deduped.set(id, {
      id,
      kind: 'file',
      direction: 'received',
      name: u.filename,
      size: u.total,
      timestamp: u.startedAt ?? new Date(u.updatedAt ?? Date.now()).toISOString(),
      status: 'sending',
      progress: {
        pct: u.pct,
        speedBps: u.speedBps,
        etaSec: computeEtaSec(u.total, u.received, u.speedBps),
        sentBytes: u.received,
        totalBytes: u.total,
      },
      sourceId: u.uploadId,
      sourceType: 'upload',
    });
  }

  return Array.from(deduped.values()).sort((a, b) => {
    const dt = safeTimeMs(a.timestamp) - safeTimeMs(b.timestamp);
    return dt !== 0 ? dt : a.id.localeCompare(b.id);
  });
}

/** Combine type filter, device filter, and substring search over filename / text. */
export function filterActivityFeed(
  items: ActivityItem[],
  filters: ActivityFeedFilters
): ActivityItem[] {
  const query = filters.searchQuery.trim().toLowerCase();
  return items.filter((item) => {
    if (filters.kindFilter !== 'all' && item.kind !== filters.kindFilter) return false;
    if (filters.deviceFilter !== 'all' && item.deviceId !== filters.deviceFilter) return false;
    if (query) {
      const haystack = (item.kind === 'file' ? item.name : item.text) ?? '';
      if (!haystack.toLowerCase().includes(query)) return false;
    }
    return true;
  });
}

/** Collect connected devices plus any offline devices seen in session connections or activity items. */
export function collectFeedDevices(
  items: ActivityItem[],
  connectedDevices: ConnectedDevice[],
  seenDevices: ReadonlyArray<Pick<ConnectedDevice, 'id' | 'name'>> = []
): FeedDeviceOption[] {
  const map = new Map<string, FeedDeviceOption>();
  for (const d of connectedDevices) {
    map.set(d.id, { id: d.id, name: d.name, online: true });
  }
  for (const d of seenDevices) {
    if (!map.has(d.id)) {
      map.set(d.id, { id: d.id, name: d.name || 'Device', online: false });
    }
  }
  for (const item of items) {
    if (!item.deviceId || item.deviceId === 'all' || item.deviceId === 'mac') continue;
    if (!map.has(item.deviceId)) {
      map.set(item.deviceId, {
        id: item.deviceId,
        name: item.deviceName || 'Device',
        online: false,
      });
    }
  }
  return Array.from(map.values());
}

/** Memoized feed selector merging controller collections and active filters. */
export function useActivityFeed(params: {
  files: ReceivedFile[];
  messages: SharedMessage[];
  pushes: OutgoingPush[];
  uploads: UploadProgress[];
  devices: ConnectedDevice[];
  seenDevices?: ReadonlyArray<Pick<ConnectedDevice, 'id' | 'name'>>;
  filters: ActivityFeedFilters;
}): {
  items: ActivityItem[];
  filteredItems: ActivityItem[];
  feedDevices: FeedDeviceOption[];
} {
  const { files, messages, pushes, uploads, devices, seenDevices, filters } = params;

  const items = useMemo(
    () => buildActivityFeed({ files, messages, pushes, uploads, devices }),
    [files, messages, pushes, uploads, devices]
  );

  const feedDevices = useMemo(
    () => collectFeedDevices(items, devices, seenDevices),
    [items, devices, seenDevices]
  );

  const filteredItems = useMemo(() => filterActivityFeed(items, filters), [items, filters]);

  return { items, filteredItems, feedDevices };
}
