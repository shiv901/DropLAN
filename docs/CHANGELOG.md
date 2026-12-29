# Changelog

All notable changes in chronological order. Most recent first.

---

## [0.17.0] — 2026-12-29 — Android App, Browser APK Delivery & Auto Major/Minor Releases (`main`)

- **Semver Versioning & Automatic Major/Minor Releases ([.github/workflows/release.yml](../.github/workflows/release.yml), [scripts/version-set.mjs](../scripts/version-set.mjs), [GEMINI.md](../GEMINI.md))**:
  - Updated `release.yml` (`check-release` gate job, `actions/setup-java@v5`) so pushes to `main` automatically build & publish a tagged GitHub Release (`v<version>`) with `.dmg`, `-android.apk`, and `SHA256SUMS.txt` whenever `package.json` holds an unpublished **major (`X.0.0`) or minor (`X.Y.0`)** version, while `v*` tags and `workflow_dispatch` (with optional `publish_release`) stay supported and patch (`X.Y.Z`) bugfix commits skip auto-releasing.
  - Hardened `e2e/mac-transfers.spec.ts` against CI `macos-latest` focus/socket-seed races by awaiting `Running on :<port>` in `launchDesktopApp` and focusing the Electron `BrowserWindow` prior to triggering connection toast assertions.
  - Extended `scripts/version-set.mjs` (`npm run version:set -- <major|minor|patch|x.y.z>`) to compute semver bumps, compute monotonic Android `versionCode`, sync `android/app/build.gradle.kts` (`versionCode`/`versionName`) + `README.md` version badge alongside workspace `package.json` files, documented the semver release policy in `GEMINI.md` & `SETUP.md`, and bumped DropLAN from `0.16.1` to `0.17.0`.

- **Browser-Served Android APK & CI Release Pipeline ([androidApk.ts](../packages/server/src/utils/androidApk.ts), [server.ts](../packages/server/src/server.ts), [v2.html](../packages/server/src/browser-ui/v2.html), [stage-android-apk.mjs](../scripts/stage-android-apk.mjs), [electron-builder.yml](../packages/electron/electron-builder.yml), [.github/workflows/release.yml](../.github/workflows/release.yml))**:
  - **Authenticated LAN APK Delivery**: Added `resolveAndroidApkInfo` (`lstat`/`realpath` regular non-symlink `.apk` check resolving `DROPLAN_ANDROID_APK_PATH` → bundled `server/assets/droplan-android.apk` → `build/android/droplan-android.apk` → Android Gradle build output) and HTTP-only `requireAuth` routes `GET /api/android/apk/info` and `GET /api/android/apk` (`application/vnd.android.package-archive`, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, rejected `401` on HTTPS `:3443`).
  - **Android Browser Banner (`v2.html`)**: Added a dismissible `"DropLAN for Android"` card shown strictly for `/Android/i` user-agents when `/api/android/apk/info` returns `{ available: true }`, with inline SVG icons, version/size subtitle via `textContent`, `Get app` download CTA, and `sessionStorage` dismissal.
  - **Mac Bundle Staging & GitHub Release Workflow**: Added `scripts/stage-android-apk.mjs` + `server/assets` `extraResources` packaging in `electron-builder.yml`, and created `.github/workflows/release.yml` to build & unit-test `app-release.apk`, stage it into the macOS arm64 `.app` & `.dmg`, run `npm run verify:packaged`, and publish `.dmg`, `DropLAN-<version>-android.apk`, and `SHA256SUMS.txt` on `v*` tags or manual `workflow_dispatch`.
  - **Tests & Docs**: Added `androidApk.test.ts`, HTTP/HTTPS APK route integration tests in `server.test.ts`, `stage-android-apk` coverage in `scripts.test.ts`, and Android-UA/iOS-UA/unauthenticated E2E assertions in `e2e/csp-batch3.spec.ts`, and updated `README.md`, `API.md`, `ARCHITECTURE.md`, `FOLDER_STRUCTURE.md`, `SECURITY.md`, `SETUP.md`, and `TODO.md`.

- **Android UI Refinement ([SavedMacsScreen.kt](../android/app/src/main/java/com/droplan/android/ui/SavedMacsScreen.kt), [PairingScreen.kt](../android/app/src/main/java/com/droplan/android/ui/PairingScreen.kt), [TransfersScreen.kt](../android/app/src/main/java/com/droplan/android/ui/TransfersScreen.kt), [MacFilesScreen.kt](../android/app/src/main/java/com/droplan/android/ui/MacFilesScreen.kt), [MainActivity.kt](../android/app/src/main/java/com/droplan/android/MainActivity.kt), [PairUriParser.kt](../android/app/src/main/java/com/droplan/android/network/PairUriParser.kt))**:
  - **Home (`SavedMacsScreen`)**: Used as default screen with 0 saved Macs as well as disconnected Macs (`"Send between this phone and your Mac"` subtitle, no repeated `"Disconnected"` headline/pill), saved Mac cards with `⋮ → Forget` confirmation dialog, **Add a Mac**, **Before you connect**, **What you can do**, and **About DropLAN** (`BuildConfig.VERSION_NAME`).
  - **Scanner (`PairingScreen`)**: Full-bleed dimmed viewfinder with clear centered square + purple corner brackets, status-bar-padded Back + conditional Torch toggle (hidden without flash), `"Scan the Android app code"` steps, camera permission requested strictly in Scanner w/ Settings fallback, release-enabled **Paste pairing link** with Mac name + address confirmation and replace-Mac confirmation, and explicit Browser QR (`"That's the browser code. Choose Android app on your Mac."`) & wrong-QR alerts (`PairUriParser.classify`).
  - **Transfers, Mac Files & Lifecycle**: Compact `"Can't reach {Mac}"` card with equal **Retry** and **Switch Mac** buttons (`ConnectionStatusPill` reads `"Offline"` to avoid duplication), purple bottom navigation indicator (`NavigationBarItemDefaults`), Material 3 `PullToRefreshBox` on **Mac files**, boot-time notification permission rationale + Settings recovery, idle instant Disconnect vs active-transfer confirm dialog, double-back within `2s` exit (`DoubleBackExitTracker`, switching **Mac files** → **Transfers** first, leaving active background connection intact), dark branded splash screen (`splash_background.xml`, `themes.xml`, `values-v31/themes.xml`), light haptic confirmation on pairing approval, and UI icon + `48dp` target compliance across screens.
  - **Tests & Docs**: Expanded `PairUriParserTest` (`classify` for Browser/Wrong/Invalid/Valid QRs), added `DoubleBackExitTrackerTest`, updated `DropLanE2ETest` to cover the Home-first, Browser-QR, paste-confirmation, `⋮ → Forget`, purple nav/Back, and idle-vs-active Disconnect flows, and updated `README.md`, `SETUP.md`, `SECURITY.md`, `ANDROID_PROTOCOL.md`, `FOLDER_STRUCTURE.md`, and `TODO.md`.

