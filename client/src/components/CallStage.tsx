import { useEffect, useRef } from "react";
import { Button, Caption1, Text, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import {
  CallEnd24Filled,
  Headphones24Regular,
  Mic24Regular,
  MicOff24Regular,
  ShareScreenStart24Regular,
  ShareScreenStop24Regular,
  Speaker224Regular,
  SpeakerMute24Regular,
} from "@fluentui/react-icons";
import { formatDuration } from "../core/format";
import { userName } from "../core/state";
import { store, useAppState, useNow } from "../hooks";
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
  video: { width: "100%", maxHeight: "360px", borderRadius: tokens.borderRadiusLarge, backgroundColor: "#000" },
  bar: { display: "flex", gap: "12px", justifyContent: "center" },
  round: { borderRadius: "50%", width: "48px", height: "48px", minWidth: "48px", padding: 0 },
  danger: { backgroundColor: tokens.colorPaletteRedBackground3, color: "#fff", ":hover": { backgroundColor: tokens.colorPaletteRedForeground1, color: "#fff" } },
  on: { backgroundColor: tokens.colorNeutralForeground1, color: tokens.colorNeutralBackground1 },
});

function ScreenVideo({ userId }: { userId: number }) {
  const s = useStyles();
  const ref = useRef<HTMLVideoElement>(null);
  const state = useAppState();
  const mine = userId === state.session?.user.id;
  useEffect(() => {
    const el = ref.current;
    if (el) el.srcObject = store.getScreen(userId);
  }, [userId, state.screens]);
  return <video ref={ref} className={s.video} autoPlay playsInline muted data-testid={mine ? "screen-self" : "screen-remote"} aria-label={`${userName(state, userId)}'s screen`} />;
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
          return (
            <div className={s.tile} key={id} data-testid="call-tile">
              <UserAvatar userId={id} name={name} size={96} speaking={state.speaking.includes(id)} />
              <Text weight="semibold">{id === me ? `${name} (you)` : name}</Text>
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
          <Button className={mergeClasses(s.round, mv.sharing && s.on)} icon={mv.sharing ? <ShareScreenStop24Regular /> : <ShareScreenStart24Regular />} onClick={() => void store.toggleScreenShare()} aria-label={mv.sharing ? "Stop sharing screen" : "Share screen"} aria-pressed={mv.sharing} />
        </Tooltip>
        <Tooltip content="Leave call" relationship="label">
          <Button className={mergeClasses(s.round, s.danger)} icon={<CallEnd24Filled />} onClick={() => store.leaveVoice()} aria-label="Leave call" />
        </Tooltip>
      </div>
    </section>
  );
}
