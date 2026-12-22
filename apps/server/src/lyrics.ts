// Lyrics from LRCLIB (https://lrclib.net), cached in the `lyrics` table. A found answer is kept for
// good, so a downloaded song's lyrics work offline. A miss is asked again at most once a day:
// LRCLIB may fetch a missing song later.

import {
  type LrclibRecord,
  type Lyrics,
  lyricsFrom,
  lyricsQuery,
  parseTrackId,
  type Track,
  type TrackId,
  videoIdOf,
} from "@looptone/core";
import { Hono } from "hono";
import type { Catalog } from "./catalog";
import type { Library } from "./library";
import type { Database } from "./sqlite";

export const LRCLIB_URL = "https://lrclib.net/api/get";
export const LRCLIB_SEARCH_URL = "https://lrclib.net/api/search";
/** A search match whose length is further off than this has its timings dropped: they would drift. */
export const SYNC_TOLERANCE_S = 3;
/** LRCLIB asks every client to name itself. */
export const USER_AGENT = "Looptone v0.1 (self-hosted music player)";
export const RECHECK_MS = 24 * 60 * 60 * 1000;

type Row = { record: string | null; checked_at: number };

type Options = {
  db: Database;
  library: Library;
  catalog: Pick<Catalog, "song">;
  fetch?: typeof fetch;
  now?: () => number;
};

/** LRCLIB answered, but with neither a record nor "not found": a hiccup on its side. */
class LrclibError extends Error {}

export type LyricsStore = ReturnType<typeof createLyrics>;

export function createLyrics({
  db,
  library,
  catalog,
  fetch: fetchFn = fetch,
  now = Date.now,
}: Options) {
  const q = {
    get: db.prepare<Row, { trackId: string }>(
      "SELECT record, checked_at FROM lyrics WHERE track_id = $trackId",
    ),
    put: db.prepare(
      `INSERT INTO lyrics (track_id, record, checked_at) VALUES ($trackId, $record, $at)
       ON CONFLICT (track_id) DO UPDATE SET record = excluded.record, checked_at = excluded.checked_at`,
    ),
  };
  /** One LRCLIB request per song at a time, however many ask. */
  const pending = new Map<TrackId, Promise<Lyrics>>();

  /** LRCLIB's record for a song, or null when it has none. Throws when it can't be reached. */
  async function call(url: string, query: Record<string, string>): Promise<unknown> {
    const res = await fetchFn(`${url}?${new URLSearchParams(query)}`, {
      headers: { "user-agent": USER_AGENT },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new LrclibError(`LRCLIB answered ${res.status}`);
    return res.json();
  }

  async function ask(query: Record<string, string>): Promise<LrclibRecord | null> {
    const body = await call(LRCLIB_URL, query);
    return body ? toRecord(body as Partial<LrclibRecord>) : null;
  }

  /**
   * LRCLIB's exact lookup wants the length within 2 s, and a music video often runs longer than the
   * song. Search by title and artist, and take the closest length that has words: one with timings
   * that fit, if there is one. Too far off, the timings would drift, so only plain text is kept.
   */
  async function search(query: Record<string, string>): Promise<LrclibRecord | null> {
    const { track_name, artist_name } = query;
    if (!track_name || !artist_name) return null;
    const found = await call(LRCLIB_SEARCH_URL, { track_name, artist_name });
    if (!Array.isArray(found)) return null;
    const seconds = Number(query.duration ?? 0);
    const matches = (found as (Partial<LrclibRecord> & { duration?: unknown })[]).map((body) => {
      const known = typeof body.duration === "number" && seconds > 0;
      const off = known ? Math.abs((body.duration as number) - seconds) : Infinity;
      const record = toRecord(body);
      if (off > SYNC_TOLERANCE_S) record.syncedLyrics = null;
      return { record, off };
    });
    const closest = (fits: (record: LrclibRecord) => unknown) =>
      matches
        .filter(({ record }) => fits(record))
        .reduce<(typeof matches)[number] | null>((a, b) => (a && a.off <= b.off ? a : b), null)
        ?.record ?? null;
    return closest((r) => r.syncedLyrics) ?? closest((r) => r.plainLyrics || r.instrumental);
  }

  async function lookUp(id: TrackId, row: Row | null): Promise<Lyrics> {
    try {
      const videoId = videoIdOf(id);
      const track: Track | null =
        library.tracks([id])[0] ?? (videoId ? await catalog.song(videoId) : null);
      if (!track) return { kind: "none" };
      const query = lyricsQuery(track);
      // YouTube's album name may not be LRCLIB's: without it the title, artist and length decide.
      let record = await ask(query);
      if (!record && query.album_name) {
        const { album_name: _, ...rest } = query;
        record = await ask(rest);
      }
      record ??= await search(query);
      q.put.run({ trackId: id, record: record && JSON.stringify(record), at: now() });
      return record ? lyricsFrom(record) : { kind: "none" };
    } catch (e) {
      if (e instanceof LrclibError) {
        console.warn(`lyrics ${id}:`, e.message);
        return { kind: "none" };
      }
      // No connection. A miss from earlier still holds; otherwise say why there are none.
      return row ? { kind: "none" } : { kind: "offline" };
    }
  }

  /** A song's lyrics: from the cache, else from LRCLIB. Never throws. */
  function get(id: TrackId): Promise<Lyrics> {
    const row = q.get.get({ trackId: id });
    if (row?.record) return Promise.resolve(lyricsFrom(JSON.parse(row.record) as LrclibRecord));
    if (row && now() - row.checked_at < RECHECK_MS) return Promise.resolve({ kind: "none" });
    const running = pending.get(id);
    if (running) return running;
    const request = lookUp(id, row).finally(() => pending.delete(id));
    pending.set(id, request);
    return request;
  }

  return {
    get,
    close(): void {
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}

function toRecord(body: Partial<LrclibRecord>): LrclibRecord {
  return {
    instrumental: body.instrumental === true,
    plainLyrics: typeof body.plainLyrics === "string" ? body.plainLyrics : null,
    syncedLyrics: typeof body.syncedLyrics === "string" ? body.syncedLyrics : null,
  };
}

export function lyricsRoutes(lyrics: LyricsStore) {
  const app = new Hono();
  /** A song's lyrics as the Now Playing panel shows them. Always 200 with one of the 5 states. */
  app.get("/lyrics/:id", async (c) => {
    const id = parseTrackId(c.req.param("id"));
    if (!id) return c.json({ error: "Bad track id" }, 400);
    return c.json<Lyrics>(await lyrics.get(id));
  });
  return app;
}
