import { afterEach, expect, test } from "bun:test";
import type { Suggestion, Track, VideoId } from "@looptone/core";
import type { Catalog } from "./catalog";
import { createRecommender, recommendRoutes } from "./recommend";
import { memoryLibrary, removeTemps } from "./testing";

afterEach(removeTemps);

const song = (n: number): Track => ({
  id: `video_${String(n).padStart(5, "0")}` as VideoId,
  title: `Mock Song ${n}`,
  artists: [{ id: `UC${n}`, name: `Mock Artist ${n}` }],
  durationMs: 200_000,
  artworkUrl: "",
  kind: "official-audio",
});

/** YouTube Music plays song n + 100 after song n. A search finds song 50, whatever it is for. */
function setup() {
  const stores = memoryLibrary();
  const searches: string[] = [];
  const catalog = {
    upNext: async (id: string) => [song(Number(id.slice(6)) + 100)],
    searchSongs: async (query: string) => {
      searches.push(query);
      return [song(50)];
    },
  } as unknown as Catalog;
  const routes = recommendRoutes(createRecommender({ ...stores, catalog }));
  const radio = (path: string) => routes.request(`/radio/${path}`);
  const found = async (path: string) =>
    ((await (await radio(path)).json()) as Suggestion[]).map((s) => s.track.title).sort();
  return { ...stores, searches, radio, found };
}

test("Liked songs starts a radio from its songs, as a playlist does", async () => {
  const { library, radio, found } = setup();
  const playlist = library.createPlaylist({ name: "Mock", tracks: [song(1), song(2)] });
  for (const n of [1, 2]) library.like(song(n));
  expect(await found("list/liked")).toEqual(["Mock Song 101", "Mock Song 102"]);
  expect(await found(`playlist/${playlist.id}`)).toEqual(["Mock Song 101", "Mock Song 102"]);
  expect(await found("list/downloaded")).toEqual([]);
  expect((await radio("list/mixes")).status).toBe(404);
  expect((await radio("mix/liked")).status).toBe(400);
});

test("a list of the user's own files starts from the same songs on YouTube", async () => {
  const { library, searches, found } = setup();
  const file: Track = {
    ...song(3),
    id: "local:0123456789abcdef" as Track["id"],
    title: "Mock Song 3 (Official Video)",
    kind: "local-file",
  };
  const files = library.createPlaylist({ name: "Mock Files", tracks: [file] });
  expect(await found(`playlist/${files.id}`)).toEqual(["Mock Song 150"]);
  expect(searches).toEqual(["Mock Artist 3 Mock Song 3"]);
  // Songs that are on YouTube already need no search.
  library.addTracks(files.id, [song(1)]);
  expect(await found(`playlist/${files.id}`)).toEqual(["Mock Song 101"]);
  expect(searches).toHaveLength(1);
});
