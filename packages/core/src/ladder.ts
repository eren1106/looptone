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

/** Words that mark another recording or an altered version: the rejected words, and these. */
export const VERSION_WORDS = [
  ...REJECTED_WORDS,
  "live",
  "acoustic",
  "remix",
  "demo",
  "unplugged",
  "alternate",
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

/** The version words in a title, in VERSION_WORDS order. */
export const versionWords = (title: string): string[] => {
  const words = normalize(title);
  return VERSION_WORDS.filter((w) => hasWords(words, w));
};

const artistNames = (track: Track) => track.artists.map((a) => a.name).join(" ");

/** Same artists and title once case and punctuation are ignored: two uploads of one song. */
export const songKey = (track: Track): string =>
  `${normalize(artistNames(track))}|${normalize(track.title)}`;

/**
 * Keep the first of each song, in order: a song is the same id, or the same artists and
 * title. `track` picks the song out of each item.
 */
export function mergeDuplicates<T>(
  items: readonly T[],
  track: (item: T) => Track,
): { kept: T[]; merged: number } {
  const seen = new Set<string>();
  const kept = items.filter((item) => {
    const t = track(item);
    const keys = [t.id, ...(normalize(t.title) ? [songKey(t)] : [])];
    if (keys.some((k) => seen.has(k))) return false;
    for (const k of keys) seen.add(k);
    return true;
  });
  return { kept, merged: items.length - kept.length };
}

/** A title without what sits in brackets or after a bar: "Song (Official Video) | Label" is "Song". */
export const bareTitle = (title: string): string =>
  (title.replace(/[([【][^)\]】]*[)\]】]/g, " ").split("|")[0] ?? "").replace(/\s+/g, " ").trim();

/** A song's title without brackets or a " - Remastered" style ending. */
const coreTitle = (title: string): string => bareTitle(title).split(" - ")[0] ?? "";

/** An artist as YouTube names a channel: "Mock Artist - Topic" and "MockArtistVEVO" are "Mock Artist". */
export const bareArtist = (name: string): string =>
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

/** Whether one of a track's artists is named in `words`, spaces ignored: "MockArtist" names "Mock Artist". */
const namedIn = (words: string) => {
  const letters = words.replaceAll(" ", "");
  return (track: Track) =>
    track.artists.some((a) => {
      const name = normalize(a.name).replaceAll(" ", "");
      return name !== "" && letters.includes(name);
    });
};

/**
 * Other uploads of the song `entry` among search results, in their order: the bare title and one
 * artist of each are named in the entry's artists and title. Live and remixed versions count.
 */
export function otherUploads(entry: Track, candidates: readonly Track[]): Track[] {
  const entryWords = normalize(`${artistNames(entry)} ${entry.title}`);
  const named = namedIn(entryWords);
  const same = candidates.filter(
    (c) => c.id !== entry.id && hasWords(entryWords, normalize(coreTitle(c.title))) && named(c),
  );
  return mergeDuplicates(same, (c) => c).kept;
}

/**
 * The official audio to play instead of `entry`, from search results, or null to keep the entry.
 * A candidate qualifies when it is official audio, its length is within ±3 s of the entry's, it
 * has the same version words (live, sped up…), its title appears in the entry's artists and title,
 * and one of its artists is named there too. The title drops what YouTube adds in brackets, unless
 * it names a version: then all of it must match, so one live recording never stands in for another.
 */
export function pickOfficialAudio(entry: Track, candidates: readonly Track[]): Track | null {
  if (entry.kind === "official-audio") return null;
  const entryWords = normalize(`${artistNames(entry)} ${entry.title}`);
  const versions = versionWords(entry.title).join();
  const named = namedIn(entryWords);
  return (
    candidates.find(
      (c) =>
        c.kind === "official-audio" &&
        c.id !== entry.id &&
        lengthMatches(c.durationMs, entry.durationMs) &&
        versionWords(c.title).join() === versions &&
        hasWords(entryWords, normalize(versions ? c.title : coreTitle(c.title))) &&
        named(c),
    ) ?? null
  );
}
