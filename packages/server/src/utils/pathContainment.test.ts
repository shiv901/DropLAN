import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveContainedRegularFile } from './pathContainment.js';

describe('resolveContainedRegularFile', () => {
  let rootDir: string;
  let outsideDir: string;

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'droplan-contain-root-'));
    outsideDir = mkdtempSync(join(tmpdir(), 'droplan-contain-outside-'));
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  it('accepts regular files inside root and rejects traversal, symlinks, symlinked parents, and sibling prefixes', () => {
    const insideFile = join(rootDir, 'doc.pdf');
    writeFileSync(insideFile, 'ok');
    const outsideFile = join(outsideDir, 'secret.txt');
    writeFileSync(outsideFile, 'secret');

    const ok = resolveContainedRegularFile(rootDir, insideFile);
    expect(ok.ok).toBe(true);

    // Path traversal out of root
    expect(
      resolveContainedRegularFile(
        rootDir,
        join(rootDir, '..', outsideDir.split('/').pop() ?? '', 'secret.txt')
      ).ok
    ).toBe(false);

    // Direct symlink inside root -> outside
    const directLink = join(rootDir, 'link.txt');
    symlinkSync(outsideFile, directLink);
    expect(resolveContainedRegularFile(rootDir, directLink)).toEqual({
      ok: false,
      reason: 'not_regular_file',
    });

    // Symlinked parent folder inside root -> outside
    const linkDir = join(rootDir, 'sub-link');
    symlinkSync(outsideDir, linkDir);
    expect(resolveContainedRegularFile(rootDir, join(linkDir, 'secret.txt'))).toEqual({
      ok: false,
      reason: 'outside_root',
    });

    // Sibling prefix trick (/tmp/root-evil vs /tmp/root)
    const siblingPrefix = `${rootDir}-evil`;
    mkdirSync(siblingPrefix, { recursive: true });
    try {
      const siblingFile = join(siblingPrefix, 'x.txt');
      writeFileSync(siblingFile, 'x');
      expect(resolveContainedRegularFile(rootDir, siblingFile)).toEqual({
        ok: false,
        reason: 'outside_root',
      });
    } finally {
      rmSync(siblingPrefix, { recursive: true, force: true });
    }
  });
});
