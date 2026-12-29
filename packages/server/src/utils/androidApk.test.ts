import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveAndroidApkInfo } from './androidApk.js';

describe('resolveAndroidApkInfo', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('resolves staged server assets APK and ignores symlinks or non-apk files', () => {
    const root = mkdtempSync(join(tmpdir(), 'droplan-apk-res-'));
    dirs.push(root);

    const serverDir = join(root, 'server');
    const assetsDir = join(serverDir, 'assets');
    mkdirSync(assetsDir, { recursive: true });

    const targetApk = join(root, 'real.apk');
    writeFileSync(targetApk, 'PK\x03\x04dummyapk');
    const linkApk = join(assetsDir, 'droplan-android.apk');
    symlinkSync(targetApk, linkApk);

    // Symlink in assets/ must be rejected
    expect(
      resolveAndroidApkInfo({
        serverDir,
        env: {},
        tempDir: join(root, 'missing-tmp'),
        version: '0.16.1',
      })
    ).toBeNull();

    // Non-.apk explicit file must be rejected
    const txtPath = join(root, 'not-an-apk.txt');
    writeFileSync(txtPath, 'hello');
    expect(
      resolveAndroidApkInfo({
        serverDir,
        env: { DROPLAN_ANDROID_APK_PATH: txtPath },
        tempDir: join(root, 'missing-tmp'),
      })
    ).toBeNull();

    // Regular file in assets/ resolves with clean filename & size
    rmSync(linkApk);
    writeFileSync(linkApk, 'PK\x03\x04valid-release-apk');
    const info = resolveAndroidApkInfo({
      serverDir,
      env: {},
      tempDir: join(root, 'missing-tmp'),
      version: '0.16.1',
    });
    expect(info).not.toBeNull();
    expect(info?.filename).toBe('DropLAN-0.16.1.apk');
    expect(info?.size).toBeGreaterThan(0);
  });

  it('falls back to local Gradle release output in tempDir when assets APK is absent', () => {
    const root = mkdtempSync(join(tmpdir(), 'droplan-apk-tmp-'));
    dirs.push(root);

    const releaseDir = join(root, 'droplan-android-build', 'app', 'outputs', 'apk', 'release');
    mkdirSync(releaseDir, { recursive: true });
    const apk = join(releaseDir, 'app-release.apk');
    writeFileSync(apk, 'PK\x03\x04gradle-apk');

    const info = resolveAndroidApkInfo({
      serverDir: join(root, 'no-assets'),
      env: {},
      tempDir: root,
      version: '0.16.1',
    });
    expect(info?.path).toContain('app-release.apk');
    expect(info?.size).toBe('PK\x03\x04gradle-apk'.length);
  });
});
