# State Management

DropLAN uses a hybrid approach: React local state for UI concerns, Zustand stores for shared app state, and the Express server as the source of truth for files.

---

## Electron Renderer (`packages/client`)

### `useDropLanController.ts`, `useActivityFeed.ts` & `App.tsx` — shared desktop controller

`App.tsx` mounts `useDropLanController()` once and renders either `V2DesktopApp` (default, newest-first `<ActivityFeed />` + `<Composer />` under **Transfers**) or `V1DesktopApp` (classic `Files` / `Messages` tabs), keeping Socket.IO, file registry, outgoing push history (`batchId`-tagged), and messages alive across V2↔V1 switches. `uiVersion` (`'v1' | 'v2'`, default `'v2'`) is persisted via `app:saveSettings` (`settings.json`) + `localStorage` cache (`droplan_ui_version`). `useTransferFeed` (`useActivityFeed`) merges received/uploading `files`, `messages`, and `pushHistory` (`waiting | sending | downloaded | cancelled | failed`) newest-first into `TransferItem[]`, and `groupTransferEntries()` clusters consecutive same-device received files within `RECEIVED_GROUP_WINDOW_MS` (`5000ms`) and `batchId`-shared outgoing pushes while leaving single files, `"In DropLAN folder"` files, and text items ungrouped. `createReceiveNotifier()` coalesces bursts from one sender within `5s` into a single focused toast or single unfocused OS notification.

| State              | Type                                                         | Purpose                                                               |
| ------------------ | ------------------------------------------------------------ | --------------------------------------------------------------------- |
| `uiVersion`        | `'v1' \| 'v2'`                                               | Active Mac & mobile interface version                                 |
| `serverInfo`       | `ServerInfo \| null`                                         | Port, clean LAN URL, QR data URL (`?q=` token), expiry, session code  |
| `status`           | `'connecting' \| 'connected' \| 'disconnected' \| 'stopped'` | UI connection state                                                   |
| `socket`           | `Socket \| null`                                             | Active Socket.IO connection                                           |
| `files`            | `ReceivedFile[]`                                             | Live received file list synced via HTTP + Socket.IO                   |
| `pushHistory`      | `PushHistoryRecord[]`                                        | Session-only Mac → phone pushes (capped at 200 items; prunes expired) |
| `pendingRequests`  | `PendingApprovalRequest[]`                                   | Unapproved phones awaiting Allow / Deny / Block decision on Mac       |
| `devices`          | `ConnectedDevice[]`                                          | Connected clients (`clientType`: `'browser'` \| `'android'`)          |
| `trustedDevices`   | `TrustedDeviceSummary[]`                                     | Persisted paired Android apps from `/api/devices/trusted`             |
| `pairQr`           | `AndroidPairQrInfo \| null`                                  | Active single-use `90s` Android pairing QR (embeds `fp` inside URI)   |
| `connectedDevices` | `number`                                                     | Client count from `server:connections` event                          |
| `unreadCount`      | `number`                                                     | Unified Dock badge count (files + messages), resets on focus          |
| `activeTab`        | `'files' \| 'messages'`                                      | Active V1 Mac workspace tab (unused in V2 feed)                       |
| `messages`         | `SharedMessage[]`                                            | Shared Mac ↔ phone text history (synced via HTTP + Socket)            |
| `unreadMessages`   | `number`                                                     | Unread phone messages in V1 when Messages tab is inactive             |
| `activeUploads`    | `UploadProgress[]`                                           | In-progress uploads merged into `ActivityFeed` / `UploadQueueSummary` |

### Startup Sequence

1. `useEffect` polls `window.electron.invoke('app:getServerInfo')` every 500ms (max 30 tries = 15s)
2. On success: sets `serverInfo`, creates Socket.IO connection to `localhost:{port}` with `query: { type: 'renderer' }`
3. Socket events drive state changes (`file:received`, `server:connections`, `upload:progress`)

> **Why no HTTP health check**: An earlier version fetched `GET /api/health` from the renderer to confirm the server was running. This caused false `'offline'` states when timing or network conditions failed the check. Removed — status is now **purely IPC-driven**. The renderer trusts whatever the Electron main process reports.

