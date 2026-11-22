# Discord Lite

A lightweight Discord-style chat: a self-hosted **Rust server** and a **Tauri 2** Windows desktop client
(React + TypeScript + Fluent UI, Windows 11 look with Mica).

## Features
- Accounts (argon2 password hashes, session tokens, sign out)
- Servers with invite codes; text and voice channels; owner can add channels
- Real-time text chat, history with "load older", typing indicators, unread badges
- Direct messages and group chats (up to 20 people), online/offline presence
- File and image sharing up to 25 MB (images inline, other files download-only)
- Voice channels: WebRTC audio, peer-to-peer mesh, up to 8 people, mute/leave
- Light/dark theme following Windows, Mica backdrop on Windows 11, keyboard accessible

## What has and has not been verified
Verified on Linux during development (commands in `PROGRESS.md`):
- Server: `cargo fmt`, `cargo clippy -D warnings`, 8 integration tests over real HTTP/WebSocket
- Client: `tsc`, production `vite build`, 24 vitest tests including an end-to-end test against the real server
- Full UI, two users in headless Chromium against the real server (`npm run test:ui`, 20 steps): registration,
  server/invite/join, live chat, typing, image + file upload/download, DMs and unread badges, session restore,
  history paging, sign out, error messages, and **real WebRTC audio flowing between two browsers**
- `tauri.conf.json` validated against the official Tauri 2 schema (0 errors)

**Not verified (needs your Windows PC):**
- Compiling the Tauri shell and producing the NSIS installer (no Windows toolchain / WebKitGTK here)
- Installing and uninstalling the `.exe`, and the Mica backdrop
- Microphone permission prompt inside WebView2, and voice across different networks (STUN only, no TURN)
- Behaviour on Windows 10

## Run the server
```powershell
cd server
cargo run --release          # listens on 0.0.0.0:8080, data in .\data
```
Environment variables: `DL_BIND` (default `0.0.0.0:8080`), `DL_DATA` (default `./data`; holds `discord-lite.db` and `uploads\`).
Allow the port in Windows Firewall for LAN use. For the public internet put it behind an HTTPS reverse proxy
(sessions never expire and there is no rate limiting yet).

## Build on Windows (installer)
Prerequisites (ask before installing system-wide): Rust with the MSVC toolchain, Visual Studio Build Tools
("Desktop development with C++"), Node.js LTS, WebView2 runtime (preinstalled on Windows 11).
```powershell
.\build-windows.ps1
```
or by hand:
```powershell
cd client
npm ci
npm run tauri build
```
The installer is `client\src-tauri\target\release\bundle\nsis\Discord Lite_0.1.0_x64-setup.exe`
(per-user install, no admin prompt; WebView2 is downloaded if missing). It is unsigned, so SmartScreen will warn.

First launch: enter the server address (for example `http://192.168.1.10:8080`), create an account, add a server.
Development mode: `cd client; npm run tauri dev`.

## Tests
```powershell
cd server; cargo test
cd server; cargo build          # the client e2e tests start this binary
cd client; npm test             # unit + e2e against the real server
cd client; npm run build        # typecheck + production bundle
cd client; npm i -D playwright; npx playwright install chromium; npm run build; npm run test:ui
```

## Layout
- `server/` axum + SQLite: `routes.rs` (REST), `ws.rs` (WebSocket, presence, typing, voice signalling), `db.rs`
- `client/src/core/` framework-free logic (API, reducer, reconnecting socket, WebRTC voice, store) and its tests
- `client/src/components/` React UI; `client/src-tauri/` Tauri 2 shell and installer config
- `docs/SPEC.md` design and limits; `PROGRESS.md` status and verification log

## Known limits
No roles beyond server owner, no message edit/delete or reactions, no video/screen share, no end-to-end encryption,
no push notifications, no rate limiting, tokens do not expire (sign out revokes). Voice needs a TURN server for
strict NATs.
