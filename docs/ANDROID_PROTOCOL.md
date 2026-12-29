# Android Pinned HTTPS & Pairing Protocol

This document specifies the **Step 1 Server + Mac protocol** and **Step 2 Native Kotlin Android Core Client** (`android/` outside npm workspaces; phone browsers remain supported over LAN HTTP `:3000`).

---

## 1. Transport, TLS Identity & SPKI Pinning

- **Port**: Dedicated HTTPS/WSS listener on port **`3443`** by default (`HTTPS_PORT` env override), always active while DropLAN is sharing (no Settings toggle).
- **Certificate generation**: Generated using `@peculiar/x509` + Node WebCrypto (`ECDSA P-256`, `SHA-256`), 10-year validity (`serverAuth`, `digitalSignature`).
- **Storage & permissions (`DROPLAN_DATA_DIR/tls/`)**:
  - `DROPLAN_DATA_DIR` resolves to `app.getPath('userData')` in Electron builds and `~/.droplan` fallback when running standalone server scripts.
  - Directory mode `0o700`; `server-key.pem`, `server-cert.pem`, and `server-id.txt` written with mode `0o600`.
- **Key & SPKI continuity**:
  - A valid persisted `server-key.pem` is **never** silently replaced. If `server-cert.pem` is missing, corrupt, or within 7 days of expiry, DropLAN rebuilds a fresh X.509 certificate from the existing private key so the SubjectPublicKeyInfo (`SPKI`) SHA-256 pin remains identical.
  - If `server-key.pem` itself is missing or unreadable when `server-cert.pem` or trusted devices previously existed, a new keypair is generated and `tlsKeyLostWarning: true` is surfaced on the Mac (`SettingsDrawer` warning + startup toast) instructing the user to re-pair Android apps.
- **Pin format & Android TLS enforcement**:
  - SHA-256 digest of the certificate's DER-encoded **SubjectPublicKeyInfo (`SPKI`)** (NOT raw EC point bytes).
  - Logged as `sha256/<base64>` and returned on local admin endpoints, while the Mac pairing popup keeps the SPKI fingerprint hidden in UI text, renders a high-contrast dark-on-white QR (`260px`) encoding `fp`, and offers a **Copy pairing link** button for manual fallback entry.
  - Encoded in `droplan://pair` QR URIs as unpadded **`base64url`**.
  - `android/` uses a custom `X509TrustManager` (`SpkiPinningTrustManager`) + `PinnedHostnameVerifier` inspecting leaf SPKI SHA-256 bytes against the pinned `fp` (`cleartextTrafficPermitted="false"` even in debug builds), refusing mismatched certificates before HTTP or WebSocket traffic is sent.

---

## 5. Step 2 Android Core Client (`android/`)

- **Build & SDK**: Kotlin `2.5.0`, Jetpack Compose (`compileSdk 37` w/ `minorApiLevel = 2` / `platforms/android-37.2`, `targetSdk 37` Android 17, `minSdk 29` Android 10), Gradle `9.9.4`, AGP `9.5.3`. Outside npm workspaces. Release builds (`npm run android:build:release`) sign `app-release.apk` via `DROPLAN_KEYSTORE_*` when supplied or fall back to Gradle's local `debug` keystore (`~/.android/debug.keystore`) so the R8-minified APK stays directly installable on devices (`BuildConfig.DEBUG` remains `false`).
- **Key security guarantees**:
  - No `droplan://` intent filters in `AndroidManifest.xml`; `"Paste pairing link"` works across debug and release builds behind an explicit confirmation dialog displaying Mac name and `host:port` (and always confirms before replacing any saved `serverId`).
  - Bearer token + `StoredPairing` encrypted with `AndroidKeyStore` AES-256-GCM inside `noBackupFilesDir/pairing.enc` (`allowBackup="false"`).
  - Pairing clears **strictly** on `session:expired` (`reason: "forgotten"`) or HTTP `401` over a validly pinned TLS socket — never on transient network outages or SPKI pin mismatch.
  - Requests `android.permission.ACCESS_LOCAL_NETWORK` at runtime on Android 17+ (`SDK_INT >= 37`) with a recovery screen linking to App Settings.
  - Filenames sanitized (`FilenameSanitizer`) matching `packages/types/src/safety.ts`, encoded UTF-8 RFC 3986 in `x-file-name` for non-ASCII/emoji chunked uploads, and saved via `MediaStore.Downloads` (`Downloads/DropLAN/`).

