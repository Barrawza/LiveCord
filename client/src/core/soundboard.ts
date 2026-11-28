/** Soundboard: short clips kept on this PC (IndexedDB) that can be played into a call. */

export const MAX_SOUND_SECONDS = 20;
export const MAX_SOUND_BYTES = 8 * 1024 * 1024;
export const MAX_SOUNDS = 24;

export interface Sound {
  id: string;
  name: string;
  mime: string;
  /** Length in seconds. */
  seconds: number;
  bytes: number;
}

export interface SoundStore {
  list(): Promise<Sound[]>;
  add(meta: Sound, data: ArrayBuffer): Promise<void>;
  data(id: string): Promise<ArrayBuffer | null>;
  remove(id: string): Promise<void>;
}

/** Checks that need no audio decoding. Returns an error message or null. */
export function checkSoundFile(file: { name: string; type: string; size: number }, existing: number): string | null {
  if (existing >= MAX_SOUNDS) return `The soundboard is full (${MAX_SOUNDS} sounds). Remove one first.`;
  const audio = file.type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|aac|flac|opus|webm)$/i.test(file.name);
  if (!audio) return "Choose an audio file (MP3, WAV, OGG, M4A…).";
  if (file.size > MAX_SOUND_BYTES) return `That file is too large (max ${MAX_SOUND_BYTES / 1024 / 1024} MB).`;
  return null;
}

export function checkSoundLength(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return "That audio file could not be read.";
  if (seconds > MAX_SOUND_SECONDS) return `Sounds can be at most ${MAX_SOUND_SECONDS} seconds (this one is ${Math.ceil(seconds)} s).`;
  return null;
}

export function soundName(filename: string): string {
  return filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 24) || "Sound";
}

/** Length in seconds, by really decoding the file (so a renamed non-audio file is rejected too). */
export async function decodeSeconds(data: ArrayBuffer): Promise<number> {
  const Ctx = typeof AudioContext !== "undefined" ? AudioContext : undefined;
  if (!Ctx) throw new Error("Audio is not available in this window.");
  const ctx = new Ctx();
  try {
    const buf = await ctx.decodeAudioData(data.slice(0));
    return buf.duration;
  } catch {
    throw new Error("That audio file could not be read.");
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

/** Plays a sound on this PC only (the "preview" button). */
export async function previewSound(data: ArrayBuffer, volume: number): Promise<void> {
  const Ctx = typeof AudioContext !== "undefined" ? AudioContext : undefined;
  if (!Ctx) return;
  const ctx = new Ctx();
  const buf = await ctx.decodeAudioData(data.slice(0));
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const g = ctx.createGain();
  g.gain.value = volume;
  src.connect(g);
  g.connect(ctx.destination);
  src.onended = () => void ctx.close().catch(() => undefined);
  src.start();
}

export class MemorySoundStore implements SoundStore {
  private items = new Map<string, { meta: Sound; data: ArrayBuffer }>();
  list = async () => [...this.items.values()].map((i) => i.meta);
  add = async (meta: Sound, data: ArrayBuffer) => void this.items.set(meta.id, { meta, data });
  data = async (id: string) => this.items.get(id)?.data ?? null;
  remove = async (id: string) => void this.items.delete(id);
}

const DB = "livecord-soundboard";
const STORE = "sounds";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "meta.id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function wrap<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(req.result);
        };
        tx.onerror = tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
      }),
  );
}

export class IdbSoundStore implements SoundStore {
  async list(): Promise<Sound[]> {
    const all = await wrap<{ meta: Sound }[]>("readonly", (s) => s.getAll());
    return all.map((r) => r.meta).sort((a, b) => a.name.localeCompare(b.name));
  }
  async add(meta: Sound, data: ArrayBuffer): Promise<void> {
    await wrap("readwrite", (s) => s.put({ meta, data }));
  }
  async data(id: string): Promise<ArrayBuffer | null> {
    const r = await wrap<{ data: ArrayBuffer } | undefined>("readonly", (s) => s.get(id));
    return r?.data ?? null;
  }
  async remove(id: string): Promise<void> {
    await wrap("readwrite", (s) => s.delete(id));
  }
}

/** The soundboard for this PC: IndexedDB when available, otherwise kept in memory for the session. */
export function defaultSoundStore(): SoundStore {
  return typeof indexedDB !== "undefined" ? new IdbSoundStore() : new MemorySoundStore();
}

/** Validate, decode (to learn the length) and save a new sound. Throws an Error with a friendly message. */
export async function addSoundFromFile(store: SoundStore, file: File): Promise<Sound> {
  const existing = await store.list();
  const early = checkSoundFile(file, existing.length);
  if (early) throw new Error(early);
  const data = await file.arrayBuffer();
  const seconds = await decodeSeconds(data);
  const long = checkSoundLength(seconds);
  if (long) throw new Error(long);
  const sound: Sound = {
    id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    name: soundName(file.name),
    mime: file.type || "audio/mpeg",
    seconds: Math.round(seconds * 10) / 10,
    bytes: file.size,
  };
  await store.add(sound, data);
  return sound;
}

/** Save a clip the user edited in the trim dialog (already within the length limit). */
export async function saveSound(store: SoundStore, name: string, mime: string, data: ArrayBuffer, seconds: number): Promise<Sound> {
  const existing = await store.list();
  if (existing.length >= MAX_SOUNDS) throw new Error(`The soundboard is full (${MAX_SOUNDS} sounds). Remove one first.`);
  const long = checkSoundLength(seconds);
  if (long) throw new Error(long);
  const sound: Sound = {
    id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    name: soundName(name) || "Sound",
    mime,
    seconds: Math.round(seconds * 10) / 10,
    bytes: data.byteLength,
  };
  await store.add(sound, data);
  return sound;
}
