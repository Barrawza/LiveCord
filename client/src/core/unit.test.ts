import { describe, expect, it } from "vitest";
import { ApiError, normalizeServerUrl, wsUrl } from "./api";
import { backoffMs } from "./connection";
import { TYPING_TTL_MS, initialState, reduce, typingUsers, type State } from "./state";
import type { Channel, Guild, Message, ServerEvent, Session } from "./types";
import { parseSignal, planPeers } from "./voice";

const alice = { id: 1, username: "alice" };
const bob = { id: 2, username: "bob" };
const session: Session = { baseUrl: "http://x", token: "t", user: alice };

function msg(id: number, channel_id: number, author = bob, content = `m${id}`): Message {
  return { id, channel_id, content, created_at: id, author, attachment: null };
}
function guild(id = 1): Guild {
  const ch = (cid: number, kind: Channel["kind"]): Channel => ({ id: cid, guild_id: id, kind, name: `c${cid}` });
  return { id, name: "G", owner_id: 1, channels: [ch(10, "text"), ch(11, "voice")], members: [alice] };
}
const ev = (s: State, event: ServerEvent, now = 1000) => reduce(s, { type: "event", event, now });

function loggedIn(): State {
  let s = reduce(initialState, { type: "session", session });
  s = reduce(s, { type: "loaded", guilds: [guild()], dms: [] });
  return s;
}

describe("normalizeServerUrl / wsUrl", () => {
  it("adds a scheme and strips trailing slashes", () => {
    expect(normalizeServerUrl("192.168.1.5:8080")).toBe("http://192.168.1.5:8080");
    expect(normalizeServerUrl("  https://chat.example.com// ")).toBe("https://chat.example.com");
  });
  it("rejects empty and malformed input", () => {
    expect(() => normalizeServerUrl("   ")).toThrow(ApiError);
    expect(() => normalizeServerUrl("http://")).toThrow(ApiError);
  });
  it("derives websocket urls and encodes the token", () => {
    expect(wsUrl("http://h:1", "a b")).toBe("ws://h:1/ws?token=a%20b&client=desktop");
    expect(wsUrl("http://h:1", "t", "mobile")).toBe("ws://h:1/ws?token=t&client=mobile");
    expect(wsUrl("https://h", "t")).toBe("wss://h/ws?token=t&client=desktop");
  });
});

describe("backoffMs", () => {
  it("grows exponentially and caps at 15s", () => {
    expect([0, 1, 2, 3, 10].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 15000]);
  });
});

describe("reducer: messages", () => {
  it("ignores live messages for channels whose history is not loaded yet", () => {
    const s = ev(loggedIn(), { t: "message_create", message: msg(1, 10) });
    expect(s.messages[10]).toBeUndefined();
    expect(s.unread[10]).toBe(1);
  });
  it("appends live messages once history is loaded and dedupes by id", () => {
    let s = reduce(loggedIn(), { type: "history", channelId: 10, messages: [msg(1, 10)], older: false, pageSize: 50 });
    s = ev(s, { t: "message_create", message: msg(2, 10) });
    s = ev(s, { t: "message_create", message: msg(2, 10) });
    s = reduce(s, { type: "message_local", message: msg(2, 10) });
    expect(s.messages[10].map((m) => m.id)).toEqual([1, 2]);
  });
  it("counts unread only for others' messages in channels that are not open", () => {
    let s = loggedIn();
    s = reduce(s, { type: "select", selection: { kind: "guild", guildId: 1, channelId: 10 } });
    s = ev(s, { t: "message_create", message: msg(1, 10) });
    s = ev(s, { t: "message_create", message: msg(2, 99) });
    s = ev(s, { t: "message_create", message: msg(3, 98, alice) });
    expect(s.unread).toEqual({ 99: 1 });
    s = reduce(s, { type: "select", selection: { kind: "dm", channelId: 99 } });
    expect(s.unread).toEqual({});
  });
  it("merges older history in order and tracks whether more may exist", () => {
    let s = reduce(loggedIn(), { type: "history", channelId: 10, messages: [msg(5, 10), msg(6, 10)], older: false, pageSize: 2 });
    expect(s.hasMore[10]).toBe(true);
    s = reduce(s, { type: "history", channelId: 10, messages: [msg(4, 10)], older: true, pageSize: 2 });
    expect(s.messages[10].map((m) => m.id)).toEqual([4, 5, 6]);
    expect(s.hasMore[10]).toBe(false);
  });
});

