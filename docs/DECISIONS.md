# Design Decisions

## Authentication: 6-digit Default PIN, Single-Use QR, Device Approval & Session Cookie

**Decision**: New installs generate a random 6-digit PIN at server startup (live-switchable between `4` and `6` digits in Settings without disconnecting active devices). Phones connect via:

- Manual PIN entry (`POST /api/auth`)
- Single-use QR tokens (`http://{lanIp}:3000/?q={token}`, `24`-byte `base64url`, `90s` TTL, max `5` outstanding) minted via `app:refreshQr`

When **Require approval for new devices** (default ON) is enabled, newly seen phones receive a `pending` session (`pending.html`) until the Mac approves (**Allow**, **Deny**, or **Block**).

**Why**: Protects LAN transfers even against passive observation of static QR URLs or guessed 4-digit PINs while keeping approved phones seamless for the rest of the server run.

**Session storage**: `HttpOnly; SameSite=Lax; Max-Age=86400` cookie (`droplan_sess`), 32-byte random hex tokens with `24h` absolute TTL, `12h` idle TTL, max `10` active sessions, and token rotation when a `pending` session becomes `approved`. Invalidated on server restart, **Disconnect**, **Block**, or pending PIN rotation.

---

## Per-Launch Secret Replaces Bare Loopback Trust (`F-01`)

**Decision**: _(Superseded **Option 1** with **Zero-CORS Option 2**)_ Loopback IPs (`127.0.0.1` / `::1`) are never trusted by IP alone. Electron main generates a 32-byte random `DROPLAN_LOCAL_SECRET` once per app launch and passes it to the server subprocess (`scripts/dev.mjs` in dev), but **never exposes the secret to the renderer**. Instead, all renderer API calls (`app:apiRequest`), push requests (`app:pushFiles`), and `type=renderer` Socket.IO events (`app:socketConnect` → `server:event`) proxy strictly through the Electron main process (`mainTransport.ts`), guarded by `isAuthorizedLocalSecretCaller` (`mainWindow.webContents.mainFrame` at `app://droplan` or `VITE_DEV_SERVER_URL`). Every Mac admin endpoint (`requireLocalAdmin`) and Socket.IO `type=renderer` handshake checks `X-DropLAN-Token` / `auth.token` via SHA-256 `crypto.timingSafeEqual` and fails closed when unset.

**Why**: Removing `DROPLAN_LOCAL_SECRET` and `socket.io-client` from renderer JS prevents any future renderer bug or XSS from reading the admin token or connecting directly to Express (`connect-src 'self'`), while keeping local Express testability intact.

---

## Strict Host Allowlist & Scoped Origin Policy (`F-01`, Zero Wildcard CORS)

**Decision**: Removed all CORS headers (`Access-Control-Allow-Origin`, `OPTIONS` preflight allowances, and Socket.IO `cors`) from Express (`Zero-CORS`). Express and Socket.IO `allowRequest` enforce a strict `Host` header allowlist (`IPv4`/`IPv6` literals, `localhost`, or `<os.hostname()>.local` matching the listening port → `421` otherwise) and same-origin checks (same-origin phone browsers get zero CORS headers; any cross-origin request including `app://droplan`, Vite dev origins, `file://`, and `Origin: null` receives `403 Forbidden` with zero CORS headers). Electron renderer traffic uses main-process IPC (`mainTransport.ts`).

**Why**: Defeats DNS rebinding across changing DHCP LAN IPs without hardcoding addresses, eliminates `file://`/`Origin: null` CORS exceptions (where sandboxed iframes on foreign sites also send `Origin: null`), and lets phone same-origin traffic work natively without CORS.

---

## Custom Privileged Protocol (`app://droplan`) & Electron `sandbox: true` (`F-07`)

_(Superseded `sandbox: false` and `Origin: null` / `file://` decisions)_

**Decision**:

