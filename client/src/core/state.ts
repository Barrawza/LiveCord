import { OFFLINE, toPresence } from "./presence";
import type { Channel, Friends, Guild, Message, PresenceInfo, ServerEvent, Session, User, VoiceFlags } from "./types";

export type Selection =
  | { kind: "guild"; guildId: number; channelId: number | null }
  | { kind: "dm"; channelId: number | null };

export type ConnectionStatus = "idle" | "connecting" | "open" | "reconnecting";

export interface VoiceSession {
  channelId: number;
  muted: boolean;
  /** Deafened = nobody can be heard (and the microphone is muted too). */
  deafened: boolean;
  /** I am sharing my screen. */
  sharing: boolean;
  /** When the call started for me (ms since epoch), for the call-length timer. */
  startedAt: number;
}

export interface PingInfo {
  /** Round trip to the LiveCord server in ms. */
  server: number | null;
  /** Round trip to the other people in the call (worst one) in ms. */
  peer: number | null;
}

export const noFriends: Friends = { friends: [], incoming: [], outgoing: [] };

export interface State {
  session: Session | null;
  connection: ConnectionStatus;
  guilds: Guild[];
  dms: Channel[];
  messages: Record<number, Message[]>;
  /** Channels whose history has been fetched at least once. */
  loaded: Record<number, boolean>;
  /** Pinned messages per chat, newest pin first (only for chats whose pins were opened). */
  pins: Record<number, Message[]>;
  /** True when older history may still exist for a channel. */
  hasMore: Record<number, boolean>;
  online: Record<number, boolean>;
  /** idle / mobile / playing-a-game details for everyone we know about */
  presence: Record<number, PresenceInfo>;
  friends: Friends;
  /** people I blocked */
  blocked: number[];
  /** people I ignore (their messages are hidden on this PC only) */
  ignored: number[];
  /** people I muted for myself in calls (only on this PC) */
  mutedUsers: number[];
  /** people currently talking in my call */
  speaking: number[];
  /** who is muted / deafened in the calls I can see */
  voiceFlags: Record<number, VoiceFlags>;
  /** people whose shared screen I can watch (includes me when I share) */
  screens: number[];
  ping: PingInfo;
  /** channel id -> user id -> expiry timestamp (ms) */
  typing: Record<number, Record<number, number>>;
  /** voice channel id -> users in it */
  voice: Record<number, number[]>;
  unread: Record<number, number>;
  selection: Selection | null;
  myVoice: VoiceSession | null;
  /** Someone started a call in a DM / group chat and we have not answered yet. */
  incomingCall: { channelId: number; from: number } | null;
  notice: string | null;
}

export const TYPING_TTL_MS = 4000;

export const initialState: State = {
  session: null,
  connection: "idle",
  guilds: [],
  dms: [],
  messages: {},
  loaded: {},
  pins: {},
  hasMore: {},
  online: {},
  presence: {},
  friends: noFriends,
  blocked: [],
  ignored: [],
  mutedUsers: [],
  speaking: [],
  voiceFlags: {},
  screens: [],
  ping: { server: null, peer: null },
  typing: {},
  voice: {},
  unread: {},
  selection: null,
  myVoice: null,
  incomingCall: null,
  notice: null,
};

export type Action =
  | { type: "session"; session: Session | null }
  | { type: "connection"; status: ConnectionStatus }
  | { type: "loaded"; guilds: Guild[]; dms: Channel[] }
  | { type: "guild_upsert"; guild: Guild }
  | { type: "dm_upsert"; channel: Channel }
  | { type: "history"; channelId: number; messages: Message[]; older: boolean; pageSize: number }
  | { type: "message_local"; message: Message }
  | { type: "pins_loaded"; channelId: number; pins: Message[] }
  | { type: "select"; selection: Selection | null }
  | { type: "event"; event: ServerEvent; now: number }
  | { type: "my_voice"; voice: VoiceSession | null }
  | { type: "dismiss_call" }
  | { type: "friends"; friends: Friends }
  | { type: "blocked"; ids: number[] }
  | { type: "ignored"; ids: number[] }
  | { type: "muted_users"; ids: number[] }
  | { type: "speaking"; ids: number[] }
  | { type: "screens"; ids: number[] }
  | { type: "ping"; ping: PingInfo }
  | { type: "notice"; message: string | null }
  | { type: "reset" };

function upsertById<T extends { id: number }>(list: T[], item: T): T[] {
  return list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];
}

function appendMessage(list: Message[] | undefined, m: Message): Message[] {
  const cur = list ?? [];
  if (cur.some((x) => x.id === m.id)) return cur;
  return [...cur, m].sort((a, b) => a.id - b.id);
}

export function currentChannelId(sel: Selection | null): number | null {
  return sel ? sel.channelId : null;
}

