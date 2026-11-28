import { useEffect, useState, useSyncExternalStore } from "react";
import { Store } from "./core/store";
import type { State } from "./core/state";
import type { AudioSettings } from "./core/audio";
import { PrefsStore, type Prefs } from "./core/prefs";

function safeStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  try {
    const s = window.localStorage;
    s.getItem("discordlite.probe");
    return s;
  } catch {
    return null;
  }
}

export const store = new Store({ storage: safeStorage() });
export const prefsStore = new PrefsStore(safeStorage());

export function usePrefs(): Prefs {
  return useSyncExternalStore(prefsStore.subscribe, prefsStore.get);
}

/** Which person's profile is open (null = none). Any component can open one. */
const profileUi = {
  id: null as number | null,
  fns: new Set<() => void>(),
  open(id: number | null) {
    this.id = id;
    this.fns.forEach((f) => f());
  },
};
export const openProfile = (id: number | null): void => profileUi.open(id);
export function useProfileTarget(): number | null {
  return useSyncExternalStore(
    (f) => {
      profileUi.fns.add(f);
      return () => profileUi.fns.delete(f);
    },
    () => profileUi.id,
  );
}

export function useAppState(): State {
  return useSyncExternalStore(store.subscribe, store.getState);
}

export function useAudioSettings(): AudioSettings {
  return useSyncExternalStore(store.subscribeAudio, store.getAudio);
}

/** Re-renders on an interval so time-based UI (typing indicators) can expire. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function useAsyncAction(): { busy: boolean; error: string | null; run: (fn: () => Promise<void>) => Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/** The picture viewer: any component can open one (chat photos, profile photos). */
export interface LightboxItem {
  src: string;
  name: string;
  kind?: "image" | "video";
}
const lightboxUi = {
  state: null as { items: LightboxItem[]; index: number } | null,
  fns: new Set<() => void>(),
  set(s: { items: LightboxItem[]; index: number } | null) {
    this.state = s;
    this.fns.forEach((f) => f());
  },
};
export const openLightbox = (items: LightboxItem[], index = 0): void => lightboxUi.set(items.length ? { items, index } : null);
export const closeLightbox = (): void => lightboxUi.set(null);
export const setLightboxIndex = (index: number): void => {
  const s = lightboxUi.state;
  if (s) lightboxUi.set({ ...s, index });
};
export function useLightbox(): { items: LightboxItem[]; index: number } | null {
  return useSyncExternalStore(
    (f) => {
      lightboxUi.fns.add(f);
      return () => lightboxUi.fns.delete(f);
    },
    () => lightboxUi.state,
  );
}

/** The soundboard clips kept on this PC. */
import { defaultSoundStore, type Sound } from "./core/soundboard";
export const soundStore = defaultSoundStore();

export function useSounds(): { sounds: Sound[]; reload: () => Promise<void> } {
  const [sounds, setSounds] = useState<Sound[]>([]);
  const reload = async () => {
    try {
      setSounds(await soundStore.list());
    } catch {
      setSounds([]);
    }
  };
  useEffect(() => {
    void reload();
    // the trim dialog saves sounds from outside this component
    const again = () => void reload();
    window.addEventListener("livecord-sounds-changed", again);
    return () => window.removeEventListener("livecord-sounds-changed", again);
  }, []);
  return { sounds, reload };
}
