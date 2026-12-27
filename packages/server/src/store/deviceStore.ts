/**
 * Device Registry
 * Tracks connected browser and paired Android clients by distinct device IDs.
 * Never merges a browser session and an Android app on the same phone by IP or name.
 */

import { randomUUID } from 'crypto';
import type { ClientTransportType, ConnectedDevice } from '@droplan/types';

export type { ConnectedDevice };

interface DeviceEntry extends ConnectedDevice {
  clientType: ClientTransportType;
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
    clientType: entry.clientType,
  };
}

export interface RegisterDeviceOptions {
  clientType?: ClientTransportType;
  displayName?: string;
}

/** Add or update a connected device socket. Returns the device ID used. */
export function registerDevice(
  socketId: string,
  userAgent?: string,
  existingId?: string,
  options?: RegisterDeviceOptions
): string {
  const clientType: ClientTransportType = options?.clientType ?? 'browser';
  const id = existingId ?? randomUUID();
  const existing = devices.get(id);
  const cleanCustomName = options?.displayName?.trim().slice(0, 80);
  const name = cleanCustomName || inferDeviceName(userAgent);

  if (existing && existing.clientType === clientType) {
    existing.socketIds.add(socketId);
    existing.socketId = socketId;
    existing.name = name;
    return id;
  }

  // Never collide IDs across distinct transports
  const finalId =
    existing && existing.clientType !== clientType ? `${clientType}-${randomUUID()}` : id;

  devices.set(finalId, {
    id: finalId,
    socketId,
    connectedAt: new Date().toISOString(),
    name,
    clientType,
    socketIds: new Set([socketId]),
  });
  return finalId;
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
