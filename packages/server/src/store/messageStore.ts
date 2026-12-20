import { randomUUID } from 'crypto';
import type { SharedMessage } from '@droplan/types';

export const MAX_MESSAGE_BYTES = 64 * 1024;
export const MAX_MESSAGE_HISTORY = 100;
const messages: SharedMessage[] = [];

/** Validate text payload (non-empty, <= 64 KB UTF-8) */
export function validateMessageText(
  raw: unknown
): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Message text must be a string' };
  }
  if (raw.trim().length === 0) {
    return { ok: false, error: 'Message cannot be empty' };
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_MESSAGE_BYTES) {
    return { ok: false, error: 'Message exceeds 64 KB limit' };
  }
  return { ok: true, text: raw };
}

export function findMessageById(id: string): SharedMessage | undefined {
  return messages.find((m) => m.id === id);
}

/** Add message (deduplicating by id) and keep bounded session history */
export function addMessage(params: {
  id?: string;
  text: string;
  sender: 'mac' | 'phone';
  deviceId: string;
  deviceName: string;
  targetDeviceId: string;
}): { message: SharedMessage; duplicate: boolean } {
  if (params.id) {
    const existing = findMessageById(params.id);
    if (existing) {
      return { message: existing, duplicate: true };
    }
  }

  const msg: SharedMessage = {
    id: params.id ?? randomUUID(),
    text: params.text,
    sender: params.sender,
    deviceId: params.deviceId,
    deviceName: params.deviceName,
    targetDeviceId: params.targetDeviceId,
    createdAt: new Date().toISOString(),
  };

  messages.unshift(msg);
  if (messages.length > MAX_MESSAGE_HISTORY) {
    messages.length = MAX_MESSAGE_HISTORY;
  }
  return { message: msg, duplicate: false };
}

export function listMessagesForMac(): SharedMessage[] {
  return [...messages];
}

export function listMessagesForDevice(deviceId: string | undefined): SharedMessage[] {
  if (!deviceId) return [];
  return messages.filter(
    (m) =>
      (m.sender === 'phone' && m.deviceId === deviceId) ||
      (m.sender === 'mac' && (m.targetDeviceId === 'all' || m.targetDeviceId === deviceId))
  );
}

export function clearMessages(): void {
  messages.length = 0;
}
