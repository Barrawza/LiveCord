import { describe, expect, it } from "vitest";
import {
  GATE_HOLD_MS,
  GATE_MAX_DB,
  GATE_MIN_DB,
  defaultAudioSettings,
  gateStep,
  loadAudioSettings,
  micConstraints,
  rmsDb,
  sanitizeAudioSettings,
  saveAudioSettings,
} from "./audio";
import { isGifUrl, parseGiphy, searchGifs } from "./gifs";
import { squareCrop } from "./image";
import { findUser, initialState, reduce, type State } from "./state";
import type { Channel, Guild, Message, ServerEvent, Session } from "./types";
import { checkForUpdate, installUpdate } from "./updater";

const alice = { id: 1, username: "alice" };
const bob = { id: 2, username: "bob" };
const session: Session = { baseUrl: "https://x", token: "t", user: alice };
const dm: Channel = { id: 50, guild_id: null, kind: "dm", name: "", members: [alice, bob] };
const ev = (s: State, event: ServerEvent) => reduce(s, { type: "event", event, now: 1 });

function base(): State {
  const g: Guild = { id: 1, name: "G", owner_id: 1, channels: [], members: [alice, bob] };
  let s = reduce(initialState, { type: "session", session });
  s = reduce(s, { type: "loaded", guilds: [g], dms: [dm] });
  return s;
}

describe("incoming calls", () => {
  it("rings on call_ring and stops when answered", () => {
    let s = ev(base(), { t: "call_ring", channel_id: 50, from: 2 });
    expect(s.incomingCall).toEqual({ channelId: 50, from: 2 });
    s = reduce(s, { type: "my_voice", voice: { channelId: 50, muted: false, deafened: false, sharing: false, startedAt: 0 } });
    expect(s.incomingCall).toBeNull();
  });
  it("can be declined", () => {
    const s = reduce(ev(base(), { t: "call_ring", channel_id: 50, from: 2 }), { type: "dismiss_call" });
    expect(s.incomingCall).toBeNull();
  });
  it("does not ring someone who is already in a call", () => {
    let s = reduce(base(), { type: "my_voice", voice: { channelId: 99, muted: false, deafened: false, sharing: false, startedAt: 0 } });
    s = ev(s, { t: "call_ring", channel_id: 50, from: 2 });
    expect(s.incomingCall).toBeNull();
  });
  it("stops ringing when the caller hangs up before anyone answers", () => {
    let s = ev(base(), { t: "voice_state", channel_id: 50, users: [2] });
    s = ev(s, { t: "call_ring", channel_id: 50, from: 2 });
    expect(s.incomingCall).not.toBeNull();
    s = ev(s, { t: "voice_state", channel_id: 50, users: [] });
    expect(s.incomingCall).toBeNull();
  });
  it("keeps ringing when other people join or leave the same call", () => {
    let s = ev(base(), { t: "call_ring", channel_id: 50, from: 2 });
    s = ev(s, { t: "voice_state", channel_id: 50, users: [2, 3] });
    expect(s.incomingCall).not.toBeNull();
    s = ev(s, { t: "voice_state", channel_id: 77, users: [] });
    expect(s.incomingCall).not.toBeNull();
  });
});

describe("profile photos in state", () => {
  it("user_update changes the photo everywhere the user appears", () => {
    const m: Message = { id: 1, channel_id: 50, content: "hi", created_at: 1, author: bob, attachment: null };
    let s = reduce(base(), { type: "history", channelId: 50, messages: [m], older: false, pageSize: 50 });
    s = ev(s, { t: "user_update", user: { ...bob, avatar: 123 } });
    expect(findUser(s, 2)?.avatar).toBe(123);
    expect(s.dms[0].members?.find((u) => u.id === 2)?.avatar).toBe(123);
    expect(s.messages[50][0].author.avatar).toBe(123);
    expect(s.guilds[0].members.find((u) => u.id === 1)?.avatar).toBeUndefined();
  });
  it("updates the signed-in user's own session and can clear the photo", () => {
    let s = ev(base(), { t: "user_update", user: { ...alice, avatar: 9 } });
    expect(s.session?.user.avatar).toBe(9);
    s = ev(s, { t: "user_update", user: { ...alice, avatar: null } });
    expect(s.session?.user.avatar).toBeNull();
    expect(findUser(s, 1)?.avatar).toBeNull();
  });
  it("squareCrop centres the largest square", () => {
    expect(squareCrop(400, 200)).toEqual({ sx: 100, sy: 0, size: 200 });
    expect(squareCrop(200, 301)).toEqual({ sx: 0, sy: 50, size: 200 });
    expect(squareCrop(64, 64)).toEqual({ sx: 0, sy: 0, size: 64 });
  });
});

