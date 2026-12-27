import { useMemo } from 'react';
import type {
  ActivityItemStatus,
  ClientTransportType,
  ConnectedDevice,
  ReceivedFile,
  SharedMessage,
  TransferItem,
} from '@droplan/types';
import type { OutgoingPush, UploadProgress } from './useDropLanController';
import { formatDeviceLabel } from '../utils/targetResolver';

export const RECEIVED_GROUP_WINDOW_MS = 5000;

export type ActivityKindFilter = 'all' | 'file' | 'text';

export interface FeedDeviceOption {
  id: string;
  name: string;
  online: boolean;
  clientType?: ClientTransportType;
}

export interface ActivityFeedFilters {
  kindFilter: ActivityKindFilter;
  deviceFilter: 'all' | string;
  searchQuery: string;
}

export interface TransferGroupEntry {
  type: 'group';
  key: string;
  id: string;
  direction: 'received' | 'sent';
  timestamp: string;
  deviceId?: string;
  deviceName?: string;
  totalSize: number;
  items: TransferItem[];
  pct: number;
  speedBps?: number;
  etaSec?: number;
  activeCount: number;
  waitingCount: number;
  doneCount: number;
  cancelledCount: number;
  failedCount: number;
}

export interface TransferSingleEntry {
  type: 'item';
  key: string;
  timestamp: string;
  item: TransferItem;
}

export type TransferFeedEntry = TransferGroupEntry | TransferSingleEntry;

export function isGroupDefaultExpanded(count: number): boolean {
  return count <= 3;
}

export function resolveGroupExpanded(
  groupId: string,
  count: number,
  expandedMap?: ReadonlyMap<string, boolean>
): boolean {
  if (expandedMap?.has(groupId)) return Boolean(expandedMap.get(groupId));
  return isGroupDefaultExpanded(count);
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
  const match = devices.find((d) => d.id === push.targetDeviceId);
  return match ? formatDeviceLabel(match) : 'Phone';
}

function resolveSentMessageDeviceLabel(msg: SharedMessage, devices: ConnectedDevice[]): string {
  if (msg.targetDeviceId === 'all') return 'All devices';
  const match = devices.find((d) => d.id === msg.targetDeviceId);
  return match ? formatDeviceLabel(match) : 'Phone';
}

function computeEtaSec(total: number, sent: number, speedBps?: number): number | undefined {
  if (!speedBps || speedBps <= 0 || sent >= total) return undefined;
  return Math.max(1, Math.ceil((total - sent) / speedBps));
}

function safeTimeMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Merge files, messages, outgoing pushes, and active uploads newest-first without mutation. */
export function buildActivityFeed(params: {
  files: ReceivedFile[];
  messages: SharedMessage[];
  pushes: OutgoingPush[];
  uploads: UploadProgress[];
  devices: ConnectedDevice[];
}): TransferItem[] {
  const { files, messages, pushes, uploads, devices } = params;
  const deduped = new Map<string, TransferItem>();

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
      ...(p.error ? { error: p.error } : {}),
      ...(p.batchId ? { batchId: p.batchId } : {}),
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
    const dt = safeTimeMs(b.timestamp) - safeTimeMs(a.timestamp);
    return dt !== 0 ? dt : a.id.localeCompare(b.id);
  });
}

export const buildTransferFeed = buildActivityFeed;

function makeSentGroupEntry(batchId: string, groupItems: TransferItem[]): TransferGroupEntry {
  const sorted = [...groupItems].sort((a, b) => {
    const dt = safeTimeMs(b.timestamp) - safeTimeMs(a.timestamp);
    return dt !== 0 ? dt : a.sourceId.localeCompare(b.sourceId);
  });
  let totalSize = 0;
  let totalSent = 0;
  let speedBps = 0;
  let activeCount = 0;
  let waitingCount = 0;
  let doneCount = 0;
  let cancelledCount = 0;
  let failedCount = 0;

  for (const it of sorted) {
    const sz = it.size ?? 0;
    totalSize += sz;
    if (it.status === 'done') {
      doneCount += 1;
      totalSent += sz;
    } else if (it.status === 'sending') {
      activeCount += 1;
      totalSent += it.progress?.sentBytes ?? Math.round(((it.progress?.pct ?? 0) / 100) * sz);
      if (it.progress?.speedBps && it.progress.speedBps > 0) speedBps += it.progress.speedBps;
    } else if (it.status === 'waiting') {
      waitingCount += 1;
    } else if (it.status === 'cancelled') {
      cancelledCount += 1;
    } else if (it.status === 'failed') {
      failedCount += 1;
    }
  }

  const activeTotalBytes = sorted
    .filter((i) => i.status !== 'cancelled' && i.status !== 'failed')
    .reduce((acc, i) => acc + (i.size ?? 0), 0);
  const pct =
    activeTotalBytes > 0 ? Math.min(100, Math.round((totalSent / activeTotalBytes) * 100)) : 0;

  const first = sorted[0];
  return {
    type: 'group',
    key: `sgrp:${batchId}`,
    id: `sgrp:${batchId}`,
    direction: 'sent',
    timestamp: first?.timestamp ?? new Date(0).toISOString(),
    deviceId: first?.deviceId,
    deviceName: first?.deviceName,
    totalSize,
    items: sorted,
    pct: activeCount === 0 && doneCount > 0 && waitingCount === 0 ? 100 : pct,
    ...(speedBps > 0
      ? { speedBps, etaSec: computeEtaSec(activeTotalBytes, totalSent, speedBps) }
      : {}),
    activeCount,
    waitingCount,
    doneCount,
    cancelledCount,
    failedCount,
  };
}

