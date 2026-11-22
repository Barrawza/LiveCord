import type { Channel, Message, User } from "./types";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Title shown for a DM (the other person) or group chat (its name). */
export function chatTitle(channel: Channel, meId: number): string {
  if (channel.kind === "dm") {
    const other = channel.members?.find((m) => m.id !== meId);
    return other?.username ?? "Direct message";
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
