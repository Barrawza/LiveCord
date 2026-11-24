/** Look-and-feel preferences, remembered on this PC. */

export type ThemeMode = "system" | "light" | "dark";
export const ACCENTS = ["violet", "blue", "teal", "green", "orange", "pink", "red"] as const;
export type Accent = (typeof ACCENTS)[number];

export interface Prefs {
  mode: ThemeMode;
  accent: Accent;
  /** Tell friends which game I am playing (desktop app only). */
  showGame: boolean;
  /** Show the ping (connection delay) in calls. */
  showPing: boolean;
}

export const defaultPrefs: Prefs = { mode: "system", accent: "violet", showGame: true, showPing: true };

const KEY = "livecord.prefs";
type Store = Pick<Storage, "getItem" | "setItem"> | null | undefined;

export function sanitizePrefs(raw: unknown): Prefs {
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const d = defaultPrefs;
  return {
    mode: o.mode === "light" || o.mode === "dark" || o.mode === "system" ? o.mode : d.mode,
    accent: (ACCENTS as readonly unknown[]).includes(o.accent) ? (o.accent as Accent) : d.accent,
    showGame: typeof o.showGame === "boolean" ? o.showGame : d.showGame,
    showPing: typeof o.showPing === "boolean" ? o.showPing : d.showPing,
  };
}

export function loadPrefs(storage: Store): Prefs {
  try {
    const raw = storage?.getItem(KEY);
    return sanitizePrefs(raw ? JSON.parse(raw) : {});
  } catch {
    return { ...defaultPrefs };
  }
}

export function savePrefs(storage: Store, p: Prefs): void {
  try {
    storage?.setItem(KEY, JSON.stringify(p));
  } catch {
    /* just not remembered */
  }
}

/** Whether the dark theme applies, given the choice and what the system prefers. */
export function resolveDark(mode: ThemeMode, systemDark: boolean): boolean {
  return mode === "system" ? systemDark : mode === "dark";
}

export class PrefsStore {
  private value: Prefs;
  private listeners = new Set<() => void>();
  constructor(private readonly storage: Store) {
    this.value = loadPrefs(storage);
  }
  get = (): Prefs => this.value;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  set(patch: Partial<Prefs>): void {
    this.value = sanitizePrefs({ ...this.value, ...patch });
    savePrefs(this.storage, this.value);
    this.listeners.forEach((l) => l());
  }
}
