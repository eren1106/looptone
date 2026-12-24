// The order of Liked songs, Downloaded and Local files. A list is newest first until the user moves
// a song in it. From then on every song keeps its place, and songs that come in later go on top.

import type { SongList, TrackId } from "@looptone/core";
import { transaction } from "./db";
import type { Database } from "./sqlite";

/** The songs in each list, when each came in, and what orders songs that came in together. */
const SONGS: Record<SongList, string> = {
  liked: "SELECT track_id, at, track_id AS tie FROM feedback WHERE kind = 'like'",
  downloaded:
    "SELECT track_id, saved_at AS at, track_id AS tie FROM downloads WHERE path IS NOT NULL",
  local: "SELECT track_id, found_at AS at, path AS tie FROM local_files",
};

export const isSongList = (list: string): list is SongList => Object.hasOwn(SONGS, list);

/** The result of a move. "conflict" means the song to put it above is no longer in the list. */
export type Move = "moved" | "not-found" | "conflict";

export type SongOrder = ReturnType<typeof createSongOrder>;

export function createSongOrder(db: Database) {
  const songsIn = (list: SongList) =>
    db.prepare<{ track_id: TrackId; at: number }, []>(
      `SELECT s.track_id, s.at FROM (${SONGS[list]}) s
       LEFT JOIN song_order o ON o.list = '${list}' AND o.track_id = s.track_id
       ORDER BY o.place IS NOT NULL, o.place DESC, s.at DESC, s.tie`,
    );
  const q = {
    liked: songsIn("liked"),
    downloaded: songsIn("downloaded"),
    local: songsIn("local"),
    places: db.prepare<{ track_id: TrackId; place: number }, { list: SongList }>(
      "SELECT track_id, place FROM song_order WHERE list = $list ORDER BY place DESC",
    ),
    put: db.prepare(
      `INSERT INTO song_order (list, track_id, place) VALUES ($list, $trackId, $place)
       ON CONFLICT (list, track_id) DO UPDATE SET place = excluded.place`,
    ),
    forget: db.prepare("DELETE FROM song_order WHERE list = $list AND track_id = $trackId"),
  };

  const songs = (list: SongList): { trackId: TrackId; at: number }[] =>
    q[list].all().map((r) => ({ trackId: r.track_id, at: r.at }));

  return {
    /** The songs of a list from top to bottom, and when each came in. */
    songs,

    /** Put a song right above `above`, or last when that is null. */
    move(list: SongList, id: TrackId, above: TrackId | null): Move {
      return transaction(db, () => {
        const listed = songs(list).map((s) => s.trackId);
        if (!listed.includes(id)) return "not-found";
        if (above === id || (above !== null && !listed.includes(above))) return "conflict";
        // Songs taken out of the list keep their place among the others, for an undo.
        const places = new Map(q.places.all({ list }).map((r) => [r.track_id, r.place]));
        const order = [...listed.filter((t) => !places.has(t)), ...places.keys()];
        order.splice(order.indexOf(id), 1);
        order.splice(above === null ? order.length : order.indexOf(above), 0, id);
        for (const [i, trackId] of order.entries()) {
          const place = order.length - i;
          if (places.get(trackId) !== place) q.put.run({ list, trackId, place });
        }
        return "moved";
      });
    },

    /** Drop the place a song had, so that it comes in on top like any new song. */
    forget(list: SongList, trackId: TrackId): void {
      q.forget.run({ list, trackId });
    },

    close(): void {
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}
