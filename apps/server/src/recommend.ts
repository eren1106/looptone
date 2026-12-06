// Suggestions, radios, mixes and the year in review. The owner's signals come from the plays and
// feedback tables, candidates from YouTube Music, and core ranks them. Home's mixes are kept in the
// `mixes` table until the day (or, for the weekly mix, the week) changes.
import type { Database } from "bun:sqlite";
import {
  artistKeyIn,
  buildTaste,
  type Candidate,
  isWanted,
  type Mix,
  type Mixes,
  type PartOfDay,
  type PlaylistId,
  parseVideoId,
  partOfDay,
  playSignal,
  type RadioFrom,
  rank,
  type Signal,
  SKIP_MS,
  type Suggestion,
  type Taste,
  type Track,
  type TrackId,
  topArtists,
  type VideoId,
  videoIdOf,
  type YearReview,
} from "@looptone/core";
import { Hono } from "hono";
import type { Catalog } from "./catalog";
import type { Library } from "./library";

/** Daily and weekly mixes wait until the owner has played this many songs. */
export const MIX_AFTER_PLAYS = 20;
const MIX_SIZE = 30;
const MIN_MIX = 5;
const DAILY_MIXES = 3;
const SUGGESTIONS = 20;
const RADIO_SIZE = 25;
const PLAYLIST_SEEDS = 4;
const DISCOVERY_SEEDS = 8;
const COVERS = 4;
const TOP = 10;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A listen counts as a play in the year in review once it lasts this long or reaches the end. */
const COUNTED = `(ended = 1 OR ms_listened >= ${SKIP_MS})`;

const TIME_TITLES: Record<PartOfDay, string> = {
  morning: "Morning rotation",
  afternoon: "Afternoon rotation",
  evening: "Evening rotation",
  night: "Late-night rotation",
};
const TIME_WORDS: Record<PartOfDay, string> = {
  morning: "in the morning",
  afternoon: "in the afternoon",
  evening: "in the evening",
  night: "at night",
};

type PlayRow = { track_id: TrackId; played_at: number; ms_listened: number; ended: number };

type Options = {
  db: Database;
  library: Library;
  catalog: Pick<Catalog, "upNext" | "song" | "artist" | "album">;
  /** Artists the owner picked on first launch. */
  picked?: () => readonly { id: string; name: string }[];
  now?: () => number;
};

export type Recommender = ReturnType<typeof createRecommender>;

/** The values of the promises that worked. Throws when every one failed: most likely offline. */
async function gather<T>(promises: readonly Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(promises);
  const values = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  const failed = settled.find((s) => s.status === "rejected");
  if (values.length === 0 && failed) throw failed.reason;
  return values;
}

const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function mondayOf(d: Date): Date {
  const monday = new Date(d);
  monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return monday;
}

const primaryKey = (taste: Taste, track: Track) =>
  artistKeyIn(taste, track.artists[0] ?? { id: "", name: "" });

function covers(tracks: readonly Suggestion[]): string[] {
  const out: string[] = [];
  for (const { track } of tracks) {
    if (out.length === COVERS) break;
    if (track.artworkUrl && !out.includes(track.artworkUrl)) out.push(track.artworkUrl);
  }
  return out;
}

