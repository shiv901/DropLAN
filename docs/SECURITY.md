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
  - `droplan_device` — stable device UUID, `SameSite=Lax; Path=/; Max-Age=31536000` (1 year). For device identity.

**Why `HttpOnly`**: Cannot be read or stolen by JavaScript — protects against XSS attacks on the phone browser.

**Why `SameSite=Lax`**: Protects state-changing cross-site requests while allowing top-level navigation (`GET /?c=PIN` from camera QR scan) to set and retain cookies reliably on mobile browsers. Also included automatically in WebSocket upgrade handshakes.

- The PIN resets every server restart. Old sessions are invalidated.

---

## Middleware: `requireAuth`

Location: `packages/server/src/middleware/requireAuth.ts`

```
Request from 127.0.0.1 / ::1 / ::ffff:127.0.0.1  →  always next() (Electron trusted)
Request with valid droplan_sess cookie             →  next()
Otherwise                                          →  401 Unauthorized
```

Applied to all `/api/*` routes except: `/api/health`, `/api/auth`, `/api/auth/config`, `/api/status`.

---

## Socket.IO Auth Middleware & Rooms

```ts
io.use((socket, next) => {
  if (socket.handshake.query.type === 'renderer') {
    return isLocalhost(socket.handshake.address) ? next() : next(new Error('Unauthorized'));
  }
  if (socket.handshake.query.type === 'phone') return next(); // session checked on connection
  const token = parseCookie(socket.handshake.headers.cookie, 'droplan_sess');
  if (isValidSession(token)) return next();
  next(new Error('Unauthorized'));
});
```

- Loopback `renderer` sockets join the `'renderer'` room.
- Authenticated phones join `'phones-auth'` and register in `deviceStore`.
- Unauthenticated phone sockets are not added to `'phones-auth'` or `deviceStore` and never receive `file:received`, `files:reset`, `server:connections`, `push:progress`, or `push:status`.

---

## Localhost-Only Admin Endpoints

- `GET /api/session-code` — returns the PIN (`403` for non-localhost).
- `GET /api/devices` — lists connected devices (`403` for non-localhost).
- `POST /api/shutdown` — stops server (`403` for non-localhost).
- `POST /api/admin/set-download-folder` — updates download directory (`403` for non-localhost).

## Localhost-Only & Device-Scoped: Send to Phone (`/api/push*`)

- `POST /api/push`, `GET /api/pushes`, and `DELETE /api/push/:token` are **localhost-only** (`403` for non-loopback IPs) so LAN peers cannot read arbitrary Mac paths.
- `POST /api/push` resolves `realpathSync` and verifies the target is a regular file before minting a 24-byte random hex token (15-min TTL).
- `GET /api/push/:token` and `GET /api/push/pending` require a valid `droplan_sess` cookie (via `requireAuth`) and authorize against the **session-bound `deviceId`** (preventing `droplan_device` cookie spoofing).
- `push:progress` and `push:status` emit strictly to the `'renderer'` room so push tokens are never broadcast to phone sockets.

---

## Electron Security

- `contextIsolation: true`, `nodeIntegration: false` — renderer cannot access Node APIs directly.
- `webSecurity: true` — standard browser security model enforced.
- `sandbox: false` — required because the preload loads `require('./security')`. With `sandbox: true`, this `require` fails silently and `window.electron` is never defined. Security is maintained by `contextIsolation` (the actual boundary), not sandbox.
- All Node access goes through `preload.ts` via `contextBridge`.
- `security.ts` — allowlisted IPC channels (`isAllowedInvokeChannel` / `isAllowedSendChannel`) and `webRequest`/permission guards.
- **Safe external URLs (`app:openExternal` / `externalUrl.ts`)**: All clicked links are parsed via `new URL()` in the Electron main process (`https:` opens via `shell.openExternal`, `http:` prompts via `dialog.showMessageBox` `"Open unencrypted link?"` w/ session-only checkbox, non-HTTP(S) schemes rejected with `"Can't open this link type"`).
- **Attribution privacy (`routes/upload.ts`, `routes/files.ts`)**: `deviceId` / `deviceName` / `diskPath` are attached strictly for localhost responses and `'renderer'` Socket.IO rooms; remote phone responses and `'phones-auth'` emits omit them.
- `trafficLightPosition: { x: 16, y: 16 }` — macOS-only; positions traffic lights inside the custom titlebar. Without it, traffic lights overlap header content at the default position.

---

## What Is NOT Protected

- **Download without knowing filename** — `GET /api/files/:id/download` is protected by auth, but no per-file access control beyond session.
- **Encryption in transit** — Plain HTTP/WS. LAN eavesdropping is possible.
- **Public network safety** — PIN is visible on the Mac screen. Avoid use on untrusted networks.

---

## Future

- [x] Rate limit on `/api/auth` & `GET /?c=` (5 attempts, then exponential lockout)
- [x] Configurable PIN length (`4` / `6` digits in settings panel)
- [ ] Request-to-connect mode (phone requests, Mac must approve)
- [ ] HTTPS via self-signed cert (for encrypted LAN transport)
