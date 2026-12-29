# API Reference

Base URL: `http://{lanIp}:3000`

All routes marked 🔒 require a valid session cookie (`droplan_sess`) **or** loopback + valid per-launch `X-DropLAN-Token` header (`isAuthorizedLocalRequest`).  
Loopback requests (`127.0.0.1` / `::1`) without a valid `X-DropLAN-Token` receive `401 Unauthorized` (generic JSON body; fail-closed if `DROPLAN_LOCAL_SECRET` is unset). All HTTP requests must also carry an allowlisted `Host` header (IPv4/IPv6 literal, `localhost`, or `<os.hostname()>.local` at the listening port → `421` otherwise), and non-GET/preflight requests must match same-origin or a loopback Electron renderer origin (`403` otherwise, zero wildcard CORS).

---

## Public Endpoints

### `GET /api/health`

Minimal unauthenticated health check. Returns 200 when server is ready.

```json
{ "status": "ok" }
```

### `GET /api/auth/config`

Returns `{ "pinLength": 6 }` (or `4`) so the phone auth page renders the active digit count.

### `POST /api/auth`

Authenticate with the 4- or 6-digit PIN. Protected by per-source (`5` failures → `30s..15m`) and global (`>20` failures/10m → `60s..15m` global lockout; `>=50`/1h → PIN rotation) brute-force protection. Blocked devices/source `/64`s receive `403`.

**Request body:** `{ "code": "475392" }`

- When **Require approval** is ON and the device has not been approved this run: sets a `pending` `droplan_sess` cookie, emits `device:pending` to `'renderer'`, and returns `202` `{ "ok": true, "pending": true }` (capped at `3` concurrent pending requests globally and `1` per `30s` per source → `429`).
- When **Require approval** is OFF or device already approved: returns `200` `{ "ok": true }` with an `approved` session cookie (`Max-Age=86400`).

### `GET /api/auth/pending` & `POST /api/auth/pending/cancel`

Pending phone status poll and cancellation using the `pending` session cookie.

- `GET /api/auth/pending`: returns `{ "status": "pending", "expiresAt": "..." }` (`60s` TTL), `{ "status": "denied" | "expired" | "cancelled" }`, or `{ "status": "approved" }` (once approved by Mac, sets a freshly **rotated** `approved` `droplan_sess` cookie).
- `POST /api/auth/pending/cancel`: cancels own pending request, clears session cookie, and notifies `'renderer'`.

---

## Protected Endpoints 🔒

_Requires an **approved** `droplan_sess` cookie (`pending` sessions receive `403 { "pending": true }`) or loopback + valid `X-DropLAN-Token`._

### `GET /api/status` & `GET /api/info`

Moved behind authentication (`requireAuth`) so unauthenticated LAN/browser probes cannot enumerate Mac hostname or app version before login.

- `GET /api/status`: `{ "status": "running", "port": 3000, "version": "0.17.0" }`
- `GET /api/info`: `{ "hostname": "Shivs-MacBook", "appVersion": "0.17.0" }`

### `GET /api/files`

List all received files.

```json
{
  "files": [
    {
      "id": "uuid",
      "name": "photo.jpg",
      "size": 1048576,
      "receivedAt": "2026-06-27T10:00:00.000Z",
      "diskPath": "/Users/user/Downloads/DropLAN/photo.jpg",
      "deviceId": "dev-uuid",
      "deviceName": "iPhone (Safari)"
    }
  ]
}
```

> `diskPath`, `deviceId`, and `deviceName` are returned **only to authorized localhost callers** (`isAuthorizedLocalRequest(req)`) and stripped from remote phone and unauthenticated loopback responses. Disk-seeded files (startup or `fs.watch`) omit `deviceId`/`deviceName`.

### `GET /api/files/:id/location`

