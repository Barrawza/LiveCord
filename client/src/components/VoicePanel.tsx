import { Body1, Button, Caption1, Subtitle2, Text, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { CallEnd24Regular, Mic24Regular, MicOff24Regular, Speaker224Regular } from "@fluentui/react-icons";
import { chatTitle } from "../core/format";
import { userName } from "../core/state";
import { store, useAppState } from "../hooks";
import { UserAvatar } from "./common";
import { CallStage } from "./CallStage";

const useStyles = makeStyles({
  view: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "16px", padding: "24px", textAlign: "center" },
  roster: { display: "flex", flexWrap: "wrap", gap: "12px", justifyContent: "center", maxWidth: "520px" },
  person: { display: "flex", flexDirection: "column", alignItems: "center", gap: "6px", width: "88px" },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "8px 10px",
    margin: "8px",
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  barText: { flex: 1, minWidth: 0 },
});

export function VoiceChannelView({ channelId, name }: { channelId: number; name: string }) {
  const s = useStyles();
  const state = useAppState();
  const users = state.voice[channelId] ?? [];
  const inThis = state.myVoice?.channelId === channelId;
  if (inThis) {
    return (
      <section className={s.view} aria-label={`Voice channel ${name}`} style={{ padding: 0, justifyContent: "flex-start", alignItems: "stretch" }}>
        <CallStage channelId={channelId} />
      </section>
    );
  }
  return (
    <section className={s.view} aria-label={`Voice channel ${name}`}>
      <Speaker224Regular fontSize={40} />
      <Subtitle2>{name}</Subtitle2>
      {users.length === 0 ? (
        <Body1 style={{ color: tokens.colorNeutralForeground3 }}>Nobody is here yet.</Body1>
      ) : (
        <div className={s.roster}>
          {users.map((id) => (
            <div className={s.person} key={id}>
              <UserAvatar userId={id} name={userName(state, id)} size={40} speaking={state.speaking.includes(id)} />
              <Caption1 style={{ overflowWrap: "anywhere" }}>{userName(state, id)}</Caption1>
            </div>
          ))}
        </div>
      )}
      {inThis ? (
        <Button appearance="primary" icon={<CallEnd24Regular />} onClick={() => store.leaveVoice()}>
          Leave voice
        </Button>
      ) : (
        <Button appearance="primary" icon={<Mic24Regular />} onClick={() => void store.joinVoice(channelId)}>
          Join voice
        </Button>
      )}
      <Caption1 style={{ color: tokens.colorNeutralForeground3, maxWidth: "420px" }}>
        Voice is peer-to-peer. Allow microphone access when asked. Up to 8 people per channel.
      </Caption1>
    </section>
  );
}

export function VoiceBar() {
  const s = useStyles();
  const state = useAppState();
  const mv = state.myVoice;
  if (!mv) return null;
  let name = "voice";
  for (const g of state.guilds) {
    const c = g.channels.find((c) => c.id === mv.channelId);
    if (c) name = `${c.name} · ${g.name}`;
  }
  const dm = state.dms.find((d) => d.id === mv.channelId);
  if (dm) name = `Call with ${chatTitle(dm, state.session?.user.id ?? 0)}`;
  return (
    <div className={s.bar} role="status" aria-label="Voice connected">
      <div className={s.barText}>
        <Text weight="semibold" block style={{ color: tokens.colorPaletteGreenForeground1 }}>
          Voice connected
        </Text>
        <Caption1 truncate wrap={false} block>
          {name}
        </Caption1>
      </div>
      <Tooltip content={mv.muted ? "Unmute" : "Mute"} relationship="label">
        <Button
          appearance="subtle"
          icon={mv.muted ? <MicOff24Regular /> : <Mic24Regular />}
          onClick={() => store.toggleMute()}
          aria-label={mv.muted ? "Unmute microphone" : "Mute microphone"}
          aria-pressed={mv.muted}
        />
      </Tooltip>
      <Tooltip content="Disconnect" relationship="label">
        <Button appearance="subtle" icon={<CallEnd24Regular />} onClick={() => store.leaveVoice()} aria-label="Leave voice channel" />
      </Tooltip>
    </div>
  );
}