### Reliability & Background Lifecycle (Batch A)

- **Stay connected & incoming alerts (`DropLanConnectionService`, `TransferNotificationManager`)**: Once paired, Android runs a calm low-priority foreground service (`foregroundServiceType="connectedDevice"`) showing connection/transfer status and a **Disconnect** action button until the user or Mac disconnects. Wake and Wi-Fi locks (`PARTIAL_WAKE_LOCK` + `WIFI_MODE_FULL_LOW_LATENCY`) are acquired strictly while upload/download I/O is active and released immediately when idle or waiting offline. Separately, `TransferNotificationManager` registers a high-priority `droplan_transfers` channel (`IMPORTANCE_HIGH`, lock-screen public visibility) that posts incoming Mac file and text notifications whenever the screen is off/locked (`!isInteractive || isKeyguardLocked`) or the app is switched/backgrounded (`!uiVisible`), cancelling stale transfer alerts once unlocked in the foreground.
- **Permissions & battery guidance**: Requests `POST_NOTIFICATIONS` on Android 13+ when paired (with an explanatory banner if denied) and detects `PowerManager.isIgnoringBatteryOptimizations` on foreground resume, explaining why battery optimization drops background/sleep transfers and linking directly to OS opt-out settings.
- **Network changes & quiet `10s` reconnect UX**: `NetworkMonitor` (`ConnectivityManager.registerDefaultNetworkCallback`) triggers immediate reconnect on Wi-Fi/link changes; when Mac is unreachable, `ReconnectController` backs off from `1s` up to `120s` and keeps the banner hidden for `10s` (`UNREACHABLE_AFTER_MS = 10_000L`), restarting that `10s` timer whenever the app returns to foreground.
- **Upload resume, speed & offline wait**: `UploadSpeedTracker` uses a `4s` sliding-window EMA (`>= 0.8s` window) at `1s` UI ticks matching Mac. Offline drops pause active uploads in `"Waiting for connection · resumes at XX%"` without consuming online retry attempts (`5` attempts), resuming via `GET /api/upload/chunk/:uploadId` on reconnect and failing cleanly after `10` minutes waiting. `GET /api/upload/chunk/:uploadId` and `POST /api/upload/complete` cache finished `uploadId` summaries (`30m` TTL) so a lost response never duplicates a file.
- **Client-persisted Disconnect & Saved Macs Home (`SavedMacsScreen`, `KeystoreTokenStore`)**: Disconnecting from either Mac (`session:expired { reason: "disconnected" }`) or Android (`Disconnect` button / notification) is persisted locally (`KeystoreTokenStore` `DisconnectOrigin`), cancels active uploads, stops the foreground service, and opens the full-screen **Your Macs** home view (`saved_pairings.enc`, keyed by `serverId`), giving every previously paired Mac a full-width **Reconnect** button alongside **Scan QR to connect a new Mac** and local **Remove** without requiring a server block list. Only `forgotten`, pinned `401`, or explicit **Remove** deletes that Mac from `saved_pairings.enc`.
- **Android Share Sheet (`ACTION_SEND` & `ACTION_SEND_MULTIPLE`, Step 3)**: `MainActivity` (`launchMode="singleTop"`) accepts `SEND` / `SEND_MULTIPLE` intents (`*/*`) through `ShareIntentParser`, which enforces `content://`-only stream URIs (rejecting `file://`, `http://`, and `droplan://` schemes) and clears share extras on ingest to avoid duplicate sends across rotation. When connected, incoming shares switch straight to **Transfers** and start uploading/sending; when unpaired or disconnected on Home, a `"Ready to send to Mac"` queue banner lets the user tap **Reconnect** or add a Mac and dispatches as soon as the session connects.
- **UI Refinement (Home, Scanner, Transfers & Lifecycle)**:
  - **Home (`SavedMacsScreen`)**: Cold launch and disconnected state render Home (`"Send between this phone and your Mac"`), displaying saved Mac cards (`⋮ → Forget` confirmation dialog + **Reconnect**), **Add a Mac**, **Before you connect**, **What you can do**, and **About DropLAN** (`BuildConfig.VERSION_NAME`).
  - **Scanner (`PairingScreen`)**: Full-bleed dimmed viewfinder with 4 purple corner brackets, Back button below status bar, conditional Torch toggle (hidden without flash), `"Scan the Android app code"` steps, Browser QR (`"That's the browser code. Choose Android app on your Mac."`) & wrong-QR alerts, camera permission denied Settings recovery, and confirmation dialogs for pasted links and saved-Mac replacements.
  - **Transfers, Mac files & Lifecycle**: Compact `"Can't reach {Mac}"` card with equal **Retry** and **Switch Mac** buttons (top bar shows `"Offline"` without duplicating text), purple bottom tab selection, `PullToRefreshBox` on **Mac files**, boot permission explanations, idle instant Disconnect vs active-transfer confirm dialog, double-back exit within `2s` on top-level screens (`Mac files` backs to `Transfers` first), dark branded splash screen, and light haptic confirmation on pairing approval.

