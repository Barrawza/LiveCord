import { useEffect, useState, useSyncExternalStore } from "react";
import { Store } from "./core/store";
import type { State } from "./core/state";
import type { AudioSettings } from "./core/audio";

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
