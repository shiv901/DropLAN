import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  consumeServerPushGrant,
  issueServerPushGrants,
  resetServerPushGrantsForTests,
  SERVER_PUSH_GRANT_TTL_MS,
} from './pushGrants.js';

describe('Server push grants', () => {
  const dirs: string[] = [];

  afterEach(() => {
    resetServerPushGrantsForTests();
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('mints single-use opaque pg_ grants and rejects replay or expiry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-spg-'));
    dirs.push(dir);
    const f1 = join(dir, 'a.txt');
    writeFileSync(f1, 'alpha');

    const t0 = 1_700_000_000_000;
    const grants = issueServerPushGrants([f1], t0);
    expect(grants).toHaveLength(1);
    expect(grants[0]?.grantId).toMatch(/^pg_/);

    const first = grants[0];
    expect(first).toBeDefined();
    if (!first) throw new Error('expected first grant');
    expect(consumeServerPushGrant(first.grantId, t0 + 1000)).toContain('a.txt');
    expect(() => consumeServerPushGrant(first.grantId, t0 + 1000)).toThrow(
      /invalid or expired push grant/i
    );

    const expGrants = issueServerPushGrants([f1], t0);
    const expFirst = expGrants[0];
    if (!expFirst) throw new Error('expected expiry grant');
    expect(() =>
      consumeServerPushGrant(expFirst.grantId, t0 + SERVER_PUSH_GRANT_TTL_MS + 1)
    ).toThrow(/expired/i);
  });

  it('rejects directories without issuing partial grants', () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-spg-dir-'));
    dirs.push(dir);
    const f1 = join(dir, 'a.txt');
    const sub = join(dir, 'sub');
    writeFileSync(f1, 'a');
    mkdirSync(sub);

    expect(() => issueServerPushGrants([f1, sub])).toThrow(/Not a regular file/i);
  });
});
