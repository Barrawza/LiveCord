# LiveCord — progress
Updated: 2026-11-28

## 0.5.0 (2026-11-28)
Added: replies (hover Reply, quote above the message, the person answered sees the message highlighted + "replied to you"), pinned messages (pin panel, live for everyone; DMs/groups: anyone, servers: owner), group admin (creator can add/kick, anyone can leave, admin passes to the oldest member), sound editor (waveform, start/end sliders, listen, cut to <= 20 s; short clips are kept unchanged), GitHub release workflow + CI + RELEASING.md, hardened .gitignore (database, uploads, keys, installers never committed).
Server: `reply_to` on messages, `pins` table + routes, `channels.owner_id`, `POST/DELETE /api/channels/{id}/members`, events `channel_update`, `channel_remove`, `pin_update`.
Verified (Linux): server 26 integration tests + clippy/fmt; client tsc, 78 vitest, vite build, 39/39 two-user Chromium steps (incl. reply highlight, pins live, group add/kick/leave, sound trimming); Tauri shell check/clippy/8 tests.
NOT verified: Windows build/install, GitHub Actions run (workflow YAML parsed but never executed), real update from GitHub.

## 0.4.0 (2026-11-27)
Added: Discord-style call dock (bottom-left, under rail+sidebar), light-mode fix (panels are painted from the theme, not the OS Mica), whole-UI colour themes (+ custom hue), Go Live dialog (720p/1080p/1440p/source, 15/30/60 fps), message sound + Do Not Disturb (red dot for friends), soundboard (own clips <= 20 s, mixed into the call even while muted), mic-muted/deafened icons for everyone in the call, modern video player, photo grids (2 side by side, >4 grouped), in-app image viewer + large profile photo, stream full screen, 512 px avatars.
Server: `dnd` + `voice_flags` WebSocket events, `flags` in `voice_state`, `message_attachments` table (`attachment_ids`, `attachments`; old `attachment` kept).
Update fix: `publish-update.ps1` now signs the installer itself when no .sig exists; `build-windows.ps1` passes the key via TAURI_SIGNING_PRIVATE_KEY and signs explicitly as a fallback.
Verified here (Linux): server 23 integration tests + clippy/fmt; client tsc, 72 vitest (incl. e2e vs real server), vite build, 37/37 two-user Chromium steps; Tauri shell cargo check/clippy/test (7 tests).
NOT verified: Windows NSIS build, real update install, the signing fix on a real Windows PC, WebView2's own screen/window picker (still Windows' native picker; resolution/fps are applied as capture constraints), tray/autostart/game detection, real microphones.

## 0.2.0 (2026-11-23)
Added: new Wii-remote-smile app icon; DM/group calls with ringing, profile photos, noise suppression (+ gate, mic test), emoji picker, GIF picker (Giphy via server key), restyle, signed auto-update (Tauri updater, server hosts /updates), config endpoint.
Verified here: server 11 integration tests + clippy; client tsc, 47 vitest (incl. e2e against real server), 26-step two-user Chromium test (DM call with real WebRTC audio, photo, emoji, GIF with mocked Giphy, mic test); Tauri shell now COMPILES on Linux (cargo check/clippy/test, 3 tests incl. updater config parse).
NOT verified: the Windows NSIS build + real update installation (needs Windows), real Giphy (not reachable from the sandbox), noise-suppression quality on real microphones, WebView2 behaviour.

## Status
COMPLETE on Linux; REMAINING is Windows-only: run `build-windows.ps1` to compile the Tauri shell and produce the NSIS installer, then install/uninstall test it. Server (8 tests) and client (24 vitest tests + 20-step two-user browser test incl. real WebRTC audio) are verified.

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
| Client build | `npm run build` | pass |
| Tauri config | validated against `@tauri-apps/cli/config.schema.json` (jsonschema) | 0 errors |
| Tauri shell compile | `cargo check` in src-tauri on Linux | NOT possible: missing GTK system libs; needs Windows build |
| Browser UI test | `node e2e/ui-smoke.mjs` (Chromium, 2 users, real server) | 20/20 steps, repeated runs |
| Server binary | curl health/register/me/guild against built binary | pass |

## Decisions / assumptions
- Server: axum 0.8 + rusqlite (bundled) + argon2; IDs are i64.
- Voice: WebRTC mesh (max 8), signalling over the existing WebSocket, public STUN only.
- Client talks to the server directly (configurable URL); Tauri used for the desktop shell.

## Bugs found and fixed
- Presence was only announced on socket connect, so users who connected before sharing a guild/DM never saw each other online. Server now calls `introduce_presence` on guild join and DM/group creation (regression test added).

- Typing indicator was throttled globally: typing right after sending, or in another channel, sent nothing. Now per channel and reset after send (regression checks in store.e2e.test.ts).
- Channel title was not a heading (a11y): now `<h1>`.
- Composer cleared only after the request finished (message visible while draft remained): now clears immediately, restores on failure.
- Window would be see-through on Windows 10 (no Mica): page is only transparent when Windows 11 is detected.

## Next step
On the Windows PC: `.\build-windows.ps1`, then install the generated `*-setup.exe`, sign in against a running server, and test chat/voice/uninstall. Record results here.

## v0.3.0 progress (DONE, verified on Linux only)
- Server: 20 integration tests + unit test, clippy/fmt clean.
- Client: tsc, 59 vitest, vite build, ui-smoke 32/32 (two real users: profiles, friends, ignore/block, search, video + drag-drop, themes, password, per-person mute, deafen, speaking ring, screen share with real video frames, greeting).
- Tauri shell (tray, close-to-tray, autostart, game detection, opener, rename, 0.3.0): cargo check/clippy/test pass on Linux.
- NOT verified: Windows build/NSIS, tray/autostart/game detection on Windows, getDisplayMedia picker in WebView2, real Giphy, idle/mobile in a real client, emoji issue from the real app.
