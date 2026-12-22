import type { SavedTrack, TrackId } from "@looptone/core";
import type { Writes } from "./writes";

type Options = {
  writes: Writes;
  /** The song's like as the screen has it, or null. */
  shown: (id: TrackId) => SavedTrack | null;
  show: (id: TrackId, saved: SavedTrack | null) => void;
};

/**
 * Likes and unlikes, shown at once and sent in the order they were made. When the last one for a
 * song fails, its heart goes back to what the server last confirmed. What the screen showed before
 * is no guide: it can be an earlier edit that failed too.
 */
export function createLikes({ writes, shown, show }: Options) {
  /** What the server holds, for each song with a write on its way. */
  const stored = new Map<TrackId, SavedTrack | null>();

  /** Resolves to whether it was saved, or null when a later write for the song decides. */
  return async function write(
    id: TrackId,
    next: SavedTrack | null,
    send: () => Promise<SavedTrack | null>,
  ): Promise<boolean | null> {
    if (!stored.has(id)) stored.set(id, shown(id));
    show(id, next);
    const r = await writes.run(`like:${id}`, send);
    if (r.ok) stored.set(id, r.value);
    if (!r.last) return null;
    show(id, stored.get(id) ?? null);
    stored.delete(id);
    return r.ok;
  };
}
