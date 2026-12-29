# Security

## Threat Model

DropLAN is designed for **trusted local networks** (home, small office). It is NOT designed to be exposed to the internet or used on adversarial networks (public Wi-Fi, corporate with unknown peers).

---

## Authentication: Session PIN, Single-Use QR & Device Approval (`F-04`, `F-05`, `F-09`)

- A **6-digit PIN** (default on new installs; live-switchable between `4` and `6` digits in Settings without disconnecting active devices) is generated via `crypto.randomInt` and verified using `crypto.timingSafeEqual`.
- **Single-use QR tokens (`F-04`)**: The QR panel displays `http://<lanIp>:<port>/?q=<token>` where `<token>` is `24` random bytes (`base64url`), `90s` TTL, max `5` outstanding, consumed immediately on first redemption even if approval is subsequently denied. Static `?c=PIN` URLs are permanently removed; `PIN` never appears in any URL, `Referer`, or packaged log. The collapsible V2 QR panel refreshes tokens on expand and every `60s` while expanded (`app:refreshQr`) and clears the image on collapse.
  - _Plain-HTTP limitation_: On plain LAN HTTP, single-use `90s` QR tokens shorten the replay window compared to static `?c=PIN`, **not** against real-time passive LAN sniffing while unencrypted until local TLS is implemented.
- **Brute-force protection (`F-05`)**:
  - Source addresses are normalized to exact IPv4 or IPv6 `/64` prefix (`normalizeSourceKey`). Per-source `authAttempts` locks after `5` failed guesses (`30s` exponential backoff up to `15m`), is bounded at `10,000` LRU-evicted entries, and is swept periodically via an `unref()`'d timer.
  - **Global failure budget**: `> 20` failed attempts across any sources within `10m` triggers a global login lockout (`60s` doubling up to `15m`); `>= 50` failures within `1h` rotates the PIN, invalidates all QR tokens, revokes `pending` sessions, and notifies the Mac (`"PIN changed after repeated wrong attempts"` toast + native notification).
- **Device Approval (ON by default) & Disconnect**:
  - Unless disabled via Settings (`Require approval for new devices`, `POST /api/admin/require-approval`), an unapproved device submitting a valid PIN or QR token receives a `pending` session (`60s` TTL, max `3` concurrent pending requests globally, `30s` cooldown per source) and sees `pending.html` (`"Waiting for approval on your Mac"`).
  - Pending sessions return `403 { "pending": true }` on every other `/api/*` endpoint and join zero broadcast Socket.IO rooms.
  - Mac renders a `device:pending` card (`Allow` / `Deny` / `Block`) and sends an unfocused click-to-focus notification. **Allow** marks the device approved for this server run and **rotates** the pending session token to a fresh approved token via `/api/auth/pending`. **Block** refuses that `deviceId` and normalized source IP for the server run. **Disconnect** (`POST /api/devices/:id/disconnect`) revokes all sessions and approval for the device, emits `session:expired`, and closes its sockets.
- **Session lifecycle (`F-09`)**:
  - `droplan_sess` — 32-byte random hex token, `HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`, enforcing a **24h absolute lifetime**, **12h idle timeout**, and a cap of **10 active sessions** (oldest evicted). Cleared on restart, Disconnect, Block, or pending PIN rotation.
  - `droplan_device` — HMAC-SHA256 signed stable device ID (`<uuid>.<hmacHex>`, `SameSite=Lax; Path=/; Max-Age=31536000`). Verified with `crypto.timingSafeEqual` at login/QR issuance only; authenticated APIs read identity strictly from `droplan_sess` (`resolveCookieDeviceId`).

**Why `HttpOnly`**: Cannot be read or stolen by JavaScript — protects against XSS attacks on the phone browser.

**Why `SameSite=Lax`**: Protects state-changing cross-site requests while allowing top-level navigation (`GET /?q=token` from camera QR scan) to set and retain cookies reliably on mobile browsers. Also included automatically in WebSocket upgrade handshakes.

---

## Middleware: `requireAuth` & Per-Launch Local Secret (`F-01`)

Location: `packages/server/src/middleware/requireAuth.ts`, `packages/server/src/security/localAccess.ts`

Loopback IPs (`127.0.0.1` / `::1`) are **no longer trusted on IP alone**. Every request to a loopback-trusted or Mac-admin endpoint requires **both** a loopback peer IP **and** a matching per-launch 32-byte random secret (`DROPLAN_LOCAL_SECRET`, sent in `X-DropLAN-Token` and verified using `crypto.timingSafeEqual` over fixed-length SHA-256 digests):

