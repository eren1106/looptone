import type { SearchResults } from "@looptone/core";
import type { PlayerAction } from "../player/player";

/** Songs listed under the top result. Enter queues these, so the queue matches what the user saw. */
export const SONGS_SHOWN = 4;

/**
 * What Enter does in search: play the top result with the rest of the listed songs after it.
 * With Shift, add the top result to the queue instead. Null when nothing matched.
 */
export function enterAction(
  results: SearchResults,
  shift: boolean,
  somethingPlaying: boolean,
): { action: PlayerAction; message: string } | null {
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
