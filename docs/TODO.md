# DropLAN — TODO & Roadmap

> Living roadmap derived from codebase inspection across `packages/server`, `packages/client`, `packages/electron`, `packages/types`, and `browser-ui`.
> Related docs: [ARCHITECTURE.md](./ARCHITECTURE.md) · [API.md](./API.md) · [SECURITY.md](./SECURITY.md) · [STATE_MANAGEMENT.md](./STATE_MANAGEMENT.md) · [DECISIONS.md](./DECISIONS.md) · [SEND_TO_PHONE.md](./SEND_TO_PHONE.md)

---

## Severity & Priority System

| Severity          | Priority        | Definition                                                                                                                                                   |
| ----------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **P0 – Critical** | 🔴 Critical     | Security vulnerability, data loss/corruption, unauthorized access, or a core transfer failure affecting normal use. Fix before the next release.             |
| **P1 – High**     | 🟠 High         | Major feature broken, frequent connection/transfer failures, authentication problems, or significant reliability issues. Fix before the next stable release. |
| **P2 – Medium**   | 🟡 Medium       | Non-blocking bugs, inconsistent UX, recoverable edge cases, or important improvements with workarounds.                                                      |
| **P3 – Low**      | 🟢 Low / Future | Cosmetic issues, convenience improvements, optional features, and enhancements that do not affect core functionality.                                        |

---

## 1. 🔴 Critical (P0)

_No confirmed P0 unauthenticated remote file-read or data-loss vulnerabilities currently open; core file transfer works. See **Security Review & Hardening** for confirmed P1/P2 gaps and **Reliability & Connection Hiccups** for active P1 bugs._

### Completed Critical Fixes

- [x] **Retry on failed large file upload** — resumable 8 MB chunked uploads (`/api/upload/chunk`, `/api/upload/complete`, `DELETE /api/upload/chunk/:uploadId`), disabled Node 5-min `requestTimeout`/`timeout`, partial cleanup & `activeUploads` guard on abort/error, auto-retry + manual `↻ Resume (pct%)` / Dismiss, max-2 queue, `File` readability check.

---

## 2. 🟠 High Priority (P1) — Security Hardening & Reliability Fixes

Fix before the next stable release. (Detailed evidence and behaviour notes are in Sections 6 & 7 below.)

- [x] **[P1] Rate-limit `POST /api/auth` & `GET /?q=` + global failure budget & `/64` IPv6 (`F-05`)** — per-source backoff, global lockout (`>20` in `10m`) and automatic PIN rotation (`>=50` in `1h`), `10,000`-cap `authAttempts` sweep, and 6-digit default live-switchable PIN (`session.ts`, `server.ts`).
- [x] **[P1] Mac new-device approval gate, single-use QR `?q=` tokens & `Disconnect` (`F-04`, `F-05`)** — default-ON `pending.html` flow (`Allow`/`Deny`/`Block`), single-use `90s` QR tokens (`app:refreshQr`), and device `Disconnect` (`session:expired`).
- [x] **[P1] Security headers, strict SHA-256 CSP, session TTLs & socket caps (`F-09`, `F-11`)** — `nosniff`/`DENY`/`no-referrer`/`no-store`/SHA-256 CSP across all 4 pages, `24h`/`12h`/`10`-session limits, `5`/`20`/`10s`/`100 KB` Socket.IO limits, per-device message/upload rate limits, bounded stores, `0o700`/`0o600` settings file modes, and dev-only PIN logging.
- [x] **[P1] Electron 45 upgrade, `sandbox: true`, `app://droplan`, guards, CSP & fuses (`F-07`)** — upgraded `electron` to `45.8.2` (`electron-builder` `^26.18.1`, `@electron/fuses` `^2.1.3`), bundled `preload.js` w/ `sandbox: true`, switched renderer to `app://droplan` (removing `Origin: null`/`file://`), enforced navigation/window/permission/DevTools/CSP guards, replaced hardcoded `audit.ts` with live evaluation, flipped all 6 fuses in `afterPack.mjs`, and added `npm run verify:packaged`.
- [x] **[P1] Restrict Socket.IO `type=renderer` and stop broadcasting push tokens to all sockets** — superseded & hardened in **F-01** (`0.16.2`): `io.use` requires loopback IP **and** timing-safe per-launch `auth.token` (`DROPLAN_LOCAL_SECRET`), `allowRequest` enforces `Host` + `Origin`, renderers join `'renderer'`, authenticated phones join `'phones-auth'`, and `push:progress`/`push:status`/`server:connections` emit only to `'renderer'`.
- [x] **[P1] Enforce localhost-only + per-launch secret on admin endpoints** — `requireLocalAdmin` (`security/localAccess.ts`) requires loopback IP **and** timing-safe `X-DropLAN-Token` (`401` on loopback without secret, `403` off-loopback) on `/api/session-code`, `/api/devices`, `/api/shutdown`, `/api/admin/*`, `/api/push*`, `DELETE /api/files/:id`, and `DELETE /api/messages`.
- [x] **[P1/Security] Main-process path grants for `POST /api/push`** — completed alongside Zero-CORS (`pathGrants.ts`, `pushGrants.ts`, `routes/push.ts`, `mainTransport.ts`): Electron main issues opaque one-time `mp_...` grants for `app:selectFiles` and `app:validateDropPaths` (while received files pass `fileId`s), `POST /api/admin/push-grants` mints one-time server `pg_...` grants, and `POST /api/push` accepts `grantIds` / `fileIds` and rejects raw `filePaths` (`400`).
- [x] **[P2] Zero-CORS renderer transport (Option 2)** — completed (`mainTransport.ts`, `ipcTransport.ts`, `security.ts`, `hardening.ts`, `localAccess.ts`, `server.ts`): removed `app:getLocalSecret` and `localAuth.ts`, proxied renderer HTTP (`app:apiRequest`) & Socket.IO (`app:socketConnect` / `server:event`) through main-process IPC (`mainWindow.webContents.mainFrame` guarded), tightened production CSP to `connect-src 'self'`, and removed all CORS headers from Express (`OPTIONS` & cross-origin `app://droplan` / Vite origins return `403`).
- [x] **[P1] Recompute LAN IP dynamically instead of caching at startup** — `getLanIp()` runs per `app:getServerInfo` call (`electron/main.ts`) and `QRPanel.tsx` refreshes on window `focus`/`online`.
- [x] **[P1] Close initial `fs.watch` watcher when download folder changes** — `watchUploadDir()` closes any prior `activeWatcher` and stores the new watcher in `activeWatcher` (`fileStore.ts`).

