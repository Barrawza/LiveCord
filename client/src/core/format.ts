import type { Channel, Message, User } from "./types";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 250 * 1024 * 1024;

/** Videos may be much bigger than other files. */
export function uploadLimit(file: { type: string }): number {
  return file.type.startsWith("video/") ? MAX_VIDEO_BYTES : MAX_UPLOAD_BYTES;
}

export function isVideo(mime: string): boolean {
  return mime.startsWith("video/");
}

/** m:ss, or h:mm:ss for calls longer than an hour. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Title shown for a DM (the other person) or group chat (its name). */
export function chatTitle(channel: Channel, meId: number): string {
  if (channel.kind === "dm") {
    const other = channel.members?.find((m) => m.id !== meId);
    return other ? other.nickname?.trim() || other.username : "Direct message";
  }
  return channel.name || "Group chat";
}

/** For a DM, the person on the other side (used for the presence dot). */
export function dmPeer(channel: Channel, meId: number): User | undefined {
  return channel.kind === "dm" ? channel.members?.find((m) => m.id !== meId) : undefined;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatTime(ts: number, now: number = Date.now()): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay = new Date(now).toDateString() === d.toDateString();
  if (sameDay) return time;
  const yesterday = new Date(now - 86_400_000).toDateString() === d.toDateString();
  return `${yesterday ? "Yesterday" : d.toLocaleDateString()} ${time}`;
}

/** Consecutive messages from one author within 5 minutes are shown without repeating the header. */
export function startsGroup(prev: Message | undefined, cur: Message): boolean {
  return !prev || prev.author.id !== cur.author.id || cur.created_at - prev.created_at > 5 * 60_000;
}

export function isImage(mime: string): boolean {
  return mime.startsWith("image/");
}

export function typingLabel(names: string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return "Several people are typing…";
}

export function initials(name: string): string {
  return name.slice(0, 2).toUpperCase();
}

export interface PhotoLayout {
  /** "single" = one big picture, "pair" = side by side, "trio" = one tall + two small, "grid" = 2x2 */
  kind: "single" | "pair" | "trio" | "grid";
  /** how many pictures get a tile */
  shown: number;
  /** pictures hidden behind the "+N" on the last tile (5 or more pictures form a group) */
  extra: number;
}

/** How a message's pictures are laid out: side by side, never one under the other; more than 4 become a group. */
export function photoLayout(count: number): PhotoLayout {
  if (count <= 1) return { kind: "single", shown: Math.max(0, count), extra: 0 };
  if (count === 2) return { kind: "pair", shown: 2, extra: 0 };
  if (count === 3) return { kind: "trio", shown: 3, extra: 0 };
  return { kind: "grid", shown: 4, extra: count - 4 };
}
