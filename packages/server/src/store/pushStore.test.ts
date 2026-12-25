import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  clearPushOffers,
  createPushOffer,
  getPushOffer,
  listActivePushes,
  MAX_PUSH_OFFERS,
} from './pushStore.js';

describe('pushStore bounds', () => {
  const dirs: string[] = [];

  afterEach(() => {
    clearPushOffers();
    while (dirs.length > 0) {
      const d = dirs.pop();
      if (d) rmSync(d, { recursive: true, force: true });
    }
  });

  it('caps active offers at MAX_PUSH_OFFERS (500) and evicts oldest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-push-cap-'));
    dirs.push(dir);
    const file = join(dir, 'sample.txt');
    writeFileSync(file, 'hello');

    const first = createPushOffer({ filePath: file });
    for (let i = 0; i < MAX_PUSH_OFFERS; i++) {
      createPushOffer({ filePath: file });
    }
    expect(getPushOffer(first.token)).toBeUndefined();
    expect(listActivePushes().length).toBeLessThanOrEqual(MAX_PUSH_OFFERS);
  });
});
