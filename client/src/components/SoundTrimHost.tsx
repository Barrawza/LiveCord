import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Slider,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { Play24Filled, Stop24Filled } from "@fluentui/react-icons";
import { MAX_SOUND_SECONDS, saveSound } from "../core/soundboard";
import { clampRange, encodeWav, peaksOf, round1, sliceChannels, trimQueue } from "../core/soundtrim";
import { errorText } from "../core/store";
import { soundStore } from "../hooks";

const useStyles = makeStyles({
  wave: { width: "100%", height: "88px", borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground3, display: "block" },
  row: { display: "flex", alignItems: "center", gap: "10px" },
  range: { display: "grid", gridTemplateColumns: "56px 1fr 52px", alignItems: "center", gap: "8px" },
  stack: { display: "flex", flexDirection: "column", gap: "10px" },
});

const fmt = (n: number) => `${n.toFixed(1)}s`;

/**
 * Editor shown after picking a sound: choose which part of the clip to keep (at most 20 seconds),
 * listen to it, then add it to the soundboard. Lives at app level so it stays open when the
 * soundboard popup closes.
 */
export function SoundTrimHost() {
  const queue = useSyncExternalStore(trimQueue.subscribe, trimQueue.get);
  const file = queue[0] ?? null;
  return file ? <TrimDialog key={`${file.name}-${file.size}-${file.lastModified}`} file={file} /> : null;
}

