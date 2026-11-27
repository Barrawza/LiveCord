import { useEffect, useState } from "react";
import { Body1, Button, Caption1, Text, makeStyles, tokens } from "@fluentui/react-components";
import { Call24Filled, CallEnd24Filled, Dismiss16Regular } from "@fluentui/react-icons";
import { chatTitle } from "../core/format";
import { startRingtone, stopRingtone } from "../core/ringtone";
import { findChannel, userName } from "../core/state";
import { checkForUpdate, installUpdate, isDesktop, type UpdateInfo } from "../core/updater";
import { store, useAppState } from "../hooks";
import { UserAvatar } from "./common";
import { CallStage } from "./CallStage";

const useStyles = makeStyles({
  ring: {
    position: "fixed",
    top: "64px",
    right: "20px",
    zIndex: 1000,
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "14px 16px",
    minWidth: "300px",
    borderRadius: "16px",
    color: tokens.colorNeutralForeground1,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorBrandStroke1}`,
    boxShadow: tokens.shadow64,
    animationName: { from: { transform: "translateY(-12px)", opacity: 0 }, to: { transform: "none", opacity: 1 } },
    animationDuration: "220ms",
  },
  pulse: { animationName: "ringPulse", animationDuration: "1.4s", animationIterationCount: "infinite", borderRadius: "50%" },
  grow: { flex: 1, minWidth: 0 },
  accept: { backgroundColor: tokens.colorPaletteGreenBackground3, color: "#fff", ":hover": { backgroundColor: tokens.colorPaletteGreenForeground1 } },
  decline: { backgroundColor: tokens.colorPaletteRedBackground3, color: "#fff", ":hover": { backgroundColor: tokens.colorPaletteRedForeground1 } },
  banner: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "8px 16px",
    backgroundColor: tokens.colorBrandBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  people: { display: "flex", gap: "4px", flex: 1, alignItems: "center", minWidth: 0 },
  update: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "6px 16px",
    backgroundColor: tokens.colorBrandBackground,
    color: tokens.colorNeutralForegroundOnBrand,
  },
});

/** Ringing card for a call someone started in a DM or group chat. */
export function IncomingCall() {
  const s = useStyles();
  const state = useAppState();
  const call = state.incomingCall;
  const channelId = call?.channelId;

  useEffect(() => {
    if (channelId === undefined) return;
    startRingtone();
    // stop ringing by itself so an unattended PC is not beeping forever
    const t = setTimeout(() => store.declineCall(), 45_000);
    return () => {
      clearTimeout(t);
      stopRingtone();
    };
  }, [channelId]);

  if (!call) return null;
  const me = state.session?.user.id ?? 0;
  const ch = findChannel(state, call.channelId);
  const caller = userName(state, call.from);
  const where = ch && ch.kind === "group" ? chatTitle(ch, me) : null;
  return (
    <div className={s.ring} role="alertdialog" aria-label="Incoming call" data-testid="incoming-call">
      <span className={s.pulse}>
        <UserAvatar userId={call.from} name={caller} size={48} />
      </span>
      <div className={s.grow}>
        <Text weight="semibold" block truncate wrap={false}>
          {caller}
        </Text>
        <Caption1 style={{ color: tokens.colorNeutralForeground3 }}>{where ? `is calling in ${where}…` : "is calling you…"}</Caption1>
      </div>
      <Button shape="circular" className={s.decline} icon={<CallEnd24Filled />} onClick={() => store.declineCall()} aria-label="Decline call" />
      <Button shape="circular" className={s.accept} icon={<Call24Filled />} onClick={() => void store.answerCall()} aria-label="Accept call" />
    </div>
  );
}

/** Shown above a DM / group chat while a call is going on in it. */
export function CallBanner({ channelId }: { channelId: number }) {
  const s = useStyles();
  const state = useAppState();
  const users = state.voice[channelId] ?? [];
  const inCall = state.myVoice?.channelId === channelId;
  if (inCall) return <CallStage channelId={channelId} />;
  if (users.length === 0) return null;
  return (
    <div className={s.banner} role="status" data-testid="call-banner">
      <Call24Filled />
      <div className={s.people}>
        {users.map((id) => (
          <UserAvatar key={id} userId={id} name={userName(state, id)} size={28} speaking={state.speaking.includes(id)} />
        ))}
        <Body1 style={{ marginLeft: 6 }}>{inCall ? "You are in this call" : "Call in progress"}</Body1>
      </div>
      {inCall ? (
        <Button size="small" className={s.decline} icon={<CallEnd24Filled />} onClick={() => store.leaveVoice()}>
          Leave
        </Button>
      ) : (
        <Button size="small" className={s.accept} icon={<Call24Filled />} onClick={() => void store.callChannel(channelId)}>
          Join
        </Button>
      )}
    </div>
  );
}

/** Looks for a newer installer on the server shortly after sign-in (desktop app only). */
export function UpdateBanner() {
  const s = useStyles();
  const state = useAppState();
  const base = state.session?.baseUrl;
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!base || !isDesktop()) return;
    let alive = true;
    const t = setTimeout(() => {
      checkForUpdate(base)
        .then((u) => alive && setUpdate(u))
        .catch(() => undefined); // an unreachable update feed must never bother anyone
    }, 4000);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [base]);

  if (!update || hidden || !base) return null;
  return (
    <div className={s.update} role="status" data-testid="update-banner">
      <Text style={{ flex: 1, color: "inherit" }}>
        Version {update.version} is available (you have {update.current}).
      </Text>
      <Button
        size="small"
        appearance="secondary"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          installUpdate(base).catch((e) => {
            setBusy(false);
            store.setNotice(`Update failed: ${e instanceof Error ? e.message : String(e)}`);
          });
        }}
      >
        {busy ? "Updating…" : "Update and restart"}
      </Button>
      <Button size="small" appearance="transparent" icon={<Dismiss16Regular />} onClick={() => setHidden(true)} aria-label="Hide" style={{ color: "inherit" }} />
    </div>
  );
}
