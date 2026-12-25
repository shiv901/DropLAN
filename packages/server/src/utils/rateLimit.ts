/**
 * Per-device sliding-window rate limiter for authenticated API abuse prevention.
 * Bounds tracked keys so long-running sessions cannot leak memory.
 */

export const MESSAGE_RATE_LIMIT_MAX = 30;
export const MESSAGE_RATE_LIMIT_WINDOW_MS = 60_000;

export const UPLOAD_INIT_RATE_LIMIT_MAX = 60;
export const UPLOAD_INIT_RATE_LIMIT_WINDOW_MS = 60_000;

const MAX_BUCKET_ENTRIES = 10_000;

export interface SlidingRateLimiter {
  consume: (
    key: string,
    now?: number
  ) => { allowed: true } | { allowed: false; retryAfterSec: number };
  reset: () => void;
}

export function createSlidingRateLimiter(options: {
  maxRequests: number;
  windowMs: number;
  now?: () => number;
}): SlidingRateLimiter {
  const buckets = new Map<string, number[]>();
  const clock = options.now ?? (() => Date.now());

  const pruneOldestIfFull = () => {
    while (buckets.size >= MAX_BUCKET_ENTRIES) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  };

  return {
    consume(key: string, nowOverride?: number) {
      const now = nowOverride ?? clock();
      const cutoff = now - options.windowMs;
      let timestamps = buckets.get(key);
      if (timestamps) {
        while (timestamps.length > 0 && (timestamps[0] ?? 0) <= cutoff) {
          timestamps.shift();
        }
        // Refresh insertion order (LRU)
        buckets.delete(key);
      } else {
        pruneOldestIfFull();
        timestamps = [];
      }

      if (timestamps.length >= options.maxRequests) {
        buckets.set(key, timestamps);
        const oldestActive = timestamps[0] ?? now;
        const retryAfterSec = Math.max(
          1,
          Math.ceil((oldestActive + options.windowMs - now) / 1000)
        );
        return { allowed: false, retryAfterSec };
      }

      timestamps.push(now);
      buckets.set(key, timestamps);
      return { allowed: true };
    },
    reset() {
      buckets.clear();
    },
  };
}