/**
 * Group consecutive received files from the same device within 5s and sent pushes sharing a batchId.
 * Expects newest-first items; single files, unattributed folder files, and texts stay ungrouped.
 */
export function groupTransferEntries(
  items: TransferItem[],
  windowMs = RECEIVED_GROUP_WINDOW_MS
): TransferFeedEntry[] {
  // Pre-collect sent batches by batchId (only group when batch has >= 2 items)
  const sentBatches = new Map<string, TransferItem[]>();
  for (const item of items) {
    if (item.sourceType === 'push' && item.batchId) {
      const list = sentBatches.get(item.batchId) ?? [];
      list.push(item);
      sentBatches.set(item.batchId, list);
    }
  }
  const emittedSentBatches = new Set<string>();
  const rawEntries: TransferFeedEntry[] = [];

  for (let i = 0; i < items.length; i++) {
    const curr = items[i];
    if (!curr) continue;

    if (curr.sourceType === 'push' && curr.batchId) {
      const batchItems = sentBatches.get(curr.batchId) ?? [];
      if (batchItems.length >= 2) {
        if (!emittedSentBatches.has(curr.batchId)) {
          emittedSentBatches.add(curr.batchId);
          rawEntries.push(makeSentGroupEntry(curr.batchId, batchItems));
        }
        continue;
      }
    }

    if (curr.sourceType === 'file' && curr.direction === 'received' && curr.deviceId) {
      const cluster: TransferItem[] = [curr];
      let prevTs = safeTimeMs(curr.timestamp);
      let j = i + 1;
      while (j < items.length) {
        const next = items[j];
        if (
          !next ||
          next.sourceType !== 'file' ||
          next.direction !== 'received' ||
          next.deviceId !== curr.deviceId
        ) {
          break;
        }
        const nextTs = safeTimeMs(next.timestamp);
        if (Math.abs(prevTs - nextTs) > windowMs) break;
        cluster.push(next);
        prevTs = nextTs;
        j += 1;
      }

      if (cluster.length >= 2) {
        const oldest = cluster[cluster.length - 1] ?? curr;
        const id = `rgrp:${oldest.sourceId}`;
        rawEntries.push({
          type: 'group',
          key: id,
          id,
          direction: 'received',
          timestamp: curr.timestamp,
          deviceId: curr.deviceId,
          deviceName: curr.deviceName,
          totalSize: cluster.reduce((acc, f) => acc + (f.size ?? 0), 0),
          items: cluster,
          pct: 100,
          activeCount: 0,
          waitingCount: 0,
          doneCount: cluster.length,
          cancelledCount: 0,
          failedCount: 0,
        });
        i = j - 1;
        continue;
      }
    }

    rawEntries.push({
      type: 'item',
      key: curr.id,
      timestamp: curr.timestamp,
      item: curr,
    });
  }

  return rawEntries;
}

/** Combine type filter, device filter, and substring search over filename / text. */
export function filterActivityFeed(
  items: TransferItem[],
  filters: ActivityFeedFilters
): TransferItem[] {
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

/** Collect connected devices plus any offline devices seen in session connections or transfer items. */
export function collectFeedDevices(
  items: TransferItem[],
  connectedDevices: ConnectedDevice[],
  seenDevices: ReadonlyArray<Pick<ConnectedDevice, 'id' | 'name' | 'clientType'>> = [],
  removedDeviceIds?: ReadonlySet<string>
): FeedDeviceOption[] {
  const map = new Map<string, FeedDeviceOption>();
  for (const d of connectedDevices) {
    map.set(d.id, { id: d.id, name: d.name, online: true, clientType: d.clientType });
  }
  for (const d of seenDevices) {
    if (removedDeviceIds?.has(d.id)) continue;
    if (!map.has(d.id)) {
      map.set(d.id, {
        id: d.id,
        name: d.name || 'Device',
        online: false,
        clientType: d.clientType,
      });
    }
  }
  for (const item of items) {
    if (!item.deviceId || item.deviceId === 'all' || item.deviceId === 'mac') continue;
    if (removedDeviceIds?.has(item.deviceId)) continue;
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

/** Memoized feed selector merging controller collections, active filters, and group cards. */
export function useActivityFeed(params: {
  files: ReceivedFile[];
  messages: SharedMessage[];
  pushes: OutgoingPush[];
  uploads: UploadProgress[];
  devices: ConnectedDevice[];
  seenDevices?: ReadonlyArray<Pick<ConnectedDevice, 'id' | 'name' | 'clientType'>>;
  removedDeviceIds?: ReadonlySet<string>;
  filters: ActivityFeedFilters;
}): {
  items: TransferItem[];
  filteredItems: TransferItem[];
  entries: TransferFeedEntry[];
  feedDevices: FeedDeviceOption[];
} {
  const { files, messages, pushes, uploads, devices, seenDevices, removedDeviceIds, filters } =
    params;

  const items = useMemo(
    () => buildActivityFeed({ files, messages, pushes, uploads, devices }),
    [files, messages, pushes, uploads, devices]
  );

  const feedDevices = useMemo(
    () => collectFeedDevices(items, devices, seenDevices, removedDeviceIds),
    [items, devices, seenDevices, removedDeviceIds]
  );

  const filteredItems = useMemo(() => filterActivityFeed(items, filters), [items, filters]);
  const entries = useMemo(() => groupTransferEntries(filteredItems), [filteredItems]);

  return { items, filteredItems, entries, feedDevices };
}

export const useTransferFeed = useActivityFeed;
