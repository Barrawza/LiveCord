import { useEffect, useState } from "react";
import { makeStyles, mergeClasses } from "@fluentui/react-components";
import { ArrowLeft24Regular, ArrowRight24Regular, Dismiss24Regular, ZoomIn24Regular, ZoomOut24Regular } from "@fluentui/react-icons";
import { closeLightbox, setLightboxIndex, useLightbox } from "../hooks";

const useStyles = makeStyles({
  overlay: {
    position: "fixed",
    inset: 0,
    zIndex: 3000,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(8,8,14,0.88)",
    backdropFilter: "blur(10px)",
    animationName: { from: { opacity: 0 }, to: { opacity: 1 } },
    animationDuration: "140ms",
  },
  stage: { maxWidth: "100vw", maxHeight: "100vh", overflow: "auto", display: "grid", placeItems: "center", width: "100%", height: "100%", padding: "56px 72px" },
  img: { maxWidth: "100%", maxHeight: "100%", objectFit: "contain", borderRadius: "10px", boxShadow: "0 12px 60px rgba(0,0,0,0.6)", cursor: "zoom-in", userSelect: "none" },
  zoomed: { maxWidth: "none", maxHeight: "none", cursor: "zoom-out", borderRadius: 0 },
  top: { position: "absolute", top: "12px", right: "12px", display: "flex", gap: "8px", alignItems: "center", color: "#fff" },
  name: { position: "absolute", top: "20px", left: "20px", color: "#fff", opacity: 0.9, maxWidth: "50vw", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: "14px" },
  btn: {
    display: "grid",
    placeItems: "center",
    width: "40px",
    height: "40px",
    borderRadius: "50%",
    border: "none",
    cursor: "pointer",
    color: "#fff",
    backgroundColor: "rgba(255,255,255,0.14)",
    ":hover": { backgroundColor: "rgba(255,255,255,0.28)" },
    ":focus-visible": { outline: "2px solid #fff" },
  },
  nav: { position: "absolute", top: "50%", transform: "translateY(-50%)", width: "48px", height: "48px" },
  count: { fontSize: "13px", padding: "0 8px" },
});

/** Full-window picture viewer inside the app: Esc / click outside to close, arrows for the next photo, click to zoom. */
export function Lightbox() {
  const s = useStyles();
  const lb = useLightbox();
  const [zoom, setZoom] = useState(false);
  const index = lb?.index ?? 0;
  const count = lb?.items.length ?? 0;
  useEffect(() => setZoom(false), [index, lb === null]);
  useEffect(() => {
    if (!lb) return;
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeLightbox();
      else if (e.key === "ArrowRight" && index < count - 1) setLightboxIndex(index + 1);
      else if (e.key === "ArrowLeft" && index > 0) setLightboxIndex(index - 1);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [lb, index, count]);
  if (!lb) return null;
  const item = lb.items[index];
  return (
    <div className={s.overlay} role="dialog" aria-modal="true" aria-label={`Photo: ${item.name}`} data-testid="lightbox" onClick={closeLightbox}>
      <span className={s.name}>{item.name}</span>
      <div className={s.top} onClick={(e) => e.stopPropagation()}>
        {count > 1 && (
          <span className={s.count}>
            {index + 1} / {count}
          </span>
        )}
        <button className={s.btn} onClick={() => setZoom((z) => !z)} aria-label={zoom ? "Fit to window" : "Zoom in"}>
          {zoom ? <ZoomOut24Regular /> : <ZoomIn24Regular />}
        </button>
        <button className={s.btn} onClick={closeLightbox} aria-label="Close photo" data-testid="lightbox-close">
          <Dismiss24Regular />
        </button>
      </div>
      {index > 0 && (
        <button className={mergeClasses(s.btn, s.nav)} style={{ left: "16px" }} onClick={(e) => { e.stopPropagation(); setLightboxIndex(index - 1); }} aria-label="Previous photo">
          <ArrowLeft24Regular />
        </button>
      )}
      {index < count - 1 && (
        <button className={mergeClasses(s.btn, s.nav)} style={{ right: "16px" }} onClick={(e) => { e.stopPropagation(); setLightboxIndex(index + 1); }} aria-label="Next photo">
          <ArrowRight24Regular />
        </button>
      )}
      <div className={s.stage} onClick={(e) => e.target === e.currentTarget && closeLightbox()}>
        <img
          className={mergeClasses(s.img, zoom && s.zoomed)}
          src={item.src}
          alt={item.name}
          draggable={false}
          onClick={(e) => {
            e.stopPropagation();
            setZoom((z) => !z);
          }}
          data-testid="lightbox-image"
        />
      </div>
    </div>
  );
}
