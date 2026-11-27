/** Microphone processing: the browser's built-in noise suppression plus an adjustable noise gate. */

export interface AudioSettings {
  /** Browser/WebRTC noise suppression (removes steady background noise: fans, hiss, keyboards). */
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  /** Mutes the microphone whenever you are not speaking (cuts quiet leftover noise). */
  noiseGate: boolean;
  /** Gate threshold in dBFS: sound quieter than this counts as silence. -70 (very sensitive) .. -20 (aggressive). */
  gateDb: number;
  /** Chosen microphone ("" = system default). */
  deviceId: string;
  /** Chosen speakers / headphones for other people's voices ("" = system default). */
  outputDeviceId: string;
}

export const defaultAudioSettings: AudioSettings = {
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: true,
  noiseGate: true,
  gateDb: -52,
  deviceId: "",
  outputDeviceId: "",
};

export const GATE_MIN_DB = -70;
export const GATE_MAX_DB = -20;
const KEY = "livecord.audio";
const OLD_KEY = "discordlite.audio";

type Store = Pick<Storage, "getItem" | "setItem"> | null | undefined;

export function sanitizeAudioSettings(raw: unknown): AudioSettings {
  const d = defaultAudioSettings;
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const bool = (k: keyof AudioSettings) => (typeof o[k] === "boolean" ? (o[k] as boolean) : (d[k] as boolean));
  const db = typeof o.gateDb === "number" && Number.isFinite(o.gateDb) ? o.gateDb : d.gateDb;
  return {
    noiseSuppression: bool("noiseSuppression"),
    echoCancellation: bool("echoCancellation"),
    autoGainControl: bool("autoGainControl"),
    noiseGate: bool("noiseGate"),
    gateDb: Math.min(GATE_MAX_DB, Math.max(GATE_MIN_DB, Math.round(db))),
    deviceId: typeof o.deviceId === "string" ? o.deviceId : "",
    outputDeviceId: typeof o.outputDeviceId === "string" ? o.outputDeviceId : "",
  };
}

export function loadAudioSettings(storage: Store): AudioSettings {
  try {
    const raw = storage?.getItem(KEY) ?? storage?.getItem(OLD_KEY);
    return sanitizeAudioSettings(raw ? JSON.parse(raw) : {});
  } catch {
    return { ...defaultAudioSettings };
  }
}

export function saveAudioSettings(storage: Store, s: AudioSettings): void {
  try {
    storage?.setItem(KEY, JSON.stringify(s));
  } catch {
    /* settings just won't persist */
  }
}

export function micConstraints(s: AudioSettings): MediaTrackConstraints {
  return {
    echoCancellation: s.echoCancellation,
    noiseSuppression: s.noiseSuppression,
    autoGainControl: s.autoGainControl,
    ...(s.deviceId ? { deviceId: { exact: s.deviceId } } : {}),
  };
}

// ---------- noise gate ----------

export interface GateState {
  open: boolean;
  /** Time (ms) of the last sample that was loud enough. */
  lastLoud: number;
}

export const GATE_HOLD_MS = 350;

/** One step of the gate: opens immediately on speech, closes only after `GATE_HOLD_MS` of quiet. */
export function gateStep(state: GateState, levelDb: number, now: number, thresholdDb: number, holdMs = GATE_HOLD_MS): GateState {
  if (levelDb >= thresholdDb) return { open: true, lastLoud: now };
  if (state.open && now - state.lastLoud < holdMs) return state;
  return { open: false, lastLoud: state.lastLoud };
}

export function rmsDb(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  return rms > 0 ? 20 * Math.log10(rms) : -120;
}

// ---------- microphone handle ----------

export interface MicHandle {
  /** The processed stream to send to other people. */
  stream: MediaStream;
  /** Current input level in dBFS (for the level meter). */
  level(): number;
  /** Whether the gate currently lets sound through. */
  gateOpen(): boolean;
  /** Mutes the voice only (soundboard clips keep playing). */
  setMuted(muted: boolean): void;
  /** Decode a sound file for the soundboard (null when Web Audio is unavailable). */
  decode(data: ArrayBuffer): Promise<AudioBuffer | null>;
  /** Mix a decoded clip into what other people hear (and play it for me too). Returns a stopper. */
  playClip(buffer: AudioBuffer, volume: number): (() => void) | null;
  /** Apply changed settings to a running microphone (everything except the device). */
  update(s: AudioSettings): Promise<void>;
  stop(): void;
}