### Completed High Priority

- [x] **Settings panel** — slide-in drawer (`SettingsDrawer.tsx`): live download folder change, Launch at Login toggle, PIN length selector (UI persisted; server wiring tracked below under P2).
- [x] **Error handling on upload failures** — `upload.ts` maps `ENOSPC`, `EACCES`, `EPERM`, `EROFS`, `LIMIT_FILE_SIZE` → `upload:error` toast on phone + dismissible banner on Mac.

---

## 3. 🟡 Medium Priority (P2)

### Next Secondary Feature: Bidirectional Text & Clipboard Sharing (Mac ↔ Phone)

> Scheduled after stabilizing the P1 security/reliability items above. Designed as a lightweight local-network text & clipboard utility — not a heavyweight chat platform.

- [x] **[P2] Bidirectional Text & Clipboard Sharing (Mac ↔ Phone)** — completed in v0.10.0 (`messageStore.ts`, `/api/messages`, Socket.IO `message:received` / `messages:cleared`, `app:readClipboard` / `app:writeClipboard` IPC, `MessagesPanel.tsx`, and phone UI Messages section with `execCommand` HTTP clipboard fallback).
- [ ] **[P2] Multi-scan QR window option vs single-use token (`F-04` trade-off)** — evaluate allowing repeated scans within the short QR TTL (`90s`, still requiring Mac approval per scan and invalidated immediately on **New code**) vs strict single-use tokens (`consumeQrToken`/`consumePairingToken`) to balance UX retry convenience against LAN replay exposure.
- [ ] **[P2/P3] Pre-authorized Browser `"Copy invite link"` (auto-PIN & optional auto-approve)** — keep **Copy address** clean (`http://<lanIp>:<port>`) while adding an explicit opt-in invite action minting a signed single-use `?q=` URL that skips the PIN prompt (and optionally skips per-device Mac confirmation since the Mac user intentionally copied/shared it), without putting static PINs in URLs.
- [ ] **[P2/P3] Delete individual text messages across all clients (Mac, Phone Web, Android)** — add `DELETE /api/messages/:id`, `message:deleted` Socket.IO event, per-device deletion authorization, and row delete actions on Mac V1/V2, phone web (`v2.html`/`index.html`), and Android _(requires revisiting the `"Editing or deleting individual texts"` exclusion in [PRODUCT_PRINCIPLES.md](./PRODUCT_PRINCIPLES.md))_.
- [x] **[P2] Serve installable signed Android APK in Browser UI for Android clients** — added HTTP-only `requireAuth` routes `GET /api/android/apk/info` & `GET /api/android/apk` (`utils/androidApk.ts` w/ regular non-symlink `.apk` checks, `nosniff`, `Cache-Control: no-store`), `scripts/stage-android-apk.mjs` + `electron-builder.yml` `server/assets` bundling, and dismissible `"DropLAN for Android"` banner in `v2.html` shown strictly for Android user-agents when an APK is present.
- [x] **[P2] GitHub Actions CI release build artifacts (Mac `.dmg` & signed Android `.apk`)** — added `.github/workflows/release.yml` (`build-android` → `build-macos` w/ `verify:packaged` + bundled APK → `publish-release` w/ `.dmg`, `DropLAN-<version>-android.apk`, and `SHA256SUMS.txt` on `v*` tags & manual dispatch).

