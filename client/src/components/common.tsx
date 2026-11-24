import { Avatar, makeStyles, tokens } from "@fluentui/react-components";
import { initials } from "../core/format";
import { findUser } from "../core/state";
import { statusLabel, statusOf, type Status } from "../core/presence";
import { store, useAppState } from "../hooks";

const useStyles = makeStyles({
  wrap: { position: "relative", display: "inline-flex", flexShrink: 0 },
  dot: {
    position: "absolute",
    right: "-1px",
    bottom: "-1px",
    width: "10px",
    height: "10px",
    borderRadius: "50%",
    border: `2px solid ${tokens.colorNeutralBackground1}`,
  },
  online: { backgroundColor: tokens.colorPaletteGreenBackground3 },
  offline: { backgroundColor: tokens.colorNeutralForeground4 },
  // idle = yellow crescent moon
  idle: { backgroundColor: tokens.colorPaletteYellowBackground3, backgroundImage: `radial-gradient(circle at 30% 30%, ${tokens.colorNeutralBackground1} 0 3px, transparent 3.5px)` },
  // mobile = a small green phone
  mobile: { width: "8px", height: "13px", borderRadius: "3px", right: "-2px", bottom: "-2px", backgroundColor: tokens.colorPaletteGreenBackground3 },
  ring: {
    boxShadow: `0 0 0 3px ${tokens.colorPaletteGreenBackground3}`,
    borderRadius: "50%",
    transition: "box-shadow 120ms ease",
  },
});

export type AvatarSize = 24 | 28 | 32 | 36 | 40 | 48 | 56 | 64 | 96;

/** A user's picture: their uploaded photo if they have one, otherwise coloured initials. */
export function UserAvatar({
  userId,
  name,
  online,
  size = 32,
  speaking,
  photo,
}: {
  userId?: number;
  name: string;
  /** undefined hides the presence dot */
  online?: boolean;
  size?: AvatarSize;
  /** green ring, used for people who are in a call */
  speaking?: boolean;
  /** explicit photo version (e.g. for a preview); normally looked up by userId */
  photo?: number | null;
}) {
  const s = useStyles();
  const state = useAppState();
  const version = photo !== undefined ? photo : userId !== undefined ? findUser(state, userId)?.avatar : undefined;
  const api = store.getApi();
  const src = userId !== undefined && version && api ? api.avatarUrl(userId, version) : undefined;
  // idle / mobile come from the server's presence info (never for myself: I know I am here)
  const info = userId !== undefined && userId !== state.session?.user.id ? state.presence[userId] : undefined;
  const status: Status | undefined = online === undefined ? undefined : !online ? "offline" : info ? statusOf({ ...info, online: true }) : "online";
  const label = status === undefined ? name : `${name} (${status === "offline" ? "offline" : statusLabel({ online: true, idle: status === "idle", mobile: status === "mobile", activity: null }).toLowerCase()})`;
  return (
    <span className={`${s.wrap} ${speaking ? s.ring : ""}`} title={label} data-speaking={speaking ? "true" : undefined}>
      <Avatar
        name={name}
        initials={initials(name)}
        size={size}
        color="colorful"
        aria-label={name}
        image={src ? { src, alt: name } : undefined}
      />
      {status !== undefined && <span className={`${s.dot} ${s[status]}`} data-status={status} aria-hidden="true" />}
    </span>
  );
}
