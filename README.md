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

## Where the data is
The server keeps everything in its data folder (`server\data` when you start it from the `server` folder, or the folder in the `DL_DATA` environment variable):
- `discord-lite.db` - SQLite database: accounts (passwords stored only as argon2 hashes), servers, channels, messages.
- `uploads\` - shared files and profile photos (`avatar-<user id>`).
- `updates\` - installers published for auto-update (see below).
**Back up this whole folder.** Old databases are upgraded automatically (the profile-photo columns are added on start; nothing is deleted).

## Calls, photos, emoji, GIFs, noise suppression
- **Calls:** open a DM or group chat and press the phone button. Everyone else in that chat is rung (card + ringtone) and can accept or decline. Server voice channels work as before.
- **Noise suppression:** Settings > Voice & audio. The browser's built-in noise suppression, echo cancellation and automatic volume (each switchable), plus a **noise gate** that silences the mic when you are not talking (adjustable sensitivity) and a high-pass filter. "Test microphone" shows a live level. This is the WebRTC/WebView2 suppressor, not an AI model: it is good against steady noise (fans, hiss) and the gate handles the rest.
- **Profile photo:** Settings > Profile > Upload photo (cropped to a square, 256 px; PNG/JPEG/GIF/WebP, max 2 MB). Others see it immediately.
- **Emoji:** the smiley button in the message box (the emoji database is bundled, no internet needed).
- **GIFs:** the GIF button. Needs a free Giphy API key set on the **server**: create one at developers.giphy.com, then start the server with it, e.g. in PowerShell `$env:DL_GIPHY_KEY="your_key"; cargo run --release`. Without a key the GIF button says it is not set up. Only Giphy media links are ever shown inline.

## Updating friends' apps
Installed apps check `https://<your server>/updates/latest.json` at start (and under Settings > App). Updates are **signed**: apps only install installers signed with your private key.
1. Bump the version: `node client\scripts\bump-version.mjs 0.3.0`
2. Rebuild: `.\build-windows.ps1` (the first build creates `client\src-tauri\keys\updater.key` and puts its public half into `tauri.conf.json`; **back that key up and never share it**).
3. Publish: `.\publish-update.ps1 -Notes "What's new"` (copies the installer into `server\data\updates`; no server restart needed).
4. Friends see an "Update and restart" bar. Updates only work when they connect through an **https://** address (your Cloudflare tunnel is fine; plain http is refused on purpose).
Friends on 0.1.0 have no updater: they install the 0.2.0 installer once by hand; after that updates are automatic. Windows may show SmartScreen again for each unsigned installer; the signature above protects the update itself, not SmartScreen.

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
