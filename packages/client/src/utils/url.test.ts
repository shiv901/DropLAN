import { describe, expect, it } from 'vitest';
import { findValidHttpUrls, isValidHttpUrl, splitTextForUrls } from './url';
import { formatDaySeparator, formatEta } from './time';
import { resolveTargetDeviceId } from './targetResolver';
import type { ConnectedDevice } from '@droplan/types';

describe('url & time & targetResolver helpers', () => {
  it('validates http/https URLs and ignores non-http schemes', () => {
    expect(isValidHttpUrl('https://maps.app.goo.gl/x9K2')).toBe(true);
    expect(isValidHttpUrl('http://192.168.1.5:3000/test')).toBe(true);
    expect(isValidHttpUrl('file:///etc/passwd')).toBe(false);
    expect(isValidHttpUrl('javascript:alert(1)')).toBe(false);
    expect(findValidHttpUrls('Check https://example.com/a, then javascript:x')).toEqual([
      'https://example.com/a',
    ]);
    expect(splitTextForUrls('Visit https://example.com now')).toEqual([
      { text: 'Visit ', isUrl: false },
      { text: 'https://example.com', isUrl: true },
      { text: ' now', isUrl: false },
    ]);
  });

  it('formats day separators (TODAY, YESTERDAY, older date) and ETA', () => {
    const ref = new Date(2026, 11, 21, 14, 0, 0);
    expect(formatDaySeparator(new Date(2026, 11, 21, 9, 0, 0).toISOString(), ref)).toBe('TODAY');
    expect(formatDaySeparator(new Date(2026, 11, 20, 23, 0, 0).toISOString(), ref)).toBe(
      'YESTERDAY'
    );
    expect(formatDaySeparator(new Date(2026, 11, 15, 10, 0, 0).toISOString(), ref)).not.toBe(
      'TODAY'
    );
    expect(formatEta(4)).toBe('4s left');
    expect(formatEta(125)).toBe('2m 5s left');
  });

  it('resolves composer target for 0, 1, and multiple devices', () => {
    const d1: ConnectedDevice = {
      id: 'd1',
      socketId: 's1',
      name: 'iPhone',
      connectedAt: '2026-01-01T00:00:00.000Z',
    };
    const d2: ConnectedDevice = {
      id: 'd2',
      socketId: 's2',
      name: 'Pixel',
      connectedAt: '2026-01-01T00:01:00.000Z',
    };
    expect(resolveTargetDeviceId([], 'd1')).toBe('');
    expect(resolveTargetDeviceId([d1], 'all')).toBe('d1');
    expect(resolveTargetDeviceId([d1, d2], 'd2')).toBe('d2');
    expect(resolveTargetDeviceId([d1, d2], 'offline-id')).toBe('all');
  });
});
