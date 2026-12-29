import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  consumeMainPathGrant,
  issueMainPathGrants,
  MAIN_PATH_GRANT_TTL_MS,
  resetMainPathGrantsForTests,
} from './pathGrants';

describe('Main-process path grants', () => {
  const dirs: string[] = [];

  afterEach(() => {
    resetMainPathGrantsForTests();
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('issues single-use opaque grants for regular files and rejects folders/missing paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-pg-'));
    dirs.push(dir);
    const filePath = join(dir, 'photo.jpg');
    const folderPath = join(dir, 'sub');
    mkdirSync(folderPath);
    writeFileSync(filePath, 'hello-image');

    const { validFiles, rejectedNames } = issueMainPathGrants([
      filePath,
      folderPath,
      join(dir, 'missing.txt'),
    ]);

    expect(rejectedNames).toEqual(['sub', 'missing.txt']);
    expect(validFiles).toHaveLength(1);
    expect(validFiles[0]?.grantId).toMatch(/^mp_/);
    expect(validFiles[0]?.name).toBe('photo.jpg');
    expect(validFiles[0]?.size).toBe(11);

    const consumed = consumeMainPathGrant(validFiles[0]!.grantId);
    expect(consumed).toContain('photo.jpg');

    // Single-use: second consume fails
    expect(() => consumeMainPathGrant(validFiles[0]!.grantId)).toThrow(/expired or already used/i);
  });

  it('rejects expired grants, forged IDs, and symlinked non-regular targets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-pg-exp-'));
    dirs.push(dir);
    const filePath = join(dir, 'note.txt');
    const subDir = join(dir, 'subdir');
    mkdirSync(subDir);
    writeFileSync(filePath, 'abc');
    const dirLink = join(dir, 'link-to-dir');
    symlinkSync(subDir, dirLink);

    const t0 = 1_700_000_000_000;
    const issued = issueMainPathGrants([filePath, dirLink], t0);
    expect(issued.validFiles).toHaveLength(1);
    expect(issued.rejectedNames).toEqual(['link-to-dir']);

    expect(() => consumeMainPathGrant('raw:/etc/passwd', t0)).toThrow(/Invalid file grant/i);
    expect(() =>
      consumeMainPathGrant(issued.validFiles[0]!.grantId, t0 + MAIN_PATH_GRANT_TTL_MS + 1)
    ).toThrow(/expired/i);
  });
});