### Other P2 Improvements & Edge-Case Fixes

- [x] **[P2] Wire `pinLength` setting (`0 | 4 | 6`) to server & `auth.html`** — `main.ts` passes `PIN_LENGTH`, `session.ts` supports 4- or 6-digit PINs (falling back to 4 when `0`), `fetchSessionCode` accepts `/^\d{4,6}$/`, `GET /api/auth/config` + `auth.html` render 4/6 inputs dynamically, and `SettingsDrawer.tsx` clarifies `No PIN` fallback.
- [x] **[P2] Bind `droplan_device` identity to `droplan_sess` server-side** — `createSession(deviceId)` binds `deviceId` in `session.ts`, and `push.ts` authorizes against `getSessionDeviceId(sessToken)`.
- [x] **[P2] Handle multi-tab / multi-socket device tracking cleanly** — `deviceStore.ts` tracks `socketIds: Set<string>` per `deviceId` and removes device only when its last socket disconnects.
- [x] **[P2] Fix `streamFileWithRange` suffix ranges (`bytes=-500`) & upload `cleanupTempDir` idle expiry** — `streamFile.ts` parses RFC 9110 suffix ranges, `upload.ts` adds 30-min `pruneIdleChunkSessions`, `EXDEV` fallback on `renameSync`, and rejects `.`/`..` in `sanitizeName`.
- [x] **[P2] Client notifications for connected devices (Android, iOS, other laptops)** — browser UI defaults `Alerts On` (`localStorage`-persisted, `Notification` API requested on first gesture where supported + Web Audio chime + background `(N)` tab badge on `file:push` / `message:received`). Note: true background **Web Push (`PushManager` / Service Worker)** is blocked by browser security on plain `http://` LAN IPs and requires HTTPS + FCM/APNs; native OS/lock-screen push on mobile is tracked under **Native Kotlin Android APK** (and future Local TLS **P3**).
- [x] **[P2] Message copy & scoped selection UX on connected devices (`browser-ui/index.html` + Mac)** — sticky card header **Copy** button, `user-select: none` on UI chrome with scoped `Cmd+A` / `Ctrl+A` restricted to the focused message body, and touch-and-hold / right-click context menu (`Copy Selected` / `Copy Entire Message` with icons) preserving `textContent` XSS sanitization.
- [x] **[P2] Sort & filter file list** — `FileList.tsx` (`filterAndSortFiles`) adds case-insensitive substring search and sort order (`Newest`, `Oldest`, `Name A–Z/Z–A`, `Largest/Smallest`).
- [x] **[P2] Multiple upload queue summary UI** — `UploadQueueSummary.tsx` (V1 & V2 Mac) collapses >1 concurrent uploads into a single `"Uploading N files"` summary bar with expandable details; `v2.html` adds `#upload-summary` banner (`"Uploading N files (M queued)"`).
- [x] **[P2] Image/video thumbnails** — lazy macOS `nativeImage.createThumbnailFromPath` IPC (`app:getFileThumbnail` with 150-entry LRU cache) in `electron/main.ts` rendered in `FileList.tsx` with `<FileTypeIcon />` fallback.
- [x] **[P2] Right-click context menu** — native macOS context menu on file rows (`app:showFileContextMenu` via `Menu.buildFromTemplate`: Open, Reveal in Finder, Send to Phone, Delete / batch Send & Move to Trash).
- [x] **[P2] Multi-select & batch delete** — row checkboxes, Select All, Shift-range & Cmd-toggle selection, bottom batch bar, and recoverable macOS Trash deletion (`app:trashFile` + `DELETE /api/files/:id?registryOnly=1`) with partial-failure reporting (`FileList.tsx`).
- [x] **[P2] Reconcile `SECURITY.md` / `DECISIONS.md` cookie docs (`SameSite=Lax`)** — updated both docs to match `server.ts` (`SameSite=Lax`) and new security controls.