export function micErrorMessage(e: unknown): string {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone permission was denied. Allow microphone access in Windows privacy settings.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found.";
  return "Could not open the microphone.";
}

export async function openMic(settings: AudioSettings): Promise<MicHandle> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone access is not available in this window.");
  }
  let raw: MediaStream;
  try {
    raw = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(settings) });
  } catch (e) {
    // a remembered device may have been unplugged: fall back to the default one
    if (settings.deviceId && e instanceof DOMException && e.name === "OverconstrainedError") {
      raw = await navigator.mediaDevices.getUserMedia({ audio: micConstraints({ ...settings, deviceId: "" }) }).catch((e2) => {
        throw new Error(micErrorMessage(e2));
      });
    } else {
      throw new Error(micErrorMessage(e));
    }
  }

  const Ctx: typeof AudioContext | undefined =
    typeof AudioContext !== "undefined" ? AudioContext : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) {
    // no Web Audio: send the microphone as is (browser noise suppression still applies)
    return {
      stream: raw,
      level: () => -120,
      gateOpen: () => true,
      setMuted: (m) => raw.getAudioTracks().forEach((t) => (t.enabled = !m)),
      decode: async () => null,
      playClip: () => null,
      update: async (s) => {
        await Promise.all(raw.getAudioTracks().map((t) => t.applyConstraints(micConstraints({ ...s, deviceId: "" })).catch(() => undefined)));
      },
      stop: () => raw.getTracks().forEach((t) => t.stop()),
    };
  }

  const ctx = new Ctx();
  void ctx.resume().catch(() => undefined);
  const source = ctx.createMediaStreamSource(raw);
  const highpass = ctx.createBiquadFilter(); // removes rumble and handling noise below speech
  highpass.type = "highpass";
  highpass.frequency.value = 90;
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  const gain = ctx.createGain();
  const muteGain = ctx.createGain(); // voice mute lives here so soundboard clips can still be heard
  const dest = ctx.createMediaStreamDestination();
  source.connect(highpass);
  highpass.connect(analyser);
  highpass.connect(gain);
  gain.connect(muteGain);
  muteGain.connect(dest);
  const clips = new Set<AudioBufferSourceNode>();

  let current = settings;
  let gate: GateState = { open: true, lastLoud: 0 };
  let level = -120;
  const buf = new Float32Array(analyser.fftSize);
  const tick = () => {
    analyser.getFloatTimeDomainData(buf);
    level = rmsDb(buf);
    const now = performance.now();
    gate = current.noiseGate ? gateStep(gate, level, now, current.gateDb) : { open: true, lastLoud: now };
    // short ramps avoid clicks when the gate opens and closes
    gain.gain.setTargetAtTime(gate.open ? 1 : 0, ctx.currentTime, gate.open ? 0.01 : 0.05);
  };
  const timer = setInterval(tick, 20);

  return {
    stream: dest.stream,
    level: () => level,
    gateOpen: () => gate.open,
    setMuted: (m) => muteGain.gain.setTargetAtTime(m ? 0 : 1, ctx.currentTime, 0.01),
    decode: (data) => ctx.decodeAudioData(data).catch(() => null),
    playClip: (buffer, volume) => {
      void ctx.resume().catch(() => undefined);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const g = ctx.createGain();
      g.gain.value = Math.min(1, Math.max(0, volume));
      src.connect(g);
      g.connect(dest); // what the others hear
      g.connect(ctx.destination); // what I hear
      clips.add(src);
      src.onended = () => {
        clips.delete(src);
        src.disconnect();
        g.disconnect();
      };
      src.start();
      return () => {
        try {
          src.stop();
        } catch {
          /* already finished */
        }
      };
    },
    update: async (s) => {
      current = s;
      await Promise.all(raw.getAudioTracks().map((t) => t.applyConstraints(micConstraints({ ...s, deviceId: "" })).catch(() => undefined)));
    },
    stop: () => {
      clearInterval(timer);
      clips.forEach((c) => {
        try {
          c.stop();
        } catch {
          /* finished */
        }
      });
      raw.getTracks().forEach((t) => t.stop());
      dest.stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => undefined);
    },
  };
}
