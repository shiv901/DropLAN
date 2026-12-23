# Security

## Threat Model

DropLAN is designed for **trusted local networks** (home, small office). It is NOT designed to be exposed to the internet or used on adversarial networks (public Wi-Fi, corporate with unknown peers).

---

## Authentication: Session PIN

- A **4- or 6-digit PIN** (`PIN_LENGTH` env, default `4`) is generated at server startup using `crypto.randomInt`.
- The PIN is displayed in the Electron UI and embedded in the QR code URL (`?c=1234`).
- Phones must authenticate via `POST /api/auth` (manual PIN entry) or by scanning the QR (auto-auth via `GET /?c=1234`). Both are protected by per-IP rate limiting (5 failures → exponential lockout starting at 30s, returning `429`).
- PIN validation uses `crypto.timingSafeEqual`.
- On success, the server sets two cookies:
  - `droplan_sess` — 32-byte hex session token, `HttpOnly; SameSite=Lax; Path=/`. In-memory `Map<token, { deviceId }>`, cleared on restart.
  - `droplan_device` — HMAC-SHA256 signed stable device ID (`<uuid>.<hmacHex>`, `SameSite=Lax; Path=/; Max-Age=31536000`). Verified with `crypto.timingSafeEqual` at login/QR issuance so forged/tampered device cookies receive a fresh UUID; authenticated APIs read device identity strictly from `droplan_sess` (`resolveCookieDeviceId`), never falling back to `droplan_device`.

**Why `HttpOnly`**: Cannot be read or stolen by JavaScript — protects against XSS attacks on the phone browser.

**Why `SameSite=Lax`**: Protects state-changing cross-site requests while allowing top-level navigation (`GET /?c=PIN` from camera QR scan) to set and retain cookies reliably on mobile browsers. Also included automatically in WebSocket upgrade handshakes.

- The PIN resets every server restart. Old sessions are invalidated.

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

- **Secret lifecycle**: Generated once per Electron app launch in `packages/electron/src/main.ts` (persists across in-app server stop/start and renderer reloads, rotates only when the app restarts, and is never logged or written to disk). Passed to the server subprocess via `utilityProcess.fork` env (`scripts/dev.mjs` generates it cleanly in dev).
- **`app:getLocalSecret` IPC gate**: `packages/electron/src/security.ts` (`isAuthorizedLocalSecretCaller`) verifies `event.sender === mainWindow.webContents` and `event.senderFrame === mainWindow.webContents.mainFrame` at the app's own URL (Vite dev origin or packaged `file://` path), rejecting subframes and child windows. The renderer invokes `app:getLocalSecret` on load and on Socket.IO reconnect without storing it on `window` or `window.electron`.
- **Host allowlist & Scoped CORS**: All HTTP requests and Socket.IO handshakes enforce a strict `Host` allowlist (`IPv4`/`IPv6` literal, `localhost`, or `<os.hostname()>.local` at the listening port → `421 Misdirected Request` otherwise). Wildcard `Access-Control-Allow-Origin: *` and `cors: { origin: '*' }` are removed: same-origin phones receive no CORS headers; foreign origins get `403 Forbidden` (no CORS headers) on preflight/mutations/sockets; loopback `Origin: null` / `file://` reflects `Access-Control-Allow-Origin: null` strictly for transport while `X-DropLAN-Token` enforces authorization.

Applied to all `/api/*` routes except: `/api/health`, `/api/auth`, `/api/auth/config`, `/api/status`, `/api/session-code` (which enforces `requireLocalAdmin` directly).

---

## Socket.IO Auth Middleware & Rooms

`createSocketAllowRequest` rejects invalid `Host` headers and foreign `Origin` headers on both WebSocket upgrades and Engine.IO polling requests:

