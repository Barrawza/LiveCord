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
  graphite: { hue: 220, sat: 10, label: "Graphite" },
  custom: { hue: 210, sat: 80, label: "Custom" },
};

function resolve(accent: Accent, customHue?: number): { hue: number; sat: number } {
  const base = ACCENT_HUES[accent];
  return accent === "custom" && typeof customHue === "number" ? { hue: customHue, sat: base.sat } : base;
}

/** Colour shown in the accent picker. */
export function accentSwatch(a: Accent, customHue?: number): string {
  const { hue, sat } = resolve(a, customHue);
  return hsl(hue, sat, 57);
}

/** Whole-interface surfaces tinted with the theme hue: the main panel, side panels and the page behind them. */
export function surfaces(accent: Accent, dark: boolean, customHue?: number) {
  const { hue, sat } = resolve(accent, customHue);
  const tint = Math.min(sat, 60) / 100; // graphite stays nearly neutral
  const s = (amount: number) => Math.round(amount * tint * 100);
  return dark
    ? {
        bg1: hsl(hue, s(0.36), 11),
        bg2: hsl(hue, s(0.4), 8.5),
        bg3: hsl(hue, s(0.42), 6.5),
        bg4: hsl(hue, s(0.4), 15),
        rail: hsl(hue, s(0.5), 7),
        side: hsl(hue, s(0.42), 9.5),
        page: `linear-gradient(160deg, ${hsl(hue, s(0.7), 15)} 0%, ${hsl(hue, s(0.4), 8)} 55%, ${hsl((hue + 25) % 360, s(0.5), 10)} 100%)`,
      }
    : {
        bg1: hsl(hue, s(0.25), 99),
        bg2: hsl(hue, s(0.4), 96),
        bg3: hsl(hue, s(0.45), 93),
        bg4: hsl(hue, s(0.4), 90),
        rail: hsl(hue, s(0.5), 90),
        side: hsl(hue, s(0.45), 94),
        page: `linear-gradient(160deg, ${hsl(hue, s(0.9), 92)} 0%, ${hsl(hue, s(0.4), 96)} 55%, ${hsl((hue + 25) % 360, s(0.6), 93)} 100%)`,
      };
}

/** CSS variables for the app root: the rail / sidebar / page backgrounds follow the theme and the light/dark switch. */
export function themeVars(accent: Accent, dark: boolean, customHue?: number): Record<string, string> {
  const sf = surfaces(accent, dark, customHue);
  return { "--lc-rail": sf.rail, "--lc-side": sf.side, "--lc-page": sf.page, "--lc-card": sf.bg4 };
}

export function makeTheme(accent: Accent, dark: boolean, customHue?: number): Theme {
  const { hue, sat } = resolve(accent, customHue);
  const brand = brandRamp(hue, sat);
  const sf = surfaces(accent, dark, customHue);
  const base = dark ? createDarkTheme(brand) : createLightTheme(brand);
  return {
    ...base,
    colorNeutralBackground1: sf.bg1,
    colorNeutralBackground2: sf.bg2,
    colorNeutralBackground3: sf.bg3,
    colorNeutralBackground4: sf.bg4,
    colorNeutralBackground5: sf.bg3,
    colorNeutralBackground6: sf.bg4,
  };
}

export const lightTheme = makeTheme("violet", false);
export const darkTheme = makeTheme("violet", true);
