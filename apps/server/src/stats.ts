// The Stats page, counted from the play log (plays.ts). Days and hours are the computer's local time.

import {
  type ArtistSummary,
  artistKey,
  type DayStats,
  dayKey,
  fromDayKey,
  parseDay,
  parseStatsRange,
  type RankedArtist,
  type RankedSong,
  type Stats,
  type StatsRange,
  streaks,
  type TrackId,
} from "@looptone/core";
import { Hono } from "hono";
import type { Library } from "./library";
import { isCounted, type Listen } from "./plays";
import type { Database } from "./sqlite";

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

/**
 * What part of the calendar a time falls in, for times that come in order: worked out once for each
 * part, not once for each time. `read` gives the part and when the next one starts.
 */
function inOrder<T>(read: (at: Date) => { part: T; until: Date }): (at: number) => T {
  let part: T;
  let until = -Infinity;
  return (at) => {
    if (at >= until) {
      const now = read(new Date(at));
      part = now.part;
      until = Math.max(now.until.getTime(), at + 1);
    }
    return part;
  };
}
const localDays = () =>
  inOrder((d) => ({
    part: dayKey(d),
    until: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1),
  }));
const localHours = () =>
  inOrder((d) => ({
    part: d.getHours(),
    until: new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1),
  }));

type Counted = { plays: number; last: number };

/** The `limit` items with the most plays, the latest played first among equals. */
const mostPlayed = <T extends Counted>(items: Iterable<T>, limit: number): T[] =>
  [...items].sort((a, b) => b.plays - a.plays || b.last - a.last).slice(0, limit);

/** Counted plays per song. */
function countSongs(listens: readonly Listen[]): Map<TrackId, Counted> {
  const songs = new Map<TrackId, Counted>();
  for (const l of listens) {
    if (!isCounted(l)) continue;
    const song = songs.get(l.trackId);
    if (song) {
      song.plays++;
      song.last = l.playedAt;
    } else songs.set(l.trackId, { plays: 1, last: l.playedAt });
  }
  return songs;
}

const msHeard = (listens: readonly Listen[]) => listens.reduce((ms, l) => ms + l.msListened, 0);
const inMinutes = (ms: number) => Math.round(ms / 60_000);

