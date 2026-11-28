/** Trimming a clip to fit the soundboard limit: pure helpers (testable) plus small queue for the editor dialog. */
import { MAX_SOUND_SECONDS } from "./soundboard";

/** Keeps a selection inside the clip, at least 0.1 s long and at most `max` seconds. */
export function clampRange(start: number, end: number, duration: number, max = MAX_SOUND_SECONDS): { start: number; end: number } {
  const d = Math.max(0, duration);
  let s = Math.min(Math.max(0, start), d);
  let e = Math.min(Math.max(0, end), d);
  if (e - s < 0.1) {
    if (s + 0.1 <= d) e = s + 0.1;
    else s = Math.max(0, e - 0.1);
  }
  if (e - s > max) e = s + max;
  return { start: round1(s), end: round1(e) };
}

export const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Loudness bars for the waveform: the biggest absolute sample in each of `bars` equal slices (0..1). */
export function peaksOf(channel: Float32Array, bars: number): number[] {
  const out: number[] = [];
  if (channel.length === 0 || bars <= 0) return out;
  const size = Math.max(1, Math.floor(channel.length / bars));
  for (let b = 0; b < bars; b++) {
    let peak = 0;
    const from = b * size;
    const to = Math.min(channel.length, from + size);
    for (let i = from; i < to; i++) {
      const v = Math.abs(channel[i]);
      if (v > peak) peak = v;
    }
    out.push(Math.min(1, peak));
  }
  return out;
}

/** Cuts [start, end) seconds out of every channel. */
export function sliceChannels(channels: Float32Array[], sampleRate: number, start: number, end: number): Float32Array[] {
  return channels.map((c) => {
    const from = Math.max(0, Math.floor(start * sampleRate));
    const to = Math.min(c.length, Math.ceil(end * sampleRate));
    return c.slice(from, Math.max(from, to));
  });
}

/** 16-bit PCM WAV file from float channels (1 or 2). */
export function encodeWav(channels: Float32Array[], sampleRate: number): ArrayBuffer {
  const ch = Math.min(2, Math.max(1, channels.length));
  const frames = channels[0]?.length ?? 0;
  const bytes = frames * ch * 2;
  const buf = new ArrayBuffer(44 + bytes);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + bytes, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, ch, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * ch * 2, true);
  v.setUint16(32, ch * 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, bytes, true);
  let o = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < ch; c++) {
      const x = Math.max(-1, Math.min(1, channels[c][i] ?? 0));
      v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true);
      o += 2;
    }
  }
  return buf;
}

// ---- queue of files waiting for the editor dialog (the dialog lives at app level so it survives the soundboard popup closing)

const queue: File[] = [];
const listeners = new Set<() => void>();
let snapshot: readonly File[] = [];
const emit = () => {
  snapshot = [...queue];
  listeners.forEach((f) => f());
};

export const trimQueue = {
  push(files: File[]): void {
    queue.push(...files);
    emit();
  },
  shift(): void {
    queue.shift();
    emit();
  },
  subscribe(f: () => void): () => void {
    listeners.add(f);
    return () => listeners.delete(f);
  },
  get: (): readonly File[] => snapshot,
};
