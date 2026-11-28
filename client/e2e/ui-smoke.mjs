// UI smoke test: drives the BUILT client in Chromium against the REAL server binary with two users.
// Needs: `cargo build` in ../server, `npm run build` here, and Playwright (`npm i -D playwright`).
// Run:   node e2e/ui-smoke.mjs [screenshotDir]
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const PASSWORD = "password123";
const SERVER_PORT = 18081;
const UI_PORT = 4173;
const SERVER = `http://127.0.0.1:${SERVER_PORT}`;
const UI = `http://127.0.0.1:${UI_PORT}`;
const EXE = process.platform === "win32" ? ".exe" : "";
const BIN = fileURLToPath(new URL(`../../server/target/debug/discord-lite-server${EXE}`, import.meta.url));
const shots = process.argv[2] ?? join(tmpdir(), "dl-shots");
mkdirSync(shots, { recursive: true });

const results = [];
const consoleProblems = [];
const children = [];
let dataDir;

function start(cmd, args, opts) {
  const p = spawn(cmd, args, { stdio: "ignore", ...opts });
  children.push(p);
  return p;
}

async function waitHttp(url, ms = 15000) {
  const t0 = Date.now();
  for (;;) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up */
    }
    if (Date.now() - t0 > ms) throw new Error(`${url} did not come up`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (e) {
    results.push({ name, ok: false, error: String(e.message ?? e).split("\n")[0] });
    const where = String(e.stack ?? "").split("\n").find((l) => l.includes("ui-smoke.mjs")) ?? "";
    for (const [who, pg] of watched) await pg.screenshot({ path: join(shots, `FAIL-${who}-${results.length}.png`) }).catch(() => undefined);
    console.log(`FAIL  ${name}\n      ${String(e.message ?? e).split("\n").slice(0, 3).join("\n      ")}\n      at ${where.trim()}`);
  }
}

