// The Stats page, read from the plays and feedback tables. Days and hours are the computer's local
// time, worked out here and not in SQL: SQLite's 'localtime' can follow a different zone than
// JavaScript's (bun test runs JavaScript in UTC), and the ranges' bounds come from JavaScript.
import type { Database } from "bun:sqlite";
import {
  type ArtistSummary,
  type DayStats,
  dayKey,
  fromDayKey,
  parseDay,
  parseStatsRange,
  type RankedSong,
  SKIP_MS,
  type Stats,
  type StatsRange,
  streaks,
  type TrackId,
} from "@looptone/core";
import { Hono } from "hono";
import type { Library } from "./library";

const DAY = 86_400_000;
const TOP = 10;
const ON_REPEAT = 5;
const ON_REPEAT_DAYS = 30;
const FORGOTTEN = 6;
/** Artists on Home. */
const FAVOURITE_ARTISTS = 6;
/** Songs listed for one day of the heatmap. */
const DAY_SONGS = 50;
/** A liked song unplayed this long is forgotten. */
const FORGOTTEN_DAYS = 90;
/** A listen counts as a play once it lasts this long or reaches the end. */
const COUNTED = `(ended = 1 OR ms_listened >= ${SKIP_MS})`;

type Span = { from: number; to: number };

/** The times a range covers, as of `now`. */
function spanOf(range: StatsRange, now: number): Span {
  if (typeof range === "number")
    return { from: new Date(range, 0, 1).getTime(), to: new Date(range + 1, 0, 1).getTime() };
  if (range === "all") return { from: 0, to: Number.MAX_SAFE_INTEGER };
  return { from: now - (range === "week" ? 7 : 30) * DAY, to: Number.MAX_SAFE_INTEGER };
}

/** The heatmap's days: the range's year, else the 52 weeks up to today. */
function calendarDays(range: StatsRange, now: number): { start: string; end: string } {
  if (typeof range === "number") return { start: `${range}-01-01`, end: `${range}-12-31` };
  const today = new Date(now);
  const start = new Date(today);
  start.setDate(today.getDate() - 364);
  return { start: dayKey(start), end: dayKey(today) };
}

