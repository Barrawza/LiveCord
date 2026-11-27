import { useState } from "react";
import {
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import { ShareScreenStart24Regular } from "@fluentui/react-icons";
import { SCREEN_FPS, SCREEN_RESOLUTIONS, type ScreenFps, type ScreenResolution } from "../core/prefs";
import { maxBitrate, resolutionLabel } from "../core/screen";
import { prefsStore, store, usePrefs } from "../hooks";

const useStyles = makeStyles({
  group: { display: "flex", gap: "8px", flexWrap: "wrap" },
  choice: {
    flex: "1 1 110px",
    padding: "10px 12px",
    borderRadius: tokens.borderRadiusLarge,
    border: `2px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
    color: "inherit",
    font: "inherit",
    cursor: "pointer",
    textAlign: "left",
    ":hover": { border: `2px solid ${tokens.colorBrandStroke1}` },
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  on: { border: `2px solid ${tokens.colorBrandBackground}`, backgroundColor: tokens.colorBrandBackground2 },
  body: { display: "flex", flexDirection: "column", gap: "14px" },
});

const FPS_NOTE: Record<ScreenFps, string> = { 15: "Slides, documents", 30: "Everyday", 60: "Games, smooth motion" };

/** The "Go Live" window: pick resolution and frame rate (up to 60 fps), then start sharing. */
export function GoLiveDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useStyles();
  const prefs = usePrefs();
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    onClose();
    try {
      await store.toggleScreenShare({ resolution: prefs.screenResolution, fps: prefs.screenFps });
    } finally {
      setBusy(false);
    }
  };
  const mbps = (maxBitrate({ resolution: prefs.screenResolution, fps: prefs.screenFps }) / 1_000_000).toFixed(1);
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface aria-label="Go Live" style={{ width: "min(520px, 94vw)" }}>
        <DialogBody>
          <DialogTitle>Go Live</DialogTitle>
          <DialogContent className={s.body}>
            <div>
              <Body1 block style={{ marginBottom: 6 }}>Resolution</Body1>
              <div className={s.group} role="radiogroup" aria-label="Resolution">
                {SCREEN_RESOLUTIONS.map((r: ScreenResolution) => (
                  <button key={r} role="radio" aria-checked={prefs.screenResolution === r} className={mergeClasses(s.choice, prefs.screenResolution === r && s.on)} onClick={() => prefsStore.set({ screenResolution: r })}>
                    <Body1 block style={{ fontWeight: 600 }}>{resolutionLabel(r)}</Body1>
                    <Caption1>{r === "source" ? "Your screen's own size" : r === "720p" ? "Saves bandwidth" : r === "1080p" ? "Sharp, recommended" : "Very sharp, needs a fast PC"}</Caption1>
                  </button>
                ))}
              </div>
            </div>
            <div>
              <Body1 block style={{ marginBottom: 6 }}>Frame rate</Body1>
              <div className={s.group} role="radiogroup" aria-label="Frame rate">
                {SCREEN_FPS.map((f: ScreenFps) => (
                  <button key={f} role="radio" aria-checked={prefs.screenFps === f} className={mergeClasses(s.choice, prefs.screenFps === f && s.on)} onClick={() => prefsStore.set({ screenFps: f })}>
                    <Body1 block style={{ fontWeight: 600 }}>{f} fps</Body1>
                    <Caption1>{FPS_NOTE[f]}</Caption1>
                  </button>
                ))}
              </div>
            </div>
            <Caption1>
              Up to about {mbps} Mbit/s of upload per viewer. Windows will then ask which screen or window to share. If your connection or PC cannot keep up, lower the resolution or the frame rate.
            </Caption1>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose}>Cancel</Button>
            <Button appearance="primary" icon={<ShareScreenStart24Regular />} disabled={busy} onClick={() => void start()} data-testid="golive-start">
              Go Live
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
