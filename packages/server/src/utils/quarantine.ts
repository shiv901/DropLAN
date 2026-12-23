import { execFile } from 'child_process';
import { logger } from '../logger.js';

export type ExecFileFn = (
  file: string,
  args: string[],
  callback: (err: Error | null) => void
) => void;

/** Format macOS `com.apple.quarantine` xattr string (`0081;<hexTs>;DropLAN;`). */
export function formatQuarantineValue(nowMs = Date.now()): string {
  const hexSec = Math.max(0, Math.floor(nowMs / 1000)).toString(16);
  return `0081;${hexSec};DropLAN;`;
}

/**
 * Apply `com.apple.quarantine` extended attribute to received files on macOS.
 * Non-fatal on failure; strict no-op on non-darwin platforms. Never passes a shell.
 */
export async function applyMacQuarantine(
  filePath: string,
  options?: {
    platform?: NodeJS.Platform;
    nowMs?: number;
    execFileFn?: ExecFileFn;
  }
): Promise<boolean> {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'darwin') {
    return false;
  }

  const execImpl: ExecFileFn =
    options?.execFileFn ?? ((file, args, cb) => execFile(file, args, (err) => cb(err)));
  const value = formatQuarantineValue(options?.nowMs);

  return new Promise<boolean>((resolve) => {
    try {
      execImpl('xattr', ['-w', 'com.apple.quarantine', value, filePath], (err) => {
        if (err) {
          logger.warn(`Failed to set quarantine xattr on ${filePath}: ${err.message}`);
          resolve(false);
          return;
        }
        resolve(true);
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`Failed to invoke xattr for ${filePath}: ${msg}`);
      resolve(false);
    }
  });
}
