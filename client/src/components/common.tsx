import { Avatar, makeStyles, tokens } from "@fluentui/react-components";
import { initials } from "../core/format";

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
});

export function UserAvatar({
  name,
  online,
  size = 32,
}: {
  name: string;
  /** undefined hides the presence dot */
  online?: boolean;
  size?: 24 | 28 | 32 | 36 | 40;
}) {
  const s = useStyles();
  return (
    <span className={s.wrap} title={online === undefined ? name : `${name} (${online ? "online" : "offline"})`}>
      <Avatar name={name} initials={initials(name)} size={size} color="colorful" aria-label={name} />
      {online !== undefined && (
        <span className={`${s.dot} ${online ? s.online : s.offline}`} aria-hidden="true" />
      )}
    </span>
  );
}
