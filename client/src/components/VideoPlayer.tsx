import { useCallback, useEffect, useRef, useState } from "react";
import { Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, makeStyles, mergeClasses } from "@fluentui/react-components";
import {
  FullScreenMaximize24Regular,
  FullScreenMinimize24Regular,
  Pause24Filled,
  Play24Filled,
  Speaker224Regular,
  SpeakerMute24Regular,
} from "@fluentui/react-icons";

const useStyles = makeStyles({
  box: {
    position: "relative",
    display: "inline-block",
    maxWidth: "min(520px, 100%)",
    marginTop: "4px",
    borderRadius: "14px",
    overflow: "hidden",
    backgroundColor: "#000",
    lineHeight: 0,
    boxShadow: "0 6px 24px rgba(0,0,0,0.35)",
    outline: "none",
    ":focus-visible": { boxShadow: "0 0 0 2px #fff, 0 0 0 4px #7c70ee" },
  },
  full: { maxWidth: "none", width: "100%", height: "100%", marginTop: 0, borderRadius: 0, display: "flex", alignItems: "center", justifyContent: "center" },
  video: { display: "block", maxWidth: "100%", maxHeight: "360px", minWidth: "260px", cursor: "pointer", backgroundColor: "#000" },
  videoFull: { maxHeight: "100%", maxWidth: "100%", width: "100%", height: "100%", objectFit: "contain" },
  big: {
    position: "absolute",
    inset: 0,
    display: "grid",
    placeItems: "center",
    pointerEvents: "none",
  },
  bigBtn: {
    width: "64px",
    height: "64px",
    borderRadius: "50%",
    display: "grid",
    placeItems: "center",
    color: "#fff",
    backgroundColor: "rgba(20,20,30,0.55)",
    backdropFilter: "blur(10px)",
    boxShadow: "0 4px 20px rgba(0,0,0,0.4)",
    transitionProperty: "transform, opacity",
    transitionDuration: "160ms",
  },
  bar: {
    position: "absolute",
    left: "8px",
    right: "8px",
    bottom: "8px",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    padding: "6px 10px",
    borderRadius: "999px",
    color: "#fff",
    lineHeight: 1.2,
    backgroundColor: "rgba(18,18,28,0.62)",
    backdropFilter: "blur(14px) saturate(1.4)",
    transitionProperty: "opacity, transform",
    transitionDuration: "180ms",
  },
  barHidden: { opacity: 0, transform: "translateY(6px)", pointerEvents: "none" },
  btn: {
    display: "grid",
    placeItems: "center",
    width: "30px",
    height: "30px",
    borderRadius: "50%",
    border: "none",
    background: "transparent",
    color: "inherit",
    cursor: "pointer",
    flexShrink: 0,
    ":hover": { backgroundColor: "rgba(255,255,255,0.18)" },
    ":focus-visible": { outline: "2px solid #fff" },
  },
  time: { fontSize: "12px", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", opacity: 0.95 },
  seek: { flex: 1, minWidth: "40px", accentColor: "#8d82f6", cursor: "pointer", height: "4px" },
  vol: { width: "60px", accentColor: "#8d82f6", cursor: "pointer", height: "4px" },
  speed: { fontSize: "12px", fontWeight: 600, width: "auto", padding: "0 8px", borderRadius: "999px" },
});

export function fmtClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** In-app video player: big play button, floating control bar, seek, volume, speed and full screen. */
export function VideoPlayer({ src, label }: { src: string; label: string }) {
  const s = useStyles();
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [full, setFull] = useState(false);
  const [show, setShow] = useState(true);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const wake = useCallback(() => {
    setShow(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setShow(false), 2400);
  }, []);
  useEffect(() => () => void (hideTimer.current && clearTimeout(hideTimer.current)), []);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  const toggle = () => {
    const v = video.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  };
  const seek = (delta: number) => {
    const v = video.current;
    if (v) v.currentTime = Math.min(Math.max(0, v.currentTime + delta), v.duration || v.currentTime + delta);
  };
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void box.current?.requestFullscreen?.().catch(() => undefined);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    if (e.key === " " || e.key === "k") {
      e.preventDefault();
      toggle();
    } else if (e.key === "ArrowRight") seek(5);
    else if (e.key === "ArrowLeft") seek(-5);
    else if (e.key === "f") toggleFull();
    else if (e.key === "m") {
      if (video.current) video.current.muted = !video.current.muted;
    } else return;
    wake();
  };

  const barVisible = show || !playing;
  return (
    <div
      ref={box}
      className={mergeClasses(s.box, full && s.full)}
      tabIndex={0}
      role="group"
      aria-label={`Video player: ${label}`}
      onKeyDown={onKey}
      onMouseMove={wake}
      onMouseLeave={() => playing && setShow(false)}
      data-testid="video-player"
    >
      <video
        ref={video}
        className={mergeClasses(s.video, full && s.videoFull)}
        src={src}
        preload="metadata"
        playsInline
        aria-label={label}
        data-testid="video-attachment"
        onClick={toggle}
        onDoubleClick={toggleFull}
        onPlay={() => {
          setPlaying(true);
          wake();
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onVolumeChange={(e) => {
          setVolume(e.currentTarget.volume);
          setMuted(e.currentTarget.muted);
        }}
      />
      {!playing && (
        <div className={s.big} aria-hidden="true">
          <span className={s.bigBtn}>
            <Play24Filled />
          </span>
        </div>
      )}
      <div className={mergeClasses(s.bar, !barVisible && s.barHidden)} data-testid="video-controls">
        <button className={s.btn} onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
          {playing ? <Pause24Filled /> : <Play24Filled />}
        </button>
        <span className={s.time}>{fmtClock(time)}</span>
        <input
          className={s.seek}
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(time, duration || 0)}
          aria-label="Seek"
          onChange={(e) => {
            if (video.current) video.current.currentTime = Number(e.target.value);
          }}
        />
        <span className={s.time}>{fmtClock(duration)}</span>
        <button
          className={s.btn}
          onClick={() => {
            if (video.current) video.current.muted = !video.current.muted;
          }}
          aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
        >
          {muted || volume === 0 ? <SpeakerMute24Regular /> : <Speaker224Regular />}
        </button>
        <input
          className={s.vol}
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          aria-label="Volume"
          onChange={(e) => {
            const v = video.current;
            if (!v) return;
            v.volume = Number(e.target.value);
            v.muted = v.volume === 0;
          }}
        />
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <button className={mergeClasses(s.btn, s.speed)} aria-label="Playback speed">
              {speed}×
            </button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              {SPEEDS.map((x) => (
                <MenuItem
                  key={x}
                  onClick={() => {
                    setSpeed(x);
                    if (video.current) video.current.playbackRate = x;
                  }}
                >
                  {x}×{x === 1 ? " (normal)" : ""}
                </MenuItem>
              ))}
            </MenuList>
          </MenuPopover>
        </Menu>
        <button className={s.btn} onClick={toggleFull} aria-label={full ? "Exit full screen" : "Full screen"}>
          {full ? <FullScreenMinimize24Regular /> : <FullScreenMaximize24Regular />}
        </button>
      </div>
    </div>
  );
}
