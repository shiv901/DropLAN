# Folder Structure

```
droplan/
├── .github/
│   ├── workflows/
│   │   ├── ci.yml                 ← Ubuntu verification + audit & macOS Playwright E2E workflow
│   │   └── release.yml            ← tag/manual release build: signed Android APK, arm64 Mac DMG & checksums
│   ├── dependabot.yml             ← weekly npm (minor/patch grouped) & GitHub Actions updates
│   └── copilot-instructions.md    ← short pointer to GEMINI.md & docs/
├── docs/                          ← project documentation (this folder)
├── packages/
│   ├── server/
│   │   ├── src/
│   │   │   ├── server.ts          ← Express app factory, auth routes, socket setup
│   │   │   ├── main.ts            ← server entrypoint (calls startServer)
│   │   │   ├── session.ts         ← PIN/QR tokens, sessions, brute-force budgets & device approval
│   │   │   ├── config.ts          ← port from env
│   │   │   ├── logger.ts          ← structured console logger
│   │   │   ├── middleware/
│   │   │   │   ├── requireAuth.ts          ← approved cookie validation & local secret check (`403 pending`)
│   │   │   │   └── requireAndroidBearer.ts ← HTTPS Bearer token validation (`401` on HTTP creds)
│   │   │   ├── security/
│   │   │   │   ├── csp.ts         ← startup SHA-256 hash CSP builder
│   │   │   │   ├── localAccess.ts ← timing-safe secret, Host allowlist, zero-CORS/Origin & HTTPS guards
│   │   │   │   ├── pushGrants.ts  ← single-use opaque pg_... path grants for POST /api/push
│   │   │   │   ├── tlsCert.ts     ← ECDSA P-256 cert/key persistence & SPKI pin computation (`0o600`)
│   │   │   │   └── x509Lib.ts     ← bundled `@peculiar/x509` + `reflect-metadata` entry
│   │   │   ├── routes/
│   │   │   │   ├── upload.ts      ← POST /api/upload & /api/upload/chunk (bounds, statfs, quarantine)
│   │   │   │   ├── files.ts       ← GET /api/files, /:id/location, /:id/download, DELETE
│   │   │   │   ├── push.ts        ← POST /api/admin/push-grants, POST /api/push (grantIds/fileIds only), GET /api/push/:token, pending/cancel
│   │   │   │   ├── messages.ts    ← GET/POST/DELETE /api/messages (Mac ↔ phone text/clipboard)
│   │   │   │   └── info.ts        ← GET /api/info
│   │   │   ├── store/
│   │   │   │   ├── fileStore.ts          ← in-memory file registry, lstat/containment disk seed, fs.watch
│   │   │   │   ├── deviceStore.ts        ← browser vs Android client registry (`clientType`, separate IDs)
│   │   │   │   ├── trustedDeviceStore.ts ← persisted paired Android SHA-256 token hashes (`0o600`)
│   │   │   │   ├── messageStore.ts       ← bounded in-memory message history (Mac ↔ phone)
│   │   │   │   └── pushStore.ts          ← in-memory Mac → phone push offer tokens (TTL)
│   │   │   ├── utils/
│   │   │   │   ├── androidApk.ts    ← regular non-symlink signed Android APK resolver
│   │   │   │   ├── pathContainment.ts ← lstat + canonical realpath download-folder containment guard
│   │   │   │   ├── quarantine.ts  ← macOS com.apple.quarantine xattr helper
│   │   │   │   ├── rateLimit.ts   ← sliding-window device rate limiters (messages / uploads)
│   │   │   │   ├── socketRooms.ts ← Socket.IO room routing helpers
│   │   │   │   └── streamFile.ts  ← shared O_RDONLY | O_NOFOLLOW HTTP Range streaming helper
│   │   │   └── browser-ui/
│   │   │       ├── favicon.svg    ← DropLAN browser tab favicon SVG
│   │   │       ├── index.html     ← V1 phone web UI (frozen fallback, vanilla HTML/JS/CSS)
│   │   │       ├── v2.html        ← V2 mobile web UI (Transfers + Mac files, timeline cards, state machine)
│   │   │       ├── pending.html   ← phone device-approval waiting/denied/expired page
│   │   │       └── auth.html      ← V2-styled dynamic 4/6-digit PIN entry & lockout page
│   │   └── package.json           ← build: tsc, copy browser-ui + Montserrat/JetBrains Mono fonts + esbuild
│   │
│   ├── client/
│   │   ├── src/
│   │   │   ├── App.tsx            ← V1/V2 shell switcher + shared modals
│   │   │   ├── hooks/
│   │   │   │   ├── useDropLanController.ts ← shared state, Socket.IO & transfer logic
│   │   │   │   └── useActivityFeed.ts      ← normalized newest-first V2 Transfers selector, grouping & filters
│   │   │   ├── utils/
│   │   │   │   ├── connectionNotifier.ts   ← 4s disconnect grace timer & connect/disconnect toast deduplication
│   │   │   │   ├── fileActions.ts          ← shared Trash delete, reveal & Finder actions
│   │   │   │   ├── ipcTransport.ts         ← renderer IPC HTTP proxy & Socket.IO event bridge (Zero-CORS)
│   │   │   │   ├── targetResolver.ts       ← shared device target resolution (0/1/many)
│   │   │   │   ├── time.ts                 ← relative timestamps, ETA & day separators
│   │   │   │   └── url.ts                  ← safe http/https URL detection for text rows
│   │   │   ├── components/
│   │   │   │   ├── v1/V1DesktopApp.tsx ← preserved V1 classic desktop shell
│   │   │   │   ├── v2/
│   │   │   │   │   ├── V2DesktopApp.tsx    ← clean V2 desktop shell (Transfers workspace + composer)
│   │   │   │   │   ├── CollapsibleQrCard.tsx ← compact Connect card (title, online count, PIN & Connect modal trigger)
│   │   │   │   │   ├── FeedFilters.tsx     ← All/Files/Text filter, search & overflow menu
│   │   │   │   │   ├── ActivityFeed.tsx    ← newest-first Transfers list, scroll preservation, pagination & selection
│   │   │   │   │   ├── TransferGroupCard.tsx ← collapsible 5s received / batchId sent group cards w/ header checkbox
│   │   │   │   │   ├── ActivityItemRow.tsx ← left/right directional cards (green left / purple right, 80% / @container 100%)
│   │   │   │   │   ├── ReceivedFileActions.tsx ← row Preview + Copy buttons + keyboard-accessible ⋯ menu w/ live Send-to candidates
│   │   │   │   │   ├── ApprovalPrompt.tsx  ← universal floating top-center approval prompt (highest z-index)
│   │   │   │   │   ├── ConnectPhoneModal.tsx ← tabbed Browser | Android app QR modal (lazy per-tab tokens, 60s rotation, focus trap)
│   │   │   │   │   └── Composer.tsx        ← bottom text/Paste/Attach & drop bar
│   │   │   │   ├── DropLANLogo.tsx ← SVG brand mark
│   │   │   │   ├── DropOverlay.tsx ← full-window V2 Finder drag-and-drop overlay
│   │   │   │   ├── FileTypeIcon.tsx ← Lucide file-category badge icons
│   │   │   │   ├── QRPanel.tsx    ← QR image, PIN digit display, device count badge
│   │   │   │   ├── FileList.tsx   ← V1 file list with sort/filter, thumbnails, multi-select & batch Trash
│   │   │   │   ├── SendToPhoneModal.tsx ← device picker modal for Mac → phone push
│   │   │   │   ├── MessagesPanel.tsx    ← V1 bidirectional text & clipboard panel
│   │   │   │   ├── StatusBar.tsx  ← top bar (server status, stop button)
│   │   │   │   ├── ToastContainer.tsx   ← stackable focus-aware toast notifications
│   │   │   │   └── UploadQueueSummary.tsx ← compact multi-upload summary bar
│   │   │   ├── api/
│   │   │   │   └── client.ts      ← typed fetch wrappers for Express API
│   │   │   ├── stores/
│   │   │   │   ├── appStore.ts    ← Zustand: app-level state
│   │   │   │   ├── transferStore.ts← Zustand: upload progress
│   │   │   │   └── uiStore.ts     ← Zustand: UI state
│   │   │   └── index.css          ← all styles (no Tailwind; vanilla CSS with custom props)
│   │   └── vite.config.ts
│   │
│   ├── electron/
│   │   ├── build/                 ← app icons (icon.icns, icon.png, icon.svg, trayTemplate*.png)
│   │   ├── afterPack.mjs          ← electron-builder hook flipping 6 production Electron fuses (staged on macOS)
│   │   └── src/
│   │       ├── main.ts            ← lifecycle, IPC handlers, app://droplan protocol, fetchSessionCode, QR gen
│   │       ├── mainTransport.ts   ← Zero-CORS main-process HTTP proxy (app:apiRequest, app:pushFiles) & Socket.IO relay
│   │       ├── pathGrants.ts      ← single-use opaque mp_... path grants for picked/dropped Mac files
│   │       ├── hardening.ts       ← CSP builder (connect-src 'self'), navigation/redirect allowlist & app:// asset resolver
│   │       ├── fileIpc.ts         ← fileId lookup + main-process realpath/lstat & dangerous-open guard
│   │       ├── preload.ts         ← contextBridge: exposes window.electron to renderer (esbuild-bundled)
│   │       ├── settingsSync.ts    ← syncs persisted settings.json (PIN length, approval, folder) on dev/restart
│   │       ├── security.ts        ← IPC channel allowlists & main-frame caller authorization guard
│   │       ├── externalUrl.ts     ← URL scheme validation & http confirmation dialog
│   │       └── audit.ts           ← live runtime WebPreferences, guard & Electron fuse audit helpers
│   │   └── package.json           ← build: tsc + esbuild bundle preload.js for sandbox: true
│   │
│   └── types/
│       └── src/
│           ├── ipc.ts             ← IpcInvokeChannels, IpcSendChannels, ServerInfo, ReceivedFile
│           ├── safety.ts          ← shared sanitizeFileName & dangerous-extension classifier
│           └── index.ts           ← SharedMessage, ActivityItem, upload/push/device types
│
├── android/                       ← native Kotlin + Jetpack Compose Android app (outside workspaces)
│   ├── gradle/libs.versions.toml  ← pinned AGP 9.5.3, Kotlin 2.5.0, Compose BOM 2026.12.00, OkHttp 5.5.1
│   ├── app/src/main/java/com/droplan/android/
│   │   ├── data/                  ← Models, ShareIntentParser, DropLanRepository, DownloadsSaver
│   │   ├── network/               ← DropLanHttpClient, DropLanSocketClient, PairUriParser, MdnsDiscovery, NetworkMonitor, ReconnectController, UploadSpeedTracker, UploadRetryPolicy, DeviceNameProvider
│   │   ├── security/              ← SpkiPinningTls, KeystoreTokenStore, FilenameSanitizer
│   │   ├── service/               ← DropLanConnectionService (FGS + transfer locks), TransferNotificationManager (background/sleep transfer alerts)
│   │   ├── ui/                    ← PairingScreen (CameraX+ZXing), SavedMacsScreen (Home), TransfersScreen, MacFilesScreen, DoubleBackExitTracker, Components, DropLanTheme
│   │   └── res/                   ← splash_background, adaptive icons, themes (incl. values-v31 splash)
│   ├── app/src/test/              ← JVM unit tests (SPKI pinning, URI parsing, sanitizer, Keystore store, reconnect, grouping)
│   └── app/src/androidTest/       ← Keystore hardware encryption & emulator DropLanE2ETest against real Node server
│
├── dist/                          ← compiled output (gitignored)
│   ├── server/
│   │   └── browser-ui/            ← copied from packages/server/src/browser-ui/
│   ├── client/
│   └── electron/
│
├── e2e/                           ← Playwright E2E tests (mobile browsers + Electron + security)
│   ├── helpers/auth.ts            ← shared QR token + Mac approval E2E auth helpers
│   ├── csp-batch3.spec.ts         ← Chromium & WebKit strict CSP checks across all 4 HTML pages
│   ├── push-groups.spec.ts        ← Phone V2 push/upload grouping, clock expiry, reconnect, download flows
│   ├── mac-transfers.spec.ts      ← Mac V2 Transfers feed, alignment, groups, Composer, QR timers, IPC & restart
│   ├── security-batch1.spec.ts    ← Hostile cross-origin attack, F-02 bad-% upload & F-03 V1 XSS regression
│   ├── security-batch2.spec.ts    ← F-06 quarantine/Quick Look/dangerous Open/V1 regression & F-08 symlink/413/507
│   ├── security-batch3.spec.ts    ← F-04/F-05/F-09/F-11 E2E (6-digit PIN, approval, Disconnect, ?q=, 0600, logs)
│   ├── security-batch4.spec.ts    ← F-07 E2E (sandbox, app://droplan CSP, nav/popup/permission locks, runtime audit)
│   └── android-protocol.spec.ts   ← Pinned HTTPS :3443 TLS SPKI, pairing/approval, transfers, restart & Forget E2E
├── playwright.config.ts           ← Playwright mobile Chromium/WebKit, Electron & security projects
├── scripts/
│   ├── android-gradle.mjs         ← builds debug/release Android APKs and installs via ADB
│   ├── clean.mjs                  ← workspace build artifact cleaner
│   ├── dev.mjs                    ← local secret generator + concurrently launcher
│   ├── free-ports.mjs             ← DropLAN-owned port guard
│   ├── stage-android-apk.mjs      ← stages optional signed Android APK into dist/server/assets/
│   ├── test-android.mjs           ← Android JVM unit + headless emulator E2E orchestrator
│   ├── verify-packaged.mjs        ← post-package binary fuse, RUN_AS_NODE & DropLAN.app smoke check
│   └── version-set.mjs            ← aligns version across all workspaces
├── build/                         ← electron-builder output (.dmg, .app)
├── package.json                   ← workspace root; dev/build/package scripts
└── tsconfig.json                  ← base TS config
```

## Key Build Artifacts

| Source                   | Output           | Notes                                                   |
| ------------------------ | ---------------- | ------------------------------------------------------- |
| `packages/server/src/`   | `dist/server/`   | `tsc` + `cp -r src/browser-ui/. dist/server/browser-ui` |
| `packages/client/src/`   | `dist/client/`   | `vite build`                                            |
| `packages/electron/src/` | `dist/electron/` | `tsc`                                                   |
| All of `dist/`           | `build/*.dmg`    | `electron-builder` bundles everything                   |
