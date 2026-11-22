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
  | { type: "offer"; sdp: string }
  | { type: "answer"; sdp: string }
  | { type: "candidate"; candidate: RTCIceCandidateInit };

export function parseSignal(data: unknown): SignalData | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  if (d.type === "offer" && typeof d.sdp === "string") return { type: "offer", sdp: d.sdp };
  if (d.type === "answer" && typeof d.sdp === "string") return { type: "answer", sdp: d.sdp };
  if (d.type === "candidate" && typeof d.candidate === "object" && d.candidate !== null) {
    return { type: "candidate", candidate: d.candidate as RTCIceCandidateInit };
  }
  return null;
}

export interface VoiceDeps {
  myId: number;
  send(ev: ClientEvent): void;
  onError(message: string): void;
  iceServers?: RTCIceServer[];
}

interface Peer {
  pc: RTCPeerConnection;
  audio: HTMLAudioElement;
  pending: RTCIceCandidateInit[];
  remoteSet: boolean;
}

export interface VoiceLike {
  join(channelId: number): Promise<void>;
  leave(): void;
  dispose(): void;
  setMuted(muted: boolean): void;
  handleState(channelId: number, users: number[]): void;
  handleSignal(from: number, data: unknown): Promise<void>;
}

/** Mesh WebRTC audio: one RTCPeerConnection per other person in the channel. */
export class VoiceManager implements VoiceLike {
  private stream: MediaStream | null = null;
  private peers = new Map<number, Peer>();
  private channelId: number | null = null;
  private hasJoined = false;
  private muted = false;

  constructor(private readonly deps: VoiceDeps) {}

  async join(channelId: number): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone access is not available in this window.");
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      if (name === "NotAllowedError" || name === "SecurityError") {
        throw new Error("Microphone permission was denied. Allow microphone access in Windows privacy settings.");
      }
      if (name === "NotFoundError") throw new Error("No microphone was found.");
      throw new Error("Could not open the microphone.");
    }
    this.stream.getAudioTracks().forEach((t) => (t.enabled = !this.muted));
    this.channelId = channelId;
    this.hasJoined = false;
    this.deps.send({ t: "voice_join", channel_id: channelId });
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  }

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
        this.closePeer(from);
        const peer = this.createPeer(from);
        await peer.pc.setRemoteDescription({ type: "offer", sdp: data.sdp });
        peer.remoteSet = true;
        await this.flushPending(peer);
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        this.deps.send({ t: "voice_signal", to: from, data: { type: "answer", sdp: answer.sdp } });
      } else if (data.type === "answer") {
        const peer = this.peers.get(from);
        if (!peer) return;
        await peer.pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
        peer.remoteSet = true;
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
    [...this.peers.keys()].forEach((id) => this.closePeer(id));
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.channelId = null;
    this.hasJoined = false;
  }

  private async flushPending(peer: Peer): Promise<void> {
    const queued = peer.pending.splice(0);
    for (const c of queued) await peer.pc.addIceCandidate(c);
  }

  private async offer(to: number): Promise<void> {
    try {
      this.closePeer(to);
      const peer = this.createPeer(to);
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      this.deps.send({ t: "voice_signal", to, data: { type: "offer", sdp: offer.sdp } });
    } catch {
      this.deps.onError("Could not start a voice connection.");
      this.closePeer(to);
    }
  }

  private createPeer(id: number): Peer {
    const pc = new RTCPeerConnection({
      iceServers: this.deps.iceServers ?? [{ urls: "stun:stun.l.google.com:19302" }],
    });
    const audio = new Audio();
    audio.autoplay = true;
    const peer: Peer = { pc, audio, pending: [], remoteSet: false };
    this.stream?.getTracks().forEach((t) => pc.addTrack(t, this.stream as MediaStream));
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.deps.send({ t: "voice_signal", to: id, data: { type: "candidate", candidate: e.candidate.toJSON() } });
      }
    };
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      void audio.play().catch(() => undefined);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") {
        this.deps.onError("Lost the voice connection to another user (network may block peer-to-peer audio).");
      }
    };
    this.peers.set(id, peer);
    return peer;
  }

  private closePeer(id: number): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    peer.pc.onicecandidate = null;
    peer.pc.ontrack = null;
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    peer.audio.srcObject = null;
  }
}