### Completed Medium Priority

- [x] **Upload progress & speed UX (mobile + Mac)** — 2-line cards, 1s throttle, 4s rolling EMA speed (`>= KB/s`).
- [x] **Send-to-Phone progress & speed on Mac** — `streamFileWithRange` emits 1s-throttled `push:progress`, skips `<=64B` Safari probes, resets to `'waiting'` on abort; Mac UI uses stacked **Send to Phone** & **Received Files** sections.
- [x] **Rich UI typography & Lucide icon system** — offline `@fontsource/montserrat` + `@fontsource/jetbrains-mono` + `lucide-react` / inline SVGs across Electron & phone UI.
- [x] **Device count badge** — fixed (KI-3) via mutable HTTP handler + polling-first phone transport.
- [x] **[P2/UI] Parallel DropLAN V2 UI (`feature/ui-v2`)** — preserved V1 (`V1DesktopApp.tsx`, `browser-ui/index.html`) alongside V2 (`V2DesktopApp.tsx`, `browser-ui/v2.html`), shared `useDropLanController.ts`, and persisted `uiVersion` selector (`V1 — Classic` | `V2 — Clean`) in `SettingsDrawer.tsx` without restarting server or resetting sessions.

---

## 4. 🚀 Upcoming Major Features

- [x] **[P2/Major · Step 1] Native Kotlin Android APK — Server + Mac Groundwork** ([ANDROID_PROTOCOL.md](./ANDROID_PROTOCOL.md))
  - Dedicated SPKI-pinned ECDSA P-256 HTTPS/WSS listener (`:3443` default, always-on while sharing, key-preserving rebuilds via `@peculiar/x509` + explicit `tlsKeyLostWarning`).
  - Single-use `90s` `droplan://pair` QR codes, mandatory Mac approval (`android_pair` inline modal & sidebar prompt), stable `installId` deduplication, SHA-256 hashed 32-byte Bearer tokens (`trusted-devices.json` `0o600`), strict HTTP/HTTPS credential isolation, `_droplan._tcp` `httpsPort` + `serverId` TXT records, `· Browser` / `· App` separation, and **Settings → Trusted Android Devices → Forget**. _(Native iOS client is explicitly out of scope; iPhone stays browser-only.)_
- [x] **[P2/Major · Step 2] Native Kotlin Android APK (Core Client App in `android/`)**
  - Jetpack Compose UI (`minSdk 29`, `compileSdk`/`targetSdk 37`, AGP `9.5.3`, Kotlin `2.5.0`, Gradle `9.9.4`) outside npm workspaces, matching `PRODUCT_PRINCIPLES.md` (**Transfers** & **Mac files**).
  - CameraX + ZXing `droplan://pair` QR scanner with dimmed viewfinder, conditional torch, waiting/denied/expired/error states, Browser/wrong-QR guidance, and `"Paste pairing link"` (available in both debug and release builds with Mac name + address confirmation and replace-Mac confirmation; zero `droplan://` intent filters).
  - Custom SPKI SHA-256 TLS pinning (`SpkiPinningTrustManager` + `PinnedHostnameVerifier`, `cleartextTrafficPermitted="false"` even in debug), AndroidKeyStore AES-256-GCM Bearer persistence in `noBackupFilesDir` (`allowBackup="false"`), and Android 17+ `ACCESS_LOCAL_NETWORK` permission gate & recovery UI.
  - `NsdManager` `_droplan._tcp` `serverId` IP-relocation + exponential backoff reconnect; clears pairing strictly on `session:expired` (`reason: "forgotten"`) or pinned HTTPS `401` (never on network errors or pin mismatch).
  - Resumable `8 MiB` chunked uploads (`x-file-name` RFC 3986 UTF-8 encoding preserving non-ASCII & emoji names), progress/cancel/retry, `Send` text + clipboard Paste/Copy, `Downloads/DropLAN` streaming save via `MediaStore.Downloads`, JVM unit tests, and instrumented emulator E2E (`npm run test:android`).
- [x] **[P2/Major · Step 3] Native Android Enhancements (Share Sheet & Notifications)**
  - [x] Foreground Service (`connectedDevice` type w/ calm ongoing notification, `Disconnect` action, transfer-only wake/Wi-Fi locks, network-change reconnect, offline `"Waiting for connection"` resume w/ `10m` cap, sticky Disconnect/Reconnect, and battery-optimization guidance — completed in Batch A).
  - [x] High-priority OS notifications (`droplan_transfers` channel) for incoming Mac files and texts when the screen is off/locked or the app is in the background (`TransferNotificationManager`).
  - [x] Android Share Sheet integration (`ACTION_SEND`, `ACTION_SEND_MULTIPLE` via `ShareIntentParser` enforcing `content://` stream URIs, auto-switching to **Transfers**, and queuing shares while disconnected/unpaired until Reconnect or Pair).

