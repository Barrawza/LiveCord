export interface User {
  id: number;
  username: string;
  /** Profile photo version (changes whenever the photo changes); null/absent = no photo. */
  avatar?: number | null;
}

export interface Attachment {
  id: number;
  filename: string;
  mime: string;
  size: number;
}

export interface Message {
  id: number;
  channel_id: number;
  content: string;
  created_at: number;
  author: User;
  attachment: Attachment | null;
}

export type ChannelKind = "text" | "voice" | "dm" | "group";

export interface Channel {
  id: number;
  guild_id: number | null;
  kind: ChannelKind;
  name: string;
  /** Only present for dm/group channels. */
  members?: User[];
}

export interface GuildSummary {
  id: number;
  name: string;
  owner_id: number;
}

export interface Guild extends GuildSummary {
  channels: Channel[];
  members: User[];
}

export interface Session {
  baseUrl: string;
  token: string;
  user: User;
}

/** Events pushed by the server over the WebSocket. */
export type ServerEvent =
  | { t: "ready"; user: User; online: number[]; voice: Record<string, number[]> }
  | { t: "message_create"; message: Message }
  | { t: "presence"; user_id: number; online: boolean }
  | { t: "typing"; channel_id: number; user_id: number }
  | { t: "channel_create"; channel: Channel }
  | { t: "dm_create"; channel: Channel }
  | { t: "guild_member_join"; guild_id: number; user: User }
  | { t: "voice_state"; channel_id: number; users: number[] }
  | { t: "voice_signal"; from: number; data: unknown }
  | { t: "voice_error"; message: string }
  | { t: "user_update"; user: User }
  | { t: "call_ring"; channel_id: number; from: number };

/** Messages the client sends over the WebSocket. */
export type ClientEvent =
  | { t: "typing"; channel_id: number }
  | { t: "voice_join"; channel_id: number }
  | { t: "voice_leave" }
  | { t: "voice_signal"; to: number; data: unknown };
