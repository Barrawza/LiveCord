import { describe, expect, it } from "vitest";
import { photoLayout } from "./format";
import { MAX_SOUND_SECONDS, MemorySoundStore, checkSoundFile, checkSoundLength, soundName } from "./soundboard";
import { captureConstraints, degradation, maxBitrate } from "./screen";
import { sanitizePrefs, defaultPrefs } from "./prefs";
import { initialState, reduce } from "./state";
import { statusLabel, statusOf, toPresence } from "./presence";
import { attachmentsOf, type Message } from "./types";
import { makeTheme, surfaces, themeVars } from "../theme";
import { fmtClock } from "../components/VideoPlayer";

describe("photo layout", () => {
  it("puts two or three photos side by side and groups five or more", () => {
    expect(photoLayout(1)).toEqual({ kind: "single", shown: 1, extra: 0 });
    expect(photoLayout(2)).toEqual({ kind: "pair", shown: 2, extra: 0 });
    expect(photoLayout(3)).toEqual({ kind: "trio", shown: 3, extra: 0 });
    expect(photoLayout(4)).toEqual({ kind: "grid", shown: 4, extra: 0 });
    expect(photoLayout(7)).toEqual({ kind: "grid", shown: 4, extra: 3 });
    expect(photoLayout(0).shown).toBe(0);
  });
  it("reads old single-attachment messages and new lists", () => {
    const a = { id: 1, filename: "a.png", mime: "image/png", size: 1 };
    const b = { ...a, id: 2 };
    expect(attachmentsOf({ attachment: null })).toEqual([]);
    expect(attachmentsOf({ attachment: a })).toEqual([a]);
    expect(attachmentsOf({ attachment: a, attachments: [a, b] })).toEqual([a, b]);
  });
});

describe("soundboard rules", () => {
  it("accepts audio files, rejects others and long sounds", () => {
    expect(checkSoundFile({ name: "a.mp3", type: "audio/mpeg", size: 1000 }, 0)).toBeNull();
    expect(checkSoundFile({ name: "a.ogg", type: "", size: 1000 }, 0)).toBeNull();
    expect(checkSoundFile({ name: "a.png", type: "image/png", size: 1000 }, 0)).toMatch(/audio/);
    expect(checkSoundFile({ name: "a.mp3", type: "audio/mpeg", size: 50 * 1024 * 1024 }, 0)).toMatch(/too large/);
    expect(checkSoundFile({ name: "a.mp3", type: "audio/mpeg", size: 10 }, 24)).toMatch(/full/);
    expect(checkSoundLength(MAX_SOUND_SECONDS)).toBeNull();
    expect(checkSoundLength(MAX_SOUND_SECONDS + 0.5)).toMatch(/20 seconds/);
    expect(checkSoundLength(0)).toMatch(/could not be read/);
    expect(checkSoundLength(NaN)).toMatch(/could not be read/);
  });
  it("names sounds from the file name and stores them", async () => {
    expect(soundName("air_horn-loud.mp3")).toBe("air horn loud");
    expect(soundName(".mp3").length).toBeGreaterThan(0);
    const st = new MemorySoundStore();
    await st.add({ id: "x", name: "x", mime: "audio/wav", seconds: 1, bytes: 4 }, new ArrayBuffer(4));
    expect((await st.list()).map((s) => s.id)).toEqual(["x"]);
    expect((await st.data("x"))?.byteLength).toBe(4);
    await st.remove("x");
    expect(await st.list()).toEqual([]);
  });
});