export function findChannel(state: State, channelId: number): Channel | undefined {
  for (const g of state.guilds) {
    const c = g.channels.find((c) => c.id === channelId);
    if (c) return c;
  }
  return state.dms.find((c) => c.id === channelId);
}

export function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "reset":
      return { ...initialState };
    case "session":
      return { ...initialState, session: action.session };
    case "connection":
      return { ...state, connection: action.status };
    case "notice":
      return { ...state, notice: action.message };
    case "loaded":
      return { ...state, guilds: action.guilds, dms: action.dms };
    case "guild_upsert":
      return { ...state, guilds: upsertById(state.guilds, action.guild) };
    case "dm_upsert":
      return { ...state, dms: upsertById(state.dms, action.channel) };
    case "history": {
      const existing = state.messages[action.channelId] ?? [];
      const merged = [...action.messages, ...existing].filter(
        (m, i, arr) => arr.findIndex((x) => x.id === m.id) === i,
      );
      merged.sort((a, b) => a.id - b.id);
      return {
        ...state,
        messages: { ...state.messages, [action.channelId]: merged },
        loaded: { ...state.loaded, [action.channelId]: true },
        hasMore: {
          ...state.hasMore,
          // Only a full page proves there may be more; keep the old answer for the first load of an empty page.
          [action.channelId]: action.messages.length >= action.pageSize,
        },
      };
    }
    case "pins_loaded":
      return { ...state, pins: { ...state.pins, [action.channelId]: action.pins } };
    case "message_local":
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.message.channel_id]: appendMessage(state.messages[action.message.channel_id], action.message),
        },
      };
    case "select": {
      const cid = currentChannelId(action.selection);
      const unread = { ...state.unread };
      if (cid !== null) delete unread[cid];
      return { ...state, selection: action.selection, unread };
    }
    case "my_voice":
      return {
        ...state,
        myVoice: action.voice,
        // leaving a call clears everything that only makes sense inside it
        ...(action.voice ? {} : { speaking: [], screens: [], ping: { server: state.ping.server, peer: null } }),
        // answering (or starting) a call ends any ringing for that chat
        incomingCall:
          action.voice && state.incomingCall?.channelId === action.voice.channelId ? null : state.incomingCall,
      };
    case "dismiss_call":
      return { ...state, incomingCall: null };
    case "friends":
      return { ...state, friends: action.friends };
    case "blocked":
      return { ...state, blocked: action.ids };
    case "ignored":
      return { ...state, ignored: action.ids };
    case "muted_users":
      return { ...state, mutedUsers: action.ids };
    case "speaking":
      return { ...state, speaking: action.ids };
    case "screens":
      return { ...state, screens: action.ids };
    case "ping":
      return { ...state, ping: action.ping };
    case "event":
      return applyEvent(state, action.event, action.now);
  }
}