### Manual Real-Phone Verification Checklist

- [ ] **Camera QR Scan**: Scan QR from **Connect a phone → Android app** on Mac using the live CameraX scanner (not debug paste) and confirm **Waiting → Approved → Connected**.
- [ ] **mDNS IP Change**: Change the Mac's Wi-Fi network or DHCP IP while the Android app is open; confirm `_droplan._tcp` (`serverId` + `httpsPort`) updates host automatically and reconnects over the pinned SPKI without re-pairing.
- [ ] **Mac Restart Survival**: Quit and relaunch DropLAN on the Mac; confirm the Android app reconnects automatically with its persisted Keystore Bearer token, still marked **Connected**, without re-entering PIN or scanning QR.
- [ ] **OnePlus / Sleep & App-Switch Transfer**: Start a large file transfer (`>= 200 MB`), lock the phone screen and switch apps; confirm the notification stays active, `DropLanSocket` logcat (`adb logcat -s DropLanSocket DropLanRepo`) stays clean without 2s drops, and upload finishes to **Delivered**.
- [ ] **Wi-Fi Toggle Auto-Resume & `10s` Banner**: Turn Wi-Fi off mid-upload for ~5s (confirm quiet `Reconnecting` pill, upload `"Waiting for connection"`, no retry consumed), turn Wi-Fi back on and verify resume; then keep Wi-Fi off `>= 10s` to verify `"Can't reach Mac"` and confirm returning to foreground restarts the `10s` timer.
- [ ] **Disconnect & Forget**: Tap **Disconnect** on Mac or notification -> confirm paired device shows **Reconnect** and stays disconnected across app restart until **Reconnect** is tapped (single disconnect toast on Mac); tap **Forget** in Settings -> old device leaves Mac sidebar immediately while history remains in the feed.
- [ ] **Share Sheet from System Apps**: Share a photo batch from Gallery/Photos and a URL from Chrome into DropLAN while open, on the **Mac files** tab, and while disconnected -> verify `content://` uploads and text reach the Mac cleanly without re-sending on rotation.
- [ ] **Overnight Idle & Battery Check**: Leave paired phone idle connected overnight (with battery optimization disabled as guided) and inspect Android Battery Usage stats + Mac sidebar connection stability to verify low idle battery drain (no held wake locks while idle).

## 2. Discovery (`_droplan._tcp`)

Bonjour / mDNS advertises `_droplan._tcp.local` with non-secret TXT records:

| Field       | Value              | Purpose                                                |
| ----------- | ------------------ | ------------------------------------------------------ |
| `httpsPort` | `"3443"` (string)  | HTTPS/WSS port for paired Android clients              |
| `serverId`  | UUID (`server-id`) | Stable host identity for matching after DHCP IP change |
| `v`         | `"2"`              | Protocol version marker                                |

---

## 3. Pairing Flow (`droplan://pair`)

1. Mac user clicks the sidebar QR button (**Connect a phone**) in `V2` and selects **Android app** → Electron invokes `app:mintAndroidPairQr`, calling `POST /api/admin/android/pair-qr`.
2. Server mints a **single-use 24-byte `base64url` pairing token** (`90s` TTL, max `5` outstanding).
3. Mac renders QR containing:
   ```text
   droplan://pair?host=<lanIp>&port=<httpsPort>&fp=<spkiBase64Url>&token=<pairingToken>&name=<hostname>&sid=<serverId>
   ```