describe("microphone settings", () => {
  it("falls back to defaults for missing or broken data", () => {
    expect(sanitizeAudioSettings(null)).toEqual(defaultAudioSettings);
    expect(sanitizeAudioSettings({ noiseSuppression: "yes", gateDb: "loud" })).toEqual(defaultAudioSettings);
  });
  it("clamps the gate range and keeps valid values", () => {
    expect(sanitizeAudioSettings({ gateDb: -500 }).gateDb).toBe(GATE_MIN_DB);
    expect(sanitizeAudioSettings({ gateDb: 5 }).gateDb).toBe(GATE_MAX_DB);
    const s = sanitizeAudioSettings({ noiseSuppression: false, noiseGate: false, gateDb: -40, deviceId: "abc" });
    expect(s).toMatchObject({ noiseSuppression: false, noiseGate: false, gateDb: -40, deviceId: "abc" });
  });
  it("round-trips through storage and survives a broken store", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveAudioSettings(storage, { ...defaultAudioSettings, noiseGate: false, gateDb: -33 });
    expect(loadAudioSettings(storage)).toMatchObject({ noiseGate: false, gateDb: -33 });
    mem.set("livecord.audio", "{not json");
    expect(loadAudioSettings(storage)).toEqual(defaultAudioSettings);
    expect(() => saveAudioSettings({ getItem: () => null, setItem: () => { throw new Error("full"); } }, defaultAudioSettings)).not.toThrow();
    expect(loadAudioSettings(null)).toEqual(defaultAudioSettings);
  });
  it("maps settings to getUserMedia constraints", () => {
    expect(micConstraints({ ...defaultAudioSettings, noiseSuppression: false })).toMatchObject({ noiseSuppression: false, echoCancellation: true });
    expect(micConstraints({ ...defaultAudioSettings, deviceId: "mic1" })).toMatchObject({ deviceId: { exact: "mic1" } });
    expect(micConstraints(defaultAudioSettings)).not.toHaveProperty("deviceId");
  });
  it("measures level in dBFS", () => {
    expect(rmsDb([])).toBe(-120);
    expect(rmsDb(new Float32Array(100))).toBe(-120);
    expect(rmsDb(new Float32Array(100).fill(1))).toBeCloseTo(0, 5);
    expect(rmsDb(new Float32Array(100).fill(0.1))).toBeCloseTo(-20, 5);
  });
});

describe("noise gate", () => {
  const th = -50;
  it("opens immediately on speech", () => {
    expect(gateStep({ open: false, lastLoud: 0 }, -30, 1000, th)).toEqual({ open: true, lastLoud: 1000 });
  });
  it("stays closed for noise below the threshold", () => {
    expect(gateStep({ open: false, lastLoud: 0 }, -60, 1000, th).open).toBe(false);
  });
  it("holds open through short pauses, then closes", () => {
    let g = gateStep({ open: false, lastLoud: 0 }, -30, 1000, th);
    g = gateStep(g, -80, 1000 + GATE_HOLD_MS - 1, th);
    expect(g.open).toBe(true);
    g = gateStep(g, -80, 1000 + GATE_HOLD_MS + 1, th);
    expect(g.open).toBe(false);
  });
  it("speech during the hold keeps extending it", () => {
    let g = gateStep({ open: false, lastLoud: 0 }, -30, 0, th);
    g = gateStep(g, -30, 300, th);
    g = gateStep(g, -90, 600, th);
    expect(g.open).toBe(true);
  });
});

