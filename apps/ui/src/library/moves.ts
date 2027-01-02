import { inRange, moveItem, type SongList, type Track, type TrackId } from "@looptone/core";
import { HttpError, patchSong } from "../api";
import { CHECK_SERVER } from "../platform";
import type { Notify } from "../player/usePlayer";
import { LIST_NAME } from "./arrange";
import type { Writes } from "./writes";

const CHANGED = "The list changed, so it was loaded again.";

type Options = {
  list: SongList;
  writes: Writes;
  notify: Notify;
  /** Show the song right above another one, or last. */
  show: (id: TrackId, above: TrackId | null) => void;
  /** Read the list from the server again. */
  reload: () => void;
  /** Tests pass their own. */
  send?: typeof patchSong;
};

/**
 * Moves in Liked songs, Downloaded or Local files, shown at once and sent in the order they were
 * made. The server is told which song to put it above, not a position: songs can come in meanwhile.
 */
export function createMoves(options: Options) {
  const { list, writes, notify, show, reload, send = patchSong } = options;
  return async function move(tracks: readonly Track[], from: number, to: number): Promise<void> {
    const ids = tracks.map((t) => t.id);
    const id = ids[from];
    if (!id || from === to || !inRange(ids, to)) return;
    const above = moveItem(ids, from, to)[to + 1] ?? null;
    show(id, above);
    const r = await writes.run(list, () => send(list, id, { above }));
    if (r.ok) return;
    const changed = r.error instanceof HttpError && [404, 409].includes(r.error.status);
    notify(
      `Couldn't move the song in ${LIST_NAME[list]}. ${changed ? CHANGED : CHECK_SERVER}`,
      "error",
    );
    // Back where it was, for when the server can't be asked either.
    if (r.last) show(id, ids[from + 1] ?? null);
    reload();
  };
}
