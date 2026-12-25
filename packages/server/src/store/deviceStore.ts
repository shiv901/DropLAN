/**
 * Device Registry
 * Tracks connected phone clients by stable device ID.
 * Supports multiple concurrent sockets/tabs per device ID.
 */

import { randomUUID } from 'crypto';
import type { ConnectedDevice } from '@droplan/types';

export type { ConnectedDevice };

interface DeviceEntry extends ConnectedDevice {
  socketIds: Set<string>;
}

const devices = new Map<string, DeviceEntry>();

export function inferDeviceName(ua: string | undefined): string {
  if (!ua) return 'Device';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows PC';
  return 'Device';
}

export function inferBrowserName(ua: string | undefined): string | null {
  if (!ua) return null;
  if (/Edg\//i.test(ua) || /EdgiOS\//i.test(ua) || /EdgA\//i.test(ua)) return 'Edge';
  if (/CriOS\//i.test(ua) || (/Chrome\//i.test(ua) && !/Chromium\//i.test(ua))) return 'Chrome';
  if (/FxiOS\//i.test(ua) || /Firefox\//i.test(ua)) return 'Firefox';
  if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua) && !/CriOS\//i.test(ua)) return 'Safari';
  return null;
}

export function inferDetailedDeviceName(ua: string | undefined): string {
  const device = inferDeviceName(ua);
  const browser = inferBrowserName(ua);
  return browser ? `${device}, ${browser}` : device;
}

function toPublicDevice(entry: DeviceEntry): ConnectedDevice {
  return {
    id: entry.id,
    socketId: entry.socketId,
    connectedAt: entry.connectedAt,
    name: entry.name,
  };
}

/** Add or update a connected device socket. Returns the device ID used. */
export function registerDevice(socketId: string, userAgent?: string, existingId?: string): string {
  const id = existingId ?? randomUUID();
  const existing = devices.get(id);
  const name = inferDeviceName(userAgent);
  if (existing) {
    existing.socketIds.add(socketId);
    existing.socketId = socketId;
    existing.name = name;
    return id;
  }

  devices.set(id, {
    id,
    socketId,
    connectedAt: new Date().toISOString(),
    name,
    socketIds: new Set([socketId]),
  });
  return id;
}

/** Remove socketId from its device; deletes the device only when no sockets remain */
export function removeDeviceBySocket(socketId: string): void {
  for (const [id, dev] of devices) {
    if (dev.socketIds.has(socketId)) {
      dev.socketIds.delete(socketId);
      if (dev.socketIds.size === 0) {
        devices.delete(id);
      } else if (dev.socketId === socketId) {
        const next = dev.socketIds.values().next().value;
        if (next) dev.socketId = next;
      }
      return;
    }
  }
}

export function getDevice(id: string): ConnectedDevice | undefined {
  const entry = devices.get(id);
  return entry ? toPublicDevice(entry) : undefined;
}

export function getDeviceSockets(id: string): string[] {
  const entry = devices.get(id);
  return entry ? Array.from(entry.socketIds) : [];
}

export function listDevices(): ConnectedDevice[] {
  return Array.from(devices.values()).map(toPublicDevice);
}

export function getDeviceCount(): number {
  return devices.size;
}
