import { useEffect, useRef, useState } from "react";
import { Body1, Button, Caption1, Input, Spinner, makeStyles, tokens } from "@fluentui/react-components";
import { Search20Regular } from "@fluentui/react-icons";
import { GIF_PAGE, searchGifs, type Gif } from "../core/gifs";
import { errorText } from "../core/store";
import { store } from "../hooks";

const useStyles = makeStyles({
  root: { width: "360px", maxWidth: "100%", display: "flex", flexDirection: "column", gap: "8px" },
  grid: { columnCount: 2, columnGap: "6px", height: "300px", overflowY: "auto" },
  item: {
    display: "block",
    width: "100%",
    padding: 0,
    marginBottom: "6px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    overflow: "hidden",
    cursor: "pointer",
    background: tokens.colorNeutralBackground3,
    breakInside: "avoid",
    ":hover": { outline: `2px solid ${tokens.colorBrandStroke1}` },
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  img: { display: "block", width: "100%", height: "auto" },
  center: { height: "300px", display: "grid", placeItems: "center", textAlign: "center", padding: "12px", color: tokens.colorNeutralForeground3 },
});

export function GifPicker({ onPick }: { onPick: (gif: Gif) => void }) {
  const s = useStyles();
  const [key, setKey] = useState<string | null | undefined>(undefined); // undefined = still loading
  const [query, setQuery] = useState("");
  const [gifs, setGifs] = useState<Gif[]>([]);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);

  useEffect(() => {
    let alive = true;
    store
      .serverConfig()
      .then((c) => alive && setKey(c.giphy_key))
      .catch((e) => {
        if (!alive) return;
        setKey(null);
        setError(errorText(e));
      });
    return () => {
      alive = false;
    };
  }, []);

  const load = async (k: string, q: string, offset: number) => {
    const id = ++run.current;
    setBusy(true);
    setError(null);
    try {
      const page = await searchGifs(k, q, offset);
      if (id !== run.current) return;
      setGifs((g) => (offset === 0 ? page : [...g, ...page]));
      setMore(page.length >= GIF_PAGE);
    } catch (e) {
      if (id === run.current) setError(errorText(e));
    } finally {
      if (id === run.current) setBusy(false);
    }
  };

  // trending on open, then debounced search while typing
  useEffect(() => {
    if (!key) return;
    const t = setTimeout(() => void load(key, query, 0), query ? 350 : 0);
    return () => clearTimeout(t);
  }, [key, query]);

  if (key === undefined) {
    return (
      <div className={s.root}>
        <div className={s.center}>
          <Spinner label="Loading…" />
        </div>
      </div>
    );
  }
  if (!key) {
    return (
      <div className={s.root}>
        <div className={s.center}>
          <div>
            <Body1 block>{error ?? "GIF search is not set up on this server."}</Body1>
            {!error && (
              <Caption1 block style={{ marginTop: 8 }}>
                The server owner can enable it with a free Giphy API key (environment variable DL_GIPHY_KEY).
              </Caption1>
            )}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className={s.root} data-testid="gif-picker">
      <Input
        contentBefore={<Search20Regular />}
        placeholder="Search GIFs"
        aria-label="Search GIFs"
        value={query}
        onChange={(_, d) => setQuery(d.value)}
        autoFocus
      />
      <div className={s.grid}>
        {gifs.map((g) => (
          <button key={g.id} className={s.item} onClick={() => onPick(g)} title={g.title} aria-label={`Send GIF: ${g.title}`}>
            <img className={s.img} src={g.preview} alt={g.title} loading="lazy" width={g.width} height={g.height} />
          </button>
        ))}
        {!busy && gifs.length === 0 && !error && <Body1 style={{ columnSpan: "all" }}>No GIFs found.</Body1>}
        {error && <Body1 style={{ columnSpan: "all", color: tokens.colorPaletteRedForeground1 }}>{error}</Body1>}
        {more && gifs.length > 0 && (
          <Button style={{ columnSpan: "all", width: "100%" }} appearance="subtle" disabled={busy} onClick={() => void load(key, query, gifs.length)}>
            {busy ? <Spinner size="tiny" /> : "Load more"}
          </Button>
        )}
      </div>
      <Caption1 style={{ color: tokens.colorNeutralForeground3, textAlign: "right" }}>Powered by GIPHY</Caption1>
    </div>
  );
}