Returns the validated canonical disk path inside `UPLOAD_DIR` for a single received file ID (`{ id, name, diskPath }`). **Localhost + `X-DropLAN-Token` only** (`401` without secret on loopback, `403` off-loopback); used by Electron main-process ID-based IPC handlers.

### `GET /api/files/:id/download`

Stream file to client (`O_RDONLY | O_NOFOLLOW` + `fstat` regular-file verification after `realpathSync` containment check inside `UPLOAD_DIR`). Supports HTTP range requests (resume).

Headers set: `Content-Disposition: attachment`, `Accept-Ranges: bytes`

### `DELETE /api/files/:id`

Remove file from registry and disk (**localhost + `X-DropLAN-Token` only** — `401` without secret on loopback, `403` off-loopback). Pass `?registryOnly=1` when Electron main process already moved the file to macOS Trash via `shell.trashItem`.

```json
{ "success": true }
```

### `GET /api/android/apk/info` & `GET /api/android/apk`

HTTP-only (`:3000`) authenticated endpoints (`requireAuth`, `403 { pending: true }` for pending sessions, `401` on HTTPS `:3443`) for delivering a bundled signed Android APK to Android phone browsers:

- `GET /api/android/apk/info`: resolves `DROPLAN_ANDROID_APK_PATH` → `dist/server/assets/droplan-android.apk` (or packaged `server/assets/droplan-android.apk`) → `build/android/droplan-android.apk` → Android build output, verifying a regular non-symlink `.apk` (`lstat`/`realpath`). Returns `{ "available": false }` (`Cache-Control: no-store`) when absent, or `{ "available": true, "version": "0.17.0", "size": 1234567, "filename": "DropLAN-0.17.0.apk" }`.
- `GET /api/android/apk`: streams the validated regular `.apk` with `Content-Type: application/vnd.android.package-archive`, `Content-Disposition: attachment; filename="DropLAN-<version>.apk"`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store` (`404` when absent or symlinked).

### `POST /api/upload` & `POST /api/upload/chunk`

Upload one or more files (multipart field `files`, max 50 files, 500 GB per file) or resumable binary chunks (`<= 16 MiB` per chunk, `0 <= offset < totalSize` or `offset === 0` for empty files):

- Rejects chunks exceeding `min(totalSize - offset, 16 MiB)` immediately with `413` (`CHUNK_TOO_LARGE`) without corrupting prior verified chunks; malformed/negative/out-of-range offsets return `400`.
- `GET /api/upload/chunk/:uploadId` and `POST /api/upload/complete` retain completed upload summaries for the 30-minute TTL (`MAX_COMPLETED_CHUNK_CACHE = 256`, device-scoped) so retrying after a lost `/api/upload/complete` response returns `{ completed: true, uploaded }` / `{ uploaded }` idempotently without creating duplicate files.
- Enforces `statfsSync` free-space pre-checks (`free >= totalSize + max(1 GiB, 5% of volume) + reservedBytesByOtherSessions`) returning `507` (`"Not enough free space on the Mac"`, `code: 'INSUFFICIENT_STORAGE'`), upload initiation rate limit (`60/min` per device → `429`), and quotas (`8` active chunk sessions / `64 GiB` pending per device, `32` total sessions → `429`).
- Applies macOS `com.apple.quarantine` (`0081;<hex>;DropLAN;`) on received files at completion and sanitizes names via `sanitizeFileName` (NFC, control/bidi strip, `255` UTF-8 byte cap).

**Success (200):**

```json
{
  "uploaded": [{ "id": "uuid", "name": "file.pdf", "size": 2048, "receivedAt": "..." }]
}
```

### `GET /api/devices`

List currently connected phone clients. **Localhost + `X-DropLAN-Token` only** (`401` without secret, `403` off-loopback).

```json
{
  "devices": [{ "id": "uuid", "socketId": "abc", "connectedAt": "...", "name": "iPhone" }]
}
```

### `POST /api/shutdown`

Gracefully stop the server (**localhost + `X-DropLAN-Token` only** — `401` without secret, `403` off-loopback). Emits `server:stopping` to all sockets before closing.

```json
{ "ok": true }
```

### `GET /api/push/pending`

List active unconsumed push offers targeted at the requesting phone (`droplan_device` cookie) or `'all'`. Used on reconnect so phones don't miss pushes while asleep.

```json
{
  "pushes": [
    {
      "token": "hex",
      "name": "video.mp4",
      "size": 10485760,
      "createdAt": "...",
      "expiresAt": "...",
      "downloadUrl": "/api/push/hex"
    }
  ]
}
```

### `GET /api/push/:token`

Stream a pushed file from Mac to the target phone. Supports HTTP `Range` requests (`206 Partial Content`). Enforces valid session + matching `droplan_device` when `targetDeviceId !== 'all'`.

---

## Text & Clipboard Messages

### `GET /api/messages`

Return newest-first message history (bounded to 100 items, cleared on restart). Authorized localhost (`isAuthorizedLocalRequest` without phone cookie) receives all messages; authenticated phones and unauthenticated loopback callers receive device-scoped messages.

### `POST /api/messages`

Send a text or clipboard message (max 64 KB UTF-8, non-empty). Authenticated remote phones are rate-limited to `30/min` per device (`429` + `Retry-After`).

**Request body:**

```json
{ "id": "optional-uuid", "text": "Hello from Mac", "targetDeviceId": "device-uuid-or-all" }
```

- When called from authorized localhost (`X-DropLAN-Token`, Mac → Phone): requires at least one connected phone (`409` if none), validates `targetDeviceId` if specified (`404` if offline), emits `message:received` to target device sockets + `'renderer'`.
- When called from an authenticated phone (Phone → Mac): derives `deviceId` / `deviceName` from session + `deviceStore`, emits `message:received` to `'renderer'` + sender's sockets.

### `DELETE /api/messages`

Clear in-memory message history (**localhost + `X-DropLAN-Token` only** — `401` without secret, `403` for phones / off-loopback). Emits `messages:cleared` to `'renderer'` and `'phones-auth'`.

---

## Browser Routes

### `GET /`

- With `?q={token}` and valid unconsumed `90s` QR token → consumes token, creates `approved` or `pending` session cookie (unless blocked), and redirects `302` to `/` (static `?c=PIN` URLs are no longer honored)
- With valid **approved** session cookie → serves `v2.html` (or `index.html` when `ui=v1`), with strict SHA-256 CSP & `Cache-Control: no-store`
- With valid **pending** session cookie → serves `pending.html` (`"Waiting for approval on your Mac"`)
- No valid session → serves `auth.html` (PIN entry)

---

## Admin Endpoints (Localhost + `X-DropLAN-Token` Only)

### `GET /api/session-code`

Returns `{ "code": "..." }` for the active 4- or 6-digit PIN (`401` on loopback without secret, `403` off-loopback).

### `GET /api/devices/pending`

Lists active unapproved phone requests waiting on the Mac (`{ "pending": PendingApprovalRequest[] }`).

### `POST /api/devices/:id/approve` · `deny` · `block` · `disconnect`

Manage device admission & live session revocation:

- `/approve`: approves device for this server run and rotates the pending session token.
- `/deny`: denies request and deletes its pending session.
- `/block`: blocks the `deviceId` and normalized source `/64` for the server run and closes any active sockets (`session:expired`).
- `/disconnect`: revokes sessions + prior approval for `:id`, emits `session:expired`, and disconnects active device sockets.

### `POST /api/admin/qr`

Mints a single-use `24`-byte `base64url` QR token valid for `90s` (`{ "token", "expiresAt" }`, max `5` outstanding).

### `POST /api/admin/pin-length` & `POST /api/admin/require-approval`

Live security controls (no server restart):

- `POST /api/admin/pin-length`: `{ "pinLength": 4 | 6 }` — switches PIN length, rotates PIN, invalidates QR tokens, keeps approved sessions, and emits `session:pin-changed`.
- `POST /api/admin/require-approval`: `{ "requireApproval": boolean }` — toggles whether new phones require Mac approval.

### `POST /api/admin/push-grants`

Mint single-use opaque path grants (`pg_...`, 5-minute TTL, max 200) for validated regular files on Mac before creating push offers. Requires **localhost + `X-DropLAN-Token`** (`401` missing, `403` off-loopback).

**Request body:**

```json
{ "filePaths": ["/Users/user/Desktop/slide.pdf"] }
```

**Response:** `{ "grants": [{ "grantId": "pg_...", "name": "slide.pdf", "size": 204800 }] }` (`400` if any path is missing or not a regular file).

### `POST /api/push`

Create push offer(s) for authorized Mac file grants or contained download-folder `fileIds` and notify target connected phone(s) via `file:push`. Rejects raw `filePaths` (`400`), returns `401` on loopback without valid `X-DropLAN-Token`, and `403` off-loopback.

**Request body:**

```json
{ "grantIds": ["pg_..."], "fileIds": ["received-file-id"], "targetDeviceId": "device-uuid-or-all" }
```

**Success (200):**

```json
{
  "pushes": [
    {
      "token": "hex",
      "name": "slide.pdf",
      "size": 204800,
      "targetDeviceId": "device-uuid-or-all",
      "createdAt": "...",
      "expiresAt": "...",
      "downloadUrl": "/api/push/hex"
    }
  ]
}
```

### `GET /api/pushes`

List active push offers (localhost + `X-DropLAN-Token` only, Electron dashboard sync).

### `DELETE /api/push/:token`

Cancel/revoke an active push offer (localhost + `X-DropLAN-Token` only). Emits `push:cancelled` to target phone(s).

### `POST /api/admin/set-download-folder`

Change the download folder at runtime — no server restart needed. Called by Electron after the user picks a new folder in Settings. Requires `X-DropLAN-Token` (`401` missing, `403` off-loopback).

**Request body:**

```json
{ "folder": "/Users/user/Documents/Drops" }
```

**Success (200):**

```json
{ "ok": true, "folder": "/Users/user/Documents/Drops" }
```

### `GET /api/admin/ui-version` & `POST /api/admin/set-ui-version`

Read or switch active phone browser interface (`'v1'` → `index.html`, `'v2'` → `v2.html`) at runtime without restarting the server or invalidating sessions. Requires loopback + `X-DropLAN-Token` (`401` missing, `403` off-loopback); `POST` body `{ "uiVersion": "v1" | "v2" }`.

---

### Server → Client

| Event                     | Payload                                                                                             | Description                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `file:received`           | `{ id, name, size, receivedAt }` (+ `deviceId`, `deviceName`, `diskPath` to `'renderer'` room only) | New file uploaded by phone (attribution stripped for `'phones-auth'`)     |
| `file:removed`            | `{ id }`                                                                                            | File deleted from disk                                                    |
| `files:reset`             | `{ files[] }`                                                                                       | Download folder changed — full file list reset                            |
| `server:connections`      | `{ count, devices[] }`                                                                              | Phone connection count changed                                            |
| `upload:progress`         | `{ uploadId, filename, pct, received, total }`                                                      | Upload progress update                                                    |
| `upload:error`            | `{ message, code }`                                                                                 | Upload failed server-side (disk full, permission denied, etc.)            |
| `file:push`               | `{ token, name, size, createdAt, expiresAt, downloadUrl }`                                          | Mac pushed a file to this phone (or `'all'`)                              |
| `push:progress`           | `{ token, name, pct, sent, total, deviceId, deviceName }`                                           | Mac → phone download streaming progress (1s throttled)                    |
| `push:status`             | `{ token, status, deviceId, deviceName }`                                                           | Push state update (`'downloaded'` or `'waiting'` on abort)                |
| `push:cancelled`          | `{ token }`                                                                                         | Mac cancelled an active push offer                                        |
| `message:received`        | `{ id, text, sender, deviceId, deviceName, targetDeviceId, createdAt }`                             | New text/clipboard message routed to target + renderer                    |
| `messages:cleared`        | `{}`                                                                                                | Message history cleared from localhost                                    |
| `device:pending`          | `{ id, kind?, deviceId, deviceName, sourceIp, createdAt, expiresAt }`                               | New browser or Android pairing device waiting for approval (`'renderer'`) |
| `device:pending:resolved` | `{ id, status }`                                                                                    | Pending request approved, denied, cancelled, or expired (`'renderer'`)    |
| `devices:trusted`         | `{ devices: TrustedDeviceSummary[] }`                                                               | Updated trusted Android device list (`'renderer'` room only)              |
| `device:removed`          | `{ deviceId, reason }` (`'forgotten' \| 'replaced'`)                                                | Evict forgotten/re-paired device from Mac sidebar (`'renderer'` room)     |
| `session:pin-changed`     | `{ reason }`                                                                                        | Active PIN rotated (`'brute_force'` or `'settings'`, `'renderer'`)        |
| `session:expired`         | `{ reason, message? }`                                                                              | Sent to a disconnected/blocked/`'forgotten'` client before disconnect     |
| `auth:pending`            | `{ status: 403, pending: true }`                                                                    | Sent to pending phone sockets (no room memberships)                       |
| `server:stopping`         | `{}`                                                                                                | Server about to shut down                                                 |

### Auth & Limits

All Socket.IO handshakes enforce `Host` and `Origin` validation via `createSocketAllowRequest` and cap payloads via `maxHttpBufferSize: 100 KB`. Approved phone sockets join `'phones-auth'` and register in `deviceStore`. Unauthenticated and `pending` phone sockets receive zero rooms, are capped at `5` per normalized source address and `20` total (`429` above cap), and auto-disconnect after `10s` if not approved. Renderer sockets must send `query: { type: 'renderer' }`, connect from loopback on HTTP `:3000`, and pass `auth: { token }` matching `DROPLAN_LOCAL_SECRET`.

---

## Native Android HTTPS Protocol (`:3443`)

For full details see [ANDROID_PROTOCOL.md](./ANDROID_PROTOCOL.md).

- **Public HTTPS routes** (no Bearer token):
  - `GET /api/health`
  - `POST /api/pair`: `{ token, installId, deviceName }` → consumes single-use `90s` pairing token (`401` replay/expired) and creates mandatory pending approval (`202` `{ status: 'pending', pollToken, expiresAt }`).
  - `POST /api/pair/status`: `{ pollToken }` → returns `pending | denied | expired | approved` (`approved` delivers `{ deviceId, deviceToken }` once).
- **Authenticated HTTPS routes** (`Authorization: Bearer <deviceToken>`, rejected `401` on HTTP `:3000`): `/api/status`, `/api/info`, `/api/files*`, `/api/upload*`, `/api/push*`, `/api/messages*`. Browser cookies, PIN auth, `?q=` tokens, and localhost/admin routes are rejected on HTTPS.
- **Localhost Android admin routes** (HTTP loopback + `X-DropLAN-Token` only):
  - `GET /api/admin/android/info`: returns `{ httpsPort, serverId, fingerprintDisplay, tlsKeyLostWarning }`.
  - `POST /api/admin/android/pair-qr`: mints single-use `90s` pairing token + SPKI `fingerprintBase64Url` / `fingerprintDisplay`.
  - `GET /api/devices/trusted`: lists persisted trusted Android devices (`TrustedDeviceSummary[]`).
  - `DELETE /api/devices/trusted/:id`: forgets device immediately, deletes hash from `trusted-devices.json`, emits `session:expired { reason: 'forgotten' }`, and closes active sockets.
