import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { FluentProvider } from "@fluentui/react-components";
import App from "./App";
import { detectMica } from "./core/platform";
import { makeTheme, themeVars } from "./theme";
import { resolveDark } from "./core/prefs";
import { openExternal } from "./core/desktop";
import { usePrefs } from "./hooks";
import { Greeting } from "./components/Greeting";
import "./styles.css";

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function usePrefersDark(): boolean {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return dark;
}

/** The page is only made transparent when Mica can show through (Tauri on Windows 11);
 *  everywhere else a solid themed background is painted so nothing is see-through. */
function useMica(): boolean {
  const [mica, setMica] = useState(false);
  useEffect(() => {
    if (!isTauri) return;
    let alive = true;
    void detectMica().then((ok) => {
      if (!alive) return;
      setMica(ok);
      document.documentElement.classList.toggle("tauri", ok);
    });
    return () => {
      alive = false;
    };
  }, []);
  return mica;
}

function Root() {
  const systemDark = usePrefersDark();
  const prefs = usePrefs();
  const dark = resolveDark(prefs.mode, systemDark);
  const theme = useMemo(() => makeTheme(prefs.accent, dark, prefs.customHue), [prefs.accent, dark, prefs.customHue]);
  const vars = useMemo(() => themeVars(prefs.accent, dark, prefs.customHue), [prefs.accent, dark, prefs.customHue]);
  useMica();
  useEffect(() => {
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  }, [dark]);
  return (
    <FluentProvider
      theme={theme}
      className={dark ? "app-dark" : "app-light"}
      style={{ height: "100%", ...vars }}
    >
      <App />
      <Greeting />
    </FluentProvider>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

// Links that open a new tab would do nothing inside the desktop window: send them to the real browser.
document.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement | null)?.closest?.("a[target=_blank]") as HTMLAnchorElement | null;
  if (a && /^https?:/i.test(a.href) && "__TAURI_INTERNALS__" in window) {
    e.preventDefault();
    void openExternal(a.href);
  }
});
