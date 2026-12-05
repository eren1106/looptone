// The source ladder: YouTube holds many uploads of one song, and Looptone plays the official audio
// when one matches. These checks decide whether another upload is the same song.
import type { Track } from "./types";

/** How far an upload's length may be from the song's length. */
export const LENGTH_TOLERANCE_MS = 3000;

/** Words that mark an altered version of a song. */
export const REJECTED_WORDS = [
  "sped up",
  "slowed",
  "nightcore",
  "8d",
  "reverb",
  "cover",
  "karaoke",
  "instrumental",
] as const;

/** Lowercase words separated by single spaces: case and punctuation do not count. */
export const normalize = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** `words` appear in `text` as whole words. Both normalized. */
const hasWords = (text: string, words: string) => !!words && ` ${text} `.includes(` ${words} `);

export const lengthMatches = (a: number, b: number): boolean =>
  a > 0 && b > 0 && Math.abs(a - b) <= LENGTH_TOLERANCE_MS;

export const rejectedWords = (title: string): string[] => {
  const words = normalize(title);
  return REJECTED_WORDS.filter((w) => hasWords(words, w));
};

const artistNames = (track: Track) => track.artists.map((a) => a.name).join(" ");

/** Same artists and title once case and punctuation are ignored: two uploads of one song. */
export const songKey = (track: Track): string =>
  `${normalize(artistNames(track))}|${normalize(track.title)}`;

/**
 * Keep the first of each song, in order: a song is the same video id, or the same artists and
 * title. `track` picks the song out of each item.
 */
export function mergeDuplicates<T>(
  items: readonly T[],
  track: (item: T) => Track,
): { kept: T[]; merged: number } {
  const seen = new Set<string>();
  const kept = items.filter((item) => {
    const t = track(item);
    const keys = [t.videoId, ...(normalize(t.title) ? [songKey(t)] : [])];
    if (keys.some((k) => seen.has(k))) return false;
    for (const k of keys) seen.add(k);
    return true;
  });
  return { kept, merged: items.length - kept.length };
}

/** A title without what sits in brackets or after a bar: "Song (Official Video) | Label" is "Song". */
const bareTitle = (title: string): string =>
  (title.replace(/[([【][^)\]】]*[)\]】]/g, " ").split("|")[0] ?? "").replace(/\s+/g, " ").trim();

/** An artist as YouTube names a channel: "Mock Artist - Topic" and "MockArtistVEVO" are "Mock Artist". */
const bareArtist = (name: string): string =>
  name
    .replace(/\s*-\s*Topic$/i, "")
    .replace(/VEVO$/, "")
    .trim();

/** What to search for to find the official audio of an upload: its artist and its bare title. */
export function swapQuery(entry: Track): string {
  const title = bareTitle(entry.title) || entry.title;
  const artist = bareArtist(entry.artists[0]?.name ?? "");
  return !artist || hasWords(normalize(title), normalize(artist)) ? title : `${artist} ${title}`;
}

/**
 * The official audio to play instead of `entry`, from search results, or null to keep the entry.
 * A candidate qualifies when it is official audio, its length is within ±3 s of the entry's, it
 * adds no word of an altered version, its bare title appears in the entry's artists and title, and
 * one of its artists is named there too.
 */
export function pickOfficialAudio(entry: Track, candidates: readonly Track[]): Track | null {
  if (entry.kind === "official-audio") return null;
  const entryWords = normalize(`${artistNames(entry)} ${entry.title}`);
  const entryLetters = entryWords.replaceAll(" ", "");
  const allowed = new Set(rejectedWords(entry.title));
  const named = (c: Track) =>
    c.artists.some((a) => {
      const letters = normalize(a.name).replaceAll(" ", "");
      return letters !== "" && entryLetters.includes(letters);
    });
  return (
    candidates.find(
      (c) =>
        c.kind === "official-audio" &&
        c.videoId !== entry.videoId &&
        lengthMatches(c.durationMs, entry.durationMs) &&
        rejectedWords(c.title).every((w) => allowed.has(w)) &&
        hasWords(entryWords, normalize(bareTitle(c.title).split(" - ")[0] ?? "")) &&
        named(c),
    ) ?? null
  );
}
