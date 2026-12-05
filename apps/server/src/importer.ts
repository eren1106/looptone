// Turn a YouTube playlist into the songs Looptone would save: read every entry, swap music videos
// for the official audio where the lengths match, and keep each song once.
import {
  type ImportPreview,
  mergeDuplicates,
  pickOfficialAudio,
  swapQuery,
  type Track,
} from "@looptone/core";
import { type Catalog, LinkError } from "./catalog";

/** Searches for official audio at once. 8 keeps a 100-video playlist well under 30 s. */
export const SWAP_SEARCHES = 8;

/** Run `fn` on every item, at most `limit` at a time. Results keep the items' order. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** The official audio to play instead of `entry`, or null to keep it. A failed search keeps it. */
async function officialAudio(catalog: Catalog, entry: Track): Promise<Track | null> {
  if (entry.kind === "official-audio") return null;
  try {
    return pickOfficialAudio(entry, await catalog.searchSongs(swapQuery(entry)));
  } catch (e) {
    console.warn(`no swap search for ${entry.videoId}:`, (e as Error).message);
    return null;
  }
}

export async function previewImport(catalog: Catalog, listId: string): Promise<ImportPreview> {
  const source = await catalog.playlist(listId);
  if (source.tracks.length === 0) throw new LinkError("empty");
  const picks = await mapLimit(source.tracks, SWAP_SEARCHES, async (entry) => ({
    entry,
    to: await officialAudio(catalog, entry),
  }));
  const { kept, merged } = mergeDuplicates(picks, (p) => p.to ?? p.entry);
  const tracks = kept.map((p) => p.to ?? p.entry);
  return {
    youtubePlaylistId: listId,
    name: source.name,
    tracks,
    durationMs: tracks.reduce((sum, t) => sum + t.durationMs, 0),
    swaps: kept.flatMap((p) => (p.to ? [{ from: p.entry, to: p.to }] : [])),
    skipped: source.unavailable,
    duplicates: merged,
  };
}
