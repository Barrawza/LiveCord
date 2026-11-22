# Discord-lite — spec

Goal: a lightweight Discord-style chat for friends/small communities. A self-hosted Rust
server plus a Windows 11-style desktop client (Tauri 2).

## Features (v1)
- Accounts: register/login (argon2 password hashes, opaque session tokens), logout.
- Servers ("guilds"): create, invite codes, join, members list. Default `#general` text and
  `General` voice channels. Owner can add text/voice channels.
- Text channels: real-time messages, history with pagination, typing indicators.
- Direct messages (1:1, idempotent) and group chats (up to 20 members).
- Presence: online/offline for people you share a server or chat with.
- File and image sharing: up to 25 MB, images previewed inline, other files download-only.
- Basic voice: voice channels using WebRTC (mesh, up to 8 people); the server only relays
  signalling (offers/answers/ICE) and tracks who is in which channel.

## Non-goals (v1)
Roles/permissions beyond owner, message edit/delete, reactions, threads, video/screen share,
end-to-end encryption, push notifications, mobile clients, federation, TURN server.

## Architecture
- `server/`: axum 0.8 + SQLite (rusqlite, bundled) + tokio. REST under `/api`, WebSocket at
  `/ws?token=`. Events server→client: `ready`, `message_create`, `presence`, `typing`,
  `channel_create`, `dm_create`, `guild_member_join`, `voice_state`, `voice_signal`,
  `voice_error`. Client→server: `typing`, `voice_join`, `voice_leave`, `voice_signal`.
- `client/`: Tauri 2 (Rust shell) + React/TypeScript/Vite + Fluent UI v9. The UI talks to the
  server directly over fetch/WebSocket (server URL is configurable at login).
- Authorization: every channel/file access is checked against guild or private-channel
  membership server-side. Uploaded content is never rendered by the server (nosniff,
  forced download for non-images).

## Known limits
- Voice is peer-to-peer mesh; without a TURN server it can fail across strict NATs.
- Sessions never expire (logout revokes). No rate limiting. Use behind HTTPS (reverse proxy)
  on the public internet; tokens are sent in headers (and in the query for WebSocket/files).
