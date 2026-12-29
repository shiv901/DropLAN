# Setup & Development

## Prerequisites

- Node.js `>=22` (see `.nvmrc`: `nvm use`)
- npm `>=9`
- macOS (Apple Silicon primary; Intel supported via `package:mac:intel`). Windows/Linux: untested.

## Install

```bash
git clone <repo>
cd droplan
npm install          # installs all workspaces
npm run e2e:install  # one-time Playwright browser install (chromium + webkit)
```

## Development

```bash
npm run dev
```

`npm run dev` executes `node scripts/dev.mjs`, which builds `packages/types`, `packages/electron`, and `packages/server`, generates a fresh 32-byte per-launch `DROPLAN_LOCAL_SECRET` (never printed or written to disk), and exports `DROPLAN_LOCAL_SECRET` + `VITE_DEV_SERVER_URL=http://127.0.0.1:5173` into `concurrently -k` with color-coded `[server]`, `[client]`, and `[electron]` processes (exiting cleanly kills all children):

- Express file server on port `3000`
- Vite dev server on port `5173`
- Electron desktop window loading `http://127.0.0.1:5173`

`predev` runs `node scripts/free-ports.mjs 3000 5173`. It stops only DropLAN processes whose command line (or workspace-relative `cwd` invocation) belongs to this checkout or `DropLAN.app`, sending `SIGTERM` first and escalating to `SIGKILL` only after a short wait. If an unrelated process occupies port `3000` or `5173`, `free-ports` refuses to kill it and exits non-zero with the port, PID, and command.

### Dev notes

- Hot reload: Vite handles React changes automatically. Server/main changes require restarting `npm run dev`.
- DevTools: Opens automatically in dev mode (detached window).
- PIN logging: Logged once at server startup **only in dev runs** (`VITE_DEV_SERVER_URL` or `NODE_ENV=development`); packaged/production builds suppress PIN, QR tokens, and `DROPLAN_LOCAL_SECRET` from stdout logs.
- Settings persistence: `userData` directory is created with mode `0o700` and `settings.json` written with mode `0o600`.

## Root Scripts Reference