```
Loopback IP + valid X-DropLAN-Token  →  trusted (Mac admin / renderer access)
Request with valid droplan_sess      →  authenticated phone (device-scoped; admin routes return 403)
Loopback without/wrong secret        →  401 Unauthorized (never falls back to IP trust, fails closed if secret unset)
Otherwise                            →  401 Unauthorized (generic body; never echoes Host/Origin/PIN/paths)
```

- **Zero-CORS Renderer Transport (`Option 2`, `mainTransport.ts`, `ipcTransport.ts`)**: `DROPLAN_LOCAL_SECRET` stays strictly inside Electron main and server processes — it is **never** sent to or stored in renderer JavaScript. Generated once per Electron launch (`utilityProcess.fork` or `scripts/dev.mjs`), persisted across in-app stop/start, and never logged or written to disk. Renderer HTTP requests (`app:apiRequest` w/ strict API path allowlist) and `type=renderer` Socket.IO (`app:socketConnect` / `server:event`) proxy strictly through the main process.
- **`mainWindow` main-frame IPC caller gate**: `packages/electron/src/security.ts` (`isAuthorizedLocalSecretCaller`) restricts privileged transport IPCs (`app:apiRequest`, `app:pushFiles`, `app:socketConnect`, `app:socketDisconnect`) exclusively to the main window's active main frame at the app's own URL (`VITE_DEV_SERVER_URL` in dev or `app://droplan/index.html` in production/E2E), rejecting `file://`, subframes, and child windows.
- **Host allowlist & Zero-CORS**: All HTTP requests and Socket.IO handshakes enforce a strict `Host` allowlist (`IPv4`/`IPv6` literal, `localhost`, or `<os.hostname()>.local` at the listening port → `421 Misdirected Request` otherwise). Express and Socket.IO emit zero CORS headers anywhere (`Access-Control-Allow-Origin` and `cors` completely removed); same-origin phones share `Origin == Host`, while cross-origin requests/preflights (`OPTIONS`, `app://droplan`, `VITE_DEV_SERVER_URL`, `Origin: null`, `file://`, foreign websites) get `403 Forbidden`.

- **Security headers & strict SHA-256 CSP (`F-09`)**:
  - Global middleware sends `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()`, plus `Cache-Control: no-store` on `/api/*` and every HTML page.
  - All four browser pages (`auth.html`, `pending.html`, `v2.html`, and `index.html`) strip inline event/style attributes so startup SHA-256 hash CSP (`default-src 'none'; script-src 'self' <hashes>; style-src 'self' <hashes>; connect-src 'self' ws: wss:; img-src 'self' data: blob:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`) passes in Chromium & WebKit without `'unsafe-inline'` or `'unsafe-eval'`.
- **Minimal unauthenticated surface**: Before login, only `/api/health` (`{ status: 'ok' }`), `/api/auth/config`, `POST /api/auth`, `GET /api/auth/pending`, `POST /api/auth/pending/cancel`, `GET /?q=`, `/`, `/fonts/*`, and `/vendor/socket.io.min.js` respond. `/api/info` (hostname/app version) and `/api/status` require an approved session or valid `X-DropLAN-Token`.
- **Per-device rate limits (`rateLimit.ts`)**: Remote phones are limited to `30` text messages/min (`POST /api/messages`) and `60` upload initiations/min (`POST /api/upload` and new `POST /api/upload/chunk` sessions) per device ID (`429` + `Retry-After`).
- **Housekeeping & local file permissions (`F-11`)**: `userData` is created with mode `0o700` and `settings.json` written with mode `0o600`; packaged server builds never log PINs, QR tokens, or `DROPLAN_LOCAL_SECRET`.

---

## Socket.IO Auth Middleware, Caps & Rooms

`createSocketAllowRequest` rejects invalid `Host` headers and foreign `Origin` headers on both WebSocket upgrades and Engine.IO polling requests, and Socket.IO enforces `maxHttpBufferSize: 100 KB`:

- Authorized loopback `renderer` sockets (`query: { type: 'renderer' }` + valid `auth.token`) join the `'renderer'` room.
- Approved phone sockets join `'phones-auth'` and register in `deviceStore`.
- Unauthenticated and `pending` phone sockets are capped at `5` per normalized source address and `20` total (`429` once reached), receive zero broadcast rooms (`pending` emits `auth:pending { status: 403, pending: true }` and rejects incoming events), and are disconnected automatically after `10s` if still unauthenticated.

---

## Localhost-Only Admin Endpoints