describe("GIFs", () => {
  const gif = (url: string) => ({ id: "a", title: "t", images: { fixed_width_small: { url, width: "100", height: "80" }, downsized_medium: { url, width: "200", height: "160" } } });
  it("only treats Giphy media links as inline GIFs", () => {
    expect(isGifUrl("https://media.giphy.com/media/abc/giphy.gif")).toBe(true);
    expect(isGifUrl("https://media2.giphy.com/media/abc/giphy.webp?cid=1&rid=giphy.webp")).toBe(true);
    expect(isGifUrl(" https://media0.giphy.com/media/x/200.gif ")).toBe(true);
    expect(isGifUrl("http://media.giphy.com/media/abc/giphy.gif")).toBe(false);
    expect(isGifUrl("https://evil.example.com/giphy.gif")).toBe(false);
    expect(isGifUrl("https://media.giphy.com.evil.com/a.gif")).toBe(false);
    expect(isGifUrl("https://media.giphy.com/media/abc/page")).toBe(false);
    expect(isGifUrl("look https://media.giphy.com/media/abc/giphy.gif")).toBe(false);
    expect(isGifUrl("")).toBe(false);
    expect(isGifUrl("not a url")).toBe(false);
  });
  it("parses a Giphy response and drops anything unsafe", () => {
    const out = parseGiphy({ data: [gif("https://media1.giphy.com/media/1/giphy.gif"), gif("https://evil.com/x.gif"), { id: 5 }, null] });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "a", width: 100, height: 80 });
    expect(parseGiphy(null)).toEqual([]);
    expect(parseGiphy({ data: "nope" })).toEqual([]);
  });
  it("calls the search endpoint for a query and trending for an empty one", async () => {
    const urls: string[] = [];
    const f = async (u: string) => (urls.push(u), { ok: true, status: 200, json: async () => ({ data: [] }) });
    await searchGifs("KEY", " cats ", 24, f);
    await searchGifs("KEY", "", 0, f);
    expect(urls[0]).toContain("/gifs/search?");
    expect(urls[0]).toContain("q=cats");
    expect(urls[0]).toContain("offset=24");
    expect(urls[0]).toContain("api_key=KEY");
    expect(urls[1]).toContain("/gifs/trending?");
    expect(urls[1]).not.toContain("q=");
  });
  it("reports rate limits and failures readably", async () => {
    await expect(searchGifs("k", "x", 0, async () => ({ ok: false, status: 429, json: async () => ({}) }))).rejects.toThrow(/rate limited/);
    await expect(searchGifs("k", "x", 0, async () => ({ ok: false, status: 500, json: async () => ({}) }))).rejects.toThrow(/500/);
  });
});

describe("updater bridge", () => {
  it("is a no-op outside the desktop app", async () => {
    expect(await checkForUpdate("https://x")).toBeNull();
  });
  it("passes the server address to the shell commands", async () => {
    const calls: Array<[string, unknown]> = [];
    const invoke = async (cmd: string, args?: Record<string, unknown>) => {
      calls.push([cmd, args]);
      return cmd === "check_update" ? { version: "2.0.0", current: "1.0.0", notes: null } : undefined;
    };
    expect(await checkForUpdate("https://srv", invoke)).toEqual({ version: "2.0.0", current: "1.0.0", notes: null });
    await installUpdate("https://srv", invoke);
    expect(calls).toEqual([
      ["check_update", { baseUrl: "https://srv" }],
      ["install_update", { baseUrl: "https://srv" }],
    ]);
    expect(await checkForUpdate("https://srv", async () => null)).toBeNull();
  });
});


describe("replies, pins and groups in the state", () => {
  const msg = (id: number, extra: Partial<Message> = {}): Message => ({
    id,
    channel_id: 5,
    content: `m${id}`,
    created_at: id,
    author: { id: 1, username: "a" } as Message["author"],
    attachment: null,
    ...extra,
  });
  const ev = (event: ServerEvent) => ({ type: "event", event, now: 0 }) as const;

  it("marks messages pinned and keeps the pin list newest first", () => {
    let s: State = { ...initialState, messages: { 5: [msg(1), msg(2)] }, loaded: { 5: true }, pins: { 5: [] } };
    s = reduce(s, ev({ t: "pin_update", channel_id: 5, message: msg(1, { pinned: true }), pinned: true }));
    s = reduce(s, ev({ t: "pin_update", channel_id: 5, message: msg(2, { pinned: true }), pinned: true }));
    expect(s.messages[5].map((m) => m.pinned)).toEqual([true, true]);
    expect(s.pins[5].map((m) => m.id)).toEqual([2, 1]);
    s = reduce(s, ev({ t: "pin_update", channel_id: 5, message: msg(2, { pinned: false }), pinned: false }));
    expect(s.pins[5].map((m) => m.id)).toEqual([1]);
    expect(s.messages[5][1].pinned).toBe(false);
  });

  it("removes a group the user was kicked from and leaves its screen", () => {
    const group = { id: 5, guild_id: null, kind: "group" as const, name: "crew", members: [], owner_id: 1 };
    let s: State = { ...initialState, dms: [group], messages: { 5: [msg(1)] }, selection: { kind: "dm", channelId: 5 } };
    s = reduce(s, ev({ t: "channel_update", channel: { ...group, name: "renamed" } }));
    expect(s.dms[0].name).toBe("renamed");
    s = reduce(s, ev({ t: "channel_remove", channel_id: 5 }));
    expect(s.dms).toEqual([]);
    expect(s.messages[5]).toBeUndefined();
    expect(s.selection).toEqual({ kind: "dm", channelId: null });
  });
});
