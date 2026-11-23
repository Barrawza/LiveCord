/** A synthesised two-tone ring (no audio file needed). Safe to call when audio is unavailable. */
let ctx: AudioContext | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

function beep(c: AudioContext, at: number, freq: number): void {
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(0.12, at + 0.03);
  g.gain.linearRampToValueAtTime(0, at + 0.32);
  osc.connect(g);
  g.connect(c.destination);
  osc.start(at);
  osc.stop(at + 0.35);
}

export function startRingtone(): void {
  stopRingtone();
  try {
    ctx = new AudioContext();
    const c = ctx;
    void c.resume().catch(() => undefined);
    const ring = () => {
      const t = c.currentTime;
      beep(c, t, 659);
      beep(c, t + 0.4, 523);
    };
    ring();
    timer = setInterval(ring, 2200);
  } catch {
    /* no audio available: the visual prompt is still shown */
  }
}

export function stopRingtone(): void {
  if (timer) clearInterval(timer);
  timer = null;
  void ctx?.close().catch(() => undefined);
  ctx = null;
}
