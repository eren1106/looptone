// Lyrics come from LRCLIB. A synced answer is LRC text: "[01:02.30]a line", one or more time tags
// per line.
import { bareArtist, bareTitle } from "./ladder";
import type { Track } from "./types";

export type LyricLine = { ms: number; text: string };

/**
 * What the lyrics panel shows. "none": LRCLIB has no lyrics for the song yet. "offline": LRCLIB
 * could not be reached and none were saved before.
 */
export type Lyrics =
  | { kind: "synced"; lines: LyricLine[] }
  | { kind: "plain"; lines: string[] }
  | { kind: "instrumental" }
  | { kind: "none" }
  | { kind: "offline" };

/** The fields of an LRCLIB record that decide the lyrics. */
export type LrclibRecord = {
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
};

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/gy;
const OFFSET_TAG = /^\[offset:\s*([+-]?\d+)\]/i;

/**
 * The timed lines of LRC text, in time order. Tags without a time ([ar:…], [length:…]) are left
 * out. A line with several time tags repeats at each. [offset:+n] makes every line n ms earlier.
 */
export function parseLrc(text: string): LyricLine[] {
  let offset = 0;
  const lines: LyricLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const shift = OFFSET_TAG.exec(line);
    if (shift) offset = Number(shift[1]);
    TIME_TAG.lastIndex = 0;
    const times: number[] = [];
    let end = 0;
    for (let m = TIME_TAG.exec(line); m; m = TIME_TAG.exec(line)) {
      const ms = Number((m[3] ?? "0").padEnd(3, "0"));
      times.push((Number(m[1]) * 60 + Number(m[2])) * 1000 + ms);
      end = TIME_TAG.lastIndex;
    }
    if (times.length === 0) continue;
    const words = line.slice(end).trim();
    for (const ms of times) lines.push({ ms: Math.max(0, ms - offset), text: words });
  }
  // A stable sort keeps lines that share a time in the order the file gives them.
  return lines.sort((a, b) => a.ms - b.ms);
}

/** The index of the line playing at `ms`: the last one that started. -1 before the first. */
export function currentLine(lines: readonly LyricLine[], ms: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((lines[mid] as LyricLine).ms <= ms) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** What an LRCLIB record says: synced lyrics first, then plain text, then instrumental. */
export function lyricsFrom(record: LrclibRecord): Lyrics {
  const synced = parseLrc(record.syncedLyrics ?? "");
  if (synced.some((l) => l.text)) return { kind: "synced", lines: synced };
  const plain = (record.plainLyrics ?? "").replace(/\s+$/, "");
  if (plain.trim()) return { kind: "plain", lines: plain.split(/\r?\n/).map((l) => l.trim()) };
  return record.instrumental ? { kind: "instrumental" } : { kind: "none" };
}

/** LRCLIB's query for a song: its bare title and artist, its album, and its length in seconds. */
export function lyricsQuery(track: Track): Record<string, string> {
  const query: Record<string, string> = {
    track_name: bareTitle(track.title) || track.title,
    artist_name: track.artists.map((a) => bareArtist(a.name)).join(", "),
  };
  if (track.album?.name) query.album_name = track.album.name;
  const seconds = Math.round(track.durationMs / 1000);
  if (seconds >= 1 && seconds <= 3600) query.duration = String(seconds);
  return query;
}
