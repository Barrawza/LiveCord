import { useEffect, useRef, useState } from "react";
import { Button, Caption1, Text, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import {
  CallEnd24Filled,
  FullScreenMaximize24Regular,
  FullScreenMinimize24Regular,
  Headphones24Regular,
  HeadphonesSoundWave24Regular,
  Mic24Regular,
  MicOff24Regular,
  ShareScreenStart24Regular,
  ShareScreenStop24Regular,
  Speaker224Regular,
  SpeakerMute24Regular,
} from "@fluentui/react-icons";
import { formatDuration } from "../core/format";
import { userName } from "../core/state";
import { setWindowFullscreen } from "../core/desktop";
import { store, useAppState, useNow } from "../hooks";
import { GoLiveDialog } from "./GoLiveDialog";
import { UserAvatar } from "./common";

const useStyles = makeStyles({
  stage: {
    display: "flex",
    flexDirection: "column",
    gap: "16px",
    padding: "16px",
    minHeight: "280px",
    backgroundColor: tokens.colorNeutralBackground3,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  top: { display: "flex", justifyContent: "space-between", alignItems: "center", color: tokens.colorNeutralForeground2 },
  tiles: { flex: 1, display: "flex", flexWrap: "wrap", gap: "16px", justifyContent: "center", alignItems: "center" },
  tile: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "8px",
    padding: "20px 16px 12px",
    minWidth: "150px",
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  badge: { position: "absolute", top: "8px", left: "8px", color: tokens.colorPaletteRedForeground1 },
  muteBtn: { position: "absolute", top: "4px", right: "4px" },
  stream: { position: "relative", borderRadius: tokens.borderRadiusLarge, overflow: "hidden", backgroundColor: "#000", lineHeight: 0, alignSelf: "center", width: "100%", maxWidth: "960px" },
  streamFull: { maxWidth: "none", borderRadius: 0, display: "flex", alignItems: "center", justifyContent: "center", height: "100%" },
  video: { width: "100%", maxHeight: "420px", backgroundColor: "#000", display: "block" },
  videoFull: { maxHeight: "100%", height: "100%", objectFit: "contain" },
  streamBar: {
    position: "absolute",
    left: "10px",
    right: "10px",
    bottom: "10px",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "6px 6px 6px 14px",
    borderRadius: "999px",
    color: "#fff",
    lineHeight: 1.2,
    backgroundColor: "rgba(18,18,28,0.62)",
    backdropFilter: "blur(14px)",
    transitionProperty: "opacity",
    transitionDuration: "180ms",
  },
  hidden: { opacity: 0, pointerEvents: "none" },
  fsBtn: { color: "#fff", minWidth: "32px" },
  muteIcon: { position: "absolute", top: "8px", left: "8px", color: tokens.colorPaletteRedForeground1 },
  bar: { display: "flex", gap: "12px", justifyContent: "center" },
  round: { borderRadius: "50%", width: "48px", height: "48px", minWidth: "48px", padding: 0 },
  danger: { backgroundColor: tokens.colorPaletteRedBackground3, color: "#fff", ":hover": { backgroundColor: tokens.colorPaletteRedForeground1, color: "#fff" } },
  on: { backgroundColor: tokens.colorNeutralForeground1, color: tokens.colorNeutralBackground1 },
});

/** Someone's shared screen, shown in the app (not a browser tab) with a full-screen button and the real stream size. */
function ScreenVideo({ userId }: { userId: number }) {
  const s = useStyles();
  const ref = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const state = useAppState();
  const mine = userId === state.session?.user.id;
  const [full, setFull] = useState(false);
  const [size, setSize] = useState("");
  const [show, setShow] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.srcObject = store.getScreen(userId);
  }, [userId, state.screens]);
  useEffect(() => {
    const on = () => {
      const isFull = document.fullscreenElement === box.current;
      setFull(isFull);
      void setWindowFullscreen(isFull);
    };
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const wake = () => {
    setShow(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setShow(false), 2600);
  };
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void box.current?.requestFullscreen?.().catch(() => undefined);
  };
  const name = userName(state, userId);
  return (
    <div ref={box} className={mergeClasses(s.stream, full && s.streamFull)} onMouseMove={wake} data-testid="stream-box" data-fullscreen={full ? "true" : "false"}>
      <video
        ref={ref}
        className={mergeClasses(s.video, full && s.videoFull)}
        autoPlay
        playsInline
        muted
        onDoubleClick={toggleFull}
        onLoadedMetadata={(e) => setSize(`${e.currentTarget.videoWidth}×${e.currentTarget.videoHeight}`)}
        onResize={(e) => setSize(`${e.currentTarget.videoWidth}×${e.currentTarget.videoHeight}`)}
        data-testid={mine ? "screen-self" : "screen-remote"}
        aria-label={`${name}'s screen`}
      />
      <div className={mergeClasses(s.streamBar, full && !show && s.hidden)}>
        <Text weight="semibold" style={{ color: "#fff", flex: 1 }}>
          {mine ? "Your screen" : `${name}'s screen`}
          {size ? ` · ${size}` : ""}
        </Text>
        <Tooltip content={full ? "Exit full screen" : "Full screen"} relationship="label">
          <Button className={s.fsBtn} appearance="transparent" icon={full ? <FullScreenMinimize24Regular /> : <FullScreenMaximize24Regular />} onClick={toggleFull} aria-label={full ? "Exit full screen" : "Full screen"} data-testid="stream-fullscreen" />
        </Tooltip>
      </div>
    </div>
  );
}

/** The call: big avatars (green ring when talking), a screen-share view, call length, ping and the control bar. */
export function CallStage({ channelId }: { channelId: number }) {
  const s = useStyles();
  const state = useAppState();
  const now = useNow(1000);
  const mv = state.myVoice;
  if (!mv || mv.channelId !== channelId) return null;
  const me = state.session?.user.id ?? 0;
  const users = state.voice[channelId] ?? [];
  const ping = state.ping;
  const [live, setLive] = useState(false);

  return (
    <section className={s.stage} aria-label="Call" data-testid="call-stage">
      <div className={s.top}>
        <Text weight="semibold" data-testid="call-timer">{formatDuration(now - mv.startedAt)}</Text>
        <Caption1 data-testid="call-ping">
          Ping: {ping.server === null ? "…" : `${ping.server} ms`}
          {ping.peer !== null ? ` · peers ${ping.peer} ms` : ""}
        </Caption1>
      </div>
      {state.screens.map((id) => (
        <ScreenVideo key={id} userId={id} />
      ))}
      <div className={s.tiles}>
        {users.map((id) => {
          const muted = state.mutedUsers.includes(id);
          const name = userName(state, id);
          const flags = id === me ? { muted: mv.muted, deafened: mv.deafened } : state.voiceFlags[id];
          return (
            <div className={s.tile} key={id} data-testid="call-tile">
              <UserAvatar userId={id} name={name} size={96} speaking={state.speaking.includes(id)} />
              <Text weight="semibold">{id === me ? `${name} (you)` : name}</Text>
              {(flags?.muted || flags?.deafened) && (
                <span className={s.muteIcon} data-testid={flags.deafened ? "deafened-icon" : "muted-icon"} aria-label={flags.deafened ? "Deafened" : "Microphone muted"} title={flags.deafened ? "Deafened" : "Microphone muted"}>
                  {flags.deafened ? <HeadphonesSoundWave24Regular /> : <MicOff24Regular />}
                </span>
              )}
              {muted && <SpeakerMute24Regular className={s.badge} aria-label="Muted for you" />}
              {id !== me && (
                <Tooltip content={muted ? "Unmute for me" : "Mute for me"} relationship="label">
                  <Button
                    className={s.muteBtn}
                    appearance="subtle"
                    size="small"
                    icon={muted ? <SpeakerMute24Regular /> : <Speaker224Regular />}
                    aria-label={muted ? `Unmute ${name}` : `Mute ${name}`}
                    aria-pressed={muted}
                    onClick={() => store.setUserMuted(id, !muted)}
                  />
                </Tooltip>
              )}
            </div>
          );
        })}
      </div>
      <div className={s.bar}>
        <Tooltip content={mv.muted ? "Unmute" : "Mute"} relationship="label">
          <Button className={mergeClasses(s.round, mv.muted && s.on)} icon={mv.muted ? <MicOff24Regular /> : <Mic24Regular />} onClick={() => store.toggleMute()} aria-label={mv.muted ? "Unmute microphone" : "Mute microphone"} aria-pressed={mv.muted} />
        </Tooltip>
        <Tooltip content={mv.deafened ? "Undeafen" : "Deafen"} relationship="label">
          <Button className={mergeClasses(s.round, mv.deafened && s.on)} icon={<Headphones24Regular />} onClick={() => store.toggleDeafen()} aria-label={mv.deafened ? "Undeafen" : "Deafen"} aria-pressed={mv.deafened} />
        </Tooltip>
        <Tooltip content={mv.sharing ? "Stop sharing" : "Share your screen"} relationship="label">
          <Button className={mergeClasses(s.round, mv.sharing && s.on)} icon={mv.sharing ? <ShareScreenStop24Regular /> : <ShareScreenStart24Regular />} onClick={() => (mv.sharing ? void store.toggleScreenShare() : setLive(true))} aria-label={mv.sharing ? "Stop sharing screen" : "Share screen"} aria-pressed={mv.sharing} />
        </Tooltip>
        <Tooltip content="Leave call" relationship="label">
          <Button className={mergeClasses(s.round, s.danger)} icon={<CallEnd24Filled />} onClick={() => store.leaveVoice()} aria-label="Leave call" />
        </Tooltip>
      </div>
    <GoLiveDialog open={live} onClose={() => setLive(false)} />
    </section>
  );
}
