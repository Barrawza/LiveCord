/** Screen-share quality: what the user picks in the "Go Live" dialog, turned into capture settings. */
import type { ScreenFps, ScreenResolution } from "./prefs";

export interface ScreenQuality {
  resolution: ScreenResolution;
  fps: ScreenFps;
}

const HEIGHTS: Record<Exclude<ScreenResolution, "source">, number> = { "720p": 720, "1080p": 1080, "1440p": 1440 };

export function resolutionLabel(r: ScreenResolution): string {
  return r === "source" ? "Source (native)" : r;
}

/** Constraints for getDisplayMedia: ideal size (16:9) and frame rate; "source" asks for the screen's own size. */
export function captureConstraints(q: ScreenQuality): MediaTrackConstraints {
  const base: MediaTrackConstraints = { frameRate: { ideal: q.fps, max: q.fps } };
  if (q.resolution === "source") return { ...base, width: { ideal: 3840 }, height: { ideal: 2160 } };
  const h = HEIGHTS[q.resolution];
  return { ...base, width: { ideal: Math.round((h * 16) / 9) }, height: { ideal: h } };
}

/** Upper bound (bits/s) for the video encoder: enough for text to stay readable, scaled by size and frame rate. */
export function maxBitrate(q: ScreenQuality): number {
  const mbps: Record<ScreenResolution, number> = { "720p": 2.5, "1080p": 5, "1440p": 9, source: 12 };
  const factor = q.fps >= 60 ? 1.6 : q.fps >= 30 ? 1 : 0.65;
  return Math.round(mbps[q.resolution] * factor * 1_000_000);
}

/** With a high frame rate, the encoder should drop sharpness before it drops frames. */
export function degradation(q: ScreenQuality): "maintain-framerate" | "balanced" {
  return q.fps >= 45 ? "maintain-framerate" : "balanced";
}