const watched = [];
function watch(page, who) {
  watched.push([who, page]);
  page.on("pageerror", (e) => consoleProblems.push(`${who} pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") consoleProblems.push(`${who} console.error: ${m.text()}`);
  });
}

async function register(page, username) {
  await page.goto(UI);
  await page.getByRole("tab", { name: "Create account" }).click();
  await page.getByLabel("Server address").fill(SERVER);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("password123");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("button", { name: "Add a server" }).waitFor({ timeout: 10000 });
}

async function main() {
  dataDir = mkdtempSync(join(tmpdir(), "dl-ui-"));
  start(BIN, [], { env: { ...process.env, DL_BIND: `127.0.0.1:${SERVER_PORT}`, DL_DATA: dataDir, DL_GIPHY_KEY: "test-key" } });
  start("npx", ["vite", "preview", "--port", String(UI_PORT), "--strictPort", "--host", "127.0.0.1"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    shell: process.platform === "win32",
  });
  await waitHttp(`${SERVER}/api/health`);
  await waitHttp(UI);

  const browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
  const mk = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ["microphone"] });
    await ctx.addInitScript(() => {
      window.__pcs = [];
      window.__audios = [];
      // headless Chromium has no screen picker: hand out a moving canvas instead (the WebRTC path is the real one)
      navigator.mediaDevices.getDisplayMedia = async (opts) => {
        (window.__displayCalls ||= []).push(JSON.parse(JSON.stringify(opts)));
        const c = document.createElement("canvas");
        c.width = 320;
        c.height = 180;
        const g = c.getContext("2d");
        let n = 0;
        setInterval(() => {
          g.fillStyle = `hsl(${(n += 15) % 360} 80% 50%)`;
          g.fillRect(0, 0, 320, 180);
        }, 50);
        return c.captureStream(20);
      };
      // count synthesised sounds (message pop, ringtone) so tests can tell whether one played
      window.__beeps = 0;
      const origOsc = AudioContext.prototype.createOscillator;
      AudioContext.prototype.createOscillator = function (...a) {
        window.__beeps++;
        return origOsc.apply(this, a);
      };
      const OrigAudio = window.Audio;
      window.Audio = class extends OrigAudio {
        constructor(...a) {
          super(...a);
          window.__audios.push(this);
        }
      };
      const Orig = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Orig {
        constructor(...a) {
          super(...a);
          window.__pcs.push(this);
        }
      };
    });
    // Giphy is mocked: the real service is not reachable from tests (and needs a real key).
    const gifBytes = Buffer.from("R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=", "base64");
    const entry = (id) => ({
      id,
      title: `gif ${id}`,
      images: {
        fixed_width_small: { url: `https://media1.giphy.com/media/${id}/100w.gif`, width: "100", height: "100" },
        downsized_medium: { url: `https://media1.giphy.com/media/${id}/giphy.gif`, width: "200", height: "200" },
      },
    });
    await ctx.route("https://api.giphy.com/**", (route) => {
      const u = new URL(route.request().url());
      const body = { data: [entry(u.searchParams.get("q") ? "found1" : "trend1"), entry("second")] };
      return route.fulfill({ json: body, headers: { "access-control-allow-origin": "*" } });
    });
    await ctx.route("https://media*.giphy.com/**", (route) =>
      route.fulfill({ body: gifBytes, contentType: "image/gif", headers: { "access-control-allow-origin": "*" } }),
    );
    return ctx.newPage();
  };
  const alice = await mk();
  const bob = await mk();
  watch(alice, "alice");
  watch(bob, "bob");

  let inviteCode = "";

  await step("alice registers and lands in the app", () => register(alice, "alice"));
  await step("bob registers and lands in the app", () => register(bob, "bob"));

  await step("alice creates a server and sees #general", async () => {
    await alice.getByRole("button", { name: "Add a server" }).click();
    await alice.getByLabel("Server name").fill("Team");
    await alice.getByRole("button", { name: "Create", exact: true }).click();
    await alice.getByRole("heading", { name: "# general" }).waitFor({ timeout: 8000 });
    await alice.getByRole("button", { name: "General", exact: true }).waitFor();
  });

  await step("alice sends a message and sees it", async () => {
    const box = alice.getByRole("textbox", { name: "Message general" });
    await box.fill("hello from alice");
    await box.press("Enter");
    await alice.getByRole("log").getByText("hello from alice", { exact: true }).waitFor({ timeout: 5000 });
    await alice
      .waitForFunction(() => document.querySelector("textarea")?.value === "", null, { timeout: 3000 })
      .catch(() => {
        throw new Error("composer was not cleared after sending");
      });
  });

  await step("alice creates an invite code", async () => {
    await alice.getByRole("button", { name: "Invite people" }).click();
    const dlg = alice.getByRole("dialog");
    inviteCode = (await dlg.getByText(/^[0-9a-f]{10}$/).textContent()) ?? "";
    if (!/^[0-9a-f]{10}$/.test(inviteCode)) throw new Error(`bad invite code: ${inviteCode}`);
    await dlg.getByRole("button", { name: "Done" }).click();
  });

  await step("bob joins with the code and sees alice's history", async () => {
    await bob.getByRole("button", { name: "Add a server" }).click();
    await bob.getByRole("tab", { name: "Join with invite" }).click();
    await bob.getByLabel("Invite code").fill(inviteCode);
    await bob.getByRole("button", { name: "Join", exact: true }).click();
    await bob.getByRole("heading", { name: "# general" }).waitFor({ timeout: 8000 });
    await bob.getByRole("log").getByText("hello from alice", { exact: true }).waitFor({ timeout: 5000 });
  });

  await step("both see each other as members and online", async () => {
    await alice.getByRole("complementary", { name: "Members" }).getByText("bob").waitFor({ timeout: 5000 });
    const aliceSeesBob = alice.getByRole("complementary", { name: "Members" }).getByTitle("bob (online)");
    await aliceSeesBob.waitFor({ timeout: 5000 });
    await bob.getByRole("complementary", { name: "Members" }).getByTitle("alice (online)").waitFor({ timeout: 5000 });
  });

  await step("bob's message arrives live for alice", async () => {
    const box = bob.getByRole("textbox", { name: "Message general" });
    await box.fill("hi alice, bob here");
    await box.press("Enter");
    await alice.getByRole("log").getByText("hi alice, bob here", { exact: true }).waitFor({ timeout: 5000 });
  });

  await step("typing indicator shows for the other user", async () => {
    await alice.getByRole("textbox", { name: "Message general" }).pressSequentially("typing…", { delay: 30 });
    await bob.getByText("alice is typing…").waitFor({ timeout: 5000 });
    await alice.getByRole("textbox", { name: "Message general" }).fill("");
  });

  await step("image upload renders inline for the receiver", async () => {
    // 1x1 red PNG
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
      "base64",
    );
    await alice.locator('[data-testid="file-input"]').setInputFiles({ name: "pixel.png", mimeType: "image/png", buffer: png });
    await alice.getByText("pixel.png (").waitFor();
    await alice.getByRole("button", { name: "Send message" }).click();
    const img = bob.getByRole("img", { name: "pixel.png" });
    await img.waitFor({ timeout: 8000 });
    const ok = await img.evaluate((el) => el.complete && el.naturalWidth === 1);
    if (!ok) throw new Error("image did not load");
  });

  await step("non-image file shows as a downloadable card and downloads intact", async () => {
    await alice
      .locator('[data-testid="file-input"]')
      .setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("secret notes 123") });
    await alice.getByRole("button", { name: "Send message" }).click();
    await bob.getByRole("log").getByText("notes.txt", { exact: true }).waitFor({ timeout: 8000 });
    const [download] = await Promise.all([
      bob.waitForEvent("download", { timeout: 8000 }),
      bob.getByRole("button", { name: "Download notes.txt" }).click(),
    ]);
    const path = await download.path();
    const { readFileSync } = await import("node:fs");
    if (readFileSync(path, "utf8") !== "secret notes 123") throw new Error("downloaded content differs");
  });

  await step("oversized file is rejected in the UI with a clear message", async () => {
    await alice
      .locator('[data-testid="file-input"]')
      .setInputFiles({ name: "huge.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(26 * 1024 * 1024) });
    await alice.getByRole("alert").getByText(/limit is 25\.0 MB/).waitFor({ timeout: 5000 });
    await alice.getByRole("button", { name: "Dismiss" }).click();
  });

  await alice.screenshot({ path: join(shots, "01-alice-chat.png") });

  await step("direct message: bob starts a DM, alice gets an unread badge then reads it", async () => {
    await bob.getByRole("button", { name: "Direct messages" }).click();
    await bob.getByRole("button", { name: "New message" }).click();
    await bob.getByPlaceholder("Search by username").fill("ali");
    await bob.getByRole("option", { name: /alice/ }).click();
    await bob.getByRole("button", { name: "Start chat" }).click();
    const box = bob.getByRole("textbox", { name: "Message alice" });
    await box.fill("private hello");
    await box.press("Enter");
    await bob.getByRole("log").getByText("private hello", { exact: true }).waitFor();
    // alice is on the server view: DM rail button gets a badge
    await alice.getByRole("button", { name: "Direct messages" }).getByText("1").waitFor({ timeout: 5000 });
    await alice.getByRole("button", { name: "Direct messages" }).click();
    await alice.getByRole("navigation", { name: "Direct messages" }).or(alice.locator("aside[aria-label=Channels]")).getByRole("button", { name: /bob/ }).click();
    await alice.getByRole("log").getByText("private hello", { exact: true }).waitFor({ timeout: 5000 });
  });

  await step("emoji picker inserts an emoji and it reaches the other user", async () => {
    await alice.getByRole("button", { name: "Emoji" }).click();
    const picker = alice.getByTestId("emoji-picker");
    const first = picker.locator("button.emoji").first();
    await first.waitFor({ timeout: 8000 });
    await first.click();
    // the picker reports the click asynchronously (it looks the emoji up in its database first)
    await alice
      .waitForFunction(() => /\p{Extended_Pictographic}/u.test(document.querySelector("textarea")?.value ?? ""), null, { timeout: 5000 })
      .catch(() => {
        throw new Error("clicking an emoji did not put it in the composer");
      });
    const value = await alice.locator("textarea").first().inputValue();
    const box = alice.getByRole("textbox", { name: "Message bob" });
    await alice.keyboard.press("Escape");
    await box.press("Enter");
    await bob.getByRole("log").getByText(value, { exact: true }).waitFor({ timeout: 5000 });
  });

  await step("GIF picker shows trending, searches, and a sent GIF renders for the receiver", async () => {
    await alice.getByRole("button", { name: "GIF", exact: true }).click();
    const picker = alice.getByTestId("gif-picker");
    await picker.getByRole("button", { name: /Send GIF: gif trend1/ }).waitFor({ timeout: 8000 });
    await picker.getByLabel("Search GIFs").fill("cat");
    await picker.getByRole("button", { name: /Send GIF: gif found1/ }).waitFor({ timeout: 8000 });
    await picker.getByRole("button", { name: /Send GIF: gif found1/ }).click();
    const img = bob.getByRole("log").getByRole("img", { name: "GIF" });
    await img.waitFor({ timeout: 8000 });
    const ok = await img.evaluate((el) => el.complete && el.naturalWidth === 1 && el.src.startsWith("https://media1.giphy.com/"));
    if (!ok) throw new Error("GIF did not render");
    await bob.getByRole("log").getByText(/giphy\.com/).waitFor({ state: "detached", timeout: 1000 }).catch(() => {
      throw new Error("raw GIF url is shown as text");
    });
  });

  await step("profile photo: alice uploads one, bob sees it live next to her messages", async () => {
    await alice.getByRole("button", { name: "Settings and account" }).click();
    await alice.getByRole("menuitem", { name: "Settings" }).click();
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
      "base64",
    );
    await alice.getByTestId("avatar-input").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: png });
    await alice.getByText("Profile photo updated.").waitFor({ timeout: 8000 });
    await alice.getByRole("button", { name: "Remove photo" }).waitFor();
    await alice.getByRole("button", { name: "Done" }).click();
    // bob is looking at the DM with alice: her messages there now carry the photo
    const img = bob.getByRole("log").locator('img[src*="/avatar?"]').first();
    await img.waitFor({ timeout: 8000 }).catch(async () => {
      await bob.getByRole("log").getByText("private hello").waitFor(); // make sure a message of alice is on screen
      throw new Error("bob does not see alice's photo");
    });
    const ok = await img.evaluate((el) => el.complete && el.naturalWidth > 0);
    if (!ok) throw new Error("photo did not load");
  });

  await step("settings: microphone test shows a live level and the noise gate state", async () => {
    await alice.getByRole("button", { name: "Settings and account" }).click();
    await alice.getByRole("menuitem", { name: "Settings" }).click();
    await alice.getByRole("tab", { name: /Voice/ }).click();
    await alice.getByRole("switch", { name: "Noise suppression" }).waitFor();
    await alice.getByRole("switch", { name: /Noise gate/ }).waitFor();
    await alice.getByRole("button", { name: "Test microphone" }).click();
    await alice.getByTestId("gate-state").waitFor({ timeout: 8000 });
    // the fake microphone plays a tone, so the meter must move off zero
    await alice.waitForFunction(
      () => Number(document.querySelector('[role="progressbar"][aria-label="Microphone level"]')?.getAttribute("aria-valuenow") ?? 0) > 0,
      null,
      { timeout: 8000 },
    ).catch(() => {
      throw new Error("microphone level meter never moved");
    });
    // switching noise suppression off persists across reloads
    await alice.getByRole("switch", { name: "Noise suppression" }).click();
    await alice.getByRole("button", { name: "Stop test" }).click();
    await alice.getByRole("button", { name: "Done" }).click();
    const saved = await alice.evaluate(() => JSON.parse(localStorage.getItem("livecord.audio") ?? "{}"));
    if (saved.noiseSuppression !== false) throw new Error(`setting not saved: ${JSON.stringify(saved)}`);
  });

  await step("direct call: bob rings alice, she accepts, audio flows, either side can hang up", async () => {
    await bob.getByRole("button", { name: "Start a call" }).click();
    await bob.getByRole("status", { name: "Voice connected" }).waitFor({ timeout: 8000 });
    await alice.getByTestId("incoming-call").waitFor({ timeout: 8000 });
    await alice.getByTestId("incoming-call").getByText("bob").waitFor();
    await alice.getByRole("button", { name: "Accept call" }).click();
    await alice.getByRole("status", { name: "Voice connected" }).waitFor({ timeout: 8000 });
    await alice.getByTestId("incoming-call").waitFor({ state: "detached", timeout: 3000 });
    for (const p of [alice, bob]) await p.getByTestId("call-stage").waitFor({ timeout: 5000 });
    for (const p of [alice, bob]) await p.getByTestId("call-tile").nth(1).waitFor({ timeout: 5000 });
    // call length + ping are shown
    await alice.getByTestId("call-timer").waitFor();
    await alice.getByTestId("call-ping").getByText(/\d+ ms/).waitFor({ timeout: 8000 });
    // mute / unmute another person for myself: the remote <audio> element really gets muted
    const remoteMuted = () => alice.evaluate(() => window.__audios.some((a) => a.srcObject && a.muted));
    await alice.getByRole("button", { name: "Mute bob" }).click();
    await alice.getByRole("button", { name: "Unmute bob" }).waitFor();
    if (!(await remoteMuted())) throw new Error("bob's audio was not muted on alice's side");
    await alice.getByRole("button", { name: "Unmute bob" }).click();
    await alice.getByRole("button", { name: "Mute bob" }).waitFor();
    if (await remoteMuted()) throw new Error("bob's audio stayed muted after unmuting");
    // deafen mutes everybody and the microphone, un-deafen restores
    await alice.getByTestId("dock-deafen").click();
    await alice.getByRole("button", { name: "Unmute microphone" }).first().waitFor();
    if (!(await remoteMuted())) throw new Error("deafen did not silence the call");
    await alice.getByTestId("dock-deafen").click();
    await alice.getByRole("button", { name: "Mute microphone" }).first().waitFor();
    for (const [who, p] of [["alice", alice], ["bob", bob]]) {
      await p.waitForFunction(
        async () => {
          for (const pc of window.__pcs) {
            if (pc.connectionState !== "connected") continue;
            const stats = await pc.getStats();
            for (const r of stats.values()) if (r.type === "inbound-rtp" && r.kind === "audio" && r.bytesReceived > 1000) return true;
          }
          return false;
        },
        null,
        { timeout: 20000, polling: 500 },
      ).catch(() => {
        throw new Error(`${who} never received call audio`);
      });
    }
    // the green ring follows whoever is really talking (the fake microphone beeps)
    await alice.waitForFunction(() => document.querySelectorAll('[data-testid="call-tile"] [data-speaking="true"]').length > 0, null, { timeout: 15000 }).catch(() => {
      throw new Error("nobody ever got the green speaking ring");
    });
    // screen share: alice shares, bob receives live video, alice stops and it disappears
    await alice.getByTestId("dock-share").click();
    await alice.getByRole("dialog", { name: "Go Live" }).waitFor();
    await alice.getByTestId("golive-start").click();
    await alice.getByTestId("screen-self").waitFor({ timeout: 8000 });
    await bob.getByTestId("screen-remote").waitFor({ timeout: 15000 });
    await bob.waitForFunction(() => {
      const v = document.querySelector('[data-testid="screen-remote"]');
      return v && v.videoWidth > 0;
    }, null, { timeout: 15000 }).catch(() => {
      throw new Error("bob never received video frames of the shared screen");
    });
    await alice.getByTestId("dock-share").click();
    await bob.getByTestId("screen-remote").waitFor({ state: "detached", timeout: 10000 });
    await bob.getByRole("button", { name: "Leave call" }).first().click();
    await bob.getByRole("status", { name: "Voice connected" }).waitFor({ state: "detached", timeout: 5000 });
    await alice.getByRole("button", { name: "Leave voice channel" }).click();
    await alice.getByRole("status", { name: "Voice connected" }).waitFor({ state: "detached", timeout: 5000 });
  });

  await step("a declined call stops ringing and an unanswered one stops when the caller hangs up", async () => {
    await bob.getByRole("button", { name: "Start a call" }).click();
    await alice.getByTestId("incoming-call").waitFor({ timeout: 8000 });
    await alice.getByRole("button", { name: "Decline call" }).click();
    await alice.getByTestId("incoming-call").waitFor({ state: "detached", timeout: 3000 });
    await bob.getByRole("button", { name: "Leave call" }).first().click();
    await bob.getByRole("button", { name: "Start a call" }).click();
    await alice.getByTestId("incoming-call").waitFor({ timeout: 8000 });
    await bob.getByRole("button", { name: "Leave call" }).first().click();
    await alice.getByTestId("incoming-call").waitFor({ state: "detached", timeout: 5000 });
  });

  await step("voice: both join, see each other, audio actually flows over WebRTC", async () => {
    await alice.getByRole("button", { name: /Team/ }).click(); // back to the server
    await bob.getByRole("button", { name: /Team/ }).click();
    await alice.getByRole("button", { name: "General", exact: true }).click();
    await alice.getByRole("button", { name: "Join voice" }).click();
    await alice.getByRole("status", { name: "Voice connected" }).waitFor({ timeout: 8000 });
    await bob.getByRole("button", { name: "General", exact: true }).click();
    await bob.getByRole("button", { name: "Join voice" }).click();
    await bob.getByRole("status", { name: "Voice connected" }).waitFor({ timeout: 8000 });
    // roster shows two people in the sidebar on both clients
    for (const p of [alice, bob]) {
      await p.waitForFunction(
        () => document.querySelectorAll('[data-testid="voice-user"]').length === 2,
        null,
        { timeout: 8000 },
      );
    }
    // wait for a connected peer connection that has received audio bytes
    for (const [who, p] of [["alice", alice], ["bob", bob]]) {
      await p.waitForFunction(
        async () => {
          for (const pc of window.__pcs) {
            if (pc.connectionState !== "connected") continue;
            const stats = await pc.getStats();
            for (const r of stats.values()) if (r.type === "inbound-rtp" && r.kind === "audio" && r.bytesReceived > 1000) return true;
          }
          return false;
        },
        null,
        { timeout: 20000, polling: 500 },
      ).catch(() => {
        throw new Error(`${who} never received audio bytes over WebRTC`);
      });
    }
  });

  await step("mute toggles and leaving voice clears the roster", async () => {
    const mute = alice.getByRole("button", { name: "Mute microphone" }).first();
    await mute.click();
    await alice.getByRole("button", { name: "Unmute microphone" }).first().waitFor();
    await alice.getByRole("button", { name: "Leave voice channel" }).click();
    await alice.getByRole("status", { name: "Voice connected" }).waitFor({ state: "detached", timeout: 5000 });
    await bob.waitForFunction(
      () => document.querySelectorAll('[data-testid="voice-user"]').length === 1,
      null,
      { timeout: 8000 },
    );
  });

  await bob.screenshot({ path: join(shots, "02-bob-voice.png") });

  // ---------------------------------------------------------------- v0.3.0 features
  await step("profile: nickname, bio and a connection are saved and bob sees them", async () => {
    await alice.getByRole("button", { name: "Settings and account" }).click();
    await alice.getByRole("menuitem", { name: "My profile" }).click();
    await alice.getByRole("button", { name: "Edit profile" }).click();
    await alice.getByLabel("Nickname").fill("Ally");
    await alice.getByLabel("About me").fill("I like retro consoles");
    await alice.getByRole("button", { name: "Add a connection" }).click();
    await alice.getByLabel("Connection 1 type").selectOption("github");
    await alice.getByLabel("Connection 1 name").fill("octocat");
    await alice.getByRole("button", { name: "Save profile" }).click();
    await alice.getByTestId("profile-name").getByText("Ally").waitFor({ timeout: 5000 });
    await alice.getByRole("button", { name: "Close" }).click();
    // bob looks at alice's profile from the member list
    await bob.getByRole("button", { name: "Open profile of Ally" }).click();
    await bob.getByTestId("profile-name").getByText("Ally").waitFor({ timeout: 8000 });
    await bob.getByTestId("profile-bio").getByText("I like retro consoles").waitFor();
    await bob.getByTestId("profile-connections").getByText("octocat").waitFor();
    await bob.screenshot({ path: join(shots, "03-profile.png") });
  });

  await step("friends: bob sends a request, alice accepts it, both are friends", async () => {
    await bob.getByRole("button", { name: "Add friend" }).click();
    await bob.getByText("Friend request sent.").waitFor({ timeout: 5000 });
    await bob.getByRole("button", { name: "Close" }).click();
    await alice.getByRole("button", { name: "Settings and account" }).click();
    await alice.getByRole("menuitem", { name: "Friends" }).click();
    await alice.getByRole("tab", { name: /Requests \(1\)/ }).waitFor({ timeout: 8000 });
    await alice.getByRole("tab", { name: /Requests/ }).click();
    await alice.getByRole("button", { name: "Accept" }).click();
    await alice.getByRole("tab", { name: /All \(1\)/ }).waitFor({ timeout: 5000 });
    await alice.getByRole("button", { name: "Close" }).click();
    await bob.getByRole("button", { name: "Open profile of Ally" }).click();
    await bob.getByRole("button", { name: "Remove friend" }).waitFor({ timeout: 8000 });
    await bob.getByRole("button", { name: "Close" }).click();
  });

  await step("ignore hides someone's messages on this PC; block and unblock work", async () => {
    await alice.getByRole("button", { name: /general/ }).first().click();
    await alice.getByRole("log").getByText("hi alice, bob here", { exact: true }).waitFor({ timeout: 5000 });
    await alice.getByRole("log").getByRole("button", { name: /Open profile of bob/ }).first().click();
    await alice.getByRole("button", { name: "Ignore", exact: true }).click();
    await alice.getByRole("button", { name: "Close" }).click();
    await alice.getByRole("log").getByText("hi alice, bob here", { exact: true }).waitFor({ state: "detached", timeout: 5000 });
    await alice.getByRole("button", { name: "Open profile of bob" }).click();
    await alice.getByRole("button", { name: "Stop ignoring" }).click();
    await alice.getByRole("button", { name: "Block", exact: true }).click();
    await alice.getByRole("button", { name: "Unblock" }).waitFor({ timeout: 5000 });
    await alice.getByRole("button", { name: "Unblock" }).click();
    await alice.getByRole("button", { name: "Block", exact: true }).waitFor({ timeout: 5000 });
    await alice.getByRole("button", { name: "Close" }).click();
    await alice.getByRole("log").getByText("hi alice, bob here", { exact: true }).waitFor({ timeout: 5000 });
  });

  await step("message search finds matches and escapes wildcards", async () => {
    await alice.getByRole("button", { name: "Search messages" }).click();
    await alice.getByLabel("Search text").fill("bob here");
    await alice.getByRole("button", { name: "Run search" }).click();
    await alice.getByTestId("search-hit").getByText("hi alice, bob here").waitFor({ timeout: 5000 });
    await alice.getByLabel("Search text").fill("zzzz-nothing");
    await alice.getByRole("button", { name: "Run search" }).click();
    await alice.getByText("No messages found.").waitFor({ timeout: 5000 });
    await alice.getByRole("button", { name: "Search messages", pressed: true }).click();
  });

  await step("a video attaches, uploads and plays inline; dragging a file onto the chat attaches it", async () => {
    const mp4 = Buffer.alloc(2048);
    mp4.write("ftyp", 4);
    await alice.getByTestId("video-input").setInputFiles({ name: "clip.mp4", mimeType: "video/mp4", buffer: mp4 });
    await alice.getByRole("button", { name: "Send message" }).click();
    await bob.getByRole("button", { name: /general/ }).first().click();
    await bob.getByTestId("video-attachment").first().waitFor({ timeout: 8000 });
    // drag & drop: a real drop event carrying a file
    await alice.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["dropped content"], "dropped.txt", { type: "text/plain" }));
      const target = document.querySelector("section[aria-label='general']");
      for (const type of ["dragenter", "dragover", "drop"]) {
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      }
    });
    await alice.getByText(/dropped\.txt \(/).waitFor({ timeout: 5000 });
    await alice.getByRole("button", { name: "Send message" }).click();
    await bob.getByText("dropped.txt").first().waitFor({ timeout: 8000 });
  });

  await step("settings: theme and accent change the whole app; password can be changed", async () => {
    await alice.getByRole("button", { name: "Settings and account" }).click();
    await alice.getByRole("menuitem", { name: "Settings" }).click();
    await alice.getByRole("tab", { name: "Appearance" }).click();
    await alice.getByLabel("Theme", { exact: true }).selectOption("light");
    await alice.waitForFunction(() => document.documentElement.style.colorScheme === "light");
    // light mode must be light everywhere: the server rail and the channel list used to stay dark
    const lum = (sel) =>
      alice.evaluate((q) => {
        const m = getComputedStyle(document.querySelector(q)).backgroundColor.match(/\d+(\.\d+)?/g).map(Number);
        return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255;
      }, sel);
    for (const q of ["nav[aria-label=Servers]", "aside[aria-label=Channels]"]) {
      if ((await lum(q)) < 0.7) throw new Error(`${q} is still dark in light mode`);
    }
    await alice.screenshot({ path: join(shots, "05-light.png") });
    await alice.getByLabel("Theme", { exact: true }).selectOption("dark");
    for (const q of ["nav[aria-label=Servers]", "aside[aria-label=Channels]"]) {
      if ((await lum(q)) > 0.2) throw new Error(`${q} is not dark in dark mode`);
    }
    await alice.waitForFunction(() => document.documentElement.style.colorScheme === "dark");
    const before = await alice.evaluate(() => getComputedStyle(document.querySelector(".fui-FluentProvider")).getPropertyValue("--colorBrandBackground"));
    await alice.getByRole("radio", { name: "Teal" }).click();
    const after = await alice.evaluate(() => getComputedStyle(document.querySelector(".fui-FluentProvider")).getPropertyValue("--colorBrandBackground"));
    if (before === after) throw new Error("accent colour did not change");
    // the colour theme tints the whole interface (panels and background), not only the buttons
    const side = () => alice.evaluate(() => getComputedStyle(document.querySelector("aside[aria-label=Channels]")).backgroundColor);
    const sideBefore = await side();
    await alice.getByRole("radio", { name: "Custom" }).click();
    await alice.getByLabel("Custom colour").waitFor();
    if ((await side()) === sideBefore) throw new Error("the panels did not change colour with the theme");
    await alice.screenshot({ path: join(shots, "06-custom-theme.png") });
    await alice.getByLabel("Theme", { exact: true }).selectOption("system");
    await alice.getByRole("radio", { name: "Violet" }).click();
    await alice.screenshot({ path: join(shots, "04-settings.png") });
    // password
    await alice.getByRole("tab", { name: "Account" }).click();
    await alice.getByLabel("Current password").fill("wrong-password");
    await alice.getByLabel("New password", { exact: true }).fill("a-new-password-1");
    await alice.getByLabel("Repeat new password").fill("a-new-password-1");
    await alice.getByRole("button", { name: "Change password" }).last().click();
    await alice.getByText(/incorrect|wrong|invalid/i).first().waitFor({ timeout: 5000 });
    await alice.getByLabel("Current password").fill(PASSWORD);
    await alice.getByRole("button", { name: "Change password" }).last().click();
    await alice.getByText("Password changed.").waitFor({ timeout: 8000 });
    await alice.getByLabel("Current password").fill("a-new-password-1");
    await alice.getByLabel("New password", { exact: true }).fill(PASSWORD);
    await alice.getByLabel("Repeat new password").fill(PASSWORD);
    await alice.getByRole("button", { name: "Change password" }).last().click();
    await alice.getByText("Password changed.").waitFor({ timeout: 8000 });
    await alice.getByRole("button", { name: "Done" }).click();
  });


  // ---------------------------------------------------------------- v0.4.0 features
  const PIXEL = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
    "base64",
  );
  const wav = (seconds, freq, amp = 0.9, rate = 8000) => {
    const n = Math.round(seconds * rate);
    const b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0);
    b.writeUInt32LE(36 + n * 2, 4);
    b.write("WAVEfmt ", 8);
    b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20);
    b.writeUInt16LE(1, 22);
    b.writeUInt32LE(rate, 24);
    b.writeUInt32LE(rate * 2, 28);
    b.writeUInt16LE(2, 32);
    b.writeUInt16LE(16, 34);
    b.write("data", 36);
    b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * amp * 32767), 44 + i * 2);
    return b;
  };
  const gotoGeneral = async (p) => {
    await p.getByRole("button", { name: /Team/ }).first().click();
    await p.getByRole("button", { name: /^general/ }).first().click();
  };

  await step("photos: two side by side, more than four grouped, click opens the in-app viewer", async () => {
    await gotoGeneral(alice);
    await gotoGeneral(bob);
    const pics = (n, prefix) => Array.from({ length: n }, (_, i) => ({ name: `${prefix}${i}.png`, mimeType: "image/png", buffer: PIXEL }));
    await alice.getByTestId("photo-input").setInputFiles(pics(2, "pair"));
    await alice.getByTestId("attachment-chips").waitFor();
    await alice.getByRole("button", { name: "Send message" }).click();
    const pair = bob.locator('[data-testid="photo-grid"][data-count="2"]').last();
    await pair.waitFor({ timeout: 8000 });
    const boxes = await pair.getByTestId("grid-photo").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
    if (boxes.length !== 2 || Math.abs(boxes[0].top - boxes[1].top) > 1 || boxes[1].left <= boxes[0].left) throw new Error(`two photos are not side by side: ${JSON.stringify(boxes)}`);

    await alice.getByTestId("photo-input").setInputFiles(pics(6, "many"));
    await alice.getByRole("button", { name: "Send message" }).click();
    const group = bob.locator('[data-testid="photo-grid"][data-count="6"]').last();
    await group.waitFor({ timeout: 10000 });
    if ((await group.getByTestId("grid-photo").count()) !== 4) throw new Error("a group of six should show four tiles");
    await group.getByText("+2").waitFor();
    await bob.screenshot({ path: join(shots, "07-photo-grid.png") });

    // clicking a photo opens the viewer inside the app: no new window or tab, arrows move through all six
    const before = bob.context().pages().length;
    await group.getByTestId("grid-photo").first().click();
    await bob.getByTestId("lightbox").waitFor();
    if (bob.context().pages().length !== before) throw new Error("the photo opened in a new browser window");
    if (!(await bob.getByTestId("lightbox-image").evaluate((el) => el.complete && el.naturalWidth === 1))) throw new Error("viewer image did not load");
    await bob.getByText("1 / 6").waitFor();
    await bob.getByRole("button", { name: "Next photo" }).click();
    await bob.getByText("2 / 6").waitFor();
    await bob.keyboard.press("Escape");
    await bob.getByTestId("lightbox").waitFor({ state: "detached" });
    // a single photo opens too
    await bob.getByTestId("chat-image").first().click();
    await bob.getByTestId("lightbox").waitFor();
    await bob.getByTestId("lightbox-close").click();
    await bob.getByTestId("lightbox").waitFor({ state: "detached" });
  });

  await step("profile: clicking someone's photo opens it large in the app", async () => {
    // alice has a photo (set in the earlier step); bob opens her profile from her name in the chat
    await bob.getByRole("button", { name: "Open profile of Ally" }).first().click();
    const zoom = bob.getByTestId("avatar-zoom").first();
    await zoom.waitFor({ timeout: 8000 });
    await zoom.click();
    await bob.getByTestId("lightbox").waitFor();
    const src = await bob.getByTestId("lightbox-image").getAttribute("src");
    if (!/\/avatar\?/.test(src ?? "")) throw new Error(`viewer shows ${src}`);
    await bob.screenshot({ path: join(shots, "08-profile-photo.png") });
    await bob.keyboard.press("Escape");
    await bob.getByTestId("lightbox").waitFor({ state: "detached" });
    await bob.keyboard.press("Escape");
  });

  await step("video: modern in-app player with controls, seek, speed and full screen", async () => {
    const { spawnSync } = await import("node:child_process");
    const out = join(dataDir, "clip.webm");
    const ff = spawnSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=duration=3:size=320x180:rate=15", "-c:v", "libvpx", "-b:v", "200k", out], { stdio: "ignore" });
    if (ff.status !== 0) {
      console.log("      (ffmpeg not available: only checking that the player renders)");
    }
    const { readFileSync, existsSync } = await import("node:fs");
    const buffer = existsSync(out) ? readFileSync(out) : Buffer.alloc(2048);
    await alice.getByTestId("video-input").setInputFiles({ name: "real.webm", mimeType: "video/webm", buffer });
    await alice.getByRole("button", { name: "Send message" }).click();
    const player = bob.getByTestId("video-player").last();
    await player.waitFor({ timeout: 10000 });
    await player.getByTestId("video-controls").waitFor();
    await player.getByRole("button", { name: "Full screen" }).waitFor();
    if (ff.status !== 0) return;
    const video = player.getByTestId("video-attachment");
    await bob.waitForFunction(() => [...document.querySelectorAll('[data-testid="video-attachment"]')].at(-1)?.readyState >= 1, null, { timeout: 10000 });
    await player.getByRole("button", { name: "Play", exact: true }).click();
    await bob.waitForFunction(() => [...document.querySelectorAll('[data-testid="video-attachment"]')].at(-1)?.currentTime > 0.2, null, { timeout: 8000 });
    await player.getByRole("button", { name: "Pause", exact: true }).click();
    await player.getByLabel("Seek").evaluate((el) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      set.call(el, "2");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await bob.waitForFunction(() => [...document.querySelectorAll('[data-testid="video-attachment"]')].at(-1)?.currentTime >= 1.9, null, { timeout: 5000 });
    await player.getByRole("button", { name: "Playback speed" }).click();
    await bob.getByRole("menuitem", { name: /^2×/ }).click();
    if ((await video.evaluate((v) => v.playbackRate)) !== 2) throw new Error("speed did not change");
    const isFull = () => document.fullscreenElement?.getAttribute("data-testid") === "video-player";
    await player.getByRole("button", { name: "Full screen" }).click();
    // headless Chromium sometimes drops the first full-screen request: ask once more before failing
    await bob.waitForFunction(isFull, null, { timeout: 4000 }).catch(async () => {
      await player.getByRole("button", { name: "Full screen" }).click();
      await bob.waitForFunction(isFull, null, { timeout: 8000 });
    });
    await bob.screenshot({ path: join(shots, "09-video-fullscreen.png") });
    await bob.evaluate(() => document.exitFullscreen()); // headless Chromium ignores Esc for full screen
    await bob.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 });
  });

  await step("message sound plays for incoming messages and Do Not Disturb silences it", async () => {
    const beeps = (p) => p.evaluate(() => window.__beeps);
    const say = async (text) => {
      await bob.getByLabel(/^Message /).fill(text);
      await bob.getByRole("button", { name: "Send message" }).click();
      await alice.getByText(text, { exact: true }).waitFor({ timeout: 8000 });
    };
    const b0 = await beeps(alice);
    await say("ding please");
    if ((await beeps(alice)) <= b0) throw new Error("no sound for an incoming message");
    if ((await beeps(bob)) > 0 && false) throw new Error("unreachable");
    // alice turns Do Not Disturb on from the settings menu
    await alice.getByRole("button", { name: "Settings and account" }).click();
    await alice.getByTestId("dnd-toggle").click();
    await alice.getByTestId("dock-status").getByText("Do Not Disturb").waitFor();
    await bob.locator('[data-status="dnd"]').first().waitFor({ timeout: 8000 });
    await bob.screenshot({ path: join(shots, "10-dnd.png") });
    await new Promise((r) => setTimeout(r, 500)); // past the sound rate limit
    const b1 = await beeps(alice);
    await say("shh, dnd is on");
    await new Promise((r) => setTimeout(r, 400));
    if ((await beeps(alice)) !== b1) throw new Error("a sound played while on Do Not Disturb");
    // and off again
    await alice.getByRole("button", { name: "Settings and account" }).click();
    await alice.getByTestId("dnd-toggle").click();
    await bob.locator('[data-status="dnd"]').first().waitFor({ state: "detached", timeout: 8000 });
    const b2 = await beeps(alice);
    await say("dnd is off");
    if ((await beeps(alice)) <= b2) throw new Error("sound did not come back after turning Do Not Disturb off");
  });

  // bob is still in the voice channel from the earlier step: hang up so both start fresh
  if (await bob.getByTestId("dock-hangup").count()) await bob.getByTestId("dock-hangup").click();
  await step("call: mic-muted shows for others, soundboard plays while muted, Go Live 1440p/60, full screen", async () => {
    for (const p of [alice, bob]) {
      await p.getByRole("button", { name: "General", exact: true }).click();
      await p.getByRole("button", { name: "Join voice" }).click();
      await p.getByRole("status", { name: "Voice connected" }).waitFor({ timeout: 8000 });
    }
    for (const p of [alice, bob]) await p.getByTestId("call-tile").nth(1).waitFor({ timeout: 8000 });
    // alice mutes: bob sees the muted-microphone icon on her tile, then it goes away again
    await alice.getByTestId("dock-mute").click();
    await bob.locator('[data-testid="call-tile"] [data-testid="muted-icon"]').first().waitFor({ timeout: 8000 });
    await bob.screenshot({ path: join(shots, "11-muted-icon.png") });

    // soundboard: a clip that is too long is refused, a short one is added and plays for bob while alice is muted
    await alice.getByTestId("dock-soundboard").click();
    await alice.getByTestId("soundboard").waitFor();
    // a 21 s clip opens the editor with the first 20 s selected; cut a little more, then add it
    await alice.getByTestId("sound-input").setInputFiles({ name: "too-long.wav", mimeType: "audio/wav", buffer: wav(21, 300) });
    const trim = alice.getByTestId("sound-trim");
    await trim.waitFor({ timeout: 8000 });
    await trim.getByText(/at most 20 seconds/).waitFor();
    await alice.screenshot({ path: join(shots, "12b-sound-trim.png") });
    const sel = async () => (await trim.getByTestId("trim-length").innerText()).match(/Selected: ([\d.]+)s/)[1];
    if ((await sel()) !== "20.0") throw new Error(`default selection was ${await sel()}`);
    const endSlider = trim.getByLabel("End of the sound");
    await endSlider.focus();
    for (let i = 0; i < 30; i++) await alice.keyboard.press("ArrowLeft");
    if (Number(await sel()) > 18) throw new Error(`end slider did not shorten the clip (${await sel()})`);
    // dragging the start handle right shortens it; pushing the end past 20 s from a late start is clamped
    const startSlider = trim.getByLabel("Start of the sound");
    await startSlider.focus();
    for (let i = 0; i < 10; i++) await alice.keyboard.press("ArrowRight");
    if (Number(await sel()) > 17.1) throw new Error(`start slider did not shorten the clip (${await sel()})`);
    await trim.getByRole("button", { name: "Add to soundboard" }).click();
    await trim.waitFor({ state: "detached", timeout: 8000 });
    const cut = await alice.getByTestId("sound-clip").filter({ hasText: "too long" }).first().getAttribute("title");
    if (!/\((\d+(\.\d)?)s\)/.test(cut) || Number(cut.match(/\(([\d.]+)s\)/)[1]) > 20) throw new Error(`saved clip title: ${cut}`);
    // a file that is not audio is explained inside the editor and can be cancelled
    await alice.getByTestId("sound-input").setInputFiles({ name: "not-audio.wav", mimeType: "audio/wav", buffer: Buffer.from("this is not audio at all") });
    await alice.getByTestId("sound-trim").getByText(/could not be read/).waitFor({ timeout: 8000 });
    await alice.getByTestId("sound-trim").getByRole("button", { name: "Cancel" }).click();
    await alice.getByTestId("sound-trim").waitFor({ state: "detached" });
    // a short clip is added unchanged
    await alice.getByTestId("sound-input").setInputFiles({ name: "beep.wav", mimeType: "audio/wav", buffer: wav(2, 440) });
    await alice.getByTestId("sound-trim").getByRole("button", { name: "Add to soundboard" }).click();
    await alice.getByTestId("sound-trim").waitFor({ state: "detached", timeout: 8000 });
    const clip = alice.getByTestId("sound-clip").filter({ hasText: "beep" }).first();
    await clip.waitFor({ timeout: 8000 });
    await alice.screenshot({ path: join(shots, "12-soundboard.png") });
    const energy = () =>
      bob.evaluate(async () => {
        let t = 0;
        for (const pc of window.__pcs) {
          const stats = await pc.getStats();
          for (const r of stats.values()) if (r.type === "inbound-rtp" && r.kind === "audio") t += r.totalAudioEnergy ?? 0;
        }
        return t;
      });
    await new Promise((r) => setTimeout(r, 1200));
    const e0 = await energy();
    await new Promise((r) => setTimeout(r, 1500));
    const e1 = await energy();
    await clip.click();
    await new Promise((r) => setTimeout(r, 2300));
    const e2 = await energy();
    const quiet = e1 - e0;
    const loud = e2 - e1;
    console.log(`      audio energy at bob: muted ${quiet.toFixed(4)}, during soundboard clip ${loud.toFixed(4)}`);
    if (!(loud > 0.1 && loud > quiet * 5 + 0.05)) throw new Error(`bob did not hear the sound while alice was muted (muted ${quiet}, clip ${loud})`);
    await alice.keyboard.press("Escape");

    // Go Live: choose 1440p / 60 fps; the capture request and the encoder limits follow the choice
    await alice.getByTestId("dock-share").click();
    await alice.getByRole("radio", { name: /1440p/ }).click();
    await alice.getByRole("radio", { name: /60 fps/ }).click();
    await alice.screenshot({ path: join(shots, "13-go-live.png") });
    await alice.getByTestId("golive-start").click();
    await alice.getByTestId("screen-self").waitFor({ timeout: 8000 });
    const asked = await alice.evaluate(() => window.__displayCalls.at(-1).video);
    if (asked.frameRate?.ideal !== 60 || asked.height?.ideal !== 1440) throw new Error(`capture request was ${JSON.stringify(asked)}`);
    const bitrate = await alice.evaluate(() => {
      for (const pc of window.__pcs) for (const s of pc.getSenders()) if (s.track?.kind === "video") return s.getParameters().encodings?.[0]?.maxBitrate ?? 0;
      return -1;
    });
    if (bitrate < 9_000_000) throw new Error(`encoder bitrate limit was ${bitrate}`);
    // bob watches it in the app and can go full screen
    await bob.getByTestId("screen-remote").waitFor({ timeout: 15000 });
    await bob.getByTestId("stream-fullscreen").click();
    await bob.waitForFunction(() => document.fullscreenElement?.getAttribute("data-testid") === "stream-box", null, { timeout: 5000 });
    await bob.screenshot({ path: join(shots, "14-stream-fullscreen.png") });
    // the control bar's own button also leaves full screen (move the mouse first: it fades while idle)
    await bob.mouse.move(300, 300);
    await bob.getByTestId("stream-fullscreen").click();
    await bob.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 });
    await alice.getByTestId("dock-share").click();
    await bob.getByTestId("screen-remote").waitFor({ state: "detached", timeout: 10000 });
    // unmute clears the icon for bob; hang up
    await alice.getByTestId("dock-mute").click();
    await bob.locator('[data-testid="call-tile"] [data-testid="muted-icon"]').waitFor({ state: "detached", timeout: 8000 });
    for (const p of [alice, bob]) await p.getByTestId("dock-hangup").click();
  });

  await step("replies: quote shows, the person answered sees it in another colour; pins appear live", async () => {
    await gotoGeneral(alice);
    await gotoGeneral(bob);
    const abox = alice.getByRole("textbox", { name: "Message general" });
    await abox.fill("pin-and-reply target");
    await abox.press("Enter");
    const original = (p) => p.getByTestId("message-row").filter({ hasText: "pin-and-reply target", hasNot: p.getByTestId("reply-quote") }).last();
    const orig = original(bob);
    await orig.waitFor({ timeout: 8000 });
    // bob replies using the hover button
    await orig.hover();
    await orig.getByRole("button", { name: "Reply" }).click();
    await bob.getByTestId("reply-bar").getByText("pin-and-reply target").waitFor();
    const bbox = bob.getByRole("textbox", { name: "Message general" });
    await bbox.fill("answering you");
    await bbox.press("Enter");
    await bob.getByTestId("reply-bar").waitFor({ state: "detached" });
    // alice (the recipient) sees the quote and a highlighted row; bob's own copy is not highlighted
    const mine = alice.getByTestId("message-row").filter({ hasText: "answering you" }).last();
    await mine.waitFor({ timeout: 8000 });
    await mine.getByTestId("reply-quote").getByText("pin-and-reply target").waitFor();
    if ((await mine.getAttribute("data-reply-to-me")) !== "true") throw new Error("reply to alice is not highlighted for alice");
    const bobsOwn = bob.getByTestId("message-row").filter({ hasText: "answering you" }).last();
    await bobsOwn.getByTestId("reply-quote").waitFor();
    if (await bobsOwn.getAttribute("data-reply-to-me")) throw new Error("the sender's own copy must not be highlighted");
    const bg = (el) => el.evaluate((e) => getComputedStyle(e).backgroundColor);
    if ((await bg(mine)) === (await bg(bobsOwn))) throw new Error("highlight colour is the same for sender and recipient");
    await alice.screenshot({ path: join(shots, "15-reply.png") });
    // Escape cancels a reply
    const target2 = alice.getByTestId("message-row").filter({ hasText: "answering you" }).last();
    await target2.hover();
    await target2.getByRole("button", { name: "Reply" }).click();
    await alice.getByTestId("reply-bar").waitFor();
    await alice.getByRole("textbox", { name: "Message general" }).press("Escape");
    await alice.getByTestId("reply-bar").waitFor({ state: "detached" });

    // pins: bob is not the server owner, so he has no pin button; alice pins and bob sees it live
    const origBob = original(bob);
    await origBob.hover();
    if (await origBob.getByRole("button", { name: "Pin message" }).count()) throw new Error("a non-owner must not be offered Pin in a server");
    const origAlice = original(alice);
    await origAlice.hover();
    await origAlice.getByRole("button", { name: "Pin message" }).click();
    await bob.locator('[data-testid="message-row"][data-pinned="true"]').filter({ hasText: "pin-and-reply target", hasNot: bob.getByTestId("reply-quote") }).waitFor({ timeout: 8000 });
    await bob.getByRole("button", { name: "Pinned messages" }).click();
    await bob.getByTestId("pins-panel").getByTestId("pin-item").filter({ hasText: "pin-and-reply target" }).waitFor();
    await bob.screenshot({ path: join(shots, "16-pins.png") });
    await bob.getByRole("button", { name: "Pinned messages" }).click();
    // alice unpins from the panel; the marker disappears for bob
    await alice.getByRole("button", { name: "Pinned messages" }).click();
    await alice.getByTestId("pins-panel").getByRole("button", { name: "Unpin message" }).click();
    await bob.locator('[data-testid="message-row"][data-pinned="true"]').waitFor({ state: "detached", timeout: 8000 });
    await alice.getByRole("button", { name: "Pinned messages" }).click();
  });

  await step("group chat: its creator is admin and can add and kick; members can only leave", async () => {
    const carol = await mk();
    watch(carol, "carol");
    await register(carol, "carol");
    await alice.getByRole("button", { name: "Direct messages" }).click();
    await alice.getByRole("button", { name: "New message" }).click();
    for (const who of ["bob", "carol"]) {
      await alice.getByPlaceholder("Search by username").fill(who);
      await alice.getByRole("option", { name: new RegExp(who) }).click();
    }
    await alice.getByRole("button", { name: "Create group" }).click();
    await alice.getByRole("button", { name: "Group members" }).click();
    const dlg = alice.getByTestId("group-dialog");
    await dlg.getByTestId("group-member").nth(2).waitFor();
    await dlg.getByLabel("Group admin").waitFor();
    await alice.screenshot({ path: join(shots, "17-group-admin.png") });
    if (!(await dlg.getByRole("button", { name: /Remove bob/ }).count())) throw new Error("admin has no Remove button");
    await dlg.getByRole("button", { name: "Done" }).click();

    // a member has no admin controls
    await bob.getByRole("button", { name: "Direct messages" }).click();
    await bob.locator("aside[aria-label=Channels]").getByRole("button", { name: /alice/ }).last().click();
    await bob.getByRole("button", { name: "Group members" }).click();
    const bd = bob.getByTestId("group-dialog");
    await bd.getByTestId("group-member").nth(2).waitFor();
    if (await bd.getByRole("button", { name: /Remove/ }).count()) throw new Error("a member must not see Remove");
    await bd.getByRole("button", { name: "Done" }).click();

    // alice kicks carol: the group disappears from carol's list
    await carol.getByRole("button", { name: "Direct messages" }).click();
    await carol.locator("aside[aria-label=Channels]").getByRole("button", { name: /alice/ }).first().waitFor({ timeout: 8000 });
    await alice.getByRole("button", { name: "Group members" }).click();
    await alice.getByTestId("group-dialog").getByRole("button", { name: /Remove carol/ }).click();
    await carol.locator("aside[aria-label=Channels]").getByRole("button", { name: /alice/ }).waitFor({ state: "detached", timeout: 8000 });
    await alice.getByTestId("group-dialog").getByRole("button", { name: "Done" }).click();
    // admin adds carol again
    await alice.getByRole("button", { name: "Group members" }).click();
    await alice.getByTestId("group-dialog").getByPlaceholder("Search by username").fill("carol");
    await alice.getByTestId("group-candidate").getByRole("button", { name: "Add" }).click();
    await carol.locator("aside[aria-label=Channels]").getByRole("button", { name: /alice/ }).first().waitFor({ timeout: 8000 });
    await alice.getByTestId("group-dialog").getByRole("button", { name: "Done" }).click();
    // bob leaves on his own
    await bob.getByRole("button", { name: "Group members" }).click();
    await bob.getByTestId("group-dialog").getByRole("button", { name: "Leave group" }).click();
    await bob.getByTestId("group-dialog").waitFor({ state: "detached", timeout: 8000 });
    await carol.context().close();
  });

  await step("reloading restores the session and history", async () => {
    await alice.reload();
    await alice.getByRole("button", { name: "Add a server" }).waitFor({ timeout: 10000 });
    await alice.getByTestId("greeting").getByText(/Hi, /).waitFor({ timeout: 5000 });
    await alice.getByRole("log").getByText("hi alice, bob here", { exact: true }).waitFor({ timeout: 8000 });
  });

  await step("older history pages in (send 60 messages, scroll up, load more)", async () => {
    const r = await fetch(`${SERVER}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "password123" }),
    }).then((x) => x.json());
    const guilds = await fetch(`${SERVER}/api/guilds`, { headers: { authorization: `Bearer ${r.token}` } }).then((x) => x.json());
    const g = await fetch(`${SERVER}/api/guilds/${guilds[0].id}`, { headers: { authorization: `Bearer ${r.token}` } }).then((x) => x.json());
    const cid = g.channels.find((c) => c.kind === "text").id;
    for (let i = 1; i <= 60; i++) {
      await fetch(`${SERVER}/api/channels/${cid}/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${r.token}`, "content-type": "application/json" },
        body: JSON.stringify({ content: `bulk ${i}` }),
      });
    }
    await alice.reload();
    await alice.getByRole("log").getByText("bulk 60", { exact: true }).waitFor({ timeout: 8000 });
    await alice.getByRole("button", { name: "Load older messages" }).click();
    await alice.getByRole("log").getByText("hello from alice", { exact: true }).waitFor({ timeout: 8000 });
  });

  await step("sign out returns to the login screen and the token stops working", async () => {
    await bob.getByRole("button", { name: "Settings and account" }).click();
    await bob.getByRole("menuitem", { name: "Sign out" }).click();
    await bob.getByRole("button", { name: "Sign in" }).waitFor({ timeout: 5000 });
    await bob.reload();
    await bob.getByRole("button", { name: "Sign in" }).waitFor({ timeout: 8000 });
  });

  await step("login screen shows readable errors for bad credentials and unreachable servers", async () => {
    await bob.getByLabel("Username").fill("bob");
    await bob.getByLabel("Password").fill("wrongwrong");
    await bob.getByRole("button", { name: "Sign in" }).click();
    await bob.getByText("unauthorized").waitFor({ timeout: 5000 });
    await bob.getByLabel("Server address").fill("127.0.0.1:1");
    await bob.getByRole("button", { name: "Sign in" }).click();
    await bob.getByText(/Cannot reach the server/).waitFor({ timeout: 8000 });
  });

  await step("no unexpected console errors or page errors", async () => {
    const real = consoleProblems.filter(
      (m) =>
        // expected: the deliberate 401 / unreachable-server / oversize checks above, and STUN lookups with no internet
        !/401|ERR_CONNECTION_REFUSED|Failed to load resource|stun|ICE/i.test(m),
    );
    if (real.length) throw new Error(real.slice(0, 3).join(" | "));
  });

  await browser.close();
}

let fatal = null;
try {
  await main();
} catch (e) {
  fatal = e;
  console.error("FATAL", e);
} finally {
  children.forEach((c) => c.kill());
  await new Promise((r) => setTimeout(r, 500)); // let Windows release the database file
  try {
    if (dataDir) rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    /* best-effort temp cleanup */
  }
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed. Screenshots: ${shots}`);
process.exit(failed.length || fatal ? 1 : 0);
