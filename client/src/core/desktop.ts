/** Things only the desktop app (the Rust shell) can do. In a plain browser they are harmless no-ops. */
import { isDesktop } from "./updater";

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

async function call<T>(cmd: string, args?: Record<string, unknown>, invoke?: Invoke): Promise<T | null> {
  if (!invoke && !isDesktop()) return null;
  const fn = invoke ?? ((await import("@tauri-apps/api/core")).invoke as Invoke);
  return (await fn(cmd, args)) as T;
}

/** Name of the game that is running on this PC, if one is recognised. */
export async function detectGame(invoke?: Invoke): Promise<string | null> {
  try {
    return (await call<string | null>("detect_game", undefined, invoke)) ?? null;
  } catch {
    return null;
  }
}

export interface ShellSettings {
  autostart: boolean;
  closeToTray: boolean;
}

export async function getShellSettings(invoke?: Invoke): Promise<ShellSettings | null> {
  try {
    return await call<ShellSettings>("get_shell_settings", undefined, invoke);
  } catch {
    return null;
  }
}

export async function setAutostart(enabled: boolean, invoke?: Invoke): Promise<void> {
  await call("set_autostart", { enabled }, invoke);
}

export async function setCloseToTray(enabled: boolean, invoke?: Invoke): Promise<void> {
  await call("set_close_to_tray", { enabled }, invoke);
}

/** Really close LiveCord (the window's X button only hides it to the tray). */
export async function quitApp(invoke?: Invoke): Promise<void> {
  await call("quit_app", undefined, invoke);
}

/** Open a web link in the user's own browser. */
export async function openExternal(url: string, invoke?: Invoke): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  if (invoke || isDesktop()) {
    await call("open_external", { url }, invoke);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

/** Makes the whole app window full screen (used while watching a stream in full screen). */
export async function setWindowFullscreen(on: boolean): Promise<void> {
  if (!isDesktop()) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setFullscreen(on);
  } catch {
    /* the page still fills the window */
  }
}