Require loopback IP (`403` off-loopback) **and** valid `X-DropLAN-Token` (`401` on loopback without secret), and are rejected on HTTPS `:3443`:

- `GET /api/session-code` — returns the PIN.
- `GET /api/devices` — lists connected devices (`clientType`: `'browser'` | `'android'`).
- `GET /api/devices/trusted` & `DELETE /api/devices/trusted/:id` — list/forget paired Android apps.
- `GET /api/admin/android/info` & `POST /api/admin/android/pair-qr` — read TLS pin/status and mint single-use Android pairing QR tokens.
- `POST /api/shutdown` — stops server.
- `POST /api/admin/set-download-folder` — updates download directory.
- `GET /api/admin/ui-version` & `POST /api/admin/set-ui-version` — reads/switches phone UI version (`v1` | `v2`).
- `GET /api/devices/pending`, `POST /api/devices/:id/{approve,deny,block,disconnect}` — device approval, blocking & session revocation (also handles `android_pair` requests).
- `POST /api/admin/pin-length`, `POST /api/admin/require-approval`, `POST /api/admin/qr` — live security config & single-use QR token minting.
- `DELETE /api/files/:id` & `DELETE /api/messages` — file removal and history clearing.

## Localhost-Only & Device-Scoped: Send to Phone (`/api/push*`)

- `POST /api/admin/push-grants`, `POST /api/push`, `GET /api/pushes`, and `DELETE /api/push/:token` require loopback + valid `X-DropLAN-Token` (`403` off-loopback, `401` on loopback without secret) so external origins and LAN peers cannot read arbitrary Mac paths.
- `POST /api/admin/push-grants` validates regular files (`realpathSync` + `statSync().isFile()`) and mints single-use 5-minute opaque grants (`pg_...`). `POST /api/push` rejects raw `filePaths` (`400`) and redeems server `pg_...` grants or download-contained `fileIds` before minting a 24-byte random hex token (`15-min` TTL). Electron main mints single-use `mp_...` grants for `app:selectFiles` and `app:validateDropPaths` (`pathGrants.ts`) so no raw paths ever enter or leave the renderer.
- `GET /api/push/:token` and `GET /api/push/pending` require a valid `droplan_sess` cookie (via `requireAuth`) and authorize against the **session-bound `deviceId`** (preventing `droplan_device` cookie spoofing).
- `push:progress` and `push:status` emit strictly to the `'renderer'` room so push tokens are never broadcast to phone sockets.

---

## Electron Security

