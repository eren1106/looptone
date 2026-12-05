import type { Track } from "@looptone/core";
import { artistNames } from "../format";

const fold = (text: string) => text.toLocaleLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

/** "Find in playlist": a song matches when its title or an artist contains every typed word. */
export function matchesSong(track: Track, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const text = fold(`${track.title} ${artistNames(track)}`);
  return words.every((w) => text.includes(w));
}

/** "Find in library": a playlist matches when its name contains every typed word. */
export function matchesName(name: string, query: string): boolean {
  const text = fold(name);
  return fold(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => text.includes(w));
}
