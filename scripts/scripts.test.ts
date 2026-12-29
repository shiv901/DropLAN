import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  classifyPortOccupants,
  isDropLanProcess,
  parseLsofPids,
  runFreePorts,
} from './free-ports.mjs';
import { getCleanTargets, isSafeCleanTarget, runClean } from './clean.mjs';
import {
  VERSION_PACKAGE_PATHS,
  computeAndroidVersionCode,
  computeNextSemver,
  isMajorOrMinorVersion,
  isValidSemver,
  setWorkspaceVersions,
  shouldAutoRelease,
} from './version-set.mjs';
import { createDevLaunchEnv } from './dev.mjs';
import {
  ALLOWED_ANDROID_TASKS,
  createAndroidGradleEnv,
  parseAdbDevices,
  resolveExpectedApkPath,
} from './android-gradle.mjs';
import { resolveStagedSourceApk, stageAndroidApkForServer } from './stage-android-apk.mjs';
import { getAppVersion } from '../packages/server/src/version.js';

describe('scripts/free-ports.mjs', () => {
  it('parses unique positive PIDs from lsof -Fp output', () => {
    expect(parseLsofPids('p1234\nf12\np5678\np1234\np0\n')).toEqual([1234, 5678]);
    expect(parseLsofPids('')).toEqual([]);
  });

  it('matches only commands containing this checkout path or DropLAN.app (never hardcoded checkout folder names)', () => {
    const customCheckout = '/Users/alice/work/custom-folder';
    expect(isDropLanProcess(`node ${customCheckout}/dist/server/main.js`, customCheckout)).toBe(
      true
    );
    expect(
      isDropLanProcess(
        `${customCheckout}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`,
        customCheckout
      )
    ).toBe(true);
    expect(
      isDropLanProcess('/Applications/DropLAN.app/Contents/MacOS/DropLAN', customCheckout)
    ).toBe(true);
    expect(
      isDropLanProcess(
        'node ../../dist/server/main.js',
        customCheckout,
        customCheckout,
        `${customCheckout}/packages/server`
      )
    ).toBe(true);
    expect(
      isDropLanProcess(
        'python3 -m http.server 3000',
        customCheckout,
        customCheckout,
        customCheckout
      )
    ).toBe(false);
    expect(isDropLanProcess('python3 -m http.server 3000', customCheckout)).toBe(false);
    expect(isDropLanProcess('node /Users/alice/DropLAN/server.js', customCheckout)).toBe(false);
    expect(isDropLanProcess(`node ${customCheckout}-old/dist/server/main.js`, customCheckout)).toBe(
      false
    );
    expect(
      isDropLanProcess(
        'node dist/server/main.js',
        customCheckout,
        customCheckout,
        `${customCheckout}-old/packages/server`
      )
    ).toBe(false);
  });

  it('refuses to kill anything and exits non-zero with port, PID, and command when a foreign process occupies a port', async () => {
    const customCheckout = '/Users/alice/work/custom-folder';
    const signals: Array<[number, string]> = [];
    const errors: string[] = [];

    const res = await runFreePorts([3000, 5173], {
      repoRoot: customCheckout,
      inspectPort: (port: number) =>
        port === 3000 ? [{ port: 3000, pid: 9912, command: 'python3 -m http.server 3000' }] : [],
      signalFn: (pid: number, sig: string) => signals.push([pid, sig]),
      aliveFn: () => true,
      log: () => {},
      error: (msg: string) => errors.push(msg),
    });

    expect(res.ok).toBe(false);
    expect(signals).toEqual([]);
    const combined = errors.join('\n');
    expect(combined).toContain('3000');
    expect(combined).toContain('9912');
    expect(combined).toContain('python3 -m http.server 3000');
  });

  it('uses polite SIGTERM first and only escalates to SIGKILL if PID stays alive past timeout', async () => {
    const customCheckout = '/Users/alice/work/custom-folder';

    const politeSignals: Array<[number, string]> = [];
    let checks = 0;
    const politeRes = await runFreePorts([3000], {
      repoRoot: customCheckout,
      inspectPort: (port: number) =>
        port === 3000
          ? [{ port: 3000, pid: 4401, command: `node ${customCheckout}/dist/server/main.js` }]
          : [],
      signalFn: (pid: number, sig: string) => politeSignals.push([pid, sig]),
      aliveFn: () => {
        checks += 1;
        return checks < 1;
      },
      waitMs: 50,
      log: () => {},
      error: () => {},
    });
    expect(politeRes.ok).toBe(true);
    expect(politeSignals).toEqual([[4401, 'SIGTERM']]);

    const stubbornSignals: Array<[number, string]> = [];
    const stubbornRes = await runFreePorts([3000], {
      repoRoot: customCheckout,
      inspectPort: (port: number) =>
        port === 3000
          ? [{ port: 3000, pid: 4402, command: `node ${customCheckout}/dist/server/main.js` }]
          : [],
      signalFn: (pid: number, sig: string) => stubbornSignals.push([pid, sig]),
      aliveFn: () => true,
      waitMs: 10,
      log: () => {},
      error: () => {},
    });
    expect(stubbornRes.ok).toBe(true);
    expect(stubbornSignals).toEqual([
      [4402, 'SIGTERM'],
      [4402, 'SIGKILL'],
    ]);

    const classified = classifyPortOccupants(
      [
        { port: 3000, pid: 1, command: `node ${customCheckout}/dist/server/main.js` },
        { port: 5173, pid: 2, command: 'vite --port 5173' },
      ],
      customCheckout
    );
    expect(classified.own).toHaveLength(1);
    expect(classified.foreign).toHaveLength(1);
  });
});

