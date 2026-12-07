import { describe, expect, it } from 'vitest';
import App, { formatSpeed, updateSpeedTracker, type SpeedTracker } from './App';

describe('React App component', () => {
  it('should be a valid React function component', () => {
    expect(typeof App).toBe('function');
    expect(App.name).toBe('App');
  });

  it('never formats speed in raw bytes/s and formats >= 1 KB/s cleanly', () => {
    expect(formatSpeed(undefined)).toBe('');
    expect(formatSpeed(0)).toBe('');
    expect(formatSpeed(512)).toBe('');
    expect(formatSpeed(1023)).toBe('');
    expect(formatSpeed(1024)).toBe('1 KB/s');
    expect(formatSpeed(5 * 1024 * 1024)).toBe('5 MB/s');
  });

  it('smooths speed over a 4s rolling window and resets if bytes regress', () => {
    const tracker: SpeedTracker = { samples: [], emaSpeed: 0, lastUiAt: 0 };

    expect(updateSpeedTracker(tracker, 1024 * 1024, 1000)).toBe(0);
    // Under 0.8s window shouldn't emit noisy spike
    expect(updateSpeedTracker(tracker, 2 * 1024 * 1024, 1300)).toBe(0);

    // After >= 1s, computes average over window
    const s1 = updateSpeedTracker(tracker, 11 * 1024 * 1024, 2000);
    expect(s1).toBeCloseTo(10 * 1024 * 1024, -3);

    // After >4s, old samples drop out of the sliding window
    const s2 = updateSpeedTracker(tracker, 21 * 1024 * 1024, 6500);
    expect(s2).toBeGreaterThan(2 * 1024 * 1024);

    // Byte regression (retry/reset) clears stale samples
    const s3 = updateSpeedTracker(tracker, 0, 7000);
    expect(s3).toBe(0);
    expect(tracker.samples).toHaveLength(1);
  });
});