---

## 5. 🟢 Future / Parked (P3)

### Features

- [x] **Send to phone (H1)** — push files from Mac to one or all connected phones ([SEND_TO_PHONE.md](./SEND_TO_PHONE.md))
  - `app:selectFiles`, `FileList` quick-send, `SendToPhoneModal`, `pushStore` (15m TTL), `GET /api/push/:token` (Range + `push:progress`), `file:push`/`push:status`/`push:cancelled`, phone `"Incoming from Mac"` card + `GET /api/push/pending`.
- [ ] **[P3] Request-to-connect mode** — phone discovers DropLAN via mDNS and requests to join; Mac approves/declines via IPC dialog.
- [ ] **[P2/Security] Remember approved web browser devices across sessions & server restarts** — native Android apps already persist trusted SHA-256 tokens until **Forget**; extend optional persistent trust to **browser** sessions (`droplan_device`) with Settings revocation.
- [ ] **[P3] Remember devices & nicknames** — store custom device nicknames in Mac preferences keyed by `droplan_device`, show nickname + last-seen time in device list & picker.
- [ ] **[P3] Selective folder sharing** — toggle whether `~/Downloads/DropLAN` contents are browsable/downloadable by connected phones (currently all authenticated phones can list & download all files).
- [ ] **[P3] Configurable PIN length (3–8 digits)** — extend beyond `4 | 6` once `pinLength` wiring is complete.
- [ ] **[P3] In-app "Start Sharing" recovery after Stop Sharing** — allow restarting the server from Electron UI without quitting/reopening the app.
- [ ] **[P3] Folder compression & sharing** — auto-zip dropped folders (using a streaming compression library like `archiver` or `yazl`) before creating a Send-to-Phone offer; currently shows a hint to compress to `.zip`.

### Infrastructure & Parked Bugs

- [ ] **[P3] Auto-update** — `electron-updater` with GitHub Releases feed.
- [ ] **[P3] Windows / Linux support** — path handling audit (`shortenPath` in `App.tsx`/`SettingsDrawer.tsx` assumes `/Users/`), packaging configs.
- [ ] **[P3] mDNS UX improvement** — `DropLAN._droplan._tcp.local` is advertised, but phone browsers lack native mDNS UI; primarily unlocked by the Android APK.
- [ ] **[P3] Notifications in unsigned dev mode** — macOS blocks native notifications from unsigned Electron dev builds (works in signed `.app`).

---

## 6. Reliability & Connection Hiccups (Audit)

### Connection Lifecycle

| Scenario                                           | Current Behaviour                                                                                                                                                                                     | Expected Behaviour                                                         | Status                                | Severity | Suggested Fix / Investigation                                                                        |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------- |
| Phone disconnects & reconnects                     | `index.html` shows frosted reconnect overlay, auto-retries Socket.IO (`reconnectionAttempts: Infinity`), checks `/api/files`, refreshes files & pending pushes, resumes `pausedForReconnect` uploads. | Seamless reconnect and state resync without losing pending uploads/pushes. | Implemented; verified hooks           | P2       | Keep; add automated E2E/socket reconnect test.                                                       |
| Mac server restarts while phone connected          | `activeSessions` & `SESSION_CODE` clear; phone reconnects at Socket.IO level, `/api/files` returns `401`, overlay switches to `"Session expired"` with Reload prompt.                                 | Clear re-auth prompt (web) or auto-reauth for paired native app.           | Implemented for web (`401` detection) | P2       | Persist paired tokens when building Android APK.                                                     |
| Wi-Fi network change on Mac                        | `getLanIp()` is recomputed on each `app:getServerInfo` call; `QRPanel.tsx` refreshes on `focus`/`online`.                                                                                             | QR code & `lanUrl` reflect current LAN IP.                                 | Fixed & verified                      | —        | Covered.                                                                                             |
| Phone switches Wi-Fi → mobile data                 | Phone loses LAN reachability; reconnect overlay appears; switches back when Wi-Fi returns.                                                                                                            | Clear `"Connection lost"` state; resumes when back on LAN.                 | Potential edge case                   | P3       | Current reconnect overlay + `online` listener handles recovery; verify on iOS Safari.                |
| Socket.IO reconnects but device registration fails | Unauthenticated phone sockets are accepted (`io.use`), skipped in `deviceStore`; `/api/files` `401` triggers `"Session expired"` overlay.                                                             | Device count only includes authenticated phones.                           | Implemented (`server.ts`)             | —        | Covered.                                                                                             |
| Multiple tabs / concurrent connect & disconnect    | `deviceStore` tracks `socketIds: Set<string>` per `deviceId`; device stays registered until all sockets disconnect.                                                                                   | Device stays registered until all sockets for that `deviceId` disconnect.  | Fixed & tested (`push.test.ts`)       | —        | Covered.                                                                                             |
| Abrupt phone sleep / stale socket in memory        | Half-open TCP socket stays in `deviceStore` until Socket.IO `pingInterval` + `pingTimeout` expires (~25–45s).                                                                                         | Stale socket evicted promptly; `server:connections` updated.               | Potential edge case                   | P3       | Tune Socket.IO `pingInterval` / `pingTimeout` or add `navigator.sendBeacon` on `pagehide` if needed. |
| Mac renderer reconnect limit                       | `App.tsx` uses `reconnectionAttempts: Infinity` (`reconnectionDelayMax: 5000`).                                                                                                                       | Renderer recovers whenever local server comes back.                        | Fixed                                 | —        | Covered.                                                                                             |

