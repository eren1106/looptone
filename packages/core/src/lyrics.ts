// A song's lyrics, as the server read them from LRCLIB.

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
