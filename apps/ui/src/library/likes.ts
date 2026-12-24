import type { SavedTrack, TrackId } from "@looptone/core";
import type { Writes } from "./writes";

type Options = {
  writes: Writes;
  /** The song's like as the screen has it, or null. */
  shown: (id: TrackId) => SavedTrack | null;
  show: (id: TrackId, saved: SavedTrack | null) => void;
  /** Read the liked songs from the server again. */
  reload: () => void;
};

/**
 * Likes and unlikes, shown at once and sent in the order they were made. When the last one for a
 * song fails, its heart goes back to what the server last confirmed. What the screen showed before
 * is no guide: it can be an earlier edit that failed too.
 */
export function createLikes({ writes, shown, show, reload }: Options) {
  /** For each song with a write on its way: what the server holds, and how many are on their way. */
  const pending = new Map<TrackId, { stored: SavedTrack | null; left: number }>();

  /** Resolves to whether it was saved, or null when a later write for the song decides. */
  return async function write(
    id: TrackId,
    next: SavedTrack | null,
    send: () => Promise<SavedTrack | null>,
  ): Promise<boolean | null> {
    const song = pending.get(id) ?? { stored: shown(id), left: 0 };
    pending.set(id, song);
    song.left++;
    show(id, next);
    // One line for all songs, with the moves in the list: a move can name a song just liked.
    const r = await writes.run("liked", send);
    if (r.ok) song.stored = r.value;
    // The heart is all that can be put back here. Only the server knows the song's place.
    else reload();
    if (--song.left > 0) return null;
    pending.delete(id);
    show(id, song.stored);
    return r.ok;
  };
}
