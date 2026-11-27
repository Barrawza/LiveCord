/** Look-and-feel preferences, remembered on this PC. */

export type ThemeMode = "system" | "light" | "dark";
/** Colour themes: each one tints the whole interface (panels, backgrounds, buttons), not just the buttons. */
export const ACCENTS = ["violet", "blue", "teal", "green", "orange", "pink", "red", "graphite", "custom"] as const;
export type Accent = (typeof ACCENTS)[number];

export const SCREEN_RESOLUTIONS = ["720p", "1080p", "1440p", "source"] as const;
export type ScreenResolution = (typeof SCREEN_RESOLUTIONS)[number];
export const SCREEN_FPS = [15, 30, 60] as const;
export type ScreenFps = (typeof SCREEN_FPS)[number];

export interface Prefs {
  mode: ThemeMode;
  accent: Accent;
  /** Tell friends which game I am playing (desktop app only). */
  showGame: boolean;
  /** Show the ping (connection delay) in calls. */
  showPing: boolean;
  /** Hue (0-359) used when accent is "custom". */
  customHue: number;
  /** Play a sound when a message arrives. */
  messageSound: boolean;
  /** Do Not Disturb: no message sounds, and friends see a red dot. */
  dnd: boolean;
  /** Screen sharing quality chosen in the "Go Live" dialog. */
  screenResolution: ScreenResolution;
  screenFps: ScreenFps;
  /** Volume of soundboard clips played into the call (0..1). */
  soundboardVolume: number;
}

export const defaultPrefs: Prefs = {
  mode: "system",
  accent: "violet",
  showGame: true,
  showPing: true,
  customHue: 210,
  messageSound: true,
  dnd: false,
  screenResolution: "1080p",
  screenFps: 30,
  soundboardVolume: 1,
};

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
    customHue: typeof o.customHue === "number" && Number.isFinite(o.customHue) ? ((Math.round(o.customHue) % 360) + 360) % 360 : d.customHue,
    messageSound: typeof o.messageSound === "boolean" ? o.messageSound : d.messageSound,
    dnd: typeof o.dnd === "boolean" ? o.dnd : d.dnd,
    screenResolution: (SCREEN_RESOLUTIONS as readonly unknown[]).includes(o.screenResolution) ? (o.screenResolution as ScreenResolution) : d.screenResolution,
    screenFps: (SCREEN_FPS as readonly unknown[]).includes(o.screenFps) ? (o.screenFps as ScreenFps) : d.screenFps,
    soundboardVolume: typeof o.soundboardVolume === "number" && Number.isFinite(o.soundboardVolume) ? Math.min(1, Math.max(0, o.soundboardVolume)) : d.soundboardVolume,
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
