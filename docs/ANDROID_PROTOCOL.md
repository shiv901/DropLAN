# Android Pinned HTTPS & Pairing Protocol

This document specifies the **Step 1 Server + Mac protocol** for the optional native Android client (no Kotlin client code in this phase; phone browsers remain supported over LAN HTTP).

---

## 1. Transport, TLS Identity & SPKI Pinning

- **Port**: Dedicated HTTPS/WSS listener on port **`3443`** by default (`HTTPS_PORT` env override), always active while DropLAN is sharing (no Settings toggle).
- **Certificate generation**: Generated using `@peculiar/x509` + Node WebCrypto (`ECDSA P-256`, `SHA-256`), 10-year validity (`serverAuth`, `digitalSignature`).
- **Storage & permissions (`DROPLAN_DATA_DIR/tls/`)**:
  - `DROPLAN_DATA_DIR` resolves to `app.getPath('userData')` in Electron builds and `~/.droplan` fallback when running standalone server scripts.
  - Directory mode `0o700`; `server-key.pem`, `server-cert.pem`, and `server-id.txt` written with mode `0o600`.
- **Key & SPKI continuity**:
  - A valid persisted `server-key.pem` is **never** silently replaced. If `server-cert.pem` is missing, corrupt, or within 7 days of expiry, DropLAN rebuilds a fresh X.509 certificate from the existing private key so the SubjectPublicKeyInfo (`SPKI`) SHA-256 pin remains identical.
  - If `server-key.pem` itself is missing or unreadable when `server-cert.pem` or trusted devices previously existed, a new keypair is generated and `tlsKeyLostWarning: true` is surfaced on the Mac (`SettingsDrawer` warning + startup toast) instructing the user to re-pair Android apps.
- **Pin format**:
  - SHA-256 digest of the certificate's DER-encoded **SubjectPublicKeyInfo (`SPKI`)** (NOT raw EC point bytes).
  - Logged as `sha256/<base64>` and returned on local admin endpoints, while the Mac pairing popup keeps the UI clean (no visible fingerprint or Copy button) and encodes `fp` strictly inside the QR payload.
  - Encoded in `droplan://pair` QR URIs as unpadded **`base64url`**.
  - Android clients (`OkHttp CertificatePinner` or custom `X509TrustManager` SPKI check) must reject connections whose server SPKI does not match the pinned key before sending HTTP or WebSocket bytes.

---

## 2. Discovery (`_droplan._tcp`)

Bonjour / mDNS advertises `_droplan._tcp.local` with non-secret TXT records:

| Field       | Value              | Purpose                                                |
| ----------- | ------------------ | ------------------------------------------------------ |
| `httpsPort` | `"3443"` (string)  | HTTPS/WSS port for paired Android clients              |
| `serverId`  | UUID (`server-id`) | Stable host identity for matching after DHCP IP change |
| `v`         | `"2"`              | Protocol version marker                                |

---

## 3. Pairing Flow (`droplan://pair`)

1. Mac user clicks **Pair Android app** (`V2` UI Connect card) → Electron invokes `app:mintAndroidPairQr`, calling `POST /api/admin/android/pair-qr`.
2. Server mints a **single-use 24-byte `base64url` pairing token** (`90s` TTL, max `5` outstanding).
3. Mac renders QR containing:
   ```text
   droplan://pair?host=<lanIp>&port=<httpsPort>&fp=<spkiBase64Url>&token=<pairingToken>&name=<hostname>&sid=<serverId>
   ```
4. Android scans QR, extracts `fp`, opens a pinned HTTPS connection to `https://<host>:<port>`, and calls:

   **`POST /api/pair`** (no Bearer token required; subject to `Host` allowlist and pairing block checks)

   ```json
   {
     "token": "<pairingToken>",
     "installId": "<stable-8..128-char-id>",
     "deviceName": "Pixel 8"
   }
   ```

   - Consumes `token` immediately on first attempt (`401` on replay/expired, `400` on invalid `installId`, `403` if pairing installId/source is blocked, `429` on 30s per-source cooldown or >3 concurrent pending requests).
   - **Always creates a pending Mac approval** (`202` `{ "status": "pending", "pollToken": "...", "expiresAt": "..." }`, `60s` TTL), even when browser `Require approval for new devices` is disabled.
   - Mac displays `"Confirm Android app pairing"` inside the open `Pair Android app` modal (or sidebar `"Android app pairing request"`) with **Allow / Deny / Block**.