- `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false` — renderer runs with zero Node.js access or unsafe browser capabilities.
- `sandbox: true` + `app.enableSandbox()` before `app` `ready` (`F-07`) — `packages/electron/src/preload.ts` and `./security` are bundled into `dist/electron/preload.js` with `esbuild`, eliminating runtime `require('./security')` so Chromium OS sandboxing stays active without breaking `contextBridge.exposeInMainWorld('electron', ...)`.
- **Custom privileged protocol (`app://droplan`)**: Non-dev Electron windows load `app://droplan/index.html` via `protocol.registerSchemesAsPrivileged` + `protocol.handle('app', ...)` (`hardening.ts`), ensuring all dist reads stay canonicalized and symlink-contained inside `packages/client/dist` (`Resources/client` when packaged) while dropping legacy `file://` and `Origin: null` CORS exceptions.
- **Navigation, window, DevTools & permission locks (`main.ts`, `hardening.ts`)**: `will-navigate` and `will-redirect` block all URLs outside the app origin (`app://droplan` or `VITE_DEV_SERVER_URL`); `setWindowOpenHandler` denies all popups (`{ action: 'deny' }`); `will-attach-webview` prevents `<webview>`; `setPermissionRequestHandler` and `setPermissionCheckHandler` deny all browser permissions; `app:openDevTools`, `webPreferences.devTools`, and DevTools menu items are disabled when `app.isPackaged === true`.
- **Renderer CSP**: Enforced via `session.defaultSession.webRequest.onHeadersReceived` (`default-src 'self'; script-src 'self'; style-src 'self'` without `'unsafe-inline'` in production, allowing `'unsafe-inline'` for `script-src`/`style-src` strictly when a valid `VITE_DEV_SERVER_URL` dev origin is active for Vite React Refresh/HMR; `img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'` [+ Vite dev origin/WS in dev]; `object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`). Direct renderer HTTP/WS connections to Express are blocked by CSP.
- **Packaged binary fuses (`afterPack.mjs`)**: Sets `RunAsNode=off`, `EnableNodeOptionsEnvironmentVariable=off`, `EnableNodeCliInspectArguments=off`, `EnableEmbeddedAsarIntegrityValidation=on`, `OnlyLoadAppFromAsar=on`, and `GrantFileProtocolExtraPrivileges=off` (+ `resetAdHocDarwinSignature: true` on macOS).
- **Live runtime security audit (`audit.ts`)**: `evaluateRuntimeSecurity()` and `readFuseWireStateSync()` inspect live `webContents.getLastWebPreferences()`, registered session/navigation guards, `app.isPackaged`, and the Electron binary fuse wire (never hardcoded checks).
- All Node access goes through `preload.ts` via `contextBridge`.
- `security.ts` — allowlisted IPC channels (`isAllowedInvokeChannel` / `isAllowedSendChannel`) and `isAuthorizedLocalSecretCaller` (main-window / main-frame URL guard for `app:apiRequest`, `app:pushFiles`, `app:socketConnect`, `app:socketDisconnect`).
- **ID-based download-folder IPCs & main-process path grants (`fileIpc.ts`, `pathGrants.ts`, `mainTransport.ts`, `main.ts`, `files.ts`) (`F-06`)**: Renderer-initiated actions on received files (`app:openFile`, `app:previewFile`, `app:showItemInFolder`, `app:copyFile`, `app:trashFile`, `app:getFileThumbnail`, `app:showFileContextMenu`) pass an opaque `fileId` rather than raw filesystem paths. Main resolves `GET /api/files/:id/location` (localhost + `X-DropLAN-Token`) and immediately re-validates `lstatSync` regular/non-symlink status and `realpathSync` containment inside `downloadFolder`, acting strictly on the resolved `realPath`. For Send to Phone (`app:selectFiles` and `app:validateDropPaths`), main validates regular files (`realpathSync` + `statSync().isFile()`) and returns single-use opaque `mp_...` grants (`PickedFileGrant[]`), while `app:pushFiles` consumes `mp_...` grants or validates `fileIds` before calling `POST /api/admin/push-grants` → `POST /api/push`. Also, `mainTransport.ts` masks `diskPath` to `'[granted]'` before sending `GET /api/files` / `file:received` payloads to the renderer.
- **Quarantine & dangerous file prompt (`safety.ts`, `quarantine.ts`, `fileIpc.ts`) (`F-06`)**: Completed uploads (multer & chunked) receive macOS `com.apple.quarantine` (`0081;<hex>;DropLAN;` via `execFile('xattr', ...)`). `app:openFile` runs `isDangerousFileType` in main (`classifyDangerousFile` handling uppercase, trailing dots/spaces, double extensions, bidi controls, executables, installers, web/macro docs) and requires native `"This file can run code"` confirmation (`Cancel` default vs `Open anyway`, suggesting Reveal in Finder); Quick Look (`app:previewFile`) and `Reveal in Finder` (`app:showItemInFolder`) remain prompt-free.
- **Symlink defense, `O_NOFOLLOW`, upload bounds & filename sanitization (`pathContainment.ts`, `streamFile.ts`, `fileStore.ts`, `upload.ts`) (`F-06`, `F-08`)**: `seedFromDisk` / `watchUploadDir` skip symlinks/directories/FIFOs via `lstatSync`; download & push streaming opens descriptors with `O_RDONLY | O_NOFOLLOW` + `fstatSync().isFile()`; filenames are sanitized (`NFC`, control/bidi override strip, separator replacement, leading/trailing dot & space trim, `.`/`..` guard, `255` UTF-8 byte cap); chunk uploads enforce `min(totalSize - offset, 16 MiB)` overshoot aborts preserving prior chunks (`413`), `statfsSync` headroom + reservation checks (`free >= totalSize + max(1 GiB, 5%) + reservedBytesByOtherSessions` → `507`), and quotas (`8`/dev, `64 GiB`, `32` total → `429`).
- **Untrusted upload/filename safety (`routes/upload.ts`, `browser-ui/index.html`)**: `decodeURIComponent` in multipart upload tracking is wrapped in `try/catch` with `sanitizeName()` (`F-02`); both V1 `index.html` and V2 UIs render filenames and messages strictly via DOM `.textContent` / React text nodes without inline `onclick` interpolation (`F-03`).
- **Safe external URLs (`app:openExternal` / `externalUrl.ts`)**: All clicked links are parsed via `new URL()` in the Electron main process (`https:` opens via `shell.openExternal`, `http:` prompts via `dialog.showMessageBox` `"Open unencrypted link?"` w/ session-only checkbox, non-HTTP(S) schemes rejected with `"Can't open this link type"`).
- **Attribution privacy (`routes/upload.ts`, `routes/files.ts`)**: `deviceId` / `deviceName` / `diskPath` are attached strictly for localhost responses and `'renderer'` Socket.IO rooms; remote phone responses and `'phones-auth'` emits omit them.
- **Browser-served Android APK (`utils/androidApk.ts`, `server.ts`, `browser-ui/v2.html`)**: `GET /api/android/apk/info` and `GET /api/android/apk` are gated behind `requireAuth` (HTTP `:3000` only, rejected `401` on HTTPS `:3443`), validate regular non-symlink `.apk` files via `lstatSync` + `realpathSync`, serve with `application/vnd.android.package-archive`, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`, and show the dismissible banner in `v2.html` only when `/Android/i.test(navigator.userAgent)` and the authenticated server reports availability (pure DOM + `textContent`, zero inline handlers/CSP violations).
- `trafficLightPosition: { x: 16, y: 16 }` — macOS-only; positions traffic lights inside the custom titlebar. Without it, traffic lights overlap header content at the default position.

---

## Native Android Pinned HTTPS Listener (`:3443`)

For the complete wire spec see [ANDROID_PROTOCOL.md](./ANDROID_PROTOCOL.md):

- **Always-on SPKI-pinned TLS (`tlsCert.ts`)**: Generates ECDSA P-256 self-signed certificates (`@peculiar/x509`) with `server-key.pem` (`0o600`) and `server-cert.pem` (`0o600`) under `DROPLAN_DATA_DIR/tls/` (`0o700`). Persisted private keys are never replaced silently; missing/corrupt/expiring certificates rebuild from the existing key (preserving the SHA-256 SPKI pin), while missing private keys trigger `tlsKeyLostWarning`.
- **Mandatory approval + one-time token delivery**: `POST /api/pair` validates the single-use `90s` `droplan://pair` token and always creates an `android_pair` pending approval request on Mac (even when browser `requireApproval` is off). After Mac Allow, `POST /api/pair/status` returns a 32-byte `deviceToken` once. Server persists only its SHA-256 hash (`trusted-devices.json`, `0o600`) checked via `crypto.timingSafeEqual`.
- **Strict credential separation**: `Authorization: Bearer` tokens fail (`401`) on HTTP `:3000`; browser cookies, PIN auth, `?q=` QR tokens, HTML pages, `X-DropLAN-Token`, and admin routes fail on HTTPS `:3443` (only `/api/health`, `/api/pair`, and `/api/pair/status` respond without a Bearer token on HTTPS).
- **Android client enforcement (`android/`)**: Disables cleartext HTTP everywhere (`cleartextTrafficPermitted="false"`, `usesCleartextTraffic="false"`), pins leaf certificate SPKI SHA-256 on OkHttp + Socket.IO before HTTP/WS traffic, encrypts `deviceToken` via `AndroidKeyStore` AES-256-GCM inside `noBackupFilesDir` (`allowBackup="false"`), omits `droplan://` intent filters, requires explicit user confirmation showing Mac name + `host:port` for `"Paste pairing link"` and any saved-Mac replacement, classifies Browser/wrong QR codes safely before pairing, enforces `ACCESS_LOCAL_NETWORK` on Android 17+, and clears stored credentials solely on `session:expired` (`reason: "forgotten"`) or pinned HTTPS `401`.
- **Separate client identities & revocation**: Same physical phone using both browser (`· Browser`) and Android app (`· App`) receives separate IDs; browser blocks never revoke a paired app, while Mac **Settings → Trusted Android Devices → Forget** immediately deletes the hash and disconnects the Android WSS session (`reason: 'forgotten'`).

---

## What Is NOT Protected

- **Download without knowing filename** — `GET /api/files/:id/download` is protected by auth, but no per-file access control beyond session.
- **Browser encryption in transit** — Phone browser traffic on `:3000` remains plain HTTP/WS (`:3443` HTTPS is native-app-only).
- **Public network safety** — PIN is visible on the Mac screen. Avoid use on untrusted networks.

---

## Future

- [x] Global brute-force protection, 6-digit default PIN, single-use `?q=` QR tokens, device approval, strict CSP & session limits (`F-04`, `F-05`, `F-09`, `F-11`)
- [x] Configurable PIN length (`4` / `6` digits live in settings panel)
- [x] Device approval prompt (`Allow` / `Deny` / `Block` & per-device `Disconnect`)
- [x] Persistent pinned HTTPS `:3443` + SHA-256 Bearer tokens for native Android (`ANDROID_PROTOCOL.md`)
- [ ] HTTPS for mobile browsers (P3)