- Bundle `packages/electron/src/preload.ts` (and its static import `./security`) into a single CommonJS artifact (`dist/electron/preload.js`) using `esbuild` so the renderer no longer requires unbundled `require('./security')` at runtime, enabling `sandbox: true` in `BrowserWindow` `webPreferences` + `app.enableSandbox()` before `ready`.
- Serve the non-dev Electron renderer over custom privileged scheme `app://droplan/index.html` (`protocol.registerSchemesAsPrivileged` + `protocol.handle('app', ...)`, symlink-contained in `clientDistRoot`), disable `GrantFileProtocolExtraPrivileges`, enforce strict `connect-src` (`127.0.0.1` + Vite dev), deny popups/permissions/external navigations, lock DevTools when `app.isPackaged`, and flip production fuses in `packages/electron/afterPack.mjs` (staging through `os.tmpdir()` on macOS so iCloud/FileProvider `com.apple.FinderInfo` on Desktop checkouts does not break `codesign --force --deep`).
- Upgraded `electron` `27.3.11` → `45.8.2`, updated `app:readClipboard` / `app:writeClipboard` for Electron 45's async `clipboard` APIs, and switched renderer API/socket URLs in `packages/client` from `localhost` to `127.0.0.1` to match `connect-src` cleanly.

**Why**: Runs the renderer inside full Chromium OS sandboxing, shuts off `ELECTRON_RUN_AS_NODE` / `NODE_OPTIONS` / `--inspect` / tampered-ASAR attacks (`EnableEmbeddedAsarIntegrityValidation: true` verified working unsigned on macOS arm64), and removes `file://` / `Origin: null` attack surface cleanly before any future main-process transport migration.

---

## In-Memory File Store + `fs.watch`

**Decision**: Received files are tracked in an in-memory `Map` (keyed by UUID). On startup, the store is seeded by scanning `~/Downloads/DropLAN`. An `fs.watch` watcher detects external drops (Finder, AirDrop) and syncs without a restart.

**Why**: Avoids SQLite or any database dependency. Files never leave the local disk. The watch approach was added after the user reported that Finder-dropped files didn't appear without restarting.

---

## Browser UI: Plain HTML, No Framework

**Decision**: `auth.html` and `index.html` are self-contained HTML files with vanilla JS and inline CSS. No React, no build step.

**Why**: The phone browser-UI has minimal logic. Adding a build step for it would complicate the pipeline. The files are simply copied to `dist/server/browser-ui/` at build time.

**Build script fix**: The original `cp -r src/browser-ui dest/` nested the directory inside itself on second runs. Fixed to `cp -r src/browser-ui/. dest/` which always copies contents.

---

## Device Registry (Foundation for Send-to-Phone)

**Decision**: Each phone that authenticates gets a stable UUID (`droplan_device` cookie, 1-year expiry). The `deviceStore` maps this ID to the phone's current socket ID.

**Why**: Enables future "send to phone" feature — you need a socket ID to push a file event to a specific device. The registry is built now so the architecture doesn't need to change later.

---

## QR Code Embeds Short-Lived Single-Use Token (`?q=`)

**Decision**: The QR URL encodes `http://{lanIp}:3000/?q={token}` (`24` random bytes `base64url`, `90s` TTL, consumed on first hit). The V2 sidebar QR panel mints/refreshes tokens on expand (`app:refreshQr`) and every `60s` while expanded, clearing the image on collapse. Static `?c=PIN` URLs were removed.

**Why**: Avoids embedding the reusable PIN in URLs, server logs, or browser history while preserving instant camera login. The displayed `lanUrl` stays completely token-free.

---

## `SameSite=Lax` Cookies & Strict SHA-256 CSP

**Decision**: Continue using `HttpOnly; SameSite=Lax` cookies rather than localStorage tokens, and serve all four phone pages (`auth.html`, `pending.html`, `v2.html`, `index.html`) with strict startup-computed SHA-256 CSP headers (`script-src 'self' 'sha256-...'`, `style-src 'self' 'sha256-...'`, zero `'unsafe-inline'`).

**Why**: `SameSite=Lax` works seamlessly with top-level QR redirects (`GET /?q=token` → `/`) and WebSocket upgrades while blocking cross-site mutations; stripping the remaining inline `onclick`/`style` attributes in `index.html` lets V1 and V2 enforce identical CSP without weakening security.

---

## Historical Note: Original `sandbox: false` & `file://` Decisions (Superseded in `F-07`)

