import { describe, expect, test } from "bun:test";
import type { SavedTrack, Track, VideoId } from "@looptone/core";
import { initialLibrary, type LibraryAction, type LibraryState, libraryReducer } from "./state";

const song = (n: number): Track => ({
  videoId: `video_${String(n).padStart(5, "0")}` as VideoId,
  title: `Mock Song ${n}`,
  artists: [{ id: "", name: "Mock Artist" }],
  durationMs: n * 1000,
  artworkUrl: "",
  kind: "official-audio",
});

const saved = (n: number, addedAt: number): SavedTrack => ({ track: song(n), addedAt });
const run = (...actions: LibraryAction[]): LibraryState =>
  actions.reduce(libraryReducer, initialLibrary);
const likedIds = (s: LibraryState) => s.likes.map((l) => l.track.videoId);

describe("likes", () => {
  test("a new like goes first", () => {
    const s = run(
      { type: "loaded", likes: [saved(1, 100)] },
      { type: "like", saved: saved(2, 200) },
    );
    expect(s.status).toBe("ready");
    expect(likedIds(s)).toEqual([song(2).videoId, song(1).videoId]);
  });

  test("an undo that restores the old date puts the song back in its place", () => {
    const s = run(
      { type: "loaded", likes: [saved(3, 300), saved(2, 200), saved(1, 100)] },
      { type: "unlike", videoId: song(2).videoId },
      { type: "like", saved: saved(2, 200) },
    );
    expect(likedIds(s)).toEqual([song(3).videoId, song(2).videoId, song(1).videoId]);
  });

  test("the server's copy of a like replaces the optimistic one, never doubles it", () => {
    const s = run({ type: "like", saved: saved(1, 999) }, { type: "like", saved: saved(1, 100) });
    expect(s.likes).toEqual([saved(1, 100)]);
  });

  test("a library that failed to load says so", () => {
    expect(run({ type: "failed" }).status).toBe("error");
  });
});
