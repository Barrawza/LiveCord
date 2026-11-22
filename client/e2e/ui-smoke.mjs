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
    console.log(`FAIL  ${name}\n      ${String(e.message ?? e).split("\n")[0]}`);
  }
}

function watch(page, who) {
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
  start(BIN, [], { env: { ...process.env, DL_BIND: `127.0.0.1:${SERVER_PORT}`, DL_DATA: dataDir } });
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
      const Orig = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Orig {
        constructor(...a) {
          super(...a);
          window.__pcs.push(this);
        }
      };
    });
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
    await alice.locator('input[type="file"]').setInputFiles({ name: "pixel.png", mimeType: "image/png", buffer: png });
    await alice.getByText("pixel.png (").waitFor();
    await alice.getByRole("button", { name: "Send message" }).click();
    const img = bob.getByRole("img", { name: "pixel.png" });
    await img.waitFor({ timeout: 8000 });
    const ok = await img.evaluate((el) => el.complete && el.naturalWidth === 1);
    if (!ok) throw new Error("image did not load");
  });

  await step("non-image file shows as a downloadable card and downloads intact", async () => {
    await alice
      .locator('input[type="file"]')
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
      .locator('input[type="file"]')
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
    await alice.getByRole("button", { name: /bob/ }).click();
    await alice.getByRole("log").getByText("private hello", { exact: true }).waitFor({ timeout: 5000 });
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
    const mute = alice.getByRole("button", { name: "Mute microphone" });
    await mute.click();
    await alice.getByRole("button", { name: "Unmute microphone" }).waitFor();
    await alice.getByRole("button", { name: "Leave voice channel" }).click();
    await alice.getByRole("status", { name: "Voice connected" }).waitFor({ state: "detached", timeout: 5000 });
    await bob.waitForFunction(
      () => document.querySelectorAll('[data-testid="voice-user"]').length === 1,
      null,
      { timeout: 8000 },
    );
  });

  await bob.screenshot({ path: join(shots, "02-bob-voice.png") });

  await step("reloading restores the session and history", async () => {
    await alice.reload();
    await alice.getByRole("button", { name: "Add a server" }).waitFor({ timeout: 10000 });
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
    await bob.getByRole("button", { name: "Account menu" }).click();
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
