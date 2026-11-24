import { useEffect, useMemo, useState } from "react";
import { Input, makeStyles, tokens } from "@fluentui/react-components";

interface Emoji {
  emoji: string;
  annotation: string;
  tags?: string[];
  group: number;
  version: number;
}

const GROUPS: { id: number; icon: string; label: string }[] = [
  { id: 0, icon: "😀", label: "Smileys" },
  { id: 1, icon: "👋", label: "People" },
  { id: 3, icon: "🐶", label: "Animals" },
  { id: 4, icon: "🍔", label: "Food" },
  { id: 5, icon: "✈️", label: "Travel" },
  { id: 6, icon: "⚽", label: "Activities" },
  { id: 7, icon: "💡", label: "Objects" },
  { id: 8, icon: "❤️", label: "Symbols" },
  { id: 9, icon: "🏳️", label: "Flags" },
];

const useStyles = makeStyles({
  root: { width: "340px", maxWidth: "100%", display: "flex", flexDirection: "column", gap: "6px" },
  tabs: { display: "flex", gap: "2px" },
  tab: { flex: 1, border: "none", background: "transparent", borderRadius: tokens.borderRadiusMedium, padding: "4px 0", cursor: "pointer", fontSize: "18px", ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover } },
  tabOn: { backgroundColor: tokens.colorBrandBackground2 },
  grid: { height: "260px", overflowY: "auto", display: "grid", gridTemplateColumns: "repeat(8, 1fr)", alignContent: "start", gap: "2px" },
  emoji: { border: "none", background: "transparent", cursor: "pointer", fontSize: "22px", lineHeight: "32px", borderRadius: tokens.borderRadiusMedium, padding: 0, ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover } },
});

let cache: Promise<Emoji[]> | null = null;
function loadEmoji(): Promise<Emoji[]> {
  // the emoji list ships inside the app (separate chunk, loaded once); nothing is fetched from the internet
  cache ??= import("emoji-picker-element-data/en/emojibase/data.json").then((m) => (m.default as Emoji[]).filter((e) => e.version <= 15));
  return cache;
}

/** Plain React emoji grid: clicking inserts synchronously through onPick, without taking focus from the message box. */
export function EmojiPicker({ onPick }: { onPick: (emoji: string) => void; dark?: boolean }) {
  const s = useStyles();
  const [all, setAll] = useState<Emoji[]>([]);
  const [group, setGroup] = useState(0);
  const [q, setQ] = useState("");
  useEffect(() => {
    let alive = true;
    void loadEmoji().then((e) => alive && setAll(e));
    return () => {
      alive = false;
    };
  }, []);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (t) return all.filter((e) => e.annotation.includes(t) || e.tags?.some((x) => x.includes(t))).slice(0, 200);
    return all.filter((e) => e.group === group);
  }, [all, group, q]);
  return (
    <div className={s.root} data-testid="emoji-picker">
      <Input value={q} onChange={(_, d) => setQ(d.value)} placeholder="Search emoji" aria-label="Search emoji" />
      {!q && (
        <div className={s.tabs} role="tablist">
          {GROUPS.map((g) => (
            <button key={g.id} role="tab" aria-selected={group === g.id} title={g.label} className={`${s.tab} ${group === g.id ? s.tabOn : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={() => setGroup(g.id)}>
              {g.icon}
            </button>
          ))}
        </div>
      )}
      <div className={s.grid} role="tabpanel">
        {shown.map((e) => (
          <button key={e.emoji} className={`emoji ${s.emoji}`} title={e.annotation} aria-label={e.annotation} onMouseDown={(ev) => ev.preventDefault()} onClick={() => onPick(e.emoji)}>
            {e.emoji}
          </button>
        ))}
      </div>
    </div>
  );
}
