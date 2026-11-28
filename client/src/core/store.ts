import { Api, ApiError, authenticate, normalizeServerUrl, wsUrl, type ServerConfig } from "./api";
import { type AudioSettings, loadAudioSettings, saveAudioSettings } from "./audio";
import { ChatSocket } from "./connection";
import { IdleMonitor, looksMobile, type IdleSource } from "./presence";
import {
  type Action,
  type ConnectionStatus,
  type Selection,
  type State,
  findChannel,
  initialState,
  reduce,
} from "./state";
import type { Channel, Message, Profile, ProfileConnection, ServerEvent, Session, User } from "./types";
import { playMessageSound } from "./sfx";
import type { ScreenQuality } from "./screen";
import { VoiceManager, type VoiceDeps, type VoiceLike } from "./voice";

export interface StoreDeps {
  WebSocketImpl?: typeof WebSocket;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  now?: () => number;
  createVoice?: (deps: VoiceDeps) => VoiceLike;
  /** Where to listen for keyboard/mouse activity (default: the window). null = no idle detection. */
  idleSource?: IdleSource | null;
  /** "mobile" marks this connection as a phone (default: guessed from the browser). */
  client?: "desktop" | "mobile";
  /** How often the server round trip is measured (ms). */
  pingEveryMs?: number;
  /** Plays the "new message" sound (default: a synthesised pop). */
  messageSound?: () => void;
}

// kept from the first version so people stay signed in after the rename to LiveCord
const SESSION_KEY = "discordlite.session";
const IGNORED_KEY = "livecord.ignored";
const MUTED_USERS_KEY = "livecord.muted-users";
const PAGE_SIZE = 50;