> **`onFileCountChange` prop removed**: `FileList.tsx` previously accepted an `onFileCountChange(count)` callback used for dock-badge counting. This was replaced by the `file:received` socket event incrementing `unreadCount` in `App.tsx`. `FileList` no longer has this prop.

### Zustand Stores

- `appStore.ts` — app-level state (server running status, settings)
- `transferStore.ts` — upload transfer state
- `uiStore.ts` — modal/drawer visibility and stackable plain toast queue (`toasts`, `title`/`detail`/`action.icon`, `toastPosition` defaulting to `'bottom-right'` cleanly above `.v2-composer` & persisted via `settings.json`, `setToastPosition`, `addToast`, `dismissToast`, `clearToasts`, max 4). V2 QR tokens are never minted at startup and instead requested lazily per active tab inside `ConnectPhoneModal.tsx` (`Browser` refreshes every `60s` while open; `Android app` shows single-use countdown and inline pairing confirmation).
- `useDropLanController.ts` uses `createDeviceConnectionNotifier()` (`connectionNotifier.ts`) to deduplicate connect/disconnect toasts, remove duplicate Mac-Disconnect notices, and hold passive disconnects for a `4000ms` grace window so brief reconnects stay silent, plus tracks `removedDeviceIds` (`device:removed` + `forgetTrustedDevice`) so forgotten or re-paired devices leave `seenDevices` / `collectFeedDevices` immediately without removing past transfer items from the feed.
- `V2DesktopApp.tsx` local UI filter & group state — `deviceFilter` (`'all' | deviceId`, toggled via sidebar device buttons independently of Composer's `To:` target), `seenDevices` (session-only list capped at 50 entries keeping offline devices dimmed/filterable until forgotten/replaced), and `groupExpandedMap` (`Map<string, boolean>` persisting user expand/collapse choices per received/sent group across re-renders; default `<= 3` expanded, `>= 4` collapsed). Live row `Send to…` candidate lists derive directly from connected `devices` excluding the row's `file.deviceId` via `getSendCandidates()`. `OutgoingPush.error` captures failed push reasons for row display.

---

## Server State (`packages/server`)

### `fileStore.ts` — in-memory file registry

```ts
Map<string, StoredFile>; // keyed by UUID
```

- Seeded from `~/Downloads/DropLAN` on startup (skips hidden files: `name.startsWith('.')`)
- Updated on upload via `registerFile()`
- Synced on external file drops via `fs.watch` watcher (calls `seedFromDisk` + emits `file:received`)
- Upsert logic: same filename → updates existing entry instead of creating duplicate

### `deviceStore.ts` — connected client registry

```ts
Map<string, DeviceEntry>; // keyed by distinct device/trusted UUID (browser vs android)
```

- Browser devices register by cookie UUID (`clientType: 'browser'`); paired Android apps register by `android-<uuid>` (`clientType: 'android'`). Never merges by IP or name. Cleared on server restart.

### `trustedDeviceStore.ts` — paired Android registry

- Persisted at `DROPLAN_DATA_DIR/trusted-devices.json` (`0o600` in `0o700` dir); stores only SHA-256 digests (`tokenHash`) keyed by stable `installId`, never plaintext Bearer tokens. Cleared per-device immediately on **Forget**.

### `pushStore.ts` — active Mac → phone push offers

```ts
Map<string, PushOffer>; // keyed by 24-byte random hex token, max 500 entries
```

- Holds `{ token, fileName, filePath, size, targetDeviceId, createdAt, expiresAt, downloadedBy }`
- 15-minute TTL (allows iOS Safari `Range` probes without burning the token on 1st hit), pruned via periodic `unref()` timer and capped at `MAX_PUSH_OFFERS = 500`
- Cleared on expiry, explicit `DELETE /api/push/:token`, or server restart

### `messageStore.ts` — bidirectional text & clipboard history

- Bounded newest-first array (max 100 `SharedMessage` items) in memory
- Deduplicates by `id`, enforces 64 KB UTF-8 cap (`MAX_MESSAGE_BYTES`), and scopes `GET /api/messages` per device (`listMessagesForDevice`) or full view on localhost (`listMessagesForMac`)
- Cleared on `DELETE /api/messages` or server restart

### `session.ts` — sessions, PIN, QR tokens & device approval

- `PIN_LENGTH` defaults to `6` (`4 | 6` live-switchable via `POST /api/admin/pin-length`, keeping approved sessions)
- `activeSessions` (`Map<token, { deviceId, status, createdAt, lastSeenAt }>`): max `10` active sessions, `24h` absolute TTL, `12h` idle TTL; token rotated on `pending` → `approved`
- `qrTokens`: single-use `24`-byte `base64url` tokens (`90s` TTL, max `5` outstanding)
- `pendingRequests` (max `3` active, `30s` cooldown per normalized source `/64`, `60s` auto-deny), `approvedDevices`, and `blockedDevices`/`blockedSources` (server-run lifetime)
- `authAttempts`: bounded at `10,000` normalized entries with `unref()` sweep; global failure budget (`>20`/10m lockout, `>=50`/1h PIN rotation)

---

## Phone Browser Client (`packages/server/src/browser-ui/v2.html`)

All V2 phone state lives in memory for the lifetime of the browser tab (closing the tab clears timeline items and upload state; no `localStorage`/`IndexedDB` history). Only the lightweight alerts toggle persists under `localStorage['droplan_prefs']` (`{ alerts: boolean }`).

- **Tabs & Offers Badge**: `activeTab` (`'transfers' | 'macfiles'`), `macFilesBadge` shows `getWaitingOffersCount(incomingMap)` — the count of live, **unsaved** Mac files (never group count) while on `Transfers`, and `document.title` prefixes `(N) DropLAN` with that live unsaved file count when Alerts are enabled.
- **In-Memory Timeline Stores & Grouping**:
  - `incomingMap` (push offers from `file:push` + `GET /api/push/pending`, tracking `_started` / `_cancelled` / `_expired` across the 15-min TTL; `groupPushOffers()` groups offers sharing a `2s` `createdAt` window `PUSH_GROUP_WINDOW_MS = 2000` into `'pushGroup'` buckets keyed by `'pgrp:' + firstToken`, leaving isolated single offers ungrouped as `'push'`).
  - `groupExpandedMap` (`Map<string, boolean>`): session-only expand/collapse override per push/upload group ID (`<= 3` files default expanded, `>= 4` default collapsed); survives timeline re-renders and reconnect `GET /api/push/pending` syncs.
  - Both **Transfers** (`RECENT TRANSFERS`, top `Photos` + `Files` bar and bottom height-aligned text input + icon-only Send bar matching Android without a browser clipboard button) and **Mac files** (`Waiting for you (N)`) render the same shared collapsible group component (`createCollapsibleGroupCard`) over `incomingMap` + `groupExpandedMap`, without any separate `"N files waiting"` banner.
  - `textsMap` (`GET /api/messages` + `message:received` / `messages:cleared`), `uploadEntries` (in-flight/delivered/failed `To Mac` cards, reusing the same collapsible group component for `> 3`-file selections w/ `Cancel all`, `Retry failed`, and per-file `Cancel` / `Retry`), and `onMacFiles` (`GET /api/files` w/ search filter), capped at 100 timeline cards via `mergeTimelineItems()`.
- **Connection State Machine**: `classifyConnectionState()` derives `'online' | 'unreachable' | 'stopped' | 'session_expired'` from Socket.IO events, `server:stopping`, `GET /api/health` backoff probes (`1s/2s/4s/8s/10s` + `online`/`visibilitychange`), and `401` checks (`Enter PIN` → `/`). Non-blocking inline banners never hide the bottom tab bar.

---

## IPC Contract (`packages/types/src/ipc.ts`)

### Invoke channels (renderer → main) & Preload Helpers

- Preload (`packages/electron/src/preload.ts`) is bundled with `esbuild` so `sandbox: true` stays enabled and additionally exposes `getPathForFile(file: File): string` (`webUtils?.getPathForFile` on Electron 45, with legacy fallback) for OS file drops without granting Node access.

```ts
'app:getServerInfo'       → ServerInfo
'app:refreshQr'           → ServerInfo (mints fresh single-use ?q= token via POST /api/admin/qr)
'app:mintAndroidPairQr'   → AndroidPairQrInfo (mints 90s single-use droplan://pair QR + SPKI pin)
'app:focusWindow'         → void       (restores and focuses mainWindow)
'app:apiRequest'          → RendererApiResponse (main-process HTTP proxy w/ path allowlist; mainWindow mainFrame only)
'app:pushFiles'           → RendererPushResponse (consumes mp_ grants & validates fileIds in main → /api/admin/push-grants + /api/push)
'app:socketConnect'       → { connected: boolean } (starts/connects main-process renderer Socket.IO bridge)
'app:socketDisconnect'    → void       (disconnects main-process renderer Socket.IO bridge)
'app:openFile'           → { ok: boolean; cancelled?: boolean; error?: string } (by fileId; prompts on dangerous types)
'app:previewFile'        → { ok: boolean; error?: string } (by fileId; macOS Quick Look without prompt)
'app:showItemInFolder'   → { ok: boolean; error?: string } (by fileId; highlights validated realPath in Finder)
'app:copyFile'           → { ok: boolean; error?: string } (by fileId; writes validated file URL to macOS clipboard)
'app:openDownloadFolder' → { ok: boolean; error?: string }
'app:notify'             → void     ({ title, body, openApproval? }) (unfocused approval click focuses & sends 'notification:open-approval')
'app:setDockBadge'       → void     (string label, '' clears)
'app:quit'               → void
'app:getVersion'         → string
'app:openDevTools'       → void
'app:selectFiles'         → PickedFileGrant[] (native multi-file picker issuing single-use mp_ path grants)
'app:validateDropPaths'   → { validFiles: PickedFileGrant[]; rejectedNames: string[] } (validates regular OS drops & issues mp_ grants)
'app:getFileThumbnail'   → string | null  (by fileId; 72x72 cached media thumbnail)
'app:showFileContextMenu'→ 'send' | 'delete' | null (by fileId; single or batch native menu)
'app:trashFile'          → { ok: boolean; error?: string } (by fileId; moves validated realPath to macOS Trash)
'app:readClipboard'      → string   (native macOS clipboard text read via Electron)
'app:writeClipboard'     → void     (native macOS clipboard text write via Electron)
'app:openExternal'       → { opened: boolean; reason?: string } (validates http/https URL; https opens directly, http prompts once per session)
```

### Send channels (main → renderer)

```ts
'server:status'        → ServerStatusMessage
'file:received'        → ReceivedFile
'transfer:progress'    → TransferProgressMessage
'transfer:complete'    → TransferCompleteMessage
'error:fatal'          → ErrorMessage
'server:event'         → RendererSocketEvent (relays allowlisted Socket.IO events + socket:connect/disconnect from main)
```

### `ServerInfo` shape

```ts
{
  port: number;
  lanUrl: string;        // clean URL without PIN (shown in UI)
  qrDataUrl: string;     // QR encodes lanUrl + ?c={PIN}
  hostname: string;
  sessionCode: string;   // 4-digit PIN shown as digit boxes
  mdnsUrl?: string;      // http://hostname.local:3000
}
```

---

## Native Android Core Client (`android/`)

- **`KeystoreTokenStore`**: Persists `installId` (`install_id.txt`) and `AndroidKeyStore` AES-256-GCM encrypted `StoredPairing` (`host`, `port`, `fingerprintBase64Url`, `serverId`, `macName`, `deviceId`, `deviceToken`) under `noBackupFilesDir/pairing.enc` (`allowBackup="false"`). Cleared solely by `PairingClearPolicy` (`session:expired` `"forgotten"` or pinned HTTPS `401`).
- **`DropLanRepository` (`DropLanUiState`)**: Single coroutine `StateFlow` holding `pairing`, `pairingUiState`, `connectionState` (`ONLINE` / `CONNECTING` / `RECONNECTING` / `UNREACHABLE`), session-only `pushOffers` / `uploads` / `texts`, `macFiles`, and `savedDownloadUris`; `buildTimeline()` mirrors the browser client's `2s` push grouping and `>3`-file upload grouping newest-first.
