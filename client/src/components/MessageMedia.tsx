import { useState } from "react";
import { Button, Caption1, Text, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { ArrowDownload24Regular, Attach24Regular } from "@fluentui/react-icons";
import { formatSize, isImage, isVideo, photoLayout } from "../core/format";
import { attachmentsOf, type Attachment, type Message } from "../core/types";
import { openLightbox, store } from "../hooks";
import { VideoPlayer } from "./VideoPlayer";

const useStyles = makeStyles({
  wrap: { display: "flex", flexDirection: "column", gap: "6px", alignItems: "flex-start" },
  single: { maxWidth: "min(380px, 100%)", maxHeight: "320px", borderRadius: "14px", display: "block", cursor: "zoom-in", marginTop: "4px", objectFit: "cover" },
  grid: {
    display: "grid",
    gap: "3px",
    width: "min(380px, 100%)",
    borderRadius: "14px",
    overflow: "hidden",
    marginTop: "4px",
  },
  pair: { gridTemplateColumns: "1fr 1fr", gridAutoRows: "190px" },
  trio: { gridTemplateColumns: "1.4fr 1fr", gridTemplateRows: "95px 95px", height: "193px" },
  four: { gridTemplateColumns: "1fr 1fr", gridAutoRows: "140px" },
  tall: { gridRow: "1 / span 2" },
  tile: { position: "relative", padding: 0, border: "none", background: tokens.colorNeutralBackground3, cursor: "zoom-in", overflow: "hidden", minWidth: 0, minHeight: 0 },
  tileImg: { width: "100%", height: "100%", objectFit: "cover", display: "block", transitionProperty: "transform", transitionDuration: "200ms", ":hover": { transform: "scale(1.04)" } },
  more: { position: "absolute", inset: 0, display: "grid", placeItems: "center", color: "#fff", fontSize: "26px", fontWeight: 600, backgroundColor: "rgba(10,10,20,0.55)", pointerEvents: "none" },
  file: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    marginTop: "4px",
    padding: "8px 12px",
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
  },
});

function FileCard({ a }: { a: Attachment }) {
  const s = useStyles();
  const api = store.getApi();
  const download = async () => {
    if (!api) return;
    try {
      const blob = await api.fileBlob(a.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = a.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      store.setNotice(e instanceof Error ? e.message : "Download failed");
    }
  };
  return (
    <div className={s.file}>
      <Attach24Regular />
      <div>
        <Text block>{a.filename}</Text>
        <Caption1>{formatSize(a.size)}</Caption1>
      </div>
      <Tooltip content="Download" relationship="label">
        <Button appearance="subtle" icon={<ArrowDownload24Regular />} onClick={() => void download()} aria-label={`Download ${a.filename}`} />
      </Tooltip>
    </div>
  );
}

/** Everything attached to a message: pictures in a side-by-side grid, videos in the in-app player, other files as cards. */
export function MessageMedia({ message }: { message: Message }) {
  const s = useStyles();
  const [broken, setBroken] = useState<number[]>([]);
  const api = store.getApi();
  const all = attachmentsOf(message);
  if (!api || all.length === 0) return null;
  const pictures = all.filter((a) => isImage(a.mime) && !broken.includes(a.id));
  const videos = all.filter((a) => isVideo(a.mime));
  const others = all.filter((a) => !pictures.includes(a) && !videos.includes(a));
  const items = pictures.map((a) => ({ src: api.fileUrl(a.id), name: a.filename }));
  const layout = photoLayout(pictures.length);
  const open = (i: number) => openLightbox(items, i);
  const onErr = (id: number) => setBroken((b) => [...b, id]);

  return (
    <div className={s.wrap} data-testid="message-media">
      {layout.kind === "single" && pictures[0] && (
        <img className={s.single} src={items[0].src} alt={pictures[0].filename} loading="lazy" onClick={() => open(0)} onError={() => onErr(pictures[0].id)} data-testid="chat-image" />
      )}
      {layout.kind !== "single" && (
        <div className={mergeClasses(s.grid, layout.kind === "pair" && s.pair, layout.kind === "trio" && s.trio, layout.kind === "grid" && s.four)} data-testid="photo-grid" data-count={pictures.length}>
          {pictures.slice(0, layout.shown).map((a, i) => (
            <button
              key={a.id}
              className={mergeClasses(s.tile, layout.kind === "trio" && i === 0 && s.tall)}
              onClick={() => open(i)}
              aria-label={`Open photo ${i + 1} of ${pictures.length}: ${a.filename}`}
              data-testid="grid-photo"
            >
              <img className={s.tileImg} src={items[i].src} alt={a.filename} loading="lazy" onError={() => onErr(a.id)} />
              {layout.extra > 0 && i === layout.shown - 1 && <span className={s.more}>+{layout.extra}</span>}
            </button>
          ))}
        </div>
      )}
      {videos.map((a) => (
        <VideoPlayer key={a.id} src={api.fileUrl(a.id)} label={a.filename} />
      ))}
      {others.map((a) => (
        <FileCard key={a.id} a={a} />
      ))}
    </div>
  );
}