- **Android Release APK Signing & Install Script ([build.gradle.kts](../android/app/build.gradle.kts), [android-gradle.mjs](../scripts/android-gradle.mjs), [package.json](../package.json))**:
  - Added release `signingConfigs` support in `build.gradle.kts` (`DROPLAN_KEYSTORE_FILE` / `DROPLAN_KEYSTORE_PASSWORD` / `DROPLAN_KEY_ALIAS` / `DROPLAN_KEY_PASSWORD`, falling back to Gradle's `~/.android/debug.keystore` when unset) so `npm run android:build:release` outputs a v2/v3-signed installable `app-release.apk` (replacing the uninstallable `app-release-unsigned.apk`).
  - Added `npm run android:install:release` (`installRelease` in `scripts/android-gradle.mjs`), updated `scripts/scripts.test.ts` + docs (`README.md`, `SETUP.md`, `ANDROID_PROTOCOL.md`), and added P2 roadmap items in `TODO.md` for serving the signed APK to Android phones in the browser UI and publishing `.dmg` + signed `.apk` artifacts from GitHub Actions CI.

- **Android Step 3 — System Share Sheet (`ACTION_SEND` & `ACTION_SEND_MULTIPLE`) ([AndroidManifest.xml](../android/app/src/main/AndroidManifest.xml), [ShareIntentParser.kt](../android/app/src/main/java/com/droplan/android/data/ShareIntentParser.kt), [MainActivity.kt](../android/app/src/main/java/com/droplan/android/MainActivity.kt), [DropLanRepository.kt](../android/app/src/main/java/com/droplan/android/data/DropLanRepository.kt))**:
  - **Share Target & Intent Hygiene**: Registered `ACTION_SEND` and `ACTION_SEND_MULTIPLE` (`*/*`) on `singleTop` `MainActivity` (without adding `droplan://` filters); `ShareIntentParser` extracts deduplicated `EXTRA_STREAM` / `ClipData` URIs and `EXTRA_TEXT` / `ClipData` fallback, strictly accepts `content://` stream URIs (rejecting `file://`, `http://`, and `droplan://` URIs), and clears share extras on read so rotation never re-dispatches transfers.
  - **Queued Offline/Disconnected Dispatch & UI Icon Alignment (`SavedMacsScreen.kt`, `PairingScreen.kt`, `Components.kt`)**: Shares received while connected switch automatically to **Transfers** and upload immediately; shares received while disconnected (`Your Macs`) or unpaired (`PairingScreen`) display a `"Ready to send to Mac"` banner with a Cancel icon CTA and auto-dispatch as soon as the user reconnects or completes pairing.
  - **Tests & Docs**: Added `ShareIntentParserTest.kt` (`4` JVM unit tests) and emulator instrumented Share Sheet E2E flows in `DropLanE2ETest.kt` (`ACTION_SEND` text tab switch, `ACTION_SEND_MULTIPLE` content upload + `file://` rejection, and queued offline share on Reconnect), and updated `README.md`, `TODO.md`, `ANDROID_PROTOCOL.md`, and `FOLDER_STRUCTURE.md`.

- **P1 Main-Process Path Grants & P2 Zero-CORS Renderer Transport ([pathGrants.ts](../packages/electron/src/pathGrants.ts), [mainTransport.ts](../packages/electron/src/mainTransport.ts), [pushGrants.ts](../packages/server/src/security/pushGrants.ts), [ipcTransport.ts](../packages/client/src/utils/ipcTransport.ts))**:
  - **Zero-CORS Renderer IPC Proxy (`mainTransport.ts`, `ipcTransport.ts`, `security.ts`, `hardening.ts`, `localAccess.ts`, `server.ts`)**: Removed `app:getLocalSecret` and `localAuth.ts`; routed all renderer HTTP calls (`app:apiRequest` w/ strict path allowlist) and `type=renderer` Socket.IO events (`app:socketConnect`/`app:socketDisconnect` → `server:event`) through the Electron main process guarded by `isAuthorizedLocalSecretCaller` (`mainWindow.webContents.mainFrame` at `app://droplan` or `VITE_DEV_SERVER_URL`). Removed `DROPLAN_LOCAL_SECRET` and `socket.io-client` from renderer JS, tightened production CSP to `connect-src 'self'`, and removed all `Access-Control-Allow-*` / `app://droplan` / Vite CORS allowances from Express (`403` on all `OPTIONS` & cross-origin requests).
  - **Opaque One-Time Path Grants (`pathGrants.ts`, `pushGrants.ts`, `routes/push.ts`, `SendToPhoneModal.tsx`, `FileList.tsx`, `V2DesktopApp.tsx`)**: Updated `app:selectFiles` and `app:validateDropPaths` to mint single-use opaque `mp_...` grants (`PickedFileGrant[]`, stripping OS paths from renderer responses and `GET /api/files` / `file:received` events), added main-frame `app:pushFiles` (`grantIds` / `fileIds` → `POST /api/admin/push-grants` → `POST /api/push`), and updated `POST /api/push` to accept single-use `pg_...` grants or `fileIds` while rejecting raw `filePaths` (`400`).
  - **Tests & Docs**: Added `pathGrants.test.ts`, `mainTransport.test.ts`, `ipcTransport.test.ts`, `pushGrants.test.ts`, updated `security.test.ts`, `hardening.test.ts`, `localAccess.test.ts`, `push.test.ts`, `server.test.ts`, `e2e.test.ts`, `FileList.test.tsx`, `SendToPhoneModal.test.tsx`, and updated E2E specs (`security-batch4.spec.ts` Zero-CORS + blocked `app:getLocalSecret` + raw `/api/push` `400`, `push-groups.spec.ts`, `android-protocol.spec.ts`), closing the raw-path and renderer-secret residual risks in `SECURITY.md` and `AUDIT.md`.

- **V2 Mac Unified Connect Popup, Plain Toasts & UI Icon Rule ([ConnectPhoneModal.tsx](../packages/client/src/components/v2/ConnectPhoneModal.tsx), [CollapsibleQrCard.tsx](../packages/client/src/components/v2/CollapsibleQrCard.tsx), [ToastContainer.tsx](../packages/client/src/components/ToastContainer.tsx), [uiStore.ts](../packages/client/src/stores/uiStore.ts), [GEMINI.md](../GEMINI.md))**:
  - **Compact Sidebar Connect Card (`CollapsibleQrCard.tsx`, `main.ts`)**: Simplified the V2 sidebar card to title (`Connect`), `N online` pill, small `QrCode` button opening `"Connect a phone"`, and plain PIN digits; removed the inline collapsible QR drawer, 30s auto-collapse timer logic, URL row, and `"Pair Android app"` button (`V1` classic sidebar `QRPanel.tsx` stays untouched).
  - **Unified `"Connect a phone"` Modal (`ConnectPhoneModal.tsx`, replacing `PairAndroidModal.tsx`)**: Added segmented **Browser** | **Android app** tabs (`role="tablist"`), rendering high-contrast dark-on-white QRs (`#11111a` on `#ffffff`, `lightBg: true`) and lazily minting tokens **only** for the active tab (zero QR tokens minted at V2 boot). **Browser** auto-rotates `?q=` every `60s` while open and shows address, PIN, and **Copy address**; **Android app** shows the single-use expiry countdown, **Copy link**, and **New code** without showing the fingerprint. Enforced keyboard `Tab`/`Shift+Tab` focus trapping, `Escape` close, and focus restoration.
  - **Universal Top-Center Approval Prompt & Pairing Retry Fix (`ApprovalPrompt.tsx`, `session.ts`, `server.ts`, `index.css`)**: Moved device connection & Android pairing confirmation into a universal floating top-center overlay (`z-index: 9999`, single-line `inline-flex` icon buttons for `Allow` / `Deny` / `Block`) so approvals float cleanly above `"Connect a phone"` without distorting modal/sidebar layout; stopped `POST /api/pair` and `GET /?q=` from burning single-use tokens when blocked by `429` cooldown/capacity checks; and cleared pending source cooldowns when the Mac explicitly mints a new code (`POST /api/admin/android/pair-qr` / `POST /api/admin/qr`) so rescanning after a denial works immediately. Added `TODO.md` follow-ups for multi-scan QR windows and pre-authorized invite links.
  - **Plain Raised Notification Surface & Bottom-Right Default (`ToastContainer.tsx`, `uiStore.ts`, `SettingsDrawer.tsx`, `useDropLanController.ts`, `connectionNotifier.ts`, `index.css`)**: Updated `.v2-toast` to a flat raised surface with neutral border (color strictly on leading status icon/dot), structured `title` + one-line `detail` + icon CTA + dismiss `X`, and changed the default position to `'bottom-right'` cleanly above `.v2-composer` (`bottom: 84px`), synced with `SettingsDrawer`.
  - **Universal UI Icons Rule (`GEMINI.md` & V2 components)**: Documented and enforced the rule requiring a vector/Lucide icon on every button and CTA (`Quit`, approval actions, filter `All`/`Done selecting`, confirm dialogs, `Clear filters`, `Show older`, `Open folder`, `Cancel all`, toast CTAs, Settings `Change…`, and modal actions) with `aria-label` on icon-only controls.
  - **Tests & Docs**: Replaced `CollapsibleQrCard` inline timer tests with `ConnectCard` & `ConnectPhoneModal` Vitest suites (`stores.test.ts`, `V2DesktopApp.test.tsx` asserting every V2 button contains `<svg>`), updated `e2e/mac-transfers.spec.ts` (tabs, `60s` Browser rotation, focus trap, `Escape` focus return, bottom-right toast above composer) and `e2e/android-protocol.spec.ts`, and synced docs.

- **Android Batch A — Connection & Transfer Reliability ([docs/ANDROID_PROTOCOL.md](./ANDROID_PROTOCOL.md))**:
  - **Connected-Device Foreground Service & Transfer-Only Wake Locks (`DropLanConnectionService`, `NetworkMonitor`, `MainActivity`, `AndroidManifest.xml`)**: Added `connectedDevice` foreground service started once paired with a calm low-priority ongoing notification, live status, and **Disconnect** action; holds `PARTIAL_WAKE_LOCK` + `WIFI_MODE_FULL_LOW_LATENCY` strictly during active upload/download I/O; added `ConnectivityManager` network-change reconnect trigger, `POST_NOTIFICATIONS` prompt/guidance, and battery-optimization opt-out guidance banner.
  - **Quiet `10s` Reconnect, Foreground Reset & Sticky Disconnect (`ReconnectController`, `KeystoreTokenStore`, `DropLanRepository`, `TransfersScreen`)**: Backs off to `120s` when unreachable, waits `10s` before showing `"Can't reach Mac"`, and restarts that `10s` timer on `ProcessLifecycleOwner` foreground resume; persists user- or Mac-initiated Disconnect (`DisconnectOrigin`) locally without requiring a server block list, cancels active uploads, stops the foreground service, and shows **Reconnect** without QR re-scanning; logs `Socket.EVENT_DISCONNECT` reasons (`DropLanSocket`) for real-device sleep diagnostics.
  - **4s EMA Speed & Offline Upload Wait + Idempotent Completion (`UploadSpeedTracker`, `UploadRetryPolicy`, `upload.ts`, `DropLanHttpClient`)**: Switched upload speed estimation to a `4s` sliding-window EMA (`>= 0.8s`) throttled to `1s` UI updates; added `"Waiting for connection · resumes at XX%"` pause while offline without consuming online retry attempts (giving up after `10` minutes), and cached completed chunk upload summaries on server (`30m` TTL) so retrying a lost `/api/upload/complete` response never creates duplicate files.
  - **Mac, Browser & Android UI / Notification Polish**:
    - **DropLAN App & Brand Icon Refresh (`packages/electron/build/`, `DropLANLogo.tsx`, `browser-ui/`, `android/app/src/main/res/`)**: Applied the updated DropLAN squircle/drop+waves icon set across Mac (`icon.icns`, dev Dock `icon.png`, `trayTemplate.png`/`@2x` reserved in `build/`, updated `DropLANLogo.tsx`, unignored `packages/electron/build/`), Browser (`GET /favicon.svg`, `<link rel="icon">` and matching SVG mark across `v2.html`, `index.html`, `auth.html`, and `pending.html`), and Android (adaptive `ic_launcher`/`ic_launcher_round`, monochrome icon, `AndroidManifest.xml`, and `R.drawable.ic_stat_droplan` notification icon).
    - **Android incoming transfer notifications (`TransferNotificationManager`, `DropLanRepository`, `MainActivity`)**: Added a dedicated high-priority `droplan_transfers` channel (`IMPORTANCE_HIGH`, lock-screen public visibility) posting incoming file and text alerts when the app is switched/backgrounded, the screen is off (`!isInteractive`), or the device is locked (`isKeyguardLocked`), covering live WebSocket events and background reconnect syncs, with burst grouping, sanitized previews, and automatic dismissal on returning to the visible unlocked app.
    - **Unified Send button icon & Browser↔Android UI parity (`v2.html`, `TransfersScreen.kt`)**: Aligned `v2.html` with Android's layout (`Photos` + `Files` 2-button bar at top; bottom height-aligned composer with text input and icon-only purple Send button — removing the browser clipboard Paste button) using Mac's Lucide `Send` icon path consistently across Mac, Android, and Browser.
    - **Mac V2 dark sidebar scrollbar & toast contrast (`index.css`)**: Styled `.v2-sidebar` scrollbars dark to match the app shell and gave `.v2-toast` elevated translucent dark styling with colored edge accents for clearer legibility against the feed.
    - **Mac `Copy` file action (`app:copyFile`, `fileIpc.ts`, `main.ts`, `ReceivedFileActions.tsx`, `security.ts`, `fileActions.ts`)**: Added `fileId`-validated `app:copyFile` IPC (`public.file-url` on macOS clipboard) and placed the **Copy** icon button directly beside Quick Look **Preview** in V2 file rows (and inside native right-click context menus), keeping `⋯` free of duplicates.
    - **Android Saved Macs Home Screen (`SavedMacsScreen`, `KeystoreTokenStore`, `DropLanRepository`, `MainActivity`, `PairingScreen`)**: Replaced the cramped disconnected banner inside `TransfersScreen` with a full-screen **Saved Macs** home view persisted under `noBackupFilesDir/saved_pairings.enc` (keyed by `serverId`), showing each paired Mac card with a full-width purple **Reconnect** button, local remove action, and pinned **Scan QR to connect a new Mac** footer button (plus **Back to saved Macs** in `PairingScreen` and **Disconnect & pair new Mac** in the Disconnect dialog).
  - **Tests & Docs**: Added Android JUnit suites (`TransferNotificationManagerTest`, `UploadSpeedTrackerTest`, `UploadRetryPolicyTest`, `DropLanConnectionServiceTest`, updated `ReconnectControllerTest`, `KeystoreTokenStoreTest`) & Android emulator E2E disconnect/reconnect assertions, Vitest tests (`connectionNotifier.test.ts`, `upload.test.ts`, `server.test.ts`, `fileIpc.test.ts`, `security.test.ts`, `V2DesktopApp.test.tsx`, `useActivityFeed.test.ts`), and Playwright E2E coverage (`mac-transfers.spec.ts`, `security-batch2.spec.ts`, `android-protocol.spec.ts`).

- **Native Kotlin Android App Core (`Step 2`, [`android/`](../android/), [docs/ANDROID_PROTOCOL.md](./ANDROID_PROTOCOL.md))**:
  - **Project & Security Architecture (`minSdk 29`, `compileSdk 37.2` / `targetSdk 37`, AGP `9.5.3`, Kotlin `2.5.0`, Gradle `9.9.4`, Compose BOM `2026.12.00`)**: Added native Jetpack Compose client outside npm workspaces (`allowBackup="false"`, `usesCleartextTraffic="false"`, zero `droplan://` intent filters, `MODERN_TLS` enforced in `SpkiPinningTls`, `ACCESS_LOCAL_NETWORK` runtime permission request & recovery screen on Android 17+).
  - **Pairing, SPKI Pinning & Keystore Persistence (`PairUriParser`, `SpkiPinningTls`, `KeystoreTokenStore`)**: Implemented CameraX (`1280x720` `ResolutionSelector`, Y-plane `rowStride` tightening, normal + inverted ZXing decoding) `droplan://pair` QR scanner with waiting countdown/cancel/denied/expired/error states and `BuildConfig.DEBUG`-only `"Paste pairing link"`; updated Mac `PairAndroidModal` (`#11111a`-on-`#ffffff` high-contrast QR + **Copy pairing link** fallback button while keeping `sha256/` fingerprint hidden); enforced SPKI SHA-256 leaf pinning across OkHttp `5.5.1` and `io.socket:socket.io-client:2.1.2`; stored `StoredPairing` encrypted with `AndroidKeyStore` AES-256-GCM under `noBackupFilesDir/pairing.enc` alongside `install_id.txt`.
  - **Discovery, Reconnect & Session Clear Policy (`MdnsDiscovery`, `ReconnectController`, `PairingClearPolicy`)**: Added `NsdManager` `_droplan._tcp` resolution matching `serverId` + `httpsPort` for DHCP IP changes and exponential backoff reconnect (`1s..15s`); restricted pairing erasure strictly to `session:expired` (`reason: "forgotten"`) or pinned HTTPS `401` (preserving pairing on offline errors and SPKI mismatch).
  - **Transfers, Mac Files & Downloads (`DropLanHttpClient`, `DownloadsSaver`, `DropLanRepository`, Compose UI)**: Implemented `Transfers` + `Mac files` tabs following [PRODUCT_PRINCIPLES.md](./PRODUCT_PRINCIPLES.md), `8 MiB` resumable chunked uploads (`x-file-name` RFC 3986 UTF-8 encoding preserving non-ASCII/emoji filenames), live progress/cancel/retry, bidirectional text + clipboard Paste/Copy, `2s` grouped Mac push cards, and streaming `MediaStore.Downloads` (`Downloads/DropLAN/`).
  - **Single-Command Build, Install & Test Scripts ([package.json](../package.json), [scripts/android-gradle.mjs](../scripts/android-gradle.mjs), [scripts/test-android.mjs](../scripts/test-android.mjs))**: Added `npm run android:build` (debug APK), `npm run android:build:release` (R8 release APK), `npm run android:install` (USB/ADB device check + `installDebug`), and `npm run test:android` (`19/19` → `20/20` JVM unit tests + `2/2` Android 17 emulator E2E suites).

- **Server + Mac Groundwork for Optional Android App ([docs/ANDROID_PROTOCOL.md](./ANDROID_PROTOCOL.md))**:
  - **Dedicated Pinned HTTPS/WSS Listener (`3443` default)**: Added always-on ECDSA P-256 HTTPS + Socket.IO server (`tlsCert.ts` via `@peculiar/x509` + Node WebCrypto, bundled cleanly via `x509Lib.ts`) persisting `server-key.pem` (`0o600`), `server-cert.pem` (`0o600`), and `server-id.txt` under `DROPLAN_DATA_DIR/tls/` (`0o700`). Persisted private keys are never replaced silently (rebuilding expired/corrupt certs preserves the SPKI SHA-256 pin; missing private keys surface `tlsKeyLostWarning` on Mac). Advertises `httpsPort` and `serverId` TXT fields on `_droplan._tcp.local`.
  - **Pairing, Mandatory Approval & Persistent Bearer Store (`trustedDeviceStore.ts`, `session.ts`, `server.ts`)**: Added localhost routes `/api/admin/android/{info,pair-qr}` and `/api/devices/trusted` + `DELETE /api/devices/trusted/:id` (plus `app:mintAndroidPairQr` IPC); public HTTPS routes `/api/health`, `/api/pair` (`90s` single-use `droplan://pair` token, mandatory Mac `android_pair` approval regardless of browser `requireApproval`), and `/api/pair/status` (one-time delivery of 32-byte `deviceToken` stored solely as SHA-256 digest in `trusted-devices.json` `0o600` with `installId` deduplication).
  - **Strict Credential Separation & Same-Phone Isolation (`requireAndroidBearer.ts`, `requireAuth.ts`, `localAccess.ts`, `deviceStore.ts`, `socketRooms.ts`)**: Bearer tokens fail `401` on HTTP `:3000`; browser cookies, PIN/QR routes, HTML pages, `X-DropLAN-Token`, `'renderer'` sockets, and admin endpoints fail on HTTPS `:3443`. Same physical phone in browser vs app renders separately as `· Browser` vs `· App`; blocking a browser never revokes a paired Android app.
  - **Mac V2 Pairing UI & Settings (`PairAndroidModal.tsx`, `CollapsibleQrCard.tsx`, `SettingsDrawer.tsx`, `V2DesktopApp.tsx`, `useDropLanController.ts`)**: Added `Pair Android app` modal (displaying QR with embedded SPKI `fp`, live `90s` countdown, HTTPS endpoint, and inline `"Confirm Android app pairing"` approval inside the modal), hid the empty `"No phones connected"` sidebar prompt while any connection or pairing request is pending (restoring it if denied/blocked/expired with zero devices), added **Settings → Trusted Android Devices → Forget** revocation, and added a V1 notice disabling new pairing in V1 Classic UI.
  - **Tests & Protocol Docs**: Added unit, integration & Playwright E2E coverage (`tlsCert.test.ts`, `trustedDeviceStore.test.ts`, `session.test.ts`, `server.test.ts`, `V2DesktopApp.test.tsx`, `mac-transfers.spec.ts` resizing the real `BrowserWindow` via `__droplanE2E.setWindowSize`, and `e2e/android-protocol.spec.ts` testing SPKI pin mismatch/match, pairing approval, dual `· Browser`/`· App` labels, HTTPS/WSS transfers, restart survival, and `Forget` cut-off), plus `docs/ANDROID_PROTOCOL.md`.

- **Post-Fix Security & Performance Re-audit (`docs/AUDIT.md` Section 8)**:
  - Verified all original hypotheses (`H1`–`H12`) and new attack surfaces (approval bypass, QR single-use replay, pending Socket.IO/API isolation, strict SHA-256 CSP, IPC `fileId` traversal spoofing, packaged fuses & `ELECTRON_RUN_AS_NODE=1` blocking) against live `dist/server/server.cjs` and packaged `DropLAN.app` with **0 regressions** (`F-04` HTTP plaintext noted as partially fixed pending local TLS; all code-level fixes confirmed intact).
  - Re-measured packaged Electron `45.8.2` startup/RSS and `2 GiB` streaming upload/download performance, documented low/info observations (`R-01` `downloadFolder` path validation on `set-download-folder`, `R-02` `8` transitive dev-only advisories), consolidated explicit residual risks, and recorded the full `npm run verify` pass (`40/40` Vitest files / `299/299` tests, `26/26` Playwright E2E).

- **Electron 45 Upgrade & Runtime Hardening (`F-07`)**:
  - **Electron & packaging toolchain upgrade**: Upgraded `electron` `27.3.11` → `45.8.2`, `electron-builder` → `^26.18.1`, and added `@electron/fuses` `^2.1.3`. Updated `app:readClipboard` and `app:writeClipboard` IPC handlers in `packages/electron/src/main.ts` for Electron 45's async `clipboard` APIs.
  - **OS sandbox & bundled preload (`packages/electron/package.json`, `preload.ts`, `preload.test.ts`, `main.ts`)**: Bundled `preload.ts` (inlining `./security`) to `dist/electron/preload.js` via `esbuild`, called `app.enableSandbox()` before `ready`, and enabled `sandbox: true` alongside `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `allowRunningInsecureContent: false`, and `webviewTag: false` while preserving the exact `window.electron` key snapshot (`['getPathForFile', 'invoke', 'on', 'removeListener']`).
  - **Custom `app://droplan` protocol & Option E tightening (`hardening.ts`, `localAccess.ts`, `security.ts`, `useDropLanController.ts`, `FileList.tsx`, `api/client.ts`)**: Registered `app://droplan` via `protocol.registerSchemesAsPrivileged` + `protocol.handle('app', ...)` with canonical `realpathSync` containment; tightened `validateOrigin` and `isAuthorizedLocalSecretCaller` to allow `app://droplan` on loopback and reject `Origin: null` and `file://` (`403` / unauthorized); switched client renderer fetches and Socket.IO URLs from `localhost` to `127.0.0.1` cleanly for strict `connect-src`, and preserved early `push:status: 'downloaded'` metadata in `useDropLanController.ts` so fast loopback downloads before `POST /api/push` JSON resolution are never overwritten back to `'waiting'`.
  - **Navigation, window, permission, DevTools & CSP guards (`hardening.ts`, `main.ts`)**: Enforced `will-navigate` / `will-redirect` origin checks, `setWindowOpenHandler` denial, `will-attach-webview` blocking, `setPermissionRequestHandler` / `setPermissionCheckHandler` denial, strict CSP (`script-src 'self'; style-src 'self'` in production, allowing Vite React-Refresh/HMR `'unsafe-inline'` strictly for valid `VITE_DEV_SERVER_URL` dev origins) via `session.defaultSession.webRequest.onHeadersReceived`, and `!app.isPackaged` DevTools lockout + packaged menu filtering.
  - **Fuses, honest runtime audit & verification (`afterPack.mjs`, `audit.ts`, `verify-packaged.mjs`, `e2e/security-batch4.spec.ts`)**: Added `afterPack.mjs` (staging through `os.tmpdir()` on macOS so Desktop FileProvider `FinderInfo` xattrs do not break `codesign --force --deep`) flipping all 6 security fuses (`RunAsNode=off`, `EnableNodeOptionsEnvironmentVariable=off`, `EnableNodeCliInspectArguments=off`, `EnableEmbeddedAsarIntegrityValidation=on`, `OnlyLoadAppFromAsar=on`, `GrantFileProtocolExtraPrivileges=off`); replaced hardcoded `audit.ts` checklist with real `evaluateRuntimeSecurity()` + binary fuse wire reader (`readFuseWireStateSync`); added `npm run verify:packaged` (`scripts/verify-packaged.mjs`), `hardening.test.ts`, `audit.test.ts`, and `e2e/security-batch4.spec.ts`; re-ran Section 4 Electron 45 benchmarks (`996 ms` startup, `115.8 MB` sandboxed renderer RSS, `1364.4 MB/s` upload / `1898.1 MB/s` download @ ~`150 MB` server RSS) in `docs/AUDIT.md` and updated all docs.

- **Dependency Upgrades, Audit Cleanliness, Bundle Cleanup & CI (`F-10`)**:
  - **Removed unused & misplaced deps**: Dropped unused `argon2`, `uuid`, and `zod` (`packages/server`), dropped unused `tailwindcss`/`postcss`/`autoprefixer` plus legacy `postcss.config.js` & `tailwind.config.js` (`packages/client`), and moved `@types/multer` (`server`) and `@types/qrcode` (`electron`) to `devDependencies` (verified with `depcheck`).
  - **Runtime & tooling upgrades**: Upgraded server runtime (`express` `5.3.0` + `@types/express` `5.0.6` with shared `readRouteParam` in `security/localAccess.ts`, `multer` `2.5.0`, `socket.io` `4.8.4` + re-vendored `browser-ui/socket.io.min.js`, `bonjour-service` `1.4.4`), client libraries (`react`/`react-dom` `19.3.1` with explicit `import type { JSX }` & deduplication, `zustand` `5.1.1`, `axios` `1.23.0`, `@tanstack/react-query` `5.108.9`, `lucide-react` `1.96.0`, `socket.io-client` `4.8.4`), and tooling (`typescript` `6.0.3` with `node16` / explicit `rootDir` & `types`, `eslint` `10.17.0` flat config `eslint.config.mjs` + unified `typescript-eslint` `8.77.0` + `no-useless-assignment` cleanups, `prettier` `3.10.3`, `vite` `8.4.6` + `@vitejs/plugin-react` `6.4.0`, `vitest` `5.1.2` `coverage.thresholds`, `concurrently` `10.1.0`, explicit root `esbuild` `0.28.2`). Held `electron`/`electron-builder` for Batch 5 (`F-07`) and `typescript` at `6.0.3` (`typescript-eslint` `<6.1.0` peer limit); bumped `.nvmrc` (`22`) & `engines.node` (`>=22`). `npm run audit:deps` now reports `0` vulnerabilities.
  - **Packaging cleanup (`electron-builder.yml`, `packages/types/package.json`)**: Removed duplicate `client-dist` from `extraResources`, filtered `*.map` files, excluded `@types/*`, `*.test.*`, `*.spec.*`, `*.map`, `*.d.ts`, and `@droplan/types/src/**` from `app.asar`, and included compiled `@droplan/types/dist` runtime JS/MJS files.
  - **CI & repository hygiene**: Added `.github/workflows/ci.yml` (Ubuntu `npm ci` + `type-check` + `lint` + `format:check` + `npm test` + `build` + `audit:deps` on push/PR; macOS Playwright E2E on `main` push & `workflow_dispatch`, using `actions/checkout@v6` and `actions/setup-node@v6`), updated root `type-check` to build `@droplan/types` first for clean checkouts, fixed `routes/upload.ts` to keep `markUploading` active through `quarantine` + `registerFile` (eliminating `fs.watch` stealing attribution in `security-batch2.spec.ts`, with regression test in `upload.test.ts`), centralized Electron E2E process shutdown + retry `rmSync` cleanup (`e2e/helpers/auth.ts`), used `win.setViewportSize` in `e2e/mac-transfers.spec.ts`, added `.github/dependabot.yml`, and replaced stale `.github/copilot-instructions.md` with a pointer to `GEMINI.md` and `docs/`. Marked `F-10` fixed in `docs/AUDIT.md` and updated `README.md`, `docs/README.md`, `SETUP.md`, `PROJECT_OVERVIEW.md`, `ARCHITECTURE.md`, `FOLDER_STRUCTURE.md`, `DECISIONS.md`, and `KNOWN_ISSUES.md`.

- **Mobile V2 Keyboard Bottom Bar Visibility (`browser-ui/v2.html`)**:
  - Kept `#v2-bottom-nav` visible when typing (`#text-input` focus / `keyboard-open`) instead of hiding `.bottom-nav`, added `interactive-widget=resizes-content`, and synced `visualViewport.height` cleanly so the composer dock and tab bar stay flush above the soft keyboard on mobile browsers without gaps.
- **Settings Sync on Dev / Restarted Server (`electron/settingsSync.ts`, `electron/main.ts`, `server.ts`)**:
  - Synced persisted `settings.json` (`pinLength`, `requireApproval`, `uiVersion`, `downloadFolder`) to the running server during dev startup (`VITE_DEV_SERVER_URL`) and whenever `/api/auth/config` diverges from saved settings after a server restart; made `POST /api/admin/pin-length` idempotent when the active PIN length already matches, preventing 4-digit PIN configurations from reverting to 6 digits on restart.
  - Added regression unit/integration/E2E coverage in `main.test.ts`, `server.test.ts`, and `e2e/security-batch3.spec.ts`, and added **Remember approved devices across sessions & restarts** to `TODO.md`.

### Security & Fixes (Batch 3: `F-04`, `F-05`, `F-09`, `F-11`)

- **Brute-Force Defense, 6-Digit Default PIN & Live Config (`session.ts`, `main.ts`, `SettingsDrawer.tsx`, `auth.html`) (`F-05`)**:
  - Switched new installs to a **6-digit default PIN** (`DEFAULT_SETTINGS.pinLength = 6`) and replaced restart-only switching with live `4 | 6` rotation (`POST /api/admin/pin-length`), rotating the PIN and invalidating QR tokens while keeping approved sessions connected.
  - Added `/64` IPv6 prefix normalization (`normalizeSourceKey`), bounded `authAttempts` (`10,000` LRU entries + `unref()` sweep), and a **global failure budget** (`>20` failures in `10m` → `60s..15m` global lockout; `>=50` in `1h` → automatic PIN rotation + `"PIN changed after repeated wrong attempts"` toast & native notification via `session:pin-changed`). Added injectable `now` & `getClientAddress` server factory DI (zero production test hooks).
- **Mac Device Approval Gate & Disconnect (`session.ts`, `server.ts`, `browser-ui/pending.html`, `V2DesktopApp.tsx`, `useDropLanController.ts`, `App.tsx`, `SettingsDrawer.tsx`) (`F-04`, `F-05`)**:
  - Enabled **Require approval for new devices** (`requireApproval: true`, toggleable live via `POST /api/admin/require-approval`): new devices receive a `pending` session (`403 { pending: true }` on all APIs/rooms except status poll & cancel) and see standalone `pending.html` (`"Waiting for approval on your Mac"`, `Cancel`, `denied`/`expired` states). Enforce `3` max concurrent pending requests, `30s` per-source cooldown, and `60s` auto-deny.
  - Added Mac **Connection request** prompt (`Allow` / `Deny` / `Block`), unfocused click-to-focus notification (`notification:open-approval`, `app:focusWindow`), and per-device **Disconnect** (`POST /api/devices/:id/disconnect`, revoking session & approval and emitting `session:expired` to phones).
- **Single-Use QR Tokens (`server.ts`, `session.ts`, `main.ts`, `security.ts`, `CollapsibleQrCard.tsx`, `QRPanel.tsx`) (`F-04`)**:
  - Removed static `?c=PIN` auto-auth URLs and switched QR codes to `/?q=<token>` (`24` random bytes `base64url`, `90s` TTL, single use, max `5` outstanding) via allowlisted `app:refreshQr` + `POST /api/admin/qr`, refreshing on expand & every `60s` while expanded and clearing on collapse.
- **Security Headers, Strict SHA-256 CSP, Session TTLs, Socket & Rate Limits, Minimal Pre-Login & Housekeeping (`security/csp.ts`, `utils/rateLimit.ts`, `server.ts`, `requireAuth.ts`, `pushStore.ts`, `browser-ui/index.html`, `main.ts`) (`F-09`, `F-11`)**:
  - Added global `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Permissions-Policy`, `Cache-Control: no-store` (`/api/*` & HTML), and startup-computed SHA-256 hash CSP across `auth.html`, `pending.html`, `v2.html`, and `index.html` (after stripping inline `onclick`/`style` attributes in `index.html` cleanly, zero `'unsafe-inline'`).
  - Moved `/api/status` and `/api/info` behind approved auth; enforced `24h` absolute / `12h` idle / `10` active session limits with token rotation on approval; enforced Socket.IO `maxHttpBufferSize: 100 KB` & unauthenticated/pending socket caps (`5`/source, `20` total, `10s` drop); added per-device rate limits (`30/min` messages, `60/min` upload init); capped `offers` (`500`), `pushHistory` (`200`), and `seenDevices` (`50`); tightened `userData` (`0o700`) and `settings.json` (`0o600`); and restricted PIN stdout logging strictly to dev mode.
  - Added comprehensive tests (`session.test.ts`, `server.test.ts`, `pushStore.test.ts`, `e2e.test.ts`, `V2DesktopApp.test.tsx`, `e2e/csp-batch3.spec.ts` Chromium+WebKit, `e2e/security-batch3.spec.ts`, updated `e2e/helpers/auth.ts`) and marked `F-04`, `F-05`, `F-09`, and `F-11` fixed in `docs/AUDIT.md`.

### Security & Fixes (Batch 2: `F-06`, `F-08`)

- **ID-Based File IPCs, Dangerous-Type Guard & V1 Freeze Exception (`safety.ts`, `fileIpc.ts`, `main.ts`, `security.ts`, `routes/files.ts`, `fileActions.ts`, `FileList.tsx`, `V2DesktopApp.tsx`, `ActivityFeed.tsx`, `ActivityItemRow.tsx`, `TransferGroupCard.tsx`, `ReceivedFileActions.tsx`)**:
  - Replaced path-based download-folder IPCs with `fileId`-based channels (`app:openFile`, `app:previewFile`, `app:showItemInFolder`, `app:trashFile`, `app:getFileThumbnail`, `app:showFileContextMenu`) backed by loopback+secret `GET /api/files/:id/location` and immediate main-process `lstatSync` + `realpathSync` containment checks acting strictly on resolved `realPath`. Fixed double-click firing both Preview and Open by cancelling deferred thumbnail/title preview on `dblclick`, upgraded received card/row hover highlights without link-style underlines, and kept `#text-input` focus across `pointerdown`/`mousedown` on phone `v2.html` `#text-send-btn` so text sends on the first tap without keyboard-close layout shift.
  - Added main-process dangerous-type classifier (`classifyDangerousFile`, covering scripts/installers/executables plus `.html .htm .xhtml .svg .hta .mht .mhtml .jnlp .docm .xlsm .pptm .xlam .dotm`, double extensions, trailing dots/spaces, and bidi overrides) showing `"This file can run code"` (`Cancel` default vs `Open anyway`) only on **Open** (and double-click/`Enter` row open), keeping macOS Quick Look **Preview** (`browserWindow.previewFile`) and **Reveal in Finder** prompt-free. Updated V1 `FileList.tsx` callers with zero visual changes; documented raw-path `POST /api/push` residual risk & path-grants follow-up in `SECURITY.md` and `TODO.md`.
- **Symlink Containment, `O_NOFOLLOW` Streaming, Sanitizer & macOS Quarantine (`pathContainment.ts`, `streamFile.ts`, `fileStore.ts`, `quarantine.ts`, `routes/upload.ts`)**:
  - Filtered symlinks, directories, FIFOs, and device nodes in `seedFromDisk` / `watchUploadDir` via `lstatSync`, opened file streams with `O_RDONLY | O_NOFOLLOW` + `fstatSync().isFile()`, unified filename sanitization (`NFC`, bidi/control strip, separator replacement, leading/trailing dot & space trim, `.`/`..` guard, `255` UTF-8 byte cap), and applied macOS `com.apple.quarantine` (`0081;<hex>;DropLAN;`) via `execFile('xattr', ...)` after upload completion.
- **Chunk Bounds, Free-Space Reservations, Quotas & Signed Device Cookie (`routes/upload.ts`, `session.ts`, `server.ts`, `browser-ui/{v2.html,index.html}`)**:
  - Capped chunks at `min(totalSize - offset, 16 MiB)` with immediate overshoot aborts preserving valid prior chunks (`413`) and offset validation (`400`); added `statfsSync` headroom checks including active concurrent chunk reservations (`507` `"Not enough free space on the Mac"` surfaced cleanly w/ Retry from start in phone UIs), per-device (`8` / `64 GiB`) & global (`32`) session quotas (`429`), idle TTL pruning via injectable `statfs`/`now` factory DI, and `ENOSPC`/abort partial cleanup.
  - Signed `droplan_device` cookies (`id.hmacHex`, HMAC-SHA256 `timingSafeEqual`) at login/QR re-issuance and removed `droplan_device` fallback from `resolveCookieDeviceId` so authenticated APIs read device identity strictly from `droplan_sess`. Fixed sibling-prefix path-boundary matching in `scripts/free-ports.mjs` and dual CJS/ESM runtime exports on `@droplan/types`.
  - Updated root [README.md](../README.md) to reflect current Node 20+ prerequisites, scripts, `500 GiB` / `16 MiB` upload bounds & disk reservations (replacing the stale MVP `1.68 GB` testing note), project layout, security model, test counts, and roadmap.

### Security & Fixes (Batch 1: `F-01`, `F-02`, `F-03`)

- **Locked Down Loopback Trust, Host Allowlist & Scoped Origin/CORS Policy (`F-01`, `security/localAccess.ts`, `server.ts`, `requireAuth.ts`, `routes/*`, `main.ts`, `security.ts`, `localAuth.ts`, `scripts/dev.mjs`)**:
  - Replaced bare loopback IP trust (`isLocalhost`) across all routes (`requireLocalAdmin` / `isAuthorizedLocalRequest`) and Socket.IO `type=renderer` handshakes with a 32-byte per-launch random secret (`DROPLAN_LOCAL_SECRET`, sent in `X-DropLAN-Token` / `auth.token` and verified via SHA-256 `crypto.timingSafeEqual`; returns generic `401` on loopback without secret and fails closed if unset).
  - Enforced strict HTTP & Socket.IO `Host` allowlist (`IPv4`/`IPv6` literal, `localhost`, or `<os.hostname()>.local` at listening port; `421` on mismatch without reflecting Host/Origin/PIN/paths).
  - Removed wildcard `Access-Control-Allow-Origin: *` and Socket.IO `cors: { origin: '*' }`; added `createSocketAllowRequest` + Engine.IO Host/Origin middleware so same-origin phones receive zero CORS headers, foreign origins get `403` with no CORS headers on preflight/mutations/sockets, and loopback `null`/`file://` receives `Access-Control-Allow-Origin: null` (or exact `VITE_DEV_SERVER_URL` in dev).
  - Delivered the secret from Electron `main.ts` to `utilityProcess.fork` (or via `scripts/dev.mjs` in dev, never printed or written to files) and via `app:getLocalSecret` IPC gated by `isAuthorizedLocalSecretCaller` strictly to `mainWindow.webContents.mainFrame` at the app URL; renderer refreshes on load and Socket.IO reconnect without storing on `window.electron`.
- **Multipart Filename Crash Guard (`F-02`, `routes/upload.ts`)**: Wrapped `decodeURIComponent(match[1])` at line 247 in `try/catch`, falling back to raw header text and `sanitizeName()` (confirmed zero other unguarded `decodeURI*` calls in `packages/`).
- **V1 Phone UI Stored XSS Fix (`F-03`, `browser-ui/index.html`)**: Explicit V1-freeze exception replacing inline `onclick="downloadFile(...)"` and file-name HTML interpolation in `renderFiles` / `createUploadEntry` with DOM elements, `.textContent`, `.title`, `.dataset`, and `addEventListener`.
- **Tests & Docs (`localAccess.test.ts`, `security.test.ts`, `scripts.test.ts`, `upload.test.ts`, `server.test.ts`, `e2e.test.ts`, `e2e/security-batch1.spec.ts`, `docs/AUDIT.md`, `docs/TODO.md`)**: Added unit, server integration, Socket.IO, and Playwright E2E regression coverage across all three findings and documented **Zero-CORS renderer transport (Option 2)** in `TODO.md`.

---

## [0.16.1] — 2026-12-22 — Mac Transfers Row Menu & Card Cleanup (`main`)

### Added & Changed

- **Non-Duplicating Row Controls & Accessible `⋯` Menu (`ReceivedFileActions.tsx`, `ActivityItemRow.tsx`, `TransferGroupCard.tsx`, `targetResolver.ts`)**:
  - Reduced visible controls on received file rows (single and grouped) to **Preview** (`aria-label="Preview"`) and **⋯** (`aria-label="More actions"`), removing per-row Reveal and Send buttons. Clicking a thumbnail or filename also triggers Preview.
  - Built an in-DOM keyboard-accessible `⋯` menu (`Enter`/`Space`, `ArrowUp`/`ArrowDown`, `ArrowRight`/`ArrowLeft` submenu, `Escape` focus restoration) ordered as `Open`, `Reveal in Finder` | conditional `Send to…` | destructive `Move to Trash`.
  - Filtered `getSendCandidates()` dynamically from live online devices: excludes sender `deviceId`, includes all online devices for unattributed `"In DropLAN folder"` files, omits `"Send to"` cleanly at 0 candidates, labels `"Send to {device}"` at 1 candidate (immediate push), and opens `"Send to…"` submenu with `"All other devices"` at 2+ candidates.
- **Unified Card Headers, Text Cards, Ellipsis & Groups (`ActivityItemRow.tsx`, `TransferGroupCard.tsx`, `index.css`)**:
  - Kept group header **Open folder** while stripping device names from group titles (`"{N} files · {total size}"`) and omitting per-row folder buttons.
  - Moved sent status (`Sending`, `Waiting for phone to download`, `Delivered`, `Failed`, `Cancelled`) strictly to the top-right header (`v2-card-header`) so status never repeats in the card body, and left-aligned header/content text inside both received and sent cards with a lighter tint on sent cards.
  - Removed the leading icon tile from text cards and converted **Copy** / **Open** to icon-only ghost buttons; enforced single-line ellipsis (`white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0`) + full `title` tooltip on file names; surfaced `OutgoingPush.error` on failed transfers.
- **Server & Tests (`routes/messages.ts`, `messages.test.ts`, `V2DesktopApp.test.tsx`, `mac-transfers.spec.ts`, `main.ts`)**:
  - Scoped `GET`/`POST`/`DELETE /api/messages` on loopback by verified `droplan_sess` phone cookie so local/loopback phone sessions maintain phone-sender attribution and cannot wipe Mac history.
  - Added Vitest regression tests for menu item order, candidate filtering (`0`/`1`/`2+`/unattributed), live updates, keyboard index cycling, two-button rows, group titles, single `"Delivered"`, failed error reason, ellipsis CSS, and icon-only `Copy` text cards, plus Playwright Electron E2E assertions across real IPC stubs (`showOpenDialog`, `openPath`, `showItemInFolder`, `openExternal`, `showMessageBox`).
- **Root Scripts, Type-Check Coverage, Versioning & Unsigned Packaging (`package.json`, `scripts/*`, `tsconfig*`, `electron-builder.yml`)**:
  - Changed `test` to one-shot `vitest run` (`test:watch` for watch mode); added `e2e:install`, `audit:deps`, `verify`, `clean` (`scripts/clean.mjs`, preserving `packages/electron/build/` icons), `version:set` (`scripts/version-set.mjs`), `.nvmrc` (`20`), and `"engines": { "node": ">=20", "npm": ">=9" }`; redefined `ci` as `verify && audit:deps`.
  - Replaced blind `predev` kill-all with `scripts/free-ports.mjs 3000 5173` (matches repo path / `DropLAN.app` + workspace `cwd` only, `SIGTERM` → wait → `SIGKILL`, refuses & exits non-zero naming port/PID/command for foreign processes) and updated `dev` with `concurrently -k -n server,client,electron` building `@droplan/types` first.
  - Fixed `type-check` to run per-workspace `tsconfig.typecheck.json` (including test files) plus `e2e/tsconfig.json` (fixed latent strict TS errors in `e2e/mac-transfers.spec.ts` and `e2e/push-groups.spec.ts`); added single version helper `getAppVersion()` (`packages/server/src/version.ts`) powering `/api/status` & `/api/info` via `DROPLAN_APP_VERSION` / `package.json`, aligned all workspaces to `0.16.1`.
  - Set explicit `identity: null`, `notarize: false`, `publish: null`, `hardenedRuntime: false` in `electron-builder.yml`, moved `clean && build` into `prepackage:mac` / `prepackage:mac:intel` (renamed `package:mac:legacy` → `package:mac:intel` w/ alias), and verified unsigned `DropLAN-0.16.1-arm64.dmg` + `.app` launch cleanly.

---

## [0.16.0] — 2026-12-22 — Mac Transfers Feed V2 (`main`)

### Added & Changed

- **Newest-First Directional Transfers Feed (`V2DesktopApp.tsx`, `ActivityFeed.tsx`, `ActivityItemRow.tsx`, `index.css`)**:
  - Replaced V2 feed headings/copy with **Transfers** workspace aligned to [PRODUCT_PRINCIPLES.md](./PRODUCT_PRINCIPLES.md) (`"No transfers yet"`, `"No transfers match"`, `"In DropLAN folder"` for unattributed disk-seeded/Finder files, `"Clear text history?"` dialog copy).
  - Changed feed order to **newest-first**, preserving scroll offset when scrolling down and moving the `200`-item pagination control to **Show older** at the bottom.
  - Styled rectangular transfer cards with directional alignment & colored edges (`margin-right: auto` + `border-left: 3px solid var(--v2-status)` on received items; `margin-left: auto` + `border-right: 3px solid var(--v2-primary)` + right-aligned direction label + purple tint on sent items, `max-width: 80%`) with a CSS `@container v2feed (max-width: 720px)` `100%` width fallback and `"⋯"` native context-menu button on received file rows.
- **Collapsible Group Cards & Multi-Select Integration (`TransferGroupCard.tsx`, `useActivityFeed.ts`, `useDropLanController.ts`)**:
  - Grouped consecutive received files from the same device arriving within `RECEIVED_GROUP_WINDOW_MS = 5000` (`"From {device} · N files"` w/ secondary **Open folder**) and outgoing Send-to-Phone batches sharing `batchId` (`"To {target} · N files · {pct}%"` w/ secondary **Cancel all**).
  - Expanded by default for `<= 3` files, collapsed for `>= 4` with `"name1, name2 +N more"` preview; toggles persist per group in `groupExpandedMap`. Integrated header group checkboxes into batch selection & Trash deletion.
- **Coalesced Notifications & Composer Parity (`Composer.tsx`, `useDropLanController.ts`)**:
  - Coalesced rapid multi-file arrivals within the `5s` window per sender into a single focused toast (`"Received N files from {device}"`) or single unfocused native notification, preserving non-duplication and `app:notify` text copy (`"Received text from {device}"`).
  - Updated Composer placeholder to `"Send text or a link to {target}"`, **Paste** button label, and `aria-label="Send"`.
- **Disk Seed Timestamp Fallback (`fileStore.ts`, `main.ts`)**:
  - Added `resolveSeedTimestamp()` (`birthtime` when valid, `mtime` fallback when `0`/epoch/missing) and isolated `DROPLAN_USER_DATA` override in Electron `main.ts` for deterministic E2E runs.
- **Tests (`e2e/mac-transfers.spec.ts`, `useActivityFeed.test.ts`, `V2DesktopApp.test.tsx`, `Composer.test.tsx`, `files.test.ts`)**:
  - Added unit tests for newest-first grouping, coalesced toasts/notifications, directional card alignment & container query CSS, and `resolveSeedTimestamp()`.
  - Added Playwright Electron E2E (`electron-mac` project) verifying multi-phone attribution, bounding-box left/right card alignment & narrow-window `100%` fallback, 5s & batch grouping, Composer targeting & 0-phone toast, filters, QR panel timers (`page.clock`), folder/link IPCs (`https:`, `http:` confirmation, scheme rejection), and server-restart state.
- **Security & Performance Audit (`docs/AUDIT.md`, `docs/README.md`)**:
  - Added report-only full codebase/runtime security & performance audit covering loopback+CORS/DNS rebinding, multipart `URIError` crash, V1 `index.html` `onclick` XSS, PIN/TLS/session lifecycle, macOS file quarantine/symlinks/raw IPC paths, Electron fuses/EOL/CSP, package bloat, 2 GiB streaming RSS/CPU benchmarks, and a 6-step prioritized fix plan.

---

## [0.15.1] — 2026-12-21 — Phone V2 Collapsible Push & Upload Groups + Playwright E2E (`main`)

### Fixed & Changed

- **Collapsible Mac Push Group Cards (`packages/server/src/browser-ui/v2.html`)**:
  - Removed the separate `"N files waiting from Mac · Save all"` banner from **Transfers** so individual files are always accessible alongside **Save all** inside one shared collapsible group card rendered in both **Transfers** and **Mac files → Waiting for you**.
  - Added deterministic `2s` client grouping (`PUSH_GROUP_WINDOW_MS = 2000`) applied uniformly across live `file:push` events and `GET /api/push/pending` (single offers remain ungrouped with no **Save all**; 2–3 files default expanded; 4+ files default collapsed with `"name1, name2 +N more"` preview; user expand/collapse choices persist per group in `groupExpandedMap` across re-renders and reconnects).
  - Updated group header & row behavior: chevron + stacked-files icon button (`aria-expanded`, `aria-controls`, reduced-motion transitions), live file count + total size + earliest remaining expiry, secondary **Save all** → **Save remaining (k)** → **Save all again** (without toggling expand/collapse), per-row primary **Save** → **Download started** + **Save again**, single iOS Safari hint inside expanded groups, independent per-row **Cancelled by Mac** / **Expired** handling (`All cancelled` / `Expired` header states), and waiting badge / `(N)` title prefix counting live unsaved files.
- **Unified Upload Group Cards (`To Mac` `> 3` files)**:
  - Upgraded upload batches (`> 3` files) to reuse `createCollapsibleGroupCard` with `"N files · overall %"`, secondary **Cancel all** & **Retry failed**, and expandable per-file rows containing icon, filename, size/status, and per-file **Cancel** / **Retry** buttons.
- **Tests (`server.test.ts`, `e2e/push-groups.spec.ts`, `playwright.config.ts`, `vitest.config.ts`)**:
  - Added VM unit tests in `server.test.ts` covering `groupPushOffers` (single, batch, 5s split, out-of-order pending), `isGroupDefaultExpanded`, `resolveGroupExpanded`, `getGroupSaveAllLabel`, and `getPushGroupHeaderState` + regression check removing `transfers-waiting-wrap`.
  - Added Playwright mobile Chromium (`Pixel 5`) + mobile WebKit (`iPhone 13`) E2E suite (`e2e/push-groups.spec.ts`, `npm run test:e2e`) covering all 8 push-group, cancel, clock expiry, reconnect, tab-sync, and upload-group flows against a real ephemeral server (`@playwright/test` devDependency only; excluded from packaged app).

---

## [0.15.0] — 2026-12-21 — Phone Web Client V2 Redesign (`main`)

### Added

- **Redesigned Phone Web UI (`packages/server/src/browser-ui/v2.html`)**:
  - Two-tab bottom shell (**Transfers** and **Mac files** w/ waiting-offer badge & `(N) DropLAN` tab title prefix when Alerts on), strict transfer-tool vocabulary (`From Mac` / `To Mac` cards, `PRODUCT_PRINCIPLES.md`), `100dvh` + `env(safe-area-inset-*)` clearing keyboards, `>= 44x44px` targets, Mac V2 palette/spacing/radius tokens, Montserrat & JetBrains Mono (`font-display: swap`), and `prefers-reduced-motion` support.
  - **Transfers Tab**: Top 3-button action row (**Photos**, **Files**, **Paste** w/ `window.isSecureContext && navigator.clipboard?.readText` + paste guidance), conditional `"N files waiting from Mac"` banner w/ **Save all**, `"RECENT TRANSFERS"` full-width colored left-edge transfer cards (`100`-item cap, in-place status updates without jumping, `> 3`-file expandable `"N files"` group cards), `"Keep this screen on until done"` + secure-context `navigator.wakeLock`, fixed 1-to-4 line text input (`"Send text or a link to your Mac"`, 64 KB counter), and body drag-and-drop w/ `"Drop to send to Mac"` + snackbar `"Sending N files to Mac · View"` + `"Folders can't be sent"`.
  - **Mac files Tab**: Shared **Waiting for you (N)** offers (`Save` → `"Download started"` + `"Save again"`, synchronous-first **Save all**, iOS Safari hint, `"expires in N min"`, `Expired`, `Cancelled by Mac`) and **On your Mac** (`/api/files`, `Refresh`, filename search box, tap download).
  - **Alerts Sheet & Connection State Machine**: Bottom sheet w/ `droplan_prefs` JSON toggle describing chime, title badge, and Android vibration; non-blocking inline banners for `Online`, `Can't reach the Mac` (`1s–10s` `/api/health` backoff + `online`/`visibilitychange` + paused-upload count), `Mac stopped sharing`, and `Session expired` (`401` → **Enter PIN**).
- **Restyled PIN Page (`packages/server/src/browser-ui/auth.html`)**:
  - Matches V2 dark theme and tokens, dynamic 4/6-digit boxes (`GET /api/auth/config`, `inputmode="numeric"`, `one-time-code`), auto-submit & paste, reduced-motion-safe error shake, and live `429` `Retry-After` lockout countdown disabling inputs until expiry.
- **Product Principles, Fonts & Tests (`docs/PRODUCT_PRINCIPLES.md`, `packages/server/package.json`, `server.test.ts`)**:
  - Added `docs/PRODUCT_PRINCIPLES.md` (and `docs/README.md` link) codifying transfer-tool focus, allowed vocabulary, and "will not build" list.
  - Copied `jetbrains-mono-latin-400-normal.woff2` and `500` into `dist/server/browser-ui/fonts/`.
  - Executed `v2.html` inline script in `vm` inside `server.test.ts` validating `classifyConnectionState`, `parseStrictHttpUrl`, `formatExpiresIn`, `getWaitingOffersCount`, `mergeTimelineItems`, `hasFilesDrag`, and new V2/`auth.html` hooks while confirming V1 `index.html` untouched.

---

## [0.14.0] — 2026-12-21 — Unified Activity Feed (V2 Mac Window) (`main`)

### Added

- **Upload Device Attribution & Phone Privacy (`upload.ts`, `files.ts`, `fileStore.ts`, `deviceStore.ts`, `packages/types`)**:
  - `POST /api/upload` (both multer and chunked `/complete`) captures `deviceId` and `deviceName` from the authenticated session (`resolveCookieDeviceId` + `deviceStore` / `inferDeviceName`) onto `ReceivedFile`.
  - `GET /api/files` and Socket.IO `file:received` return `deviceId`, `deviceName`, and `diskPath` strictly to localhost/renderer callers (`'renderer'` room); remote phone responses and `'phones-auth'` / `files:reset` strip those fields.
  - Disk-seeded and `fs.watch`-discovered files remain unattributed (`"Mac folder"` in the UI).
- **Unified Activity Feed Data Layer (`useActivityFeed.ts`, `useDropLanController.ts`, `packages/types`)**:
  - Normalized `ActivityItem` merging received/active-upload files, messages, and outgoing pushes (`pushHistory` kept at `createdAt` across `waiting → sending → done | cancelled | failed`), deduplicated and chronologically sorted.
  - Unified Dock badge `unreadCount` combining received files and messages, cleared on window focus without duplicating native OS notifications when focused.
- **V2 Chronological Activity Feed UI (`ActivityFeed.tsx`, `ActivityItemRow.tsx`, `FeedFilters.tsx`, `Composer.tsx`)**:
  - Replaced V2 `Files` / `Messages` workspace tabs with one chronological feed featuring left/right directional bubbles, day separators (`TODAY` / `YESTERDAY` / formatted date), live push progress cards with Cancel (`DELETE /api/push/:token`), type segmented control, device chips (connected + historical offline dimmed), search filter, `"N new"` smart scroll pill, 200-item render cap with **Load earlier**, file-only multi-select + Trash delete bar, and overflow **Clear text history** (`DELETE /api/messages`).
  - Bottom `Composer` with persistent `To:` target chip (auto-selecting single connected phone), `Enter` / `Cmd+Enter` send, 64 KB UTF-8 counter, Attach (`app:selectFiles`), Clipboard (`app:readClipboard`), drag-and-drop onto composer, and friendly `"No phones connected"` / offline (`409` / `404`) toasts.
- **Safe External Link Opening (`externalUrl.ts`, `security.ts`, `main.ts`, `packages/client/src/utils/url.ts`)**:
  - Allowlisted `'app:openExternal'` IPC validating URLs in the main process: `https:` opens directly, `http:` prompts via native `dialog.showMessageBox` with a session-only `"Don't ask again this session"` checkbox, and non-HTTP(S) / malformed URLs are rejected (`"Can't open this link type"`).
- **Configurable Toast Position (`SettingsDrawer.tsx`, `ToastContainer.tsx`, `uiStore.ts`, `settings.ts`)**:
  - Added `toastPosition` (`'top-right' | 'top-left' | 'bottom-right' | 'bottom-left'`) persisted in `settings.json`, defaulting to `'top-right'` (below the titlebar) and selectable live under Settings → Appearance.
- **Expanded E2E Normal & Edge-Case Coverage (`e2e.test.ts`, `stores.test.ts`, `V2DesktopApp.test.tsx`)**:
  - Verified upload attribution + `'renderer'`/`'phones-auth'` room isolation, duplicate filename auto-renaming, `registryOnly=1` Trash delete vs full DELETE + `404`, folder-change `files:reset`, folder push `400` rejection, targeted push `403` device isolation, and message `400`/`404`/`409` + clear flows.
- **V2 Sidebar Addendum (`CollapsibleQrCard.tsx`, `V2DesktopApp.tsx`, `FeedFilters.tsx`, `uiStore.ts`, `fileActions.ts`, `main.ts`)**:
  - Collapsible QR panel defaulting to a compact white QR icon tile next to PIN & URL when devices are connected, expanding on click/Enter/Space with caption, `Hide` control, Escape dismiss, and 30s auto-hide timer (or auto-expanded without a timer when 0 devices are connected; collapses on new connect, never collapses/expands on partial disconnect).
  - Moved device filtering exclusively to interactive sidebar device toggle buttons (`aria-pressed`), preserving dimmed offline session devices with grey dot + `"Offline"` label while keeping the composer `To:` target independent; removed device chips from `FeedFilters`.
  - Replaced plain sidebar `Folder` footer text with a full-row `FolderOpen` icon button middle-truncating long paths (full path in `title`), invoking `app:openDownloadFolder`, and showing an error toast if the folder no longer exists or Finder fails.

### Changed

- **V2 Desktop Shell (`V2DesktopApp.tsx`)**: Removed `activeTab` switching in favor of `<ActivityFeed />` + `<Composer />`; preserved `V1DesktopApp.tsx`, `FileList.tsx`, `MessagesPanel.tsx`, and phone browser UI (`v2.html`, `index.html`) untouched.
- **Shared Client Helpers (`utils/fileActions.ts`, `utils/targetResolver.ts`, `utils/time.ts`)**: Extracted reusable Trash/reveal/Finder actions, push/message target resolution, and compact relative/ETA/day formatters.

---

## [0.13.0] — 2026-12-21 — V2 Mac Interaction Polish (`main`)

### Added

- **Mac Drag-and-Drop Send (`DropOverlay.tsx`, `preload.ts`, `main.ts`)**: Full-window Finder drop overlay for V2 (`isExternalFileDrag` ignores internal text drags), preload `getPathForFile` (`webUtils?.getPathForFile` with Electron 27 `File.path` fallback), `app:validateDropPaths` rejecting folders/non-regular files, and 0/1/many target chip selection reusing `POST /api/push`.
- **Multi-Select & Recoverable Trash Batch Delete (`FileList.tsx`, `main.ts`, `files.ts`)**: Row checkboxes, Select All (with indeterminate state), Finder-style Shift-range and Cmd-toggle selection, bottom batch action bar (`Send to Phone`, `Delete`, `Clear`), batch native context menu (`app:showFileContextMenu`), resilient partial-failure reporting, and macOS Trash deletion via `app:trashFile` (`shell.trashItem`) + `DELETE /api/files/:id?registryOnly=1`.
- **Focus-Aware Toast Feedback (`uiStore.ts`, `ToastContainer.tsx`, `useDropLanController.ts`)**: Stackable `aria-live="polite"` toasts (capped at 4, `prefers-reduced-motion`-safe) for focused file receive (with **Reveal in Finder** via `app:showItemInFolder`), device connect/disconnect, push complete/failed/cancelled, batch delete results, clipboard copied, and drop rejections — avoiding duplicate notifications when unfocused.

### Changed

- **V2 Design Tokens & Accessibility (`index.css`, `V2DesktopApp.tsx`, `FileList.tsx`, `MessagesPanel.tsx`)**: Added 4/8px spacing tokens (`--space-*`), two V2 radii (`--v2-radius-sm`/`--v2-radius-lg`), role-scoped semantic colors (purple = primary action, green = status, red = destructive), WCAG AA `--v2-text-muted` (`#9d9dc4`), `tabular-nums`, `:focus-visible` outlines, icon tooltips, and explicit empty states for Files & Devices.

---

## [0.12.0] — 2026-12-21 — V2 Default & P2 Polish (`main`)

### Changed

- **V2 UI Default**: Merged `feature/ui-v2` into `main` and switched default `uiVersion` to `'v2'` across `electron/main.ts`, `server.ts`, `useDropLanController.ts`, and `SettingsDrawer.tsx` (`'v1'` Classic preserved in Settings).

### Added & Hardened

- **File List Search & Sort (`FileList.tsx`)**: Added filename filter input, empty-filter reset, and sort selector (`Newest`, `Oldest`, `Name A–Z/Z–A`, `Largest`, `Smallest`).
- **Multi-Upload Queue Summary (`UploadQueueSummary.tsx`, `browser-ui/v2.html`)**: Collapsed concurrent desktop uploads (`>1`) into an expandable `"Uploading N files"` summary bar and added mobile `#upload-summary` queue progress banner.
- **Native macOS File Context Menu & Thumbnails (`electron/main.ts`, `security.ts`, `FileList.tsx`)**: Added `app:showFileContextMenu` (`Menu.buildFromTemplate`: Open, Reveal in Finder, Send to Phone, Delete) on row right-click and `app:getFileThumbnail` (`nativeImage.createThumbnailFromPath` with 150-entry cache) for media previews.
- **Upload & Delete Scoping (`SEC-7`, `routes/upload.ts`, `routes/files.ts`)**: Bound chunk sessions to creating `droplan_device` (`403` for cross-device probe/resume/cancel) and restricted `DELETE /api/files/:id` to `isLocalhost` (`403` for remote clients).

---

## [0.11.0] — 2026-12-21 — Parallel V2 UI Redesign (`feature/ui-v2`)

### Added

- **V1 Isolation & Shared Controller (`packages/client`)**: Extracted all desktop state, Socket.IO handlers, chunked/push transfer tracking, and messaging callbacks into `hooks/useDropLanController.ts` and preserved V1 presentation cleanly in `components/v1/V1DesktopApp.tsx`.
- **Interface Version Switcher (`packages/types`, `packages/electron`, `packages/server`, `SettingsDrawer.tsx`)**: Added persisted `uiVersion` (`'v1'` — Classic | `'v2'` — Clean) in `settings.json`, localhost-only `GET /api/admin/ui-version` & `POST /api/admin/set-ui-version`, and live shell switching without restarting the server, resetting sessions, or interrupting active transfers.
- **V2 Mac Desktop UI (`components/v2/V2DesktopApp.tsx`)**: Streamlined connection sidebar (QR, online count, PIN digits, URL + copy, live connected device list & online status, host/folder footer) and uncluttered Files / Messages workspace.
- **V2 Mobile Browser UI (`packages/server/src/browser-ui/v2.html`)**: Added 3-tab bottom-navigation mobile layout (**Send Files**, **Messages** with **Send Text** + **Send Clipboard**, **Get Files**) with safe-area padding, keyboard-aware bottom-bar hiding, connection status pill, and full chunked upload/push/message compatibility.

---

## [0.10.0] — 2026-12-20 — Bidirectional Text & Clipboard Sharing (Mac ↔ Phone)

### Added

- **Shared Message Contract & Clipboard IPC (`@droplan/types`, `packages/electron`)**: Added `SharedMessage`, `SendMessagePayload`, `MAX_MESSAGE_BYTES` (64 KB), and allowlisted native `app:readClipboard` / `app:writeClipboard` Electron IPC handlers (`main.ts`, `security.ts`).
- **Device-Scoped Messages API (`packages/server`)**: Added `store/messageStore.ts` (bounded 100-message history with `id` deduplication and 64 KB UTF-8 validation) and `routes/messages.ts` (`GET /api/messages`, `POST /api/messages`, localhost-only `DELETE /api/messages`) emitting `message:received` and `messages:cleared` via Socket.IO.
- **Mac Messages Tab (`packages/client`)**: Added `Files` / `Messages` segmented workspace tabs (`App.tsx`) and `MessagesPanel.tsx` with text composer, **Send Clipboard**, multi-device target selector, sent/received cards, 1-click copy, unread badge + native notification, and clear history.
- **Phone Browser Messages (`browser-ui/index.html`)**: Added **Messages & Clipboard** section with live Socket.IO updates, reconnect catch-up via `/api/messages`, XSS-safe `textContent` rendering, and 1-tap **Copy** using `navigator.clipboard.writeText()` + `execCommand('copy')` fallback for plain HTTP LAN URLs.
- **Connected-Device Alerts & Message Ergonomics (`browser-ui/index.html`, `MessagesPanel.tsx`)**: Added arrival alerts defaulted ON (`Alerts On/Off` toggle with `Notification` API, audio chime, and `(N)` background tab badge on `file:push` / `message:received`), sticky header **Copy** button, `user-select: none` on chrome with `Cmd/Ctrl+A` scoped to individual message bodies, and icon-equipped touch-and-hold / right-click context menu (`Copy Selected` & `Copy Entire Message`).

---

## [0.9.0] — 2026-12-20 — Security Hardening & Reliability Fixes (P1 + P2)

### Security

- **Auth Rate Limiting & PIN Hardening (`SEC-3`)**: Added per-IP failure tracking (5 attempts → exponential lockout starting at 30s, `429` + `Retry-After`) on `POST /api/auth` and `GET /?c=`, switched PIN generation to `crypto.randomInt`, and PIN comparison to `crypto.timingSafeEqual`.
- **Socket.IO Room Scoping (`SEC-1`, `SEC-2`)**: Restricted `type=renderer` connections to loopback IPs (`isLocalhost`), added `'renderer'` and `'phones-auth'` rooms via `utils/socketRooms.ts`, and scoped `push:progress`, `push:status`, `server:connections`, and file/upload events so push tokens and file metadata never leak to unauthorized sockets.
- **Localhost Admin Guards (`SEC-4`)**: Enforced `isLocalhost(req.ip)` (`403`) on `GET /api/devices` and `POST /api/shutdown`.
- **Session-Bound Device Identity (`SEC-5`)**: Bound `deviceId` to `droplan_sess` server-side in `session.ts` and authorized `push.ts` against the session-bound ID.
- **Upload Hygiene (`SEC-7`)**: Rejected bare `.` / `..` filenames in `sanitizeName` (`upload.ts`).
- **Docs Sync (`SEC-6`)**: Reconciled `SECURITY.md` and `DECISIONS.md` to `SameSite=Lax` and updated `API.md`.

### Fixed & Improved

- **Dynamic LAN IP**: Recomputed `getLanIp()` inside `app:getServerInfo` (`electron/main.ts`) and added `focus`/`online` refresh in `QRPanel.tsx`.
- **Watcher Leak**: Stored startup `watchUploadDir()` watcher in `activeWatcher` (`fileStore.ts`) so changing download folders closes the previous watcher cleanly.
- **Multi-Tab Device Registry**: Updated `deviceStore.ts` to track `Set<string>` of socket IDs per `deviceId` and notify all open tabs.
- **PIN Length Wiring**: Passed `PIN_LENGTH` from `electron/main.ts` to server, added `GET /api/auth/config`, and made `auth.html` dynamically render 4 or 6 PIN boxes (`No PIN` falls back to 4-digit PIN until request-to-connect lands).
- **Range & Chunk Resilience**: Fixed RFC 9110 suffix range (`bytes=-N`) parsing in `streamFile.ts`, added 30-min idle TTL cleanup + `EXDEV` cross-volume fallback in `upload.ts`, and set infinite Socket.IO reconnect + timer cleanup in `App.tsx`.

---

## [0.8.0] — 2026-12-16 — Send-to-Phone Progress Bar & Sectioned Mac Layout

### Added

- **Send-to-Phone live progress & speed on Mac**: `streamFileWithRange` (`utils/streamFile.ts`) tracks bytes streamed on `GET /api/push/:token`, skips `<=64B` Safari Range probes, emits 1s-throttled `push:progress` (`PushProgressEvent`), and resets to `'waiting'` via `push:status` on mid-stream abort. Mac `App.tsx` displays a 2-line progress card with 4s rolling EMA speed and keeps `powerSaveBlocker` in `'transfer'` mode.

### Changed

- **Mac UI layout**: Replaced horizontal/mixed actions with dedicated vertical sections (**Send to Phone** and **Received Files**) and moved **Stop Sharing** to the titlebar action bar.

---

## [0.7.0] — 2026-12-08 — Rich Typography & Icon System

### Changed

- **Typography**: Switched desktop & phone UIs to offline-bundled **Montserrat** (`@fontsource/montserrat` 400–700) + **JetBrains Mono** (`@fontsource/jetbrains-mono` for PINs, URLs, paths). Removed `fonts.googleapis.com` dependency from `auth.html`; server serves `/fonts/*.woff2` statically for LAN phones.
- **Iconography**: Replaced all UI emojis and raw text glyphs across Electron (`lucide-react` + `FileTypeIcon.tsx` category-tinted file badges) and phone browser UI (`index.html` / `auth.html` inline Lucide SVGs + brand DropLAN SVG logo).

---

## [0.6.0] — 2026-12-07 — Send to Phone (Mac → Phone)

### Added

- **Send to Phone (`H1`)** — push any file from Mac to one or all connected phones ([SEND_TO_PHONE.md](./SEND_TO_PHONE.md)):
  - **Shared types (`@droplan/types`)**: `ConnectedDevice`, `PushOfferSummary`, `PushStatusEvent`, and `app:selectFiles` IPC channel
  - **Electron**: `app:selectFiles` native multi-file dialog (`main.ts`) + allowlist entry (`security.ts`)
  - **Server**: `pushStore.ts` (24-byte hex token, 15-min TTL, zero-copy `realpathSync` regular-file offers), `routes/push.ts` (`POST /api/push`, `GET /api/pushes`, `DELETE /api/push/:token` localhost-only; `GET /api/push/pending` & `GET /api/push/:token` Range-enabled & `droplan_device`-scoped), and shared `utils/streamFile.ts`
  - **Phone browser UI (`browser-ui/index.html`)**: `"Incoming from Mac"` card list with tap-to-save, dismiss, `file:push` / `push:cancelled` listeners, and reconnect sync via `GET /api/push/pending`
  - **Mac Electron UI**: `"📤 Send to Phone"` button, `SendToPhoneModal.tsx` device picker (auto-targets when 1 phone is connected), `FileList.tsx` `📲` quick-send row action, and outgoing push status strip (`push:status`)

---

## [0.5.0] — 2026-07-01 — Resilient Uploads & Phone Reconnection

### Fixed

- **Premature "file received" on partial uploads**: `fs.watch` was firing during multer's write, registering the file before it was complete. Fixed with an `activeUploads` Set in `fileStore.ts` — the watcher skips any path currently being written by multer.
- **Partial files saved after abort**: Added `req.on('close')` detection in the upload route. When the connection drops mid-upload, multer-written partial files are deleted from disk, `upload:error` is emitted, and `file:received` is never sent.
- **Phone shows disconnected with no recovery path**: The phone browser now has a full reconnection overlay (frosted glass + spinner) with Socket.IO auto-retry. After 5 failed attempts a "Reload page" button appears. On reconnect the upload zone is re-enabled and a "✓ Reconnected" toast shows.
- **Session expiry after DropLAN restart**: XHR 401 responses on `/api/upload` are now intercepted — the reconnect overlay switches to "Session expired" mode with a reload prompt.

---

## [0.4.0] — 2026-07-01 — Device Count Fix & Upload Error Handling

### Fixed

- **`ERR_HTTP_HEADERS_SENT` / device count stuck at 0 (KI-3)**: Root cause was `server.on('request', app)` — Socket.IO polling requests hit both the Socket.IO internal handler and Express, causing double header writes, broken polling, and phones never reaching a stable connected state. Fixed by using a mutable-handler pattern: `createServer((req,res) => handler(req,res))` with the Express app swapped in after `io` is ready. Socket.IO now intercepts `/socket.io/*` before Express sees those requests.
- Phone browser transport order changed to `['polling', 'websocket']` so the session cookie is reliably present on the first socket handshake (mobile Safari doesn't always forward cookies in WS upgrade headers).

### Added

- **Upload error handling** — multer errors and disk/OS errors are now caught by a dedicated Express error handler in `upload.ts`:
  - Error codes handled: `ENOSPC` (disk full), `EACCES`/`EPERM` (permission denied), `EROFS` (read-only volume), `LIMIT_FILE_SIZE` (file too large)
  - Emits `upload:error` socket event with a user-friendly message
  - **Phone browser**: shows an error toast via `upload:error` socket listener
  - **Electron UI**: shows a dismissible red banner in the content area (auto-hides after 8 seconds)

---

## [0.3.0] — 2026-06-29 — Settings Panel & Logo Fix

### Added

- **Settings panel** (`⚙` button in titlebar) — slide-in drawer with:
  - **Download folder** — native folder picker; change takes effect immediately (no restart). Server reseeds the file registry and all clients receive the updated list via `files:reset` socket event.
  - **Launch at Login** toggle — calls `app.setLoginItemSettings` immediately.
  - **PIN mode selector** — 4-digit (default), 6-digit, or No PIN. No-PIN shows a notice explaining the future request-to-connect flow. Changes take effect on next server restart.
- **`AppSettings`** type in `@droplan/types` — persisted to `~/Library/Application Support/DropLAN/settings.json`
- **`POST /api/admin/set-download-folder`** — localhost-only endpoint called by Electron when folder changes; calls `setUploadDir` + `fileStore.changeWatchDir`
- **`fileStore.changeWatchDir`** — closes old `fs.watch` watcher, clears registry, reseeds from new dir, emits `files:reset` to all clients
- **Logo unified** — titlebar now uses the `DropLANLogo` SVG component (WiFi arc + water drop, purple gradient) matching the `.app` icon; replaced the mismatched 📡 emoji

### Fixed

- Removed stale `@tailwind` directives from `index.css` (project uses vanilla CSS)
- Removed leftover `console.log` in `QRPanel.tsx` and `App.tsx`
- `app:openDownloadFolder` IPC now opens the user-configured folder instead of the hardcoded `~/Downloads/DropLAN`

---

## [0.2.0] — 2026-06-27 — Session Authentication

### Added

- **4-digit PIN authentication** (`packages/server/src/session.ts`)
  - `SESSION_CODE` generated at startup, logged as `Session PIN: XXXX`
  - `POST /api/auth` — validates PIN, sets `droplan_sess` + `droplan_device` cookies
  - `GET /api/session-code` — localhost-only endpoint for Electron to read PIN
- **Phone auth page** (`browser-ui/auth.html`) — dark-themed PIN entry with 4 split-box inputs, auto-advance, shake animation on error, success overlay
- **Auto-auth via QR** — QR code URL now embeds PIN as `?c=XXXX`; scanning sets session cookie + redirects to upload page
- **Session middleware** (`middleware/requireAuth.ts`) — protects all `/api/*` routes; localhost unconditionally trusted
- **Socket.IO auth middleware** — phones require valid session cookie in WebSocket upgrade headers; `type=renderer` connections always allowed
- **Device registry** (`store/deviceStore.ts`) — tracks connected phones by stable UUID; foundation for future "send to phone"
- **`GET /api/devices`** — returns list of connected devices (localhost-only)
- **PIN display in QR panel** — Electron UI shows 4 large digit boxes with "No camera? Enter this code" hint
- **`sessionCode` in `ServerInfo`** IPC type

### Fixed

- Build script `cp -r src/browser-ui` → `cp -r src/browser-ui/.` — prevents directory nesting on second builds
- **PIN `0000` bug** — `fetchSessionCode()` changed from `http://localhost:3000` to `http://127.0.0.1:3000/api/session-code`. On macOS `localhost` resolves to `::1` (IPv6) but Express binds to `0.0.0.0` (IPv4 only), causing `ECONNREFUSED` on all retries. Additionally, the retry loop now resolves to `''` on failure instead of `'0000'`, so only a genuine 4-digit response breaks the loop. Fix confirmed in `packages/electron/src/main.ts`.

---

## [0.1.5] — 2026-06-21 — Dock Badge & Connection Tracking

### Added

- **Unread file badge** on macOS Dock — increments per `file:received`, resets on window focus
- **Socket type tagging** — renderer connects with `query: { type: 'renderer' }`, phone with `query: { type: 'phone' }`; server counts only phones for device badge
- **`app:setDockBadge` IPC** — renderer calls this to update Dock badge label

### Fixed

- Electron renderer was being counted as a connected device

---

## [0.1.4] — 2026-06-17 — File Preview & UX Fixes

### Changed

- **Preview button** now opens file in default app (`shell.openPath(filePath)`) instead of revealing the folder
- **Open folder** icon retained separately to reveal the `DropLAN` folder in Finder

### Fixed

- Duplicate file shown on upload — `registerFile()` now uses upsert logic (same filename → update existing)
- Removed "Local URL" row from sidebar (was confusing; phones need QR not a raw URL)

---

## [0.1.3] — 2026-06-15 — Real-time File Watcher

### Added

- `fs.watch` watcher on `~/Downloads/DropLAN` — files dropped via Finder or AirDrop appear in the UI without restarting the server
- Hidden files (`.DS_Store`, `._*`, etc.) filtered from file list and watcher events

---

## [0.1.2] — 2026-06-10 — Electron Build Fixes

### Fixed

- `npm run package:mac` DMG now builds correctly
- `app:revealFile` opens file directly in default app
- App icon (`icon.icns`) added

---

## [0.1.1] — 2026-06-07 — Core File Transfer

### Added

- `POST /api/upload` — multer, multi-file, 500 GB limit, progress tracking via Socket.IO
- `GET /api/files`, `DELETE /api/files/:id`, `GET /api/files/:id/download` (range-request support)
- `file:received` Socket.IO event → Electron UI file list updates in real time
- QR code display in Electron sidebar
- mDNS advertisement via `bonjour-service`
- Delete confirmation dialog
- Upload progress bar with filename

---

## [0.1.0] — Initial scaffold

- Electron + React + Express monorepo setup
- `npm workspaces` with `packages/server`, `packages/client`, `packages/electron`, `packages/types`
- `concurrently` dev script
- `electron-builder` packaging config
- TypeScript ESM throughout