function readIds(storage: StoreDeps["storage"], key: string): number[] {
  try {
    const v: unknown = JSON.parse(storage?.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
  } catch {
    return [];
  }
}

function writeIds(storage: StoreDeps["storage"], key: string, ids: number[]): void {
  try {
    storage?.setItem(key, JSON.stringify(ids));
  } catch {
    /* just not remembered */
  }
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong";
}

/** Framework-free application store. React subscribes through useSyncExternalStore. */
export class Store {
  private state: State = initialState;
  private listeners = new Set<() => void>();
  private api: Api | null = null;
  private socket: ChatSocket | null = null;
  private voice: VoiceLike | null = null;
  private lastTyping: { channelId: number; at: number } | null = null;
  private wasOpen = false;
  private audio: AudioSettings;
  private audioListeners = new Set<() => void>();
  private cfg: Promise<ServerConfig> | null = null;
  private idleMonitor: IdleMonitor | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private callTimer: ReturnType<typeof setInterval> | null = null;
  private idle = false;
  private activity: string | null = null;
  private mutedBeforeDeafen = false;
  private ignored: number[];
  private mutedUsers: number[];
  private notify = { sound: true, dnd: false };

  constructor(private readonly deps: StoreDeps = {}) {
    this.audio = loadAudioSettings(deps.storage);
    this.ignored = readIds(deps.storage, IGNORED_KEY);
    this.mutedUsers = readIds(deps.storage, MUTED_USERS_KEY);
  }

  // ---------- microphone settings ----------

  getAudio = (): AudioSettings => this.audio;

  subscribeAudio = (fn: () => void): (() => void) => {
    this.audioListeners.add(fn);
    return () => this.audioListeners.delete(fn);
  };

  /** Save new microphone settings and apply them to a call that is already running. */
  async setAudio(next: AudioSettings): Promise<void> {
    this.audio = next;
    saveAudioSettings(this.deps.storage, next);
    this.audioListeners.forEach((l) => l());
    await this.voice?.updateAudio?.(next);
  }

  /** Server settings (GIF key); fetched once per session. */
  serverConfig(): Promise<ServerConfig> {
    if (!this.cfg) {
      const api = this.requireApi();
      this.cfg = api.config().catch((e) => {
        this.cfg = null;
        throw e;
      });
    }
    return this.cfg;
  }

  // ---------- profile ----------

  async setAvatar(photo: Blob): Promise<void> {
    const user = await this.requireApi().setAvatar(photo);
    this.dispatch({ type: "event", event: { t: "user_update", user }, now: this.now() });
  }

  async removeAvatar(): Promise<void> {
    const user = await this.requireApi().deleteAvatar();
    this.dispatch({ type: "event", event: { t: "user_update", user }, now: this.now() });
  }

  // ---------- profiles, friends, safety ----------

  getProfile(userId: number): Promise<Profile> {
    return this.requireApi().profile(userId);
  }

  async saveProfile(p: { nickname: string; bio: string; connections: ProfileConnection[] }): Promise<void> {
    const user: User = await this.requireApi().saveProfile(p);
    this.dispatch({ type: "event", event: { t: "user_update", user }, now: this.now() });
  }

  async changePassword(current: string, next: string): Promise<void> {
    await this.requireApi().changePassword(current, next);
  }

  async loadSocial(): Promise<void> {
    const api = this.api;
    if (!api) return;
    const [friends, blocked] = await Promise.all([api.friends(), api.blocks()]);
    this.dispatch({ type: "friends", friends });
    this.dispatch({ type: "blocked", ids: blocked });
  }

  async requestFriend(userId: number): Promise<void> {
    await this.requireApi().requestFriend(userId);
    await this.loadSocial();
  }

  async acceptFriend(userId: number): Promise<void> {
    await this.requireApi().acceptFriend(userId);
    await this.loadSocial();
  }

  async removeFriend(userId: number): Promise<void> {
    await this.requireApi().removeFriend(userId);
    await this.loadSocial();
  }

  async setBlocked(userId: number, on: boolean): Promise<void> {
    const api = this.requireApi();
    if (on) await api.block(userId);
    else await api.unblock(userId);
    await this.loadSocial();
  }

  async reportUser(userId: number, reason: string, messageId?: number): Promise<void> {
    await this.requireApi().report(userId, reason, messageId);
  }

  /** Hide (or show again) a person's messages on this PC only. */
  setIgnored(userId: number, on: boolean): void {
    this.ignored = on ? [...new Set([...this.ignored, userId])] : this.ignored.filter((x) => x !== userId);
    writeIds(this.deps.storage, IGNORED_KEY, this.ignored);
    this.dispatch({ type: "ignored", ids: this.ignored });
  }

  searchMessages(channelId: number, q: string): Promise<Message[]> {
    return this.requireApi().searchMessages(channelId, q);
  }

  // ---------- notifications ----------

  /** Message sound on/off and Do Not Disturb (kept in the preferences, applied here). */
  setNotifyPrefs(sound: boolean, dnd: boolean): void {
    const dndChanged = dnd !== this.notify.dnd;
    this.notify = { sound, dnd };
    if (dndChanged) this.socket?.send({ t: "dnd", on: dnd });
  }

  // ---------- presence ----------

  /** Tell everyone which game I am playing (null = nothing). */
  setActivity(name: string | null): void {
    const clean = name?.trim() || null;
    if (clean === this.activity) return;
    this.activity = clean;
    this.socket?.send({ t: "activity", name: clean });
  }

  // ---------- calls ----------

  /** Start (or join) the call of a DM / group chat. */
  async callChannel(channelId: number): Promise<void> {
    await this.joinVoice(channelId);
  }

  async answerCall(): Promise<void> {
    const call = this.state.incomingCall;
    if (!call) return;
    this.dispatch({ type: "dismiss_call" });
    await this.selectChannel({ kind: "dm", channelId: call.channelId });
    await this.joinVoice(call.channelId);
  }

  declineCall(): void {
    this.dispatch({ type: "dismiss_call" });
  }

  getState = (): State => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private dispatch(action: Action): void {
    this.state = reduce(this.state, action);
    this.listeners.forEach((l) => l());
  }

  getApi(): Api | null {
    return this.api;
  }

  // ---------- session ----------

  async signIn(serverInput: string, mode: "login" | "register", username: string, password: string): Promise<void> {
    const baseUrl = normalizeServerUrl(serverInput);
    const session = await authenticate(baseUrl, mode, username.trim(), password);
    await this.start(session);
  }

  /** Resume a saved session. Returns false when there is none or it is no longer valid. */
  async restore(): Promise<boolean> {
    const raw = this.deps.storage?.getItem(SESSION_KEY);
    if (!raw) return false;
    try {
      const saved = JSON.parse(raw) as Session;
      const user = await new Api(saved.baseUrl, saved.token).me();
      await this.start({ ...saved, user });
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) this.deps.storage?.removeItem(SESSION_KEY);
      return false;
    }
  }

  private async start(session: Session): Promise<void> {
    this.stop();
    this.deps.storage?.setItem(SESSION_KEY, JSON.stringify(session));
    this.api = new Api(session.baseUrl, session.token);
    this.dispatch({ type: "session", session });
    this.dispatch({ type: "ignored", ids: this.ignored });
    this.dispatch({ type: "muted_users", ids: this.mutedUsers });
    const client = this.deps.client ?? (typeof navigator !== "undefined" && looksMobile(navigator.userAgent) ? "mobile" : "desktop");
    this.socket = new ChatSocket(
      wsUrl(session.baseUrl, session.token, client),
      {
        onEvent: (ev) => this.onServerEvent(ev),
        onStatus: (s) => this.onStatus(s),
      },
      this.deps.WebSocketImpl,
    );
    this.socket.connect();
    this.startMonitors();
    await this.refresh();
  }

  private startMonitors(): void {
    this.stopMonitors();
    const source = this.deps.idleSource !== undefined ? this.deps.idleSource : typeof window !== "undefined" ? window : null;
    if (source) {
      this.idleMonitor = new IdleMonitor(
        (idle) => {
          this.idle = idle;
          this.socket?.send({ t: "status", idle });
        },
        { source, now: () => this.now(), hasActivity: () => this.activity !== null },
      );
      this.idleMonitor.start();
    }
    this.pingTimer = setInterval(() => this.socket?.send({ t: "ping", ts: this.now() }), this.deps.pingEveryMs ?? 5000);
  }

  private stopMonitors(): void {
    this.idleMonitor?.stop();
    this.idleMonitor = null;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.stopCallTimer();
  }

  private stopCallTimer(): void {
    if (this.callTimer) clearInterval(this.callTimer);
    this.callTimer = null;
  }

  private stop(): void {
    this.stopMonitors();
    this.idle = false;
    this.activity = null;
    this.socket?.close();
    this.socket = null;
    this.voice?.dispose();
    this.voice = null;
    this.wasOpen = false;
    this.cfg = null;
  }

  async logout(): Promise<void> {
    const api = this.api;
    this.stop();
    this.api = null;
    this.deps.storage?.removeItem(SESSION_KEY);
    this.dispatch({ type: "reset" });
    try {
      await api?.logout();
    } catch {
      /* the local session is gone either way */
    }
  }

  private onStatus(status: ConnectionStatus): void {
    this.dispatch({ type: "connection", status });
    if (status === "open") {
      // a new connection starts out "active": say so again if we are idle or playing something
      if (this.idle) this.socket?.send({ t: "status", idle: true });
      if (this.activity) this.socket?.send({ t: "activity", name: this.activity });
      if (this.notify.dnd) this.socket?.send({ t: "dnd", on: true });
      this.socket?.send({ t: "ping", ts: this.now() });
      // After a reconnect, catch up on anything missed while offline.
      if (this.wasOpen) void this.refresh().catch(() => undefined);
      this.wasOpen = true;
    } else if (status === "reconnecting" && this.state.myVoice) {
      // The server removes us from voice when the socket drops.
      this.voice?.dispose();
      this.stopCallTimer();
      this.dispatch({ type: "my_voice", voice: null });
    }
  }

  private onServerEvent(ev: ServerEvent): void {
    this.dispatch({ type: "event", event: ev, now: this.now() });
    if (ev.t === "voice_state") this.voice?.handleState(ev.channel_id, ev.users);
    else if (ev.t === "voice_signal") void this.voice?.handleSignal(ev.from, ev.data);
    else if (ev.t === "voice_error") {
      this.voice?.dispose();
      this.stopCallTimer();
    } else if (ev.t === "channel_remove") {
      if (this.state.myVoice?.channelId === ev.channel_id) this.leaveVoice();
    } else if (ev.t === "pong") {
      this.dispatch({ type: "ping", ping: { ...this.state.ping, server: Math.max(0, this.now() - ev.ts) } });
    } else if (ev.t === "friend_update") void this.loadSocial().catch(() => undefined);
    else if (ev.t === "message_create") {
      const m = ev.message;
      const mine = m.author.id === this.state.session?.user.id;
      const hidden = this.state.ignored.includes(m.author.id) || this.state.blocked.includes(m.author.id);
      if (!mine && !hidden && this.notify.sound && !this.notify.dnd) (this.deps.messageSound ?? (() => void playMessageSound()))();
    }
  }

  // ---------- data loading ----------

  async refresh(): Promise<void> {
    const api = this.api;
    if (!api) return;
    const [summaries, dms] = await Promise.all([api.guilds(), api.dms()]);
    const guilds = await Promise.all(summaries.map((g) => api.guild(g.id)));
    this.dispatch({ type: "loaded", guilds, dms });
    void this.loadSocial().catch(() => undefined);
    const sel = this.state.selection;
    if (!sel) {
      const first = guilds[0];
      if (first) await this.selectGuild(first.id);
    } else if (sel.channelId !== null) {
      await this.loadMessages(sel.channelId, true);
    }
  }

  async loadMessages(channelId: number, force = false): Promise<void> {
    const api = this.api;
    if (!api) return;
    if (this.state.loaded[channelId] && !force) return;
    const messages = await api.messages(channelId, undefined, PAGE_SIZE);
    this.dispatch({ type: "history", channelId, messages, older: false, pageSize: PAGE_SIZE });
  }

  async loadOlder(channelId: number): Promise<void> {
    const api = this.api;
    const current = this.state.messages[channelId];
    if (!api || !current?.length) return;
    const messages = await api.messages(channelId, current[0].id, PAGE_SIZE);
    this.dispatch({ type: "history", channelId, messages, older: true, pageSize: PAGE_SIZE });
  }

  // ---------- navigation ----------

  async selectGuild(guildId: number): Promise<void> {
    const guild = this.state.guilds.find((g) => g.id === guildId);
    if (!guild) return;
    const remembered = this.state.selection;
    const keep =
      remembered?.kind === "guild" && remembered.guildId === guildId ? remembered.channelId : null;
    const channel = guild.channels.find((c) => c.id === keep) ?? guild.channels.find((c) => c.kind === "text");
    await this.selectChannel({ kind: "guild", guildId, channelId: channel?.id ?? null });
  }

  async showDms(): Promise<void> {
    const sel = this.state.selection;
    const keep = sel?.kind === "dm" ? sel.channelId : null;
    await this.selectChannel({ kind: "dm", channelId: keep ?? this.state.dms[0]?.id ?? null });
  }

  async selectChannel(selection: Selection): Promise<void> {
    this.dispatch({ type: "select", selection });
    if (selection.channelId === null) return;
    const ch = findChannel(this.state, selection.channelId);
    if (ch && ch.kind !== "voice") await this.loadMessages(selection.channelId);
  }

  // ---------- actions ----------

  async createGuild(name: string): Promise<void> {
    const guild = await this.requireApi().createGuild(name);
    this.dispatch({ type: "guild_upsert", guild });
    await this.selectGuild(guild.id);
  }

  async joinGuild(code: string): Promise<void> {
    const guild = await this.requireApi().joinGuild(code);
    this.dispatch({ type: "guild_upsert", guild });
    await this.selectGuild(guild.id);
  }

  async createChannel(guildId: number, name: string, kind: "text" | "voice"): Promise<void> {
    const channel = await this.requireApi().createChannel(guildId, name, kind);
    // The server also pushes channel_create; upserting here keeps the UI instant and idempotent.
    this.dispatch({ type: "event", event: { t: "channel_create", channel }, now: this.now() });
  }

  async createInvite(guildId: number): Promise<string> {
    return (await this.requireApi().createInvite(guildId)).code;
  }

  async loadPins(channelId: number): Promise<void> {
    const pins = await this.requireApi().pins(channelId);
    this.dispatch({ type: "pins_loaded", channelId, pins });
  }

  /** Pin or unpin; the server pushes `pin_update` to everyone in the chat, so state follows from that. */
  async setPinned(channelId: number, messageId: number, pinned: boolean): Promise<void> {
    const api = this.requireApi();
    const message = await (pinned ? api.pin(channelId, messageId) : api.unpin(channelId, messageId));
    this.dispatch({ type: "event", event: { t: "pin_update", channel_id: channelId, message, pinned }, now: this.now() });
  }

  async addGroupMembers(channelId: number, userIds: number[]): Promise<void> {
    const channel = await this.requireApi().addGroupMembers(channelId, userIds);
    this.dispatch({ type: "event", event: { t: "channel_update", channel }, now: this.now() });
  }

  /** The admin removes someone, or a member leaves (their own id). */
  async removeGroupMember(channelId: number, userId: number): Promise<void> {
    const channel = await this.requireApi().removeGroupMember(channelId, userId);
    if (userId === this.state.session?.user.id) {
      this.dispatch({ type: "event", event: { t: "channel_remove", channel_id: channelId }, now: this.now() });
    } else {
      this.dispatch({ type: "event", event: { t: "channel_update", channel }, now: this.now() });
    }
  }

  async openDm(userIds: number[], name?: string): Promise<Channel> {
    const channel = await this.requireApi().createDm(userIds, name);
    this.dispatch({ type: "dm_upsert", channel });
    await this.selectChannel({ kind: "dm", channelId: channel.id });
    return channel;
  }

  async sendMessage(channelId: number, content: string, files?: File | File[], onProgress?: (fraction: number) => void, replyTo?: number): Promise<Message> {
    const api = this.requireApi();
    const list = files ? (Array.isArray(files) ? files : [files]) : [];
    const ids: number[] = [];
    for (let i = 0; i < list.length; i++) {
      // one overall progress bar across all files
      const part = onProgress ? (f: number) => onProgress((i + f) / list.length) : undefined;
      const att = await (part ? api.uploadWithProgress(list[i], part) : api.upload(list[i]));
      ids.push(att.id);
    }
    const message = await api.sendMessage(channelId, content, ids, replyTo);
    // The server clears the typing indicator when a message arrives, so the next keystroke must re-announce it.
    this.lastTyping = null;
    this.dispatch({ type: "message_local", message });
    return message;
  }

  /** Throttled per channel: one event every 3s while typing in the same channel. */
  notifyTyping(channelId: number): void {
    const t = this.now();
    const last = this.lastTyping;
    if (last && last.channelId === channelId && t - last.at < 3000) return;
    if (this.socket?.send({ t: "typing", channel_id: channelId })) this.lastTyping = { channelId, at: t };
  }

  setNotice(message: string | null): void {
    this.dispatch({ type: "notice", message });
  }

  // ---------- voice ----------

  async joinVoice(channelId: number): Promise<void> {
    const session = this.state.session;
    if (!session || !this.socket) return;
    if (this.state.myVoice?.channelId === channelId) return;
    if (this.state.myVoice) this.leaveVoice();
    const create = this.deps.createVoice ?? ((d: VoiceDeps) => new VoiceManager(d));
    const voice = create({
      myId: session.user.id,
      send: (ev) => void this.socket?.send(ev),
      onError: (m) => this.setNotice(m),
      audio: () => this.audio,
      mutedUsers: () => this.mutedUsers,
      onSpeaking: (ids) => this.dispatch({ type: "speaking", ids }),
      onScreens: (ids) => this.dispatch({ type: "screens", ids }),
      onScreenEnded: () => {
        const mv = this.state.myVoice;
        if (mv) this.dispatch({ type: "my_voice", voice: { ...mv, sharing: false } });
      },
    });
    this.voice = voice;
    try {
      await voice.join(channelId);
      this.dispatch({
        type: "my_voice",
        voice: { channelId, muted: false, deafened: false, sharing: false, startedAt: this.now() },
      });
      this.startCallTimer();
      this.socket?.send({ t: "voice_flags", muted: false, deafened: false });
    } catch (e) {
      voice.dispose();
      this.voice = null;
      this.setNotice(errorText(e));
    }
  }

  leaveVoice(): void {
    this.voice?.leave();
    this.voice = null;
    this.stopCallTimer();
    this.dispatch({ type: "my_voice", voice: null });
  }

  /** Measures the round trip to the other people in the call every few seconds. */
  private startCallTimer(): void {
    this.stopCallTimer();
    const poll = async () => {
      const peer = (await this.voice?.rtt?.()) ?? null;
      if (this.voice && this.state.myVoice) this.dispatch({ type: "ping", ping: { ...this.state.ping, peer } });
    };
    this.callTimer = setInterval(() => void poll(), 3000);
  }

  private sendFlags(v: { muted: boolean; deafened: boolean }): void {
    this.socket?.send({ t: "voice_flags", muted: v.muted, deafened: v.deafened });
  }

  toggleMute(): void {
    const mv = this.state.myVoice;
    if (!mv || !this.voice) return;
    // unmuting while deafened also lets you hear again, like Discord
    if (mv.deafened) {
      this.voice.setDeafened?.(false);
      this.voice.setMuted(false);
      this.dispatch({ type: "my_voice", voice: { ...mv, muted: false, deafened: false } });
      this.sendFlags({ muted: false, deafened: false });
      return;
    }
    this.voice.setMuted(!mv.muted);
    this.dispatch({ type: "my_voice", voice: { ...mv, muted: !mv.muted } });
    this.sendFlags({ muted: !mv.muted, deafened: false });
  }

  /** Deafen = hear nobody (and nobody hears you). Un-deafening restores the previous mute state. */
  toggleDeafen(): void {
    const mv = this.state.myVoice;
    if (!mv || !this.voice) return;
    if (!mv.deafened) {
      this.mutedBeforeDeafen = mv.muted;
      this.voice.setMuted(true);
      this.voice.setDeafened?.(true);
      this.dispatch({ type: "my_voice", voice: { ...mv, muted: true, deafened: true } });
      this.sendFlags({ muted: true, deafened: true });
    } else {
      const muted = this.mutedBeforeDeafen;
      this.voice.setDeafened?.(false);
      this.voice.setMuted(muted);
      this.dispatch({ type: "my_voice", voice: { ...mv, muted, deafened: false } });
      this.sendFlags({ muted, deafened: false });
    }
  }

  /** Plays a soundboard clip into the call. Returns false when I am not in a call or the clip cannot play. */
  async playSound(key: string, data: ArrayBuffer, volume: number): Promise<boolean> {
    return (await this.voice?.playSound?.(key, data, volume)) ?? false;
  }

  stopSounds(): void {
    this.voice?.stopSounds?.();
  }

  async toggleScreenShare(quality?: ScreenQuality): Promise<void> {
    const mv = this.state.myVoice;
    if (!mv || !this.voice) return;
    try {
      if (mv.sharing) {
        this.voice.stopScreenShare?.();
        this.dispatch({ type: "my_voice", voice: { ...mv, sharing: false } });
      } else {
        await this.voice.startScreenShare?.(quality);
        const cur = this.state.myVoice;
        if (cur) this.dispatch({ type: "my_voice", voice: { ...cur, sharing: true } });
      }
    } catch (e) {
      this.setNotice(errorText(e));
    }
  }

  /** The video of someone's shared screen (or my own preview), for a <video> element. */
  getScreen(userId: number): MediaStream | null {
    return this.voice?.getScreen?.(userId) ?? null;
  }

  /** Mute one person for myself (they are not told). Remembered on this PC. */
  setUserMuted(userId: number, on: boolean): void {
    this.mutedUsers = on ? [...new Set([...this.mutedUsers, userId])] : this.mutedUsers.filter((x) => x !== userId);
    writeIds(this.deps.storage, MUTED_USERS_KEY, this.mutedUsers);
    this.voice?.setUserMuted?.(userId, on);
    this.dispatch({ type: "muted_users", ids: this.mutedUsers });
  }

  private requireApi(): Api {
    if (!this.api) throw new ApiError(401, "Not signed in");
    return this.api;
  }
}
