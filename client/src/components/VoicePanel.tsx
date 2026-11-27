import { Body1, Button, Caption1, Subtitle2, makeStyles, tokens } from "@fluentui/react-components";
import { CallEnd24Regular, Mic24Regular, Speaker224Regular } from "@fluentui/react-icons";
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
