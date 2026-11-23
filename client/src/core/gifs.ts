/** GIF search through Giphy. The API key comes from the server (DL_GIPHY_KEY), never from the user. */

export interface Gif {
  id: string;
  title: string;
  /** Small preview shown in the picker. */
  preview: string;
  /** Full URL that is sent as the chat message. */
  url: string;
  width: number;
  height: number;
}

const GIPHY = "https://api.giphy.com/v1/gifs";
export const GIF_PAGE = 24;

interface Rendition {
  url?: string;
  width?: string;
  height?: string;
}

/** Only Giphy's own media hosts are ever rendered inline, so a message can't make clients load arbitrary images. */
export function isGifUrl(text: string): boolean {
  const t = text.trim();
  if (!t || /\s/.test(t) || t.length > 600) return false;
  try {
    const u = new URL(t);
    return u.protocol === "https:" && /^media\d*\.giphy\.com$/i.test(u.hostname) && /\.(gif|webp)$/i.test(u.pathname);
  } catch {
    return false;
  }
}

export function parseGiphy(json: unknown): Gif[] {
  const data = (json as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const out: Gif[] = [];
  for (const item of data) {
    if (typeof item !== "object" || item === null) continue;
    const it = item as { id?: unknown; title?: unknown; images?: Record<string, Rendition | undefined> };
    const img = it.images;
    const full = img?.downsized_medium ?? img?.fixed_height ?? img?.original;
    const preview = img?.fixed_width_small ?? img?.fixed_width ?? full;
    if (typeof it.id !== "string" || !full?.url || !preview?.url) continue;
    if (!isGifUrl(full.url) || !isGifUrl(preview.url)) continue;
    out.push({
      id: it.id,
      title: typeof it.title === "string" ? it.title : "GIF",
      preview: preview.url,
      url: full.url,
      width: Number(preview.width) || 200,
      height: Number(preview.height) || 150,
    });
  }
  return out;
}

export type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export async function searchGifs(key: string, query: string, offset = 0, fetchImpl: FetchLike = (u) => fetch(u)): Promise<Gif[]> {
  const q = query.trim();
  const params = new URLSearchParams({ api_key: key, limit: String(GIF_PAGE), offset: String(offset), rating: "pg-13", bundle: "messaging_non_clips" });
  if (q) params.set("q", q);
  const resp = await fetchImpl(`${GIPHY}/${q ? "search" : "trending"}?${params}`);
  if (!resp.ok) {
    throw new Error(resp.status === 429 ? "GIF search is rate limited right now. Try again in a minute." : `GIF search failed (${resp.status}).`);
  }
  return parseGiphy(await resp.json());
}
