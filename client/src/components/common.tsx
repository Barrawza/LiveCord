import { Avatar, makeStyles, tokens } from "@fluentui/react-components";
import { initials } from "../core/format";
import { findUser } from "../core/state";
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
  ring: { boxShadow: `0 0 0 2px ${tokens.colorPaletteGreenBackground3}`, borderRadius: "50%" },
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
  return (
    <span
      className={`${s.wrap} ${speaking ? s.ring : ""}`}
      title={online === undefined ? name : `${name} (${online ? "online" : "offline"})`}
    >
      <Avatar
        name={name}
        initials={initials(name)}
        size={size}
        color="colorful"
        aria-label={name}
        image={src ? { src, alt: name } : undefined}
      />
      {online !== undefined && <span className={`${s.dot} ${online ? s.online : s.offline}`} aria-hidden="true" />}
    </span>
  );
}
