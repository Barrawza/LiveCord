// End-to-end: real server binary + two Store instances talking over real HTTP/WebSocket.
// Build the server first: (cd ../server && cargo build)
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Api, ApiError } from "./api";
import { Store } from "./store";
import type { VoiceDeps, VoiceLike } from "./voice";

const EXE = process.platform === "win32" ? ".exe" : "";
const BIN = fileURLToPath(new URL(`../../../server/target/debug/discord-lite-server${EXE}`, import.meta.url));
let proc: ChildProcess;
let dataDir: string;
let base: string;

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor<T>(fn: () => T | false | undefined | null, what: string, ms = 6000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > ms) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    raw: m,
  };
}

class FakeVoice implements VoiceLike {
  states: Array<[number, number[]]> = [];
  signals: Array<[number, unknown]> = [];
  muted = false;
  left = false;
  disposed = false;
  constructor(public deps: VoiceDeps) {}
  async join(channelId: number) {
    this.deps.send({ t: "voice_join", channel_id: channelId });
  }
  leave() {
    this.left = true;
    this.deps.send({ t: "voice_leave" });
  }
  dispose() {
    this.disposed = true;
  }
  setMuted(m: boolean) {
    this.muted = m;
  }
  handleState(c: number, u: number[]) {
    this.states.push([c, u]);
  }
  async handleSignal(from: number, data: unknown) {
    this.signals.push([from, data]);
  }
}