In early `0.x` on Electron 27, unbundled `require('./security')` forced `sandbox: false` and packaged builds loaded via `file://` (`Origin: null`). Both decisions are superseded by **Custom Privileged Protocol (`app://droplan`) & Electron `sandbox: true` (`F-07`)** above.

---

## `HttpOnly` Session Cookie over localStorage / Bearer Token

**Decision**: Session tokens are stored in an `HttpOnly; SameSite=Lax` cookie, not in `localStorage` or sent as an `Authorization: Bearer` header.

**Why**:

- `HttpOnly` — cookie cannot be read or stolen by JavaScript (XSS protection)
- `SameSite=Lax` — protects state-changing cross-site requests while preserving cookies on top-level QR redirects (`GET /?q=token` → `/`) on mobile browsers
- Cookies are sent automatically by browsers in both HTTP requests AND in the WebSocket upgrade handshake — no JS plumbing needed to pass the token to socket.io

**What was rejected**:

- _localStorage_ — readable by any JS on the page; requires explicit JS code to attach to every request
- _Bearer token in header_ — requires phone browser to store token and attach to socket.io `auth` option; more complex than relying on automatic cookie behavior

---

## In-Memory Store over SQLite

**Decision**: File metadata is stored in an in-memory `Map`. SQLite was explicitly on the roadmap but deprioritised.

**Why it was rejected early**: The `fs.watch` watcher + `seedFromDisk` approach means the disk is always the source of truth. On restart, the file list is rebuilt from `~/Downloads/DropLAN` automatically. This eliminates the need for a database for the core use-case. SQLite would add complexity (migrations, WAL mode, file path) for a benefit that `fs.watch` already provides.

**Trade-off**: File metadata (e.g. `receivedAt` timestamp) is lost on restart. Acceptable for v0.x.

---

## Filename Strategy: Mirrors macOS Finder Copy Behavior

**Decision**: `uniqueFilename()` in `upload.ts` names files like macOS Finder:

1. Strip path separators and control characters (prevents directory traversal)
2. Use original filename as-is if no conflict exists
3. If conflict: try `stem (2).ext`, `stem (3).ext`, etc.
4. UUID only if the entire sanitised name is empty (e.g. file named `\x00`)

**Why**: Users expect files to have readable names, not UUID prefixes. The ` (N)` suffix convention is familiar from macOS and Windows.

---

## Scoped CORS Over Wildcard `*` (`F-01`, Tightened in `F-07`)

_(Superseded **CORS `*` Intentional**)_ Phone pages are served from the same HTTP origin as the server API (`http://{lanIp}:3000`) and do not require CORS headers. Wildcard `Access-Control-Allow-Origin: *` was removed and replaced with the strict `Host` allowlist + scoped Electron-only loopback CORS (`app://droplan` in production/E2E, exact `VITE_DEV_SERVER_URL` in dev; `Origin: null`/`file://` rejected with `403`), with `X-DropLAN-Token` enforcing trust.

---

## Unused Packages Removed & Toolchain Upgrades (`F-10`)

**Decision**:

- Removed unused `argon2`, `uuid`, and `zod` from `packages/server`, removed unused `tailwindcss`/`postcss`/`autoprefixer` (plus legacy `postcss.config.js` / `tailwind.config.js`) from `packages/client` (DropLAN uses vanilla CSS), and moved `@types/multer` and `@types/qrcode` into `devDependencies`.
- Upgraded server runtime (`express` 5 with shared `readRouteParam`, `multer` 2.5, `socket.io` 4.8.4), build/test tooling (`typescript` 6.0.3 with `node16` / explicit `rootDir` & `types`, `eslint` 10 flat config in `eslint.config.mjs` + unified `typescript-eslint`, `vite` 8, `vitest` 5, `concurrently` 10, explicit `esbuild` `0.28.2` devDependency), and client (`react`/`react-dom` 19, `zustand` 5).
- Bumped `engines.node` and `.nvmrc` to `>=22` / `22` to satisfy `vite@8`, `vitest@5`, and `concurrently@10`.

**Why**:

- PIN validation uses `crypto.timingSafeEqual` on short-lived LAN codes (not stored passwords), so `argon2` added an unused native install script without security benefit.
- Express 5 resolves transitive `body-parser`/`proxy-addr` advisories and modernizes route/query handling; ESLint 10 flat config replaces legacy `.eslintrc.json`; explicit `esbuild` avoids relying on Vite's removed `esbuild` transitive hoist; React 19 & Zustand 5 stay current with zero `overrides` needed.
- `typescript` stays on `6.0.3` (instead of `7.1.2`) until `typescript-eslint` raises its `<6.1.0` peer bound; `electron` (`45.8.2`), `electron-builder` (`^26.18.1`), and `@electron/fuses` (`^2.1.3`) were subsequently upgraded and locked down in `F-07`.

---

## Send to Phone: TTL Push Tokens & Direct Streaming

**Decision**: Pushing files from Mac to phone creates an in-memory `PushOffer` keyed by a 24-byte random hex token with a 15-minute TTL (`pushStore.ts`), streaming directly from the original Mac file path via `GET /api/push/:token`.

**Why**:

- **Zero-copy**: Streaming directly from the source path handles multi-GB files without duplicating data into `~/Downloads/DropLAN`.
- **TTL instead of single-hit burn**: iOS Safari issues `Range: bytes=0-1` probe requests before downloading; deleting a token on the first HTTP request would break Safari downloads.
- **Explicit download card on phone**: Mobile browsers block programmatic downloads without a user gesture, so `index.html` renders an interactive incoming card rather than forcing auto-download.
- **Authenticated local creation (`F-01`)**: Requires loopback + valid per-launch `X-DropLAN-Token` (`401` on loopback without secret, `403` off-loopback) on `POST /api/push`, `GET /api/pushes`, and `DELETE /api/push/:token` so neither external Mac tabs nor LAN peers can probe Mac filesystem paths.

---

## Offline Fonts (`Montserrat` + `JetBrains Mono`) & `lucide-react` Icons

**Decision**: Bundle `@fontsource/montserrat` and `@fontsource/jetbrains-mono` in `packages/client` (and copy latin `.woff2` weights to `dist/server/browser-ui/fonts/` served at `/fonts`), and use `lucide-react` + inline SVG icons instead of emojis or Google Fonts CDN.

**Why**:

- **Offline LAN guarantee**: DropLAN runs without internet access; CDN fonts fail silently on isolated networks.
- **Consistent cross-OS rendering**: Vector SVG icons and bundled webfonts render identically across macOS Electron, iOS Safari, and Android Chrome.

---

## Recoverable Trash Delete (`shell.trashItem`) over Permanent Delete

**Decision**: File deletions initiated from the Mac Electron UI (single or batch delete) move the file to macOS Trash via `app:trashFile` (`shell.trashItem(filePath)`) first, then call `DELETE /api/files/:id?registryOnly=1` so the server removes the registry entry and emits `file:removed` without calling `unlinkSync`.

**Why**:

- **Safety against accidental batch delete**: Multi-select allows deleting dozens of received files at once; macOS Trash lets users undo or Put Back deleted files in Finder.
- **Resilient error reporting**: If `shell.trashItem` fails on a locked file, the registry entry is preserved and reported in the batch summary (`Deleted X of Y`).

---

## Preload Drag-Drop Path Resolution (`webUtils?.getPathForFile` + `File.path` Fallback)

**Decision**: Expose `getPathForFile(file)` from `preload.ts` checking Electron 32+'s `webUtils.getPathForFile` first and falling back to Electron 27's `File.path`, paired with main-process `app:validateDropPaths` (`realpathSync` + `statSync().isFile()`).

**Why**: Electron 27 does not include `webUtils.getPathForFile`, whereas Electron 32+ removes `File.path`. Wrapping both behind one preload helper keeps `nodeIntegration: false` intact today and makes upgrading Electron a drop-in change.

---

## Unified V2 Transfers Feed (`Newest-First`), Directional Cards, Grouping & Session-Only History

**Decision**: Render V2's main workspace titled **Transfers** in **newest-first** order (`Show older` at bottom past 200 items, `scrollTop` delta preserved when scrolled down), using rectangular left/right aligned cards (received left `<= 80%` w/ green LEFT edge, sent right `<= 80%` w/ purple RIGHT edge & distinct tint, `@container (max-width: 720px)` switching to `100%` width on narrow panes — never bubbles, tails, or avatars). Group consecutive same-device received files within a `5s` window (`RECEIVED_GROUP_WINDOW_MS = 5000`, also coalescing rapid arrival toasts/notifications) and same-action outgoing pushes via renderer `batchId` (`<= 3` expanded, `>= 4` collapsed w/ session `groupExpandedMap`), keeping single files, `"In DropLAN folder"` files, and text items ungrouped, and keeping text/sent history session-only (no SQLite or `settings.json` activity log).