```ts
io.use((socket, next) => {
  if (socket.handshake.query.type === 'renderer') {
    const token = socket.handshake.auth?.token;
    return isLocalhost(socket.handshake.address) && isValidLocalSecret(token)
      ? next()
      : next(new Error('Unauthorized'));
  }
  if (socket.handshake.query.type === 'phone') return next(); // session checked on connection
  const token = parseCookie(socket.handshake.headers.cookie, 'droplan_sess');
  if (isValidSession(token)) return next();
  next(new Error('Unauthorized'));
});
```

- Authorized loopback `renderer` sockets join the `'renderer'` room.
- Authenticated phones join `'phones-auth'` and register in `deviceStore`.
- Unauthenticated phone sockets are not added to `'phones-auth'` or `deviceStore` and never receive `file:received`, `files:reset`, `server:connections`, `push:progress`, or `push:status`.

---

## Localhost-Only Admin Endpoints

Require loopback IP (`403` off-loopback) **and** valid `X-DropLAN-Token` (`401` on loopback without secret):

- `GET /api/session-code` — returns the PIN.
- `GET /api/devices` — lists connected devices.
- `POST /api/shutdown` — stops server.
- `POST /api/admin/set-download-folder` — updates download directory.
- `GET /api/admin/ui-version` & `POST /api/admin/set-ui-version` — reads/switches phone UI version (`v1` | `v2`).
- `DELETE /api/files/:id` & `DELETE /api/messages` — file removal and history clearing.

## Localhost-Only & Device-Scoped: Send to Phone (`/api/push*`)

- `POST /api/push`, `GET /api/pushes`, and `DELETE /api/push/:token` require loopback + valid `X-DropLAN-Token` (`403` off-loopback, `401` on loopback without secret) so external origins and LAN peers cannot read arbitrary Mac paths.
- `POST /api/push` resolves `realpathSync` and verifies the target is a regular file before minting a 24-byte random hex token (15-min TTL).
- `GET /api/push/:token` and `GET /api/push/pending` require a valid `droplan_sess` cookie (via `requireAuth`) and authorize against the **session-bound `deviceId`** (preventing `droplan_device` cookie spoofing).
- `push:progress` and `push:status` emit strictly to the `'renderer'` room so push tokens are never broadcast to phone sockets.

---

## Electron Security

