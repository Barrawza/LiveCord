import { describe, expect, it } from "vitest";
import { ACCENTS, PrefsStore, defaultPrefs, loadPrefs, resolveDark, sanitizePrefs, savePrefs } from "./prefs";
import { ACCENT_HUES, brandRamp, makeTheme } from "../theme";
import { IDLE_AFTER_MS, IdleMonitor, isIdle, looksMobile, statusLabel, statusOf, toPresence } from "./presence";
import { connectionLink } from "./connections";
import { formatDuration, uploadLimit, MAX_UPLOAD_BYTES, MAX_VIDEO_BYTES } from "./format";

describe("preferences", () => {
  it("sanitizes junk and keeps valid values", () => {
    expect(sanitizePrefs(null)).toEqual(defaultPrefs);
    expect(sanitizePrefs({ mode: "neon", accent: "plaid", showGame: "yes" })).toEqual(defaultPrefs);
    expect(sanitizePrefs({ mode: "dark", accent: "teal", showGame: false, showPing: false })).toEqual({ ...defaultPrefs, mode: "dark", accent: "teal", showGame: false, showPing: false });
  });
  it("round-trips through storage and survives a broken one", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const s = new PrefsStore(storage);
    let calls = 0;
    s.subscribe(() => calls++);
    s.set({ accent: "pink", mode: "light" });
    expect(calls).toBe(1);
    expect(loadPrefs(storage)).toMatchObject({ accent: "pink", mode: "light" });
    mem.set("livecord.prefs", "{oops");
    expect(loadPrefs(storage)).toEqual(defaultPrefs);
    expect(() => savePrefs({ getItem: () => null, setItem: () => { throw new Error("full"); } }, defaultPrefs)).not.toThrow();
  });
  it("resolves dark mode", () => {
    expect(resolveDark("system", true)).toBe(true);
    expect(resolveDark("system", false)).toBe(false);
    expect(resolveDark("light", true)).toBe(false);
    expect(resolveDark("dark", false)).toBe(true);
  });
  it("generates a valid brand ramp for every accent and both modes", () => {
    for (const a of ACCENTS) {
      const ramp = brandRamp(ACCENT_HUES[a].hue, ACCENT_HUES[a].sat) as unknown as Record<number, string>;
      expect(Object.keys(ramp)).toHaveLength(16);
      for (const v of Object.values(ramp)) expect(v).toMatch(/^#[0-9a-f]{6}$/);
      expect(makeTheme(a, true, 123).colorBrandBackground).toBeTruthy();
      expect(makeTheme(a, false).colorBrandBackground).toBeTruthy();
    }
  });
});

describe("presence", () => {
  it("picks one status", () => {
    expect(statusOf(undefined)).toBe("offline");
    expect(statusOf(toPresence({ online: false, idle: true }))).toBe("offline");
    expect(statusOf(toPresence({ online: true }))).toBe("online");
    expect(statusOf(toPresence({ online: true, idle: true }))).toBe("idle");
    expect(statusOf(toPresence({ online: true, mobile: true, idle: true }))).toBe("mobile");
    expect(statusLabel(toPresence({ online: true, mobile: true }))).toBe("Online on mobile");
  });
  it("is idle after a while, but never while playing a game", () => {
    expect(isIdle(0, IDLE_AFTER_MS - 1, false)).toBe(false);
    expect(isIdle(0, IDLE_AFTER_MS, false)).toBe(true);
    expect(isIdle(0, IDLE_AFTER_MS * 3, true)).toBe(false);
  });
  it("detects phones", () => {
    expect(looksMobile("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)")).toBe(true);
    expect(looksMobile("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile")).toBe(true);
    expect(looksMobile("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130")).toBe(false);
  });
  it("monitor reports idle once and active again on input", () => {
    const handlers = new Map<string, () => void>();
    const source = { addEventListener: (t: string, f: () => void) => void handlers.set(t, f), removeEventListener: (t: string) => void handlers.delete(t) };
    let now = 1000;
    let playing = false;
    const seen: boolean[] = [];
    const m = new IdleMonitor((i) => seen.push(i), { source, now: () => now, hasActivity: () => playing, afterMs: 60_000, checkMs: 1_000_000 });
    m.start();
    now += 59_000;
    m.check();
    expect(seen).toEqual([]);
    now += 2_000;
    m.check();
    m.check();
    expect(seen).toEqual([true]);
    handlers.get("mousemove")?.();
    expect(seen).toEqual([true, false]);
    now += 120_000;
    playing = true;
    m.check();
    expect(seen).toEqual([true, false]);
    m.stop();
    expect(handlers.size).toBe(0);
  });
});

describe("misc helpers", () => {
  it("builds safe profile links", () => {
    expect(connectionLink("github", "@octocat")).toBe("https://github.com/octocat");
    expect(connectionLink("twitter", "a/b?x")).toBe("https://x.com/a%2Fb%3Fx");
    expect(connectionLink("website", "https://example.com/me")).toBe("https://example.com/me");
    expect(connectionLink("website", "javascript:alert(1)")).toBeNull();
    expect(connectionLink("discord", "someone")).toBeNull();
    expect(connectionLink("nope", "x")).toBeNull();
  });
  it("formats call length", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65_000)).toBe("1:05");
    expect(formatDuration(3_725_000)).toBe("1:02:05");
    expect(formatDuration(-5)).toBe("0:00");
  });
  it("allows 250 MB only for videos", () => {
    expect(uploadLimit({ type: "video/mp4" })).toBe(MAX_VIDEO_BYTES);
    expect(uploadLimit({ type: "image/png" })).toBe(MAX_UPLOAD_BYTES);
    expect(MAX_VIDEO_BYTES).toBe(250 * 1024 * 1024);
  });
});

import { initialState, reduce } from "./state";
describe("presence in the reducer", () => {
  it("keeps idle, mobile and game from ready and presence events", () => {
    let s = reduce(initialState, {
      type: "event",
      now: 0,
      event: { t: "ready", user: { id: 1, username: "me" }, online: [2, 3], presence: [{ user_id: 2, online: true, idle: true, activity: "Dolphin" }, { user_id: 3, online: true, mobile: true }], voice: {} },
    });
    expect(s.presence[2]).toEqual({ online: true, idle: true, mobile: false, activity: "Dolphin", dnd: false });
    expect(s.presence[3].mobile).toBe(true);
    s = reduce(s, { type: "event", now: 0, event: { t: "presence", user_id: 2, online: true, idle: false, activity: null } });
    expect(s.presence[2]).toEqual({ online: true, idle: false, mobile: false, activity: null, dnd: false });
    s = reduce(s, { type: "event", now: 0, event: { t: "presence", user_id: 2, online: false } });
    expect(s.online[2]).toBe(false);
    expect(s.presence[2].activity).toBeNull();
  });
});