### File Transfer

| Scenario                                                            | Current Behaviour                                                                                                                                                                                                | Expected Behaviour                                                                                          | Status                                  | Severity | Suggested Fix / Investigation                                                                 |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------- | -------- | --------------------------------------------------------------------------------------------- |
| Upload interrupted halfway (small `<=16 MB`)                        | `req.on('close')` + `!req.complete` deletes partial multer file, clears `activeUploads`, emits `upload:error`. Phone shows Retry/Dismiss & pauses on disconnect.                                                 | No corrupted partial file on disk; user can retry.                                                          | Implemented & tested (`upload.test.ts`) | —        | Covered.                                                                                      |
| Upload interrupted halfway (`>16 MB` chunked)                       | 8 MB chunks written to `.droplan-tmp/<id>.part`; `499`/network errors auto-retry twice, then pause for reconnect (`GET /api/upload/chunk/:id` probes verified bytes); 30m idle TTL sweep cleans abandoned parts. | Seamless resume from last verified byte.                                                                    | Implemented & tested (`upload.test.ts`) | —        | Covered.                                                                                      |
| Download interrupted halfway (Mac → Phone / Phone → Mac)            | `streamFileWithRange` supports `206` `Range` (including RFC 9110 suffix `bytes=-N`); destroys read stream on premature `res` `close`; `push` resets status from `'sending'` to `'waiting'`.                      | No FD leak; clean status reset and resume capability.                                                       | Implemented & tested (`push.test.ts`)   | —        | Covered.                                                                                      |
| Duplicate upload requests / same filename                           | `uniqueFilename()` appends ` (2)`, ` (3)` like Finder; `registerFile()` upserts by `diskPath`.                                                                                                                   | No silent overwrite or duplicate UI rows.                                                                   | Implemented & tested                    | —        | Covered.                                                                                      |
| File deleted or moved during transfer                               | Upload: `activeUploads` skips `fs.watch`; Push: `GET /api/push/:token` checks `existsSync`, auto-revokes & returns `404` (or stream `error` returns `500`/destroys `res`).                                       | Graceful `404`/error without crashing server.                                                               | Implemented & tested (`push.test.ts`)   | —        | Covered.                                                                                      |
| Download folder unavailable / changed mid-session                   | `watchUploadDir` closes prior `activeWatcher`; `upload.ts` handles `EXDEV` fallback copy+unlink on `renameSync`.                                                                                                 | Old watcher closes cleanly; cross-volume finalization succeeds.                                             | Fixed                                   | —        | Covered.                                                                                      |
| Insufficient disk space / permissions (`ENOSPC`, `EACCES`, `EROFS`) | `mapDiskError` catches multer + chunk write errors, returns `500`, emits `upload:error` toast/banner.                                                                                                            | Clear user-facing error; no partial file left.                                                              | Implemented & tested                    | —        | Covered.                                                                                      |
| Large files & concurrent transfers                                  | `server.requestTimeout = 0`, `timeout = 0`; phone limits `MAX_CONCURRENT_UPLOADS = 2`; Mac `powerSaveBlocker` enters `'transfer'` mode.                                                                          | Multi-GB transfers succeed without timeout or sleep.                                                        | Implemented                             | P2       | Consider throttling UI state updates when many concurrent chunks run; add `"N of M"` summary. |
| User closes Mac app during active transfer                          | `before-quit` kills `utilityProcess` in prod and resets `powerSaveMode('off')`. Active sockets drop; phone sees reconnect/session-expired overlay.                                                               | Clean shutdown without zombie server or orphan `.part` files (cleaned on next start by `cleanupTempDir()`). | Implemented                             | P3       | Optional confirmation dialog if `activeUploads.length > 0 \|\| hasActivePush`.                |