function applyEvent(state: State, ev: ServerEvent, now: number): State {
  switch (ev.t) {
    case "ready": {
      const online: Record<number, boolean> = {};
      for (const id of ev.online) online[id] = true;
      const voice: Record<number, number[]> = {};
      for (const [cid, users] of Object.entries(ev.voice)) voice[Number(cid)] = users;
      const presence: Record<number, PresenceInfo> = {};
      for (const id of ev.online) presence[id] = toPresence({ online: true });
      for (const p of ev.presence ?? []) presence[p.user_id] = toPresence(p);
      const voiceFlags: Record<number, VoiceFlags> = {};
      for (const [uid, f] of Object.entries(ev.voice_flags ?? {})) voiceFlags[Number(uid)] = f;
      return { ...state, online, presence, voice, voiceFlags };
    }
    case "presence":
      return {
        ...state,
        online: { ...state.online, [ev.user_id]: ev.online },
        presence: { ...state.presence, [ev.user_id]: ev.online ? toPresence(ev) : OFFLINE },
      };
    case "message_create": {
      const m = ev.message;
      const mine = state.session?.user.id === m.author.id;
      const isOpen = currentChannelId(state.selection) === m.channel_id;
      const typing = { ...(state.typing[m.channel_id] ?? {}) };
      delete typing[m.author.id];
      return {
        ...state,
        // Only append to channels whose history is loaded; otherwise the first load fetches it.
        messages: state.loaded[m.channel_id]
          ? { ...state.messages, [m.channel_id]: appendMessage(state.messages[m.channel_id], m) }
          : state.messages,
        typing: { ...state.typing, [m.channel_id]: typing },
        unread: !mine && !isOpen ? { ...state.unread, [m.channel_id]: (state.unread[m.channel_id] ?? 0) + 1 } : state.unread,
      };
    }
    case "typing":
      return {
        ...state,
        typing: {
          ...state.typing,
          [ev.channel_id]: { ...(state.typing[ev.channel_id] ?? {}), [ev.user_id]: now + TYPING_TTL_MS },
        },
      };
    case "channel_create": {
      const gid = ev.channel.guild_id;
      return {
        ...state,
        guilds: state.guilds.map((g) =>
          g.id === gid ? { ...g, channels: upsertById(g.channels, ev.channel) } : g,
        ),
      };
    }
    case "dm_create":
      return { ...state, dms: upsertById(state.dms, ev.channel) };
    case "channel_update":
      return { ...state, dms: upsertById(state.dms, ev.channel) };
    case "channel_remove": {
      const { [ev.channel_id]: _m, ...messages } = state.messages;
      const { [ev.channel_id]: _p, ...pins } = state.pins;
      const sel = state.selection;
      const wasOpen = currentChannelId(sel) === ev.channel_id;
      return {
        ...state,
        dms: state.dms.filter((d) => d.id !== ev.channel_id),
        messages,
        pins,
        selection: wasOpen ? { kind: "dm", channelId: null } : sel,
      };
    }
    case "pin_update": {
      const cid = ev.channel_id;
      const flag = (m: Message): Message => (m.id === ev.message.id ? { ...m, pinned: ev.pinned } : m);
      const known = state.pins[cid];
      let pins = state.pins;
      if (known) {
        const rest = known.filter((m) => m.id !== ev.message.id);
        pins = { ...state.pins, [cid]: ev.pinned ? [ev.message, ...rest] : rest };
      }
      return {
        ...state,
        pins,
        messages: state.messages[cid] ? { ...state.messages, [cid]: state.messages[cid].map(flag) } : state.messages,
      };
    }
    case "guild_member_join":
      return {
        ...state,
        guilds: state.guilds.map((g) =>
          g.id === ev.guild_id ? { ...g, members: upsertById<User>(g.members, ev.user) } : g,
        ),
      };
    case "voice_state": {
      const voice = { ...state.voice };
      if (ev.users.length === 0) delete voice[ev.channel_id];
      else voice[ev.channel_id] = ev.users;
      // the caller hung up before anyone answered: stop ringing
      const ringing = state.incomingCall;
      const stillRinging = ringing && (ringing.channelId !== ev.channel_id || ev.users.length > 0);
      // flags of people in this room are replaced by what the server says; others keep theirs
      const voiceFlags = { ...state.voiceFlags };
      for (const u of state.voice[ev.channel_id] ?? []) delete voiceFlags[u];
      for (const [uid, f] of Object.entries(ev.flags ?? {})) voiceFlags[Number(uid)] = f;
      return { ...state, voice, voiceFlags, incomingCall: stillRinging ? ringing : null };
    }
    case "call_ring":
      // never interrupt someone who is already in a call
      if (state.myVoice) return state;
      return { ...state, incomingCall: { channelId: ev.channel_id, from: ev.from } };
    case "user_update": {
      const u = ev.user;
      const swap = (x: User): User => (x.id === u.id ? { ...x, ...u } : x);
      return {
        ...state,
        session: state.session && state.session.user.id === u.id ? { ...state.session, user: swap(state.session.user) } : state.session,
        guilds: state.guilds.map((g) => ({ ...g, members: g.members.map(swap) })),
        dms: state.dms.map((d) => (d.members ? { ...d, members: d.members.map(swap) } : d)),
        messages: Object.fromEntries(
          Object.entries(state.messages).map(([cid, list]) => [
            cid,
            list.map((m) => (m.author.id === u.id ? { ...m, author: swap(m.author) } : m)),
          ]),
        ),
      };
    }
    case "voice_error":
      return { ...state, notice: ev.message, myVoice: null };
    case "voice_signal":
    case "pong":
    case "friend_update":
      return state;
  }
}

/** Users currently typing in a channel (excluding expired entries and the current user). */
export function typingUsers(state: State, channelId: number, now: number): number[] {
  const t = state.typing[channelId] ?? {};
  const me = state.session?.user.id;
  return Object.entries(t)
    .filter(([uid, exp]) => exp > now && Number(uid) !== me)
    .map(([uid]) => Number(uid));
}

/** Look a user up in whatever the client already knows (servers, chats, own session). */
export function findUser(state: State, userId: number): User | undefined {
  if (state.session?.user.id === userId) return state.session.user;
  for (const g of state.guilds) {
    const u = g.members.find((m) => m.id === userId);
    if (u) return u;
  }
  for (const d of state.dms) {
    const u = d.members?.find((m) => m.id === userId);
    if (u) return u;
  }
  return undefined;
}

/** Nickname if the person set one, otherwise their username. */
export function displayName(u: Pick<User, "username" | "nickname">): string {
  return u.nickname?.trim() || u.username;
}

/** Name to show for a user id (nickname first), using whatever the client already knows. */
export function userName(state: State, userId: number): string {
  const u = findUser(state, userId);
  return u ? displayName(u) : `user ${userId}`;
}
