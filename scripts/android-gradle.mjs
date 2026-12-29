#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const ANDROID_DIR = join(REPO_ROOT, 'android');

export const ALLOWED_ANDROID_TASKS = new Set([
  'assembleDebug',
  'assembleRelease',
  'installDebug',
  'installRelease',
  'testDebugUnitTest',
]);

export function createAndroidGradleEnv(baseEnv = process.env, existsFn = existsSync) {
  const defaultSdk = join(homedir(), 'Library', 'Android', 'sdk');
  const sdkRoot = baseEnv['ANDROID_HOME'] || baseEnv['ANDROID_SDK_ROOT'] || defaultSdk;
  const brewJdk17 = '/opt/homebrew/opt/openjdk@17';
  const javaHome = baseEnv['JAVA_HOME'] || (existsFn(brewJdk17) ? brewJdk17 : undefined);

  return {
    ...baseEnv,
    ...(javaHome ? { JAVA_HOME: javaHome } : {}),
    ANDROID_HOME: sdkRoot,
    ANDROID_SDK_ROOT: sdkRoot,
  };
}

export function parseAdbDevices(stdout) {
  const connected = [];
  for (const line of String(stdout || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('List of devices')) continue;
    const parts = trimmed.split(/\s+/);
    if (parts[0] && parts[1] === 'device') {
      connected.push(parts[0]);
    }
  }
  return connected;
}

export function resolveExpectedApkPath(task) {
  const base = join(tmpdir(), 'droplan-android-build', 'app', 'outputs', 'apk');
  if (task === 'assembleDebug') return join(base, 'debug', 'app-debug.apk');
  if (task === 'assembleRelease') return join(base, 'release', 'app-release.apk');
  return null;
}

function main() {
  const task = process.argv[2];
  if (!task || !ALLOWED_ANDROID_TASKS.has(task)) {
    process.stderr.write(
      `Usage: node scripts/android-gradle.mjs <${Array.from(ALLOWED_ANDROID_TASKS).join('|')}>\n`
    );
    process.exit(1);
  }

  const env = createAndroidGradleEnv();

  if (task === 'installDebug' || task === 'installRelease') {
    const adbBin = join(env.ANDROID_HOME, 'platform-tools', 'adb');
    const adbRes = spawnSync(adbBin, ['devices'], { encoding: 'utf8', env });
    if (adbRes.status === 0) {
      const devices = parseAdbDevices(adbRes.stdout);
      if (devices.length === 0) {
        process.stderr.write(
          'No connected Android devices found via ADB.\n' +
            'Plug in your phone with USB Debugging enabled (Developer options), tap Allow on the RSA prompt,\n' +
            'or run `npm run android:build` to generate the APK and transfer it via DropLAN.\n'
        );
        process.exit(1);
      }
      process.stdout.write(`Installing onto Android device: ${devices.join(', ')}\n`);
    }
  }

  const res = spawnSync('./gradlew', [task, '--no-daemon'], {
    cwd: ANDROID_DIR,
    stdio: 'inherit',
    env,
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }

  const expectedApk = resolveExpectedApkPath(task);
  if (expectedApk && existsSync(expectedApk)) {
    process.stdout.write(`\nAPK ready: ${expectedApk}\n`);
  }
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main();
}
