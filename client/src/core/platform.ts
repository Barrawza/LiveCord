/** Windows 11 reports a User-Agent Client Hints platformVersion with major version >= 13. */
export function isWindows11(platformVersion: string | undefined | null): boolean {
  if (!platformVersion) return false;
  const major = Number.parseInt(platformVersion.split(".")[0] ?? "", 10);
  return Number.isFinite(major) && major >= 13;
}

interface UserAgentDataLike {
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }>;
}

/** True when the Mica backdrop can be shown (Tauri window on Windows 11). */
export async function detectMica(): Promise<boolean> {
  try {
    const uad = (navigator as unknown as { userAgentData?: UserAgentDataLike }).userAgentData;
    if (!uad?.getHighEntropyValues) return false;
    const v = await uad.getHighEntropyValues(["platformVersion"]);
    return isWindows11(v.platformVersion);
  } catch {
    return false;
  }
}
