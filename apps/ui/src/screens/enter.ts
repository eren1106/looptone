import type { Artist, SearchResults } from "@looptone/core";
import type { PlayerAction } from "../player/player";

/** Songs listed under the top result. Enter queues these, so the queue matches what the user saw. */
export const SONGS_SHOWN = 4;

/**
 * What Enter does in search: the same as the top result card's Play button. A song plays with
 * the rest of the listed songs after it; an artist plays their top songs, as their page does.
 * With Shift, the same songs go to the end of the queue instead: the top song alone, or the
 * artist's top songs. `artist` is the top artist's page, needed when `results.topArtist` is set.
 * Null when there is nothing to play.
 */
export function enterAction(
  results: SearchResults,
  shift: boolean,
  somethingPlaying: boolean,
  artist: Artist | null = null,
): { action: PlayerAction; message: string } | null {
  if (results.topArtist) {
    if (!artist?.topSongs.length) return null;
    const tracks = artist.topSongs;
    if (!shift)
      return { action: { type: "playNow", tracks, start: 0 }, message: `Playing ${artist.name}` };
    return {
      action: { type: "append", tracks },
      message: somethingPlaying
        ? `Added ${artist.name}'s top songs to your queue`
        : `Playing ${artist.name}`,
    };
  }
  const top = results.songs[0];
  if (!top) return null;
  if (!shift)
    return {
      action: { type: "playNow", tracks: results.songs.slice(0, SONGS_SHOWN), start: 0 },
      message: `Playing ${top.title}`,
    };
  return {
    action: { type: "append", tracks: [top] },
    // An empty queue starts the song it is given.
    message: somethingPlaying ? `Added ${top.title} to your queue` : `Playing ${top.title}`,
  };
}
