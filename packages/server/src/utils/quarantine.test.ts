import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { applyMacQuarantine, formatQuarantineValue } from './quarantine.js';

describe('macOS Quarantine Helper', () => {
  it('formats 0081;<hex>;DropLAN; value and runs xattr -w without shell on darwin', async () => {
    const spy = vi.fn((_cmd: string, _args: string[], cb: (err: Error | null) => void) => cb(null));
    const fixedMs = 1_766_500_000_000;
    const expectedHex = Math.floor(fixedMs / 1000).toString(16);

    expect(formatQuarantineValue(fixedMs)).toBe(`0081;${expectedHex};DropLAN;`);

    const ok = await applyMacQuarantine('/tmp/DropLAN/file.pdf', {
      platform: 'darwin',
      nowMs: fixedMs,
      execFileFn: spy,
    });
    expect(ok).toBe(true);
    expect(spy).toHaveBeenCalledWith(
      'xattr',
      ['-w', 'com.apple.quarantine', `0081;${expectedHex};DropLAN;`, '/tmp/DropLAN/file.pdf'],
      expect.any(Function)
    );
  });

  it('is a no-op on non-darwin platforms and non-fatal when xattr errors', async () => {
    const spy = vi.fn();
    expect(await applyMacQuarantine('/tmp/file.pdf', { platform: 'linux', execFileFn: spy })).toBe(
      false
    );
    expect(spy).not.toHaveBeenCalled();

    const failExec = vi.fn((_cmd: string, _args: string[], cb: (err: Error | null) => void) =>
      cb(new Error('Operation not permitted'))
    );
    expect(
      await applyMacQuarantine('/tmp/file.pdf', { platform: 'darwin', execFileFn: failExec })
    ).toBe(false);
  });

  // Real macOS xattr verification (explicit runtime platform check instead of skipping tests)
  if (process.platform === 'darwin') {
    it('writes readable com.apple.quarantine attribute on macOS verified via xattr -p', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'droplan-xattr-test-'));
      const file = join(dir, 'sample.txt');
      writeFileSync(file, 'hello quarantine');
      try {
        const applied = await applyMacQuarantine(file);
        expect(applied).toBe(true);
        const attr = execFileSync('xattr', ['-p', 'com.apple.quarantine', file], {
          encoding: 'utf8',
        }).trim();
        expect(attr).toMatch(/^0081;[0-9a-f]+;DropLAN;$/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