beforeAll(async () => {
  if (!existsSync(BIN)) throw new Error(`server binary not found at ${BIN}; run "cargo build" in ../server first`);
  const port = await freePort();
  base = `127.0.0.1:${port}`;
  dataDir = mkdtempSync(join(tmpdir(), "dl-e2e-"));
  proc = spawn(BIN, [], { env: { ...process.env, DL_BIND: base, DL_DATA: dataDir }, stdio: "ignore" });
  await waitFor(async () => false, "noop", 0).catch(() => undefined);
  const start = Date.now();
  for (;;) {
    try {
      if ((await fetch(`http://${base}/api/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() - start > 10000) throw new Error("server did not start");
    await new Promise((r) => setTimeout(r, 50));
  }
});

afterAll(async () => {
  // On Windows the server keeps its SQLite files locked until it has exited, so wait for it first.
  if (proc && proc.exitCode === null) {
    const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
    proc.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  }
  try {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    /* removing the temp folder is best-effort and must never fail the test run */
  }
});

describe("Store against a real server", () => {
  it("covers sign-in, guilds, realtime chat, unread, typing, presence, DMs, files, voice signalling and logout", async () => {
    const storageA = memStorage();
    const voices: Record<string, FakeVoice> = {};
    const sounds: Record<string, number> = { a: 0, b: 0 };
    const mk = (name: string, storage = memStorage()) =>
      new Store({
        WebSocketImpl: WebSocket,
        storage,
        messageSound: () => void (sounds[name] = (sounds[name] ?? 0) + 1),
        createVoice: (d) => (voices[name] = new FakeVoice(d)),
      });
    const a = mk("a", storageA);
    const b = mk("b");

    // --- auth errors surface readable messages
    await expect(a.signIn(base, "login", "alice", "password123")).rejects.toThrow(/unauthorized/i);
    await expect(a.signIn(base, "register", "al", "password123")).rejects.toThrow(/username/i);
    await expect(a.signIn("127.0.0.1:1", "login", "alice", "password123")).rejects.toThrow(/cannot reach/i);

    // --- register + create a guild
    await a.signIn(base, "register", "alice", "password123");
    expect(a.getState().session?.user.username).toBe("alice");
    await waitFor(() => a.getState().connection === "open", "alice socket open");
    await a.createGuild("Team");
    const aState = () => a.getState();
    const guild = aState().guilds[0];
    const general = guild.channels.find((c) => c.kind === "text")!;
    const voiceCh = guild.channels.find((c) => c.kind === "voice")!;
    expect(aState().selection).toEqual({ kind: "guild", guildId: guild.id, channelId: general.id });
    expect(aState().loaded[general.id]).toBe(true);

    // --- bob joins by invite; alice sees him arrive and come online (presence after join)
    await b.signIn(base, "register", "bob", "password123");
    await waitFor(() => b.getState().connection === "open", "bob socket open");
    const code = await a.createInvite(guild.id);
    await b.joinGuild(code);
    const bobId = b.getState().session!.user.id;
    const aliceId = aState().session!.user.id;
    expect(b.getState().guilds[0].id).toBe(guild.id);
    await waitFor(() => aState().guilds[0].members.some((m) => m.id === bobId), "alice sees bob join");
    await waitFor(() => aState().online[bobId] === true, "alice sees bob online");
    await waitFor(() => b.getState().online[aliceId] === true, "bob sees alice online");

    // --- realtime message, no duplicates for the author
    await a.sendMessage(general.id, "hello bob");
    await waitFor(() => b.getState().messages[general.id]?.some((m) => m.content === "hello bob"), "bob gets message");
    await new Promise((r) => setTimeout(r, 150));
    expect(aState().messages[general.id].filter((m) => m.content === "hello bob")).toHaveLength(1);
    expect(b.getState().unread[general.id]).toBeUndefined(); // bob has the channel open

    // --- unread when bob looks elsewhere; cleared when he returns
    const dm = await b.openDm([aliceId]);
    expect(dm.kind).toBe("dm");
    await a.sendMessage(general.id, "second");
    await waitFor(() => b.getState().unread[general.id] === 1, "bob unread count");
    await b.selectChannel({ kind: "guild", guildId: guild.id, channelId: general.id });
    expect(b.getState().unread[general.id]).toBeUndefined();
    expect(b.getState().messages[general.id].map((m) => m.content)).toEqual(["hello bob", "second"]);

    // --- typing indicator
    a.notifyTyping(general.id);
    await waitFor(() => b.getState().typing[general.id]?.[aliceId], "bob sees alice typing");
    // typing in another channel right away is not swallowed by the throttle of the first one
    a.notifyTyping(dm.id);
    await waitFor(() => b.getState().typing[dm.id]?.[aliceId], "bob sees alice typing in the DM");
    // sending clears the indicator, and the very next keystroke announces typing again
    await a.sendMessage(general.id, "after typing");
    await waitFor(() => b.getState().messages[general.id]?.some((m) => m.content === "after typing"), "bob gets 'after typing'");
    expect(b.getState().typing[general.id]?.[aliceId]).toBeUndefined();
    a.notifyTyping(general.id);
    await waitFor(() => b.getState().typing[general.id]?.[aliceId], "bob sees alice typing again right after sending");

    // --- DM delivered both ways (alice learns of the DM through dm_create)
    await waitFor(() => aState().dms.some((d) => d.id === dm.id), "alice receives dm_create");
    await a.loadMessages(dm.id);
    await b.sendMessage(dm.id, "psst");
    await waitFor(() => aState().messages[dm.id]?.some((m) => m.content === "psst"), "alice gets DM");
    expect(aState().unread[dm.id]).toBe(1);

    // --- message sound plays for other people's messages, never for my own, and Do Not Disturb silences it
    expect(sounds.a).toBeGreaterThan(0);
    const beforeDnd = sounds.a;
    a.setNotifyPrefs(true, true);
    await b.sendMessage(dm.id, "quiet please");
    await waitFor(() => aState().messages[dm.id]?.some((m) => m.content === "quiet please"), "alice gets the quiet message");
    expect(sounds.a).toBe(beforeDnd);
    a.setNotifyPrefs(false, false);
    await b.sendMessage(dm.id, "sound is off");
    await waitFor(() => aState().messages[dm.id]?.some((m) => m.content === "sound is off"), "alice gets the muted-sound message");
    expect(sounds.a).toBe(beforeDnd);
    a.setNotifyPrefs(true, false);
    await b.sendMessage(dm.id, "sound is back");
    await waitFor(() => sounds.a === beforeDnd + 1, "sound plays again after turning DND off");
    // friends see the red dot while Do Not Disturb is on
    a.setNotifyPrefs(true, true);
    await waitFor(() => b.getState().presence[aliceId]?.dnd === true, "bob sees alice on Do Not Disturb");
    a.setNotifyPrefs(true, false);
    await waitFor(() => b.getState().presence[aliceId]?.dnd === false, "bob sees alice available again");

    // --- file upload and download round-trip
    const bytes = new Uint8Array([1, 2, 3, 250, 251, 252]);
    await a.sendMessage(general.id, "a file", new File([bytes], "note.bin", { type: "application/octet-stream" }));
    const withFile = await waitFor(
      () => b.getState().messages[general.id]?.find((m) => m.attachment),
      "bob gets attachment message",
    );
    expect(withFile.attachment).toMatchObject({ filename: "note.bin", size: 6 });
    const blob = await b.getApi()!.fileBlob(withFile.attachment!.id);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
    // a stranger cannot fetch it
    const eve = await new Api(`http://${base}`, "bogus").fileBlob(withFile.attachment!.id).catch((e) => e);
    expect(eve).toBeInstanceOf(ApiError);

    // --- several photos in one message
    await a.sendMessage(general.id, "three pics", [
      new File([new Uint8Array([1])], "a.png", { type: "image/png" }),
      new File([new Uint8Array([2])], "b.png", { type: "image/png" }),
      new File([new Uint8Array([3])], "c.png", { type: "image/png" }),
    ]);
    const multi = await waitFor(() => b.getState().messages[general.id]?.find((m) => m.content === "three pics"), "bob gets the 3-photo message");
    expect(multi.attachments?.map((x) => x.filename)).toEqual(["a.png", "b.png", "c.png"]);
    expect(multi.attachment?.filename).toBe("a.png");

    // --- owner adds a channel; bob receives it live
    await a.createChannel(guild.id, "random", "text");
    await waitFor(() => b.getState().guilds[0].channels.some((c) => c.name === "random"), "bob sees new channel");

    // --- profile photo: stored on the server, announced live to people who share a chat, removable
    expect(aState().session!.user.avatar ?? null).toBeNull();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    await a.setAvatar(new Blob([png], { type: "image/png" }));
    const version = aState().session!.user.avatar!;
    expect(version).toBeGreaterThan(0);
    await waitFor(() => b.getState().guilds[0].members.find((m) => m.id === aliceId)?.avatar === version, "bob sees alice's photo");
    await waitFor(() => b.getState().messages[general.id]?.every((m) => m.author.id !== aliceId || m.author.avatar === version), "photo shows on old messages too");
    const photo = await fetch(a.getApi()!.avatarUrl(aliceId, version));
    expect(photo.status).toBe(200);
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(png);
    await expect(a.setAvatar(new Blob(["<html>nope</html>"], { type: "image/png" }))).rejects.toThrow(/PNG, JPEG, GIF or WebP/);
    await a.removeAvatar();
    await waitFor(() => !b.getState().guilds[0].members.find((m) => m.id === aliceId)?.avatar, "bob sees the photo removed");

    // --- calling a DM: the other person is rung, can decline, and the ring stops when the caller leaves
    await a.callChannel(dm.id);
    await waitFor(() => aState().myVoice?.channelId === dm.id, "alice is in the DM call");
    await waitFor(() => b.getState().incomingCall?.channelId === dm.id, "bob is rung");
    expect(b.getState().incomingCall?.from).toBe(aliceId);
    b.declineCall();
    expect(b.getState().incomingCall).toBeNull();
    a.leaveVoice();
    await waitFor(() => !aState().voice[dm.id], "DM call ended");
    await a.callChannel(dm.id);
    await waitFor(() => b.getState().incomingCall?.channelId === dm.id, "bob is rung again");
    a.leaveVoice();
    await waitFor(() => b.getState().incomingCall === null, "ringing stops when the caller hangs up");
    await a.callChannel(dm.id);
    await waitFor(() => b.getState().incomingCall?.channelId === dm.id, "third call rings");
    await b.answerCall();
    expect(b.getState().myVoice?.channelId).toBe(dm.id);
    expect(b.getState().incomingCall).toBeNull();
    await waitFor(() => (aState().voice[dm.id]?.length ?? 0) === 2, "both in the DM call");
    a.leaveVoice();
    b.leaveVoice();
    await waitFor(() => !aState().voice[dm.id], "DM call over");
    // go back to the channel the next sections expect
    await b.selectChannel({ kind: "guild", guildId: guild.id, channelId: general.id });

    // --- voice: roster + signalling travel through the real server to the voice managers
    await a.joinVoice(voiceCh.id);
    await waitFor(() => aState().myVoice?.channelId === voiceCh.id, "alice in voice");
    await waitFor(() => b.getState().voice[voiceCh.id]?.includes(aliceId), "bob sees alice in voice roster");
    await b.joinVoice(voiceCh.id);
    await waitFor(() => voices.a.states.some(([, u]) => u.length === 2), "alice's voice manager sees both users");
    voices.b.deps.send({ t: "voice_signal", to: aliceId, data: { type: "offer", sdp: "fake-sdp" } });
    await waitFor(() => voices.a.signals.length === 1, "signal relayed to alice");
    expect(voices.a.signals[0]).toEqual([bobId, { type: "offer", sdp: "fake-sdp" }]);
    a.toggleMute();
    expect(voices.a.muted).toBe(true);
    expect(aState().myVoice?.muted).toBe(true);
    // everyone in the call sees that alice's microphone is muted
    await waitFor(() => b.getState().voiceFlags[aliceId]?.muted === true, "bob sees alice muted");
    a.toggleMute();
    await waitFor(() => b.getState().voiceFlags[aliceId]?.muted === false, "bob sees alice unmuted");
    a.toggleDeafen();
    await waitFor(() => b.getState().voiceFlags[aliceId]?.deafened === true, "bob sees alice deafened");
    a.toggleDeafen();
    a.toggleMute();
    await waitFor(() => b.getState().voiceFlags[aliceId]?.muted === true, "muted again");
    b.leaveVoice();
    await waitFor(() => aState().voice[voiceCh.id]?.length === 1, "roster shrinks after bob leaves");
    expect(voices.b.left).toBe(true);

    // --- resume a saved session in a fresh Store (app restart)
    const a2 = mk("a2", storageA);
    expect(await a2.restore()).toBe(true);
    expect(a2.getState().guilds[0].name).toBe("Team");
    a2.getApi(); // keep reference
    await a2.logout();

    // --- logout revokes the token for good
    const savedToken = aState().session!.token; // same account, different session than a2's? (a2 reused it)
    await a.logout();
    expect(a.getState().session).toBeNull();
    expect(storageA.raw.size).toBe(0);
    await expect(new Api(`http://${base}`, savedToken).me()).rejects.toMatchObject({ status: 401 });
    expect(await mk("a3", storageA).restore()).toBe(false);

    await b.logout();
  });
});
