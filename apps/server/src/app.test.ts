import { afterEach, expect, test } from "bun:test";
import type { SearchResults, Track, TrackId, VideoId } from "@looptone/core";
import { createApp } from "./app";
import type { Catalog } from "./catalog";
import { createStreams } from "./streams";
import { memoryLibrary, removeTemps, until } from "./testing";

afterEach(removeTemps);

const song = (id: string): Track => ({
  id: id as VideoId,
  title: "Mock Song",
  artists: [],
  durationMs: 1000,
  artworkUrl: "",
  kind: "official-audio",
});

const catalog: Catalog = {
  search: async (q) => ({
    songs: [song("jNQXAC9IVRw")],
    artists: [{ id: q, name: q, artworkUrl: "" }],
    topArtist: null,
  }),
  artist: async (id) => ({ id, name: "A", artworkUrl: "", topSongs: [], albums: [] }),
  album: async (id) => ({ id, title: "B", subtitle: "", artworkUrl: "", artist: "A", tracks: [] }),
  upNext: async () => [song("De6HUC8iR58")],
  charts: async () => ({ trending: [], newReleases: [] }),
  countryCharts: async () => ({ trendingListId: null, topArtists: [] }),
  searchSongs: async () => [],
  playlist: async () => ({ name: "", tracks: [], unavailable: 0 }),
  song: async () => null,
};

/** A fake YouTube: the first URL it hands out is refused with 403, later ones serve audio. */
function setup() {
  let made = 0;
  const seen: { url: string; range: string | null }[] = [];
  const streams = createStreams([async () => `https://yt.test/${++made}?expire=9999999999`]);
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    seen.push({ url: u, range: new Headers(init?.headers).get("range") });
    if (u.startsWith("https://yt.test/1?")) return new Response("expired", { status: 403 });
    return new Response("abc", {
      status: 206,
      headers: {
        "content-type": "audio/mp4",
        "content-range": "bytes 0-2/3",
        "content-length": "3",
        "x-secret": "1",
      },
    });
  }) as typeof fetch;
  const { library, downloads, local, runs } = memoryLibrary();
  return {
    app: createApp({ catalog, streams, library, downloads, local, fetch: fakeFetch }),
    seen,
    downloads,
    runs,
    made: () => made,
  };
}

test("search needs a query and returns songs and artists", async () => {
  const { app } = setup();
  expect((await app.request("/api/search")).status).toBe(400);
  const body = (await (await app.request("/api/search?q=mock")).json()) as SearchResults;
  expect(body.songs[0]?.id).toBe("jNQXAC9IVRw" as TrackId);
  expect(body.artists[0]?.name).toBe("mock");
});

test("up next rejects a bad video id", async () => {
  const { app } = setup();
  expect((await app.request("/api/up-next/bad")).status).toBe(400);
  const next = (await (await app.request("/api/up-next/jNQXAC9IVRw")).json()) as Track[];
  expect(next[0]?.id).toBe("De6HUC8iR58" as TrackId);
});

test("the stream proxy forwards Range, retries a refused URL once, and passes only playback headers", async () => {
  const { app, seen } = setup();
  const res = await app.request("/stream/jNQXAC9IVRw", { headers: { range: "bytes=0-2" } });
  expect(res.status).toBe(206);
  expect(await res.text()).toBe("abc");
  expect(res.headers.get("content-range")).toBe("bytes 0-2/3");
  expect(res.headers.get("x-secret")).toBeNull();
  expect(seen.map((s) => [s.url.split("?")[0], s.range])).toEqual([
    ["https://yt.test/1", "bytes=0-2"],
    ["https://yt.test/2", "bytes=0-2"],
  ]);
});

test("a stream with no Range asks YouTube for the whole file", async () => {
  const { app, seen } = setup();
  await app.request("/stream/jNQXAC9IVRw");
  expect(seen[0]?.range).toBe("bytes=0-");
});

test("prefetch answers at once and ignores bad ids", async () => {
  const { app } = setup();
  const res = await app.request("/api/prefetch", {
    method: "POST",
    body: JSON.stringify({ ids: ["jNQXAC9IVRw", "bad", 7] }),
    headers: { "content-type": "application/json" },
  });
  expect(res.status).toBe(202);
});

/** A song downloaded through the fake yt-dlp, with the file holding `content`. */
async function downloaded(ctx: ReturnType<typeof setup>, id: string, content: string) {
  ctx.downloads.request([song(id)]);
  await until(() => ctx.runs.length > 0);
  ctx.runs.at(-1)?.finish(content);
  await until(() => ctx.downloads.list()[0]?.status.state === "done");
}

test("a downloaded song plays from its file with Range, and YouTube is never asked", async () => {
  const ctx = setup();
  await downloaded(ctx, "jNQXAC9IVRw", "0123456789");
  const get = (range?: string) =>
    ctx.app.request("/stream/jNQXAC9IVRw", range ? { headers: { range } } : {});

  const part = await get("bytes=2-5");
  expect(part.status).toBe(206);
  expect(await part.text()).toBe("2345");
  expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
  expect(part.headers.get("content-length")).toBe("4");
  expect(part.headers.get("content-type")).toBe("audio/webm");
  expect(part.headers.get("accept-ranges")).toBe("bytes");

  expect(await (await get("bytes=7-")).text()).toBe("789");
  expect(await (await get("bytes=-3")).text()).toBe("789");
  const whole = await get();
  expect(whole.status).toBe(200);
  expect(await whole.text()).toBe("0123456789");
  const past = await get("bytes=10-");
  expect(past.status).toBe(416);
  expect(past.headers.get("content-range")).toBe("bytes */10");
  expect(ctx.seen).toEqual([]);
});

test("prefetch skips downloaded songs and warms up the others", async () => {
  const ctx = setup();
  await downloaded(ctx, "jNQXAC9IVRw", "abc");
  const prefetch = (ids: string[]) =>
    ctx.app.request("/api/prefetch", {
      method: "POST",
      body: JSON.stringify({ ids }),
      headers: { "content-type": "application/json" },
    });
  await prefetch(["jNQXAC9IVRw"]);
  await Bun.sleep(20);
  expect(ctx.made()).toBe(0);
  await prefetch(["De6HUC8iR58"]);
  await until(() => ctx.made() === 1);
});

test("a local id with no file is a 404, and nothing is asked of YouTube", async () => {
  const ctx = setup();
  expect((await ctx.app.request("/stream/local:0123456789abcdef")).status).toBe(404);
  expect((await ctx.app.request("/stream/local:nothex")).status).toBe(400);
  expect(ctx.seen).toEqual([]);
});