**Why**:

- **Cross-device parity & visual clarity**: Matching the phone's newest-first ordering and grouping mental model eliminates directional confusion while keeping V1 tabs unchanged as fallback.
- **No horizontal bubble bloat**: Rectangular container-queried cards cleanly fill narrow Electron panes without JS resize listeners while preserving scannable left/right edge cues on wider windows.
- **Zero-copy lightweight history**: Received files already persist on disk (`birthtime` with `mtime` fallback); keeping pushed offers and texts in memory avoids local PII/DB bloat across sessions.

---

## Localhost-Only File Attribution (`deviceId` / `deviceName` Stripped for Phones)

**Decision**: Capture `deviceId` and `deviceName` from the uploader's session during `POST /api/upload` and `POST /api/upload/complete`, return them only on loopback `GET /api/files` and emit them exclusively to the `'renderer'` Socket.IO room. Remote phone API responses and `'phones-auth'` emits omit `deviceId`, `deviceName`, and `diskPath`. Disk-seeded files (`startup` / `fs.watch`) leave attribution unset.

**Why**: Prevent authenticated peer phones on the same LAN session from learning other phones' device IDs, device labels, or Mac filesystem paths, while still letting the Mac operator filter the feed by sending device.

---

## Main-Process URL Validation (`app:openExternal`)

**Decision**: Route all clicked links in V2 text rows through allowlisted IPC `app:openExternal` (`externalUrl.ts`) parsed strictly via `new URL()` in the Electron main process: `https:` opens directly via `shell.openExternal`, `http:` shows a native modal warning (`"Open unencrypted link?"`) with an in-memory `"Don't ask again this session"` checkbox, and all other schemes (`file:`, `javascript:`, `data:`, custom protocols) are rejected with `"Can't open this link type"`.

**Why**: Message text originates from untrusted LAN clients; enforcing URL validation and explicit unencrypted-HTTP confirmation in the main process prevents renderer spoofing or arbitrary local/script scheme execution.

---

## Phone V2 Redesign: Transfer-Tool Direction (`Transfers` + `Mac files`), Product Principles & In-Place Fallback

**Decision**: Anchor `v2.html` around a file-transfer pipe (`PRODUCT_PRINCIPLES.md`: **Transfers** default tab w/ action tiles + fixed footer text input + full-width left-accent `From Mac` / `To Mac` timeline cards + **Mac files** tab w/ synced **Waiting for you (N)** offers + searchable **On your Mac** list), while preserving `index.html` untouched as the V1 fallback selectable via `/api/admin/set-ui-version`. Bundle `jetbrains-mono-latin-{400,500}-normal.woff2` in `packages/server` for offline monospace rendering, and keep timeline/upload history session-only in memory (only alerts toggle persisted in `droplan_prefs` `localStorage`).

**Why**:

- **File-first hierarchy without chat metaphors**: Keeping `Photos` / `Files` / `Paste` prominent at top, rendering chronological `From Mac` / `To Mac` transfer cards, and grouping pending offers alongside `On your Mac` makes file movement unmistakable and bans chat language (`chat`, `message`, `conversation`, `reply`, `bubble`) from the UI.
- **Zero-risk fallback**: Freezing `index.html` lets any mobile browser issue fall back immediately from Desktop Settings without restarting the server.

---

## ID-Based Download-Folder File IPCs & Main-Process Dangerous-Type Guard (`F-06`)

