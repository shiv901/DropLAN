# DropLAN

> Move files, links, and text between your phones and your Mac over your own Wi-Fi — no cloud, no accounts, no cables.

DropLAN is a macOS desktop app that turns your Mac into a private local transfer pipe. Scan the QR code (or enter the PIN) from any phone or browser on the same Wi-Fi to send photos, videos, documents, and short texts/links to `~/Downloads/DropLAN/`, browse Mac files, and push files or text straight back to connected devices.

**No internet required. Everything stays on your LAN.**

![Status](https://img.shields.io/badge/Status-Active%20Development-brightgreen)
![Version](https://img.shields.io/badge/Version-0.16.1-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict-blue)
![License](https://img.shields.io/badge/License-MIT-green)
![Platform](https://img.shields.io/badge/Platform-macOS-lightgrey)

---

## ✨ How It Works

```
┌─────────────────┐   Wi-Fi    ┌────────────────────────────┐
│  Phone / Tablet │ ◀────────▶ │  DropLAN (Mac)             │
│                 │  Files &   │  ┌──────────┐ ┌──────────┐ │
│  Browser UI     │   Texts    │  │ Express  │ │ Electron │ │
│  (v2 / v1)      │            │  │ :3000    │ │ Desktop  │ │
│  Android App    │  Pinned    │  │ :3443    │ │          │ │
│  (HTTPS :3443)  │  HTTPS/WSS │  └──────────┘ └──────────┘ │
└─────────────────┘            │  └──────────┘ └──────────┘ │
                               └────────────────────────────┘
```

1. Launch DropLAN (desktop app or `npm run dev`)
2. Scan the **QR code** (or enter the 4/6-digit PIN) on your phone
3. Pick **Photos** / **Files**, drag-and-drop, or send links & text in **Transfers**
4. Received files stream directly to `~/Downloads/DropLAN/` and appear in the real-time **Transfers** feed with thumbnails, Quick Look **Preview**, **Copy**, **Open**, **Reveal in Finder**, and **Move to Trash**
5. Push files or clipboard text from Mac back to one phone or all connected devices via **Send to Phone**

---

## 📦 Transfer Limits & Performance

- **Max file size**: Up to **500 GiB** per file (`MAX_FILE_SIZE` in [upload.ts](packages/server/src/routes/upload.ts), configurable via `MAX_FILE_SIZE` env); up to **50 files** per multipart batch.
- **Resumable chunked transfers**: Files larger than `16 MiB` automatically upload in `8 MiB` binary chunks (`MAX_CHUNK_BYTES = 16 MiB`), supporting probe & auto-resume across temporary Wi-Fi drops.
- **Disk & quota safety**: Pre-flight `statfsSync` checks require `free >= totalSize + max(1 GiB, 5% of volume capacity) + reservedBytes` (`507` if insufficient) and cap active chunk sessions at **8 / 64 GiB per device** and **32 total** (`429`), with 30-minute idle cleanup.
- **Streaming memory**: Verified in [docs/AUDIT.md](docs/AUDIT.md) with a **2 GiB** chunked upload & download maintaining flat ~155 MB server RSS (zero in-memory buffering). _(An older footer note mentioning `1.68 GB` simply reflected a manual MVP test video, not an application cap.)_

---

## 🚀 Quick Start

### Prerequisites

- **Node.js 22+** (see `.nvmrc`) — [download](https://nodejs.org/)
- **npm 9+** — included with Node.js
- **macOS** (Apple Silicon / Intel)

### Install & Run

```bash
# Clone
git clone https://github.com/shiv901/DropLAN.git
cd DropLAN

# Install all dependencies (workspaces)
npm install

# Install Playwright browsers once (needed for test:e2e / verify)
npm run e2e:install

# Start server, client, and Electron
npm run dev
```

The Electron window opens automatically. Scan the QR code (or copy the LAN URL + PIN) to connect.

---

## 📋 Commands

### Development & Verification

| Command                           | What it does                                                                              |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| `npm run dev`                     | Build `@droplan/types` + start Express, Vite, and Electron (`predev` port check)          |
| `npm run build`                   | Production build of all 4 workspaces (`types`, `server`, `client`, `electron`)            |
| `npm run clean`                   | Remove `dist/`, `build/`, and workspace build artifacts                                   |
| `npm run package:mac`             | Clean, build, and package unsigned macOS arm64 `.app` + `.dmg`                            |
| `npm run package:mac:intel`       | Clean, build, and package unsigned macOS x64 `.dmg`                                       |
| `npm test`                        | Run Vitest unit & integration suite once (`npm run test:watch` for watch mode)            |
| `npm run test:e2e`                | Build + run Playwright E2E suite (mobile Chromium, WebKit, Electron, Security)            |
| `npm run e2e:install`             | Install Chromium and WebKit binaries for Playwright                                       |
| `npm run type-check`              | Strict TypeScript check across all workspaces, tests, and `e2e/`                          |
| `npm run lint`                    | ESLint across all packages (`npm run lint:fix` auto-fixes)                                |
| `npm run format:check`            | Prettier formatting check (`npm run format` formats)                                      |
| `npm run version:set`             | Align version across root and all workspaces                                              |
| `npm run verify`                  | Full offline gate: `type-check` → `lint` → `format:check` → `test` → `build` → `test:e2e` |
| `npm run android:build`           | Build debug Android APK (`android/`) and print APK path                                   |
| `npm run android:build:release`   | Build R8-minified signed release Android APK (`app-release.apk`)                          |
| `npm run android:install`         | Build and install debug APK onto a USB-connected Android device (ADB)                     |
| `npm run android:install:release` | Build and install signed release APK onto a USB-connected Android device (ADB)            |
| `npm run test:android`            | Run Android JVM unit tests (`android/`) + emulator instrumented E2E tests                 |
| `npm run audit:deps`              | Run `npm audit --omit=dev --audit-level=high`                                             |
| `npm run ci`                      | `npm run verify` + `npm run audit:deps`                                                   |

> See [docs/SETUP.md](docs/SETUP.md) for local unsigned `.app` / Gatekeeper quarantine notes and [docs/README.md](docs/README.md) for the full documentation index.

### Verify the server is running

```bash
curl http://localhost:3000/api/health
# → {"status":"ok"}

# Local admin/renderer endpoints require X-DropLAN-Token matching DROPLAN_LOCAL_SECRET
curl -H "X-DropLAN-Token: $DROPLAN_LOCAL_SECRET" http://127.0.0.1:3000/api/files
# → {"files": [...]} (401 without valid token or phone session)
```

### Troubleshoot stale processes

```bash
# predev safely stops only DropLAN-owned processes on 3000/5173 (exits non-zero for foreign PIDs)
node scripts/free-ports.mjs 3000 5173
npm run dev
```

---

## 📁 Project Structure

```
DropLAN/
├── docs/                       Architecture, API, security model, audit, changelog & roadmap
├── e2e/                        Playwright E2E tests (Chromium, WebKit, Electron & security)
├── android/                    Native Kotlin + Compose Android app (outside workspaces, minSdk 29 / targetSdk 37)
├── scripts/                    dev launcher, port guard, clean & version-set tooling
├── packages/
│   ├── types/                  Shared contracts, IPC types & filename/extension safety helpers
│   ├── server/                 Express 5 + Socket.IO 4 + Multer server & vanilla phone UIs
│   │   └── src/
│   │       ├── server.ts       HTTP server, Host allowlist, Zero-CORS Origin & Socket.IO setup
│   │       ├── session.ts      PIN, rate limiting, sessions & HMAC-signed device cookies
│   │       ├── security/       Per-launch secret, Host allowlist, Zero-CORS Origin & push grants
│   │       ├── middleware/     requireAuth session & local secret middleware
│   │       ├── routes/         upload, files, push, messages, info
│   │       ├── store/          fileStore (disk seed + fs.watch), deviceStore, pushStore, messageStore
│   │       ├── utils/          pathContainment, quarantine, streamFile (O_NOFOLLOW), socketRooms
│   │       └── browser-ui/     v2.html (default mobile UI), index.html (V1 fallback), auth.html
│   ├── client/                 React 19 + Vite 8 Electron renderer
│   │   └── src/
│   │       ├── components/v2/  V2 Transfers workspace (ActivityFeed, GroupCards, Composer, QR)
│   │       ├── components/v1/  Frozen V1 classic layout fallback (Settings switcher)
│   │       ├── hooks/          Shared controller & Transfers feed/grouping selectors
│   │       ├── stores/         Zustand app, transfer & UI/toast stores
│   │       └── utils/          fileActions, ipcTransport, targetResolver, time, url
│   └── electron/               Electron 45 main process, hardening, Zero-CORS proxy & packaging
│       └── src/
│           ├── main.ts         App lifecycle, server fork, IPC handlers, Settings & PowerSave
│           ├── mainTransport.ts Zero-CORS HTTP proxy & Socket.IO bridge in main process
│           ├── pathGrants.ts   Opaque single-use path grants for picked & dropped files
│           ├── fileIpc.ts      fileId resolution, lstat/realpath checks & dangerous-type guard
│           ├── externalUrl.ts  Main-process http/https URL validation & prompt
│           ├── preload.ts      contextBridge API + getPathForFile
│           └── security.ts     IPC allowlists & main-window main-frame caller guard
├── dist/                       Compiled build output (git-ignored)
└── build/                      electron-builder output (.app / .dmg, git-ignored)
```

---

## 🏗️ Technology Stack

| Layer        | Technology                                      | Purpose                                             |
| ------------ | ----------------------------------------------- | --------------------------------------------------- |
| Desktop      | Electron 45                                     | Native macOS shell, Finder/Quick Look & Trash       |
| UI Framework | React 19 + Vite 8                               | Desktop renderer (V2 default + V1 fallback)         |
| Styling & UI | Vanilla CSS + `lucide-react` + offline webfonts | Custom dark UI (Montserrat + JetBrains Mono)        |
| State        | Zustand + React Query                           | Desktop UI & server state                           |
| Backend      | Express 5 + Socket.IO 4 + Multer                | Streaming file/text API & real-time events          |
| Mobile UI    | Plain HTML / CSS / ES JS                        | Zero-dependency phone UI served directly by Express |
| Android App  | Kotlin 2.5 + Jetpack Compose (`android/`)       | Native Android 10–17 client w/ SPKI TLS & Keystore  |
| Language     | TypeScript (strict)                             | Shared contracts & type safety across workspaces    |
| Testing      | Vitest + Playwright                             | Unit, integration & cross-browser/Electron E2E      |

---

## 🔐 Security Model

DropLAN is designed for **trusted local networks** (home / small office). Key protections documented in [docs/SECURITY.md](docs/SECURITY.md) & [docs/AUDIT.md](docs/AUDIT.md):

- **Renderer isolation & runtime hardening (`F-07`)**: `sandbox: true` (`app.enableSandbox()` + esbuild-bundled preload), `contextIsolation: true`, `nodeIntegration: false`, custom `app://droplan` renderer origin (no `Origin: null` or `file://` exceptions), strict renderer CSP, navigation/window/permission locks, packaged DevTools lockout, 6 flipped security fuses (`afterPack.mjs`), and live runtime security evaluation in [audit.ts](packages/electron/src/audit.ts).
- **No bare loopback trust (`F-01`) & Zero-CORS renderer transport (`Option 2`)**: Local admin/renderer endpoints require both loopback IP and a per-launch 32-byte `DROPLAN_LOCAL_SECRET` verified via SHA-256 `crypto.timingSafeEqual` (fail-closed when unset) plus strict `Host` header allowlists (`421`). Renderer HTTP calls (`app:apiRequest`) and Socket.IO (`app:socketConnect` / `server:event`) proxy strictly through Electron's main process (`mainTransport.ts`), so `DROPLAN_LOCAL_SECRET` never enters renderer JS, renderer CSP locks `connect-src 'self'`, and Express emits zero CORS headers (`403` on cross-origin requests).
- **ID-based file IPCs, main-process path grants & macOS quarantine (`F-06`)**: Download-folder IPCs pass `fileId` resolved via localhost `/api/files/:id/location` and re-validated (`lstatSync` + `realpathSync` containment) in main; `app:selectFiles` / `app:validateDropPaths` issue opaque one-time main-process grants (`mp_...` → `app:pushFiles` → `/api/admin/push-grants` → `POST /api/push` `pg_...` / `fileIds`, rejecting raw `filePaths`). Received uploads get macOS `com.apple.quarantine` (`xattr`) and trigger a native `"This file can run code"` confirmation on **Open** (Quick Look **Preview** and **Reveal in Finder** stay prompt-free).
- **Symlink & stream hardening (`F-06`, `F-08`)**: `seedFromDisk`/`fs.watch` ignore non-regular files/symlinks via `lstatSync`; downloads/pushes open with `O_RDONLY | O_NOFOLLOW` + `fstat`; chunk uploads validate offsets/bounds (`16 MiB` / `totalSize`), disk headroom, and quotas.
- **Auth & device approval (`F-04`, `F-05`, `F-09`)**: New installs default to a **6-digit PIN** (live `4`/`6` rotation in Settings), single-use `90s` `?q=<token>` QR codes (`app:refreshQr`, static `?c=PIN` removed), IPv6 `/64` brute-force + global failure lockout/PIN rotation, and default-ON Mac new-device approval (`Allow`/`Deny`/`Block`, per-device `Disconnect`).
- **Session, CSP & rate limits (`F-09`, `F-11`)**: `droplan_sess` enforces `24h` absolute / `12h` idle TTLs and a `10`-session cap (`HttpOnly; SameSite=Lax; Max-Age=86400`); all 4 phone pages enforce strict SHA-256 CSP & security headers (`nosniff`, `DENY`, `no-referrer`, `no-store`); Socket.IO caps unauthenticated sockets (`5`/src, `20` total, `10s` timeout, `100 KB`); `POST /api/messages` & uploads enforce per-device rate limits; `settings.json` writes with mode `0o600` inside `0o700` `userData`, and packaged logs suppress PINs/secrets/tokens. All untrusted strings render as text only.

- **Android pinned HTTPS listener (`:3443`, Step 1 groundwork)**: Always-on SPKI-pinned ECDSA P-256 HTTPS/WSS port (`tlsCert.ts` via `@peculiar/x509`), single-use `droplan://pair` QR codes (**Connect a phone → Android app**), SHA-256 hashed Bearer tokens (`trustedDeviceStore.ts`), strict HTTP/HTTPS credential isolation, and **Forget** management in Settings (see [docs/ANDROID_PROTOCOL.md](docs/ANDROID_PROTOCOL.md); browser traffic stays plain HTTP on `:3000`).

> ⚠️ Phone browser traffic runs over plain HTTP/WS (`:3000`); native Android app traffic uses pinned HTTPS/WSS (`:3443`). Avoid running DropLAN on untrusted public networks.

---

## 🗺️ Status & Roadmap

### ✅ Implemented

- V2 Mac **Transfers** workspace & V2 Phone web UI (**Transfers** + **Mac files**) with live V1 fallback in Settings
- Resumable chunked uploads (`8 MiB` chunks, `>16 MiB`), drag-and-drop on Mac & tablet, progress/ETA, and multi-file group cards
- **Send to Phone** push offers (Mac → one or all connected phones, HTTP Range & macOS progress/cancel)
- Bidirectional **Text & Clipboard** sharing (`<= 64 KB`, one-click Copy & safe external URL prompts)
- Quick Look **Preview**, native thumbnails, multi-select & batch macOS **Move to Trash**, mDNS discovery, and unsigned `.dmg`/`.app` packaging

### 🔜 Upcoming (see [docs/TODO.md](docs/TODO.md))

- [x] **Main-process path grants & Zero-CORS renderer transport** — closed raw-path `POST /api/push` surface (`pathGrants.ts` + `pushGrants.ts`) and proxied renderer HTTP/Socket.IO via Electron main IPC (`mainTransport.ts`) with zero `DROPLAN_LOCAL_SECRET` in renderer JS and zero CORS headers
- [x] **Android server + Mac groundwork (Step 1)** — pinned HTTPS `:3443` listener, `droplan://pair` QR & mandatory approval, persisted SHA-256 Bearer tokens, credential separation & Settings `Forget` (native iOS is out of scope)
- [x] **Native Kotlin Android App Core & UI (`android/`)** — Jetpack Compose client (`minSdk 29`, `targetSdk 37`): Home onboarding & saved Macs (`⋮ → Forget` confirm, **Add a Mac**, **Before you connect**, **What you can do**, **About**), dimmed CameraX `droplan://pair` QR scanner + conditional torch + Browser/wrong-QR detection + confirmed `"Paste pairing link"` (no `droplan://` intent filter), SPKI TLS pinning (`no cleartext`), Keystore AES-GCM Bearer storage, boot permission rationale + Android 17 `ACCESS_LOCAL_NETWORK`, mDNS reconnect (`_droplan._tcp`), pull-to-refresh **Mac files**, purple bottom nav, double-back exit, splash screen & pairing haptic feedback
- [x] **Android Connection & Transfer Reliability (Batch A)** — `connectedDevice` foreground service w/ calm status & **Disconnect** action (wake/Wi-Fi locks strictly during transfers), `ConnectivityManager` network-change reconnect, quiet `<10s` reconnect & `4s` EMA speed, offline `"Waiting for connection"` resume (`10m` cap), idempotent `upload/complete`, sticky Disconnect/Reconnect, Mac sidebar cleanup on Forget, and `4s` connect/disconnect toast grace
- [x] **Native Android Step 3 (Share Sheet, foreground service & notifications)** — `ACTION_SEND` / `ACTION_SEND_MULTIPLE` share target (`content://` URIs & text, with queue-until-reconnect when disconnected), `connectedDevice` FGS, and high-priority incoming transfer alerts
- [x] **Browser Android APK delivery & CI release pipeline** — authenticated LAN download (`GET /api/android/apk`) with an Android-only `"DropLAN for Android"` banner in phone `v2.html`, `stage-android-apk.mjs` bundling into `DropLAN.app`, and `.github/workflows/release.yml` publishing macOS arm64 `.dmg`, signed Android `.apk`, and `SHA256SUMS.txt`
- [ ] **Request-to-connect approval & device nicknames**
- [ ] **Auto folder `.zip` compression** before Send to Phone
- [x] **Dependency advisory upgrades & ASAR/CI cleanup (`F-10`)** — Express 5, React 19, Vite 8, Vitest 5, ESLint 10, `audit:deps` = 0
- [x] **Electron 45 upgrade & runtime/fuse hardening (`F-07`)** — `sandbox: true`, `app://droplan`, navigation/permission/CSP locks, 6 flipped fuses & `verify:packaged`
- [ ] Windows / Linux builds & local HTTPS exploration

---

## 🧪 Testing

```bash
# Run all Vitest unit & integration tests
npm test

# Watch mode
npm run test:watch

# Run Playwright E2E suite (mobile Chromium/WebKit, Electron Mac, Security & Android Protocol)
npm run test:e2e

# Full offline verification gate (type-check + lint + format + test + build + e2e)
npm run verify

# Verify packaged DropLAN.app binary fuses, RUN_AS_NODE block & startup
npm run verify:packaged

# Run native Android JVM unit tests + emulator instrumented E2E tests (see docs/SETUP.md)
npm run test:android
```

---

## 🐛 Known Issues

See [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) for the active & resolved list, including:

| Issue                                                                      | Notes / Workaround                                                                                                     |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Remaining dev-only advisories in `electron-builder` packaging dependencies | Deferred/upstream transitive (`tar`, `minimatch`, `semver`); `electron` (`45.8.2`) & runtime `audit:deps` report **0** |
| Text/clipboard history & outgoing push status clear on app restart         | Received files persist on disk (`~/Downloads/DropLAN/` re-seeded at startup) by design                                 |
| Unsigned local macOS builds trigger Gatekeeper prompt if moved/copied      | Right-click → Open or see [docs/SETUP.md](docs/SETUP.md)                                                               |

---

## 🤝 Contributing

1. Fork the repo
2. Run `npm run ci` (`npm run verify && npm run audit:deps`) before committing
3. Branch naming: `feature/`, `fix/`, `docs/`
4. PRs welcome!

---

## 📝 License

MIT — see [LICENSE](LICENSE)

---

_Built with Electron, React, Express, Socket.IO, and TypeScript._
