# Architecture

## Package Structure

```
droplan/                          ← npm workspace root
├── packages/
│   ├── server/                   ← Express + Socket.IO (Node.js, ESM)
│   │   └── src/
│   │       ├── server.ts         ← app factory + socket setup
│   │       ├── main.ts           ← entrypoint (calls startServer)
│   │       ├── session.ts        ← PIN generation + session tokens
│   │       ├── config.ts         ← port config
│   │       ├── logger.ts         ← structured logger
│   │       ├── middleware/
│   │       │   └── requireAuth.ts
│   │       ├── routes/
│   │       │   ├── upload.ts     ← POST /api/upload (multer)
│   │       │   ├── files.ts      ← GET/DELETE /api/files
│   │       │   ├── push.ts       ← Mac → phone push tokens & streaming
│   │       │   └── info.ts       ← GET /api/info
│   │       ├── store/
│   │       │   ├── fileStore.ts  ← in-memory file registry + fs.watch
│   │       │   ├── deviceStore.ts← in-memory connected-phone registry
│   │       │   └── pushStore.ts  ← in-memory Mac → phone push offers (15m TTL)
│   │       ├── security/
│   │       │   ├── csp.ts         ← startup SHA-256 hash CSP builder
│   │       │   └── localAccess.ts ← local secret, Host allowlist & Origin guards
│   │       ├── utils/
│   │       │   └── rateLimit.ts   ← sliding-window device rate limiters
│   │       └── browser-ui/
│   │           ├── v2.html        ← default phone UI (Transfers + Mac files)
│   │           ├── index.html     ← V1 phone fallback
│   │           ├── pending.html   ← pending device approval wait/cancel screen
│   │           └── auth.html      ← phone PIN entry page
│   ├── client/                   ← React 19 + Vite 8 (Electron renderer)
│   │   └── src/
│   │       ├── App.tsx           ← root; IPC polling, socket, unread badge
│   │       ├── components/
│   │       │   ├── QRPanel.tsx   ← QR code + PIN display + device count
│   │       │   ├── FileList.tsx  ← received files list
│   │       │   └── StatusBar.tsx ← connection status
│   │       └── index.css         ← all styles (vanilla CSS)
│   ├── electron/                 ← Electron main + preload
│   │   └── src/
│   │       ├── main.ts           ← lifecycle, IPC handlers, QR generation
│   │       └── preload.ts        ← contextBridge surface
│   └── types/                    ← shared TypeScript contracts
│       └── src/
│           ├── ipc.ts            ← IPC channel + payload types
│           └── types.ts          ← shared data types
└── dist/                         ← compiled output (gitignored)
    ├── server/
    ├── client/
    └── electron/
```

## Runtime Modes

### Development (`npm run dev`)

```
concurrently:
  [0] node dist/server/main.js          → port 3000
  [1] vite (packages/client)            → port 5173
  [2] electron . (VITE_DEV_SERVER_URL=http://localhost:5173)
```

Electron loads React from Vite. Server is a **separate process** — Electron does NOT start it.

### Production (packaged `.app`)

```
electron main.ts
  └─ utilityProcess.fork(Resources/server/main.js)
  └─ BrowserWindow.loadFile(Resources/client/index.html)
```

Electron forks the server as a utility process and loads the built React bundle.

## Communication Layers

```
Phone browser ──HTTP/WS──▶ Express (port 3000)
                                   │
                              Socket.IO
                                   │
Electron renderer ◀──IPC──── main.ts
                          (contextBridge)
```

| From → To               | Transport        | Events / Calls                                                                            |
| ----------------------- | ---------------- | ----------------------------------------------------------------------------------------- |
| Renderer → main         | IPC `invoke`     | `app:getServerInfo`, `app:refreshQr`, `app:focusWindow`, `app:notify`, `app:setDockBadge` |
| Main → renderer         | IPC `send`       | `server:status`, `file:received`, `notification:open-approval`                            |
| Renderer → server       | HTTP fetch       | `GET /api/files`, `DELETE /api/files/:id`                                                 |
| Phone → server          | HTTP + multipart | `POST /api/upload`                                                                        |
| Server → renderer/phone | Socket.IO emit   | `file:received`, `server:connections`, `upload:progress`, `server:stopping`               |

## Key Invariants

- **Electron renderer** connects to socket.io with `query: { type: 'renderer' }` + `auth: { token }` matching `DROPLAN_LOCAL_SECRET` (retrieved from main via `app:getLocalSecret`) → never counted in device badge.
- **Phone browsers** connect with `query: { type: 'phone' }` → must have an **approved** session cookie to join `'phones-auth'` and `deviceStore`; unauthenticated and `pending` phone sockets receive zero broadcast rooms (`max 5` per `/64` source, `20` total, `10s` disconnect timeout, `maxHttpBufferSize: 100 KB`).
- **Loopback (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`) requires `X-DropLAN-Token`** — bare loopback IPs are no longer trusted (`requireAuth` / `requireLocalAdmin`), and all HTTP/Socket.IO requests validate `Host` and `Origin`.
- **`SESSION_CODE`** defaults to `6` digits (`4` | `6` live-switchable via `POST /api/admin/pin-length`), rotates on brute-force thresholds (`>=50` failures/1h), and logs only in explicit dev mode (never in packaged builds). QR codes embed single-use `90s` `?q=` tokens minted via `app:refreshQr`, never the static PIN.
- **`SERVER_PORT = 3000`** is a hardcoded constant in `main.ts` — `app:getServerInfo` returns `{ port: 3000 }` even if the Express server is not yet running. This means the React renderer's retry loop (`if (info?.port)`) can stop early if `sessionCode` arrives as `'0000'`. The `fetchSessionCode()` retry loop guards against this.
- **In dev mode, Electron waits for Vite (5173) but NOT for Express (3000).** `waitForUrl(devUrl)` only polls Vite. Express usually starts first (it's faster), but there is no guarantee. If the renderer calls `app:getServerInfo` before Express is up, `fetchSessionCode()` will retry up to 20 times × 500ms before giving up.
- **Socket.IO transports**: `['websocket', 'polling']` — both are kept because some phone browsers (especially behind corporate proxies) prefer polling first. Websocket is tried first but polling is the fallback.
- **`waitForUrl` uses Node's `http.get`, not `fetch`** — `fetch` is not available in all Electron main process builds. `http` is always available.
