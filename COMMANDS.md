# DropLAN — Command Reference

## 🚀 Start the App

```bash
npm run dev
```

Starts three services concurrently and opens the Electron window:

| Label | Service                 | Address                 |
| ----- | ----------------------- | ----------------------- |
| `[0]` | Express file server     | `http://localhost:3000` |
| `[1]` | Vite React dev server   | `http://localhost:5173` |
| `[2]` | Electron desktop window | —                       |

> `predev` (`scripts/free-ports.mjs`) stops only DropLAN-owned processes on ports 3000 and 5173 (`SIGTERM` first) and refuses to touch unrelated apps. `dev` uses `concurrently -k` so exiting stops all services together.

---

## 🔨 Build

```bash
# Build all packages
npm run build

# Build individual packages
npm run build --workspace=packages/electron
npm run build --workspace=packages/server
npm run build --workspace=packages/client

# Build / install Android APK (outside npm workspaces)
npm run android:build           # debug APK (prints APK path)
npm run android:build:release   # R8-minified release APK (unsigned)
npm run android:install         # install debug APK onto USB-connected device (ADB)
```

---

## 🧪 Test

```bash
# Run all tests once (one-shot, exits cleanly)
npm test

# Watch mode
npm run test:watch

# Playwright E2E (one-time browser install, then run)
npm run e2e:install
npm run test:e2e

# Single package
npm test --workspace=packages/server
npm test --workspace=packages/client
npm test --workspace=packages/electron
```

---

## 🔍 Code Quality

```bash
# TypeScript strict-mode check (all workspaces + tests + e2e)
npm run type-check

# ESLint
npm run lint
npm run lint:fix      # auto-fix

# Prettier
npm run format        # write fixes
npm run format:check  # check only

# Clean build outputs
npm run clean

# Bump workspace versions together
npm run version:set -- 0.16.1

# Offline verification gate (type-check + lint + format:check + test + build + test:e2e)
npm run verify

# Full CI gate (verify + production dependency audit)
npm run ci
```

---

## 🌐 API Endpoints (server on :3000)

```bash
# Health check
curl http://localhost:3000/api/health

# Server info (hostname, version)
curl http://localhost:3000/api/info

# List received files
curl http://localhost:3000/api/files

# Download a file
curl http://localhost:3000/api/files/<id>/download -o filename

# Delete a file
curl -X DELETE http://localhost:3000/api/files/<id>

# Browser upload UI (for phones)
open http://localhost:3000/
```

---

## 🛠️ Troubleshoot

```bash
# Check compiled output
ls dist/electron/   # main.js, preload.js
ls dist/server/     # main.js, routes/, browser-ui/
```

---

## 📂 Where Files Are Saved

Uploaded files land in:

```
~/Downloads/DropLAN/<uuid>-<originalname>
```

Example: `~/Downloads/DropLAN/15f26b9a-photo.jpg`
