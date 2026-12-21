# Send to Phone — Strategy & Design

> Bidirectional file sharing: push any file from Mac directly to one or all connected phones without copying files or leaving the LAN.

---

## Goals

1. **Zero-copy streaming** — Stream directly from the selected Mac file path (handles multi-GB files with zero extra disk usage).
2. **Device targeting** — Send to a specific connected phone (using `deviceStore`) or broadcast to all connected phones.
3. **iOS / Android reliability** — Support HTTP `Range` requests and explicit user tap gestures required by mobile Safari / Chrome.
4. **Strict security** — Only localhost (Electron) can create or revoke push offers; phones can only download via opaque tokens scoped to an authenticated session and target device.

---

## Architecture & Flow

```
Mac (Electron UI)
  │
  ├─ 1. Pick files (app:selectFiles IPC or FileList quick-send)
  ├─ 2. Pick target device (auto-select if 1 phone; picker if >1)
  ├─ 3. POST /api/push { filePaths, targetDeviceId }  (localhost-only)
  │        │
  │        ▼
  │   Express Server
  │     ├─ Creates PushOffer in pushStore (24-byte hex token, 15m TTL)
  │     └─ Emits Socket.IO `file:push` → target phone socket(s)
  │
Phone Browser (v2.html default / index.html V1 fallback)
  │
  ├─ 4. Receives `file:push` (or fetches GET /api/push/pending on reconnect)
  ├─ 5. V2 groups multi-file pushes within a 2s `createdAt` window into one collapsible group card (`<=3` expanded, `>=4` collapsed) shared across **Transfers** and **Mac files → Waiting for you** (single offers stay ungrouped; per-row **Save** primary + optional secondary **Save all** / **Save remaining (k)** / **Save all again**)
  ├─ 6. User taps Save (or Save all) → GET /api/push/:token (Range-enabled stream)
  └─ 7. Server emits `push:progress` (1s throttled) + `push:status` → Mac UI progress bar & speed
```

---

## Key Design Decisions

| Decision             | Choice                                   | Why                                                                                                           |
| -------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Token lifecycle      | **15-min TTL** (not single-request burn) | iOS Safari sends `Range: bytes=0-1` probe before actual download; burning on 1st HTTP hit breaks Safari.      |
| Phone UI trigger     | **Explicit card + tap button**           | iOS Safari blocks programmatic downloads without a user gesture.                                              |
| File storage         | **Stream original disk path**            | Avoids copying large files into `~/Downloads/DropLAN` or temp storage.                                        |
| Path validation      | **`POST /api/push` localhost-only**      | Prevents LAN peers from registering arbitrary Mac paths; resolves `realpathSync` & checks `isFile()`.         |
| Device binding       | **Check `droplan_device` cookie**        | When `targetDeviceId !== 'all'`, only the matching device (or localhost) may download `GET /api/push/:token`. |
| Reconnect resilience | **`GET /api/push/pending`**              | Phones waking from sleep fetch missed offers on Socket.IO reconnect.                                          |

---

## Implementation Phases

1. **Shared Types (`packages/types`)**
   - Add `ConnectedDevice`, `PushOfferSummary`, `PushStatusEvent` to `index.ts` / `ipc.ts`.
   - Add `'app:selectFiles': void` to `IpcInvokeChannels`.
2. **Electron Main & Security (`packages/electron`)**
   - Allow `'app:selectFiles'` in `security.ts` + `security.test.ts`.
   - Implement `app:selectFiles` handler in `main.ts` (`dialog.showOpenDialog` with `openFile`, `multiSelections`).
3. **Server (`packages/server`)**
   - Extract shared `streamFileWithRange(req, res, diskPath, fileName)` helper from `routes/files.ts`.
   - Create `store/pushStore.ts` (in-memory `Map<token, PushOffer>`, 15m TTL, cleanup sweep).
   - Create `routes/push.ts`: `POST /api/push`, `GET /api/push/pending`, `GET /api/push/:token`, `DELETE /api/push/:token`, `GET /api/pushes`.
   - Wire `routes/push.ts` into `server.ts` and add `getDevice(id)` helper in `deviceStore.ts`.
   - Add Vitest unit & integration tests (`push.test.ts`).
4. **Phone Browser UI (`packages/server/src/browser-ui/v2.html` default & `index.html` V1 fallback)**
   - `v2.html`: groups batches arriving within `PUSH_GROUP_WINDOW_MS` (`2000ms`) into one collapsible **From Mac** card with per-row **Save** / **Save again**, live **Expired** / **Cancelled by Mac** states, optional header **Save all** (`Save remaining (k)` / `Save all again`, first synchronous + 250ms stagger), and session-persistent expand/collapse toggles across **Transfers** and **Mac files** (`Waiting for you`). `index.html` (V1) stays untouched as fallback.
5. **Desktop Client (`packages/client`)**
   - Track `devices: ConnectedDevice[]` in `App.tsx` (initial `GET /api/devices` + `server:connections`).
   - Add `"Send to Phone"` action button + `SendToPhoneModal.tsx` (device picker when `devices.length > 1`, active push status cards with cancel).
   - Add quick `"📲"` send button on `FileList.tsx` rows.
   - Add unit tests.

---

## Test Coverage

- **`packages/server/src/routes/push.test.ts`**:
  - Localhost-only enforcement (`POST /api/push`, `GET /api/pushes`, `DELETE /api/push/:token` → `403` from LAN)
  - Batch rollback on partial failure, malformed payload rejection (`400`), offline target (`404`)
  - Symlink target checks (rejects symlink to dir, resolves symlink to file)
  - Invalid token / path traversal (`404`), deleted-on-disk auto-revocation (`404`), `Content-Disposition` sanitisation
  - Zero-byte file streaming, `416` invalid `Range` handling, partial vs final `Range` completion (`push:status` + `/api/push/pending` filtering), device cookie scoping (`403`), broadcast + `DELETE` revocation, TTL expiry
- **`packages/server/src/server.test.ts`**:
  - Full Express middleware auth checks on `/api/push/*` (`401` unauthenticated, `403` remote admin, `200` remote `/api/push/pending`)
  - `browser-ui/index.html` inline script syntax + Send-to-Phone hooks
- **`e2e/push-groups.spec.ts`** (Playwright, mobile Chromium & WebKit):
  - Multi-file push grouping (3 files expanded + per-row single download + `Save remaining`, 5 files collapsed + `Save all` non-toggling + expand), 1-file ungrouped card, Mac `DELETE /api/push/:token` single-row cancellation + live count update, clock-controlled TTL expiry, offline/online reconnect preserving collapse state without duplicates, `Transfers` ↔ `Mac files` state sync, and `> 3`-file upload group progress + per-row cancel.