### Push-to-Phone

| Scenario                                       | Current Behaviour                                                                                                                                                  | Expected Behaviour                                                | Status                                   | Severity | Suggested Fix / Investigation                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | ---------------------------------------- | -------- | -------------------------------------------------------------------------- |
| Phone disconnects after push offer created     | Offer stays in `pushStore` for 15m TTL; on reconnect `index.html` calls `GET /api/push/pending` and re-renders the incoming card.                                  | Phone receives offer on reconnect if still valid.                 | Implemented & tested (`push.test.ts`)    | —        | Covered.                                                                   |
| Push offer expires before download             | `getPushOffer` prunes expired (>15m) entries and returns `404`; Mac UI keeps stale `'waiting'` card until dismissed.                                               | Expired offers return `404` and Mac UI reflects expiry.           | Implemented (server); minor UI lag (Mac) | P3       | Emit `push:expired` or check `expiresAt` timer in `App.tsx`.               |
| Target device no longer available at send time | `POST /api/push` checks `getDevice(target)` → returns `404`; Mac shows error toast.                                                                                | Clear error; no dangling offer created.                           | Implemented & tested                     | —        | Covered.                                                                   |
| Multiple phones receive broadcast (`'all'`)    | `emitToTargets` emits `file:push` to all devices; `downloadedBy` `Set` tracks per-device completion so Phone A's download doesn't hide pending offer from Phone B. | Every connected phone can independently download broadcast files. | Implemented & tested                     | —        | Covered; note Mac UI marks card `'downloaded'` after first phone finishes. |
| Duplicate push notifications / downloads       | `incomingMap` deduplicates by `token` on phone; `GET /api/push/pending` excludes offers already in `downloadedBy` for that `deviceId`.                             | No duplicate cards on reconnect.                                  | Implemented & tested                     | —        | Covered.                                                                   |
| Server restarts while offer is pending         | In-memory `pushStore` clears on restart; phone `GET /api/push/:token` returns `401`/`404`.                                                                         | Clean failure; no stale disk leaks (offers are zero-copy).        | Expected by design                       | P3       | No change needed.                                                          |

---

## 7. Security Review & Hardening (Audit)

### Resolved & Remaining Security Items

| ID | Area | Status & Implementation | Severity | Notes |
| --------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **SEC-1** | Socket.IO Auth & CORS | **Fixed (`F-01`)**: `allowRequest` + `io.engine.use` enforce `Host` allowlist & scoped `Origin`; `io.use` requires loopback IP + timing-safe `DROPLAN_LOCAL_SECRET` for `type=renderer` (fails closed). | — | Verified (`e2e.test.ts`, `security-batch1.spec.ts`) |
| **SEC-2** | Push Token Exposure | **Fixed**: `push:progress` and `push:status` emit strictly to `'renderer'` room via `emitToRooms` (`socketRooms.ts`); file/upload events emit to `['renderer', 'phones-auth']`. | — | Verified (`push.test.ts`) |
| **SEC-3** | Authentication | **Fixed (`F-04`, `F-05`)**: `POST /api/auth` & `GET /?q=` enforce IPv6 `/64` per-source + global lockout/PIN rotation (`session.ts`), single-use `90s` QR tokens (`?c=` removed), and default-ON Mac new-device approval (`pending.html`). | — | Verified (`session.test.ts`, `server.test.ts`, `e2e/security-batch3.spec.ts`) |
| **SEC-4** | Admin & Loopback Trust | **Fixed (`F-01`)**: Bare loopback trust removed (`requireLocalAdmin` / `isAuthorizedLocalRequest` enforce loopback + `X-DropLAN-Token` w/ SHA-256 `timingSafeEqual`, fail-closed when unset, `421` invalid `Host`, `403` foreign `Origin`). | — | Verified (`localAccess.test.ts`, `server.test.ts`) |
| **SEC-5** | Device Identity | **Fixed**: `createSession(deviceId)` binds `deviceId` to `droplan_sess`; `push.ts` reads `getSessionDeviceId(sessToken)`. | — | Verified (`push.test.ts`) |
| **SEC-6** | Security Docs & Cookies | **Fixed**: `SECURITY.md` & `DECISIONS.md` synced to `SameSite=Lax`. | — | Verified |
| **SEC-7** | Upload & V1 XSS Hygiene | **Fixed (`F-02`, `F-03`, `F-08`)**: Shared `sanitizeFileName` (`NFC`, bidi/control strip, 255B cap), `upload.ts` guards `decodeURIComponent`, V1 `index.html` uses DOM `textContent` + `addEventListener`, `MAX_CHUNK_BYTES = 16 MiB` overshoot aborts preserving prior chunks (`413`), `statfsSync` reservation headroom (`507`), `8`/dev & `32` global chunk quotas (`429`), signed `droplan_device` cookies (`session.ts`), and strict `droplan_sess` API identity. | — | Verified (`safety.test.ts`, `upload.test.ts`, `session.test.ts`, `push.test.ts`, `security-batch1.spec.ts`, `security-batch2.spec.ts`) |
| **SEC-8** | Symlinks, Quarantine & File IPCs | **Fixed (`F-06`)**: `lstatSync` + `realpathSync` containment (`fileStore.ts`, `files.ts`), `O_RDONLY                                                                                                                                                                                                                                                                                                                                                                   | O_NOFOLLOW` streaming (`streamFile.ts`), macOS `com.apple.quarantine`xattr,`fileId`-based IPCs via `/api/files/:id/location` (`fileIpc.ts`, V2 & V1 callers), and main-process `"This file can run code"` Open prompt with promptless Quick Look / Reveal in Finder. | — | Verified (`fileIpc.test.ts`, `streamFile.test.ts`, `quarantine.test.ts`, `files.test.ts`, `FileList.test.tsx`, `security-batch2.spec.ts`) |