4. Android scans QR, extracts `fp`, opens a pinned HTTPS connection to `https://<host>:<port>`, and calls:

   **`POST /api/pair`** (no Bearer token required; subject to `Host` allowlist and pairing block checks)

   ```json
   {
     "token": "<pairingToken>",
     "installId": "<stable-8..128-char-id>",
     "deviceName": "Pixel 8"
   }
   ```

   - Checks blocked status and per-source cooldown **before** consuming `token` so a `429` cooldown never invalidates a freshly scanned QR token; Mac clicking **New code** (`POST /api/admin/android/pair-qr`) clears any prior cooldown so rescanning works immediately after a Denial.
   - **Always creates a pending Mac approval** (`202` `{ "status": "pending", "pollToken": "...", "expiresAt": "..." }`, `60s` TTL), even when browser `Require approval for new devices` is disabled.
   - Mac displays `"Android app pairing request"` in the universal floating top-center `ApprovalPrompt` (`z-index: 9999`, above **Connect a phone**) with single-line **Allow / Deny / Block** icon buttons.

5. Android polls **`POST /api/pair/status`** (`{ "pollToken": "..." }`):
   - `{ "status": "pending", "expiresAt": "..." }` while awaiting Mac decision.
   - `{ "status": "denied" | "expired" }` if denied, blocked, or timed out after `60s`.
   - `{ "status": "approved", "deviceId": "android-<uuid>", "deviceToken": "<32B base64url>" }` **once** on first poll after Allow (subsequent polls return `{ "status": "expired" }`).
6. Android stores `deviceToken`, `deviceId`, `serverId`, and `fp` in encrypted storage (`EncryptedSharedPreferences` / Keystore).
7. **Stable `installId` deduplication**: Re-pairing with the same `installId` (`^[a-zA-Z0-9_-]{8,128}$`) atomically replaces the existing record in `DROPLAN_DATA_DIR/trusted-devices.json`, invalidates the old Bearer token, and disconnects stale sockets for that device without creating duplicate rows.

---

## 4. Authenticated Runtime & Credential Separation

### Trusted Device Store (`DROPLAN_DATA_DIR/trusted-devices.json`, `0o600`)

- Persists only `{ id, installId, name, tokenHash (sha256 hex), createdAt, lastSeenAt }` — never plaintext `deviceToken`.
- Verified with `crypto.timingSafeEqual` over SHA-256 digests (`verifyTrustedDeviceToken`).
- `lastSeenAt` updates in memory on authenticated activity and flushes to disk at most every `30s`.
- Paired devices authenticate via `Authorization: Bearer <deviceToken>` on HTTP and WebSocket (`extraHeaders` or Socket.IO `auth.token`) and skip per-run approval until **Forget**.

### Port & Credential Isolation Matrix

| Credential / Route Class                                                                  | HTTP `:3000` (Browsers & Local UI) | HTTPS `:3443` (Native Android)                    |
| ----------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------- |
| `GET /api/health`                                                                         | 200 (public)                       | 200 (public)                                      |
| `POST /api/pair`, `POST /api/pair/status`                                                 | 404                                | 202/200 (unauthenticated public pair)             |
| `GET /api/status`, `GET /api/info`                                                        | Requires `droplan_sess` / secret   | Requires `Authorization: Bearer` (`401` pre-auth) |
| Transfer routes (`/files`, `/upload*`, `/push*`, `/messages`)                             | `droplan_sess` (or secret)         | `Authorization: Bearer` ONLY                      |
| `Authorization: Bearer <androidToken>`                                                    | **Rejected (`401`)**               | Accepted (`200`)                                  |
| Browser cookies (`droplan_sess`), PIN (`/api/auth`), `?q=` QR                             | Accepted                           | **Rejected (`401` / `404`)**                      |
| Local admin routes (`/api/admin/*`, `/api/devices*`, `/api/shutdown`) & `X-DropLAN-Token` | Loopback + secret                  | **Rejected (`401` / `403` / `404`)**              |
| `'renderer'` Socket.IO room                                                               | Loopback + secret                  | **Rejected (`Unauthorized`)**                     |

### Multi-Client Identity & Forget

- Same physical phone using both browser (`browser`) and native Android (`android`) maintains independent device IDs and appears as two distinct rows in Mac UI labeled `· Browser` and `· App`. Blocking a browser session never revokes or disconnects the paired Android app.
- Mac **Settings → Trusted Android Devices → Forget** calls `DELETE /api/devices/trusted/:id`, deletes the persisted hash immediately, emits `session:expired` (`reason: 'forgotten'`) to active Android sockets for that ID, and closes them.
- In V1 UI (`uiVersion === 'v1'`), minting new Android pairing QRs is disabled with a Settings notice (`"Switch to V2 — Clean interface to pair new Android apps"`), while already-paired apps can still transfer and be forgotten.
