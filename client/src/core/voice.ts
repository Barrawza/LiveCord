import { defaultAudioSettings, gateStep, openMic, rmsDb, type AudioSettings, type GateState, type MicHandle } from "./audio";
import { captureConstraints, degradation, maxBitrate, type ScreenQuality } from "./screen";
import type { ClientEvent } from "./types";

export interface VoicePlan {
  joined: boolean;
  /** Peers this client must send an offer to (the newcomer always initiates). */
  offerTo: number[];
  /** Peers whose connections should be torn down. */
  remove: number[];
}

/**
 * Decide what to do when the server reports the users in our voice channel.
 * The user who joins last sends offers to everyone already there, so two users
 * never offer to each other at the same time (no glare).
 */
export function planPeers(known: number[], users: number[], me: number, hasJoined: boolean): VoicePlan {
  if (!users.includes(me)) return { joined: false, offerTo: [], remove: known };
  if (!hasJoined) return { joined: true, offerTo: users.filter((u) => u !== me), remove: [] };
  return { joined: true, offerTo: [], remove: known.filter((k) => !users.includes(k)) };
}

export type SignalData =
  /** `fresh` = the first offer of a new connection; otherwise it renegotiates a running one (screen share on/off). */
  | { type: "offer"; sdp: string; fresh: boolean }
  | { type: "answer"; sdp: string }
  | { type: "candidate"; candidate: RTCIceCandidateInit };

export function parseSignal(data: unknown): SignalData | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  // an offer without the flag comes from the first version of the protocol: treat it as a new connection
  if (d.type === "offer" && typeof d.sdp === "string") return { type: "offer", sdp: d.sdp, fresh: d.fresh !== false };
  if (d.type === "answer" && typeof d.sdp === "string") return { type: "answer", sdp: d.sdp };
  if (d.type === "candidate" && typeof d.candidate === "object" && d.candidate !== null) {
    return { type: "candidate", candidate: d.candidate as RTCIceCandidateInit };
  }
  return null;
}

/** Sound louder than this (dBFS) counts as somebody talking. */
export const SPEAKING_DB = -50;
const SPEAKING_HOLD_MS = 300;

export interface VoiceDeps {
  myId: number;
  send(ev: ClientEvent): void;
  onError(message: string): void;
  iceServers?: RTCIceServer[];
  /** Current microphone / speaker settings (read when joining). */
  audio?: () => AudioSettings;
  /** People I muted for myself. */
  mutedUsers?: () => number[];
  /** Called whenever the set of people talking changes. */
  onSpeaking?: (ids: number[]) => void;
  /** Called whenever the set of people whose screen can be watched changes. */
  onScreens?: (ids: number[]) => void;
  /** The browser's own "Stop sharing" button was used. */
  onScreenEnded?: () => void;
}

interface Peer {
  pc: RTCPeerConnection;
  audio: HTMLAudioElement;
  pending: RTCIceCandidateInit[];
  remoteSet: boolean;
  /** First offer/answer exchange is done: from now on changes are renegotiated. */
  negotiable: boolean;
  makingOffer: boolean;
  screen: MediaStream | null;
  screenSender: RTCRtpSender | null;
  analyser: AnalyserNode | null;
  gate: GateState;
}

export interface VoiceLike {
  join(channelId: number): Promise<void>;
  leave(): void;
  dispose(): void;
  setMuted(muted: boolean): void;
  setDeafened?(deafened: boolean): void;
  setUserMuted?(userId: number, muted: boolean): void;
  startScreenShare?(quality?: ScreenQuality): Promise<void>;
  stopScreenShare?(): void;
  getScreen?(userId: number): MediaStream | null;
  /** Play a soundboard clip into the call (others hear it with my voice). `key` caches the decoded sound. */
  playSound?(key: string, data: ArrayBuffer, volume: number): Promise<boolean>;
  stopSounds?(): void;
  /** Worst round trip to the other people in the call, in ms. */
  rtt?(): Promise<number | null>;
  /** Apply changed microphone / speaker settings to a running call. */
  updateAudio?(settings: AudioSettings): Promise<void>;
  /** Input level in dBFS for a meter; optional. */
  level?(): number;
  handleState(channelId: number, users: number[]): void;
  handleSignal(from: number, data: unknown): Promise<void>;
}

type SinkAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };

/** Mesh WebRTC audio (plus screen video): one RTCPeerConnection per other person in the channel. */
export class VoiceManager implements VoiceLike {
  private mic: MicHandle | null = null;
  private stream: MediaStream | null = null;
  private screen: MediaStream | null = null;
  private peers = new Map<number, Peer>();
  private channelId: number | null = null;
  private hasJoined = false;
  private muted = false;
  private deafened = false;
  private userMuted = new Set<number>();
  private ctx: AudioContext | null = null;
  private meter: ReturnType<typeof setInterval> | null = null;
  private myGate: GateState = { open: false, lastLoud: 0 };
  private speaking: number[] = [];
  private sink = "";
  private quality: ScreenQuality = { resolution: "1080p", fps: 30 };
  private decoded = new Map<string, AudioBuffer>();
  private stoppers = new Set<() => void>();

  constructor(private readonly deps: VoiceDeps) {}

  async join(channelId: number): Promise<void> {
    const settings = this.deps.audio?.() ?? defaultAudioSettings;
    this.sink = settings.outputDeviceId;
    this.userMuted = new Set(this.deps.mutedUsers?.() ?? []);
    this.mic = await openMic(settings);
    this.stream = this.mic.stream;
    this.mic.setMuted(this.muted);
    this.channelId = channelId;
    this.hasJoined = false;
    if (typeof AudioContext !== "undefined") {
      try {
        this.ctx = new AudioContext();
        void this.ctx.resume().catch(() => undefined);
      } catch {
        this.ctx = null;
      }
    }
    this.meter = setInterval(() => this.measure(), 100);
    this.deps.send({ t: "voice_join", channel_id: channelId });
  }

  async updateAudio(settings: AudioSettings): Promise<void> {
    this.sink = settings.outputDeviceId;
    this.peers.forEach((p) => this.applySink(p.audio));
    await this.mic?.update(settings);
  }

  level(): number {
    return this.mic?.level() ?? -120;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.mic?.setMuted(muted);
  }

  async playSound(key: string, data: ArrayBuffer, volume: number): Promise<boolean> {
    if (!this.mic) return false;
    let buf = this.decoded.get(key) ?? null;
    if (!buf) {
      buf = await this.mic.decode(data.slice(0));
      if (!buf) return false;
      this.decoded.set(key, buf);
    }
    const stop = this.mic.playClip(buf, volume);
    if (!stop) return false;
    this.stoppers.add(stop);
    return true;
  }

  stopSounds(): void {
    this.stoppers.forEach((s) => s());
    this.stoppers.clear();
  }

  setDeafened(deafened: boolean): void {
    this.deafened = deafened;
    this.peers.forEach((p, id) => this.applyMute(id, p));
  }

  setUserMuted(userId: number, muted: boolean): void {
    if (muted) this.userMuted.add(userId);
    else this.userMuted.delete(userId);
    const p = this.peers.get(userId);
    if (p) this.applyMute(userId, p);
  }

  // ---------- screen sharing ----------

