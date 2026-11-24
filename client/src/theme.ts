import { createDarkTheme, createLightTheme, type BrandVariants, type Theme } from "@fluentui/react-components";
import type { Accent } from "./core/prefs";

/** Builds Fluent's 16-step brand ramp from one hue (and a saturation) so every accent looks consistent. */
export function brandRamp(hue: number, sat = 78): BrandVariants {
  // lightness per step, dark (10) to light (160); step 80 is the main brand colour
  const light = [3, 12, 18, 24, 30, 36, 43, 50, 57, 64, 71, 78, 85, 90, 94, 97];
  const out: Record<number, string> = {};
  light.forEach((l, i) => {
    const s = i < 3 ? sat * 0.5 : sat;
    out[(i + 1) * 10] = hsl(hue, s, l);
  });
  return out as unknown as BrandVariants;
}

function hsl(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

export const ACCENT_HUES: Record<Accent, { hue: number; sat: number; label: string }> = {
  violet: { hue: 246, sat: 80, label: "Violet" },
  blue: { hue: 212, sat: 85, label: "Blue" },
  teal: { hue: 175, sat: 75, label: "Teal" },
  green: { hue: 140, sat: 62, label: "Green" },
  orange: { hue: 24, sat: 90, label: "Orange" },
  pink: { hue: 330, sat: 78, label: "Pink" },
  red: { hue: 355, sat: 78, label: "Red" },
};

/** Colour shown in the accent picker. */
export function accentSwatch(a: Accent): string {
  const { hue, sat } = ACCENT_HUES[a];
  return hsl(hue, sat, 57);
}

export function makeTheme(accent: Accent, dark: boolean): Theme {
  const { hue, sat } = ACCENT_HUES[accent];
  const brand = brandRamp(hue, sat);
  if (!dark) return { ...createLightTheme(brand) };
  return {
    ...createDarkTheme(brand),
    // slightly deeper surfaces than Fluent's default dark for contrast against the brand colour
    colorNeutralBackground1: "#1b1b24",
    colorNeutralBackground2: "#16161e",
    colorNeutralBackground3: "#121219",
  };
}

export const lightTheme = makeTheme("violet", false);
export const darkTheme = makeTheme("violet", true);