5. Android polls **`POST /api/pair/status`** (`{ "pollToken": "..." }`):
   - `{ "status": "pending", "expiresAt": "..." }` while awaiting Mac decision.
   - `{ "status": "denied" | "expired" }` if denied, blocked, or timed out after `60s`.
   - `{ "status": "approved", "deviceId": "android-<uuid>", "deviceToken": "<32B base64url>" }` **once** on first poll after Allow (subsequent polls return `{ "status": "expired" }`).
6. Android stores `deviceToken`, `deviceId`, `serverId`, and `fp` in encrypted storage (`EncryptedSharedPreferences` / Keystore).
7. **Stable `installId` deduplication**: Re-pairing with the same `installId` (`^[a-zA-Z0-9_-]{8,128}$`) atomically replaces the existing record in `DROPLAN_DATA_DIR/trusted-devices.json`, invalidates the old Bearer token, and disconnects stale sockets for that device without creating duplicate rows.

---

## 4. Authenticated Runtime & Credential Separation

### Trusted Device Store (`DROPLAN_DATA_DIR/trusted-devices.json`, `0o600`)

- Persists only `{ id, installId, name, tokenHash (sha256 hex), createdAt, lastSeenAt }` — never plaintext `deviceToken`.
- Verified with `crypto.timingSafeEqual` over SHA-256 digests (`verifyTrustedDeviceToken`).
- `lastSeenAt` updates in memory on authenticated activity and flushes to disk at most every `30s`.
- Paired devices authenticate via `Authorization: Bearer <deviceToken>` on HTTP and WebSocket (`extraHeaders` or Socket.IO `auth.token`) and skip per-run approval until **Forget**.

### Port & Credential Isolation Matrix

| Credential / Route Class                                                                  | HTTP `:3000` (Browsers & Local UI) | HTTPS `:3443` (Native Android)                    |
| ----------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------- |
| `GET /api/health`                                                                         | 200 (public)                       | 200 (public)                                      |
| `POST /api/pair`, `POST /api/pair/status`                                                 | 404                                | 202/200 (unauthenticated public pair)             |
| `GET /api/status`, `GET /api/info`                                                        | Requires `droplan_sess` / secret   | Requires `Authorization: Bearer` (`401` pre-auth) |
| Transfer routes (`/files`, `/upload*`, `/push*`, `/messages`)                             | `droplan_sess` (or secret)         | `Authorization: Bearer` ONLY                      |
| `Authorization: Bearer <androidToken>`                                                    | **Rejected (`401`)**               | Accepted (`200`)                                  |
| Browser cookies (`droplan_sess`), PIN (`/api/auth`), `?q=` QR                             | Accepted                           | **Rejected (`401` / `404`)**                      |
| Local admin routes (`/api/admin/*`, `/api/devices*`, `/api/shutdown`) & `X-DropLAN-Token` | Loopback + secret                  | **Rejected (`401` / `403` / `404`)**              |
| `'renderer'` Socket.IO room                                                               | Loopback + secret                  | **Rejected (`Unauthorized`)**                     |

### Multi-Client Identity & Forget

- Same physical phone using both browser (`browser`) and native Android (`android`) maintains independent device IDs and appears as two distinct rows in Mac UI labeled `· Browser` and `· App`. Blocking a browser session never revokes or disconnects the paired Android app.
- Mac **Settings → Trusted Android Devices → Forget** calls `DELETE /api/devices/trusted/:id`, deletes the persisted hash immediately, emits `session:expired` (`reason: 'forgotten'`) to active Android sockets for that ID, and closes them.
- In V1 UI (`uiVersion === 'v1'`), minting new Android pairing QRs is disabled with a Settings notice (`"Switch to V2 — Clean interface to pair new Android apps"`), while already-paired apps can still transfer and be forgotten.