- `contextIsolation: true`, `nodeIntegration: false` — renderer cannot access Node APIs directly.
- `webSecurity: true` — standard browser security model enforced.
- `sandbox: false` — required because the preload loads `require('./security')`. With `sandbox: true`, this `require` fails silently and `window.electron` is never defined. Security is maintained by `contextIsolation` (the actual boundary), not sandbox.
- All Node access goes through `preload.ts` via `contextBridge`.
- `security.ts` — allowlisted IPC channels (`isAllowedInvokeChannel` / `isAllowedSendChannel`) and `isAuthorizedLocalSecretCaller` (main-window / main-frame URL guard for `app:getLocalSecret`).
- **ID-based download-folder IPCs (`fileIpc.ts`, `main.ts`, `files.ts`) (`F-06`)**: Renderer-initiated actions on received files (`app:openFile`, `app:previewFile`, `app:showItemInFolder`, `app:trashFile`, `app:getFileThumbnail`, `app:showFileContextMenu`) pass an opaque `fileId` rather than raw filesystem paths. Main resolves `GET /api/files/:id/location` (localhost + `X-DropLAN-Token`) and immediately re-validates `lstatSync` regular/non-symlink status and `realpathSync` containment inside `downloadFolder`, acting strictly on the resolved `realPath`. Exempt channels: `app:selectFiles` and `app:validateDropPaths` return user-selected source paths for Send to Phone after verifying regular-file status (`realpathSync` + `statSync().isFile()`).
- **Quarantine & dangerous file prompt (`safety.ts`, `quarantine.ts`, `fileIpc.ts`) (`F-06`)**: Completed uploads (multer & chunked) receive macOS `com.apple.quarantine` (`0081;<hex>;DropLAN;` via `execFile('xattr', ...)`). `app:openFile` runs `isDangerousFileType` in main (`classifyDangerousFile` handling uppercase, trailing dots/spaces, double extensions, bidi controls, executables, installers, web/macro docs) and requires native `"This file can run code"` confirmation (`Cancel` default vs `Open anyway`, suggesting Reveal in Finder); Quick Look (`app:previewFile`) and `Reveal in Finder` (`app:showItemInFolder`) remain prompt-free.
- **Symlink defense, `O_NOFOLLOW`, upload bounds & filename sanitization (`pathContainment.ts`, `streamFile.ts`, `fileStore.ts`, `upload.ts`) (`F-06`, `F-08`)**: `seedFromDisk` / `watchUploadDir` skip symlinks/directories/FIFOs via `lstatSync`; download & push streaming opens descriptors with `O_RDONLY | O_NOFOLLOW` + `fstatSync().isFile()`; filenames are sanitized (`NFC`, control/bidi override strip, separator replacement, leading/trailing dot & space trim, `.`/`..` guard, `255` UTF-8 byte cap); chunk uploads enforce `min(totalSize - offset, 16 MiB)` overshoot aborts preserving prior chunks (`413`), `statfsSync` headroom + reservation checks (`free >= totalSize + max(1 GiB, 5%) + reservedBytesByOtherSessions` → `507`), and quotas (`8`/dev, `64 GiB`, `32` total → `429`).
- **Untrusted upload/filename safety (`routes/upload.ts`, `browser-ui/index.html`)**: `decodeURIComponent` in multipart upload tracking is wrapped in `try/catch` with `sanitizeName()` (`F-02`); both V1 `index.html` and V2 UIs render filenames and messages strictly via DOM `.textContent` / React text nodes without inline `onclick` interpolation (`F-03`).
- **Safe external URLs (`app:openExternal` / `externalUrl.ts`)**: All clicked links are parsed via `new URL()` in the Electron main process (`https:` opens via `shell.openExternal`, `http:` prompts via `dialog.showMessageBox` `"Open unencrypted link?"` w/ session-only checkbox, non-HTTP(S) schemes rejected with `"Can't open this link type"`).
- **Attribution privacy (`routes/upload.ts`, `routes/files.ts`)**: `deviceId` / `deviceName` / `diskPath` are attached strictly for localhost responses and `'renderer'` Socket.IO rooms; remote phone responses and `'phones-auth'` emits omit them.
- `trafficLightPosition: { x: 16, y: 16 }` — macOS-only; positions traffic lights inside the custom titlebar. Without it, traffic lights overlap header content at the default position.

---

## What Is NOT Protected

- **Renderer raw-path residual risk on `POST /api/push`**: Because the renderer holds `DROPLAN_LOCAL_SECRET` and calls `POST /api/push` directly with `filePaths`, main-process checks on `app:selectFiles` / `app:validateDropPaths` do not stop a compromised renderer from pushing arbitrary Mac-readable files (mitigated partially by server `realpathSync` / `isFile()` checks). Planned follow-up (tracked in `TODO.md` alongside Zero-CORS main-process proxying): main issues opaque one-time **path grants** when files are picked/dropped and `POST /api/push` redeems grants rather than raw paths.
- **Download without knowing filename** — `GET /api/files/:id/download` is protected by auth, but no per-file access control beyond session.
- **Encryption in transit** — Plain HTTP/WS. LAN eavesdropping is possible.
- **Public network safety** — PIN is visible on the Mac screen. Avoid use on untrusted networks.

---

## Future

- [x] Rate limit on `/api/auth` & `GET /?c=` (5 attempts, then exponential lockout)
- [x] Configurable PIN length (`4` / `6` digits in settings panel)
- [ ] Request-to-connect mode (phone requests, Mac must approve)
- [ ] HTTPS via self-signed cert (for encrypted LAN transport)