describe('scripts/clean.mjs', () => {
  it('never targets node_modules, src, parent traversal, or packages/electron/build icons', () => {
    const root = '/tmp/repo';
    expect(isSafeCleanTarget('dist', root)).toBe(true);
    expect(isSafeCleanTarget('build', root)).toBe(true);
    expect(isSafeCleanTarget('packages/client/dist', root)).toBe(true);
    expect(isSafeCleanTarget('node_modules', root)).toBe(false);
    expect(isSafeCleanTarget('packages/server/node_modules', root)).toBe(false);
    expect(isSafeCleanTarget('packages/client/src', root)).toBe(false);
    expect(isSafeCleanTarget('packages/electron/build', root)).toBe(false);
    expect(isSafeCleanTarget('../escape', root)).toBe(false);
  });

  it('removes build outputs and tsbuildinfo while preserving sources, node_modules, and electron icons', () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-clean-test-'));
    try {
      mkdirSync(join(dir, 'dist/server'), { recursive: true });
      mkdirSync(join(dir, 'packages/types'), { recursive: true });
      mkdirSync(join(dir, 'packages/client/dist'), { recursive: true });
      mkdirSync(join(dir, 'packages/electron/dist/release'), { recursive: true });
      mkdirSync(join(dir, 'packages/electron/build'), { recursive: true });
      mkdirSync(join(dir, 'packages/server/src'), { recursive: true });
      mkdirSync(join(dir, 'node_modules/pkg'), { recursive: true });
      writeFileSync(join(dir, 'dist/server/main.js'), 'x');
      writeFileSync(join(dir, 'packages/types/tsconfig.tsbuildinfo'), '{}');
      writeFileSync(join(dir, 'packages/electron/build/icon.icns'), 'icns');
      writeFileSync(join(dir, 'packages/server/src/main.ts'), 'ts');
      writeFileSync(join(dir, 'node_modules/pkg/index.js'), 'nm');

      expect(getCleanTargets(dir)).toContain('packages/types/tsconfig.tsbuildinfo');

      const removed = runClean(dir);
      expect(removed).toContain('dist');
      expect(removed).toContain('packages/client/dist');
      expect(removed).toContain('packages/electron/dist');
      expect(removed).toContain('packages/types/tsconfig.tsbuildinfo');
      expect(existsSync(join(dir, 'packages/electron/build/icon.icns'))).toBe(true);
      expect(existsSync(join(dir, 'packages/server/src/main.ts'))).toBe(true);
      expect(existsSync(join(dir, 'node_modules/pkg/index.js'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('scripts/version-set.mjs & getAppVersion', () => {
  it('validates semver strings and updates all workspace package.json files together', () => {
    expect(isValidSemver('0.16.1')).toBe(true);
    expect(isValidSemver('1.0.0-beta.1')).toBe(true);
    expect(isValidSemver('v1.0.0')).toBe(false);
    expect(isValidSemver('bad')).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'droplan-ver-test-'));
    try {
      for (const rel of VERSION_PACKAGE_PATHS) {
        const full = join(dir, rel);
        mkdirSync(join(full, '..'), { recursive: true });
        writeFileSync(full, JSON.stringify({ name: rel, version: '0.1.0' }, null, 2));
      }
      const updated = setWorkspaceVersions('0.17.0', dir);
      expect(updated).toEqual(VERSION_PACKAGE_PATHS);
      for (const rel of VERSION_PACKAGE_PATHS) {
        const json = JSON.parse(readFileSync(join(dir, rel), 'utf8')) as { version: string };
        expect(json.version).toBe('0.17.0');
      }

      // Syncs Android build.gradle.kts versionCode/versionName and README badge when present
      mkdirSync(join(dir, 'android/app'), { recursive: true });
      writeFileSync(
        join(dir, 'android/app/build.gradle.kts'),
        '    defaultConfig {\n        versionCode = 1\n        versionName = "0.16.1"\n    }\n'
      );
      writeFileSync(
        join(dir, 'README.md'),
        '![Version](https://img.shields.io/badge/Version-0.16.1-blue)\n'
      );
      const synced = setWorkspaceVersions('0.17.0', dir);
      expect(synced).toContain('android/app/build.gradle.kts');
      expect(synced).toContain('README.md');
      expect(readFileSync(join(dir, 'android/app/build.gradle.kts'), 'utf8')).toContain(
        'versionCode = 1700'
      );
      expect(readFileSync(join(dir, 'android/app/build.gradle.kts'), 'utf8')).toContain(
        'versionName = "0.17.0"'
      );
      expect(readFileSync(join(dir, 'README.md'), 'utf8')).toContain('Version-0.17.0-blue');

      expect(() => setWorkspaceVersions('not-semver', dir)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('computes semver bumps, Android versionCodes, and major/minor auto-release triggers', () => {
    expect(computeNextSemver('0.16.1', 'patch')).toBe('0.16.2');
    expect(computeNextSemver('0.16.1', 'minor')).toBe('0.17.0');
    expect(computeNextSemver('0.16.1', 'major')).toBe('1.0.0');
    expect(computeNextSemver('0.16.1', '2.1.3')).toBe('2.1.3');
    expect(() => computeNextSemver('0.16.1', 'invalid')).toThrow();

    expect(computeAndroidVersionCode('0.16.1')).toBe(1601);
    expect(computeAndroidVersionCode('0.17.0')).toBe(1700);
    expect(computeAndroidVersionCode('1.0.0')).toBe(10000);

    expect(isMajorOrMinorVersion('0.17.0')).toBe(true);
    expect(isMajorOrMinorVersion('1.0.0')).toBe(true);
    expect(isMajorOrMinorVersion('0.16.2')).toBe(false);
    expect(isMajorOrMinorVersion('0.17.0-beta.1')).toBe(false);

    expect(shouldAutoRelease('0.16.1', '0.17.0')).toBe(true);
    expect(shouldAutoRelease('0.17.0', '1.0.0')).toBe(true);
    expect(shouldAutoRelease('0.16.1', '0.16.2')).toBe(false);
    expect(shouldAutoRelease('0.17.0', '0.17.0')).toBe(false);
    expect(shouldAutoRelease('', '0.17.0')).toBe(false);
    expect(shouldAutoRelease('0.17.0', '0.17.0', { releaseExists: false })).toBe(true);
    expect(shouldAutoRelease('0.17.0', '0.17.0', { releaseExists: true })).toBe(false);
    expect(shouldAutoRelease('0.17.0', '0.17.1', { releaseExists: false })).toBe(false);
  });

  it('resolves getAppVersion from DROPLAN_APP_VERSION or package.json matching root version', () => {
    const rootPkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
      version: string;
    };
    const prev = process.env['DROPLAN_APP_VERSION'];
    try {
      delete process.env['DROPLAN_APP_VERSION'];
      expect(getAppVersion()).toBe(rootPkg.version);
      process.env['DROPLAN_APP_VERSION'] = '9.9.9';
      expect(getAppVersion()).toBe('9.9.9');
    } finally {
      if (prev === undefined) delete process.env['DROPLAN_APP_VERSION'];
      else process.env['DROPLAN_APP_VERSION'] = prev;
    }
  });
});

describe('scripts/dev.mjs', () => {
  it('generates a random 32-byte hex DROPLAN_LOCAL_SECRET and sets VITE_DEV_SERVER_URL without side effects', () => {
    const envA = createDevLaunchEnv({ PATH: '/usr/bin' });
    const envB = createDevLaunchEnv({ PATH: '/usr/bin' });
    expect(envA['DROPLAN_LOCAL_SECRET']).toMatch(/^[a-f0-9]{64}$/);
    expect(envB['DROPLAN_LOCAL_SECRET']).toMatch(/^[a-f0-9]{64}$/);
    expect(envA['DROPLAN_LOCAL_SECRET']).not.toBe(envB['DROPLAN_LOCAL_SECRET']);
    expect(envA['VITE_DEV_SERVER_URL']).toBe('http://127.0.0.1:5173');

    const preserved = createDevLaunchEnv({ DROPLAN_LOCAL_SECRET: 'custom-secret' });
    expect(preserved['DROPLAN_LOCAL_SECRET']).toBe('custom-secret');
  });
});

describe('scripts/android-gradle.mjs', () => {
  it('allowlists only expected Android Gradle tasks and parses adb devices', () => {
    expect(Array.from(ALLOWED_ANDROID_TASKS)).toEqual([
      'assembleDebug',
      'assembleRelease',
      'installDebug',
      'installRelease',
      'testDebugUnitTest',
    ]);
    expect(
      parseAdbDevices(
        'List of devices attached\nemulator-5554\tdevice\nabc123\toffline\nR5CX12\tdevice\n'
      )
    ).toEqual(['emulator-5554', 'R5CX12']);
    expect(parseAdbDevices('List of devices attached\n\n')).toEqual([]);
  });

  it('populates default OpenJDK 17 JAVA_HOME and SDK paths when unset', () => {
    const env = createAndroidGradleEnv(
      { PATH: '/usr/bin' },
      (p) => String(p) === '/opt/homebrew/opt/openjdk@17'
    );
    expect(env['JAVA_HOME']).toBe('/opt/homebrew/opt/openjdk@17');
    expect(env['ANDROID_HOME']).toMatch(/Library\/Android\/sdk$/);
    expect(env['ANDROID_SDK_ROOT']).toBe(env['ANDROID_HOME']);

    expect(resolveExpectedApkPath('assembleDebug')).toMatch(/app-debug\.apk$/);
    expect(resolveExpectedApkPath('assembleRelease')).toMatch(/app-release\.apk$/);
    expect(resolveExpectedApkPath('installDebug')).toBeNull();
    expect(resolveExpectedApkPath('installRelease')).toBeNull();
  });
});

describe('scripts/stage-android-apk.mjs', () => {
  it('stages a regular APK into dist/server/assets and ignores symlinks or clears stale bundles', () => {
    const fakeRepo = mkdtempSync(join(tmpdir(), 'droplan-stage-apk-'));
    try {
      const explicitApk = join(fakeRepo, 'signed.apk');
      const notApk = join(fakeRepo, 'notes.txt');
      const linkApk = join(fakeRepo, 'link.apk');
      writeFileSync(explicitApk, 'apk-bytes', 'utf8');
      writeFileSync(notApk, 'text', 'utf8');
      symlinkSync(explicitApk, linkApk);

      // Ignores symlinks and non-.apk paths
      expect(
        resolveStagedSourceApk({
          repoRoot: fakeRepo,
          env: { DROPLAN_ANDROID_APK_PATH: notApk },
        })
      ).toBeNull();
      expect(
        resolveStagedSourceApk({
          repoRoot: fakeRepo,
          env: { DROPLAN_ANDROID_APK_PATH: linkApk },
        })
      ).toBeNull();

      // Stages valid explicit APK cleanly
      const stagedPath = stageAndroidApkForServer({
        repoRoot: fakeRepo,
        env: { DROPLAN_ANDROID_APK_PATH: explicitApk },
      });
      expect(stagedPath).toBe(join(fakeRepo, 'dist', 'server', 'assets', 'droplan-android.apk'));
      if (!stagedPath) {
        throw new Error('Expected stagedPath to be returned');
      }
      expect(readFileSync(stagedPath, 'utf8')).toBe('apk-bytes');

      // Clears stale staged APK when no source is available
      const cleared = stageAndroidApkForServer({ repoRoot: fakeRepo, env: {} });
      expect(cleared).toBeNull();
      expect(existsSync(stagedPath)).toBe(false);
    } finally {
      rmSync(fakeRepo, { recursive: true, force: true });
    }
  });
});
