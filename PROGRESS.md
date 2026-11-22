# Discord-lite — progress
Updated: 2026-11-22

## Status
Phase 5 (client). Server complete and tested (8 tests). Client core (api, state, socket, voice, store) done and tested (18 tests incl. e2e vs real server). React/Fluent UI not written yet.

## Done
- [x] Spec (`docs/SPEC.md`)
- [x] Server (`server/`): auth, guilds, channels, invites, DMs, groups, messages, uploads, presence, typing, voice signalling
- [x] Server tests: 7 integration tests (real HTTP + WebSocket clients)
- [x] Server binary smoke test (register, me, create guild, DB persisted)

## In progress
- [ ] Client (Tauri 2 + React + Fluent UI) in `client/`

## Remaining
- [ ] Client: login/register with server URL, guild/channel/DM UI, chat view, uploads, presence, typing
- [ ] Client: WebRTC voice using server signalling
- [ ] Client: typecheck + production build (`npm run build`) in sandbox
- [ ] README with Windows build steps (`npm run tauri build` -> NSIS installer)
- [ ] Final zip delivery

## Known errors / blockers
- Sandbox has no WebKitGTK and no Windows toolchain: Tauri shell cannot be compiled or run here,
  and the NSIS installer cannot be produced here. Must be built on the user's Windows PC.
- Voice (WebRTC) cannot be exercised with real audio devices here: not verified end to end.

## Verification log
| What | Command | Result |
|------|---------|--------|
| Server format | `cargo fmt --check` | pass |
| Server lint | `cargo clippy --all-targets -- -D warnings` | pass |
| Server tests | `cargo test` | 8 passed, 0 failed |
| Client tests | `npx vitest run` (unit + e2e against real server binary) | 18 passed, 0 failed |
| Client typecheck | `npx tsc --noEmit` | pass |
| Server binary | curl health/register/me/guild against built binary | pass |

## Decisions / assumptions
- Server: axum 0.8 + rusqlite (bundled) + argon2; IDs are i64.
- Voice: WebRTC mesh (max 8), signalling over the existing WebSocket, public STUN only.
- Client talks to the server directly (configurable URL); Tauri used for the desktop shell.

## Bugs found and fixed
- Presence was only announced on socket connect, so users who connected before sharing a guild/DM never saw each other online. Server now calls `introduce_presence` on guild join and DM/group creation (regression test added).

## Next step
Write the React UI in `client/src` (main.tsx, App, Login, Shell, ChatView, Dialogs, VoicePanel), then `npm run build`.