  async startScreenShare(quality?: ScreenQuality): Promise<void> {
    if (this.channelId === null || this.screen) return;
    if (quality) this.quality = quality;
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("Screen sharing is not available in this window.");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: captureConstraints(this.quality), audio: false });
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      if (name === "NotAllowedError" || name === "AbortError") throw new Error("Screen sharing was cancelled.");
      throw new Error("Could not start screen sharing.");
    }
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error("No screen was selected.");
    track.onended = () => {
      if (this.screen === stream) {
        this.stopScreenShare();
        this.deps.onScreenEnded?.();
      }
    };
    // "motion" keeps frame rate up for games; "detail" keeps text sharp for slides and desktops
    track.contentHint = this.quality.fps >= 30 ? "motion" : "detail";
    this.screen = stream;
    for (const peer of this.peers.values()) this.addScreenTo(peer);
    this.emitScreens();
  }

  stopScreenShare(): void {
    const stream = this.screen;
    if (!stream) return;
    this.screen = null;
    stream.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    for (const peer of this.peers.values()) {
      if (peer.screenSender) {
        try {
          peer.pc.removeTrack(peer.screenSender);
        } catch {
          /* connection already closing */
        }
        peer.screenSender = null;
      }
    }
    this.emitScreens();
  }

  getScreen(userId: number): MediaStream | null {
    return userId === this.deps.myId ? this.screen : (this.peers.get(userId)?.screen ?? null);
  }

  private addScreenTo(peer: Peer): void {
    const track = this.screen?.getVideoTracks()[0];
    if (!track || !this.screen || peer.screenSender) return;
    const sender = peer.pc.addTrack(track, this.screen);
    peer.screenSender = sender;
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = maxBitrate(this.quality);
      params.encodings[0].maxFramerate = this.quality.fps;
      (params as { degradationPreference?: string }).degradationPreference = degradation(this.quality);
      void sender.setParameters(params).catch(() => undefined);
    } catch {
      /* the browser keeps its default bitrate */
    }
  }

  private emitScreens(): void {
    const ids: number[] = [];
    if (this.screen) ids.push(this.deps.myId);
    for (const [id, p] of this.peers) if (p.screen) ids.push(id);
    this.deps.onScreens?.(ids);
  }

  // ---------- ping ----------

  async rtt(): Promise<number | null> {
    let worst: number | null = null;
    for (const peer of this.peers.values()) {
      try {
        const stats = await peer.pc.getStats();
        stats.forEach((r) => {
          const s = r as { type?: string; state?: string; nominated?: boolean; currentRoundTripTime?: number };
          if (s.type === "candidate-pair" && s.state === "succeeded" && s.nominated && typeof s.currentRoundTripTime === "number") {
            const ms = Math.round(s.currentRoundTripTime * 1000);
            worst = worst === null ? ms : Math.max(worst, ms);
          }
        });
      } catch {
        /* peer closed meanwhile */
      }
    }
    return worst;
  }

  // ---------- who is talking ----------

  private measure(): void {
    const now = performance.now();
    const talking: number[] = [];
    if (this.mic && !this.muted && !this.deafened) {
      this.myGate = gateStep(this.myGate, this.mic.level(), now, SPEAKING_DB, SPEAKING_HOLD_MS);
      if (this.myGate.open) talking.push(this.deps.myId);
    } else {
      this.myGate = { open: false, lastLoud: 0 };
    }
    for (const [id, peer] of this.peers) {
      if (!peer.analyser) continue;
      const buf = new Float32Array(peer.analyser.fftSize);
      peer.analyser.getFloatTimeDomainData(buf);
      peer.gate = gateStep(peer.gate, rmsDb(buf), now, SPEAKING_DB, SPEAKING_HOLD_MS);
      if (peer.gate.open && !this.userMuted.has(id)) talking.push(id);
    }
    talking.sort((a, b) => a - b);
    if (talking.join(",") !== this.speaking.join(",")) {
      this.speaking = talking;
      this.deps.onSpeaking?.(talking);
    }
  }

  // ---------- signalling ----------

  handleState(channelId: number, users: number[]): void {
    if (channelId !== this.channelId) return;
    const plan = planPeers([...this.peers.keys()], users, this.deps.myId, this.hasJoined);
    this.hasJoined = plan.joined;
    plan.remove.forEach((id) => this.closePeer(id));
    plan.offerTo.forEach((id) => void this.offer(id));
  }

  async handleSignal(from: number, raw: unknown): Promise<void> {
    if (this.channelId === null) return;
    const data = parseSignal(raw);
    if (!data) return;
    try {
      if (data.type === "offer") {
        let peer = this.peers.get(from);
        if (data.fresh || !peer) {
          this.closePeer(from);
          peer = this.createPeer(from);
        } else {
          // renegotiation (screen share started/stopped). Perfect negotiation: if both sides offer at
          // once, the "polite" one (higher id) gives way and the other one ignores the colliding offer.
          const collision = peer.makingOffer || peer.pc.signalingState !== "stable";
          if (collision && this.deps.myId < from) return;
        }
        await peer.pc.setRemoteDescription({ type: "offer", sdp: data.sdp });
        peer.remoteSet = true;
        await this.flushPending(peer);
        await peer.pc.setLocalDescription();
        const answer = peer.pc.localDescription;
        this.deps.send({ t: "voice_signal", to: from, data: { type: "answer", sdp: answer?.sdp } });
        peer.negotiable = true;
      } else if (data.type === "answer") {
        const peer = this.peers.get(from);
        if (!peer || peer.pc.signalingState !== "have-local-offer") return;
        await peer.pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
        peer.remoteSet = true;
        peer.negotiable = true;
        await this.flushPending(peer);
      } else {
        const peer = this.peers.get(from);
        if (!peer) return;
        if (peer.remoteSet) await peer.pc.addIceCandidate(data.candidate);
        else peer.pending.push(data.candidate);
      }
    } catch {
      this.deps.onError("A voice connection failed. Try leaving and rejoining the channel.");
      this.closePeer(from);
    }
  }

  leave(): void {
    if (this.channelId !== null) this.deps.send({ t: "voice_leave" });
    this.dispose();
  }

  dispose(): void {
    if (this.meter) clearInterval(this.meter);
    this.meter = null;
    this.stopScreenShare();
    this.stopSounds();
    this.decoded.clear();
    [...this.peers.keys()].forEach((id) => this.closePeer(id));
    this.mic?.stop();
    this.mic = null;
    this.stream = null;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.channelId = null;
    this.hasJoined = false;
    if (this.speaking.length) {
      this.speaking = [];
      this.deps.onSpeaking?.([]);
    }
    this.deps.onScreens?.([]);
  }

  private async flushPending(peer: Peer): Promise<void> {
    const queued = peer.pending.splice(0);
    for (const c of queued) await peer.pc.addIceCandidate(c);
  }

  private async offer(to: number): Promise<void> {
    try {
      this.closePeer(to);
      const peer = this.createPeer(to);
      peer.makingOffer = true;
      try {
        await peer.pc.setLocalDescription();
      } finally {
        peer.makingOffer = false;
      }
      this.deps.send({ t: "voice_signal", to, data: { type: "offer", sdp: peer.pc.localDescription?.sdp, fresh: true } });
    } catch {
      this.deps.onError("Could not start a voice connection.");
      this.closePeer(to);
    }
  }

  /** Sends a new offer for a running connection (after a screen was added or removed). */
  private async renegotiate(id: number, peer: Peer): Promise<void> {
    if (!peer.negotiable) return;
    try {
      peer.makingOffer = true;
      await peer.pc.setLocalDescription();
      this.deps.send({ t: "voice_signal", to: id, data: { type: "offer", sdp: peer.pc.localDescription?.sdp, fresh: false } });
    } catch {
      /* the other side will retry through its own negotiationneeded */
    } finally {
      peer.makingOffer = false;
    }
  }

  private createPeer(id: number): Peer {
    const pc = new RTCPeerConnection({
      iceServers: this.deps.iceServers ?? [{ urls: "stun:stun.l.google.com:19302" }],
    });
    const audio: SinkAudio = new Audio();
    audio.autoplay = true;
    const peer: Peer = {
      pc,
      audio,
      pending: [],
      remoteSet: false,
      negotiable: false,
      makingOffer: false,
      screen: null,
      screenSender: null,
      analyser: null,
      gate: { open: false, lastLoud: 0 },
    };
    this.applySink(audio);
    this.applyMute(id, peer);
    this.stream?.getTracks().forEach((t) => pc.addTrack(t, this.stream as MediaStream));
    this.addScreenTo(peer);
    pc.onnegotiationneeded = () => void this.renegotiate(id, peer);
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.deps.send({ t: "voice_signal", to: id, data: { type: "candidate", candidate: e.candidate.toJSON() } });
      }
    };
    pc.ontrack = (e) => {
      if (e.track.kind === "video") {
        const shared = e.streams[0] ?? new MediaStream([e.track]);
        peer.screen = shared;
        const gone = () => {
          if (peer.screen === shared) {
            peer.screen = null;
            this.emitScreens();
          }
        };
        shared.onremovetrack = gone;
        e.track.onended = gone;
        this.emitScreens();
        return;
      }
      const remote = e.streams[0] ?? new MediaStream([e.track]);
      audio.srcObject = remote;
      void audio.play().catch(() => undefined);
      if (this.ctx) {
        try {
          const analyser = this.ctx.createAnalyser();
          analyser.fftSize = 1024;
          this.ctx.createMediaStreamSource(remote).connect(analyser);
          peer.analyser = analyser;
        } catch {
          peer.analyser = null;
        }
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") {
        this.deps.onError("Lost the voice connection to another user (network may block peer-to-peer audio).");
      }
    };
    this.peers.set(id, peer);
    return peer;
  }

  private applySink(audio: SinkAudio): void {
    if (typeof audio.setSinkId === "function") void audio.setSinkId(this.sink).catch(() => undefined);
  }

  private applyMute(id: number, peer: Peer): void {
    peer.audio.muted = this.deafened || this.userMuted.has(id);
  }

  private closePeer(id: number): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    const hadScreen = peer.screen !== null;
    peer.pc.onicecandidate = null;
    peer.pc.ontrack = null;
    peer.pc.onconnectionstatechange = null;
    peer.pc.onnegotiationneeded = null;
    peer.pc.close();
    peer.audio.srcObject = null;
    if (hadScreen) this.emitScreens();
  }
}