**Decision**: All renderer actions on received files in the download folder (`app:openFile`, `app:previewFile`, `app:showItemInFolder`, `app:copyFile`, `app:trashFile`, `app:getFileThumbnail`, `app:showFileContextMenu` across both V2 and V1 `FileList.tsx`) pass an opaque `fileId`, resolved by main via loopback-only `GET /api/files/:id/location` and immediately re-validated (`lstatSync` regular/non-symlink + `realpathSync` containment) before acting strictly on `realPath`. `app:openFile` runs the dangerous-extension classifier (`classifyDangerousFile` in `@droplan/types`) in main and shows a native confirmation (`"This file can run code"`, `Cancel` default), while Quick Look (`app:previewFile`) and `Reveal in Finder` stay prompt-free. For Send to Phone (`app:selectFiles`, `app:validateDropPaths`), Electron main issues single-use opaque `mp_...` **path grants** (`pathGrants.ts`) and forwards grants or `fileIds` via `app:pushFiles` → `POST /api/admin/push-grants` → `POST /api/push` (`pg_...` grants, rejecting raw `filePaths` with `400`).

**Why**: Prevents a compromised renderer from probing, previewing, opening, or trashing files outside the download folder via raw path arguments, distinguishes safe Quick Look inspection from arbitrary executable launch, and keeps V1 working without altering its visual layout.

---

## Upload Disk-Space Reservations, Quotas, `O_NOFOLLOW` Streaming & Signed Device Cookie (`F-08`, `F-06`)

**Decision**: Enforce `free >= totalSize + max(1 GiB, 5% of volume capacity) + reservedBytesByOtherSessions` via `statfsSync` before accepting uploads (`507` `"Not enough free space on the Mac"` surfaced cleanly with Retry-from-start on mobile & Mac), inject `statfs` and `now` cleanly through `createUploadRouter` / `createApp` factory options rather than production env test hooks, cap chunk requests at `min(totalSize - offset, 16 MiB)` (`413` preserving prior verified bytes), open download/push file descriptors with `O_RDONLY | O_NOFOLLOW` + `fstat`, apply macOS `com.apple.quarantine` on completed uploads, and HMAC-SHA256 sign the `droplan_device` cookie while deriving API device identity solely from `droplan_sess`.

**Why**: Prevents concurrent large uploads from collectively overcommitting disk space, stops chunk overshoot/quota DoS and post-check symlink swaps, and prevents device-ID cookie spoofing across login/QR re-issuance.

---

## Phone Connection State Machine (`/api/health` + `401` Classification) & Wake-Lock Hint

**Decision**: Classify phone connection status via Socket.IO state paired with lightweight `GET /api/health` probes and `401` detection (`online`, `unreachable` `"Can't reach the Mac"` w/ `1s–10s` backoff, `stopped` `"Mac stopped sharing"`, `session_expired` `"Session expired"`), rendered as non-blocking banners below the header. Always display `"Keep this screen on until done"` during active uploads and request `navigator.wakeLock` strictly when `window.isSecureContext` holds.

**Why**: Distinguishes Wi-Fi drop (recoverable auto-resume) from Mac restart (PIN reset → `Enter PIN`) without masking the tab bar or relying on HTTPS-only APIs (Screen Wake Lock, async clipboard read, push notifications) over plain LAN HTTP.

---

## Phone Push Offer Grouping (`2s` Client Window), Banner Removal & Secondary `Save all`

**Decision**: Group `From Mac` push offers strictly on the client in `v2.html` by clustering `createdAt` timestamps within `PUSH_GROUP_WINDOW_MS = 2000` (identically across live `file:push` socket events and `GET /api/push/pending`), rather than introducing a server-side batch ID or route change. Remove the standalone `"N files waiting from Mac · Save all"` banner and render the collapsible group card (shared with `Waiting for you` in `Mac files` and reused for `> 3`-file `To Mac` upload batches) with per-file **Save** primary actions and **Save all** / **Save remaining (k)** / **Save all again** as a secondary outlined header shortcut.

**Why**:

- **Per-file visibility first**: A standalone banner only offered `"Save all"`, hiding individual filenames and per-file controls; a single collapsible group card (`<= 3` expanded, `>= 4` collapsed with preview, toggle preserved in `groupExpandedMap` for the tab session) gives immediate per-file **Save** access while keeping large batches scannable.
- **Zero protocol churn**: `POST /api/push` already emits sequential offers for one user selection within milliseconds, making a `2s` deterministic client window (`(createdAtMs, token)` sort) reliable without modifying server schemas or breaking V1 (`index.html`).

---

## Mac V2 Row Controls: Single Visible `Preview` + `⋯` Menu, Conditional `Send to…`, and Single-Location Status

