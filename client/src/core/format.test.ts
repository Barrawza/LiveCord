import { describe, expect, it } from "vitest";
import { chatTitle, dmPeer, formatSize, formatTime, isImage, startsGroup, typingLabel } from "./format";
import type { Channel, Message } from "./types";

const alice = { id: 1, username: "alice" };
const bob = { id: 2, username: "bob" };
const m = (id: number, author = alice, created_at = 0): Message => ({
  id,
  channel_id: 1,
  content: "x",
  created_at,
  author,
  attachment: null,
});

describe("format helpers", () => {
  it("titles DMs by the other person and groups by name", () => {
    const dm: Channel = { id: 1, guild_id: null, kind: "dm", name: "", members: [alice, bob] };
    expect(chatTitle(dm, 1)).toBe("bob");
    expect(chatTitle(dm, 2)).toBe("alice");
    expect(dmPeer(dm, 1)).toEqual(bob);
    const g: Channel = { id: 2, guild_id: null, kind: "group", name: "Trio", members: [alice, bob] };
    expect(chatTitle(g, 1)).toBe("Trio");
    expect(dmPeer(g, 1)).toBeUndefined();
    expect(chatTitle({ ...g, name: "" }, 1)).toBe("Group chat");
  });
  it("formats sizes", () => {
    expect([500, 2048, 5 * 1024 * 1024].map(formatSize)).toEqual(["500 B", "2.0 KB", "5.0 MB"]);
  });
  it("groups consecutive messages by author and time", () => {
    expect(startsGroup(undefined, m(1))).toBe(true);
    expect(startsGroup(m(1), m(2, alice, 60_000))).toBe(false);
    expect(startsGroup(m(1), m(2, bob, 1000))).toBe(true);
    expect(startsGroup(m(1), m(2, alice, 6 * 60_000))).toBe(true);
  });
  it("formats message times relative to today", () => {
    const now = new Date(2026, 10, 22, 15, 0).getTime();
    expect(formatTime(new Date(2026, 10, 22, 9, 5).getTime(), now)).not.toMatch(/Yesterday/);
    expect(formatTime(new Date(2026, 10, 21, 9, 5).getTime(), now)).toMatch(/^Yesterday /);
    expect(formatTime(new Date(2026, 10, 1, 9, 5).getTime(), now)).not.toMatch(/Yesterday/);
  });
  it("detects images and builds typing labels", () => {
    expect(isImage("image/png")).toBe(true);
    expect(isImage("application/octet-stream")).toBe(false);
    expect(typingLabel([])).toBe("");
    expect(typingLabel(["a"])).toBe("a is typing…");
    expect(typingLabel(["a", "b"])).toBe("a and b are typing…");
    expect(typingLabel(["a", "b", "c"])).toBe("Several people are typing…");
  });
});