describe("reducer: presence, typing, channels, voice", () => {
  it("tracks presence from ready and presence events", () => {
    let s = ev(loggedIn(), { t: "ready", user: alice, online: [2], voice: { "11": [2] } });
    expect(s.online).toEqual({ 2: true });
    expect(s.voice).toEqual({ 11: [2] });
    s = ev(s, { t: "presence", user_id: 2, online: false });
    expect(s.online[2]).toBe(false);
  });
  it("expires typing indicators and hides the current user", () => {
    let s = ev(loggedIn(), { t: "typing", channel_id: 10, user_id: 2 }, 1000);
    s = ev(s, { t: "typing", channel_id: 10, user_id: 1 }, 1000);
    expect(typingUsers(s, 10, 1000 + TYPING_TTL_MS - 1)).toEqual([2]);
    expect(typingUsers(s, 10, 1000 + TYPING_TTL_MS + 1)).toEqual([]);
    s = ev(s, { t: "message_create", message: msg(1, 10, bob) }, 1001);
    expect(typingUsers(s, 10, 1002)).toEqual([]);
  });
  it("adds channels, members and DMs idempotently", () => {
    let s = loggedIn();
    const chan: Channel = { id: 12, guild_id: 1, kind: "text", name: "new" };
    s = ev(s, { t: "channel_create", channel: chan });
    s = ev(s, { t: "channel_create", channel: chan });
    expect(s.guilds[0].channels.filter((c) => c.id === 12)).toHaveLength(1);
    s = ev(s, { t: "guild_member_join", guild_id: 1, user: bob });
    s = ev(s, { t: "guild_member_join", guild_id: 1, user: bob });
    expect(s.guilds[0].members.map((m) => m.id)).toEqual([1, 2]);
    const dm: Channel = { id: 20, guild_id: null, kind: "dm", name: "", members: [alice, bob] };
    s = ev(s, { t: "dm_create", channel: dm });
    s = ev(s, { t: "dm_create", channel: dm });
    expect(s.dms).toHaveLength(1);
  });
  it("updates voice rosters and clears empty ones; voice_error drops our call", () => {
    let s = reduce(loggedIn(), { type: "my_voice", voice: { channelId: 11, muted: false, deafened: false, sharing: false, startedAt: 0 } });
    s = ev(s, { t: "voice_state", channel_id: 11, users: [1, 2] });
    expect(s.voice[11]).toEqual([1, 2]);
    s = ev(s, { t: "voice_state", channel_id: 11, users: [] });
    expect(s.voice[11]).toBeUndefined();
    s = ev(s, { t: "voice_error", message: "voice channel is full" });
    expect(s.myVoice).toBeNull();
    expect(s.notice).toBe("voice channel is full");
  });
  it("sessions reset all state", () => {
    const s = reduce(loggedIn(), { type: "reset" });
    expect(s).toEqual(initialState);
  });
});

describe("voice planning", () => {
  it("newcomer offers to everyone already present", () => {
    expect(planPeers([], [1, 2, 3], 3, false)).toEqual({ joined: true, offerTo: [1, 2], remove: [] });
  });
  it("existing members wait for offers and drop peers who left", () => {
    expect(planPeers([2, 3], [1, 2], 1, true)).toEqual({ joined: true, offerTo: [], remove: [3] });
  });
  it("tears everything down when we are no longer listed", () => {
    expect(planPeers([2], [2], 1, true)).toEqual({ joined: false, offerTo: [], remove: [2] });
    expect(planPeers([], [2], 1, false)).toEqual({ joined: false, offerTo: [], remove: [] });
  });
  it("parses only well-formed signals", () => {
    expect(parseSignal({ type: "offer", sdp: "x" })).toEqual({ type: "offer", sdp: "x", fresh: true });
    expect(parseSignal({ type: "offer", sdp: "x", fresh: false })).toEqual({ type: "offer", sdp: "x", fresh: false });
    expect(parseSignal({ type: "answer", sdp: "y" })).toEqual({ type: "answer", sdp: "y" });
    expect(parseSignal({ type: "candidate", candidate: { candidate: "c" } })).toEqual({
      type: "candidate",
      candidate: { candidate: "c" },
    });
    for (const bad of [null, "str", 5, {}, { type: "offer" }, { type: "candidate", candidate: 3 }, { type: "x", sdp: "s" }]) {
      expect(parseSignal(bad)).toBeNull();
    }
  });
});
