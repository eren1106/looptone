// What the owner picked on first launch: the languages they listen to and artists they like. The
// languages point Home's charts at regions; the artists count in recommendations from day one.
import type { Database } from "bun:sqlite";
import {
  type ArtistSummary,
  type Charts,
  LANGUAGES,
  type Language,
  parseTastePicks,
  type TastePicks,
} from "@looptone/core";
import { Hono } from "hono";
import type { Catalog } from "./catalog";

const SETTING = "taste";
const SUGGESTED_ARTISTS = 24;

/**
 * The YouTube Music chart country whose charts are mostly in each language. YouTube has no
 * language filter, so a country stands in for it. A best guess at what each chart holds, not a
 * measurement. Hokkien and Tamil share a country with a bigger language: their artists come
 * mostly from search.
 */
export const REGION: Record<Language, string | null> = {
  mandarin: "TW",
  cantonese: "HK",
  english: "US",
  malay: "MY",
  hokkien: "TW",
  korean: "KR",
  japanese: "JP",
  hindi: "IN",
  tamil: "IN",
  other: null,
};

export const regionsFor = (languages: readonly Language[]): string[] => [
  ...new Set(languages.flatMap((l) => REGION[l] ?? [])),
];

/** One from each list in turn, each item once: no country crowds out the others. */
function interleave<T>(lists: readonly T[][], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++)
    for (const list of lists) {
      const item = list[i];
      if (item === undefined || seen.has(key(item))) continue;
      seen.add(key(item));
      out.push(item);
    }
  return out;
}

/** Several YouTube requests make one answer, and charts change slowly: keep answers this long. */
const KEEP_MS = 6 * 60 * 60 * 1000;
/** This many artists' pages are read for new releases. */
const RELEASE_ARTISTS = 8;
const RELEASES_PER_ARTIST = 2;
const RELEASES_SHOWN = 16;

type Options = {
  db: Database;
  catalog: Pick<Catalog, "charts" | "countryCharts" | "playlist" | "artist">;
  now?: () => number;
};

export type TasteStore = ReturnType<typeof createTaste>;

export function createTaste({ db, catalog, now = Date.now }: Options) {
  const q = {
    get: db.prepare<{ value: string }, { key: string }>(
      "SELECT value FROM settings WHERE key = $key",
    ),
    put: db.prepare(
      `INSERT INTO settings (key, value) VALUES ($key, $value)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ),
  };

  /** Null until the owner saved or skipped the first-launch picks. */
  function get(): TastePicks | null {
    const row = q.get.get({ key: SETTING });
    if (!row) return null;
    try {
      return parseTastePicks(JSON.parse(row.value));
    } catch {
      return null;
    }
  }

  const save = (picks: TastePicks) => q.put.run({ key: SETTING, value: JSON.stringify(picks) });

  const kept = new Map<string, { at: number; value: Promise<unknown> }>();
  /** `make()`'s answer for `key`, made at most once per KEEP_MS. A failure is not kept. */
  function keep<T>(key: string, make: () => Promise<T>): Promise<T> {
    const hit = kept.get(key);
    if (hit && now() - hit.at < KEEP_MS) return hit.value as Promise<T>;
    const value = make();
    kept.set(key, { at: now(), value });
    value.catch(() => kept.delete(key));
    return value;
  }

  const countryCharts = (country: string) =>
    keep(`country:${country}`, () => catalog.countryCharts(country));

  /** A country's "Trending 20" songs. */
  const trendingIn = (country: string) =>
    keep(`trending:${country}`, async () => {
      const { trendingListId } = await countryCharts(country);
      return trendingListId ? (await catalog.playlist(trendingListId)).tracks : [];
    });

  /** This year's releases of these artists, newest first per artist. */
  const releasesOf = (artists: readonly ArtistSummary[]) =>
    keep(`releases:${artists.map((a) => a.id).join(",")}`, async () => {
      const year = String(new Date(now()).getFullYear());
      const pages = await Promise.allSettled(artists.map((a) => catalog.artist(a.id)));
      const lists = pages.map((p) =>
        p.status === "fulfilled"
          ? p.value.albums.filter((a) => a.subtitle.includes(year)).slice(0, RELEASES_PER_ARTIST)
          : [],
      );
      return interleave(lists, (a) => a.id).slice(0, RELEASES_SHOWN);
    });

  /**
   * Home's "Popular right now" and "New releases". With no language that names a country, YouTube's
   * pick for this IP. Otherwise each country's trending songs, and this year's releases of the
   * picked artists first, then each country's top artists.
   */
  async function charts(): Promise<Charts> {
    const picks = get();
    const regions = regionsFor(picks?.languages ?? []);
    if (regions.length === 0) return catalog.charts();
    const [trending, tops] = await Promise.all([
      Promise.all(regions.map(trendingIn)),
      Promise.all(regions.map(countryCharts)),
    ]);
    const artists = interleave(
      [picks?.artists ?? [], ...tops.map((t) => t.topArtists)],
      (a) => a.id,
    ).slice(0, RELEASE_ARTISTS);
    return {
      trending: interleave(trending, (t) => t.id),
      newReleases: await releasesOf(artists),
    };
  }

  /** Artists to pick from for these languages: each country's top artists, in turn. */
  async function suggestedArtists(languages: readonly Language[]): Promise<ArtistSummary[]> {
    const tops = await Promise.all(regionsFor(languages).map(countryCharts));
    return interleave(
      tops.map((t) => t.topArtists),
      (a) => a.id,
    ).slice(0, SUGGESTED_ARTISTS);
  }

  return {
    get,
    save,
    charts,
    suggestedArtists,
    close(): void {
      for (const statement of Object.values(q)) statement.finalize();
    },
  };
}

export function tasteRoutes(taste: TasteStore) {
  const app = new Hono();
  app.get("/taste", (c) => c.json<TastePicks | null>(taste.get()));
  app.put("/taste", async (c) => {
    const picks = parseTastePicks(await c.req.json().catch(() => null));
    if (!picks) return c.json({ error: "Bad picks" }, 400);
    taste.save(picks);
    return c.body(null, 204);
  });
  app.get("/taste/artists", async (c) => {
    const languages = (c.req.query("languages") ?? "")
      .split(",")
      .filter((l): l is Language => LANGUAGES.includes(l as Language));
    return c.json<ArtistSummary[]>(await taste.suggestedArtists(languages));
  });
  app.get("/charts", async (c) => c.json<Charts>(await taste.charts()));
  return app;
}
