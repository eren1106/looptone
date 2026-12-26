import { expect, test } from "bun:test";
import type { PlaylistId, PlaylistSummary, SavedTrack, Track } from "@looptone/core";
import { arrangeLibrary, shelfName } from "./arrange";

const playlist = (name: string, updatedAt: number): PlaylistSummary => ({
  id: `id-${name}` as PlaylistId,
  name,
  trackIds: [],
  durationMs: 0,
  covers: [],
  createdAt: 0,
  updatedAt,
});

const playlists = [playlist("mock b", 300), playlist("Mock A", 100), playlist("Mock 10", 200)];
const likes: SavedTrack[] = [{ track: {} as Track, addedAt: 500 }];

test("Liked songs comes first, then the playlist changed last", () => {
  const shelves = arrangeLibrary(playlists, likes, "recent", "");
  expect(shelves.map(shelfName)).toEqual(["Liked songs", "mock b", "Mock 10", "Mock A"]);
  expect(shelves[0]).toEqual({ kind: "liked", songs: 1, updatedAt: 500 });
});

test("Liked songs shows when a song last came in, in whatever order they are", () => {
  const ordered: SavedTrack[] = [100, 900, 500].map((addedAt) => ({ track: {} as Track, addedAt }));
  expect(arrangeLibrary([], ordered, "recent", "")[0]).toMatchObject({ updatedAt: 900 });
  expect(arrangeLibrary([], [], "recent", "")[0]).toMatchObject({ updatedAt: null });
});

test("A to Z ignores case and orders numbers by value, with Liked songs still first", () => {
  const shelves = arrangeLibrary([...playlists, playlist("Mock 9", 0)], [], "name", "");
  expect(shelves.map(shelfName)).toEqual(["Liked songs", "Mock 9", "Mock 10", "Mock A", "mock b"]);
});

test("finding narrows every entry by name, Liked songs included", () => {
  expect(arrangeLibrary(playlists, likes, "recent", "a").map(shelfName)).toEqual(["Mock A"]);
  expect(arrangeLibrary(playlists, likes, "recent", "liked").map(shelfName)).toEqual([
    "Liked songs",
  ]);
  expect(arrangeLibrary(playlists, likes, "recent", "nothing")).toEqual([]);
});
