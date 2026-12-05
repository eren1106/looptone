import type { Track } from "@looptone/core";

export type Suggestion = { track: Track; why: string };

const SHOWN = 8;

/**
 * Songs to offer for a playlist before the user searches: what they played lately, then what they
 * liked, leaving out songs the playlist already has. Adding one makes room for the next.
 */
export function suggestions(
  recent: readonly Track[],
  liked: readonly Track[],
  have: ReadonlySet<string>,
): Suggestion[] {
  const rows: Suggestion[] = [];
  const seen = new Set(have);
  const take = (tracks: readonly Track[], why: string) => {
    for (const track of tracks) {
      if (rows.length >= SHOWN || seen.has(track.videoId)) continue;
      seen.add(track.videoId);
      rows.push({ track, why });
    }
  };
  take(recent, "Played recently");
  take(liked, "In your liked songs");
  return rows;
}