describe("screen share quality", () => {
  it("asks for the chosen size and frame rate", () => {
    const c = captureConstraints({ resolution: "1080p", fps: 60 });
    expect(c.height).toEqual({ ideal: 1080 });
    expect(c.width).toEqual({ ideal: 1920 });
    expect(c.frameRate).toEqual({ ideal: 60, max: 60 });
    expect(captureConstraints({ resolution: "720p", fps: 15 }).width).toEqual({ ideal: 1280 });
    expect((captureConstraints({ resolution: "source", fps: 30 }).height as { ideal: number }).ideal).toBe(2160);
  });
  it("scales the bitrate with size and fps", () => {
    expect(maxBitrate({ resolution: "1080p", fps: 60 })).toBeGreaterThan(maxBitrate({ resolution: "1080p", fps: 30 }));
    expect(maxBitrate({ resolution: "1440p", fps: 30 })).toBeGreaterThan(maxBitrate({ resolution: "720p", fps: 30 }));
    expect(degradation({ resolution: "1080p", fps: 60 })).toBe("maintain-framerate");
    expect(degradation({ resolution: "1080p", fps: 15 })).toBe("balanced");
  });
  it("remembers valid choices and ignores junk", () => {
    expect(sanitizePrefs({ screenFps: 60, screenResolution: "1440p" })).toMatchObject({ screenFps: 60, screenResolution: "1440p" });
    expect(sanitizePrefs({ screenFps: 144, screenResolution: "8k" })).toMatchObject({ screenFps: defaultPrefs.screenFps, screenResolution: defaultPrefs.screenResolution });
    expect(sanitizePrefs({ customHue: -30 }).customHue).toBe(330);
    expect(sanitizePrefs({ dnd: true, messageSound: false })).toMatchObject({ dnd: true, messageSound: false });
  });
});

describe("whole-app colour themes", () => {
  it("gives light and dark mode different surfaces for every colour, never a dark panel in light mode", () => {
    for (const accent of ["violet", "teal", "red", "graphite", "custom"] as const) {
      const light = surfaces(accent, false, 100);
      const dark = surfaces(accent, true, 100);
      const lightness = (hex: string) => {
        const n = parseInt(hex.slice(1), 16);
        return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
      };
      expect(lightness(light.rail)).toBeGreaterThan(0.7);
      expect(lightness(light.side)).toBeGreaterThan(0.7);
      expect(lightness(dark.rail)).toBeLessThan(0.2);
      expect(lightness(dark.side)).toBeLessThan(0.2);
    }
  });
  it("changes surfaces when the colour changes", () => {
    expect(surfaces("blue", true).side).not.toBe(surfaces("red", true).side);
    expect(surfaces("custom", true, 10).side).not.toBe(surfaces("custom", true, 200).side);
    expect(makeTheme("green", false).colorNeutralBackground1).not.toBe(makeTheme("pink", false).colorNeutralBackground1);
    expect(Object.keys(themeVars("teal", false))).toEqual(["--lc-rail", "--lc-side", "--lc-page", "--lc-card"]);
  });
});

describe("mute flags and Do Not Disturb in the reducer", () => {
  it("tracks who is muted in calls and clears them when they leave", () => {
    let s = reduce(initialState, { type: "event", now: 0, event: { t: "ready", user: { id: 1, username: "me" }, online: [], voice: { "9": [2, 3] }, voice_flags: { "2": { muted: true, deafened: false } } } });
    expect(s.voiceFlags[2]?.muted).toBe(true);
    s = reduce(s, { type: "event", now: 0, event: { t: "voice_state", channel_id: 9, users: [2, 3], flags: { "3": { muted: true, deafened: true } } } });
    expect(s.voiceFlags[2]).toBeUndefined();
    expect(s.voiceFlags[3]).toEqual({ muted: true, deafened: true });
    s = reduce(s, { type: "event", now: 0, event: { t: "voice_state", channel_id: 9, users: [2], flags: {} } });
    expect(s.voiceFlags[3]).toBeUndefined();
  });
  it("shows Do Not Disturb as its own status", () => {
    const p = toPresence({ online: true, dnd: true });
    expect(statusOf(p)).toBe("dnd");
    expect(statusLabel(p)).toBe("Do Not Disturb");
    expect(statusOf(toPresence({ online: true }))).toBe("online");
  });
});

describe("misc", () => {
  it("formats video clock times", () => {
    expect(fmtClock(0)).toBe("0:00");
    expect(fmtClock(65.4)).toBe("1:05");
    expect(fmtClock(3725)).toBe("1:02:05");
    expect(fmtClock(NaN)).toBe("0:00");
  });
  it("messages keep working with only a legacy attachment field", () => {
    const m: Message = { id: 1, channel_id: 1, content: "", created_at: 1, author: { id: 1, username: "a" }, attachment: null };
    expect(attachmentsOf(m)).toEqual([]);
  });
});