**Decision**: Display only **Preview** and an accessible in-DOM **⋯** menu on received file rows (plus thumbnail/name click-to-preview), move `Open`, `Reveal in Finder`, conditional `Send to…` (excluding sender `deviceId`; hidden when zero candidates), and destructive `Move to Trash` into the `⋯` menu, simplify group titles to `"{N} files · {total size}"`, and render directional card status once on the right side of the top card header with left-aligned body content on both received and sent cards.

**Why**:

- **Zero duplicate actions**: Surfacing four buttons per row while duplicating them inside `⋯` added visual noise—especially inside expanded groups that already offer **Open folder** at the header level.
- **No self-send dead ends**: Excluding the sending `deviceId` (and hiding **Send to** when no other phone is connected) avoids offering pointless loopbacks while updating immediately as other phones join or leave.
- **Scannable asymmetric cards**: Left-aligning card header labels and content while rendering status strictly once in the header right keeps long file names, URLs, and progress cards aligned and prevents overflow.

---

## Native Android Groundwork: Dedicated Pinned HTTPS (`:3443`) + Bearer Tokens Over Cleartext HTTP

**Decision**: Rather than extending plain LAN HTTP (`:3000`) to native Android clients, run a second always-on Express + Socket.IO listener over TLS on port **`3443`** (`HTTPS_PORT`) backed by a persistent ECDSA P-256 self-signed identity (`@peculiar/x509` + Node WebCrypto under `DROPLAN_DATA_DIR/tls/`, `0o600`), SubjectPublicKeyInfo (`SPKI`) SHA-256 pinning (`sha256/<base64>` display, unpadded `base64url` in `droplan://pair` QRs), single-use `90s` pairing tokens with mandatory Mac approval (including inline confirmation inside `ConnectPhoneModal` on the **Android app** tab), stable `installId` deduplication, SHA-256 hashed 32-byte `Authorization: Bearer` tokens (`trustedDeviceStore.ts`), strict HTTP vs HTTPS credential isolation, and **Trusted Android Devices** / **Forget** controls in `SettingsDrawer`. Native iOS remains out of scope (iPhone stays web-only).

**Why**:

- **Eliminate passive LAN sniffing & replay for paired native apps**: Plain HTTP/WS leaves web convenience intact for phones without installing an app, whereas a dedicated SPKI-pinned TLS port protects long-lived paired Android Bearer credentials and transfers even on restart across DHCP IP changes (`_droplan._tcp` `serverId` TXT).
- **Never rotate pins silently**: Rebuilding missing/corrupt/expiring X.509 certificates from the persisted private key preserves the pinned SPKI hash; missing private keys trigger an explicit UI warning (`tlsKeyLostWarning`) so users know why re-pairing is needed.
- **Strict blast-radius containment**: Rejecting Bearer tokens on HTTP (`:3000`), rejecting browser cookies/PIN/admin routes on HTTPS (`:3443`), and separating `· Browser` vs `· App` identities ensure compromising or blocking one transport never compromises the other.

---

## Unified V2 Connect Modal (`ConnectPhoneModal`), Plain Toasts & Universal UI Icons

**Decision**: Consolidate Mac V2 QR connection and Android pairing into a compact sidebar `Connect` card (always-visible PIN + online count + single QR trigger button) opening one tabbed **`Connect a phone`** dialog (`Browser` | `Android app`), switch V2 notifications to a flat neutral raised surface (`title` + 1-line `detail` + status color strictly on the icon, defaulting to **`bottom-right`** above `.v2-composer`), and require a vector icon on every interactive button/CTA (`GEMINI.md`).

**Why**:

- **Lazy token security**: Minting a Browser `?q=` token or Android `droplan://pair` token only when its tab is actively viewed avoids allocating unused single-use tokens at startup or for inactive tabs, while keeping V1's classic `QRPanel.tsx` untouched.
- **Zero visual clutter**: Plain neutral toasts eliminate competing gradients and left stripes while pairing icon color + bold title + detail cleanly above the composer.
- **Consistent scannability**: Pairing every button, tab, popup control, and toast action with a clear Lucide icon improves visual hierarchy across Mac, Browser, and Android.