### Verified Protections & Threat Model Notes

- **Protected HTTP Routes**: `requireAuth` protects all `/api/*` routes except `/api/health`, `/api/auth`, `/api/auth/config`, `/api/auth/pending`, `/api/auth/pending/cancel`, and `/api/session-code` (`requireLocalAdmin`). `/api/info` and `/api/status` are behind approved auth. All requests enforce `Host` (`421`), `Origin` (`403`), security headers (`nosniff`, `DENY`, `no-referrer`, `no-store`), and strict SHA-256 CSP.
- **Push Path Isolation**: `POST /api/push`, `GET /api/pushes`, `DELETE /api/push/:token` enforce `requireLocalAdmin` (`401` loopback without secret, `403` remote), resolve `realpathSync`, and verify `stat.isFile()`; phones only see opaque 48-hex-char tokens with 15m TTL.
- **New-Device Approval & PIN Modes**: New installs default to a `6`-digit PIN (live-switchable `4 | 6` in Settings) and **Require approval for new devices** (`true` by default, presenting `pending.html` until Mac Allow/Deny/Block). Legacy `pinLength: 0` in old config files falls back safely to `6`.
- **Network / Transport Security (LAN Trust Model)**: Traffic runs over **plain HTTP / WS (unencrypted in transit)**, assuming a trusted home or small-office LAN. Single-use QR tokens shorten the replay window compared to static URLs, not passive live sniffing. Evaluating self-signed HTTPS / local CA TLS remains a future hardening consideration (**P3**), outside current scope.
- **Logging Hygiene**: Server logs PIN **only** in explicit dev runs (`VITE_DEV_SERVER_URL` / `NODE_ENV=development`); packaged builds never log the PIN, QR tokens, or `DROPLAN_LOCAL_SECRET`. Settings files write with `0o700`/`0o600`.

---

## 8. Recommended Implementation Order

1. **Completed**: P1 security/reliability hardening (`0.9.0`), **Bidirectional Text & Clipboard Sharing (`0.10.0`)**, **DropLAN V2 UI (`0.11.0`, default on `main`)**, **P2 Polish (`0.12.0`)**, **V2 Mac Interaction Polish (`0.13.0`)**, **Unified V2 Activity Feed (`0.14.0`)**, **Phone Web Client V2 Redesign (`0.15.0`)**, **Phone V2 Collapsible Push/Upload Groups & Playwright E2E (`0.15.1`)**, **Mac Transfers Feed V2 & Cleanup (`0.16.0` / `0.16.1`)**, and **Native Kotlin Android App, Browser APK Delivery & Auto Major/Minor Release CI (`0.17.0`, `android/`)**.
2. **Next P2 UX, Distribution & Security Items**: Multi-scan QR window trade-off (`90s`), pre-authorized Browser invite link, remembering approved browser devices across restarts, and optional individual text deletion.
3. **Optional Future (`P3`)**: Selective folder sharing, request-to-connect mode, device nicknames, in-app Start Sharing after Stop, configurable PIN length (3–8), Windows/Linux, auto-update, mobile-browser TLS evaluation.
