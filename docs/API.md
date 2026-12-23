# API Reference

Base URL: `http://{lanIp}:3000`

All routes marked 🔒 require a valid session cookie (`droplan_sess`) **or** loopback + valid per-launch `X-DropLAN-Token` header (`isAuthorizedLocalRequest`).  
Loopback requests (`127.0.0.1` / `::1`) without a valid `X-DropLAN-Token` receive `401 Unauthorized` (generic JSON body; fail-closed if `DROPLAN_LOCAL_SECRET` is unset). All HTTP requests must also carry an allowlisted `Host` header (IPv4/IPv6 literal, `localhost`, or `<os.hostname()>.local` at the listening port → `421` otherwise), and non-GET/preflight requests must match same-origin or a loopback Electron renderer origin (`403` otherwise, zero wildcard CORS).

---

## Public Endpoints

### `GET /api/health`

Health check. Returns 200 when server is ready.

```json
{ "status": "ok", "timestamp": "2026-06-27T10:00:00.000Z" }
```

### `GET /api/status`

```json
{ "status": "running", "port": 3000, "version": "0.1.0" }
```

### `GET /api/session-code`

Returns the session PIN. **Localhost + `X-DropLAN-Token` only** — returns `401` on loopback without the secret, `403` off-loopback.

```json
{ "code": "4753" }
```

### `POST /api/auth`

### `GET /api/auth/config`

Returns `{ "pinLength": 4 }` (or `6`) so the phone PIN page renders the configured number of digit inputs.

### `POST /api/auth`

Authenticate with the PIN. Sets `droplan_sess` + `droplan_device` cookies on success. Rate-limited per IP (5 failures → exponential lockout with `429` + `Retry-After`).

**Request body:**

```json
{ "code": "4753" }
```

**Success (200):**

```json
{ "ok": true }
```

**Failure (401 / 429):**

```json
{ "error": "Invalid code" }
```

### `GET /api/info`

```json
{ "hostname": "Shivs-MacBook", "appVersion": "0.1.0" }
```

---

## Protected Endpoints 🔒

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

### `POST /api/upload` & `POST /api/upload/chunk`

Upload one or more files (multipart field `files`, max 50 files, 500 GB per file) or resumable binary chunks (`<= 16 MiB` per chunk, `0 <= offset < totalSize` or `offset === 0` for empty files):

- Rejects chunks exceeding `min(totalSize - offset, 16 MiB)` immediately with `413` (`CHUNK_TOO_LARGE`) without corrupting prior verified chunks; malformed/negative/out-of-range offsets return `400`.
- Enforces `statfsSync` free-space pre-checks (`free >= totalSize + max(1 GiB, 5% of volume) + reservedBytesByOtherSessions`) returning `507` (`"Not enough free space on the Mac"`, `code: 'INSUFFICIENT_STORAGE'`) and quotas (`8` active chunk sessions / `64 GiB` pending per device, `32` total sessions → `429`).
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

Send a text or clipboard message (max 64 KB UTF-8, non-empty).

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

- With `?c={PIN}` and valid PIN → sets session cookie + redirects to `/`
- With valid session cookie → serves `browser-ui/index.html` (upload page)
- No session → serves `browser-ui/auth.html` (PIN entry)

---

## Admin Endpoints (Localhost + `X-DropLAN-Token` Only)

### `POST /api/push`

Create push offer(s) for selected Mac file(s) and notify target connected phone(s) via `file:push`. Returns `401` on loopback without valid `X-DropLAN-Token`, `403` off-loopback.

**Request body:**

```json
{ "filePaths": ["/Users/user/Desktop/slide.pdf"], "targetDeviceId": "device-uuid-or-all" }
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

| Event                | Payload                                                                                             | Description                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `file:received`      | `{ id, name, size, receivedAt }` (+ `deviceId`, `deviceName`, `diskPath` to `'renderer'` room only) | New file uploaded by phone (attribution stripped for `'phones-auth'`) |
| `file:removed`       | `{ id }`                                                                                            | File deleted from disk                                                |
| `files:reset`        | `{ files[] }`                                                                                       | Download folder changed — full file list reset                        |
| `server:connections` | `{ count, devices[] }`                                                                              | Phone connection count changed                                        |
| `upload:progress`    | `{ uploadId, filename, pct, received, total }`                                                      | Upload progress update                                                |
| `upload:error`       | `{ message, code }`                                                                                 | Upload failed server-side (disk full, permission denied, etc.)        |
| `file:push`          | `{ token, name, size, createdAt, expiresAt, downloadUrl }`                                          | Mac pushed a file to this phone (or `'all'`)                          |
| `push:progress`      | `{ token, name, pct, sent, total, deviceId, deviceName }`                                           | Mac → phone download streaming progress (1s throttled)                |
| `push:status`        | `{ token, status, deviceId, deviceName }`                                                           | Push state update (`'downloaded'` or `'waiting'` on abort)            |
| `push:cancelled`     | `{ token }`                                                                                         | Mac cancelled an active push offer                                    |
| `message:received`   | `{ id, text, sender, deviceId, deviceName, targetDeviceId, createdAt }`                             | New text/clipboard message routed to target + renderer                |
| `messages:cleared`   | `{}`                                                                                                | Message history cleared from localhost                                |
| `server:stopping`    | `{}`                                                                                                | Server about to shut down                                             |

### Auth

All Socket.IO handshakes enforce `Host` and `Origin` validation via `createSocketAllowRequest`. Phone sockets must have a valid `droplan_sess` cookie in the WebSocket upgrade request headers. Renderer sockets must send `query: { type: 'renderer' }`, connect from loopback, and pass `auth: { token }` matching `DROPLAN_LOCAL_SECRET`.
