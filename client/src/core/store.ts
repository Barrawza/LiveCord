import { Api, ApiError, authenticate, normalizeServerUrl, wsUrl, type ServerConfig } from "./api";
import { type AudioSettings, loadAudioSettings, saveAudioSettings } from "./audio";
import { ChatSocket } from "./connection";
import {
  type Action,
  type ConnectionStatus,
  type Selection,
  type State,
  findChannel,
  initialState,
  reduce,
} from "./state";
import type { Channel, Message, ServerEvent, Session } from "./types";
import { VoiceManager, type VoiceDeps, type VoiceLike } from "./voice";

export interface StoreDeps {
  WebSocketImpl?: typeof WebSocket;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  now?: () => number;
  createVoice?: (deps: VoiceDeps) => VoiceLike;
}

const SESSION_KEY = "discordlite.session";
const PAGE_SIZE = 50;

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

  constructor(private readonly deps: StoreDeps = {}) {
    this.audio = loadAudioSettings(deps.storage);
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
    this.socket = new ChatSocket(
      wsUrl(session.baseUrl, session.token),
      {
        onEvent: (ev) => this.onServerEvent(ev),
        onStatus: (s) => this.onStatus(s),
      },
      this.deps.WebSocketImpl,
    );
    this.socket.connect();
    await this.refresh();
  }

  private stop(): void {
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
      // After a reconnect, catch up on anything missed while offline.
      if (this.wasOpen) void this.refresh().catch(() => undefined);
      this.wasOpen = true;
    } else if (status === "reconnecting" && this.state.myVoice) {
      // The server removes us from voice when the socket drops.
      this.voice?.dispose();
      this.dispatch({ type: "my_voice", voice: null });
    }
  }

  private onServerEvent(ev: ServerEvent): void {
    this.dispatch({ type: "event", event: ev, now: this.now() });
    if (ev.t === "voice_state") this.voice?.handleState(ev.channel_id, ev.users);
    else if (ev.t === "voice_signal") void this.voice?.handleSignal(ev.from, ev.data);
    else if (ev.t === "voice_error") this.voice?.dispose();
    else if (ev.t === "message_create") {
      // history for the open channel is already loaded, nothing else to do
    }
  }

  // ---------- data loading ----------

  async refresh(): Promise<void> {
    const api = this.api;
    if (!api) return;
    const [summaries, dms] = await Promise.all([api.guilds(), api.dms()]);
    const guilds = await Promise.all(summaries.map((g) => api.guild(g.id)));
    this.dispatch({ type: "loaded", guilds, dms });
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

  async openDm(userIds: number[], name?: string): Promise<Channel> {
    const channel = await this.requireApi().createDm(userIds, name);
    this.dispatch({ type: "dm_upsert", channel });
    await this.selectChannel({ kind: "dm", channelId: channel.id });
    return channel;
  }

  async sendMessage(channelId: number, content: string, file?: File): Promise<Message> {
    const api = this.requireApi();
    const attachment = file ? await api.upload(file) : undefined;
    const message = await api.sendMessage(channelId, content, attachment?.id);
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
    });
    this.voice = voice;
    try {
      await voice.join(channelId);
      this.dispatch({ type: "my_voice", voice: { channelId, muted: false } });
    } catch (e) {
      voice.dispose();
      this.voice = null;
      this.setNotice(errorText(e));
    }
  }

  leaveVoice(): void {
    this.voice?.leave();
    this.voice = null;
    this.dispatch({ type: "my_voice", voice: null });
  }

  toggleMute(): void {
    const mv = this.state.myVoice;
    if (!mv || !this.voice) return;
    this.voice.setMuted(!mv.muted);
    this.dispatch({ type: "my_voice", voice: { ...mv, muted: !mv.muted } });
  }

  private requireApi(): Api {
    if (!this.api) throw new ApiError(401, "Not signed in");
    return this.api;
  }
}
