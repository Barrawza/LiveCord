import { useEffect, useState } from "react";
import { makeStyles, tokens } from "@fluentui/react-components";
import { displayName } from "../core/state";
import { useAppState } from "../hooks";

const useStyles = makeStyles({
  overlay: {
    position: "fixed",
    inset: 0,
    zIndex: 1000,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "column",
    gap: "8px",
    backgroundColor: tokens.colorNeutralBackground1,
    animationName: { "0%": { opacity: 0 }, "15%": { opacity: 1 }, "80%": { opacity: 1 }, "100%": { opacity: 0 } },
    animationDuration: "2s",
    animationFillMode: "forwards",
    pointerEvents: "none",
    "@media (prefers-reduced-motion: reduce)": { animationDuration: "1s" },
  },
  hi: {
    fontSize: "56px",
    fontWeight: 700,
    color: tokens.colorBrandForeground1,
    animationName: { from: { transform: "scale(0.8)" }, to: { transform: "scale(1)" } },
    animationDuration: "600ms",
    animationTimingFunction: "cubic-bezier(.2,1.4,.4,1)",
  },
  sub: { fontSize: "20px", color: tokens.colorNeutralForeground2 },
});

let shown = false;

/** "Hi <name>" for two seconds when LiveCord opens and someone is signed in. */
export function Greeting() {
  const s = useStyles();
  const state = useAppState();
  const user = state.session?.user;
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!user || shown) return;
    shown = true;
    setVisible(true);
    const t = setTimeout(() => setVisible(false), 2000);
    return () => clearTimeout(t);
  }, [user]);
  if (!visible || !user) return null;
  return (
    <div className={s.overlay} role="status" aria-label={`Hi ${displayName(user)}`} data-testid="greeting">
      <div className={s.hi}>Hi, {displayName(user)} 👋</div>
      <div className={s.sub}>Welcome to LiveCord</div>
    </div>
  );
}
