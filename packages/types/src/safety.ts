/**
 * Shared filename sanitization and dangerous-file classification helpers.
 * Used across server upload/store routes and Electron main-process open guards.
 */

export const MAX_FILENAME_BYTES = 255;

/** Unicode bidirectional overrides/isolates + ASCII control character ranges. */
const BIDI_AND_CONTROL_RE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Extensions that can execute code, run scripts, mount volumes, or trigger macros
 * when launched with the OS default handler (`shell.openPath`).
 */
export const DANGEROUS_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  'app',
  'command',
  'tool',
  'terminal',
  'scpt',
  'scptd',
  'workflow',
  'action',
  'pkg',
  'mpkg',
  'dmg',
  'jar',
  'sh',
  'zsh',
  'bash',
  'csh',
  'py',
  'rb',
  'pl',
  'php',
  'wsf',
  'vbs',
  'bat',
  'cmd',
  'exe',
  'msi',
  'scr',
  'ps1',
  'lnk',
  'url',
  'webloc',
  'inetloc',
  'fileloc',
  'prefpane',
  'saver',
  'plugin',
  'kext',
  'xpc',
  'appex',
  'service',
  // Script / macro-capable document and web formats
  'html',
  'htm',
  'xhtml',
  'svg',
  'hta',
  'mht',
  'mhtml',
  'jnlp',
  'docm',
  'xlsm',
  'pptm',
  'xlam',
  'dotm',
]);

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // Surrogate pair encodes a 4-byte UTF-8 sequence
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function truncateToUtf8Bytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  let out = '';
  let bytes = 0;
  for (const ch of value) {
    const chBytes = utf8ByteLength(ch);
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

function stripLeadingDotsAndTrailingDotsSpaces(name: string): string {
  let current = name.trim();
  let previous = '';
  while (current !== previous) {
    previous = current;
    current = current
      .replace(/^\.+/, '')
      .replace(/[.\s]+$/, '')
      .trim();
  }
  return current;
}

/**
 * Sanitize an incoming filename:
 * 1. Normalize to Unicode NFC
 * 2. Strip ASCII control characters & bidi overrides/isolates (U+202A–U+202E, U+2066–U+2069)
 * 3. Replace `/` and `\` path separators with `_`
 * 4. Strip leading dots (no hidden files) and trailing dots/spaces, rejecting `.` and `..`
 * 5. Cap at 255 UTF-8 bytes while preserving file extension
 */
export function sanitizeFileName(rawName: string, fallbackName = 'file'): string {
  const nfc = String(rawName ?? '').normalize('NFC');
  const stripped = nfc.replace(BIDI_AND_CONTROL_RE, '').replace(/[/\\]/g, '_');
  let clean = stripLeadingDotsAndTrailingDotsSpaces(stripped);

  if (!clean || clean === '.' || clean === '..') {
    return fallbackName;
  }

  if (utf8ByteLength(clean) > MAX_FILENAME_BYTES) {
    const lastDot = clean.lastIndexOf('.');
    if (lastDot > 0 && lastDot < clean.length - 1) {
      const ext = clean.slice(lastDot);
      const extBytes = utf8ByteLength(ext);
      if (extBytes < MAX_FILENAME_BYTES) {
        const stemBudget = MAX_FILENAME_BYTES - extBytes;
        const truncatedStem = stripLeadingDotsAndTrailingDotsSpaces(
          truncateToUtf8Bytes(clean.slice(0, lastDot), stemBudget)
        );
        clean = truncatedStem
          ? `${truncatedStem}${ext}`
          : truncateToUtf8Bytes(clean, MAX_FILENAME_BYTES);
      } else {
        clean = truncateToUtf8Bytes(clean, MAX_FILENAME_BYTES);
      }
    } else {
      clean = truncateToUtf8Bytes(clean, MAX_FILENAME_BYTES);
    }
    clean = stripLeadingDotsAndTrailingDotsSpaces(clean);
  }

  if (!clean || clean === '.' || clean === '..') {
    return fallbackName;
  }
  return clean;
}

export interface DangerousFileResult {
  dangerous: boolean;
  reason?: 'extension' | 'bidi_or_control';
  extension?: string;
}

/**
 * Inspect a filename for executable/script/macro extensions or bidi/control spoofing.
 * Handles uppercase, trailing dots/spaces, double extensions, and bidi controls.
 */
export function classifyDangerousFile(filename: string): DangerousFileResult {
  const raw = String(filename ?? '');
  if (BIDI_AND_CONTROL_RE.test(raw)) {
    BIDI_AND_CONTROL_RE.lastIndex = 0;
    return { dangerous: true, reason: 'bidi_or_control' };
  }
  BIDI_AND_CONTROL_RE.lastIndex = 0;

  const base = raw.split(/[/\\]/).pop() ?? raw;
  const trimmed = base.normalize('NFC').replace(/[.\s]+$/, '');
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot < 0 || lastDot === trimmed.length - 1) {
    return { dangerous: false };
  }

  const ext = trimmed.slice(lastDot + 1).toLowerCase();
  if (DANGEROUS_FILE_EXTENSIONS.has(ext)) {
    return { dangerous: true, reason: 'extension', extension: ext };
  }

  return { dangerous: false };
}

/** Convenience boolean check mirroring `classifyDangerousFile(filename).dangerous`. */
export function isDangerousFileType(filename: string): boolean {
  return classifyDangerousFile(filename).dangerous;
}