| Script                            | What it does                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run dev`                     | `predev` port check, build `types` → `electron` → `server`, launch `server`/`client`/`electron` (`-k`)                               |
| `npm run build`                   | Build all workspaces (`types`, `server`, `client`, `electron`)                                                                       |
| `npm run clean`                   | Remove `dist/`, root `build/`, `coverage/`, `packages/*/dist/`, and `*.tsbuildinfo` cleanly                                          |
| `npm run package:mac`             | Runs `prepackage:mac` (`clean && build`), then builds unsigned macOS arm64 `.app` and `.dmg`                                         |
| `npm run package:mac:intel`       | Runs `prepackage:mac:intel` (`clean && build`), then builds unsigned macOS x64 `.app` and `.dmg`                                     |
| `npm run package:mac:legacy`      | Alias for `npm run package:mac:intel`                                                                                                |
| `npm run type-check`              | Build `@droplan/types`, then type-check all workspaces (including tests) + `e2e/tsconfig.json`                                       |
| `npm run lint` / `lint:fix`       | Run ESLint (`eslint.config.mjs`) across `.ts`, `.tsx`, and `.mjs` files                                                              |
| `npm run format` / `:check`       | Check or write Prettier formatting across `.ts`, `.tsx`, `.json`, `.md`                                                              |
| `npm test`                        | Run Vitest once (`vitest run`) across all unit/integration suites and exit                                                           |
| `npm run test:watch`              | Run Vitest in interactive watch mode                                                                                                 |
| `npm run test:ui`                 | Launch Vitest browser UI                                                                                                             |
| `npm run e2e:install`             | Install Playwright Chromium and WebKit binaries (`playwright install chromium webkit`)                                               |
| `npm run test:e2e`                | Build all packages and run Playwright E2E suites in `e2e/` (`@playwright/test` stays dev-only)                                       |
| `npm run audit:deps`              | Run `npm audit --omit=dev --audit-level=high` on production dependencies                                                             |
| `npm run version:set -- x.y.z`    | Update `version` consistently across workspaces, Android (`versionCode`/`versionName`) & `README.md` (accepts `major\|minor\|patch`) |
| `npm run verify`                  | Full offline quality gate: `type-check` → `lint` → `format:check` → `test` → `build` → `test:e2e`                                    |
| `npm run verify:packaged`         | Verify packaged `.app` binary fuses (`@electron/fuses`), `RUN_AS_NODE` block & isolated launch                                       |
| `npm run android:build`           | Build debug Android APK (`android/`) and print output path                                                                           |
| `npm run android:build:release`   | Build R8-minified signed release Android APK (`app-release.apk`)                                                                     |
| `npm run android:install`         | Install debug Android APK onto a connected device over ADB (`USB Debugging` required)                                                |
| `npm run android:install:release` | Install signed release Android APK onto a connected device over ADB (`USB Debugging` required)                                       |
| `npm run test:android`            | Run Android JVM unit tests (`android/`) + headless emulator E2E against a real local DropLAN server                                  |
| `npm run ci`                      | `npm run verify && npm run audit:deps`                                                                                               |

## Versioning (Single Source of Truth)

Root `package.json` is the canonical version source, synced across all workspaces, `android/app/build.gradle.kts` (`versionCode = major*10000 + minor*100 + patch`, `versionName`), and the `README.md` version badge via:

```bash
npm run version:set -- minor   # or major | patch | 0.17.0
```

At runtime:

- `app:getVersion` and packaged bundle metadata (`Info.plist` / `.dmg` filename) read Electron's `app.getVersion()` (`packages/electron/package.json`).
- `GET /api/status` and `GET /api/info` read `getAppVersion()` (`packages/server/src/version.ts`), using `DROPLAN_APP_VERSION` passed by Electron's `utilityProcess` in packaged builds or the workspace `package.json` in dev/test runs.

## Unsigned Local Packaging (macOS)

Local builds disable Apple Developer code signing, notarization, hardened runtime, and auto-update (`publish: null`, `identity: null`, `notarize: false`, `hardenedRuntime: false` in `packages/electron/electron-builder.yml`). `afterPack.mjs` flips all 6 Electron security fuses (`RunAsNode=off`, `EnableNodeOptionsEnvironmentVariable=off`, `EnableNodeCliInspectArguments=off`, `EnableEmbeddedAsarIntegrityValidation=on`, `OnlyLoadAppFromAsar=on`, `GrantFileProtocolExtraPrivileges=off`) and ad-hoc signs the bundle via an isolated `os.tmpdir()` stage so macOS iCloud/FileProvider `FinderInfo` xattrs in Desktop checkouts do not break `codesign`. Output lands in `packages/electron/dist/release/`; verify packaged `.app` integrity locally via `npm run verify:packaged`.

If macOS Gatekeeper blocks a copied or downloaded unsigned `DropLAN.app` ("unidentified developer" or "app is damaged"), strip the quarantine attribute locally or right-click → **Open**:

```bash
xattr -cr /Applications/DropLAN.app
```

## Android Development & Testing (`android/`)

The native Kotlin + Jetpack Compose Android client (`minSdk 29`, `compileSdk`/`targetSdk 37`) lives in `android/` outside the npm workspaces:

- **Tooling required**: OpenJDK 17 (`JAVA_HOME=/opt/homebrew/opt/openjdk@17`), Gradle `9.9.4` (wrapper included at `android/gradlew`), Android SDK (`platform-tools`, `platforms/android-37.2`, `build-tools/37.0.0`, `emulator`, `system-images/android-37.0/google_apis/arm64-v8a`), and AVD `droplan_e2e` (auto-created on first run by `scripts/test-android.mjs`). Set `android/local.properties` (`sdk.dir=~/Library/Android/sdk`, gitignored).
- **Run unit + emulator E2E tests in one command**:

  ```bash
  npm run test:android
  ```

  Runs `./gradlew testDebugUnitTest`, boots AVD `droplan_e2e` headless if no emulator is attached, launches an isolated real DropLAN HTTPS `:3443` server in temp dirs, and runs `DropLanE2ETest` + `KeystoreTokenStoreAndroidTest` (set `ANDROID_UNIT_ONLY=1` for JVM unit tests only).

- **Build / install APKs from repo root**:

  ```bash
  npm run android:build           # builds debug APK (debuggable)
  npm run android:build:release   # builds R8-minified signed release APK (`debuggable = false`)
  npm run android:install         # builds & installs debug APK onto a connected phone via ADB
  npm run android:install:release # builds & installs signed release APK onto a connected phone via ADB
  ```

  Release signing uses `DROPLAN_KEYSTORE_FILE` / `DROPLAN_KEYSTORE_PASSWORD` / `DROPLAN_KEY_ALIAS` / `DROPLAN_KEY_PASSWORD` when set, and otherwise falls back to Gradle's auto-provisioned local keystore (`~/.android/debug.keystore`) so `app-release.apk` is always signed and directly installable on phones (`BuildConfig.DEBUG` remains `false`).

## Environment Variables

| Variable                   | Default          | Used by                                                                                        |
| -------------------------- | ---------------- | ---------------------------------------------------------------------------------------------- |
| `SERVER_PORT`              | `3000`           | `packages/electron/src/main.ts`                                                                |
| `PORT`                     | `3000`           | `packages/server/src/config.ts`                                                                |
| `HTTPS_PORT`               | `3443`           | `packages/server/src/config.ts` & `packages/electron/src/main.ts` (Android pinned TLS)         |
| `DROPLAN_DATA_DIR`         | `~/.droplan`     | `packages/server/src/config.ts` (`app.getPath('userData')` in Electron; `tls/` & trusted DB)   |
| `PIN_LENGTH`               | `6`              | Initial PIN digit count (`4 \| 6`; synced live via Settings)                                   |
| `REQUIRE_APPROVAL`         | `true`           | Initial Mac device-approval gate (`true \| false`; synced live via Settings)                   |
| `DROPLAN_LOCAL_SECRET`     | (32-byte random) | Per-launch secret generated in `main.ts` / `scripts/dev.mjs` (`X-DropLAN-Token`)               |
| `DROPLAN_APP_VERSION`      | (from Electron)  | `packages/server/src/version.ts` (packaged `utilityProcess` env)                               |
| `DROPLAN_USER_DATA`        | (Electron app)   | `packages/electron/src/main.ts` (E2E isolated `userData` profile)                              |
| `DROPLAN_KEYSTORE_*`       | (unset)          | Optional Android release keystore (`FILE`, `PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`)            |
| `DROPLAN_ANDROID_APK_PATH` | (unset)          | Optional signed `.apk` path staged by `stage-android-apk.mjs` and served at `/api/android/apk` |
| `VITE_DEV_SERVER_URL`      | (unset in prod)  | Electron + server (`dev.mjs` sets `http://127.0.0.1:5173` for dev CORS/frame allowlisting)     |

## Download Folder

Files received from phones land in `~/Downloads/DropLAN/` (created on first run; external drops detected via `fs.watch`). On macOS, `fs.watch` emits `'rename'` for both creations and deletions, so the watcher calls `seedFromDisk()` to reconcile.

## Continuous Integration & Releases (`.github/`)

- `.github/workflows/ci.yml`: Runs `npm ci`, `type-check`, `lint`, `format:check`, `npm test`, `build`, and `npm run audit:deps` on `ubuntu-latest` for every push and PR, plus an optional `macos-latest` E2E job (`e2e:install` + `npm run test:e2e`) on `push` to `main` and manual `workflow_dispatch`.
- `.github/workflows/release.yml`: Runs on `push` to `main`, version tags (`v*`), and manual `workflow_dispatch`. Pushes to `main` automatically trigger a release build & publish a GitHub Release whenever `package.json` holds an unpublished **major (`X.0.0`) or minor (`X.Y.0`)** version (checking `gh release view` so failed release runs also retry automatically, while patch/bugfix bumps `X.Y.Z` run `CI` without auto-releasing unless tagged `v*` or dispatched with `publish_release: true`). Builds & unit-tests the signed release Android APK (`app-release.apk`), passes it into the macOS arm64 packaging job via `DROPLAN_ANDROID_APK_PATH` (`scripts/stage-android-apk.mjs` bundles it into `Resources/server/assets/droplan-android.apk`), verifies fuses & app launch via `npm run verify:packaged`, uploads artifacts (`DropLAN-<version>-arm64.dmg` and `DropLAN-<version>-android.apk`), and publishes the GitHub Release (`v<version>`) with `SHA256SUMS.txt`. Optionally configure `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` repository secrets for persistent CI release signing (falls back to Gradle's default keystore if unset).
- `.github/dependabot.yml`: Weekly `npm` updates (grouped `minor` + `patch`) and `github-actions` updates.
