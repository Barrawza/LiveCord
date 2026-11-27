import type { PresenceInfo } from "./types";

export type Status = "offline" | "online" | "idle" | "mobile" | "dnd";

export const OFFLINE: PresenceInfo = { online: false, idle: false, mobile: false, activity: null, dnd: false };

export function toPresence(p: { online: boolean; idle?: boolean; mobile?: boolean; activity?: string | null; dnd?: boolean }): PresenceInfo {
  return { online: p.online, idle: !!p.idle, mobile: !!p.mobile, activity: p.activity ?? null, dnd: !!p.dnd };
}

/** The one status shown next to a person. */
export function statusOf(p: PresenceInfo | undefined): Status {
  if (!p?.online) return "offline";
  if (p.dnd) return "dnd";
  if (p.mobile) return "mobile";
  if (p.idle) return "idle";
  return "online";
}

export function statusLabel(p: PresenceInfo | undefined): string {
  switch (statusOf(p)) {
    case "offline":
      return "Offline";
    case "dnd":
      return "Do Not Disturb";
    case "idle":
      return "Idle";
    case "mobile":
      return "Online on mobile";
    default:
      return "Online";
  }
}

export const IDLE_AFTER_MS = 5 * 60_000;

/** Idle = no keyboard/mouse activity for a while. Someone playing a game counts as active. */
export function isIdle(lastInputAt: number, now: number, hasActivity: boolean, afterMs = IDLE_AFTER_MS): boolean {
  return !hasActivity && now - lastInputAt >= afterMs;
}

export function looksMobile(userAgent: string): boolean {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent);
}

export interface IdleSource {
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

/** Watches input events and reports changes between active and idle. */
export class IdleMonitor {
  private last: number;
  private idle = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly bump = () => this.touch();

  constructor(
    private readonly onChange: (idle: boolean) => void,
    private readonly opts: {
      source: IdleSource;
      now?: () => number;
      hasActivity?: () => boolean;
      afterMs?: number;
      checkMs?: number;
    },
  ) {
    this.last = (opts.now ?? Date.now)();
  }

  private clock(): number {
    return (this.opts.now ?? Date.now)();
  }

  start(): void {
    for (const t of ["mousemove", "mousedown", "keydown", "wheel", "touchstart", "focus"]) this.opts.source.addEventListener(t, this.bump);
    this.timer = setInterval(() => this.check(), this.opts.checkMs ?? 15_000);
  }

  stop(): void {
    for (const t of ["mousemove", "mousedown", "keydown", "wheel", "touchstart", "focus"]) this.opts.source.removeEventListener(t, this.bump);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  touch(): void {
    this.last = this.clock();
    this.set(false);
  }

  check(): void {
    this.set(isIdle(this.last, this.clock(), this.opts.hasActivity?.() ?? false, this.opts.afterMs));
  }

  private set(idle: boolean): void {
    if (idle === this.idle) return;
    this.idle = idle;
    this.onChange(idle);
  }
}
