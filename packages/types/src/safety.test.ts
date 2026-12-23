import { describe, expect, it } from 'vitest';
import {
  DANGEROUS_FILE_EXTENSIONS,
  MAX_FILENAME_BYTES,
  classifyDangerousFile,
  isDangerousFileType,
  sanitizeFileName,
} from './safety';

describe('Filename Sanitizer & Dangerous File Classifier', () => {
  describe('sanitizeFileName', () => {
    it('strips control chars, bidi overrides/isolates, leading dots, trailing dots/spaces, and path separators', () => {
      expect(sanitizeFileName('name\u202Eexe.pdf', 'fallback')).toBe('nameexe.pdf');
      expect(sanitizeFileName('a\u2066b\u2069c\u0007\u007Fd.txt', 'fallback')).toBe('abcd.txt');
      expect(sanitizeFileName('...secret-env', 'fallback')).toBe('secret-env');
      expect(sanitizeFileName('.DS_Store', 'fallback')).toBe('DS_Store');
      expect(sanitizeFileName('report.pdf . . ', 'fallback')).toBe('report.pdf');
      expect(sanitizeFileName('../../evil/path\\name.txt', 'fallback')).toBe(
        '_.._evil_path_name.txt'
      );
      expect(sanitizeFileName('.', 'fallback-id')).toBe('fallback-id');
      expect(sanitizeFileName('..', 'fallback-id')).toBe('fallback-id');
      expect(sanitizeFileName(' . . ', 'fallback-id')).toBe('fallback-id');
    });

    it('normalizes filenames to NFC', () => {
      const decomposed = 'cafe\u0301.txt';
      const sanitized = sanitizeFileName(decomposed, 'fallback');
      expect(sanitized).toBe('caf\u00e9.txt');
      expect(sanitized).toBe(sanitized.normalize('NFC'));
    });

    it('caps total length at 255 UTF-8 bytes while preserving extension and multi-byte boundaries', () => {
      const longAscii = `${'a'.repeat(300)}.tar.gz`;
      const resAscii = sanitizeFileName(longAscii, 'fallback');
      expect(Buffer.byteLength(resAscii, 'utf8')).toBeLessThanOrEqual(MAX_FILENAME_BYTES);
      expect(resAscii.endsWith('.gz')).toBe(true);

      const longUtf8 = `${'é'.repeat(160)}.pdf`; // each é = 2 bytes -> >320 bytes
      const resUtf8 = sanitizeFileName(longUtf8, 'fallback');
      expect(Buffer.byteLength(resUtf8, 'utf8')).toBeLessThanOrEqual(MAX_FILENAME_BYTES);
      expect(resUtf8.endsWith('.pdf')).toBe(true);
      expect(() => decodeURIComponent(encodeURIComponent(resUtf8))).not.toThrow();
    });
  });

  describe('isDangerousFileType & classifyDangerousFile', () => {
    const dangerousCases: Array<[string, boolean]> = [
      ['installer.APP', true],
      ['file.pdf.app', true],
      ['report.pdf .command', true],
      ['name\u202Eexe.pdf', true],
      ['script.sh...', true],
      ['run.bat . ', true],
      ['launch.command', true],
      ['helper.tool', true],
      ['sess.terminal', true],
      ['macro.scpt', true],
      ['bundle.scptd', true],
      ['auto.workflow', true],
      ['step.action', true],
      ['update.pkg', true],
      ['suite.mpkg', true],
      ['disk.dmg', true],
      ['app.jar', true],
      ['init.zsh', true],
      ['init.bash', true],
      ['init.csh', true],
      ['tool.py', true],
      ['tool.rb', true],
      ['tool.pl', true],
      ['tool.php', true],
      ['win.wsf', true],
      ['win.vbs', true],
      ['win.cmd', true],
      ['win.exe', true],
      ['win.msi', true],
      ['win.scr', true],
      ['win.ps1', true],
      ['win.lnk', true],
      ['link.url', true],
      ['bookmark.webloc', true],
      ['bookmark.inetloc', true],
      ['alias.fileloc', true],
      ['settings.prefPane', true],
      ['screen.saver', true],
      ['ext.plugin', true],
      ['driver.kext', true],
      ['service.xpc', true],
      ['extension.appex', true],
      ['bg.service', true],
      // Amendment #13 extensions
      ['page.html', true],
      ['page.HTM', true],
      ['doc.xhtml', true],
      ['vector.svg', true],
      ['app.hta', true],
      ['archive.mht', true],
      ['archive.mhtml', true],
      ['launch.jnlp', true],
      ['sheet.docm', true],
      ['sheet.xlsm', true],
      ['deck.pptm', true],
      ['macro.xlam', true],
      ['tmpl.dotm', true],
      // Safe non-executable files
      ['document.pdf', false],
      ['photo.jpg', false],
      ['archive.zip', false],
      ['readme.txt', false],
      ['spreadsheet.xlsx', false],
      ['noextension', false],
    ];

    it.each(dangerousCases)('%s -> dangerous=%s', (filename, expected) => {
      expect(isDangerousFileType(filename)).toBe(expected);
    });

    it('exposes all required dangerous extensions and reports bidi reason', () => {
      expect(DANGEROUS_FILE_EXTENSIONS.has('app')).toBe(true);
      expect(DANGEROUS_FILE_EXTENSIONS.has('html')).toBe(true);
      expect(DANGEROUS_FILE_EXTENSIONS.has('docm')).toBe(true);
      const bidiRes = classifyDangerousFile('name\u202Eexe.pdf');
      expect(bidiRes).toEqual({ dangerous: true, reason: 'bidi_or_control' });
    });
  });
});
