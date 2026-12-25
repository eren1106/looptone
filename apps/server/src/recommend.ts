// Suggestions and radios. The owner's signals come from the plays and feedback tables, candidates
// from YouTube Music, and core ranks them.

import {
  buildTaste,
  type Candidate,
  type PlaylistId,
  parseVideoId,
  playSignal,
  type RadioFrom,
  rank,
  type Signal,
  type Suggestion,
  swapQuery,
  type Taste,
  type Track,
  type TrackId,
  type VideoId,
  videoIdOf,
} from "@looptone/core";
import { Hono } from "hono";
import type { Catalog } from "./catalog";
import type { Library } from "./library";
import { isSongList } from "./songOrder";
import type { Database } from "./sqlite";

const SUGGESTIONS = 20;
const RADIO_SIZE = 25;
const LIST_SEEDS = 4;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{1,64}$/;

type PlayRow = { track_id: TrackId; played_at: number; ms_listened: number; ended: number };

type Options = {
  db: Database;
  library: Library;
  catalog: Pick<Catalog, "upNext" | "song" | "artist" | "searchSongs">;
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
  };

  /** The owner's taste as of now. Read fresh each time: it is one quick pass. */
  function listening(): Taste {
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
    return buildTaste(signals, now(), picked());
  }

  /**
   * "Up next" for a song: what YouTube Music plays after it, each led there by its artist. YouTube
   * doesn't know the user's own files, so for one of those it is the song a search finds.
   */
  async function upNext(seed: Track): Promise<Candidate[]> {
    const song = videoIdOf(seed.id) ? seed : (await catalog.searchSongs(swapQuery(seed)))[0];
    const id = song && videoIdOf(song.id);
    if (!id) return [];
    const name = seed.artists[0]?.name || seed.title;
    return (await catalog.upNext(id)).map((track) => ({ track, seed: name }));
  }

  async function suggestions(id: VideoId): Promise<Suggestion[]> {
    const seed = library.tracks([id])[0] ?? (await catalog.song(id));
    if (!seed) return [];
    return rank(listening(), await upNext(seed), { now: now(), limit: SUGGESTIONS });
  }

  /** The songs of a playlist, or of Liked songs, Downloaded or Local files. */
  function songsOf(from: "playlist" | "list", id: string): Track[] | null {
    if (from === "list")
      return isSongList(id) ? library.listSongs(id).map((saved) => saved.track) : null;
    const playlist = PLAYLIST_ID.test(id) ? library.playlist(id as PlaylistId) : null;
    return playlist?.tracks.map((saved) => saved.track) ?? null;
  }

  async function radio(from: RadioFrom, id: string): Promise<Suggestion[] | null> {
    const taste = listening();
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
    const songs = songsOf(from, id);
    if (!songs) return null;
    const online = songs.filter((t) => videoIdOf(t.id));
    const seeds = (online.length > 0 ? online : songs)
      .sort((a, b) => (taste.tracks.get(b.id) ?? 0) - (taste.tracks.get(a.id) ?? 0))
      .slice(0, LIST_SEEDS);
    const candidates = (await gather(seeds.map(upNext))).flat();
    return rank(taste, candidates, { now: now(), limit: RADIO_SIZE });
  }

  return {
    suggestions,
    radio,
    close(): void {
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}

const RADIO_FROM: readonly RadioFrom[] = ["artist", "playlist", "list"];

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

  return app;
}