export function createStats({ db, library, picked = () => [], now = Date.now }: Options) {
  const { plays } = library;
  const likedBefore = db.prepare<{ track_id: TrackId; at: number }, { before: number }>(
    "SELECT track_id, at FROM feedback WHERE kind = 'like' AND at < $before",
  );

  function ranked(rows: readonly { id: TrackId; plays: number }[]): RankedSong[] {
    const found = new Map(library.tracks(rows.map((r) => r.id)).map((t) => [t.id, t]));
    return rows.flatMap((r) => {
      const track = found.get(r.id);
      return track ? [{ track, plays: r.plays }] : [];
    });
  }

  const topSongs = (songs: ReadonlyMap<TrackId, Counted>, limit: number): RankedSong[] =>
    ranked(
      mostPlayed(
        [...songs].map(([id, s]) => ({ id, plays: s.plays, last: s.last })),
        limit,
      ),
    );

  /** How many artists `songs` are by, and the most played. A song counts for the first it credits. */
  function topArtists(songs: ReadonlyMap<TrackId, Counted>): {
    count: number;
    top: RankedArtist[];
  } {
    const leads = library.leads(songs.keys());
    // An artist shows as their most played song has them: its spelling and its cover.
    const artists = new Map<string, RankedArtist & Counted & { best: number }>();
    for (const [id, s] of songs) {
      const lead = leads.get(id);
      if (!lead) continue;
      const key = artistKey(lead.name);
      const a = artists.get(key);
      if (!a) artists.set(key, { ...lead, plays: s.plays, last: s.last, best: s.plays });
      else {
        if (s.plays > a.best) Object.assign(a, { ...lead, id: lead.id || a.id, best: s.plays });
        a.id ||= lead.id;
        a.artworkUrl ||= lead.artworkUrl;
        a.plays += s.plays;
        a.last = Math.max(a.last, s.last);
      }
    }
    return {
      count: artists.size,
      top: mostPlayed(artists.values(), TOP).map(({ id, name, artworkUrl, plays }) => ({
        id,
        name,
        artworkUrl,
        plays,
      })),
    };
  }

  /** Every year with a listen, and the runs of days in a row with a play. */
  function history(today: string): Pick<Stats, "years" | "streak"> {
    const dayOf = localDays();
    const years = new Set<number>();
    const played: string[] = [];
    let last = "";
    for (const l of plays.all()) {
      const day = dayOf(l.playedAt);
      if (day !== last) years.add(Number(day.slice(0, 4)));
      last = day;
      if (isCounted(l) && played.at(-1) !== day) played.push(day);
    }
    return { years: [...years].sort((a, b) => b - a), streak: streaks(played, today) };
  }

  /** Minutes listened on each day from `start` to `end`. */
  function calendar(start: string, end: string): Stats["calendar"] {
    const after = fromDayKey(end);
    after.setDate(after.getDate() + 1);
    const dayOf = localDays();
    const ms = new Map<string, number>();
    for (const l of plays.between(fromDayKey(start).getTime(), after.getTime())) {
      const day = dayOf(l.playedAt);
      ms.set(day, (ms.get(day) ?? 0) + l.msListened);
    }
    const minutes: Record<string, number> = {};
    for (const [day, n] of ms) if (n >= 60_000) minutes[day] = inMinutes(n);
    return { start, end, minutes };
  }

  /** Minutes listened in each hour of the day, and the song played most in it. */
  function hours(listens: readonly Listen[]): Pick<Stats, "byHour" | "topByHour"> {
    const hourOf = localHours();
    const ms = new Array<number>(24).fill(0);
    const songs = Array.from({ length: 24 }, () => new Map<TrackId, number>());
    for (const l of listens) {
      const hour = hourOf(l.playedAt);
      ms[hour] = (ms[hour] ?? 0) + l.msListened;
      const played = songs[hour] as Map<TrackId, number>;
      if (isCounted(l)) played.set(l.trackId, (played.get(l.trackId) ?? 0) + 1);
    }
    // The song played first in the hour wins a tie: listens come oldest first.
    const tops = songs.map((played) => {
      let top: { id: TrackId; plays: number } | null = null;
      for (const [id, n] of played) if (!top || n > top.plays) top = { id, plays: n };
      return top;
    });
    const found = new Map(ranked(tops.filter((t) => t !== null)).map((r) => [r.track.id, r.track]));
    return {
      byHour: ms.map(inMinutes),
      topByHour: tops.map((t) => {
        const track = t && found.get(t.id);
        return track ? { track, plays: t.plays } : null;
      }),
    };
  }

  /** Liked songs unplayed for a while, the most played first, then the longest liked. */
  function forgotten(before: number): RankedSong[] {
    const songs = plays.songs();
    const rows = likedBefore.all({ before }).flatMap((l) => {
      const song = songs.get(l.track_id);
      if (song && song.last >= before) return [];
      return [{ id: l.track_id, plays: song?.plays ?? 0, at: l.at }];
    });
    return ranked(rows.sort((a, b) => b.plays - a.plays || a.at - b.at).slice(0, FORGOTTEN));
  }

  function get(range: StatsRange): Stats {
    const at = now();
    const span = spanOf(range, at);
    const listens = plays.between(span.from, span.to);
    const songs = countSongs(listens);
    const artists = topArtists(songs);
    const { start, end } = calendarDays(range, at);
    let counted = 0;
    let newSongs = 0;
    for (const [id, s] of songs) {
      counted += s.plays;
      if ((plays.songs().get(id)?.first ?? 0) >= span.from) newSongs++;
    }
    return {
      range,
      ...history(dayKey(new Date(at))),
      minutes: inMinutes(msHeard(listens)),
      plays: counted,
      songs: songs.size,
      newSongs,
      artists: artists.count,
      topSongs: topSongs(songs, TOP),
      topArtists: artists.top,
      ...hours(listens),
      calendar: calendar(start, end),
      onRepeat: topSongs(
        countSongs(plays.between(at - ON_REPEAT_DAYS * DAY, Number.MAX_SAFE_INTEGER)),
        ON_REPEAT,
      ),
      forgotten: forgotten(at - FORGOTTEN_DAYS * DAY),
    };
  }

  /** One day of the heatmap: every song played, the most played first. */
  function day(key: string): DayStats {
    const from = fromDayKey(key);
    const to = new Date(from);
    to.setDate(from.getDate() + 1);
    const listens = plays.between(from.getTime(), to.getTime());
    const songs = countSongs(listens);
    let counted = 0;
    for (const s of songs.values()) counted += s.plays;
    return {
      day: key,
      minutes: inMinutes(msHeard(listens)),
      plays: counted,
      songs: topSongs(songs, DAY_SONGS),
    };
  }

  /**
   * Home's artists: the most played first, then the ones picked on the "Artists you like" screen.
   * A picked artist's own photo beats the song cover a played artist would otherwise show.
   */
  function favouriteArtists(): ArtistSummary[] {
    const photos = new Map(picked().map((a) => [a.id, a.artworkUrl]));
    const played = topArtists(plays.songs()).top.flatMap((a): ArtistSummary[] =>
      a.id ? [{ id: a.id, name: a.name, artworkUrl: photos.get(a.id) || a.artworkUrl }] : [],
    );
    const seen = new Set(played.map((a) => artistKey(a.name)));
    const rest = picked().filter((a) => !seen.has(artistKey(a.name)));
    const ids = new Set<string>();
    return [...played, ...rest]
      .filter((a) => !ids.has(a.id) && ids.add(a.id))
      .slice(0, FAVOURITE_ARTISTS);
  }

  return {
    get,
    day,
    favouriteArtists,
    close: (): void => likedBefore.finalize(),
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