export function createStats({ db, library, picked = () => [], now = Date.now }: Options) {
  const q = {
    listens: db.prepare<
      { track_id: TrackId; played_at: number; ms_listened: number; ended: number },
      []
    >("SELECT track_id, played_at, ms_listened, ended FROM plays ORDER BY played_at"),
    totals: db.prepare<{ plays: number; ms: number; songs: number }, Span>(
      `SELECT coalesce(sum(${COUNTED}), 0) AS plays, coalesce(sum(ms_listened), 0) AS ms,
         count(DISTINCT CASE WHEN ${COUNTED} THEN track_id END) AS songs
       FROM plays WHERE played_at >= $from AND played_at < $to`,
    ),
    newSongs: db.prepare<{ count: number }, Span>(
      `SELECT count(*) AS count FROM (
         SELECT min(played_at) AS first FROM plays WHERE ${COUNTED} GROUP BY track_id
       ) WHERE first >= $from AND first < $to`,
    ),
    topSongs: db.prepare<{ track_id: TrackId; plays: number }, Span & { limit: number }>(
      `SELECT track_id, count(*) AS plays FROM plays
       WHERE played_at >= $from AND played_at < $to AND ${COUNTED}
       GROUP BY track_id ORDER BY plays DESC, max(played_at) DESC LIMIT $limit`,
    ),
    topArtists: db.prepare<
      { id: string | null; name: string; artwork_url: string | null; plays: number; total: number },
      Span
    >(
      `SELECT max(ta.artist_id) AS id, ta.name, max(t.artwork_url) AS artwork_url,
         count(*) AS plays, count(*) OVER () AS total
       FROM plays p
       JOIN track_artists ta ON ta.track_id = p.track_id AND ta.position = 0
       JOIN tracks t ON t.track_id = p.track_id
       WHERE p.played_at >= $from AND p.played_at < $to
         AND (p.ended = 1 OR p.ms_listened >= ${SKIP_MS})
       GROUP BY lower(ta.name) ORDER BY plays DESC LIMIT ${TOP}`,
    ),
    forgotten: db.prepare<{ track_id: TrackId; plays: number }, { before: number }>(
      `SELECT f.track_id, count(p.id) AS plays FROM feedback f
       LEFT JOIN plays p ON p.track_id = f.track_id AND (p.ended = 1 OR p.ms_listened >= ${SKIP_MS})
       WHERE f.kind = 'like' AND f.at < $before
       GROUP BY f.track_id HAVING coalesce(max(p.played_at), 0) < $before
       ORDER BY plays DESC, f.at LIMIT ${FORGOTTEN}`,
    ),
  };

  function ranked(rows: { track_id: TrackId; plays: number }[]): RankedSong[] {
    const found = new Map(library.tracks(rows.map((r) => r.track_id)).map((t) => [t.id, t]));
    return rows.flatMap((r) => {
      const track = found.get(r.track_id);
      return track ? [{ track, plays: r.plays }] : [];
    });
  }

  function get(range: StatsRange): Stats {
    const at = now();
    const span = spanOf(range, at);
    const totals = q.totals.get(span) ?? { plays: 0, ms: 0, songs: 0 };
    const artists = q.topArtists.all(span);
    const { start, end } = calendarDays(range, at);
    const hourMs = new Array<number>(24).fill(0);
    const dayMs = new Map<string, number>();
    const years = new Set<number>();
    const playedDays: string[] = [];
    /** Counted plays of each song, by hour. */
    const hourPlays = Array.from({ length: 24 }, () => new Map<TrackId, number>());
    for (const l of q.listens.all()) {
      const when = new Date(l.played_at);
      const day = dayKey(when);
      const hour = when.getHours();
      const counted = l.ended === 1 || l.ms_listened >= SKIP_MS;
      years.add(when.getFullYear());
      if (l.played_at >= span.from && l.played_at < span.to) {
        hourMs[hour] = (hourMs[hour] ?? 0) + l.ms_listened;
        const plays = hourPlays[hour] as Map<TrackId, number>;
        if (counted) plays.set(l.track_id, (plays.get(l.track_id) ?? 0) + 1);
      }
      if (day >= start && day <= end) dayMs.set(day, (dayMs.get(day) ?? 0) + l.ms_listened);
      if (counted && playedDays.at(-1) !== day) playedDays.push(day);
    }
    // The first song to reach the most plays wins a tie: listens come oldest first.
    const hourTops = hourPlays.map((plays) => {
      let top: { track_id: TrackId; plays: number } | null = null;
      for (const [track_id, n] of plays) if (!top || n > top.plays) top = { track_id, plays: n };
      return top;
    });
    const tops = new Map(
      ranked(hourTops.filter((t) => t !== null)).map((r) => [r.track.id, r] as const),
    );
    const minutes: Record<string, number> = {};
    for (const [day, ms] of dayMs) if (ms >= 60_000) minutes[day] = Math.round(ms / 60_000);

    return {
      range,
      years: [...years].sort((a, b) => b - a),
      minutes: Math.round(totals.ms / 60_000),
      plays: totals.plays,
      songs: totals.songs,
      newSongs: q.newSongs.get(span)?.count ?? 0,
      artists: artists[0]?.total ?? 0,
      topSongs: ranked(q.topSongs.all({ ...span, limit: TOP })),
      topArtists: artists.map((a) => ({
        id: a.id ?? "",
        name: a.name,
        artworkUrl: a.artwork_url ?? "",
        plays: a.plays,
      })),
      byHour: hourMs.map((ms) => Math.round(ms / 60_000)),
      topByHour: hourTops.map((t) => {
        const song = t && tops.get(t.track_id);
        return song ? { track: song.track, plays: t.plays } : null;
      }),
      calendar: { start, end, minutes },
      streak: streaks(playedDays, dayKey(new Date(at))),
      onRepeat: ranked(
        q.topSongs.all({
          from: at - ON_REPEAT_DAYS * DAY,
          to: Number.MAX_SAFE_INTEGER,
          limit: ON_REPEAT,
        }),
      ),
      forgotten: ranked(q.forgotten.all({ before: at - FORGOTTEN_DAYS * DAY })),
    };
  }

  /** One day of the heatmap: every song played, the most played first. */
  function day(key: string): DayStats {
    const from = fromDayKey(key);
    const to = new Date(from);
    to.setDate(from.getDate() + 1);
    const span = { from: from.getTime(), to: to.getTime() };
    const totals = q.totals.get(span) ?? { plays: 0, ms: 0, songs: 0 };
    return {
      day: key,
      minutes: Math.round(totals.ms / 60_000),
      plays: totals.plays,
      songs: ranked(q.topSongs.all({ ...span, limit: DAY_SONGS })),
    };
  }

  /**
   * Home's artists: the most played first, then the ones picked on the "Artists you like" screen.
   * A picked artist's own photo beats the song cover a played artist would otherwise show.
   */
  function favouriteArtists(): ArtistSummary[] {
    const photos = new Map(picked().map((a) => [a.id, a.artworkUrl]));
    const played = q.topArtists
      .all({ from: 0, to: Number.MAX_SAFE_INTEGER })
      .flatMap((a): ArtistSummary[] =>
        a.id
          ? [{ id: a.id, name: a.name, artworkUrl: photos.get(a.id) || a.artwork_url || "" }]
          : [],
      );
    const seen = new Set(played.map((a) => a.name.toLowerCase()));
    const rest = picked().filter((a) => !seen.has(a.name.toLowerCase()));
    const ids = new Set<string>();
    return [...played, ...rest]
      .filter((a) => !ids.has(a.id) && ids.add(a.id))
      .slice(0, FAVOURITE_ARTISTS);
  }

  return {
    get,
    day,
    favouriteArtists,
    close(): void {
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}

type Options = {
  db: Database;
  library: Library;
  /** The artists picked on the "Artists you like" screen. */
  picked?: () => ArtistSummary[];
  now?: () => number;
};

export type StatsSource = ReturnType<typeof createStats>;

export function statsRoutes(stats: StatsSource) {
  const app = new Hono();
  app.get("/favourite-artists", (c) => c.json<ArtistSummary[]>(stats.favouriteArtists()));
  app.get("/stats/day/:day", (c) => {
    const day = parseDay(c.req.param("day"));
    if (day === null) return c.json({ error: "Bad day" }, 400);
    return c.json<DayStats>(stats.day(day));
  });
  app.get("/stats/:range", (c) => {
    const range = parseStatsRange(c.req.param("range"));
    if (range === null) return c.json({ error: "Bad range" }, 400);
    return c.json<Stats>(stats.get(range));
  });
  return app;
}
