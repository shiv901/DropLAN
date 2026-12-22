import type { ConnectedDevice } from '@droplan/types';

/**
 * Resolve target device ID given connected devices and remembered session target:
 * - 0 devices -> ''
 * - 1 device  -> that single device's id
 * - >1 devices -> remembered target if still connected or 'all', defaulting to 'all'
 */
export function resolveTargetDeviceId(
  devices: ConnectedDevice[],
  rememberedTargetId: string
): string {
  if (devices.length === 0) return '';
  if (devices.length === 1 && devices[0]) return devices[0].id;
  if (rememberedTargetId === 'all' || devices.some((d) => d.id === rememberedTargetId)) {
    return rememberedTargetId;
  }
  return 'all';
}

export function resolveTargetDeviceLabel(
  devices: ConnectedDevice[],
  targetDeviceId: string
): string {
  if (devices.length === 0) return 'No phones';
  if (targetDeviceId === 'all') return 'All devices';
  return devices.find((d) => d.id === targetDeviceId)?.name ?? 'All devices';
}

/** Return connected devices eligible for "Send to…", excluding the original sender if attributed. */
export function getSendCandidates(
  devices: ConnectedDevice[],
  senderDeviceId?: string
): ConnectedDevice[] {
  if (!senderDeviceId) return devices;
  return devices.filter((d) => d.id !== senderDeviceId);
}
