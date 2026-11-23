import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { FluentProvider } from "@fluentui/react-components";
import App from "./App";
import { detectMica } from "./core/platform";
import { darkTheme, lightTheme } from "./theme";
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
  const dark = usePrefersDark();
  const mica = useMica();
  return (
    <FluentProvider
      theme={dark ? darkTheme : lightTheme}
      className={dark ? "app-dark" : "app-light"}
      style={{ height: "100%", background: mica ? "transparent" : undefined }}
    >
      <App />
    </FluentProvider>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