function TrimDialog({ file }: { file: File }) {
  const s = useStyles();
  const [buffer, setBuffer] = useState<AudioBuffer | null>(null);
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [name, setName] = useState(file.name.replace(/\.[^.]+$/, "").slice(0, 24));
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const srcRef = useRef<AudioBufferSourceNode | null>(null);

  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const data = await file.arrayBuffer();
        const Ctx = typeof AudioContext !== "undefined" ? AudioContext : undefined;
        if (!Ctx) throw new Error("Audio is not available in this window.");
        const ctx = new Ctx();
        ctxRef.current = ctx;
        const buf = await ctx.decodeAudioData(data.slice(0)).catch(() => {
          throw new Error("That audio file could not be read.");
        });
        if (dead) return;
        setBytes(data);
        setBuffer(buf);
        setStart(0);
        setEnd(round1(Math.min(buf.duration, MAX_SOUND_SECONDS)));
      } catch (e) {
        if (!dead) setError(errorText(e));
      }
    })();
    return () => {
      dead = true;
      try {
        srcRef.current?.stop();
      } catch {
        /* already stopped */
      }
      void ctxRef.current?.close().catch(() => undefined);
    };
  }, [file]);

  const peaks = useMemo(() => (buffer ? peaksOf(buffer.getChannelData(0), 240) : []), [buffer]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !buffer) return;
    const w = (c.width = c.clientWidth * 2 || 640);
    const h = (c.height = c.clientHeight * 2 || 176);
    const g = c.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, w, h);
    const bar = w / peaks.length;
    const a = (start / buffer.duration) * peaks.length;
    const b = (end / buffer.duration) * peaks.length;
    const cs = getComputedStyle(c);
    const on = cs.getPropertyValue("--wave-on") || "#7c5cff";
    const off = cs.getPropertyValue("--wave-off") || "#8886";
    peaks.forEach((p, i) => {
      g.fillStyle = i >= a && i < b ? on : off;
      const bh = Math.max(4, p * h * 0.9);
      g.fillRect(i * bar + 1, (h - bh) / 2, Math.max(1, bar - 2), bh);
    });
  }, [peaks, start, end, buffer]);

  const duration = buffer?.duration ?? 0;
  const length = round1(end - start);
  const tooLong = length > MAX_SOUND_SECONDS + 0.05;
  const whole = buffer !== null && start === 0 && end >= round1(duration) - 0.05;

  const move = (which: "start" | "end", value: number) => {
    // dragging one handle past the 20 s limit pulls the other along, so the choice always fits
    if (which === "start") {
      const r = clampRange(value, Math.max(end, value + 0.1), duration);
      const e = r.end - r.start > MAX_SOUND_SECONDS ? r.start + MAX_SOUND_SECONDS : r.end;
      setStart(r.start);
      setEnd(round1(e));
    } else {
      const r = clampRange(Math.min(start, value - 0.1), value, duration);
      const st = r.end - r.start > MAX_SOUND_SECONDS ? r.end - MAX_SOUND_SECONDS : r.start;
      setStart(round1(st));
      setEnd(r.end);
    }
    stop();
  };

  const stop = () => {
    try {
      srcRef.current?.stop();
    } catch {
      /* already stopped */
    }
    srcRef.current = null;
    setPlaying(false);
  };

  const play = async () => {
    const ctx = ctxRef.current;
    if (!ctx || !buffer) return;
    stop();
    await ctx.resume().catch(() => undefined);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.onended = () => setPlaying(false);
    src.start(0, start, end - start);
    srcRef.current = src;
    setPlaying(true);
  };

  const finish = () => {
    stop();
    trimQueue.shift();
  };

  const add = async () => {
    if (!buffer || !bytes) return;
    setBusy(true);
    setError(null);
    try {
      if (whole && duration <= MAX_SOUND_SECONDS) {
        // untouched and short enough: keep the original file as it is
        await saveSound(soundStore, name || file.name, file.type || "audio/mpeg", bytes, duration);
      } else {
        const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i));
        const cut = sliceChannels(channels, buffer.sampleRate, start, end);
        await saveSound(soundStore, name || file.name, "audio/wav", encodeWav(cut, buffer.sampleRate), end - start);
      }
      window.dispatchEvent(new Event("livecord-sounds-changed"));
      finish();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open modalType="modal" onOpenChange={(_, d) => !d.open && finish()}>
      <DialogSurface aria-label="Edit sound" data-testid="sound-trim">
        <DialogBody>
          <DialogTitle>Edit sound</DialogTitle>
          <DialogContent className={s.stack}>
            {!buffer && !error && <Body1>Reading the file…</Body1>}
            {buffer && (
              <>
                <Body1>
                  “{file.name}” is {fmt(duration)} long. {duration > MAX_SOUND_SECONDS ? `Soundboard sounds can be at most ${MAX_SOUND_SECONDS} seconds: choose the part to keep.` : "Keep all of it or choose a part."}
                </Body1>
                <canvas ref={canvas} className={s.wave} style={{ ["--wave-on" as string]: tokens.colorBrandForeground1, ["--wave-off" as string]: tokens.colorNeutralStroke1 }} aria-label="Sound waveform" />
                <div className={s.range}>
                  <Caption1>Start</Caption1>
                  <Slider min={0} max={Math.max(0.1, round1(duration))} step={0.1} value={start} onChange={(_, d) => move("start", d.value)} aria-label="Start of the sound" data-testid="trim-start" />
                  <Caption1>{fmt(start)}</Caption1>
                </div>
                <div className={s.range}>
                  <Caption1>End</Caption1>
                  <Slider min={0} max={Math.max(0.1, round1(duration))} step={0.1} value={end} onChange={(_, d) => move("end", d.value)} aria-label="End of the sound" data-testid="trim-end" />
                  <Caption1>{fmt(end)}</Caption1>
                </div>
                <div className={s.row}>
                  <Button icon={playing ? <Stop24Filled /> : <Play24Filled />} onClick={() => (playing ? stop() : void play())}>
                    {playing ? "Stop" : "Listen"}
                  </Button>
                  <Caption1 data-testid="trim-length" style={{ color: tooLong ? tokens.colorPaletteRedForeground1 : undefined }}>
                    Selected: {fmt(length)} of {MAX_SOUND_SECONDS}s max
                  </Caption1>
                </div>
                <Field label="Name">
                  <Input value={name} maxLength={24} onChange={(_, d) => setName(d.value)} aria-label="Sound name" />
                </Field>
              </>
            )}
            {error && (
              <Caption1 style={{ color: tokens.colorPaletteRedForeground1 }} role="alert">
                {error}
              </Caption1>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={finish}>
              Cancel
            </Button>
            <Button appearance="primary" disabled={!buffer || busy || tooLong} onClick={() => void add()}>
              Add to soundboard
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
