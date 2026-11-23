import { createDarkTheme, createLightTheme, type BrandVariants, type Theme } from "@fluentui/react-components";

/** Indigo-violet brand ramp used for accents, the active server and the primary buttons. */
const brand: BrandVariants = {
  10: "#050408",
  20: "#1b1740",
  30: "#2b2468",
  40: "#3a2f8c",
  50: "#483cad",
  60: "#574bcb",
  70: "#6a5ee0",
  80: "#7c70ee",
  90: "#8d82f6",
  100: "#9d94fb",
  110: "#ada6fd",
  120: "#bcb7fe",
  130: "#cbc7ff",
  140: "#d9d6ff",
  150: "#e7e5ff",
  160: "#f3f2ff",
};

export const lightTheme: Theme = { ...createLightTheme(brand) };
export const darkTheme: Theme = {
  ...createDarkTheme(brand),
  // slightly deeper surfaces than Fluent's default dark for contrast against the brand colour
  colorNeutralBackground1: "#1b1b24",
  colorNeutralBackground2: "#16161e",
  colorNeutralBackground3: "#121219",
};