/** "A, B, C and more": the first artists of a mix, `lead` first when given. */
function artistLine(tracks: readonly Suggestion[], lead?: string): string {
  const names = [
    ...new Set([...(lead ? [lead] : []), ...tracks.flatMap((s) => s.track.artists[0]?.name ?? [])]),
  ];
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} and more` : names.join(", ");
}

export function createRecommender({
  db,
  library,
  catalog,
  picked = () => [],
  now = Date.now,
}: Options) {
  const q = {
    plays: db.prepare<PlayRow, []>("SELECT track_id, played_at, ms_listened, ended FROM plays"),
    feedback: db.prepare<
      { track_id: TrackId; kind: "like" | "dislike" | "import"; at: number },
      []
    >("SELECT track_id, kind, at FROM feedback WHERE kind IN ('like', 'dislike', 'import')"),
    artists: db.prepare<{ track_id: TrackId; artist_id: string | null; name: string }, []>(
      "SELECT track_id, artist_id, name FROM track_artists ORDER BY track_id, position",
    ),
    mixes: db.prepare<{ built_for: string; record: string }, { slot: string }>(
      "SELECT built_for, record FROM mixes WHERE slot = $slot",
    ),
    putMixes: db.prepare(
      `INSERT INTO mixes (slot, built_for, record) VALUES ($slot, $builtFor, $record)
       ON CONFLICT (slot) DO UPDATE SET built_for = excluded.built_for, record = excluded.record`,
    ),
    years: db.prepare<{ year: string }, []>(
      `SELECT DISTINCT strftime('%Y', played_at / 1000, 'unixepoch', 'localtime') AS year
       FROM plays ORDER BY year DESC`,
    ),
    yearTotals: db.prepare<
      { plays: number; ms: number; songs: number },
      { from: number; to: number }
    >(
      `SELECT coalesce(sum(${COUNTED}), 0) AS plays, coalesce(sum(ms_listened), 0) AS ms,
         count(DISTINCT CASE WHEN ${COUNTED} THEN track_id END) AS songs
       FROM plays WHERE played_at >= $from AND played_at < $to`,
    ),
    yearSongs: db.prepare<{ track_id: TrackId; plays: number }, { from: number; to: number }>(
      `SELECT track_id, count(*) AS plays FROM plays
       WHERE played_at >= $from AND played_at < $to AND ${COUNTED}
       GROUP BY track_id ORDER BY plays DESC, max(played_at) DESC LIMIT ${TOP}`,
    ),
    yearArtists: db.prepare<
      { id: string | null; name: string; artwork_url: string | null; plays: number; total: number },
      { from: number; to: number }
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
  };

  /** The owner's taste as of now, and every play. Read fresh each time: it is one quick pass. */
  function listening(): { taste: Taste; plays: PlayRow[] } {
    const artists = new Map<TrackId, Track["artists"]>();
    for (const r of q.artists.all()) {
      const list = artists.get(r.track_id) ?? [];
      list.push({ id: r.artist_id ?? "", name: r.name });
      artists.set(r.track_id, list);
    }
    const plays = q.plays.all();
    const signals: Signal[] = [
      ...plays.map((p) => ({
        trackId: p.track_id,
        artists: artists.get(p.track_id) ?? [],
        kind: playSignal({ msListened: p.ms_listened, ended: p.ended === 1 }),
        at: p.played_at,
      })),
      ...q.feedback.all().map((f) => ({
        trackId: f.track_id,
        artists: artists.get(f.track_id) ?? [],
        kind: f.kind,
        at: f.at,
      })),
    ];
    return { taste: buildTaste(signals, now(), picked()), plays };
  }

  /** The owner's favourite songs, best first. */
  function favourites(taste: Taste): Track[] {
    const ids = [...taste.tracks]
      .filter(([, score]) => score > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
    return library.tracks(ids).filter((t) => isWanted(taste, t));
  }

  /** "Up next" for a song: what YouTube Music plays after it, each led there by its artist. */
  async function upNext(seed: Track): Promise<Candidate[]> {
    const id = videoIdOf(seed.id);
    if (!id) return [];
    const name = seed.artists[0]?.name || seed.title;
    return (await catalog.upNext(id)).map((track) => ({ track, seed: name }));
  }

  async function suggestions(id: VideoId): Promise<Suggestion[]> {
    const seed = library.tracks([id])[0] ?? (await catalog.song(id));
    if (!seed) return [];
    return rank(listening().taste, await upNext(seed), { now: now(), limit: SUGGESTIONS });
  }

  async function radio(from: RadioFrom, id: string): Promise<Suggestion[] | null> {
    const { taste } = listening();
    if (from === "artist") {
      const artist = await catalog.artist(id);
      const first = artist.topSongs[0];
      const candidates = [
        ...artist.topSongs.map((track) => ({ track, seed: artist.name })),
        ...(first ? await upNext(first).catch(() => []) : []).map((c) => ({
          ...c,
          seed: artist.name,
        })),
      ];
      return rank(taste, candidates, { now: now(), limit: RADIO_SIZE, perArtist: 4 });
    }
    const playlist = PLAYLIST_ID.test(id) ? library.playlist(id as PlaylistId) : null;
    if (!playlist) return null;
    const seeds = playlist.tracks
      .map((t) => t.track)
      .filter((t) => videoIdOf(t.id))
      .sort((a, b) => (taste.tracks.get(b.id) ?? 0) - (taste.tracks.get(a.id) ?? 0))
      .slice(0, PLAYLIST_SEEDS);
    const candidates = (await gather(seeds.map(upNext))).flat();
    return rank(taste, candidates, { now: now(), limit: RADIO_SIZE });
  }

  async function dailyMixes(taste: Taste): Promise<Mix[]> {
    const liked = favourites(taste);
    const seeds = topArtists(taste, DAILY_MIXES * 2).flatMap((artist) => {
      const key = artistKeyIn(taste, artist);
      const own = liked.filter((t) => t.artists.some((a) => artistKeyIn(taste, a) === key));
      const seed = own.find((t) => videoIdOf(t.id));
      return seed ? [{ artist, key, own, seed }] : [];
    });
    const nexts = await gather(
      seeds.map(async (s) => ({ ...s, next: await upNext(s.seed).catch(() => null) })),
    );
    if (seeds.length > 0 && nexts.every((n) => n.next === null))
      throw new Error("YouTube Music gave no up next for any mix");

    const mixes: Mix[] = [];
    const used = new Set<string>();
    for (const { artist, key, own, next } of nexts) {
      if (mixes.length === DAILY_MIXES) break;
      if (!next || used.has(key)) continue;
      // Familiar songs from the artists YouTube puts next to this one keep the mix in one sound.
      const near = new Set([key, ...next.map((c) => primaryKey(taste, c.track))]);
      const familiar = liked.filter((t) => near.has(primaryKey(taste, t)) && !own.includes(t));
      const candidates = [...own, ...familiar]
        .map((track) => ({ track, seed: artist.name }))
        .concat(next.map((c) => ({ ...c, seed: artist.name })));
      const tracks = rank(taste, candidates, { now: now(), limit: MIX_SIZE, perArtist: 3 });
      if (tracks.length < MIN_MIX) continue;
      for (const s of tracks) used.add(primaryKey(taste, s.track));
      mixes.push({
        id: `around:${key}`,
        title: `Around ${artist.name}`,
        line: artistLine(tracks, artist.name),
        covers: covers(tracks),
        tracks,
      });
    }
    return mixes;
  }

  async function discovery(taste: Taste): Promise<Mix[]> {
    const seeds = favourites(taste)
      .filter((t) => videoIdOf(t.id))
      .slice(0, DISCOVERY_SEEDS);
    const candidates = (await gather(seeds.map(upNext))).flat();
    const tracks = rank(taste, candidates, {
      now: now(),
      limit: MIX_SIZE,
      neverPlayed: true,
      newShare: 0.5,
    });
    if (tracks.length < MIN_MIX) return [];
    return [
      {
        id: "new-to-you",
        title: "New to you",
        line: `${tracks.length} songs you haven't played yet. New every Monday.`,
        covers: covers(tracks),
        tracks,
      },
    ];
  }

  /**
   * This year's albums and singles from the artists the owner plays most. YouTube Music's artist
   * page gives a release's year, not its day, and lists the newest first: the first two per artist.
   */
  async function releases(taste: Taste): Promise<Mix[]> {
    const year = String(new Date(now()).getFullYear());
    const artists = topArtists(taste, TOP * 2)
      .filter((a) => a.id)
      .slice(0, 6);
    const pages = await gather(artists.map((a) => catalog.artist(a.id)));
    const albums = pages
      .flatMap((page) => page.albums.filter((a) => a.subtitle.includes(year)).slice(0, 2))
      .slice(0, 8);
    const found = await gather(albums.map((a) => catalog.album(a.id)));
    const unique = new Map(found.flatMap((a) => a.tracks.slice(0, 3)).map((t) => [t.id, t]));
    const tracks = [...unique.values()]
      .filter((t) => isWanted(taste, t))
      .slice(0, MIX_SIZE)
      .map((track) => ({
        track,
        why: `New from ${track.artists[0]?.name ?? "an artist you play"}`,
      }));
    if (tracks.length === 0) return [];
    return [
      {
        id: "new-from-your-artists",
        title: "New from your artists",
        line: `This year's releases from ${artistLine(tracks)}`,
        covers: covers(tracks),
        tracks,
      },
    ];
  }

  /** The songs the owner plays most at this part of the day. From history alone, no network. */
  function timeMix(taste: Taste, plays: readonly PlayRow[], part: PartOfDay): Mix[] {
    const counts = new Map<TrackId, number>();
    for (const p of plays) {
      if (p.ended !== 1 && p.ms_listened < SKIP_MS) continue;
      if (partOfDay(new Date(p.played_at).getHours()) !== part) continue;
      counts.set(p.track_id, (counts.get(p.track_id) ?? 0) + 1);
    }
    const weight = (id: TrackId, count: number) =>
      count * (1 + Math.max(0, taste.tracks.get(id) ?? 0));
    const ids = [...counts]
      .sort((a, b) => weight(b[0], b[1]) - weight(a[0], a[1]))
      .map(([id]) => id);
    const tracks = library
      .tracks(ids)
      .filter((t) => isWanted(taste, t))
      .slice(0, MIX_SIZE)
      .map((track) => ({ track, why: `You often play this ${TIME_WORDS[part]}` }));
    if (tracks.length < MIN_MIX) return [];
    return [
      {
        id: `time:${part}`,
        title: TIME_TITLES[part],
        line: `What you play most ${TIME_WORDS[part]}`,
        covers: covers(tracks),
        tracks,
      },
    ];
  }

  /** A kind of mix as built for `builtFor`, from the table or built now. A failed build keeps the old one. */
  async function cached(slot: string, builtFor: string, make: () => Promise<Mix[]>) {
    const row = q.mixes.get({ slot });
    if (row?.built_for === builtFor) return JSON.parse(row.record) as Mix[];
    try {
      const made = await make();
      q.putMixes.run({ slot, builtFor, record: JSON.stringify(made) });
      return made;
    } catch (e) {
      console.warn(`mixes ${slot}:`, (e as Error).message);
      return row ? (JSON.parse(row.record) as Mix[]) : [];
    }
  }

  async function buildMixes(): Promise<Mixes> {
    const { taste, plays } = listening();
    const date = new Date(now());
    const today = localDay(date);
    const part = partOfDay(date.getHours());
    const playsToGo = Math.max(0, MIX_AFTER_PLAYS - plays.length);
    const ready = playsToGo === 0;
    // Picked artists are enough to go on for their new releases; the other mixes need listening.
    const artists = picked();
    const pickedKey = artists.map((a) => a.id).join(",");
    const kinds = await Promise.all([
      ready ? cached("daily", today, () => dailyMixes(taste)) : [],
      ready ? cached("discovery", localDay(mondayOf(date)), () => discovery(taste)) : [],
      ready || artists.length > 0
        ? cached("releases", `${today} ${pickedKey}`, () => releases(taste))
        : [],
      cached("time", `${today} ${part}`, async () => timeMix(taste, plays, part)),
    ]);
    // A song marked "Not for me" since the mix was built leaves it at once.
    const mixes = kinds
      .flat()
      .map((mix) => ({ ...mix, tracks: mix.tracks.filter((s) => isWanted(taste, s.track)) }))
      .filter((mix) => mix.tracks.length > 0);
    return { mixes, playsToGo };
  }

  /** One build at a time: Home asking twice waits for the same answer. */
  let building: Promise<Mixes> | null = null;
  function mixes(): Promise<Mixes> {
    building ??= buildMixes().finally(() => {
      building = null;
    });
    return building;
  }

  function year(year: number): YearReview {
    const range = { from: new Date(year, 0, 1).getTime(), to: new Date(year + 1, 0, 1).getTime() };
    const totals = q.yearTotals.get(range) ?? { plays: 0, ms: 0, songs: 0 };
    const songs = q.yearSongs.all(range);
    const found = new Map(library.tracks(songs.map((s) => s.track_id)).map((t) => [t.id, t]));
    const artists = q.yearArtists.all(range);
    return {
      year,
      years: q.years.all().map((r) => Number(r.year)),
      minutes: Math.round(totals.ms / 60_000),
      plays: totals.plays,
      songs: totals.songs,
      artists: artists[0]?.total ?? 0,
      topSongs: songs.flatMap((s) => {
        const track = found.get(s.track_id);
        return track ? [{ track, plays: s.plays }] : [];
      }),
      topArtists: artists.map((a) => ({
        id: a.id ?? "",
        name: a.name,
        artworkUrl: a.artwork_url ?? "",
        plays: a.plays,
      })),
    };
  }

  return {
    suggestions,
    radio,
    mixes,
    year,
    close(): void {
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}

const RADIO_FROM: readonly RadioFrom[] = ["artist", "playlist"];
const YEAR = /^\d{4}$/;

export function recommendRoutes(recommender: Recommender) {
  const app = new Hono();

  /** Ranked songs to follow a song: autoplay's suggestions, each with why it is there. */
  app.get("/suggestions/:id", async (c) => {
    const id = parseVideoId(c.req.param("id"));
    if (!id) return c.json({ error: "Bad video id" }, 400);
    return c.json<Suggestion[]>(await recommender.suggestions(id));
  });

  app.get("/radio/:from/:id", async (c) => {
    const from = c.req.param("from") as RadioFrom;
    if (!RADIO_FROM.includes(from)) return c.json({ error: "Bad radio source" }, 400);
    const songs = await recommender.radio(from, c.req.param("id"));
    return songs ? c.json<Suggestion[]>(songs) : c.json({ error: "Nothing to start from" }, 404);
  });

  app.get("/mixes", async (c) => c.json<Mixes>(await recommender.mixes()));

  app.get("/year/:year", (c) => {
    const raw = c.req.param("year");
    if (!YEAR.test(raw)) return c.json({ error: "Bad year" }, 400);
    return c.json<YearReview>(recommender.year(Number(raw)));
  });

  return app;
}
