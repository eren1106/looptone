// The Stats page: how much and what the owner listens to. A play counts once it lasts 30 s or
// reaches the end (SKIP_MS). Days are the owner's local days, "YYYY-MM-DD".
import type { Track } from "./types";

/** What the Stats page totals up: the last 7 or 30 days, one calendar year, or every play. */
export type StatsRange = "week" | "month" | "all" | number;

export type RankedSong = { track: Track; plays: number };
export type RankedArtist = { id: string; name: string; artworkUrl: string; plays: number };

/** A year of days for the heatmap, each with the minutes listened. */
export type Calendar = {
  /** The first and last day shown. */
  start: string;
  end: string;
  /** Days without listening are left out. */
  minutes: Record<string, number>;
};

export type Streak = {
  /** Days in a row with a play, up to today, or up to yesterday when today has none yet. */
  current: number;
  best: number;
};

/** GET /api/stats/:range. */
export type Stats = {
  range: StatsRange;
  /** Every year with plays, newest first. */
  years: number[];
  minutes: number;
  plays: number;
  songs: number;
  /** Songs whose first play falls in the range. */
  newSongs: number;
  artists: number;
  topSongs: RankedSong[];
  topArtists: RankedArtist[];
  /** Minutes listened in each hour of the day: 24 values, midnight first. */
  byHour: number[];
  /** The most played song in each hour, or null for an hour with no plays. */
  topByHour: (RankedSong | null)[];
  /** The range's year, or for the other ranges the year up to today. */
  calendar: Calendar;
  /** Over every play, whatever the range. */
  streak: Streak;
  /** The most played songs of the last 30 days. */
  onRepeat: RankedSong[];
  /** Liked songs not played for 90 days, the most played before first. */
  forgotten: RankedSong[];
};

/** GET /api/stats/day/:day: one day of the heatmap. */
export type DayStats = {
  day: string;
  minutes: number;
  plays: number;
  /** Every song played that day, the most played first. */
  songs: RankedSong[];
};

/** A day from the URL, "YYYY-MM-DD", or null. */
export function parseDay(raw: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) && dayKey(fromDayKey(raw)) === raw ? raw : null;
}

/** "YYYY-MM-DD" as local midnight. */
export const fromDayKey = (day: string): Date =>
  new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));

/** A range from the URL: "week", "month", "all" or a year such as "2026". */
export function parseStatsRange(raw: string): StatsRange | null {
  if (raw === "week" || raw === "month" || raw === "all") return raw;
  return /^\d{4}$/.test(raw) ? Number(raw) : null;
}

/** A local day as "YYYY-MM-DD". */
export const dayKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Days from one "YYYY-MM-DD" to the next, ignoring clock changes. */
const dayNumber = (day: string): number =>
  Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86_400_000;

/** The current and best runs of days in a row. `days` are the days with a play, oldest first. */
export function streaks(days: readonly string[], today: string): Streak {
  let best = 0;
  let run = 0;
  let last: number | null = null;
  for (const day of days) {
    const n = dayNumber(day);
    run = last !== null && n - last === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    last = n;
  }
  // The run ending on the last day with a play is still going if that day is today or yesterday.
  const alive = last !== null && dayNumber(today) - last <= 1;
  return { current: alive ? run : 0, best };
}
