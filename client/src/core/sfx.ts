/** Short synthesised sound effects (no audio files needed). Safe to call when audio is unavailable. */
let ctx: AudioContext | null = null;
let last = 0;

function context(): AudioContext | null {
  try {
    if (!ctx || ctx.state === "closed") ctx = new AudioContext();
    void ctx.resume().catch(() => undefined);
    return ctx;
  } catch {
    return null;
  }
}

/** A soft two-note "pop" for a new message. Rate-limited so a burst of messages is not a machine gun. */
export function playMessageSound(volume = 0.35, now = Date.now(), force = false): boolean {
  if (!force && now - last < 350) return false;
  const c = context();
  if (!c) return false;
  last = now;
  const t = c.currentTime;
  [
    [740, 0],
    [988, 0.09],
  ].forEach(([freq, delay]) => {
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0, t + delay);
    g.gain.linearRampToValueAtTime(volume, t + delay + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.22);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(t + delay);
    osc.stop(t + delay + 0.25);
  });
  return true;
}
