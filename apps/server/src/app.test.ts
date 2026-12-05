import { expect, test } from "bun:test";
import type { SearchResults, Track, VideoId } from "@looptone/core";
import { createApp } from "./app";
import type { Catalog } from "./catalog";
import { openDatabase } from "./db";
import { createLibrary } from "./library";
import { createStreams } from "./streams";

const song = (id: string): Track => ({
  videoId: id as VideoId,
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
  }),
  artist: async (id) => ({ id, name: "A", artworkUrl: "", topSongs: [], albums: [] }),
  album: async (id) => ({ id, title: "B", subtitle: "", artworkUrl: "", artist: "A", tracks: [] }),
  upNext: async () => [song("De6HUC8iR58")],
  charts: async () => ({ trending: [], newReleases: [] }),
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
  const library = createLibrary(openDatabase(":memory:"));
  return { app: createApp({ catalog, streams, library, fetch: fakeFetch }), seen };
}

test("search needs a query and returns songs and artists", async () => {
  const { app } = setup();
  expect((await app.request("/api/search")).status).toBe(400);
  const body = (await (await app.request("/api/search?q=mock")).json()) as SearchResults;
  expect(body.songs[0]?.videoId).toBe("jNQXAC9IVRw" as VideoId);
  expect(body.artists[0]?.name).toBe("mock");
});

test("up next rejects a bad video id", async () => {
  const { app } = setup();
  expect((await app.request("/api/up-next/bad")).status).toBe(400);
  const next = (await (await app.request("/api/up-next/jNQXAC9IVRw")).json()) as Track[];
  expect(next[0]?.videoId).toBe("De6HUC8iR58" as VideoId);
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
