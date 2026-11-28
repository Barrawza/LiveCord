export interface User {
  id: number;
  username: string;
  /** Profile photo version (changes whenever the photo changes); null/absent = no photo. */
  avatar?: number | null;
  /** Optional display name chosen by the user; shown instead of the username. */
  nickname?: string | null;
}

export interface PresenceInfo {
  online: boolean;
  idle: boolean;
  mobile: boolean;
  /** The game / activity the person is playing, if they share it. */
  activity: string | null;
  /** Do Not Disturb: shown as a red dot. */
  dnd: boolean;
}

export type ConnectionKind =
  | "twitter"
  | "instagram"
  | "youtube"
  | "twitch"
  | "github"
  | "tiktok"
  | "steam"
  | "reddit"
  | "discord"
  | "facebook"
  | "website";

export interface ProfileConnection {
  kind: string;
  value: string;
}

export type Friendship = "none" | "friends" | "pending_in" | "pending_out";

export interface Profile {
  user: User;
  bio: string;
  connections: ProfileConnection[];
  mutual_friends: User[];
  mutual_guilds: { id: number; name: string }[];
  friendship: Friendship;
  /** True when the viewer has blocked this person. */
  blocked: boolean;
}

export interface Friends {
  friends: User[];
  incoming: User[];
  outgoing: User[];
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
  /** Every file of the message (older servers only send `attachment`). */
  attachments?: Attachment[];
  /** The message this one answers (a short quote), or null. */
  reply_to?: ReplyPreview | null;
  pinned?: boolean;
}

export interface ReplyPreview {
  id: number;
  /** Missing when the original no longer exists. */
  author?: User;
  content?: string;
  has_attachment?: boolean;
  missing?: boolean;
}

export function attachmentsOf(m: Pick<Message, "attachment" | "attachments">): Attachment[] {
  return m.attachments?.length ? m.attachments : m.attachment ? [m.attachment] : [];
}

export interface VoiceFlags {
  muted: boolean;
  deafened: boolean;
}

export type ChannelKind = "text" | "voice" | "dm" | "group";

export interface Channel {
  id: number;
  guild_id: number | null;
  kind: ChannelKind;
  name: string;
  /** Only present for dm/group channels. */
  members?: User[];
  /** Groups only: the person who made the group (its admin). */
  owner_id?: number | null;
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
  | {
      t: "ready";
      user: User;
      online: number[];
      presence?: { user_id: number; online: boolean; idle?: boolean; mobile?: boolean; activity?: string | null; dnd?: boolean }[];
      voice: Record<string, number[]>;
      voice_flags?: Record<string, VoiceFlags>;
    }
  | { t: "message_create"; message: Message }
  | { t: "presence"; user_id: number; online: boolean; idle?: boolean; mobile?: boolean; activity?: string | null; dnd?: boolean }
  | { t: "pong"; ts: number }
  | { t: "friend_update"; user_id: number; friendship: Friendship }
  | { t: "typing"; channel_id: number; user_id: number }
  | { t: "channel_create"; channel: Channel }
  | { t: "dm_create"; channel: Channel }
  | { t: "channel_update"; channel: Channel }
  | { t: "channel_remove"; channel_id: number }
  | { t: "pin_update"; channel_id: number; message: Message; pinned: boolean }
  | { t: "guild_member_join"; guild_id: number; user: User }
  | { t: "voice_state"; channel_id: number; users: number[]; flags?: Record<string, VoiceFlags> }
  | { t: "voice_signal"; from: number; data: unknown }
  | { t: "voice_error"; message: string }
  | { t: "user_update"; user: User }
  | { t: "call_ring"; channel_id: number; from: number };

/** Messages the client sends over the WebSocket. */
export type ClientEvent =
  | { t: "typing"; channel_id: number }
  | { t: "ping"; ts: number }
  | { t: "status"; idle: boolean }
  | { t: "activity"; name: string | null }
  | { t: "dnd"; on: boolean }
  | { t: "voice_flags"; muted: boolean; deafened: boolean }
  | { t: "voice_join"; channel_id: number }
  | { t: "voice_leave" }
  | { t: "voice_signal"; to: number; data: unknown };
