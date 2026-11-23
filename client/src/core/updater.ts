/** Desktop auto-update. The Rust shell does the download/verify/install; in a plain browser everything is a no-op. */

export interface UpdateInfo {
  version: string;
  current: string;
  notes: string | null;
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export const isDesktop = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function defaultInvoke(): Promise<Invoke> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke as Invoke;
}

/** Ask the server the user is signed in to whether a newer installer is published. */
export async function checkForUpdate(baseUrl: string, invoke?: Invoke): Promise<UpdateInfo | null> {
  if (!invoke && !isDesktop()) return null;
  const call = invoke ?? (await defaultInvoke());
  const r = (await call("check_update", { baseUrl })) as UpdateInfo | null;
  return r ?? null;
}

/** Download, verify the signature, install and restart. Does not return on success (the app restarts). */
export async function installUpdate(baseUrl: string, invoke?: Invoke): Promise<void> {
  const call = invoke ?? (await defaultInvoke());
  await call("install_update", { baseUrl });
}

export async function appVersion(): Promise<string | null> {
  if (!isDesktop()) return null;
  const { getVersion } = await import("@tauri-apps/api/app");
  return getVersion();
}
