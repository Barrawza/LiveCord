/** Social-media connections shown on a profile. The server stores only a kind + a handle. */

export interface ConnectionInfo {
  kind: string;
  label: string;
  /** What to type: shown as a placeholder. */
  hint: string;
  /** Builds the profile link for a handle; null = no link (just shown as text). */
  url: ((value: string) => string) | null;
}

const handle = (v: string) => v.replace(/^@/, "");

export const CONNECTIONS: ConnectionInfo[] = [
  { kind: "twitter", label: "X / Twitter", hint: "username", url: (v) => `https://x.com/${encodeURIComponent(handle(v))}` },
  { kind: "instagram", label: "Instagram", hint: "username", url: (v) => `https://www.instagram.com/${encodeURIComponent(handle(v))}` },
  { kind: "youtube", label: "YouTube", hint: "@channel", url: (v) => `https://www.youtube.com/@${encodeURIComponent(handle(v))}` },
  { kind: "twitch", label: "Twitch", hint: "username", url: (v) => `https://www.twitch.tv/${encodeURIComponent(handle(v))}` },
  { kind: "github", label: "GitHub", hint: "username", url: (v) => `https://github.com/${encodeURIComponent(handle(v))}` },
  { kind: "tiktok", label: "TikTok", hint: "@username", url: (v) => `https://www.tiktok.com/@${encodeURIComponent(handle(v))}` },
  { kind: "steam", label: "Steam", hint: "profile name", url: (v) => `https://steamcommunity.com/id/${encodeURIComponent(handle(v))}` },
  { kind: "reddit", label: "Reddit", hint: "username", url: (v) => `https://www.reddit.com/user/${encodeURIComponent(handle(v))}` },
  { kind: "facebook", label: "Facebook", hint: "profile name", url: (v) => `https://www.facebook.com/${encodeURIComponent(handle(v))}` },
  { kind: "discord", label: "Discord", hint: "username", url: null },
  { kind: "website", label: "Website", hint: "https://…", url: (v) => v },
];

export function connectionInfo(kind: string): ConnectionInfo | undefined {
  return CONNECTIONS.find((c) => c.kind === kind);
}

/** Link to open for a connection, or null when it is text only or not safe to open. */
export function connectionLink(kind: string, value: string): string | null {
  const info = connectionInfo(kind);
  if (!info?.url) return null;
  const link = info.url(value.trim());
  return /^https:\/\//i.test(link) ? link : null;
}
